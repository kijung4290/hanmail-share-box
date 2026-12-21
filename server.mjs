import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { createStore } from './lib/store.mjs';
import { isPathInside } from './lib/classifier.mjs';
import { ensureConvertedPreview } from './lib/converter.mjs';
import {
  convertMailAttachments,
  importEmlBuffer,
  importLocalFiles,
  syncHanmail,
  testHanmailConnection,
} from './lib/hanmail.mjs';
import { applyTailscaleMode, getTailscaleStatus } from './lib/tailscale.mjs';
import { applyUpdateFromRelease, checkForUpdate, getAppInfo } from './lib/updater.mjs';
import { createApprovalManager, ROLES } from './lib/approval.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(HERE, 'public');
const DATA_DIR = process.env.HANMAIL_SHARE_DATA || path.join(HERE, 'data');
const HOST = '127.0.0.1';
const PORT = Number(process.env.HANMAIL_SHARE_PORT || 8799);
const MAX_JSON_BYTES = 36 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 60 * 1024 * 1024;

const store = createStore(DATA_DIR);
const approval = createApprovalManager(DATA_DIR);
const pinFailures = new Map();
const renewRateLimit = new Map(); // key: `${token}|${ip}` -> { count, until }
let syncTimer = null;
let syncRunning = false;

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.ico': 'image/x-icon',
};

function isDirectLocalRequest(req) {
  const remote = req.socket.remoteAddress || '';
  const isLoopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  if (!isLoopback) return false;
  // Tailscale Serve/Funnel 등 리버스 프록시를 거친 요청은 관리 화면에 접근 금지(fail-closed)
  const proxyHeaders = [
    'tailscale-funnel-request',
    'tailscale-user-login',
    'x-forwarded-for',
    'x-forwarded-host',
    'x-forwarded-proto',
    'forwarded',
  ];
  for (const h of proxyHeaders) {
    if (req.headers[h]) return false;
  }
  const hostHeader = String(req.headers.host || '').toLowerCase();
  const hostname = hostHeader.startsWith('[')
    ? hostHeader.slice(1, hostHeader.indexOf(']'))
    : hostHeader.split(':')[0];
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1';
}

function clientIpKey(req, token) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = fwd || req.socket.remoteAddress || 'unknown';
  return `${token}|${ip}`;
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8', extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(text);
}

function sendFile(res, filePath, contentType, extraHeaders = {}) {
  if (!fs.existsSync(filePath)) return sendText(res, 404, '파일을 찾을 수 없습니다.');
  const st = fs.statSync(filePath);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': st.size,
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  fs.createReadStream(filePath).pipe(res);
}

function readRawBody(req, limit = MAX_UPLOAD_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > limit) {
        reject(Object.assign(new Error('파일 크기가 허용 한도를 초과했습니다.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const raw = await readRawBody(req, MAX_JSON_BYTES);
  if (!raw.length) return {};
  return JSON.parse(raw.toString('utf8'));
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

function safeDownloadHeader(filename) {
  const fallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

function scheduleAutoSync() {
  if (syncTimer) { clearInterval(syncTimer); syncTimer = null; }
  const mins = Number(store.getConfig().hanmail.autoSyncMinutes || 0);
  if (mins >= 1) {
    syncTimer = setInterval(async () => {
      if (syncRunning) return;
      const cfg = store.getConfig().hanmail;
      if (!cfg.user || !cfg.appPassword) return;
      syncRunning = true;
      try {
        await syncHanmail(store);
      } catch (e) {
        console.error('[자동 수집 오류]', e.message);
      } finally {
        syncRunning = false;
      }
    }, mins * 60_000);
    syncTimer.unref?.();
  }
}

async function serveAttachmentAsset(req, res, mail, att, { variant = 'default', download = false }) {
  const mailDir = store.getMailDir(mail);
  if (!mailDir) return sendText(res, 404, '메일 폴더를 찾을 수 없습니다.');
  const attDir = path.join(mailDir, 'attachments');
  const convDir = path.join(mailDir, 'converted');
  const srcPath = path.join(attDir, att.storedName);
  if (!isPathInside(attDir, srcPath) || !fs.existsSync(srcPath)) {
    return sendText(res, 404, '첨부파일을 찾을 수 없습니다.');
  }

  if (download) {
    const ext = path.extname(att.filename).toLowerCase();
    const ctype = MIME_MAP[ext] || att.contentType || 'application/octet-stream';
    return sendFile(res, srcPath, ctype, {
      'Content-Disposition': safeDownloadHeader(att.filename),
      'Cache-Control': 'private, max-age=300',
    });
  }

  if (att.previewMode === 'pdf' && variant !== 'text') {
    return sendFile(res, srcPath, 'application/pdf', {
      'Content-Disposition': 'inline',
      'Cache-Control': 'private, max-age=300',
    });
  }

  if (att.previewMode === 'image') {
    const ext = path.extname(att.filename).toLowerCase();
    return sendFile(res, srcPath, MIME_MAP[ext] || 'image/png', {
      'Cache-Control': 'private, max-age=300',
    });
  }

  if (att.previewMode === 'svg') {
    return sendFile(res, srcPath, 'image/svg+xml', {
      'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
      'Cache-Control': 'private, max-age=300',
    });
  }

  if (att.previewMode === 'converted' || variant === 'text') {
    const result = await ensureConvertedPreview(srcPath, convDir, att.id, att.filename, variant, false);
    if (!result.ok) {
      return sendText(
        res,
        422,
        `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><style>body{font-family:'Pretendard',sans-serif;padding:40px;color:#4e5968;text-align:center;}</style></head><body><h3>미리보기 변환 실패</h3><p>${result.error}</p></body></html>`,
        'text/html; charset=utf-8'
      );
    }
    return sendFile(res, result.outPath, 'text/html; charset=utf-8', {
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;",
      'Cache-Control': 'private, no-cache',
    });
  }

  return sendText(res, 415, '미리보기를 지원하지 않는 파일 형식입니다.');
}

function getShareAccessState(share, req) {
  if (!share) return { ok: false, status: 404, error: '존재하지 않거나 삭제된 링크입니다.' };
  if (share.revoked) return { ok: false, status: 410, error: '보낸 사람이 폐기한 링크입니다.' };
  if (share.expiresAt && new Date(share.expiresAt).getTime() <= Date.now()) {
    return { ok: false, status: 410, error: '유효기간이 만료된 링크입니다.' };
  }
  if (share.hasPin) {
    const cookies = parseCookies(req);
    const sid = cookies[`hs_${share.token.slice(0, 10)}`];
    if (!store.hasValidShareSession(sid, share.token)) {
      return { ok: false, status: 401, needsPin: true, error: '열람 비밀번호가 필요합니다.' };
    }
  }
  return { ok: true };
}

function publicAssetPath(urlPath) {
  if (urlPath === '/share.css') return path.join(PUBLIC_DIR, 'share.css');
  if (urlPath === '/share.js') return path.join(PUBLIC_DIR, 'share.js');
  if (urlPath === '/desk.css') return path.join(PUBLIC_DIR, 'desk.css');
  if (urlPath === '/desk.js') return path.join(PUBLIC_DIR, 'desk.js');
  if (urlPath === '/portal.css') return path.join(PUBLIC_DIR, 'portal.css');
  if (urlPath === '/portal.js') return path.join(PUBLIC_DIR, 'portal.js');
  if (urlPath.startsWith('/fonts/')) {
    const fp = path.join(PUBLIC_DIR, urlPath);
    if (isPathInside(path.join(PUBLIC_DIR, 'fonts'), fp)) return fp;
  }
  return null;
}

function localAssetPath(urlPath) {
  if (urlPath === '/' || urlPath === '/index.html') return path.join(PUBLIC_DIR, 'index.html');
  if (urlPath === '/app.css') return path.join(PUBLIC_DIR, 'app.css');
  if (urlPath === '/app.js') return path.join(PUBLIC_DIR, 'app.js');
  return publicAssetPath(urlPath);
}

function buildShareUrl(shareToken, tsStatus) {
  const localUrl = `http://127.0.0.1:${PORT}/s/${shareToken}`;
  const externalUrl = tsStatus?.publicBaseUrl ? `${tsStatus.publicBaseUrl}/s/${shareToken}` : null;
  return { localUrl, externalUrl };
}

function buildDeskUrl(deskToken, tsStatus) {
  const localUrl = `http://127.0.0.1:${PORT}/desk/${deskToken}`;
  const externalUrl = tsStatus?.publicBaseUrl ? `${tsStatus.publicBaseUrl}/desk/${deskToken}` : null;
  return { localUrl, externalUrl };
}

function getDeskAccessState(link, req) {
  if (!link) return { ok: false, status: 404, error: '존재하지 않거나 삭제된 접수·발송 링크입니다.' };
  if (link.revoked) return { ok: false, status: 410, error: '관리자가 폐기한 링크입니다.' };
  if (link.expiresAt && new Date(link.expiresAt).getTime() <= Date.now()) {
    return { ok: false, status: 410, error: '유효기간이 만료된 링크입니다.' };
  }
  if (link.hasPin) {
    const cookies = parseCookies(req);
    const sid = cookies[`hd_${link.token.slice(0, 10)}`];
    if (!store.hasValidDeskSession(sid, link.token)) {
      return { ok: false, status: 401, needsPin: true, error: '비밀번호가 필요합니다.' };
    }
  }
  return { ok: true };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  const pathname = url.pathname;
  const method = req.method || 'GET';

  try {
    // ── 1) 공용 공유 링크 뷰어 (/s/<token>) 및 접수·발송 포털 (/desk/<token>) ──
    const sharePageMatch = pathname.match(/^\/s\/([A-Za-z0-9_-]{20,80})\/?$/);
    if (sharePageMatch && method === 'GET') {
      return sendFile(res, path.join(PUBLIC_DIR, 'share.html'), 'text/html; charset=utf-8', {
        'Cache-Control': 'no-store',
      });
    }

    const deskPageMatch = pathname.match(/^\/desk\/([A-Za-z0-9_-]{20,80})\/?$/);
    if (deskPageMatch && method === 'GET') {
      return sendFile(res, path.join(PUBLIC_DIR, 'desk.html'), 'text/html; charset=utf-8', {
        'Cache-Control': 'no-store',
      });
    }

    if ((pathname === '/portal' || pathname === '/portal/') && method === 'GET') {
      return sendFile(res, path.join(PUBLIC_DIR, 'portal.html'), 'text/html; charset=utf-8', {
        'Cache-Control': 'no-store',
      });
    }

    // 공용 정적 자원 (CSS/JS/폰트)
    const pubFile = publicAssetPath(pathname);
    if (pubFile && method === 'GET' && fs.existsSync(pubFile)) {
      const ext = path.extname(pubFile).toLowerCase();
      return sendFile(res, pubFile, MIME_MAP[ext] || 'application/octet-stream', {
        'Cache-Control': ext === '.woff2' ? 'public, max-age=86400' : 'no-cache',
      });
    }

    // ── 2) 공유 링크 API (/api/s/<token>/...) ──
    const shareApiMatch = pathname.match(/^\/api\/s\/([A-Za-z0-9_-]{20,80})(\/.*)?$/);
    if (shareApiMatch) {
      const token = shareApiMatch[1];
      const sub = shareApiMatch[2] || '';
      const share = store.getShare(token);

      if (sub === '/unlock' && method === 'POST') {
        if (!share) return sendJson(res, 404, { error: '존재하지 않는 링크입니다.' });
        if (share.revoked) return sendJson(res, 410, { error: '폐기된 링크입니다.' });
        if (share.expiresAt && new Date(share.expiresAt).getTime() <= Date.now()) {
          return sendJson(res, 410, { error: '만료된 링크입니다.' });
        }
        const key = clientIpKey(req, token);
        const fail = pinFailures.get(key) || { count: 0, until: 0 };
        if (Date.now() < fail.until) {
          const remain = Math.ceil((fail.until - Date.now()) / 1000);
          return sendJson(res, 429, { error: `비밀번호를 여러 번 틀렸습니다. ${remain}초 뒤 다시 시도해 주세요.` });
        }
        const body = await readJsonBody(req);
        if (!store.verifyPin(body.pin || '', share)) {
          fail.count += 1;
          if (fail.count >= 5) {
            fail.until = Date.now() + 60_000;
            fail.count = 0;
          }
          pinFailures.set(key, fail);
          return sendJson(res, 401, { error: '비밀번호가 일치하지 않습니다.' });
        }
        pinFailures.delete(key);
        const sid = store.createShareSession(token);
        const isHttps = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.headers['tailscale-funnel-request']);
        const cookieName = `hs_${token.slice(0, 10)}`;
        const cookie = `${cookieName}=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${12 * 3600}${isHttps ? '; Secure' : ''}`;
        return sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie });
      }

      if (sub === '/request-renew' && method === 'POST') {
        if (!share) return sendJson(res, 404, { error: '존재하지 않는 링크입니다.' });
        const key = clientIpKey(req, `renew_${token}`);
        const now = Date.now();
        const prev = (renewRateLimit.get(key) || []).filter(t => now - t < 60_000);
        if (prev.length >= 3) {
          return sendJson(res, 429, { error: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' });
        }
        prev.push(now);
        renewRateLimit.set(key, prev);
        const body = await readJsonBody(req);
        const updated = store.requestShareRenew(token, { name: body.name, reason: body.reason });
        if (!updated) return sendJson(res, 404, { error: '링크를 찾을 수 없습니다.' });
        return sendJson(res, 200, { ok: true, message: '다시 열람 요청을 전달했습니다. 승인 후 새로고침하면 열립니다.' });
      }

      const access = getShareAccessState(share, req);
      if (!access.ok) {
        return sendJson(res, access.status, {
          error: access.error,
          needsPin: Boolean(access.needsPin),
          canRequestRenew: access.status === 410,
          title: (access.needsPin || access.status === 410) ? (share?.title || '공유 문서') : undefined,
        });
      }

      const mail = store.getMail(share.mailId);
      if (!mail) return sendJson(res, 404, { error: '원본 메일 자료가 삭제되었습니다.' });

      if (sub === '' && method === 'GET') {
        store.recordShareView(token);
        const allowedSet = new Set(share.attachmentIds || []);
        const attachments = mail.attachments
          .filter(a => allowedSet.has(a.id))
          .map(a => ({
            id: a.id,
            filename: a.filename,
            size: a.size,
            kind: a.kind,
            kindLabel: a.kindLabel,
            badge: a.badge,
            previewMode: a.previewMode,
            supportsTextMode: a.supportsTextMode,
            supportsLayoutMode: a.supportsLayoutMode,
            renderer: a.renderer,
          }));
        return sendJson(res, 200, {
          title: share.title || mail.subject,
          note: share.note || '',
          expiresAt: share.expiresAt,
          allowDownload: Boolean(share.allowDownload),
          includeBody: Boolean(share.includeBody),
          receipt: share.includeReceipt !== false && mail.receipt ? mail.receipt : null,
          mail: {
            subject: mail.subject,
            fromName: mail.fromName,
            date: mail.date,
            category: mail.category,
            bigFileLinks: share.includeBody ? mail.bigFileLinks : [],
          },
          attachments,
        });
      }

      if (sub === '/body' && method === 'GET') {
        if (!share.includeBody) return sendText(res, 403, '메일 본문이 포함되지 않은 링크입니다.');
        const mailDir = store.getMailDir(mail);
        const bodyPath = path.join(mailDir, 'body.html');
        return sendFile(res, bodyPath, 'text/html; charset=utf-8', {
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;",
          'Cache-Control': 'no-store',
        });
      }

      const attMatch = sub.match(/^\/attachments\/([a-z0-9_-]+)$/i);
      if (attMatch && method === 'GET') {
        const attId = attMatch[1];
        if (!(share.attachmentIds || []).includes(attId)) {
          return sendText(res, 403, '공유 범위에 포함되지 않은 파일입니다.');
        }
        const att = mail.attachments.find(a => a.id === attId);
        if (!att) return sendText(res, 404, '첨부파일을 찾을 수 없습니다.');
        const download = url.searchParams.get('download') === '1';
        if (download && !share.allowDownload) {
          return sendText(res, 403, '열람 전용 링크입니다. 다운로드가 허용되지 않았습니다.');
        }
        const variant = url.searchParams.get('variant') === 'text' ? 'text' : 'default';
        return serveAttachmentAsset(req, res, mail, att, { variant, download });
      }

      return sendJson(res, 404, { error: '찾을 수 없는 경로입니다.' });
    }

    // ── 2-2) 외부 직원용 접수·발송 포털 API (/api/desk/<token>/...) ──
    const deskApiMatch = pathname.match(/^\/api\/desk\/([A-Za-z0-9_-]{20,80})(\/.*)?$/);
    if (deskApiMatch) {
      const token = deskApiMatch[1];
      const sub = deskApiMatch[2] || '';
      const link = store.getDeskLink(token);

      if (sub === '/unlock' && method === 'POST') {
        if (!link) return sendJson(res, 404, { error: '존재하지 않는 링크입니다.' });
        if (link.revoked) return sendJson(res, 410, { error: '폐기된 링크입니다.' });
        if (link.expiresAt && new Date(link.expiresAt).getTime() <= Date.now()) {
          return sendJson(res, 410, { error: '만료된 링크입니다.' });
        }
        const key = clientIpKey(req, `desk_${token}`);
        const fail = pinFailures.get(key) || { count: 0, until: 0 };
        if (Date.now() < fail.until) {
          const remain = Math.ceil((fail.until - Date.now()) / 1000);
          return sendJson(res, 429, { error: `비밀번호를 여러 번 틀렸습니다. ${remain}초 뒤 다시 시도해 주세요.` });
        }
        const body = await readJsonBody(req);
        if (!store.verifyPin(body.pin || '', link)) {
          fail.count += 1;
          if (fail.count >= 5) {
            fail.until = Date.now() + 60_000;
            fail.count = 0;
          }
          pinFailures.set(key, fail);
          return sendJson(res, 401, { error: '비밀번호가 일치하지 않습니다.' });
        }
        pinFailures.delete(key);
        const sid = store.createDeskSession(token);
        const isHttps = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.headers['tailscale-funnel-request']);
        const cookieName = `hd_${token.slice(0, 10)}`;
        const cookie = `${cookieName}=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${12 * 3600}${isHttps ? '; Secure' : ''}`;
        return sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie });
      }

      const access = getDeskAccessState(link, req);
      if (!access.ok) {
        return sendJson(res, access.status, {
          error: access.error,
          needsPin: Boolean(access.needsPin),
          title: access.needsPin ? (link?.title || '공문 접수·발송 포털') : undefined,
        });
      }

      if (sub === '' && method === 'GET') {
        const cfg = store.getConfig();
        const receipts = link.allowViewHistory
          ? store.listReceipts().map(r => ({
              id: r.id,
              subject: r.subject,
              fromName: r.fromName,
              attachment: r.attachment ? { id: r.attachment.id, filename: r.attachment.filename, size: r.attachment.size } : null,
              receipt: r.receipt,
            }))
          : [];
        const dispatches = link.allowViewHistory
          ? store.listDispatches().map(d => ({
              id: d.id,
              docNumber: d.docNumber,
              sentAt: d.sentAt,
              target: d.target,
              title: d.title,
              method: d.method,
              teamName: d.teamName,
              manager: d.manager,
              sender: d.sender,
              note: d.note,
              attachment: d.attachment ? { id: d.attachment.id, filename: d.attachment.filename, size: d.attachment.size } : null,
            }))
          : [];
        return sendJson(res, 200, {
          title: link.title,
          expiresAt: link.expiresAt,
          allowReceipt: Boolean(link.allowReceipt),
          allowDispatch: Boolean(link.allowDispatch),
          allowViewHistory: Boolean(link.allowViewHistory),
          teams: cfg.receipt.teams || [],
          receiptDefaults: {
            directorDefault: cfg.receipt.directorDefault || '',
            line1: cfg.receipt.line1 || '',
            line2: cfg.receipt.line2 || '',
            line3: cfg.receipt.line3 || '',
            defaultReceiver: cfg.receipt.defaultReceiver || '',
          },
          methods: cfg.dispatch.methods || [],
          nextReceiptNumber: store.computeNextReceiptNumber(),
          nextDispatch: store.getNextDispatchInfo(),
          receipts,
          dispatches,
        });
      }

      if (sub === '/receipt' && method === 'POST') {
        if (!link.allowReceipt) return sendJson(res, 403, { error: '접수 등록이 허용되지 않은 링크입니다.' });
        const body = await readJsonBody(req);
        const saved = store.createStandaloneReceipt({ ...body, source: 'desk-link' });
        store.recordDeskUse(token);
        return sendJson(res, 200, saved);
      }

      if (sub === '/dispatch' && method === 'POST') {
        if (!link.allowDispatch) return sendJson(res, 403, { error: '발송 등록이 허용되지 않은 링크입니다.' });
        const body = await readJsonBody(req);
        const saved = store.createDispatch({ ...body, source: 'desk-link' });
        store.recordDeskUse(token);
        return sendJson(res, 200, saved);
      }

      const fileMatch = sub.match(/^\/files\/([a-f0-9]{20})$/);
      if (fileMatch && method === 'GET') {
        if (!link.allowViewHistory) return sendText(res, 403, '조회 권한이 없습니다.');
        const found = store.getDeskAttachmentPath(fileMatch[1]);
        if (!found) return sendText(res, 404, '첨부파일을 찾을 수 없습니다.');
        const ext = path.extname(found.meta.filename).toLowerCase();
        return sendFile(res, found.filePath, MIME_MAP[ext] || 'application/octet-stream', {
          'Content-Disposition': safeDownloadHeader(found.meta.filename),
        });
      }

      return sendJson(res, 404, { error: '찾을 수 없는 경로입니다.' });
    }

    // ── 2-3) 계정 로그인 기반 전자결재·팀 포털 API (/api/portal/...) ──
    if (pathname.startsWith('/api/portal/')) {
      const sub = pathname.slice('/api/portal'.length);

      if (sub === '/login' && method === 'POST') {
        const body = await readJsonBody(req);
        const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
        const ip = fwd || req.socket.remoteAddress || 'unknown';
        const auth = approval.authenticate(body.username, body.password, ip);
        if (!auth.ok) return sendJson(res, auth.status, { error: auth.error });
        const isHttps = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.headers['tailscale-funnel-request']);
        const cookie = `hp_session=${auth.sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${12 * 3600}${isHttps ? '; Secure' : ''}`;
        return sendJson(res, 200, { ok: true, user: auth.user }, { 'Set-Cookie': cookie });
      }

      if (sub === '/logout' && method === 'POST') {
        const sid = parseCookies(req).hp_session;
        approval.destroySession(sid);
        return sendJson(res, 200, { ok: true }, { 'Set-Cookie': 'hp_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' });
      }

      // 여기부터는 반드시 로그인 필요 (fail-closed)
      const user = approval.getSessionUser(parseCookies(req).hp_session);
      if (!user) return sendJson(res, 401, { error: '로그인이 필요합니다.', needsLogin: true });

      if (sub === '/me' && method === 'GET') {
        const cfg = store.getConfig();
        const allReceipts = store.listReceipts();
        const visibleReceipts = allReceipts.filter(r => approval.canViewReceipt(user, r.receipt));
        const pendingCount = visibleReceipts.filter(r => approval.isUserCurrentApprover(user, r.receipt)).length;
        const visibleDispatches = store.listDispatches().filter(d => approval.canViewDispatch(user, d));
        return sendJson(res, 200, {
          user,
          teams: cfg.receipt.teams || [],
          methods: cfg.dispatch.methods || [],
          receiptDefaults: {
            directorDefault: cfg.receipt.directorDefault || '',
            line1: cfg.receipt.line1 || '',
            line2: cfg.receipt.line2 || '',
            line3: cfg.receipt.line3 || '',
          },
          nextReceiptNumber: store.computeNextReceiptNumber(),
          nextDispatch: store.getNextDispatchInfo(),
          counts: {
            pending: pendingCount,
            receipts: visibleReceipts.length,
            dispatches: visibleDispatches.length,
          },
        });
      }

      if (sub === '/docs' && method === 'GET') {
        const mode = url.searchParams.get('mode') || 'all'; // 'pending' | 'all' | 'approved' | 'rejected'
        const q = (url.searchParams.get('q') || '').trim().toLowerCase();
        let items = store.listReceipts()
          .filter(r => approval.canViewReceipt(user, r.receipt))
          .map(r => ({
            key: r.id,
            standalone: Boolean(r.standalone),
            subject: r.subject,
            fromName: r.fromName,
            date: r.date,
            attachmentCount: r.attachmentCount || 0,
            attachment: r.attachment ? { id: r.attachment.id, filename: r.attachment.filename, size: r.attachment.size } : null,
            receipt: r.receipt,
            myTurn: approval.isUserCurrentApprover(user, r.receipt),
          }));
        if (mode === 'pending') items = items.filter(x => x.myTurn);
        else if (mode === 'approved') items = items.filter(x => x.receipt.approval?.status === 'approved');
        else if (mode === 'rejected') items = items.filter(x => x.receipt.approval?.status === 'rejected');
        if (q) {
          items = items.filter(x => `${x.receipt.number} ${x.subject} ${x.fromName} ${x.receipt.teamName} ${x.receipt.manager}`.toLowerCase().includes(q));
        }
        return sendJson(res, 200, { items });
      }

      const pDocMatch = sub.match(/^\/docs\/([a-z0-9_-]+)(\/.*)?$/i);
      if (pDocMatch) {
        const docKey = pDocMatch[1];
        const rest = pDocMatch[2] || '';
        const rec = store.getReceiptRecord(docKey);
        if (!rec) return sendJson(res, 404, { error: '문서를 찾을 수 없습니다.' });
        if (!approval.canViewReceipt(user, rec.receipt)) {
          return sendJson(res, 403, { error: '본인 팀 또는 결재선에 지정된 문서만 열람할 수 있습니다.' });
        }

        if (rest === '' && method === 'GET') {
          return sendJson(res, 200, {
            key: rec.key,
            standalone: rec.standalone,
            subject: rec.subject,
            fromName: rec.fromName,
            date: rec.date,
            receipt: rec.receipt,
            attachment: rec.attachment ? { id: rec.attachment.id, filename: rec.attachment.filename, size: rec.attachment.size } : null,
            attachments: rec.attachments || [],
            myTurn: approval.isUserCurrentApprover(user, rec.receipt),
          });
        }

        if (rest === '/body' && method === 'GET') {
          if (!rec.mail) return sendText(res, 404, '메일 본문이 없는 직접 접수 건입니다.');
          const mailDir = store.getMailDir(rec.mail);
          return sendFile(res, path.join(mailDir, 'body.html'), 'text/html; charset=utf-8', {
            'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;",
            'Cache-Control': 'no-store',
          });
        }

        const pAttMatch = rest.match(/^\/attachments\/([a-z0-9_-]+)$/i);
        if (pAttMatch && method === 'GET') {
          if (!rec.mail) return sendText(res, 404, '첨부파일을 찾을 수 없습니다.');
          const att = rec.mail.attachments.find(a => a.id === pAttMatch[1]);
          if (!att) return sendText(res, 404, '첨부파일을 찾을 수 없습니다.');
          const download = url.searchParams.get('download') === '1';
          const variant = url.searchParams.get('variant') === 'text' ? 'text' : 'default';
          return serveAttachmentAsset(req, res, rec.mail, att, { variant, download });
        }

        if (rest === '/decide' && method === 'POST') {
          const body = await readJsonBody(req);
          if (!approval.isUserCurrentApprover(user, rec.receipt)) {
            return sendJson(res, 403, { error: '현재 차례의 결재자만 승인 또는 반려할 수 있습니다.' });
          }
          const nextReceipt = approval.applyDecision(rec.receipt, user, body.decision, body.comment);
          const updated = store.replaceReceiptObject(docKey, nextReceipt);
          return sendJson(res, 200, {
            ok: true,
            receipt: updated.receipt,
            myTurn: approval.isUserCurrentApprover(user, updated.receipt),
          });
        }
      }

      if (sub === '/receipts' && method === 'POST') {
        const body = await readJsonBody(req);
        const lockToOwnTeam = !['admin'].includes(user.role) && !user.viewAll;
        const payload = {
          ...body,
          teamId: lockToOwnTeam && user.teamId ? user.teamId : body.teamId,
          teamName: lockToOwnTeam && user.teamName ? user.teamName : body.teamName,
          receiver: body.receiver || user.displayName,
          source: 'portal',
        };
        const saved = store.createStandaloneReceipt(payload);
        return sendJson(res, 200, saved);
      }

      if (sub === '/dispatches' && method === 'GET') {
        const q = (url.searchParams.get('q') || '').trim().toLowerCase();
        let items = store.listDispatches().filter(d => approval.canViewDispatch(user, d));
        if (q) {
          items = items.filter(d => `${d.docNumber} ${d.target} ${d.title} ${d.method} ${d.teamName} ${d.manager} ${d.sender}`.toLowerCase().includes(q));
        }
        return sendJson(res, 200, { items, nextDispatch: store.getNextDispatchInfo() });
      }

      if (sub === '/dispatches' && method === 'POST') {
        const body = await readJsonBody(req);
        const lockToOwnTeam = ['team_lead', 'staff'].includes(user.role) && !user.viewAll;
        const payload = {
          ...body,
          teamId: lockToOwnTeam && user.teamId ? user.teamId : body.teamId,
          teamName: lockToOwnTeam && user.teamName ? user.teamName : body.teamName,
          sender: body.sender || user.displayName,
          source: 'portal',
        };
        const saved = store.createDispatch(payload);
        return sendJson(res, 200, saved);
      }

      const pFileMatch = sub.match(/^\/files\/([a-f0-9]{20})$/);
      if (pFileMatch && method === 'GET') {
        const fileId = pFileMatch[1];
        const rcOwner = store.listReceipts().find(r => r.attachment?.id === fileId);
        const dpOwner = !rcOwner ? store.listDispatches().find(d => d.attachment?.id === fileId) : null;
        if (rcOwner && !approval.canViewReceipt(user, rcOwner.receipt)) {
          return sendText(res, 403, '접근 권한이 없습니다.');
        }
        if (dpOwner && !approval.canViewDispatch(user, dpOwner)) {
          return sendText(res, 403, '접근 권한이 없습니다.');
        }
        const found = store.getDeskAttachmentPath(fileId);
        if (!found) return sendText(res, 404, '첨부파일을 찾을 수 없습니다.');
        const ext = path.extname(found.meta.filename).toLowerCase();
        return sendFile(res, found.filePath, MIME_MAP[ext] || 'application/octet-stream', {
          'Content-Disposition': safeDownloadHeader(found.meta.filename),
        });
      }

      return sendJson(res, 404, { error: '찾을 수 없는 포털 경로입니다.' });
    }

    // ── 3) 여기부터는 로컬 PC 직접 접속 전용 (외부/Tailscale 프록시 요청 전면 차단) ──
    if (!isDirectLocalRequest(req)) {
      return sendText(
        res,
        403,
        '로컬 관리 화면은 이 PC(http://127.0.0.1:' + PORT + ')에서만 열 수 있습니다.\n외부에서는 전달받은 /s/... 공유 링크로 접속해 주세요.',
        'text/plain; charset=utf-8'
      );
    }

    // 로컬 관리 정적 파일
    const localFile = localAssetPath(pathname);
    if (localFile && method === 'GET' && fs.existsSync(localFile)) {
      const ext = path.extname(localFile).toLowerCase();
      return sendFile(res, localFile, MIME_MAP[ext] || 'application/octet-stream', {
        'Cache-Control': 'no-store',
      });
    }

    // ── 4) 로컬 관리 API (/api/admin/...) ──
    if (pathname === '/api/admin/bootstrap' && method === 'GET') {
      const cfg = store.getPublicConfig();
      const ts = await getTailscaleStatus({ localPort: PORT, httpsPort: cfg.tailscale.httpsPort });
      const mails = store.listMails();
      const shares = store.listShares().map(s => ({ ...s, ...buildShareUrl(s.token, ts) }));
      const deskLinks = store.listDeskLinks().map(l => ({ ...l, ...buildDeskUrl(l.token, ts) }));
      const portalLocalUrl = `http://127.0.0.1:${PORT}/portal`;
      const portalExternalUrl = ts?.publicBaseUrl ? `${ts.publicBaseUrl}/portal` : null;
      return sendJson(res, 200, {
        app: getAppInfo(HERE),
        config: cfg,
        nextReceiptNumber: store.computeNextReceiptNumber(),
        nextDispatch: store.getNextDispatchInfo(),
        receiptCount: store.listReceipts().length,
        dispatchCount: store.listDispatches().length,
        usersCount: approval.listUsers().length,
        portalUrls: { localUrl: portalLocalUrl, externalUrl: portalExternalUrl },
        tailscale: ts,
        mails,
        shares,
        deskLinks,
        syncRunning,
        localPort: PORT,
        dataDir: DATA_DIR,
      });
    }

    if (pathname === '/api/admin/receipts' && method === 'GET') {
      const teamFilter = url.searchParams.get('team') || '';
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      let items = store.listReceipts();
      if (teamFilter && teamFilter !== 'all') {
        items = items.filter(x => x.receipt.teamId === teamFilter || x.receipt.teamName === teamFilter);
      }
      if (q) {
        items = items.filter(x => `${x.receipt.number} ${x.subject} ${x.fromName} ${x.receipt.teamName} ${x.receipt.manager} ${x.receipt.receiver}`.toLowerCase().includes(q));
      }
      return sendJson(res, 200, { items, nextNumber: store.computeNextReceiptNumber() });
    }

    if (pathname === '/api/admin/users' && method === 'GET') {
      const cfg = store.getConfig();
      const ts = await getTailscaleStatus({ localPort: PORT, httpsPort: cfg.tailscale.httpsPort });
      return sendJson(res, 200, {
        users: approval.listUsers(),
        roles: ROLES,
        teams: cfg.receipt.teams || [],
        portalUrls: {
          localUrl: `http://127.0.0.1:${PORT}/portal`,
          externalUrl: ts?.publicBaseUrl ? `${ts.publicBaseUrl}/portal` : null,
        },
        tailscale: ts,
      });
    }

    if (pathname === '/api/admin/users' && method === 'POST') {
      const body = await readJsonBody(req);
      const user = approval.createUser(body);
      return sendJson(res, 200, { user, users: approval.listUsers() });
    }

    const userAdminMatch = pathname.match(/^\/api\/admin\/users\/(u_[a-f0-9]+)$/);
    if (userAdminMatch) {
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const user = approval.updateUser(userAdminMatch[1], body);
        if (!user) return sendJson(res, 404, { error: '계정을 찾을 수 없습니다.' });
        return sendJson(res, 200, { user, users: approval.listUsers() });
      }
      if (method === 'DELETE') {
        approval.deleteUser(userAdminMatch[1]);
        return sendJson(res, 200, { ok: true, users: approval.listUsers() });
      }
    }

    const approvalSubmitMatch = pathname.match(/^\/api\/admin\/receipts\/([a-z0-9_-]+)\/approval\/submit$/i);
    if (approvalSubmitMatch && method === 'POST') {
      const docKey = approvalSubmitMatch[1];
      const rec = store.getReceiptRecord(docKey);
      if (!rec) return sendJson(res, 404, { error: '접수된 문서를 찾을 수 없습니다. 먼저 공문 접수를 저장해 주세요.' });
      const body = await readJsonBody(req);
      const approvalState = approval.buildApprovalState(body.steps || [], body.actorName || '관리자');
      const nextReceipt = { ...rec.receipt, approval: approvalState };
      const updated = store.replaceReceiptObject(docKey, nextReceipt);
      return sendJson(res, 200, {
        ok: true,
        receipt: updated.receipt,
        mail: updated.mail || null,
      });
    }

    if (pathname === '/api/admin/receipts' && method === 'POST') {
      const body = await readJsonBody(req);
      const saved = store.createStandaloneReceipt({ ...body, source: 'local' });
      return sendJson(res, 200, saved);
    }

    const standaloneRcMatch = pathname.match(/^\/api\/admin\/receipts\/(rc_[a-f0-9]+)$/);
    if (standaloneRcMatch && method === 'DELETE') {
      const ok = store.deleteStandaloneReceipt(standaloneRcMatch[1]);
      if (!ok) return sendJson(res, 404, { error: '접수 항목을 찾을 수 없습니다.' });
      return sendJson(res, 200, { ok: true, nextNumber: store.computeNextReceiptNumber() });
    }

    if (pathname === '/api/admin/dispatches' && method === 'GET') {
      const teamFilter = url.searchParams.get('team') || '';
      const methodFilter = url.searchParams.get('method') || '';
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      let items = store.listDispatches();
      if (teamFilter && teamFilter !== 'all') {
        items = items.filter(x => x.teamId === teamFilter || x.teamName === teamFilter);
      }
      if (methodFilter && methodFilter !== 'all') {
        items = items.filter(x => x.method === methodFilter);
      }
      if (q) {
        items = items.filter(x => `${x.docNumber} ${x.target} ${x.title} ${x.method} ${x.teamName} ${x.manager} ${x.sender} ${x.note}`.toLowerCase().includes(q));
      }
      return sendJson(res, 200, { items, nextDispatch: store.getNextDispatchInfo() });
    }

    if (pathname === '/api/admin/dispatches' && method === 'POST') {
      const body = await readJsonBody(req);
      const saved = store.createDispatch({ ...body, source: 'local' });
      return sendJson(res, 200, saved);
    }

    const dpMatch = pathname.match(/^\/api\/admin\/dispatches\/(dp_[a-f0-9]+)$/);
    if (dpMatch) {
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const updated = store.updateDispatch(dpMatch[1], body);
        if (!updated) return sendJson(res, 404, { error: '발송 항목을 찾을 수 없습니다.' });
        return sendJson(res, 200, { item: updated });
      }
      if (method === 'DELETE') {
        const ok = store.deleteDispatch(dpMatch[1]);
        if (!ok) return sendJson(res, 404, { error: '발송 항목을 찾을 수 없습니다.' });
        return sendJson(res, 200, { ok: true, nextDispatch: store.getNextDispatchInfo() });
      }
    }

    if (pathname === '/api/admin/dispatches.csv' && method === 'GET') {
      const csvCell = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const header = ['발송번호', '발송일시', '발송처', '제목', '발송방법', '담당팀', '담당자', '발송자', '비고'];
      const rows = store.listDispatches().map(d => [
        d.docNumber, String(d.sentAt || '').replace('T', ' '), d.target, d.title,
        d.method, d.teamName, d.manager, d.sender, d.note,
      ].map(csvCell).join(','));
      const csv = '\uFEFF' + [header.map(csvCell).join(','), ...rows].join('\r\n');
      return sendText(res, 200, csv, 'text/csv; charset=utf-8', {
        'Content-Disposition': safeDownloadHeader('공문발송대장.csv'),
        'Cache-Control': 'no-store',
      });
    }

    const deskFileAdminMatch = pathname.match(/^\/api\/admin\/desk-files\/([a-f0-9]{20})$/);
    if (deskFileAdminMatch && method === 'GET') {
      const found = store.getDeskAttachmentPath(deskFileAdminMatch[1]);
      if (!found) return sendText(res, 404, '첨부파일을 찾을 수 없습니다.');
      const ext = path.extname(found.meta.filename).toLowerCase();
      return sendFile(res, found.filePath, MIME_MAP[ext] || 'application/octet-stream', {
        'Content-Disposition': safeDownloadHeader(found.meta.filename),
      });
    }

    if (pathname === '/api/admin/desk-links' && method === 'GET') {
      const cfg = store.getConfig();
      const ts = await getTailscaleStatus({ localPort: PORT, httpsPort: cfg.tailscale.httpsPort });
      return sendJson(res, 200, {
        deskLinks: store.listDeskLinks().map(l => ({ ...l, ...buildDeskUrl(l.token, ts) })),
        tailscale: ts,
      });
    }

    if (pathname === '/api/admin/desk-links' && method === 'POST') {
      const body = await readJsonBody(req);
      const created = store.createDeskLink({
        title: body.title || '공문 접수·발송 포털',
        allowReceipt: body.allowReceipt !== false,
        allowDispatch: body.allowDispatch !== false,
        allowViewHistory: body.allowViewHistory !== false,
        expiresHours: body.expiresHours ?? 720,
        pin: body.pin || '',
      });
      const cfg = store.getConfig();
      const ts = await getTailscaleStatus({ localPort: PORT, httpsPort: cfg.tailscale.httpsPort });
      return sendJson(res, 200, { link: { ...created, ...buildDeskUrl(created.token, ts) }, tailscale: ts });
    }

    const deskAdminMatch = pathname.match(/^\/api\/admin\/desk-links\/([A-Za-z0-9_-]+)(\/revoke)?$/);
    if (deskAdminMatch) {
      const token = deskAdminMatch[1];
      if (deskAdminMatch[2] === '/revoke' && method === 'POST') {
        const updated = store.revokeDeskLink(token);
        if (!updated) return sendJson(res, 404, { error: '링크를 찾을 수 없습니다.' });
        return sendJson(res, 200, { link: updated });
      }
      if (!deskAdminMatch[2] && method === 'DELETE') {
        store.deleteDeskLink(token);
        return sendJson(res, 200, { ok: true });
      }
    }

    if (pathname === '/api/admin/receipts.csv' && method === 'GET') {
      const csvCell = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const header = ['접수번호', '접수일시', '처리과', '담당자', '관장', '결재1', '결재2', '공람/추가', '접수자', '지시사항', '문서제목', '보낸사람', '첨부수'];
      const rows = store.listReceipts().map(item => {
        const r = item.receipt;
        return [
          r.number, r.receivedAt.replace('T', ' '), r.teamName, r.manager,
          r.director, r.line1, r.line2, r.line3, r.receiver, r.instruction,
          item.subject, item.fromName, item.attachmentCount,
        ].map(csvCell).join(',');
      });
      const csv = '\uFEFF' + [header.map(csvCell).join(','), ...rows].join('\r\n');
      return sendText(res, 200, csv, 'text/csv; charset=utf-8', {
        'Content-Disposition': safeDownloadHeader('공문접수대장.csv'),
        'Cache-Control': 'no-store',
      });
    }

    if (pathname === '/api/admin/update/check' && method === 'GET') {
      const info = await checkForUpdate({ root: HERE });
      return sendJson(res, 200, info);
    }

    if (pathname === '/api/admin/update/apply' && method === 'POST') {
      const info = await applyUpdateFromRelease({ root: HERE });
      return sendJson(res, 200, info);
    }

    if (pathname === '/api/admin/config' && method === 'POST') {
      const patch = await readJsonBody(req);
      const updated = store.saveConfig(patch);
      scheduleAutoSync();
      const ts = await getTailscaleStatus({ localPort: PORT, httpsPort: updated.tailscale.httpsPort });
      return sendJson(res, 200, { config: updated, tailscale: ts });
    }

    if (pathname === '/api/admin/hanmail/test' && method === 'POST') {
      const body = await readJsonBody(req);
      const saved = store.getConfig().hanmail;
      const info = await testHanmailConnection({
        host: body.host || saved.host,
        port: body.port || saved.port,
        secure: body.secure ?? saved.secure,
        user: body.user || saved.user,
        appPassword: body.appPassword || saved.appPassword,
      });
      return sendJson(res, 200, info);
    }

    if (pathname === '/api/admin/hanmail/sync' && method === 'POST') {
      if (syncRunning) return sendJson(res, 409, { error: '이미 메일을 가져오는 중입니다.' });
      const body = await readJsonBody(req);
      syncRunning = true;
      try {
        const result = await syncHanmail(store, {
          limitOverride: body.limit,
          onlyUnreadOverride: body.onlyUnread,
        });
        return sendJson(res, 200, { result, mails: store.listMails() });
      } finally {
        syncRunning = false;
      }
    }

    if (pathname === '/api/admin/import/eml' && method === 'POST') {
      const buf = await readRawBody(req, MAX_UPLOAD_BYTES);
      const filename = decodeURIComponent(req.headers['x-filename'] || 'mail.eml');
      const resImport = await importEmlBuffer(store, buf, filename);
      return sendJson(res, 200, { ...resImport, mails: store.listMails() });
    }

    if (pathname === '/api/admin/import/files' && method === 'POST') {
      const body = await readJsonBody(req);
      const files = (body.files || []).map(f => ({
        filename: String(f.filename || '파일'),
        contentType: String(f.contentType || 'application/octet-stream'),
        buffer: Buffer.from(String(f.base64 || ''), 'base64'),
      }));
      const mail = await importLocalFiles(store, { title: body.title, body: body.body, files });
      return sendJson(res, 200, { mail, mails: store.listMails() });
    }

    if (pathname === '/api/admin/tailscale' && method === 'GET') {
      const cfg = store.getConfig();
      const ts = await getTailscaleStatus({ localPort: PORT, httpsPort: cfg.tailscale.httpsPort });
      return sendJson(res, 200, ts);
    }

    if (pathname === '/api/admin/tailscale/mode' && method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = store.getConfig();
      const httpsPort = body.httpsPort ? Number(body.httpsPort) : cfg.tailscale.httpsPort;
      if ([8443, 10000].includes(httpsPort) && ['off', 'serve', 'funnel'].includes(body.mode)) {
        store.saveConfig({ tailscale: { httpsPort, autoMode: body.mode } });
      }
      const ts = await applyTailscaleMode(body.mode, { localPort: PORT, httpsPort });
      const shares = store.listShares().map(s => ({ ...s, ...buildShareUrl(s.token, ts) }));
      return sendJson(res, 200, { tailscale: ts, shares });
    }

    const mailMatch = pathname.match(/^\/api\/admin\/mails\/([a-f0-9]+)(\/.*)?$/);
    if (mailMatch) {
      const mailId = mailMatch[1];
      const sub = mailMatch[2] || '';
      const mail = store.getMail(mailId);
      if (!mail) return sendJson(res, 404, { error: '메일을 찾을 수 없습니다.' });

      if (sub === '' && method === 'GET') {
        return sendJson(res, 200, mail);
      }

      if (sub === '' && method === 'DELETE') {
        store.deleteMail(mailId);
        return sendJson(res, 200, { ok: true, mails: store.listMails(), shares: store.listShares() });
      }

      if (sub === '/category' && method === 'POST') {
        const body = await readJsonBody(req);
        const rules = store.getConfig().rules;
        const rule = rules.find(r => r.id === body.categoryId);
        if (!rule) return sendJson(res, 400, { error: '분류를 찾을 수 없습니다.' });
        const updated = store.updateMail(mailId, {
          category: { id: rule.id, name: rule.name, color: rule.color, bg: rule.bg },
        });
        return sendJson(res, 200, { mail: updated });
      }

      if (sub === '/receipt' && method === 'POST') {
        const body = await readJsonBody(req);
        const saved = store.saveMailReceipt(mailId, body);
        if (!saved) return sendJson(res, 404, { error: '메일을 찾을 수 없습니다.' });
        return sendJson(res, 200, { mail: saved.mail, nextReceiptNumber: saved.nextNumber, config: store.getPublicConfig() });
      }

      if (sub === '/receipt' && method === 'DELETE') {
        const updated = store.clearMailReceipt(mailId);
        return sendJson(res, 200, { mail: updated, nextReceiptNumber: store.computeNextReceiptNumber() });
      }

      if (sub === '/convert' && method === 'POST') {
        const body = await readJsonBody(req);
        const variant = body.variant === 'text' ? 'text' : 'default';
        const updated = await convertMailAttachments(store, mailId, variant, true);
        return sendJson(res, 200, { mail: updated });
      }

      if (sub === '/open-folder' && method === 'POST') {
        const mailDir = store.getMailDir(mail);
        if (mailDir && fs.existsSync(mailDir) && process.platform === 'win32') {
          execFile('explorer.exe', [mailDir], { windowsHide: false }, () => {});
        }
        return sendJson(res, 200, { ok: true, path: mailDir });
      }

      if (sub === '/body' && method === 'GET') {
        const mailDir = store.getMailDir(mail);
        return sendFile(res, path.join(mailDir, 'body.html'), 'text/html; charset=utf-8', {
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;",
          'Cache-Control': 'no-store',
        });
      }

      const attMatch = sub.match(/^\/attachments\/([a-z0-9_-]+)$/i);
      if (attMatch && method === 'GET') {
        const att = mail.attachments.find(a => a.id === attMatch[1]);
        if (!att) return sendText(res, 404, '첨부파일을 찾을 수 없습니다.');
        const download = url.searchParams.get('download') === '1';
        const variant = url.searchParams.get('variant') === 'text' ? 'text' : 'default';
        return serveAttachmentAsset(req, res, mail, att, { variant, download });
      }
    }

    if (pathname === '/api/admin/shares' && method === 'POST') {
      const body = await readJsonBody(req);
      const mail = store.getMail(body.mailId);
      if (!mail) return sendJson(res, 404, { error: '메일을 찾을 수 없습니다.' });
      const created = store.createShare({
        mailId: mail.id,
        title: body.title || mail.subject,
        includeBody: body.includeBody !== false,
        includeReceipt: body.includeReceipt !== false,
        attachmentIds: Array.isArray(body.attachmentIds) ? body.attachmentIds : mail.attachments.map(a => a.id),
        expiresHours: body.expiresHours ?? 72,
        pin: body.pin || '',
        allowDownload: Boolean(body.allowDownload),
        note: body.note || '',
      });
      const cfg = store.getConfig();
      const ts = await getTailscaleStatus({ localPort: PORT, httpsPort: cfg.tailscale.httpsPort });
      return sendJson(res, 200, { share: { ...created, ...buildShareUrl(created.token, ts) }, tailscale: ts });
    }

    const shareAdminMatch = pathname.match(/^\/api\/admin\/shares\/([A-Za-z0-9_-]+)(\/(?:revoke|revive))?$/);
    if (shareAdminMatch) {
      const token = shareAdminMatch[1];
      if (shareAdminMatch[2] === '/revoke' && method === 'POST') {
        const updated = store.revokeShare(token);
        if (!updated) return sendJson(res, 404, { error: '링크를 찾을 수 없습니다.' });
        return sendJson(res, 200, { share: updated });
      }
      if (shareAdminMatch[2] === '/revive' && method === 'POST') {
        const body = await readJsonBody(req);
        const updated = store.reviveShare(token, body.expiresHours ?? 72);
        if (!updated) return sendJson(res, 404, { error: '링크를 찾을 수 없습니다.' });
        const cfg = store.getConfig();
        const ts = await getTailscaleStatus({ localPort: PORT, httpsPort: cfg.tailscale.httpsPort });
        return sendJson(res, 200, { share: { ...updated, ...buildShareUrl(updated.token, ts) } });
      }
      if (!shareAdminMatch[2] && method === 'DELETE') {
        store.deleteShare(token);
        return sendJson(res, 200, { ok: true });
      }
    }

    return sendJson(res, 404, { error: '찾을 수 없는 경로입니다.' });
  } catch (err) {
    console.error('[요청 오류]', method, pathname, err);
    return sendJson(res, err.status || 500, { error: err.message || '서버 오류가 발생했습니다.' });
  }
});

scheduleAutoSync();

async function autoConnectTailscaleOnStartup() {
  if (process.env.HANMAIL_DISABLE_AUTO_TAILSCALE === '1') return;
  const tsCfg = store.getConfig().tailscale || {};
  const desired = tsCfg.autoMode || 'funnel';
  if (desired === 'off') return;
  const preferredPort = [8443, 10000].includes(Number(tsCfg.httpsPort)) ? Number(tsCfg.httpsPort) : 8443;
  try {
    const cur = await getTailscaleStatus({ localPort: PORT, httpsPort: preferredPort });
    if (!cur.installed) {
      console.log('[Tailscale] 설치되어 있지 않아 로컬 전용으로 실행합니다.');
      return;
    }
    if (!cur.online) {
      console.log('[Tailscale] 로그인/온라인 상태가 아니어서 자동 연결을 건너뜁니다.');
      return;
    }
    let targetPort = preferredPort;
    if (cur.mode === 'conflict') {
      const altPort = preferredPort === 8443 ? 10000 : 8443;
      const alt = await getTailscaleStatus({ localPort: PORT, httpsPort: altPort });
      if (alt.mode === 'conflict') {
        console.log('[Tailscale] 8443·10000 포트가 모두 사용 중이라 자동 연결을 건너뜁니다.');
        return;
      }
      targetPort = altPort;
      store.saveConfig({ tailscale: { httpsPort: altPort } });
    }
    if (cur.mode === desired && targetPort === preferredPort) {
      console.log(`[Tailscale] 이미 연결됨 (${desired}): ${cur.publicBaseUrl}/portal`);
      return;
    }
    const modeToApply = desired === 'funnel' && !cur.canFunnel ? 'serve' : desired;
    const after = await applyTailscaleMode(modeToApply, { localPort: PORT, httpsPort: targetPort });
    console.log(`[Tailscale] 자동 연결 완료 (${after.mode}): ${after.publicBaseUrl}/portal`);
  } catch (err) {
    console.log(`[Tailscale] 자동 연결 건너뜀: ${err.message}`);
  }
}

export function startServer({ port = PORT, host = HOST } = {}) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      console.log(`일잘랩 공문우체국 서버 실행 중: http://${host}:${port}`);
      console.log(`저장 폴더: ${DATA_DIR}`);
      console.log('관리 화면은 이 PC에서만 열리며, 외부 공유는 /s/<토큰>, /desk/<토큰>, /portal로만 열립니다.');
      autoConnectTailscaleOnStartup().catch(() => {});
      resolve({ server, port, host, dataDir: DATA_DIR, close: () => server.close() });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

const isDirectEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectEntry) {
  startServer().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
