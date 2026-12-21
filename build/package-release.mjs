import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..');

const INCLUDE_PATHS = [
  'package.json',
  'package-lock.json',
  'server.mjs',
  '실행.cmd',
  '업데이트.cmd',
  '자동시작_숨김.vbs',
  'install.ps1',
  'README.md',
  '.gitignore',
  'lib',
  'public',
  'build',
  'test',
];

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function copyFiltered(src, dst) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      if (['data', 'node_modules', 'tmp', 'release', '.git', '.env'].includes(entry)) continue;
      copyFiltered(path.join(src, entry), path.join(dst, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

export function packageRelease(root = APP_ROOT) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const version = String(pkg.version || '').trim();
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`유효하지 않은 버전 형식입니다: ${version}`);
  }

  const releaseDir = path.join(root, 'release');
  const stageParent = path.join(root, 'tmp', `release-stage-${Date.now()}`);
  const stageDir = path.join(stageParent, 'app');
  fs.mkdirSync(releaseDir, { recursive: true });
  fs.mkdirSync(stageDir, { recursive: true });

  const assetName = `hanmail-share-box-v${version}.zip`;
  const zipPath = path.join(releaseDir, assetName);
  const versionJsonPath = path.join(releaseDir, 'version.json');

  try {
    for (const rel of INCLUDE_PATHS) {
      const full = path.join(root, rel);
      if (fs.existsSync(full)) {
        copyFiltered(full, path.join(stageDir, rel));
      }
    }

    if (fs.existsSync(zipPath)) fs.rmSync(zipPath, { force: true });

    if (process.platform === 'win32') {
      const psCmd = `Compress-Archive -Path '${stageDir.replace(/'/g, "''")}\\*' -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`;
      const encoded = Buffer.from(psCmd, 'utf16le').toString('base64');
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
        windowsHide: true,
        stdio: 'pipe',
      });
    } else {
      execFileSync('zip', ['-r', '-q', zipPath, '.'], {
        cwd: stageDir,
        stdio: 'inherit',
      });
    }

    const stat = fs.statSync(zipPath);
    const sha256 = sha256File(zipPath);
    const meta = {
      version,
      tag: `v${version}`,
      assetName,
      sha256,
      size: stat.size,
      publishedAt: new Date().toISOString(),
    };
    fs.writeFileSync(versionJsonPath, JSON.stringify(meta, null, 2), 'utf8');
    console.log(`릴리스 패키지를 만들었습니다: ${zipPath} (${(stat.size / 1024).toFixed(1)}KB, sha256=${sha256.slice(0, 12)}…)`);
    return { zipPath, versionJsonPath, meta };
  } finally {
    try { fs.rmSync(stageParent, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore */ }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  packageRelease();
}
