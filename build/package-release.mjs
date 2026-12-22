import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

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
  'README.ko.md',
  '.gitignore',
  'lib',
  'public',
  'build',
  'test',
];

const EXCLUDED_NAMES = new Set(['data', 'node_modules', 'tmp', 'release', '.git', '.env']);

function addToZip(zip, srcPath, relPath) {
  const st = fs.statSync(srcPath);
  if (st.isDirectory()) {
    for (const entry of fs.readdirSync(srcPath)) {
      if (EXCLUDED_NAMES.has(entry)) continue;
      const childRel = relPath ? `${relPath}/${entry}` : entry;
      addToZip(zip, path.join(srcPath, entry), childRel);
    }
  } else {
    zip.file(relPath.replace(/\\/g, '/'), fs.readFileSync(srcPath));
  }
}

export async function packageRelease(root = APP_ROOT) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const version = String(pkg.version || '').trim();
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`유효하지 않은 버전 형식입니다: ${version}`);
  }

  const releaseDir = path.join(root, 'release');
  fs.mkdirSync(releaseDir, { recursive: true });

  const assetName = `hanmail-share-box-v${version}.zip`;
  const zipPath = path.join(releaseDir, assetName);
  const versionJsonPath = path.join(releaseDir, 'version.json');

  const zip = new JSZip();
  for (const rel of INCLUDE_PATHS) {
    const full = path.join(root, rel);
    if (fs.existsSync(full)) {
      addToZip(zip, full, rel);
    }
  }

  const zipBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  fs.writeFileSync(zipPath, zipBuf);

  const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');
  const meta = {
    version,
    tag: `v${version}`,
    assetName,
    sha256,
    size: zipBuf.length,
    publishedAt: new Date().toISOString(),
  };
  fs.writeFileSync(versionJsonPath, JSON.stringify(meta, null, 2), 'utf8');
  console.log(`릴리스 패키지를 만들었습니다: ${zipPath} (${(zipBuf.length / 1024).toFixed(1)}KB, sha256=${sha256.slice(0, 12)}…)`);
  return { zipPath, versionJsonPath, meta };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await packageRelease();
}
