import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..');

// 영어판은 설치 파일로만 배포한다 (build/make-en.mjs가 true로 바꿈)
const DESKTOP_ONLY = false;
// 설치형 앱은 electron-updater가 업데이트하므로 ZIP 덮어쓰기를 쓰지 않는다
const isDesktopApp = () => DESKTOP_ONLY || Boolean(process.versions.electron);

// 업데이트 시 덮어쓸 프로그램 항목 (data/, .env, node_modules/, tmp/ 는 절대 건드리지 않음)
const UPDATABLE_ITEMS = [
  'package.json',
  'package-lock.json',
  'server.mjs',
  '실행.cmd',
  '업데이트.cmd',
  '자동시작_숨김.vbs',
  'install.ps1',
  'README.md',
  'README.ko.md',
  '.gitignore',
  'lib',
  'public',
  'build',
  'test',
];

export function parseRepoSlug(pkg = {}) {
  if (process.env.HANMAIL_SHARE_REPO) {
    return process.env.HANMAIL_SHARE_REPO.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/$/, '');
  }
  const raw = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url || '';
  const m = raw.match(/github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i);
  return m ? m[1] : 'kijung4290/hanmail-share-box';
}

export function getAppInfo(root = APP_ROOT) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  return {
    name: pkg.name || 'hanmail-share-box',
    version: String(pkg.version || '0.0.0').trim(),
    repository: parseRepoSlug(pkg),
    isGitRepo: fs.existsSync(path.join(root, '.git')),
  };
}

export function compareVersions(a = '0.0.0', b = '0.0.0') {
  const pa = String(a).replace(/^v/i, '').split('.').map(n => Number(n) || 0);
  const pb = String(b).replace(/^v/i, '').split('.').map(n => Number(n) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

export function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256FileIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return sha256Buffer(fs.readFileSync(filePath));
}

export async function checkForUpdate({ root = APP_ROOT, fetchImpl = fetch } = {}) {
  const info = getAppInfo(root);
  const apiUrl = `https://api.github.com/repos/${info.repository}/releases/latest`;
  const headers = {
    'Accept': 'application/vnd.github+json',
    'User-Agent': `hanmail-share-box/${info.version}`,
  };

  let res;
  try {
    res = await fetchImpl(apiUrl, { headers, signal: AbortSignal.timeout(12000) });
  } catch (err) {
    return {
      ...info,
      ok: false,
      hasUpdate: false,
      error: `GitHub에 연결하지 못했습니다: ${err.message}`,
    };
  }

  if (res.status === 404) {
    return {
      ...info,
      ok: false,
      notPublished: true,
      hasUpdate: false,
      error: `아직 GitHub(${info.repository})에 게시된 릴리스가 없습니다.`,
    };
  }
  if (!res.ok) {
    return {
      ...info,
      ok: false,
      hasUpdate: false,
      error: `GitHub 릴리스 확인 실패 (HTTP ${res.status})`,
    };
  }

  const release = await res.json();
  const latestVersion = String(release.tag_name || '').replace(/^v/i, '').trim();
  const hasUpdate = Boolean(latestVersion) && compareVersions(latestVersion, info.version) > 0;
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const desktop = isDesktopApp();
  const zipAsset = desktop ? null : assets.find(a => /^hanmail-share-box-v.*\.zip$/i.test(a.name || ''))
    || assets.find(a => /\.zip$/i.test(a.name || ''))
    || null;
  const metaAsset = assets.find(a => a.name === 'version.json') || null;

  return {
    ...info,
    ok: true,
    desktop,
    hasUpdate,
    latestVersion: latestVersion || info.version,
    tag: release.tag_name || null,
    releaseName: release.name || release.tag_name || '',
    notes: String(release.body || '').trim(),
    publishedAt: release.published_at || null,
    htmlUrl: release.html_url || `https://github.com/${info.repository}/releases`,
    asset: zipAsset ? { name: zipAsset.name, url: zipAsset.browser_download_url, size: zipAsset.size } : null,
    metaAsset: metaAsset ? { name: metaAsset.name, url: metaAsset.browser_download_url } : null,
  };
}

function copyRecursive(src, dst) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dst, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

export async function applyUpdateFromRelease({ root = APP_ROOT, fetchImpl = fetch, runNpmInstall = true } = {}) {
  const check = await checkForUpdate({ root, fetchImpl });
  if (!check.ok) throw new Error(check.error || '업데이트 정보를 가져오지 못했습니다.');
  if (!check.hasUpdate) {
    return { updated: false, currentVersion: check.version, latestVersion: check.latestVersion, message: '이미 최신 버전입니다.' };
  }
  if (!check.asset?.url) {
    throw new Error(`릴리스(${check.tag})에 ZIP 설치 파일이 없습니다. ${check.htmlUrl} 에서 직접 확인해 주세요.`);
  }

  const tmpRoot = path.join(root, 'tmp', `update-${Date.now()}`);
  const extractDir = path.join(tmpRoot, 'extracted');
  const backupDir = path.join(root, 'tmp', `backup-v${check.version}-${Date.now()}`);
  const zipPath = path.join(tmpRoot, check.asset.name);
  fs.mkdirSync(extractDir, { recursive: true });

  // 1) version.json에서 기대 SHA-256 확인 (있으면 검증 필수)
  let expectedSha = null;
  if (check.metaAsset?.url) {
    const metaRes = await fetchImpl(check.metaAsset.url, { signal: AbortSignal.timeout(15000) });
    if (!metaRes.ok) throw new Error(`version.json 다운로드 실패 (HTTP ${metaRes.status})`);
    const metaJson = await metaRes.json();
    if (metaJson?.sha256 && /^[a-f0-9]{64}$/i.test(metaJson.sha256)) {
      expectedSha = metaJson.sha256.toLowerCase();
    }
  }

  const safeRemove = (p) => {
    try {
      if (!fs.existsSync(p)) return;
      const st = fs.statSync(p);
      if (st.isDirectory()) {
        for (const entry of fs.readdirSync(p)) safeRemove(path.join(p, entry));
        fs.rmdirSync(p);
      } else {
        fs.unlinkSync(p);
      }
    } catch { /* ignore */ }
  };

  // 2) ZIP 다운로드 및 SHA-256 검증
  const zipRes = await fetchImpl(check.asset.url, { signal: AbortSignal.timeout(120000) });
  if (!zipRes.ok) throw new Error(`업데이트 파일 다운로드 실패 (HTTP ${zipRes.status})`);
  const zipBuf = Buffer.from(await zipRes.arrayBuffer());
  const actualSha = sha256Buffer(zipBuf);
  if (expectedSha && actualSha !== expectedSha) {
    safeRemove(tmpRoot);
    throw new Error('다운로드한 파일의 SHA-256 무결성 검증에 실패했습니다.');
  }
  fs.writeFileSync(zipPath, zipBuf);

  // 3) 압축 해제 (순수 JSZip — Windows/POSIX·한글 경로·짧은 경로 모두 안전)
  try {
    const zip = await JSZip.loadAsync(zipBuf);
    for (const [entryName, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      const normalized = entryName.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!normalized || normalized.includes('..')) continue;
      const target = path.resolve(extractDir, normalized);
      if (!target.startsWith(path.resolve(extractDir) + path.sep) && target !== path.resolve(extractDir)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, await entry.async('nodebuffer'));
    }
  } catch (err) {
    safeRemove(tmpRoot);
    throw new Error(`압축 해제 실패: ${err.message}`);
  }

  if (!fs.existsSync(path.join(extractDir, 'package.json')) || !fs.existsSync(path.join(extractDir, 'server.mjs'))) {
    safeRemove(tmpRoot);
    throw new Error('업데이트 패키지 구조가 올바르지 않습니다.');
  }

  // 4) 기존 프로그램 파일 백업 (data/ 제외)
  fs.mkdirSync(backupDir, { recursive: true });
  const prevLockHash = sha256FileIfExists(path.join(root, 'package-lock.json'));
  for (const item of UPDATABLE_ITEMS) {
    const cur = path.join(root, item);
    if (fs.existsSync(cur)) copyRecursive(cur, path.join(backupDir, item));
  }

  // 5) 새 프로그램 파일 적용 (data/는 절대 건드리지 않음, Windows Node 23 한글 경로 rmSync 이슈 회피를 위해 덮어쓰기)
  try {
    for (const item of UPDATABLE_ITEMS) {
      const src = path.join(extractDir, item);
      const dst = path.join(root, item);
      if (!fs.existsSync(src)) continue;
      copyRecursive(src, dst);
    }
  } catch (err) {
    // 실패 시 백업 복구
    for (const item of UPDATABLE_ITEMS) {
      const bk = path.join(backupDir, item);
      const dst = path.join(root, item);
      if (fs.existsSync(bk)) {
        copyRecursive(bk, dst);
      }
    }
    throw new Error(`업데이트 적용 중 오류로 이전 버전으로 복구했습니다: ${err.message}`);
  } finally {
    safeRemove(tmpRoot);
  }

  // 6) package-lock.json이 바뀐 경우에만 의존성 설치
  const nextLockHash = sha256FileIfExists(path.join(root, 'package-lock.json'));
  let depsUpdated = false;
  if (runNpmInstall && nextLockHash && nextLockHash !== prevLockHash) {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    execFileSync(npmCmd, ['ci', '--omit=dev', '--no-audit', '--no-fund'], {
      cwd: root,
      windowsHide: true,
      stdio: 'pipe',
      timeout: 180000,
    });
    depsUpdated = true;
  }

  return {
    updated: true,
    previousVersion: check.version,
    newVersion: check.latestVersion,
    depsUpdated,
    backupDir,
    message: `v${check.version} → v${check.latestVersion} 업데이트를 마쳤습니다. 서버를 다시 실행하면 새 버전이 적용됩니다.`,
  };
}

// CLI 실행 지원 (업데이트.cmd에서 호출)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2] || '--check';
  try {
    if (mode === '--apply') {
      const res = await applyUpdateFromRelease();
      console.log(res.message);
    } else {
      const info = await checkForUpdate();
      if (!info.ok) {
        console.log(info.error);
        process.exitCode = info.notPublished ? 0 : 1;
      } else if (info.hasUpdate) {
        console.log(`새 버전이 있습니다: v${info.version} → v${info.latestVersion}`);
        console.log(`다운로드: ${info.htmlUrl}`);
      } else {
        console.log(`이미 최신 버전입니다 (v${info.version}).`);
      }
    }
  } catch (err) {
    console.error('오류:', err.message);
    process.exitCode = 1;
  }
}
