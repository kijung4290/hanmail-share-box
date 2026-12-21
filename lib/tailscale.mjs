import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const TAILSCALE_BIN = process.platform === 'win32'
  ? 'tailscale.exe'
  : 'tailscale';

async function runTailscale(args, timeout = 12000) {
  const { stdout, stderr } = await execFileAsync(TAILSCALE_BIN, args, {
    timeout,
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 2 * 1024 * 1024,
  });
  return { stdout: stdout.trim(), stderr: stderr.trim() };
}

function parseServeConfig(rawJson) {
  const result = { httpsPorts: {} };
  if (!rawJson) return result;
  let data;
  try { data = JSON.parse(rawJson); } catch { return result; }
  const allowFunnel = data.AllowFunnel || {};
  const web = data.Web || {};
  for (const [hostPort, entry] of Object.entries(web)) {
    const m = hostPort.match(/:(\d+)$/);
    const port = m ? Number(m[1]) : 443;
    const handlers = entry?.Handlers || {};
    const root = handlers['/']?.Proxy || null;
    result.httpsPorts[port] = {
      hostPort,
      proxy: root,
      handlers,
      isFunnel: Boolean(allowFunnel[hostPort]),
    };
  }
  return result;
}

export async function getTailscaleStatus({ localPort = 8799, httpsPort = 8443 } = {}) {
  const safePort = [8443, 10000].includes(Number(httpsPort)) ? Number(httpsPort) : 8443;
  const localTarget = `http://127.0.0.1:${localPort}`;
  const info = {
    installed: false,
    online: false,
    dnsName: null,
    hostName: null,
    localPort,
    httpsPort: safePort,
    canFunnel: false,
    mode: 'off', // 'off' | 'serve' | 'funnel' | 'conflict'
    conflictProxy: null,
    publicBaseUrl: null,
    existingPorts: [],
    commands: {
      serve: `tailscale serve --bg --https=${safePort} ${localTarget}`,
      funnel: `tailscale funnel --bg --https=${safePort} ${localTarget}`,
      off: `tailscale serve --https=${safePort} off`,
    },
    error: null,
  };

  try {
    const { stdout } = await runTailscale(['status', '--self', '--json'], 8000);
    const parsed = JSON.parse(stdout);
    info.installed = true;
    info.online = Boolean(parsed?.Self?.Online);
    const dns = String(parsed?.Self?.DNSName || '').replace(/\.$/, '');
    info.dnsName = dns || null;
    info.hostName = parsed?.Self?.HostName || null;
    const caps = Object.keys(parsed?.Self?.CapMap || {});
    info.canFunnel = caps.includes('funnel');
  } catch (err) {
    info.error = err.code === 'ENOENT'
      ? '이 PC에 Tailscale이 설치되어 있지 않습니다.'
      : `Tailscale 상태를 읽지 못했습니다: ${err.message}`;
    return info;
  }

  try {
    const { stdout } = await runTailscale(['serve', 'status', '--json'], 8000);
    const serveCfg = parseServeConfig(stdout);
    info.existingPorts = Object.entries(serveCfg.httpsPorts).map(([port, val]) => ({
      port: Number(port),
      proxy: val.proxy,
      isFunnel: val.isFunnel,
    }));

    const mine = serveCfg.httpsPorts[safePort];
    if (mine) {
      const normalizedProxy = String(mine.proxy || '').replace(/\/$/, '');
      if (normalizedProxy === localTarget) {
        info.mode = mine.isFunnel ? 'funnel' : 'serve';
        if (info.dnsName) info.publicBaseUrl = `https://${info.dnsName}:${safePort}`;
      } else {
        info.mode = 'conflict';
        info.conflictProxy = mine.proxy;
      }
    }
  } catch (err) {
    info.error = `serve 상태 확인 실패: ${err.message}`;
  }

  return info;
}

export async function applyTailscaleMode(mode, { localPort = 8799, httpsPort = 8443 } = {}) {
  const safePort = [8443, 10000].includes(Number(httpsPort)) ? Number(httpsPort) : 8443;
  // 기존 443 서비스(127.0.0.1:7788)를 절대 건드리지 않도록 방어
  if (safePort === 443) {
    throw new Error('443 포트는 기존 Tailscale 서비스에서 사용 중이라 변경할 수 없습니다.');
  }

  const current = await getTailscaleStatus({ localPort, httpsPort: safePort });
  if (!current.installed) throw new Error(current.error || 'Tailscale이 설치되어 있지 않습니다.');
  if (current.mode === 'conflict') {
    throw new Error(`${safePort} 포트는 이미 ${current.conflictProxy}에 연결되어 있습니다. 설정에서 다른 포트(10000)를 선택해 주세요.`);
  }

  const localTarget = `http://127.0.0.1:${localPort}`;
  if (mode === 'off') {
    try {
      await runTailscale(['funnel', `--https=${safePort}`, 'off'], 12000);
    } catch {
      // 이미 꺼져 있으면 무시
    }
    try {
      await runTailscale(['serve', `--https=${safePort}`, 'off'], 12000);
    } catch {
      // 이미 꺼져 있으면 무시
    }
  } else if (mode === 'serve') {
    try {
      await runTailscale(['funnel', `--https=${safePort}`, 'off'], 12000);
    } catch { /* ignore */ }
    await runTailscale(['serve', '--bg', `--https=${safePort}`, localTarget], 15000);
  } else if (mode === 'funnel') {
    if (!current.canFunnel) {
      throw new Error('이 Tailscale 계정에 Funnel 권한이 켜져 있지 않습니다. Tailscale 관리 콘솔(Access Controls)에서 funnel을 허용해 주세요.');
    }
    await runTailscale(['funnel', '--bg', `--https=${safePort}`, localTarget], 15000);
  } else {
    throw new Error('알 수 없는 모드입니다. (off / serve / funnel)');
  }

  return getTailscaleStatus({ localPort, httpsPort: safePort });
}
