import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DEFAULT_RULES, isPathInside } from './classifier.mjs';
import { decryptSecret, encryptSecret, isEncryptedSecret } from './secret.mjs';

export const DEFAULT_RECEIPT_SETTINGS = {
  nextNumber: 1,
  directorDefault: '',
  line1: '',
  line2: '',
  line3: '',
  defaultReceiver: '',
  teams: [],
};

export const DEFAULT_DISPATCH_SETTINGS = {
  prefix: '원주사',
  year: new Date().getFullYear(),
  nextNumber: 1,
  padLength: 3,
  methods: ['전자문서', '이메일', '우편', '팩스', '직접전달', '기타'],
};

export const DEFAULT_CONFIG = {
  hanmail: {
    host: 'imap.daum.net',
    port: 993,
    secure: true,
    user: '',
    appPassword: '',
    mailbox: 'INBOX',
    fetchLimit: 20,
    onlyUnread: false,
    autoSyncMinutes: 0,
  },
  tailscale: {
    httpsPort: 8443,
    autoMode: 'off', // 'off' | 'serve' | 'funnel' (실행 시 자동 연결). 외부 공개는 사용자가 직접 켠다
  },
  receipt: DEFAULT_RECEIPT_SETTINGS,
  dispatch: DEFAULT_DISPATCH_SETTINGS,
  rules: DEFAULT_RULES,
};

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export function hashPin(pin, salt) {
  return crypto.scryptSync(String(pin), salt, 64).toString('hex');
}

export function verifyPin(pin, record) {
  if (!record?.pinHash || !record?.pinSalt) return false;
  const a = Buffer.from(hashPin(pin, record.pinSalt), 'hex');
  const b = Buffer.from(record.pinHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function createStore(dataDir) {
  const archiveDir = path.join(dataDir, 'archive');
  const configFile = path.join(dataDir, 'config.json');
  const indexFile = path.join(dataDir, 'mails.json');
  const sharesFile = path.join(dataDir, 'shares.json');
  const sessionsFile = path.join(dataDir, 'share-sessions.json');
  const ledgerFile = path.join(dataDir, 'ledger.json');
  const deskLinksFile = path.join(dataDir, 'desk-links.json');
  const deskSessionsFile = path.join(dataDir, 'desk-sessions.json');
  const deskFilesDir = path.join(dataDir, 'desk-files');
  fs.mkdirSync(archiveDir, { recursive: true });
  fs.mkdirSync(deskFilesDir, { recursive: true });
  encryptSavedPassword();

  // 이전 버전이 평문으로 저장한 앱 비밀번호를 암호화한다 (암호화를 쓸 수 없으면 그대로 둔다)
  function encryptSavedPassword() {
    const saved = readJson(configFile, null);
    const password = saved?.hanmail?.appPassword;
    if (!password || isEncryptedSecret(password)) return;
    try {
      const stored = encryptSecret(password);
      if (stored === password) return;
      writeJsonAtomic(configFile, { ...saved, hanmail: { ...saved.hanmail, appPassword: stored } });
    } catch (err) {
      console.error('[비밀번호 암호화 오류]', err.message);
    }
  }

  function getConfig() {
    const saved = readJson(configFile, {});
    return {
      hanmail: {
        ...DEFAULT_CONFIG.hanmail,
        ...(saved.hanmail || {}),
        user: process.env.HANMAIL_USER || saved.hanmail?.user || '',
        appPassword: process.env.HANMAIL_APP_PASSWORD || decryptSecret(saved.hanmail?.appPassword),
      },
      tailscale: {
        ...DEFAULT_CONFIG.tailscale,
        ...(saved.tailscale || {}),
      },
      receipt: {
        ...DEFAULT_RECEIPT_SETTINGS,
        ...(saved.receipt || {}),
        teams: Array.isArray(saved.receipt?.teams)
          ? saved.receipt.teams
          : DEFAULT_RECEIPT_SETTINGS.teams,
      },
      dispatch: {
        ...DEFAULT_DISPATCH_SETTINGS,
        ...(saved.dispatch || {}),
        methods: Array.isArray(saved.dispatch?.methods) && saved.dispatch.methods.length
          ? saved.dispatch.methods
          : DEFAULT_DISPATCH_SETTINGS.methods,
      },
      rules: Array.isArray(saved.rules) && saved.rules.length ? saved.rules : DEFAULT_RULES,
    };
  }

  function getPublicConfig() {
    const cfg = getConfig();
    return {
      hanmail: {
        host: cfg.hanmail.host,
        port: cfg.hanmail.port,
        secure: cfg.hanmail.secure,
        user: cfg.hanmail.user,
        hasPassword: Boolean(cfg.hanmail.appPassword),
        passwordFromEnv: Boolean(process.env.HANMAIL_APP_PASSWORD),
        mailbox: cfg.hanmail.mailbox,
        fetchLimit: cfg.hanmail.fetchLimit,
        onlyUnread: Boolean(cfg.hanmail.onlyUnread),
        autoSyncMinutes: Number(cfg.hanmail.autoSyncMinutes || 0),
      },
      tailscale: cfg.tailscale,
      receipt: cfg.receipt,
      dispatch: cfg.dispatch,
      rules: cfg.rules,
    };
  }

  function saveConfig(patch) {
    const current = readJson(configFile, {});
    const next = {
      hanmail: {
        ...DEFAULT_CONFIG.hanmail,
        ...(current.hanmail || {}),
      },
      tailscale: {
        ...DEFAULT_CONFIG.tailscale,
        ...(current.tailscale || {}),
      },
      receipt: {
        ...DEFAULT_RECEIPT_SETTINGS,
        ...(current.receipt || {}),
        teams: Array.isArray(current.receipt?.teams)
          ? current.receipt.teams
          : DEFAULT_RECEIPT_SETTINGS.teams,
      },
      dispatch: {
        ...DEFAULT_DISPATCH_SETTINGS,
        ...(current.dispatch || {}),
        methods: Array.isArray(current.dispatch?.methods) && current.dispatch.methods.length
          ? current.dispatch.methods
          : DEFAULT_DISPATCH_SETTINGS.methods,
      },
      rules: Array.isArray(current.rules) && current.rules.length ? current.rules : DEFAULT_RULES,
    };

    if (patch.hanmail) {
      const h = patch.hanmail;
      if (typeof h.host === 'string' && h.host.trim()) next.hanmail.host = h.host.trim();
      if (Number.isInteger(Number(h.port)) && Number(h.port) > 0 && Number(h.port) <= 65535) next.hanmail.port = Number(h.port);
      if (typeof h.secure === 'boolean') next.hanmail.secure = h.secure;
      if (typeof h.user === 'string') next.hanmail.user = h.user.trim();
      if (typeof h.appPassword === 'string' && h.appPassword.trim() !== '') {
        // 앱 비밀번호의 공백/하이픈 입력도 안전하게 정리하되 원문 그대로 쓸지 확인 — 카카오는 소문자/영문+숫자 조합
        next.hanmail.appPassword = encryptSecret(h.appPassword.trim().replace(/\s+/g, ''));
      }
      if (h.clearPassword === true) next.hanmail.appPassword = '';
      if (typeof h.mailbox === 'string' && h.mailbox.trim()) next.hanmail.mailbox = h.mailbox.trim();
      if (h.fetchLimit !== undefined) next.hanmail.fetchLimit = Math.max(1, Math.min(200, Number(h.fetchLimit) || 20));
      if (typeof h.onlyUnread === 'boolean') next.hanmail.onlyUnread = h.onlyUnread;
      if (h.autoSyncMinutes !== undefined) next.hanmail.autoSyncMinutes = Math.max(0, Math.min(1440, Number(h.autoSyncMinutes) || 0));
    }

    if (patch.tailscale) {
      const p = Number(patch.tailscale.httpsPort);
      if ([8443, 10000].includes(p)) next.tailscale.httpsPort = p;
      if (['off', 'serve', 'funnel'].includes(patch.tailscale.autoMode)) {
        next.tailscale.autoMode = patch.tailscale.autoMode;
      }
    }

    if (patch.receipt) {
      const rc = patch.receipt;
      if (rc.nextNumber !== undefined) {
        const n = Number(rc.nextNumber);
        if (Number.isFinite(n) && n >= 1) next.receipt.nextNumber = Math.floor(n);
      }
      if (typeof rc.directorDefault === 'string') next.receipt.directorDefault = rc.directorDefault.trim().slice(0, 40);
      if (typeof rc.line1 === 'string') next.receipt.line1 = rc.line1.trim().slice(0, 40);
      if (typeof rc.line2 === 'string') next.receipt.line2 = rc.line2.trim().slice(0, 40);
      if (typeof rc.line3 === 'string') next.receipt.line3 = rc.line3.trim().slice(0, 40);
      if (typeof rc.defaultReceiver === 'string') next.receipt.defaultReceiver = rc.defaultReceiver.trim().slice(0, 40);
      if (Array.isArray(rc.teams)) {
        const cleanedTeams = rc.teams
          .filter(t => t && typeof t.name === 'string' && t.name.trim())
          .map((t, i) => ({
            id: String(t.id || `team_${i + 1}`).replace(/[^a-z0-9_-]/gi, '').slice(0, 32) || `team_${i + 1}`,
            name: t.name.trim().slice(0, 30),
            shortName: String(t.shortName || t.name.replace(/팀$/, '')).trim().slice(0, 12),
            leader: String(t.leader || '').trim().slice(0, 20),
          }));
        next.receipt.teams = cleanedTeams;
      }
    }

    if (patch.dispatch) {
      const dp = patch.dispatch;
      if (typeof dp.prefix === 'string') next.dispatch.prefix = dp.prefix.trim().slice(0, 20) || '원주사';
      if (dp.year !== undefined) {
        const y = Number(dp.year);
        if (Number.isInteger(y) && y >= 2000 && y <= 2100) next.dispatch.year = y;
      }
      if (dp.nextNumber !== undefined) {
        const n = Number(dp.nextNumber);
        if (Number.isFinite(n) && n >= 1) next.dispatch.nextNumber = Math.floor(n);
      }
      if (dp.padLength !== undefined) {
        const pl = Number(dp.padLength);
        if (Number.isInteger(pl) && pl >= 1 && pl <= 6) next.dispatch.padLength = pl;
      }
      if (Array.isArray(dp.methods)) {
        const cleaned = dp.methods.map(m => String(m || '').trim()).filter(Boolean).slice(0, 20);
        if (cleaned.length) next.dispatch.methods = cleaned;
      }
    }

    if (Array.isArray(patch.rules)) {
      const cleaned = patch.rules
        .filter(r => r && typeof r.name === 'string' && r.name.trim())
        .map((r, i) => ({
          id: String(r.id || `rule_${i + 1}`).replace(/[^a-z0-9_-]/gi, '').slice(0, 32) || `rule_${i + 1}`,
          name: r.name.trim().slice(0, 24),
          color: /^#[0-9a-f]{6}$/i.test(r.color || '') ? r.color : '#4e5968',
          bg: /^#[0-9a-f]{6}$/i.test(r.bg || '') ? r.bg : '#e5e8ee',
          keywords: Array.isArray(r.keywords) ? r.keywords.map(k => String(k).trim()).filter(Boolean) : [],
          senders: Array.isArray(r.senders) ? r.senders.map(k => String(k).trim()).filter(Boolean) : [],
          extensions: Array.isArray(r.extensions) ? r.extensions.map(k => String(k).trim().toLowerCase()).filter(Boolean) : [],
        }));
      if (!cleaned.some(r => r.id === 'general')) {
        cleaned.push(DEFAULT_RULES[DEFAULT_RULES.length - 1]);
      }
      next.rules = cleaned;
    }

    writeJsonAtomic(configFile, next);
    return getPublicConfig();
  }

  function listMails() {
    const items = readJson(indexFile, []);
    return items.sort((a, b) => new Date(b.date || b.importedAt || 0) - new Date(a.date || a.importedAt || 0));
  }

  function saveMails(items) {
    writeJsonAtomic(indexFile, items);
  }

  function getMail(id) {
    return listMails().find(m => m.id === id) || null;
  }

  function getMailDir(mail) {
    if (!mail?.relDir) return null;
    const resolved = path.resolve(archiveDir, mail.relDir);
    if (!isPathInside(archiveDir, resolved)) return null;
    return resolved;
  }

  function addMail(meta) {
    const items = listMails();
    items.unshift(meta);
    saveMails(items);
    return meta;
  }

  function updateMail(id, updater) {
    const items = listMails();
    const idx = items.findIndex(m => m.id === id);
    if (idx < 0) return null;
    const next = typeof updater === 'function' ? updater(items[idx]) : { ...items[idx], ...updater };
    items[idx] = next;
    saveMails(items);
    return next;
  }

  function deleteMail(id) {
    const items = listMails();
    const target = items.find(m => m.id === id);
    if (!target) return false;
    const dir = getMailDir(target);
    if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    saveMails(items.filter(m => m.id !== id));
    // 해당 메일의 공유 링크도 함께 폐기
    const shares = listShares().filter(s => s.mailId !== id);
    saveShares(shares);
    return true;
  }

  function listShares() {
    return readJson(sharesFile, []).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  }

  function saveShares(shares) {
    writeJsonAtomic(sharesFile, shares);
  }

  function getShare(token) {
    if (!token || typeof token !== 'string') return null;
    return listShares().find(s => s.token === token) || null;
  }

  function readLedger() {
    const data = readJson(ledgerFile, { receipts: [], dispatches: [] });
    return {
      receipts: Array.isArray(data.receipts) ? data.receipts : [],
      dispatches: Array.isArray(data.dispatches) ? data.dispatches : [],
    };
  }

  function saveLedger(data) {
    writeJsonAtomic(ledgerFile, data);
  }

  function saveDeskAttachment(fileObj) {
    if (!fileObj?.base64 || !fileObj?.filename) return null;
    const raw = Buffer.from(String(fileObj.base64), 'base64');
    if (!raw.length || raw.length > 25 * 1024 * 1024) {
      throw new Error('첨부파일 크기는 25MB 이하여야 합니다.');
    }
    const id = crypto.randomBytes(10).toString('hex');
    const origName = String(fileObj.filename).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 120) || '첨부파일';
    const storedName = `${id}_${origName}`;
    fs.writeFileSync(path.join(deskFilesDir, storedName), raw);
    return { id, filename: origName, storedName, size: raw.length, contentType: String(fileObj.contentType || 'application/octet-stream') };
  }

  function getDeskAttachmentPath(fileId) {
    if (!fileId || !/^[a-f0-9]{20}$/.test(fileId)) return null;
    const ledger = readLedger();
    const all = [...ledger.receipts, ...ledger.dispatches];
    for (const item of all) {
      if (item.attachment?.id === fileId) {
        const fp = path.join(deskFilesDir, item.attachment.storedName);
        if (isPathInside(deskFilesDir, fp) && fs.existsSync(fp)) {
          return { filePath: fp, meta: item.attachment };
        }
      }
    }
    return null;
  }

  function computeNextReceiptNumber() {
    const configured = Number(getConfig().receipt.nextNumber || 1);
    let maxExisting = 0;
    for (const m of listMails()) {
      const raw = String(m.receipt?.number ?? '').trim();
      if (/^\d+$/.test(raw)) {
        const val = Number(raw);
        if (val > maxExisting) maxExisting = val;
      }
    }
    for (const r of readLedger().receipts) {
      const raw = String(r.receipt?.number ?? '').trim();
      if (/^\d+$/.test(raw)) {
        const val = Number(raw);
        if (val > maxExisting) maxExisting = val;
      }
    }
    return Math.max(configured, maxExisting + 1);
  }

  function formatDispatchCode(prefix, year, num, padLength = 3) {
    const n = String(num).padStart(Number(padLength) || 3, '0');
    return `${String(prefix || '원주사').trim()} ${year}-${n}`;
  }

  function computeNextDispatchNumber(yearOverride) {
    const dp = getConfig().dispatch;
    const year = Number(yearOverride || dp.year || new Date().getFullYear());
    const configured = year === Number(dp.year) ? Number(dp.nextNumber || 1) : 1;
    let maxExisting = 0;
    for (const d of readLedger().dispatches) {
      if (Number(d.year) === year && /^\d+$/.test(String(d.seq || ''))) {
        const val = Number(d.seq);
        if (val > maxExisting) maxExisting = val;
      }
    }
    return Math.max(configured, maxExisting + 1);
  }

  function getNextDispatchInfo() {
    const dp = getConfig().dispatch;
    const year = Number(dp.year || new Date().getFullYear());
    const seq = computeNextDispatchNumber(year);
    return {
      prefix: dp.prefix || '원주사',
      year,
      seq,
      padLength: Number(dp.padLength || 3),
      docNumber: formatDispatchCode(dp.prefix, year, seq, dp.padLength),
    };
  }

  function formatLocalDateTimeInput(date = new Date()) {
    const pad = n => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function buildReceiptObject(payload = {}, existing = null) {
    const rcCfg = getConfig().receipt;
    const teams = rcCfg.teams || DEFAULT_RECEIPT_SETTINGS.teams;
    const team = teams.find(t => t.id === payload.teamId) || teams.find(t => t.name === payload.teamName) || null;

    const rawNum = payload.number !== undefined && payload.number !== null ? String(payload.number).trim() : '';
    const isNew = !existing;
    const assignedNumber = rawNum !== ''
      ? rawNum.slice(0, 24)
      : (isNew ? String(computeNextReceiptNumber()) : String(existing.number || computeNextReceiptNumber()));

    const numVal = /^\d+$/.test(assignedNumber) ? Number(assignedNumber) : null;
    if (numVal !== null) {
      const currentNext = Number(rcCfg.nextNumber || 1);
      if (numVal + 1 > currentNext) {
        saveConfig({ receipt: { nextNumber: numVal + 1 } });
      }
    }

    const receivedAt = typeof payload.receivedAt === 'string' && payload.receivedAt.trim()
      ? payload.receivedAt.trim().slice(0, 25)
      : (existing?.receivedAt || formatLocalDateTimeInput());

    const teamName = (payload.teamName || team?.name || existing?.teamName || '').trim().slice(0, 30);
    const teamShort = (payload.teamShort || team?.shortName || teamName.replace(/팀$/, '')).trim().slice(0, 12);
    // 팀을 선택했고 담당자를 직접 비웠다면 팀장으로 자동 입력
    const rawMgr = payload.manager !== undefined ? String(payload.manager).trim() : '';
    const manager = (rawMgr || team?.leader || existing?.manager || '').slice(0, 24);

    return {
      number: assignedNumber,
      receivedAt,
      teamId: team?.id || payload.teamId || '',
      teamName,
      teamShort,
      manager,
      director: payload.director !== undefined ? String(payload.director).trim().slice(0, 40) : (existing?.director ?? rcCfg.directorDefault ?? ''),
      instruction: payload.instruction !== undefined ? String(payload.instruction).trim().slice(0, 80) : (existing?.instruction ?? ''),
      line1: payload.line1 !== undefined ? String(payload.line1).trim().slice(0, 40) : (existing?.line1 ?? rcCfg.line1 ?? ''),
      line2: payload.line2 !== undefined ? String(payload.line2).trim().slice(0, 40) : (existing?.line2 ?? rcCfg.line2 ?? ''),
      line3: payload.line3 !== undefined ? String(payload.line3).trim().slice(0, 40) : (existing?.line3 ?? rcCfg.line3 ?? ''),
      receiver: payload.receiver !== undefined ? String(payload.receiver).trim().slice(0, 40) : (existing?.receiver ?? rcCfg.defaultReceiver ?? ''),
      updatedAt: new Date().toISOString(),
    };
  }

  function saveMailReceipt(mailId, payload = {}) {
    const mail = getMail(mailId);
    if (!mail) return null;
    const receipt = buildReceiptObject(payload, mail.receipt || null);
    const updated = updateMail(mailId, { receipt });
    return { mail: updated, nextNumber: computeNextReceiptNumber() };
  }

  function createStandaloneReceipt(payload = {}) {
    const receipt = buildReceiptObject(payload, null);
    const subject = String(payload.subject || '').trim().slice(0, 140) || '(제목 없음)';
    const fromName = String(payload.fromName || '').trim().slice(0, 80) || '직접 접수';
    const attachment = payload.file ? saveDeskAttachment(payload.file) : null;
    const item = {
      id: `rc_${crypto.randomBytes(6).toString('hex')}`,
      standalone: true,
      subject,
      fromName,
      date: new Date().toISOString(),
      source: payload.source || 'local',
      attachmentCount: attachment ? 1 : 0,
      attachment,
      receipt,
    };
    const ledger = readLedger();
    ledger.receipts.unshift(item);
    saveLedger(ledger);
    return { item, nextNumber: computeNextReceiptNumber() };
  }

  function deleteStandaloneReceipt(id) {
    const ledger = readLedger();
    const target = ledger.receipts.find(r => r.id === id);
    if (!target) return false;
    if (target.attachment?.storedName) {
      fs.rmSync(path.join(deskFilesDir, target.attachment.storedName), { force: true });
    }
    ledger.receipts = ledger.receipts.filter(r => r.id !== id);
    saveLedger(ledger);
    return true;
  }

  function getReceiptRecord(docKey) {
    if (!docKey || typeof docKey !== 'string') return null;
    if (docKey.startsWith('mail_')) {
      const mailId = docKey.slice(5);
      const mail = getMail(mailId);
      if (!mail?.receipt) return null;
      return {
        key: docKey,
        standalone: false,
        mail,
        subject: mail.subject,
        fromName: mail.fromName,
        date: mail.date,
        attachments: (mail.attachments || []).map(a => ({
          id: a.id, filename: a.filename, size: a.size, kind: a.kind, kindLabel: a.kindLabel, badge: a.badge,
          previewMode: a.previewMode, supportsTextMode: a.supportsTextMode, supportsLayoutMode: a.supportsLayoutMode,
        })),
        receipt: mail.receipt,
      };
    }
    const standalone = readLedger().receipts.find(r => r.id === docKey);
    if (!standalone) return null;
    return {
      key: standalone.id,
      standalone: true,
      mail: null,
      subject: standalone.subject,
      fromName: standalone.fromName,
      date: standalone.date,
      attachment: standalone.attachment || null,
      attachments: [],
      receipt: standalone.receipt,
    };
  }

  function replaceReceiptObject(docKey, nextReceipt) {
    if (docKey.startsWith('mail_')) {
      const mailId = docKey.slice(5);
      const updated = updateMail(mailId, { receipt: nextReceipt });
      return updated ? getReceiptRecord(docKey) : null;
    }
    const ledger = readLedger();
    const idx = ledger.receipts.findIndex(r => r.id === docKey);
    if (idx < 0) return null;
    ledger.receipts[idx] = { ...ledger.receipts[idx], receipt: nextReceipt };
    saveLedger(ledger);
    return getReceiptRecord(docKey);
  }

  function clearMailReceipt(mailId) {
    const mail = getMail(mailId);
    if (!mail) return null;
    const { receipt, ...rest } = mail;
    return updateMail(mailId, () => rest);
  }

  function listReceipts() {
    const mailItems = listMails()
      .filter(m => Boolean(m.receipt))
      .map(m => ({
        id: `mail_${m.id}`,
        mailId: m.id,
        standalone: false,
        subject: m.subject,
        fromName: m.fromName,
        date: m.date,
        category: m.category,
        attachmentCount: (m.attachments || []).length,
        attachment: null,
        receipt: m.receipt,
      }));
    const standaloneItems = readLedger().receipts;
    return [...mailItems, ...standaloneItems].sort((a, b) => {
      const na = /^\d+$/.test(String(a.receipt?.number)) ? Number(a.receipt.number) : Number.MAX_SAFE_INTEGER;
      const nb = /^\d+$/.test(String(b.receipt?.number)) ? Number(b.receipt.number) : Number.MAX_SAFE_INTEGER;
      if (na !== nb) return na - nb;
      return new Date(a.receipt?.receivedAt || 0) - new Date(b.receipt?.receivedAt || 0);
    });
  }

  function createDispatch(payload = {}) {
    const cfg = getConfig();
    const dp = cfg.dispatch;
    const teams = cfg.receipt.teams || [];
    const team = teams.find(t => t.id === payload.teamId) || teams.find(t => t.name === payload.teamName) || null;
    const year = Number(payload.year || dp.year || new Date().getFullYear());
    const prefix = String(payload.prefix || dp.prefix || '원주사').trim().slice(0, 20);
    const padLength = Number(dp.padLength || 3);

    const rawSeq = payload.seq !== undefined && String(payload.seq).trim() !== ''
      ? Number(payload.seq)
      : computeNextDispatchNumber(year);
    const seq = Number.isFinite(rawSeq) && rawSeq >= 1 ? Math.floor(rawSeq) : computeNextDispatchNumber(year);
    const docNumber = typeof payload.docNumber === 'string' && payload.docNumber.trim()
      ? payload.docNumber.trim().slice(0, 40)
      : formatDispatchCode(prefix, year, seq, padLength);

    if (year === Number(dp.year) && seq + 1 > Number(dp.nextNumber || 1)) {
      saveConfig({ dispatch: { nextNumber: seq + 1 } });
    }

    const sentAt = typeof payload.sentAt === 'string' && payload.sentAt.trim()
      ? payload.sentAt.trim().slice(0, 25)
      : formatLocalDateTimeInput();
    const target = String(payload.target || '').trim().slice(0, 100);
    const title = String(payload.title || '').trim().slice(0, 160);
    const method = String(payload.method || dp.methods[0] || '전자문서').trim().slice(0, 30);
    const teamName = (payload.teamName || team?.name || '').trim().slice(0, 30);
    const manager = (String(payload.manager || '').trim() || team?.leader || '').slice(0, 24);
    const sender = String(payload.sender || '').trim().slice(0, 30);
    const note = String(payload.note || '').trim().slice(0, 200);
    const attachment = payload.file ? saveDeskAttachment(payload.file) : null;

    if (!target) throw new Error('발송처(수신처)를 입력해 주세요.');
    if (!title) throw new Error('발송 문서 제목을 입력해 주세요.');

    const item = {
      id: `dp_${crypto.randomBytes(6).toString('hex')}`,
      prefix,
      year,
      seq,
      docNumber,
      sentAt,
      target,
      title,
      method,
      teamId: team?.id || payload.teamId || '',
      teamName,
      manager,
      sender,
      note,
      source: payload.source || 'local',
      attachment,
      createdAt: new Date().toISOString(),
    };

    const ledger = readLedger();
    ledger.dispatches.unshift(item);
    saveLedger(ledger);
    return { item, nextDispatch: getNextDispatchInfo() };
  }

  function updateDispatch(id, payload = {}) {
    const ledger = readLedger();
    const idx = ledger.dispatches.findIndex(d => d.id === id);
    if (idx < 0) return null;
    const prev = ledger.dispatches[idx];
    const teams = getConfig().receipt.teams || [];
    const team = teams.find(t => t.id === payload.teamId) || null;
    const next = {
      ...prev,
      docNumber: payload.docNumber !== undefined ? String(payload.docNumber).trim().slice(0, 40) : prev.docNumber,
      sentAt: payload.sentAt !== undefined ? String(payload.sentAt).trim().slice(0, 25) : prev.sentAt,
      target: payload.target !== undefined ? String(payload.target).trim().slice(0, 100) : prev.target,
      title: payload.title !== undefined ? String(payload.title).trim().slice(0, 160) : prev.title,
      method: payload.method !== undefined ? String(payload.method).trim().slice(0, 30) : prev.method,
      teamId: payload.teamId !== undefined ? String(payload.teamId) : prev.teamId,
      teamName: team ? team.name : (payload.teamName !== undefined ? String(payload.teamName).trim() : prev.teamName),
      manager: payload.manager !== undefined ? (String(payload.manager).trim() || team?.leader || '') : prev.manager,
      sender: payload.sender !== undefined ? String(payload.sender).trim().slice(0, 30) : prev.sender,
      note: payload.note !== undefined ? String(payload.note).trim().slice(0, 200) : prev.note,
      updatedAt: new Date().toISOString(),
    };
    ledger.dispatches[idx] = next;
    saveLedger(ledger);
    return next;
  }

  function deleteDispatch(id) {
    const ledger = readLedger();
    const target = ledger.dispatches.find(d => d.id === id);
    if (!target) return false;
    if (target.attachment?.storedName) {
      fs.rmSync(path.join(deskFilesDir, target.attachment.storedName), { force: true });
    }
    ledger.dispatches = ledger.dispatches.filter(d => d.id !== id);
    saveLedger(ledger);
    return true;
  }

  function listDispatches() {
    return readLedger().dispatches.sort((a, b) => {
      if (Number(a.year) !== Number(b.year)) return Number(b.year) - Number(a.year);
      if (Number(a.seq) !== Number(b.seq)) return Number(a.seq) - Number(b.seq);
      return new Date(a.sentAt || 0) - new Date(b.sentAt || 0);
    });
  }

  // ── 외부 직원용 접수·발송 전용 링크 (/desk/<token>) ──
  function toPublicDeskLink(link) {
    const { pinSalt, pinHash, ...rest } = link;
    const expired = link.expiresAt ? new Date(link.expiresAt).getTime() <= Date.now() : false;
    return { ...rest, expired, active: !link.revoked && !expired };
  }

  function listDeskLinks() {
    return readJson(deskLinksFile, []).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  }

  function saveDeskLinks(items) {
    writeJsonAtomic(deskLinksFile, items);
  }

  function getDeskLink(token) {
    if (!token || typeof token !== 'string') return null;
    return listDeskLinks().find(l => l.token === token) || null;
  }

  function createDeskLink({ title = '공문 접수·발송 포털', allowReceipt = true, allowDispatch = true, allowViewHistory = true, expiresHours = 720, pin = '' }) {
    const token = crypto.randomBytes(24).toString('base64url');
    const now = Date.now();
    const expiresAt = Number(expiresHours) > 0 ? new Date(now + Number(expiresHours) * 3600_000).toISOString() : null;
    let pinSalt = null;
    let pinHash = null;
    const trimmedPin = String(pin || '').trim();
    if (trimmedPin) {
      if (trimmedPin.length < 4 || trimmedPin.length > 20) {
        throw new Error('비밀번호는 4~20자로 설정해 주세요.');
      }
      pinSalt = crypto.randomBytes(16).toString('hex');
      pinHash = hashPin(trimmedPin, pinSalt);
    }
    const link = {
      token,
      title: String(title || '공문 접수·발송 포털').trim().slice(0, 80),
      allowReceipt: Boolean(allowReceipt),
      allowDispatch: Boolean(allowDispatch),
      allowViewHistory: Boolean(allowViewHistory),
      hasPin: Boolean(pinHash),
      pinSalt,
      pinHash,
      createdAt: new Date(now).toISOString(),
      expiresAt,
      uses: 0,
      lastUsedAt: null,
      revoked: false,
    };
    const items = listDeskLinks();
    items.unshift(link);
    saveDeskLinks(items);
    return toPublicDeskLink(link);
  }

  function recordDeskUse(token) {
    const items = listDeskLinks();
    const found = items.find(l => l.token === token);
    if (!found) return;
    found.uses = (found.uses || 0) + 1;
    found.lastUsedAt = new Date().toISOString();
    saveDeskLinks(items);
  }

  function revokeDeskLink(token) {
    const items = listDeskLinks();
    const found = items.find(l => l.token === token);
    if (!found) return null;
    found.revoked = true;
    saveDeskLinks(items);
    return toPublicDeskLink(found);
  }

  function deleteDeskLink(token) {
    const items = listDeskLinks();
    const next = items.filter(l => l.token !== token);
    if (next.length === items.length) return false;
    saveDeskLinks(next);
    const sessions = readJson(deskSessionsFile, {});
    for (const [k, v] of Object.entries(sessions)) {
      if (v.token === token) delete sessions[k];
    }
    writeJsonAtomic(deskSessionsFile, sessions);
    return true;
  }

  function createDeskSession(token) {
    const sid = crypto.randomBytes(24).toString('hex');
    const sessions = readJson(deskSessionsFile, {});
    const now = Date.now();
    for (const [k, v] of Object.entries(sessions)) {
      if (v.exp <= now) delete sessions[k];
    }
    sessions[sid] = { token, exp: now + 12 * 3600_000 };
    writeJsonAtomic(deskSessionsFile, sessions);
    return sid;
  }

  function hasValidDeskSession(sid, token) {
    if (!sid || !/^[a-f0-9]{48}$/.test(sid)) return false;
    const sessions = readJson(deskSessionsFile, {});
    const rec = sessions[sid];
    return Boolean(rec && rec.token === token && rec.exp > Date.now());
  }

  function createShare({ mailId, title, includeBody = true, includeReceipt = true, attachmentIds = [], expiresHours = 72, pin = '', allowDownload = false, note = '' }) {
    const token = crypto.randomBytes(24).toString('base64url');
    const now = Date.now();
    const expiresAt = Number(expiresHours) > 0 ? new Date(now + Number(expiresHours) * 3600_000).toISOString() : null;
    let pinSalt = null;
    let pinHash = null;
    const trimmedPin = String(pin || '').trim();
    if (trimmedPin) {
      if (trimmedPin.length < 4 || trimmedPin.length > 20) {
        throw new Error('열람 비밀번호는 4~20자로 설정해 주세요.');
      }
      pinSalt = crypto.randomBytes(16).toString('hex');
      pinHash = hashPin(trimmedPin, pinSalt);
    }
    const share = {
      token,
      mailId,
      title: String(title || '').slice(0, 120),
      includeBody: Boolean(includeBody),
      includeReceipt: Boolean(includeReceipt),
      attachmentIds: Array.isArray(attachmentIds) ? [...new Set(attachmentIds)] : [],
      allowDownload: Boolean(allowDownload),
      hasPin: Boolean(pinHash),
      pinSalt,
      pinHash,
      note: String(note || '').trim().slice(0, 300),
      createdAt: new Date(now).toISOString(),
      expiresAt,
      views: 0,
      lastViewedAt: null,
      revoked: false,
      pendingRenew: false,
      renewRequests: [],
    };
    const shares = listShares();
    shares.unshift(share);
    saveShares(shares);
    return toPublicShareAdmin(share);
  }

  function toPublicShareAdmin(share) {
    const { pinSalt, pinHash, ...rest } = share;
    const expired = share.expiresAt ? new Date(share.expiresAt).getTime() <= Date.now() : false;
    const renewRequests = Array.isArray(share.renewRequests) ? share.renewRequests : [];
    return { ...rest, expired, active: !share.revoked && !expired, renewRequests, pendingRenew: Boolean(share.pendingRenew) };
  }

  function requestShareRenew(token, { name = '', reason = '' } = {}) {
    const shares = listShares();
    const s = shares.find(item => item.token === token);
    if (!s) return null;
    const cleanName = String(name || '').trim().slice(0, 40) || '외부 열람자';
    const cleanReason = String(reason || '').trim().slice(0, 200);
    const list = Array.isArray(s.renewRequests) ? s.renewRequests : [];
    list.unshift({
      at: new Date().toISOString(),
      name: cleanName,
      reason: cleanReason,
    });
    s.renewRequests = list.slice(0, 10);
    s.pendingRenew = true;
    saveShares(shares);
    return toPublicShareAdmin(s);
  }

  function reviveShare(token, expiresHours = 72) {
    const shares = listShares();
    const s = shares.find(item => item.token === token);
    if (!s) return null;
    const hrs = Number(expiresHours);
    s.revoked = false;
    s.expiresAt = Number.isFinite(hrs) && hrs > 0 ? new Date(Date.now() + hrs * 3600_000).toISOString() : null;
    s.pendingRenew = false;
    s.revivedAt = new Date().toISOString();
    saveShares(shares);
    return toPublicShareAdmin(s);
  }

  function revokeShare(token) {
    const shares = listShares();
    const s = shares.find(item => item.token === token);
    if (!s) return null;
    s.revoked = true;
    saveShares(shares);
    return toPublicShareAdmin(s);
  }

  function deleteShare(token) {
    const shares = listShares();
    const next = shares.filter(item => item.token !== token);
    if (next.length === shares.length) return false;
    saveShares(next);
    const sessions = readJson(sessionsFile, {});
    for (const [k, v] of Object.entries(sessions)) {
      if (v.token === token) delete sessions[k];
    }
    writeJsonAtomic(sessionsFile, sessions);
    return true;
  }

  function recordShareView(token) {
    const shares = listShares();
    const s = shares.find(item => item.token === token);
    if (!s) return;
    s.views = (s.views || 0) + 1;
    s.lastViewedAt = new Date().toISOString();
    saveShares(shares);
  }

  function createShareSession(token) {
    const sid = crypto.randomBytes(24).toString('hex');
    const sessions = readJson(sessionsFile, {});
    const now = Date.now();
    // 오래된 세션 정리
    for (const [k, v] of Object.entries(sessions)) {
      if (v.exp <= now) delete sessions[k];
    }
    sessions[sid] = { token, exp: now + 12 * 3600_000 };
    writeJsonAtomic(sessionsFile, sessions);
    return sid;
  }

  function hasValidShareSession(sid, token) {
    if (!sid || !/^[a-f0-9]{48}$/.test(sid)) return false;
    const sessions = readJson(sessionsFile, {});
    const rec = sessions[sid];
    return Boolean(rec && rec.token === token && rec.exp > Date.now());
  }

  return {
    dataDir,
    archiveDir,
    getConfig,
    getPublicConfig,
    saveConfig,
    listMails,
    getMail,
    getMailDir,
    addMail,
    updateMail,
    deleteMail,
    computeNextReceiptNumber,
    computeNextDispatchNumber,
    getNextDispatchInfo,
    formatDispatchCode,
    saveMailReceipt,
    createStandaloneReceipt,
    deleteStandaloneReceipt,
    getReceiptRecord,
    replaceReceiptObject,
    clearMailReceipt,
    listReceipts,
    createDispatch,
    updateDispatch,
    deleteDispatch,
    listDispatches,
    getDeskAttachmentPath,
    listDeskLinks: () => listDeskLinks().map(toPublicDeskLink),
    getDeskLink,
    createDeskLink,
    recordDeskUse,
    revokeDeskLink,
    deleteDeskLink,
    createDeskSession,
    hasValidDeskSession,
    listShares: () => listShares().map(toPublicShareAdmin),
    getShare,
    createShare,
    revokeShare,
    reviveShare,
    requestShareRenew,
    deleteShare,
    recordShareView,
    createShareSession,
    hasValidShareSession,
    verifyPin,
  };
}
