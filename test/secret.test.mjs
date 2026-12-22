import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../lib/store.mjs';
import { setSecretCodec } from '../lib/secret.mjs';

const fakeCodec = {
  encrypt: s => Buffer.from(s).reverse().toString('base64'),
  decrypt: s => Buffer.from(s, 'base64').reverse().toString(),
};

function withData(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postoffice-secret-'));
  const file = path.join(dir, 'config.json');
  try {
    fn(dir, file, () => JSON.parse(fs.readFileSync(file, 'utf8')));
  } finally {
    setSecretCodec(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('외부 공유는 새 설치에서 꺼져 있고, 저장된 설정은 유지된다', () => withData((dir, file) => {
  assert.equal(createStore(dir).getConfig().tailscale.autoMode, 'off');
  fs.writeFileSync(file, JSON.stringify({ tailscale: { autoMode: 'funnel' } }));
  assert.equal(createStore(dir).getConfig().tailscale.autoMode, 'funnel');
}));

test('평문 비밀번호는 시작할 때 암호화되고 다른 설정은 그대로다', () => withData((dir, file, read) => {
  fs.writeFileSync(file, JSON.stringify({ hanmail: { user: 'a@b.c', appPassword: 'plainpw' }, extra: 1 }));
  setSecretCodec(fakeCodec);
  const store = createStore(dir);
  assert.match(read().hanmail.appPassword, /^enc:v1:/);
  assert.equal(read().hanmail.user, 'a@b.c');
  assert.equal(read().extra, 1);
  assert.equal(store.getConfig().hanmail.appPassword, 'plainpw');

  store.saveConfig({ hanmail: { fetchLimit: 5 } });
  assert.equal(store.getConfig().hanmail.appPassword, 'plainpw');
  store.saveConfig({ hanmail: { appPassword: 'new pw' } });
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /newpw/);
  assert.equal(store.getConfig().hanmail.appPassword, 'newpw');
  store.saveConfig({ hanmail: { clearPassword: true } });
  assert.equal(store.getPublicConfig().hanmail.hasPassword, false);
}));

test('암호화 결과를 되풀 수 없으면 기존 비밀번호를 지우지 않는다', () => withData((dir, file, read) => {
  fs.writeFileSync(file, JSON.stringify({ hanmail: { appPassword: 'plainpw' } }));
  setSecretCodec({ encrypt: () => 'broken', decrypt: () => { throw new Error('x'); } });
  assert.equal(createStore(dir).getConfig().hanmail.appPassword, 'plainpw');
  assert.equal(read().hanmail.appPassword, 'plainpw');
}));

test('다른 PC에서 온 암호문은 미설정으로 보이고 앱은 동작한다', () => withData((dir, file) => {
  fs.writeFileSync(file, JSON.stringify({ hanmail: { appPassword: 'enc:v1:abc' } }));
  setSecretCodec({ encrypt: s => s, decrypt: () => { throw new Error('x'); } });
  assert.equal(createStore(dir).getPublicConfig().hanmail.hasPassword, false);
}));
