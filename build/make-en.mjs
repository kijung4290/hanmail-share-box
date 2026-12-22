// 한글판 소스 + locales/en.json → dist-en/ (영어판 소스) 생성
// 번역이 빠진 한글이 하나라도 남으면 실패한다. dist-en/은 직접 고치지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HANGUL = /[가-힣]/;
const TEXT_EXT = new Set(['.mjs', '.cjs', '.js', '.html', '.css']);
const SOURCES = ['server.mjs', 'electron', 'lib', 'public', 'build/icon.ico', 'build/icon.png'];

// 두 판을 한 PC에 함께 설치해도 섞이지 않게 하는 값과, 한국 서비스 전용 기본값
const EDITION_REPLACEMENTS = {
  'electron/main.cjs': [
    ['|| 8799', '|| 8798'],
    ['kr.iljallab.GongmunPostOffice', 'kr.iljallab.PostOfficeEN'],
    ["'IljallabGongmunPostOffice'", "'IljallabPostOfficeEN'"],
    ["  migrateLegacyDataIfNeeded();\n", ''],
    // 파일 선택 버튼·날짜 입력처럼 크로미움이 그리는 문구도 영어로 고정
    ["app.setAppUserModelId(", "app.commandLine.appendSwitch('lang', 'en-US');\napp.setAppUserModelId("],
  ],
  'server.mjs': [
    ['|| 8799', '|| 8798'],
    ['hp_session', 'hp_en_session'],
  ],
  'lib/tailscale.mjs': [['localPort = 8799', 'localPort = 8798']],
  'lib/store.mjs': [["host: 'imap.daum.net'", "host: 'imap.gmail.com'"]],
  'lib/hanmail.mjs': [["|| 'imap.daum.net'", "|| 'imap.gmail.com'"]],
  'lib/updater.mjs': [
    ['const DESKTOP_ONLY = false;', 'const DESKTOP_ONLY = true;'],
    ["  '실행.cmd',\n  '업데이트.cmd',\n  '자동시작_숨김.vbs',\n", ''],
  ],
  'public/app.js': [
    ['localPort: 8799', 'localPort: 8798'],
    ["|| 'imap.daum.net'", "|| 'imap.gmail.com'"],
    ['`irm https://raw.githubusercontent.com/${repo}/main/install.ps1 | iex`', '`https://github.com/${repo}/releases/latest`'],
  ],
  'public/index.html': [
    ['example@daum.net', 'you@example.com'],
    ['imap.daum.net', 'imap.gmail.com'],
    ['irm https://raw.githubusercontent.com/kijung4290/hanmail-share-box/main/install.ps1 | iex', 'https://github.com/kijung4290/hanmail-share-box/releases/latest'],
  ],
};

const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function stripKoreanComments(src, ext) {
  let out = src.replace(/<!--[\s\S]*?-->/g, m => (HANGUL.test(m) ? '' : m))
    .replace(/^[ \t]*\/\*[\s\S]*?\*\/[ \t]*$/gm, m => (HANGUL.test(m) ? '' : m));
  if (ext === '.css') return out.replace(/\/\*[\s\S]*?\*\//g, m => (HANGUL.test(m) ? '' : m));
  if (ext === '.html') return out;
  return out.split('\n').map(line => {
    if (!HANGUL.test(line)) return line;
    if (/^\s*\/\//.test(line)) return '';
    // 줄 끝 주석: 코드와 공백으로 떨어져 있고 뒤에 따옴표가 닫히지 않은 경우만
    return line.replace(/([;,{})\]])\s+\/\/ [^`]*$/, (m, p) => (HANGUL.test(m) ? p : m));
  }).join('\n');
}

export function createTranslator(dict) {
  const keys = Object.keys(dict).sort((a, b) => b.length - a.length);
  // 앞뒤로 다른 한글이 이어지면 더 긴 문장의 일부이므로 바꾸지 않는다
  const re = new RegExp(`(?<![가-힣] ?)(?:${keys.map(escapeRegExp).join('|')})(?! ?[가-힣])`, 'g');
  const used = new Set();
  const translate = text => text.replace(re, m => { used.add(m); return dict[m]; });
  return { translate, unused: () => keys.filter(k => !used.has(k)) };
}

function listFiles(rel) {
  const full = path.join(ROOT, rel);
  if (!fs.statSync(full).isDirectory()) return [rel];
  return fs.readdirSync(full).flatMap(name => listFiles(`${rel}/${name}`));
}

export function makeEnglishEdition({ outDir = path.join(ROOT, 'dist-en') } = {}) {
  const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', 'en.json'), 'utf8'));
  const { translate, unused } = createTranslator(dict);
  const problems = [];

  for (const rel of SOURCES.flatMap(listFiles)) {
    const dst = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const ext = path.extname(rel);
    if (!TEXT_EXT.has(ext)) {
      fs.copyFileSync(path.join(ROOT, rel), dst);
      continue;
    }
    let text = fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
    for (const [from, to] of EDITION_REPLACEMENTS[rel] || []) {
      if (!text.includes(from)) problems.push(`${rel}: 판별 설정 대상을 찾지 못했습니다 → ${from.trim()}`);
      text = text.replaceAll(from, to);
    }
    text = translate(stripKoreanComments(text, ext)).replaceAll('lang="ko"', 'lang="en"');
    text.split('\n').forEach((line, i) => {
      if (HANGUL.test(line)) problems.push(`${rel}:${i + 1}: 번역 없음 → ${line.trim().slice(0, 200)}`);
    });
    if (ext === '.css') text += `\n${fs.readFileSync(path.join(ROOT, 'locales', 'en.css'), 'utf8')}`;
    fs.writeFileSync(dst, text, 'utf8');
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(outDir, 'package.json'), JSON.stringify({
    name: 'iljallab-post-office-en',
    version: pkg.version,
    private: true,
    type: pkg.type,
    main: pkg.main,
    repository: pkg.repository,
  }, null, 2), 'utf8');

  if (problems.length) {
    throw new Error(`영어판 생성 실패 (${problems.length}건)\n${problems.join('\n')}\nlocales/en.json에 번역을 추가해 주세요.`);
  }
  return { outDir, unused: unused() };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { outDir, unused } = makeEnglishEdition();
    console.log(`영어판 소스를 만들었습니다: ${outDir}`);
    if (unused.length) console.log(`쓰이지 않는 번역 ${unused.length}개: ${unused.join(' | ')}`);
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
