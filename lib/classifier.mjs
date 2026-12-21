import path from 'node:path';

export const DEFAULT_RULES = [
  {
    id: 'official',
    name: '공문·안내',
    color: '#2266cc',
    bg: '#dce9fe',
    keywords: ['공문', '협조', '안내', '알림', '통보', '시행', '공고', '모집', '회신', '요청'],
    senders: ['.go.kr', '.or.kr'],
    extensions: [],
  },
  {
    id: 'finance',
    name: '회계·정산',
    color: '#13865a',
    bg: '#d7f5e7',
    keywords: ['정산', '예산', '결산', '영수증', '세금계산서', '견적', '입금', '지출', '청구', '보조금', '급여', '회계'],
    senders: [],
    extensions: ['.xlsx', '.xls', '.csv'],
  },
  {
    id: 'program',
    name: '사업·행사',
    color: '#a66300',
    bg: '#fef1d1',
    keywords: ['행사', '프로그램', '교육', '회의', '간담회', '워크숍', '일정', '참석', '보고', '홍보', '포스터'],
    senders: [],
    extensions: ['.pptx', '.ppt'],
  },
  {
    id: 'form',
    name: '양식·서식',
    color: '#4255c9',
    bg: '#e3e7fd',
    keywords: ['양식', '서식', '신청서', '계획서', '보고서', '동의서', '제출', '작성'],
    senders: [],
    extensions: ['.hwpx', '.hwp', '.docx', '.doc'],
  },
  {
    id: 'case',
    name: '상담·사례',
    color: '#c63b47',
    bg: '#fde2e4',
    keywords: ['사례', '상담', '의뢰', '대상자', '이용자', '가정방문', '돌봄', '지원'],
    senders: [],
    extensions: [],
  },
  {
    id: 'general',
    name: '일반',
    color: '#4e5968',
    bg: '#e5e8ee',
    keywords: [],
    senders: [],
    extensions: [],
  },
];

export function detectFileKind(filename = '') {
  const ext = path.extname(filename).toLowerCase();
  if (['.hwp', '.hwpx', '.hwpml'].includes(ext)) return { kind: 'hwp', label: '한글', badge: 'HWP', ext };
  if (['.docx', '.doc', '.rtf', '.odt'].includes(ext)) return { kind: 'word', label: '워드', badge: 'DOC', ext };
  if (['.xlsx', '.xls', '.csv', '.tsv', '.ods'].includes(ext)) return { kind: 'sheet', label: '스프레드시트', badge: 'XLS', ext };
  if (['.pptx', '.ppt', '.odp'].includes(ext)) return { kind: 'slides', label: '슬라이드', badge: 'PPT', ext };
  if (ext === '.pdf') return { kind: 'pdf', label: 'PDF', badge: 'PDF', ext };
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'].includes(ext)) return { kind: 'image', label: '이미지', badge: 'IMG', ext };
  if (['.txt', '.md', '.log', '.json', '.xml'].includes(ext)) return { kind: 'text', label: '텍스트', badge: 'TXT', ext };
  if (['.html', '.htm'].includes(ext)) return { kind: 'html', label: '웹문서', badge: 'HTML', ext };
  if (['.zip', '.7z', '.rar', '.alz', '.egg'].includes(ext)) return { kind: 'archive', label: '압축파일', badge: 'ZIP', ext };
  return { kind: 'other', label: '기타', badge: (ext.slice(1, 5) || 'FILE').toUpperCase(), ext };
}

export function sanitizeSegment(value, fallback = 'untitled', maxLen = 60) {
  const cleaned = String(value ?? '')
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/\.+$/g, '')
    .trim();
  const sliced = cleaned.slice(0, maxLen).trim();
  if (!sliced || sliced === '.' || sliced === '..') return fallback;
  // Windows 예약 장치명 회피
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(sliced)) return `_${sliced}`;
  return sliced;
}

export function uniqueFilename(rawName, usedNames) {
  const safe = sanitizeSegment(rawName, '첨부파일', 120);
  const ext = path.extname(safe);
  const base = ext ? safe.slice(0, -ext.length) : safe;
  let candidate = safe;
  let i = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${base}_${i}${ext}`;
    i++;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

export function classifyMail({ subject = '', from = '', text = '', attachments = [] }, rules = DEFAULT_RULES) {
  const activeRules = Array.isArray(rules) && rules.length ? rules : DEFAULT_RULES;
  const hay = `${subject} ${text.slice(0, 600)} ${attachments.map(a => a.filename || '').join(' ')}`.toLowerCase();
  const fromLower = String(from || '').toLowerCase();
  const exts = new Set(attachments.map(a => path.extname(a.filename || '').toLowerCase()).filter(Boolean));

  let bestRule = null;
  let bestScore = 0;

  for (const rule of activeRules) {
    if (!rule || rule.id === 'general') continue;
    let score = 0;
    const keywords = Array.isArray(rule.keywords) ? rule.keywords : [];
    const senders = Array.isArray(rule.senders) ? rule.senders : [];
    const extensions = Array.isArray(rule.extensions) ? rule.extensions : [];

    for (const kw of keywords) {
      const k = String(kw || '').trim().toLowerCase();
      if (!k) continue;
      if (subject.toLowerCase().includes(k)) score += 5;
      else if (hay.includes(k)) score += 2;
    }
    for (const sd of senders) {
      const s = String(sd || '').trim().toLowerCase();
      if (s && fromLower.includes(s)) score += 4;
    }
    for (const ex of extensions) {
      const e = String(ex || '').trim().toLowerCase();
      if (e && exts.has(e.startsWith('.') ? e : `.${e}`)) score += 2;
    }

    if (score > bestScore) {
      bestScore = score;
      bestRule = rule;
    }
  }

  const fallback = activeRules.find(r => r.id === 'general') || DEFAULT_RULES[DEFAULT_RULES.length - 1];
  const picked = bestScore > 0 && bestRule ? bestRule : fallback;
  return { id: picked.id, name: picked.name, color: picked.color, bg: picked.bg };
}

export function buildArchiveFolderName(dateIso, fromName, subject, mailId) {
  const d = new Date(dateIso || Date.now());
  const pad = n => String(n).padStart(2, '0');
  const month = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  const day = `${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  const who = sanitizeSegment(fromName || '보낸사람없음', '보낸사람없음', 20);
  const title = sanitizeSegment(subject || '제목없음', '제목없음', 36);
  const shortId = sanitizeSegment(mailId, 'id', 10);
  return { month, folder: `${day}_${who}_${title}_${shortId}` };
}

export function isPathInside(parent, target) {
  const rel = path.relative(path.resolve(parent), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
