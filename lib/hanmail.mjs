import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import {
  buildArchiveFolderName,
  classifyMail,
  detectFileKind,
  sanitizeSegment,
  uniqueFilename,
} from './classifier.mjs';
import { buildMailBodyHtml, ensureConvertedPreview, getPreviewDescriptor } from './converter.mjs';

function extractBigFileLinks(html = '', text = '') {
  const combined = `${html}\n${text}`;
  const urls = new Set();
  const re = /https?:\/\/[^\s"'<>]+/gi;
  for (const m of combined.matchAll(re)) {
    const u = m[0].replace(/[),.;]+$/, '');
    if (/attach\.mail\.daum\.net|bigfile\.mail\.daum\.net|mail\.daum\.net\/.*(big|large|download)/i.test(u)) {
      urls.add(u);
    }
  }
  return [...urls].slice(0, 10);
}

function makeMailId(seed) {
  return crypto.createHash('sha1').update(String(seed)).digest('hex').slice(0, 12);
}

function saveParsedMail({ parsed, source, uid = null, mailbox = null, store, preConvert = true }) {
  const rules = store.getConfig().rules;
  const fromAddr = parsed.from?.value?.[0] || {};
  const fromName = (fromAddr.name || fromAddr.address || '보낸사람없음').trim();
  const fromEmail = (fromAddr.address || '').trim();
  const fromText = parsed.from?.text || fromName;
  const toText = parsed.to?.text || '';
  const subject = (parsed.subject || '(제목 없음)').trim();
  const dateIso = parsed.date ? new Date(parsed.date).toISOString() : new Date().toISOString();
  const messageId = parsed.messageId || `${source}:${mailbox || ''}:${uid || ''}:${subject}:${dateIso}`;
  const mailId = makeMailId(messageId);

  const existing = store.getMail(mailId);
  if (existing) {
    return { skipped: true, mail: existing };
  }

  const textBody = parsed.text || '';
  const htmlBody = typeof parsed.html === 'string' ? parsed.html : '';
  const bigFileLinks = extractBigFileLinks(htmlBody, textBody);

  // 인라인 CID 이미지와 일반 첨부파일 분리
  const rawAtts = Array.isArray(parsed.attachments) ? parsed.attachments : [];
  const inlineImages = [];
  const realAtts = [];
  for (const att of rawAtts) {
    const isInline = att.contentDisposition === 'inline' && att.cid && /^image\//i.test(att.contentType || '');
    if (isInline && att.content && att.content.length <= 5 * 1024 * 1024) {
      inlineImages.push({
        cid: att.cid,
        dataUri: `data:${att.contentType};base64,${att.content.toString('base64')}`,
      });
    } else {
      realAtts.push(att);
    }
  }

  const category = classifyMail(
    { subject, from: `${fromName} ${fromEmail}`, text: textBody, attachments: realAtts },
    rules
  );

  const { month, folder } = buildArchiveFolderName(dateIso, fromName, subject, mailId);
  const relDir = path.posix.join(month, sanitizeSegment(category.name, '일반', 24), folder);
  const mailDir = path.join(store.archiveDir, ...relDir.split('/'));
  const attDir = path.join(mailDir, 'attachments');
  const convDir = path.join(mailDir, 'converted');
  fs.mkdirSync(attDir, { recursive: true });
  fs.mkdirSync(convDir, { recursive: true });

  const mailStub = { id: mailId, subject, bigFileLinks };
  const safeBodyHtml = buildMailBodyHtml(mailStub, htmlBody, textBody, inlineImages);
  fs.writeFileSync(path.join(mailDir, 'body.html'), safeBodyHtml, 'utf8');
  fs.writeFileSync(path.join(mailDir, 'body.txt'), textBody, 'utf8');

  const usedNames = new Set();
  const attachments = realAtts.map((att, idx) => {
    const origName = att.filename || `첨부파일_${idx + 1}`;
    const storedName = uniqueFilename(origName, usedNames);
    const fullPath = path.join(attDir, storedName);
    const content = att.content || Buffer.alloc(0);
    fs.writeFileSync(fullPath, content);
    const kind = detectFileKind(origName);
    const preview = getPreviewDescriptor(origName);
    return {
      id: `a${idx + 1}`,
      filename: origName,
      storedName,
      contentType: att.contentType || 'application/octet-stream',
      size: content.length,
      kind: kind.kind,
      kindLabel: kind.label,
      badge: kind.badge,
      ext: kind.ext,
      previewMode: preview.mode,
      supportsTextMode: preview.supportsTextMode,
      supportsLayoutMode: preview.supportsLayoutMode,
      converted: false,
      renderer: null,
      convertError: null,
    };
  });

  const meta = {
    id: mailId,
    messageId,
    source, // 'hanmail' | 'eml' | 'upload'
    mailbox,
    uid,
    subject,
    fromName,
    fromEmail,
    fromText,
    toText,
    date: dateIso,
    importedAt: new Date().toISOString(),
    snippet: (textBody || htmlBody.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 160),
    category,
    bigFileLinks,
    relDir,
    attachments,
  };

  store.addMail(meta);

  if (preConvert && attachments.length) {
    // 비동기 백그라운드 변환 (UI가 먼저 응답을 받도록 분리하지 않고 동기 호출 측에서 await 선택 가능)
    return { skipped: false, mail: meta, attDir, convDir };
  }
  return { skipped: false, mail: meta, attDir, convDir };
}

export async function convertMailAttachments(store, mailId, variant = 'default', force = false) {
  const mail = store.getMail(mailId);
  if (!mail) return null;
  const mailDir = store.getMailDir(mail);
  if (!mailDir) return null;
  const attDir = path.join(mailDir, 'attachments');
  const convDir = path.join(mailDir, 'converted');

  const updatedAtts = [];
  for (const att of mail.attachments) {
    if (att.previewMode !== 'converted') {
      updatedAtts.push(att);
      continue;
    }
    const srcPath = path.join(attDir, att.storedName);
    if (!fs.existsSync(srcPath)) {
      updatedAtts.push({ ...att, converted: false, convertError: '원본 파일을 찾을 수 없습니다.' });
      continue;
    }
    const res = await ensureConvertedPreview(srcPath, convDir, att.id, att.filename, variant, force);
    if (res.ok) {
      updatedAtts.push({
        ...att,
        converted: true,
        renderer: res.renderer,
        convertWarning: res.warning || null,
        convertError: null,
      });
    } else {
      updatedAtts.push({
        ...att,
        converted: false,
        renderer: res.renderer,
        convertError: res.error,
      });
    }
  }
  return store.updateMail(mailId, { attachments: updatedAtts });
}

function formatImapError(err, host) {
  if (host && /^smtp\./i.test(host)) {
    return 'SMTP(보내는 메일) 서버가 입력되어 있습니다. 받는 메일 서버인 imap.daum.net (포트 993)으로 바꿔 주세요.';
  }
  const detail = [err?.message, err?.responseText, err?.code].filter(Boolean).join(' · ');
  if (err?.authenticationFailed || /auth|login|credential|password/i.test(detail)) {
    return '인증 실패: ① PC 웹 [다음 메일 → 환경설정 → IMAP/POP3]에서 "사용함"이 저장되어 있는지, ② 기존 비밀번호가 아니라 카카오계정 [2단계 인증 → 앱 비밀번호](16자리)를 정확히 입력했는지, ③ 메일 주소(@daum.net / @hanmail.net)가 맞는지 확인해 주세요.';
  }
  if (/timeout|required time/i.test(detail)) {
    return `서버(${host}) 응답 시간이 초과되었습니다. 서버 주소(imap.daum.net)와 포트(993)를 확인해 주세요.`;
  }
  return `한메일 연결 실패: ${detail || '알 수 없는 오류'}`;
}

function normalizeMailboxName(name) {
  const s = String(name || 'INBOX').trim();
  if (!s || s === '받은메일함' || s === '받은편지함' || s === '전체메일') return 'INBOX';
  return s;
}

function closeClientSafely(client) {
  try {
    if (client.authenticated && client.usable) {
      Promise.race([
        client.logout(),
        new Promise(r => setTimeout(r, 2000)),
      ]).catch(() => { try { client.close(); } catch { /* ignore */ } });
    } else {
      client.close();
    }
  } catch {
    try { client.close(); } catch { /* ignore */ }
  }
}

export async function syncHanmail(store, { limitOverride, onlyUnreadOverride } = {}) {
  const cfg = store.getConfig().hanmail;
  if (!cfg.user || !cfg.appPassword) {
    throw new Error('환경설정에서 다음 메일 주소와 카카오 앱 비밀번호를 먼저 입력해 주세요.');
  }
  if (/^smtp\./i.test(cfg.host || '')) {
    throw new Error('SMTP(보내는 메일) 서버가 입력되어 있습니다. imap.daum.net (포트 993)으로 바꿔 주세요.');
  }

  const client = new ImapFlow({
    host: cfg.host || 'imap.daum.net',
    port: Number(cfg.port || 993),
    secure: cfg.secure !== false,
    auth: {
      user: cfg.user,
      pass: cfg.appPassword,
    },
    logger: false,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  });

  const result = {
    fetched: 0,
    skipped: 0,
    converted: 0,
    errors: [],
    addedIds: [],
    mailbox: normalizeMailboxName(cfg.mailbox),
  };

  try {
    await client.connect();
    const lock = await client.getMailboxLock(result.mailbox);
    try {
      const onlyUnread = typeof onlyUnreadOverride === 'boolean' ? onlyUnreadOverride : Boolean(cfg.onlyUnread);
      const limit = Math.max(1, Math.min(200, Number(limitOverride || cfg.fetchLimit || 20)));
      const searchCriteria = onlyUnread ? { seen: false } : { all: true };
      const uids = await client.search(searchCriteria, { uid: true });
      const targetUids = uids.slice(-limit).reverse(); // 최신 메일부터

      for (const uid of targetUids) {
        try {
          const msg = await client.fetchOne(uid, { source: true, envelope: true }, { uid: true });
          if (!msg?.source) continue;
          const parsed = await simpleParser(msg.source);
          const saved = saveParsedMail({
            parsed,
            source: 'hanmail',
            uid,
            mailbox: result.mailbox,
            store,
            preConvert: true,
          });
          if (saved.skipped) {
            result.skipped++;
          } else {
            result.fetched++;
            result.addedIds.push(saved.mail.id);
            if (saved.mail.attachments.some(a => a.previewMode === 'converted')) {
              await convertMailAttachments(store, saved.mail.id);
              result.converted++;
            }
          }
        } catch (msgErr) {
          result.errors.push(`UID ${uid}: ${msgErr.message}`);
        }
      }
    } finally {
      lock.release();
    }
  } catch (err) {
    throw new Error(formatImapError(err, cfg.host));
  } finally {
    closeClientSafely(client);
  }

  return result;
}

export async function testHanmailConnection(cfgOverride = {}) {
  const host = (cfgOverride.host || 'imap.daum.net').trim();
  const port = Number(cfgOverride.port || 993);
  const secure = cfgOverride.secure !== false;
  const user = (cfgOverride.user || '').trim();
  const pass = (cfgOverride.appPassword || '').trim().replace(/\s+/g, '');
  if (!user || !pass) throw new Error('메일 주소와 앱 비밀번호를 모두 입력해 주세요.');
  if (/^smtp\./i.test(host)) {
    throw new Error('SMTP(보내는 메일) 서버가 입력되어 있습니다. 받는 메일 서버인 imap.daum.net (포트 993)으로 바꿔 주세요.');
  }

  const client = new ImapFlow({
    host,
    port,
    secure,
    auth: { user, pass },
    logger: false,
    connectionTimeout: 12000,
    greetingTimeout: 12000,
  });

  try {
    await client.connect();
    const mailboxes = await client.list();
    return {
      ok: true,
      mailboxes: mailboxes.map(m => m.path).slice(0, 30),
    };
  } catch (err) {
    throw new Error(formatImapError(err, host));
  } finally {
    closeClientSafely(client);
  }
}

export async function importEmlBuffer(store, buffer, filename = 'mail.eml') {
  const parsed = await simpleParser(buffer);
  const saved = saveParsedMail({
    parsed,
    source: 'eml',
    mailbox: filename,
    store,
    preConvert: true,
  });
  if (!saved.skipped && saved.mail.attachments.some(a => a.previewMode === 'converted')) {
    await convertMailAttachments(store, saved.mail.id);
    return { skipped: false, mail: store.getMail(saved.mail.id) };
  }
  return { skipped: saved.skipped, mail: saved.mail };
}

export async function importLocalFiles(store, { title, body = '', files = [] }) {
  if (!files.length) throw new Error('추가할 파일이 없습니다.');
  const now = new Date();
  const mailId = makeMailId(`upload:${now.getTime()}:${crypto.randomBytes(6).toString('hex')}`);
  const rules = store.getConfig().rules;
  const subject = (title || files[0].filename || '직접 추가한 파일').trim();
  const category = classifyMail(
    { subject, from: '내 PC 직접 추가', text: body, attachments: files },
    rules
  );

  const { month, folder } = buildArchiveFolderName(now.toISOString(), '직접추가', subject, mailId);
  const relDir = path.posix.join(month, sanitizeSegment(category.name, '일반', 24), folder);
  const mailDir = path.join(store.archiveDir, ...relDir.split('/'));
  const attDir = path.join(mailDir, 'attachments');
  const convDir = path.join(mailDir, 'converted');
  fs.mkdirSync(attDir, { recursive: true });
  fs.mkdirSync(convDir, { recursive: true });

  const mailStub = { id: mailId, subject, bigFileLinks: [] };
  fs.writeFileSync(path.join(mailDir, 'body.html'), buildMailBodyHtml(mailStub, '', body || '내 PC에서 직접 추가한 자료입니다.'), 'utf8');
  fs.writeFileSync(path.join(mailDir, 'body.txt'), body || '내 PC에서 직접 추가한 자료입니다.', 'utf8');

  const usedNames = new Set();
  const attachments = files.map((f, idx) => {
    const origName = f.filename || `파일_${idx + 1}`;
    const storedName = uniqueFilename(origName, usedNames);
    fs.writeFileSync(path.join(attDir, storedName), f.buffer);
    const kind = detectFileKind(origName);
    const preview = getPreviewDescriptor(origName);
    return {
      id: `a${idx + 1}`,
      filename: origName,
      storedName,
      contentType: f.contentType || 'application/octet-stream',
      size: f.buffer.length,
      kind: kind.kind,
      kindLabel: kind.label,
      badge: kind.badge,
      ext: kind.ext,
      previewMode: preview.mode,
      supportsTextMode: preview.supportsTextMode,
      supportsLayoutMode: preview.supportsLayoutMode,
      converted: false,
      renderer: null,
      convertError: null,
    };
  });

  const meta = {
    id: mailId,
    messageId: `upload:${mailId}`,
    source: 'upload',
    mailbox: null,
    uid: null,
    subject,
    fromName: '내 PC 직접 추가',
    fromEmail: '',
    fromText: '내 PC 직접 추가',
    toText: '',
    date: now.toISOString(),
    importedAt: now.toISOString(),
    snippet: (body || `${attachments.map(a => a.filename).join(', ')}`).slice(0, 160),
    category,
    bigFileLinks: [],
    relDir,
    attachments,
  };

  store.addMail(meta);
  await convertMailAttachments(store, mailId);
  return store.getMail(mailId);
}
