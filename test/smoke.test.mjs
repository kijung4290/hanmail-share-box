import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import * as kordoc from 'kordoc';
import JSZip from 'jszip';
import { classifyMail, sanitizeSegment, isPathInside } from '../lib/classifier.mjs';
import { ensureConvertedPreview, getPreviewDescriptor } from '../lib/converter.mjs';
import { getTailscaleStatus } from '../lib/tailscale.mjs';
import { applyUpdateFromRelease, checkForUpdate, compareVersions } from '../lib/updater.mjs';
import { packageRelease } from '../build/package-release.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('분류기 및 파일명 안전화', () => {
  const c1 = classifyMail({ subject: '[협조] 2026년 사업 예산 정산 요청', from: 'test@wonju.go.kr', text: '첨부 확인', attachments: [{ filename: '정산내역.xlsx' }] });
  assert.equal(c1.id, 'official');

  const c2 = classifyMail({ subject: '12월 지출 결의서', from: 'a@b.com', text: '영수증 첨부', attachments: [{ filename: '영수증.xlsx' }] });
  assert.equal(c2.id, 'finance');

  assert.equal(sanitizeSegment('a/b:c*d?e"f<g>h|i'), 'a_b_c_d_e_f_g_h_i');
  assert.equal(sanitizeSegment('CON'), '_CON');
  assert.equal(isPathInside('C:/a/b', 'C:/a/b/c.txt'), true);
  assert.equal(isPathInside('C:/a/b', 'C:/a/other.txt'), false);
});

test('kordoc 로컬 변환 (HWPX, CSV, MD)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hanmail-conv-'));
  try {
    const hwpxBuf = await kordoc.markdownToHwpx('# 안내문\n\n테스트 **본문**입니다.\n\n| 항목 | 내용 |\n|---|---|\n| 일시 | 2026-12-21 |\n');
    const hwpxPath = path.join(tmp, 'sample.hwpx');
    fs.writeFileSync(hwpxPath, Buffer.from(hwpxBuf));
    const r1 = await ensureConvertedPreview(hwpxPath, path.join(tmp, 'out'), 'a1', 'sample.hwpx', 'default', true);
    assert.equal(r1.ok, true);
    const html1 = fs.readFileSync(r1.outPath, 'utf8');
    assert.match(html1, /안내문|svg/i);

    const r1Text = await ensureConvertedPreview(hwpxPath, path.join(tmp, 'out'), 'a1', 'sample.hwpx', 'text', true);
    assert.equal(r1Text.ok, true);
    assert.match(fs.readFileSync(r1Text.outPath, 'utf8'), /2026-12-21/);

    const csvPath = path.join(tmp, 'data.csv');
    fs.writeFileSync(csvPath, '이름,부서,금액\n홍길동,행복1팀,"10,000"\n', 'utf8');
    const r2 = await ensureConvertedPreview(csvPath, path.join(tmp, 'out'), 'a2', 'data.csv', 'default', true);
    assert.equal(r2.ok, true);
    assert.match(fs.readFileSync(r2.outPath, 'utf8'), /<th>이름<\/th>/);
    assert.match(fs.readFileSync(r2.outPath, 'utf8'), /10,000/);

    // XLSX 다중 시트 뷰어 검증 (순수 CSS 탭, <script> 없음)
    const xlZip = new JSZip();
    xlZip.file('xl/workbook.xml', `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="예산안" sheetId="1" r:id="rId1"/><sheet name="비고" sheetId="2" r:id="rId2"/></sheets></workbook>`);
    xlZip.file('xl/_rels/workbook.xml.rels', `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>`);
    xlZip.file('xl/sharedStrings.xml', `<sst><si><t>항목</t></si><si><t>간식비</t></si></sst>`);
    xlZip.file('xl/worksheets/sheet1.xml', `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>50000</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><f>B1*2</f><v>100000</v></c></row></sheetData></worksheet>`);
    xlZip.file('xl/worksheets/sheet2.xml', `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>확인완료</t></is></c></row></sheetData></worksheet>`);
    const xlPath = path.join(tmp, 'budget.xlsx');
    fs.writeFileSync(xlPath, await xlZip.generateAsync({ type: 'nodebuffer' }));
    const rXl = await ensureConvertedPreview(xlPath, path.join(tmp, 'out'), 'a3', 'budget.xlsx', 'default', true);
    assert.equal(rXl.ok, true);
    assert.equal(rXl.renderer, 'smartoffice-sheet');
    const xlHtml = fs.readFileSync(rXl.outPath, 'utf8');
    assert.match(xlHtml, /예산안/);
    assert.match(xlHtml, /비고/);
    assert.match(xlHtml, /간식비/);
    assert.match(xlHtml, /확인완료/);
    assert.equal(xlHtml.includes('<script'), false);

    // PPTX 16:9 슬라이드 카드 뷰어 검증 (제목·표·발표자 노트, <script> 없음)
    const pptZip = new JSZip();
    pptZip.file('ppt/presentation.xml', `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`);
    pptZip.file('ppt/_rels/presentation.xml.rels', `<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>`);
    pptZip.file('ppt/slides/slide1.xml', `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>사업 안내 슬라이드</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:txBody><a:p><a:pPr lvl="1"/><a:r><a:t>세부 내용 테스트</a:t></a:r></a:p></p:txBody></p:sp><a:tbl><a:tr><a:tc><a:p><a:r><a:t>구분</a:t></a:r></a:p></a:tc><a:tc><a:p><a:r><a:t>내용</a:t></a:r></a:p></a:tc></a:tr><a:tr><a:tc><a:p><a:r><a:t>일시</a:t></a:r></a:p></a:tc><a:tc><a:p><a:r><a:t>12월 21일</a:t></a:r></a:p></a:tc></a:tr></a:tbl></p:spTree></p:cSld></p:sld>`);
    pptZip.file('ppt/slides/_rels/slide1.xml.rels', `<Relationships><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>`);
    pptZip.file('ppt/notesSlides/notesSlide1.xml', `<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>발표 메모 테스트</a:t></a:r></a:p></p:notes>`);
    const pptPath = path.join(tmp, 'deck.pptx');
    fs.writeFileSync(pptPath, await pptZip.generateAsync({ type: 'nodebuffer' }));
    const rPpt = await ensureConvertedPreview(pptPath, path.join(tmp, 'out'), 'a4', 'deck.pptx', 'default', true);
    assert.equal(rPpt.ok, true);
    assert.equal(rPpt.renderer, 'smartoffice-slides');
    const pptHtml = fs.readFileSync(rPpt.outPath, 'utf8');
    assert.match(pptHtml, /사업 안내 슬라이드/);
    assert.match(pptHtml, /12월 21일/);
    assert.match(pptHtml, /발표 메모 테스트/);
    assert.equal(pptHtml.includes('<script'), false);

    // 구버전 바이너리 .ppt / .doc는 unsupported로 깔끔하게 구분
    assert.equal(getPreviewDescriptor('old.ppt').mode, 'unsupported');
    assert.equal(getPreviewDescriptor('old.doc').mode, 'unsupported');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Tailscale 상태 조회는 기존 443 포트를 보호한다', async () => {
  const ts = await getTailscaleStatus({ localPort: 8799, httpsPort: 8443 });
  assert.equal(typeof ts.installed, 'boolean');
  if (ts.installed) {
    assert.ok(ts.commands.funnel.includes('--https=8443'));
    assert.ok(!ts.commands.funnel.includes('--https=443'));
  }
});

test('서버 통합 테스트: 로컬/외부 차단, 파일 업로드, 공유 링크, PIN, 다운로드 제한, 폐기, EML', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'hanmail-srv-'));
  const port = 18799;
  const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    env: { ...process.env, HANMAIL_SHARE_DATA: tmpData, HANMAIL_SHARE_PORT: String(port), HANMAIL_DISABLE_AUTO_TAILSCALE: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server start timeout')), 8000);
    child.stdout.on('data', d => {
      if (String(d).includes('실행 중')) { clearTimeout(timer); resolve(); }
    });
    child.stderr.on('data', d => process.stderr.write(d));
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`server exited ${code}`)); });
  });

  const base = `http://127.0.0.1:${port}`;
  try {
    // 1) 로컬 관리 화면 접근 허용
    const bootRes = await fetch(`${base}/api/admin/bootstrap`);
    assert.equal(bootRes.status, 200);

    // 2) 외부 프록시 헤더가 있는 요청은 관리 화면 전면 차단 (403)
    const blocked1 = await fetch(`${base}/api/admin/bootstrap`, { headers: { 'Tailscale-Funnel-Request': '?1' } });
    assert.equal(blocked1.status, 403);
    const blocked2 = await fetch(`${base}/`, { headers: { 'X-Forwarded-For': '203.0.113.9' } });
    assert.equal(blocked2.status, 403);

    // 3) HWPX + CSV 직접 추가 및 자동 변환
    const hwpxBuf = Buffer.from(await kordoc.markdownToHwpx('# 테스트 공문\n\n공유 링크 미리보기 검증용 문서입니다.'));
    const upRes = await fetch(`${base}/api/admin/import/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '공문 안내 테스트',
        body: '안녕하세요, 붙임파일을 확인해 주세요.',
        files: [
          { filename: '안내문.hwpx', contentType: 'application/hwp+zip', base64: hwpxBuf.toString('base64') },
          { filename: '예산표.csv', contentType: 'text/csv', base64: Buffer.from('항목,금액\n간식,50000\n').toString('base64') },
        ],
      }),
    });
    assert.equal(upRes.status, 200);
    const upData = await upRes.json();
    const mail = upData.mail;
    assert.equal(mail.attachments.length, 2);
    assert.equal(mail.attachments[0].converted, true);
    assert.equal(mail.attachments[1].converted, true);

    // 4) EML 파일 가져오기
    const eml = [
      'From: "원주시청" <noreply@wonju.go.kr>',
      'To: <me@hanmail.net>',
      'Subject: =?UTF-8?B?7JWI64K0IOqzteusuCDthYzsiqTtirg=?=',
      'Date: Mon, 21 Dec 2026 09:00:00 +0900',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      '다음 한메일 EML 가져오기 테스트입니다.',
    ].join('\r\n');
    const emlRes = await fetch(`${base}/api/admin/import/eml`, {
      method: 'POST',
      headers: { 'X-Filename': encodeURIComponent('공문테스트.eml') },
      body: Buffer.from(eml, 'utf8'),
    });
    assert.equal(emlRes.status, 200);
    const emlData = await emlRes.json();
    assert.equal(emlData.skipped, false);
    assert.equal(emlData.mail.category.id, 'official');

    // 5) 열람 전용 + PIN 보호 공유 링크 생성
    const shareRes = await fetch(`${base}/api/admin/shares`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mailId: mail.id,
        title: '보호된 안내문',
        includeBody: true,
        attachmentIds: [mail.attachments[0].id],
        expiresHours: 24,
        pin: '1234',
        allowDownload: false,
      }),
    });
    assert.equal(shareRes.status, 200);
    const { share } = await shareRes.json();

    // 6) 외부 프록시 헤더가 있어도 /s/<token> 페이지는 열리고, API는 PIN 요구(401)
    const pageRes = await fetch(`${base}/s/${share.token}`, { headers: { 'Tailscale-Funnel-Request': '?1' } });
    assert.equal(pageRes.status, 200);
    const lockedRes = await fetch(`${base}/api/s/${share.token}`, { headers: { 'Tailscale-Funnel-Request': '?1' } });
    assert.equal(lockedRes.status, 401);
    const lockedJson = await lockedRes.json();
    assert.equal(lockedJson.needsPin, true);

    // 7) 틀린 PIN 차단 → 맞는 PIN으로 해제
    const badPin = await fetch(`${base}/api/s/${share.token}/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Tailscale-Funnel-Request': '?1' },
      body: JSON.stringify({ pin: '9999' }),
    });
    assert.equal(badPin.status, 401);

    const goodPin = await fetch(`${base}/api/s/${share.token}/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Tailscale-Funnel-Request': '?1' },
      body: JSON.stringify({ pin: '1234' }),
    });
    assert.equal(goodPin.status, 200);
    const setCookie = goodPin.headers.get('set-cookie');
    assert.ok(setCookie);
    const cookiePair = setCookie.split(';')[0];

    // 8) 해제 후 공유 메타·본문·첨부 미리보기 조회 가능, 미포함 파일 및 다운로드는 403
    const infoRes = await fetch(`${base}/api/s/${share.token}`, { headers: { Cookie: cookiePair } });
    assert.equal(infoRes.status, 200);
    const info = await infoRes.json();
    assert.equal(info.attachments.length, 1);

    const previewRes = await fetch(`${base}/api/s/${share.token}/attachments/${mail.attachments[0].id}`, { headers: { Cookie: cookiePair } });
    assert.equal(previewRes.status, 200);
    const previewHtml = await previewRes.text();
    assert.match(previewHtml, /테스트 공문|svg/i);

    const dlBlocked = await fetch(`${base}/api/s/${share.token}/attachments/${mail.attachments[0].id}?download=1`, { headers: { Cookie: cookiePair } });
    assert.equal(dlBlocked.status, 403);

    const otherAttBlocked = await fetch(`${base}/api/s/${share.token}/attachments/${mail.attachments[1].id}`, { headers: { Cookie: cookiePair } });
    assert.equal(otherAttBlocked.status, 403);

    // 9) 공문 접수 도장 기본값은 모두 비어 있고, 설정에서 사용자가 직접 편집 가능해야 함
    const bootJson = await (await fetch(`${base}/api/admin/bootstrap`)).json();
    assert.equal(bootJson.config.receipt.directorDefault, '');
    assert.equal(bootJson.config.receipt.line1, '');
    assert.equal(bootJson.config.receipt.line2, '');
    assert.equal(bootJson.config.receipt.line3, '');
    assert.equal(bootJson.config.receipt.defaultReceiver, '');
    assert.deepEqual(bootJson.config.receipt.teams, []);

    // 설정에서 결재선과 팀 목록 등록 (가상 테스트 데이터)
    const cfgRes = await fetch(`${base}/api/admin/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        receipt: {
          nextNumber: 209,
          line1: '부장 가상A',
          line2: '과장 가상B',
          teams: [
            { id: 't1', name: '가상1팀', shortName: '가상1', leader: '홍길동' },
            { id: 't2', name: '가상2팀', shortName: '가상2', leader: '김철수' },
          ],
        },
      }),
    });
    assert.equal(cfgRes.status, 200);

    // 첫 접수 (번호 209 자동 채번 → 다음 번호는 210으로 자동 상승)
    const rc1Res = await fetch(`${base}/api/admin/mails/${mail.id}/receipt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        receivedAt: '2026-05-11T16:00',
        teamId: 't2',
        director: '관장확인',
        receiver: '접수자A',
      }),
    });
    assert.equal(rc1Res.status, 200);
    const rc1Data = await rc1Res.json();
    assert.equal(rc1Data.mail.receipt.number, '209');
    assert.equal(rc1Data.mail.receipt.manager, '김철수');
    assert.equal(rc1Data.mail.receipt.line1, '부장 가상A');
    assert.equal(rc1Data.mail.receipt.line2, '과장 가상B');
    assert.equal(rc1Data.nextReceiptNumber, 210);

    // 두 번째 접수 (번호 비움 → 210 자동 채번)
    const rc2Res = await fetch(`${base}/api/admin/mails/${emlData.mail.id}/receipt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ teamId: 't1', receiver: '접수자B' }),
    });
    assert.equal(rc2Res.status, 200);
    const rc2Data = await rc2Res.json();
    assert.equal(rc2Data.mail.receipt.number, '210');
    assert.equal(rc2Data.mail.receipt.manager, '홍길동');

    // 대장 순서 및 CSV 내보내기 확인
    const ledgerRes = await (await fetch(`${base}/api/admin/receipts`)).json();
    assert.deepEqual(ledgerRes.items.map(i => i.receipt.number), ['209', '210']);
    const csvText = await (await fetch(`${base}/api/admin/receipts.csv`)).text();
    assert.match(csvText, /209/);
    assert.match(csvText, /김철수/);
    assert.match(csvText, /과장 가상B/);

    // 공유 링크에서 공문 접수 도장 포함 확인
    const rcShareRes = await fetch(`${base}/api/admin/shares`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mailId: mail.id, includeBody: true, includeReceipt: true, attachmentIds: [] }),
    });
    const rcShare = (await rcShareRes.json()).share;
    const rcShareInfo = await (await fetch(`${base}/api/s/${rcShare.token}`)).json();
    assert.equal(rcShareInfo.receipt.number, '209');
    assert.equal(rcShareInfo.receipt.receiver, '접수자A');

    // 10) 공문 발송 자동 번호(원주사 2026-001) + 외부 직원용 /desk/<token> 포털 검증
    assert.equal(bootJson.nextDispatch.docNumber, `원주사 ${new Date().getFullYear()}-001`);
    const dlCreateRes = await fetch(`${base}/api/admin/desk-links`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '직원 포털 테스트', allowReceipt: true, allowDispatch: true, allowViewHistory: true, pin: '5678' }),
    });
    assert.equal(dlCreateRes.status, 200);
    const deskLink = (await dlCreateRes.json()).link;

    // 외부 요청으로 /desk/<token> 열기 & PIN 검증
    assert.equal((await fetch(`${base}/desk/${deskLink.token}`, { headers: { 'Tailscale-Funnel-Request': '?1' } })).status, 200);
    assert.equal((await fetch(`${base}/api/desk/${deskLink.token}`, { headers: { 'Tailscale-Funnel-Request': '?1' } })).status, 401);
    assert.equal((await fetch(`${base}/api/desk/${deskLink.token}/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Tailscale-Funnel-Request': '?1' },
      body: JSON.stringify({ pin: '0000' }),
    })).status, 401);
    const dlUnlock = await fetch(`${base}/api/desk/${deskLink.token}/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Tailscale-Funnel-Request': '?1' },
      body: JSON.stringify({ pin: '5678' }),
    });
    assert.equal(dlUnlock.status, 200);
    const deskCookie = dlUnlock.headers.get('set-cookie').split(';')[0];

    // 외부 포털에서 접수 등록 (번호 자동 → 211, 팀 t2 → 김철수 자동, 파일 첨부)
    const extRcRes = await fetch(`${base}/api/desk/${deskLink.token}/receipt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: deskCookie, 'Tailscale-Funnel-Request': '?1' },
      body: JSON.stringify({
        subject: '외부 포털 접수 테스트',
        fromName: '테스트기관',
        teamId: 't2',
        receiver: '직원C',
        file: { filename: '접수공문.txt', contentType: 'text/plain', base64: Buffer.from('테스트내용', 'utf8').toString('base64') },
      }),
    });
    assert.equal(extRcRes.status, 200);
    const extRc = await extRcRes.json();
    assert.equal(extRc.item.receipt.number, '211');
    assert.equal(extRc.item.receipt.manager, '김철수');
    assert.ok(extRc.item.attachment?.id);

    // 외부 포털에서 발송 등록 (원주사 2026-001 자동, 팀 t1 → 홍길동 자동)
    const extDp1Res = await fetch(`${base}/api/desk/${deskLink.token}/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: deskCookie, 'Tailscale-Funnel-Request': '?1' },
      body: JSON.stringify({
        target: '원주시청',
        title: '협조 공문 발송 테스트',
        method: '전자문서',
        teamId: 't1',
        sender: '직원D',
      }),
    });
    assert.equal(extDp1Res.status, 200);
    const extDp1 = await extDp1Res.json();
    const yr = new Date().getFullYear();
    assert.equal(extDp1.item.docNumber, `원주사 ${yr}-001`);
    assert.equal(extDp1.item.manager, '홍길동');
    assert.equal(extDp1.nextDispatch.docNumber, `원주사 ${yr}-002`);

    // 발송 CSV 내보내기 확인
    const dpCsv = await (await fetch(`${base}/api/admin/dispatches.csv`)).text();
    assert.match(dpCsv, new RegExp(`원주사 ${yr}-001`));
    assert.match(dpCsv, /원주시청/);
    assert.match(dpCsv, /전자문서/);

    // 파일 다운로드 확인 & 링크 폐기 후 410
    const dlFileRes = await fetch(`${base}/api/desk/${deskLink.token}/files/${extRc.item.attachment.id}`, { headers: { Cookie: deskCookie } });
    assert.equal(dlFileRes.status, 200);
    assert.equal(await dlFileRes.text(), '테스트내용');

    assert.equal((await fetch(`${base}/api/admin/desk-links/${deskLink.token}/revoke`, { method: 'POST' })).status, 200);
    assert.equal((await fetch(`${base}/api/desk/${deskLink.token}`, { headers: { Cookie: deskCookie } })).status, 410);

    // 11) 전자결재 포털(/portal): 계정별 팀 격리 + 순차 결재 + 도장 자동 반영 검증
    assert.equal((await fetch(`${base}/portal`, { headers: { 'Tailscale-Funnel-Request': '?1' } })).status, 200);
    assert.equal((await fetch(`${base}/api/portal/me`, { headers: { 'Tailscale-Funnel-Request': '?1' } })).status, 401);

    // 계정 4개 생성: 관장, 부장, 팀1장, 팀2장 (모두 가상 데이터)
    const mkUser = async (payload) => {
      const r = await fetch(`${base}/api/admin/users`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(r.status, 200);
      return (await r.json()).user;
    };
    const uDir = await mkUser({ username: 'dir01', password: 'password1', displayName: '가상관장', title: '관장', role: 'director' });
    const uMgr2 = await mkUser({ username: 'mgr01', password: 'password1', displayName: '가상부장', title: '부장', role: 'manager2' });
    const uT1 = await mkUser({ username: 'team1', password: 'password1', displayName: '홍길동', title: '팀장', role: 'team_lead', teamId: 't1', teamName: '가상1팀' });
    const uT2 = await mkUser({ username: 'team2', password: 'password1', displayName: '김철수', title: '팀장', role: 'team_lead', teamId: 't2', teamName: '가상2팀' });
    assert.ok(uDir.id && uMgr2.id && uT1.id && uT2.id);

    // mail.id는 팀 t2 (김철수)로 접수됨(#209) → 결재선 상신 (관장 → 부장 → 팀2장)
    const submitRes = await fetch(`${base}/api/admin/receipts/mail_${mail.id}/approval/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        steps: [
          { slot: 'director', label: '관장', approverId: uDir.id },
          { slot: 'line1', label: '부장', approverId: uMgr2.id },
          { slot: 'manager', label: '담당팀장', approverId: uT2.id },
        ],
      }),
    });
    assert.equal(submitRes.status, 200);

    const loginPortal = async (username, password) => {
      const r = await fetch(`${base}/api/portal/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Tailscale-Funnel-Request': '?1' },
        body: JSON.stringify({ username, password }),
      });
      assert.equal(r.status, 200);
      return r.headers.get('set-cookie').split(';')[0];
    };

    const ckT1 = await loginPortal('team1', 'password1');
    const ckT2 = await loginPortal('team2', 'password1');
    const ckDir = await loginPortal('dir01', 'password1');
    const ckMgr2 = await loginPortal('mgr01', 'password1');

    // 팀1장은 팀2의 문서(mail_...)와 본문/첨부/발송내역에 접근 불가(403)!
    assert.equal((await fetch(`${base}/api/portal/docs/mail_${mail.id}`, { headers: { Cookie: ckT1, 'Tailscale-Funnel-Request': '?1' } })).status, 403);
    assert.equal((await fetch(`${base}/api/portal/docs/mail_${mail.id}/body`, { headers: { Cookie: ckT1 } })).status, 403);
    const t1DpList = await (await fetch(`${base}/api/portal/dispatches`, { headers: { Cookie: ckT1 } })).json();
    assert.equal(t1DpList.items.length, 1); // 팀1 자신의 발송만 보임
    const t2DpList = await (await fetch(`${base}/api/portal/dispatches`, { headers: { Cookie: ckT2 } })).json();
    assert.equal(t2DpList.items.length, 0); // 팀2에는 팀1 발송이 보이지 않음!

    // 부장은 관장보다 먼저 결재 불가(403)!
    assert.equal((await fetch(`${base}/api/portal/docs/mail_${mail.id}/decide`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ckMgr2 },
      body: JSON.stringify({ decision: 'approve' }),
    })).status, 403);

    // 순차 결재: 관장 승인(지시사항 포함) → 부장 승인 → 팀2장 승인
    assert.equal((await fetch(`${base}/api/portal/docs/mail_${mail.id}/decide`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ckDir },
      body: JSON.stringify({ decision: 'approve', comment: '적극 검토 바람' }),
    })).status, 200);
    assert.equal((await fetch(`${base}/api/portal/docs/mail_${mail.id}/decide`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ckMgr2 },
      body: JSON.stringify({ decision: 'approve' }),
    })).status, 200);
    const finalDec = await (await fetch(`${base}/api/portal/docs/mail_${mail.id}/decide`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ckT2 },
      body: JSON.stringify({ decision: 'approve' }),
    })).json();
    assert.equal(finalDec.receipt.approval.status, 'approved');
    assert.equal(finalDec.receipt.instruction, '적극 검토 바람');
    assert.match(finalDec.receipt.director, /가상관장 ✓/);
    assert.match(finalDec.receipt.line1, /가상부장 ✓/);

    // 12) 공유 링크 폐기(410) → 외부 재열람 요청 → 관리자 링크 살리기(복구 후 200)
    const revokeRes = await fetch(`${base}/api/admin/shares/${share.token}/revoke`, { method: 'POST' });
    assert.equal(revokeRes.status, 200);
    const afterRevokeRes = await fetch(`${base}/api/s/${share.token}`, { headers: { Cookie: cookiePair } });
    assert.equal(afterRevokeRes.status, 410);
    const afterRevokeJson = await afterRevokeRes.json();
    assert.equal(afterRevokeJson.canRequestRenew, true);

    const renewReqRes = await fetch(`${base}/api/s/${share.token}/request-renew`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Tailscale-Funnel-Request': '?1' },
      body: JSON.stringify({ name: '외부담당자', reason: '추가 확인 요청' }),
    });
    assert.equal(renewReqRes.status, 200);

    const bootAfterRenew = await (await fetch(`${base}/api/admin/bootstrap`)).json();
    const pendingShare = bootAfterRenew.shares.find(s => s.token === share.token);
    assert.equal(pendingShare.pendingRenew, true);
    assert.equal(pendingShare.renewRequests[0].name, '외부담당자');

    const reviveRes = await fetch(`${base}/api/admin/shares/${share.token}/revive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expiresHours: 72 }),
    });
    assert.equal(reviveRes.status, 200);
    const revivedShare = (await reviveRes.json()).share;
    assert.equal(revivedShare.active, true);
    assert.equal(revivedShare.pendingRenew, false);

    // 같은 링크가 다시 살아나 정상 열람됨!
    const afterRevive = await fetch(`${base}/api/s/${share.token}`, { headers: { Cookie: cookiePair } });
    assert.equal(afterRevive.status, 200);
  } finally {
    child.kill();
    await new Promise(r => child.on('exit', r));
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('릴리스 패키징 및 GitHub 업데이트(SHA-256 검증·data 보존)', async () => {
  assert.equal(compareVersions('1.0.1', '1.0.0'), 1);
  assert.equal(compareVersions('v1.2.0', '1.1.9'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.0.0', '1.0.2'), -1);

  // 격리된 임시 가짜 설치본에서 릴리스 ZIP 생성 → data/가 ZIP에 섞이지 않고 업데이트 후 보존되는지 검증
  const tmpWork = fs.mkdtempSync(path.join(os.tmpdir(), 'hanmail-upd-'));
  try {
    const srcApp = path.join(tmpWork, 'src');
    const dstApp = path.join(tmpWork, 'dst');
    fs.mkdirSync(path.join(srcApp, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(srcApp, 'data'), { recursive: true });
    fs.mkdirSync(path.join(dstApp, 'data'), { recursive: true });

    fs.writeFileSync(path.join(srcApp, 'package.json'), JSON.stringify({ name: 'hanmail-share-box', version: '1.1.0', repository: 'https://github.com/kijung4290/hanmail-share-box.git' }));
    fs.writeFileSync(path.join(srcApp, 'server.mjs'), '// v1.1.0');
    fs.writeFileSync(path.join(srcApp, 'data', 'secret.txt'), 'SHOULD_NOT_BE_PACKAGED');

    const { zipPath, meta } = await packageRelease(srcApp);
    const zipBuf = fs.readFileSync(zipPath);

    // 대상 앱 (구버전 1.0.0 + 기존 사용자 data/)
    fs.writeFileSync(path.join(dstApp, 'package.json'), JSON.stringify({ name: 'hanmail-share-box', version: '1.0.0', repository: 'https://github.com/kijung4290/hanmail-share-box.git' }));
    fs.writeFileSync(path.join(dstApp, 'server.mjs'), '// v1.0.0');
    fs.writeFileSync(path.join(dstApp, 'data', 'keep.txt'), 'MY_PRIVATE_DATA');

    const makeMockFetch = (shaOverride = meta.sha256) => async (url) => {
      if (url.includes('/releases/latest')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tag_name: 'v1.1.0',
            name: '한메일 공유함 v1.1.0',
            body: '테스트 업데이트',
            html_url: 'https://github.com/kijung4290/hanmail-share-box/releases/tag/v1.1.0',
            assets: [
              { name: meta.assetName, browser_download_url: 'https://example.test/release.zip', size: meta.size },
              { name: 'version.json', browser_download_url: 'https://example.test/version.json' },
            ],
          }),
        };
      }
      if (url.endsWith('version.json')) {
        return { ok: true, status: 200, json: async () => ({ ...meta, sha256: shaOverride }) };
      }
      if (url.endsWith('release.zip')) {
        return { ok: true, status: 200, arrayBuffer: async () => zipBuf };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    const chk = await checkForUpdate({ root: dstApp, fetchImpl: makeMockFetch() });
    assert.equal(chk.ok, true);
    assert.equal(chk.hasUpdate, true);
    assert.equal(chk.latestVersion, '1.1.0');

    // 변조된 SHA-256은 차단되어야 함
    await assert.rejects(
      () => applyUpdateFromRelease({ root: dstApp, fetchImpl: makeMockFetch('0'.repeat(64)), runNpmInstall: false }),
      /무결성/
    );

    // 정상 업데이트 적용 → 버전 갱신 + data/ 보존 + 소스 data/는 미포함
    const applied = await applyUpdateFromRelease({ root: dstApp, fetchImpl: makeMockFetch(), runNpmInstall: false });
    assert.equal(applied.updated, true);
    assert.equal(applied.newVersion, '1.1.0');
    assert.equal(fs.readFileSync(path.join(dstApp, 'server.mjs'), 'utf8'), '// v1.1.0');
    assert.equal(fs.readFileSync(path.join(dstApp, 'data', 'keep.txt'), 'utf8'), 'MY_PRIVATE_DATA');
    assert.equal(fs.existsSync(path.join(dstApp, 'data', 'secret.txt')), false);
  } finally {
    fs.rmSync(tmpWork, { recursive: true, force: true });
  }
});
