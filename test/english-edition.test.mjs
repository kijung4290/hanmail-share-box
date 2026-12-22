import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { createTranslator, makeEnglishEdition } from '../build/make-en.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const HANGUL = /[가-힣]/;
// 번역이 빠졌거나 판별 설정 대상이 사라졌으면 여기서 예외가 난다
const { outDir, unused } = makeEnglishEdition();

test('번역기는 더 긴 한글 문장의 일부를 바꾸지 않는다', () => {
  const { translate } = createTranslator({ '접수': 'Incoming', '접수 대장': 'Incoming register' });
  assert.equal(translate('<b>접수</b> 접수번호'), '<b>Incoming</b> 접수번호');
  assert.equal(translate('접수 등록'), '접수 등록');
  assert.equal(translate('접수 대장'), 'Incoming register');
});

test('영어판 소스는 문법 오류가 없고 쓰이지 않는 번역이 없다', () => {
  assert.deepEqual(unused, []);
  for (const dir of ['', 'lib', 'public', 'electron']) {
    for (const name of fs.readdirSync(path.join(outDir, dir))) {
      if (/\.(mjs|cjs|js)$/.test(name)) execFileSync(process.execPath, ['--check', path.join(outDir, dir, name)]);
    }
  }
});

test('두 판의 앱 ID·설치 이름·데이터 폴더·업데이트 파일이 겹치지 않는다', () => {
  const ko = require('../package.json').build;
  const en = require('../build/electron-builder.en.cjs');
  assert.notEqual(en.appId, ko.appId);
  assert.notEqual(en.extraMetadata.name, require('../package.json').name);
  assert.notEqual(en.nsis.artifactName, ko.nsis.artifactName);
  assert.notEqual(en.win.executableName, ko.win.executableName);
  assert.equal(en.publish.channel, 'latest-en');
  assert.equal(ko.publish.channel, undefined);
  const main = fs.readFileSync(path.join(outDir, 'electron', 'main.cjs'), 'utf8');
  assert.ok(main.includes(en.appId));
  assert.ok(!main.includes('IljallabGongmunPostOffice'));
});

test('영어판은 한글판 ZIP으로 업데이트하지 않는다', async () => {
  const { checkForUpdate } = await import(pathToFileURL(path.join(outDir, 'lib', 'updater.mjs')).href);
  const info = await checkForUpdate({
    root: outDir,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ tag_name: 'v99.0.0', assets: [{ name: 'hanmail-share-box-v99.0.0.zip', browser_download_url: 'x', size: 1 }] }),
    }),
  });
  assert.equal(info.hasUpdate, true);
  assert.equal(info.desktop, true);
  assert.equal(info.asset, null);
});

test('영어판 서버: 화면·기본값·오류·CSV가 영어이고 접수가 동작한다', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'postoffice-en-'));
  const base = 'http://127.0.0.1:18798';
  const child = spawn(process.execPath, [path.join(outDir, 'server.mjs')], {
    env: { ...process.env, HANMAIL_SHARE_DATA: data, HANMAIL_SHARE_PORT: '18798', HANMAIL_DISABLE_AUTO_TAILSCALE: '1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const post = (url, body) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('server start timeout')), 8000);
      child.stdout.on('data', d => { if (String(d).includes('server running')) { clearTimeout(timer); resolve(); } });
      child.on('exit', code => { clearTimeout(timer); reject(new Error(`server exited ${code}`)); });
    });
    for (const url of ['/', '/portal', '/s/none', '/desk/none', '/app.js', '/api/s/none', '/api/desk/none', '/api/admin/receipts.csv', '/api/admin/dispatches.csv']) {
      assert.doesNotMatch(await (await fetch(base + url)).text(), HANGUL, url);
    }
    const boot = await (await fetch(`${base}/api/admin/bootstrap`)).json();
    // 기기 이름과 폴더 경로는 PC마다 다른 값이라 검사하지 않는다
    assert.doesNotMatch(JSON.stringify({ ...boot, dataDir: '', tailscale: { ...boot.tailscale, hostName: '' } }), HANGUL);
    assert.equal(boot.config.hanmail.host, 'imap.gmail.com');
    assert.match(boot.nextDispatch.docNumber, /^OUT \d{4}-001$/);

    const cfg = await (await post('/api/admin/config', { receipt: { teams: [{ id: 't1', name: 'Outreach Team', leader: 'Alex' }] } })).json();
    assert.equal(cfg.config.receipt.teams[0].shortName, 'Outreach');

    const res = await post('/api/admin/import/files', {
      title: 'Invoice for December', body: 'Payment details attached.',
      files: [{ filename: 'budget.csv', contentType: 'text/csv', base64: Buffer.from('Item,Amount\nSnacks,50\n').toString('base64') }],
    });
    assert.equal(res.status, 200);
    const { mail } = await res.json();
    assert.equal(mail.category.id, 'finance');
    assert.doesNotMatch(JSON.stringify(mail), HANGUL);
    const preview = await (await fetch(`${base}/api/admin/mails/${mail.id}/attachments/${mail.attachments[0].id}`)).text();
    assert.match(preview, /Snacks/);
    assert.doesNotMatch(preview, HANGUL);
    const rc = await (await post(`/api/admin/mails/${mail.id}/receipt`, { teamId: 't1' })).json();
    assert.equal(rc.mail.receipt.manager, 'Alex');
  } finally {
    child.kill();
    if (child.exitCode === null) await new Promise(r => child.once('exit', r));
    fs.rmSync(data, { recursive: true, force: true });
  }
});
