import path from 'node:path';
import JSZip from 'jszip';

const esc = (s = '') => String(s)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const decodeXml = (s = '') => String(s).replace(/&(lt|gt|amp|quot|apos|#x[0-9a-f]+|#\d+);/gi, (_, g) =>
  g === 'lt' ? '<' : g === 'gt' ? '>' : g === 'amp' ? '&' : g === 'quot' ? '"' : g === 'apos' ? "'"
    : String.fromCodePoint(g[1].toLowerCase() === 'x' ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10)));

const xmlAttr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? decodeXml(m[1]) : null;
};

const isDateFormat = (code = '') => /[ymdh]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''));

function colLettersToIndex(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + ch.charCodeAt(0) - 64;
  return n;
}

function indexToColLetters(idx) {
  let s = '';
  let n = idx;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function serialToDate(n) {
  const ms = Math.round((n - 25569) * 86400000);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(n);
  const pad = v => String(v).padStart(2, '0');
  const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  return n % 1 ? `${day} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` : day;
}

function imageMime(name) {
  const ext = path.extname(name).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.bmp') return 'image/bmp';
  if (ext === '.svg') return 'image/svg+xml';
  return null;
}

async function zipText(zip, part) {
  const entry = zip.file(part.replace(/^\/+/, ''));
  return entry ? entry.async('string') : null;
}

function resolveTarget(baseDir, target = '') {
  if (!target) return '';
  if (target.startsWith('/')) return target.slice(1);
  return path.posix.normalize(path.posix.join(baseDir, target));
}

// ── XLSX 다중 시트 뷰어 (순수 CSS 탭 — <iframe sandbox=""> 내부에서 JS 없이 전환!) ──
export async function renderXlsxViewerHtml(buf, title) {
  const zip = await JSZip.loadAsync(buf);
  const wbXml = await zipText(zip, 'xl/workbook.xml');
  if (!wbXml) throw new Error('엑셀 통합문서 구조를 찾을 수 없습니다.');

  const relsXml = (await zipText(zip, 'xl/_rels/workbook.xml.rels')) || '';
  const relMap = new Map([...relsXml.matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => [
    xmlAttr(tag, 'Id'),
    xmlAttr(tag, 'Target'),
  ]));

  const sharedXml = (await zipText(zip, 'xl/sharedStrings.xml')) || '';
  const sharedStrings = [...sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map(([, si]) =>
    decodeXml([...si.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(m => m[1]).join(''))
  );

  const stylesXml = (await zipText(zip, 'xl/styles.xml')) || '';
  const numFmts = new Map([...stylesXml.matchAll(/<numFmt\b[^>]*>/g)].map(([tag]) => [
    Number(xmlAttr(tag, 'numFmtId')),
    xmlAttr(tag, 'formatCode') || '',
  ]));
  const xfs = (stylesXml.match(/<cellXfs\b[\s\S]*?<\/cellXfs>/)?.[0] || '').match(/<xf\b[^>]*>/g) || [];
  const dateStyles = new Set();
  xfs.forEach((tag, i) => {
    const id = Number(xmlAttr(tag, 'numFmtId') ?? 0);
    if ((id >= 14 && id <= 22) || (id >= 45 && id <= 47) || (numFmts.has(id) && isDateFormat(numFmts.get(id)))) {
      dateStyles.add(i);
    }
  });

  const sheetDefs = [...wbXml.matchAll(/<sheet\b[^>]*>/g)].map(([tag]) => ({
    name: xmlAttr(tag, 'name') || 'Sheet',
    part: resolveTarget('xl', relMap.get(xmlAttr(tag, 'r:id')) || ''),
  })).filter(s => s.part && s.part.includes('worksheet'));

  if (!sheetDefs.length) throw new Error('시트를 찾을 수 없습니다.');

  const MAX_ROWS = 400;
  const MAX_COLS = 50;
  const sheets = [];

  for (const def of sheetDefs) {
    const xml = (await zipText(zip, def.part)) || '';
    const rows = new Map();
    let maxRow = 0;
    let maxCol = 0;
    let truncated = false;

    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    for (const [, attrs, body = ''] of xml.matchAll(cellRe)) {
      const ref = xmlAttr(attrs, 'r');
      if (!ref) continue;
      const rm = ref.match(/^([A-Z]+)(\d+)$/);
      if (!rm) continue;
      const col = colLettersToIndex(rm[1]);
      const row = Number(rm[2]);
      if (row > MAX_ROWS || col > MAX_COLS) { truncated = true; continue; }

      const t = xmlAttr(attrs, 't');
      const s = Number(xmlAttr(attrs, 's') ?? 0);
      const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      const f = body.match(/<f\b[^>]*>([\s\S]*?)<\/f>/)?.[1];

      let text = '';
      let isNum = false;
      if (t === 's') text = sharedStrings[Number(v)] ?? '';
      else if (t === 'inlineStr') text = decodeXml([...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(m => m[1]).join(''));
      else if (t === 'b') text = v === '1' ? 'TRUE' : 'FALSE';
      else if (t === 'str' || t === 'e') text = decodeXml(v ?? '');
      else if (v !== undefined) {
        const num = Number(v);
        if (dateStyles.has(s) && Number.isFinite(num)) text = serialToDate(num);
        else if (Number.isFinite(num)) { text = String(v); isNum = true; }
        else text = v;
      }

      if (!rows.has(row)) rows.set(row, new Map());
      rows.get(row).set(col, { text, isNum, formula: f ? decodeXml(f) : '' });
      if (row > maxRow) maxRow = row;
      if (col > maxCol) maxCol = col;
    }

    sheets.push({ name: def.name, rows, maxRow, maxCol, truncated });
  }

  const radioCss = sheets.map((_, i) => `#sh-${i}:checked ~ .sheet-tabs label[for="sh-${i}"]{background:#fff;color:#191f28;box-shadow:0 2px 6px rgba(25,35,52,.12);border-color:#cdd3de;} #sh-${i}:checked ~ .sheet-panels .sheet-panel-${i}{display:block;}`).join('\n');
  const radios = sheets.map((_, i) => `<input type="radio" name="sheet-tab" id="sh-${i}" class="sh-radio" ${i === 0 ? 'checked' : ''}>`).join('\n');
  const labels = sheets.map((s, i) => `<label for="sh-${i}" class="sh-tab">${esc(s.name)}</label>`).join('');
  const panels = sheets.map((s, i) => {
    if (!s.maxRow || !s.maxCol) {
      return `<div class="sheet-panel sheet-panel-${i}"><div class="empty-msg">빈 시트입니다.</div></div>`;
    }
    const colHeaders = `<tr><th class="rn"></th>${Array.from({ length: s.maxCol }, (_, c) => `<th class="ch">${indexToColLetters(c + 1)}</th>`).join('')}</tr>`;
    const bodyRows = [];
    for (let r = 1; r <= s.maxRow; r++) {
      const rMap = s.rows.get(r);
      const cells = [];
      for (let c = 1; c <= s.maxCol; c++) {
        const cell = rMap?.get(c);
        const cls = cell?.isNum ? ' class="num"' : '';
        const tip = cell?.formula ? ` title="수식: =${esc(cell.formula)}"` : '';
        cells.push(`<td${cls}${tip}>${esc(cell?.text ?? '')}</td>`);
      }
      bodyRows.push(`<tr><th class="rn">${r}</th>${cells.join('')}</tr>`);
    }
    return `<div class="sheet-panel sheet-panel-${i}">
      <div class="sheet-meta">시트: <strong>${esc(s.name)}</strong> · ${s.maxRow}행 × ${s.maxCol}열${s.truncated ? ' (일부 대용량 범위 생략 · 원본 다운로드 권장)' : ''}</div>
      <div class="grid-scroll"><table class="xl-grid"><thead>${colHeaders}</thead><tbody>${bodyRows.join('')}</tbody></table></div>
    </div>`;
  }).join('\n');

  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;">
<title>${esc(title)}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 16px; background: #eceef2; color: #191f28; font-family: 'Pretendard', 'Segoe UI', 'Malgun Gothic', sans-serif; }
  .wrap { max-width: 100%; background: #f8f9fb; border: 1px solid #dde1e8; border-radius: 14px; padding: 14px; box-shadow: 0 6px 20px rgba(25,35,52,.08); }
  .head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; }
  .badge { font-size: 11px; font-weight: 800; padding: 3px 9px; border-radius: 999px; background: #d7f5e7; color: #13865a; }
  .title { font-size: 14px; font-weight: 800; }
  .sh-radio { position: absolute; opacity: 0; pointer-events: none; }
  .sheet-tabs { display: flex; gap: 6px; overflow-x: auto; padding: 6px; background: #e5e8ee; border-radius: 10px; margin-bottom: 10px; }
  .sh-tab { padding: 6px 12px; border-radius: 8px; font-size: 12.5px; font-weight: 700; color: #4e5968; cursor: pointer; white-space: nowrap; border: 1px solid transparent; }
  .sheet-panel { display: none; }
  .sheet-meta { font-size: 12px; color: #4e5968; margin-bottom: 8px; }
  .grid-scroll { overflow: auto; max-height: 76vh; background: #fff; border: 1px solid #cbd2dc; border-radius: 10px; }
  .xl-grid { border-collapse: collapse; font-size: 12.5px; width: max-content; min-width: 100%; }
  .xl-grid th, .xl-grid td { border: 1px solid #d7dce4; padding: 5px 9px; white-space: pre-wrap; word-break: break-word; max-width: 320px; vertical-align: top; }
  .xl-grid thead th.ch { position: sticky; top: 0; z-index: 2; background: #f0f3f8; color: #4e5968; font-weight: 700; text-align: center; min-width: 68px; }
  .xl-grid th.rn { position: sticky; left: 0; z-index: 1; background: #f0f3f8; color: #6b7684; font-weight: 600; text-align: center; width: 40px; min-width: 40px; }
  .xl-grid thead th.rn { z-index: 3; top: 0; left: 0; }
  .xl-grid tr:nth-child(even) td { background: #fafbfd; }
  .xl-grid td.num { text-align: right; font-variant-numeric: tabular-nums; }
  .empty-msg { padding: 36px; text-align: center; color: #6b7684; font-size: 13px; background: #fff; border-radius: 10px; }
  ${radioCss}
  @media (prefers-color-scheme: dark) {
    body { background: #1b1f27; color: #f2f4f8; }
    .wrap { background: #262b36; border-color: #323846; }
    .sheet-tabs { background: #1f242e; }
    .sh-tab { color: #b4bdcb; }
    .grid-scroll, .empty-msg { background: #1f242e; border-color: #3a4150; }
    .xl-grid th, .xl-grid td { border-color: #323846; color: #f2f4f8; }
    .xl-grid thead th.ch, .xl-grid th.rn { background: #2f3644; color: #b4bdcb; }
    .xl-grid tr:nth-child(even) td { background: #242a35; }
  }
</style>
</head>
<body>
<div class="wrap">
  <div class="head"><span class="badge">스마트오피스 시트 뷰어 · XLSX</span><span class="title">${esc(title)}</span></div>
  ${radios}
  <div class="sheet-tabs">${labels}</div>
  <div class="sheet-panels">${panels}</div>
</div>
</body>
</html>`;
}

// ── PPTX 16:9 슬라이드 덱 뷰어 (이미지 인라인 · 표 · 발표자 노트) ──
function extractRunsText(xml) {
  return decodeXml([...xml.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map(m => m[1]).join(''));
}

function parseSlideBlocks(slideXml) {
  const blocks = [];
  // 표(<a:tbl>)와 도형(<p:sp>)을 문서 등장 순서대로 분리
  const tokenRe = /<a:tbl\b[\s\S]*?<\/a:tbl>|<p:sp\b[\s\S]*?<\/p:sp>/g;
  for (const m of slideXml.matchAll(tokenRe)) {
    const chunk = m[0];
    if (chunk.startsWith('<a:tbl')) {
      const rows = [];
      for (const rm of chunk.matchAll(/<a:tr\b[\s\S]*?<\/a:tr>/g)) {
        const cells = [...rm[0].matchAll(/<a:tc\b[\s\S]*?<\/a:tc>/g)].map(cm =>
          [...cm[0].matchAll(/<a:p\b[\s\S]*?<\/a:p>/g)].map(pm => extractRunsText(pm[0])).filter(Boolean).join('\n')
        );
        if (cells.some(Boolean)) rows.push(cells);
      }
      if (rows.length) blocks.push({ type: 'table', rows });
    } else {
      const isTitle = /<p:ph[^>]*type="(title|ctrTitle)"/i.test(chunk);
      const paras = [...chunk.matchAll(/<a:p\b[\s\S]*?<\/a:p>/g)].map(pm => {
        const pXml = pm[0];
        const lvl = Number(pXml.match(/<a:pPr[^>]*\blvl="(\d+)"/)?.[1] || 0);
        const text = extractRunsText(pXml).trim();
        return text ? { text, lvl } : null;
      }).filter(Boolean);
      if (paras.length) blocks.push({ type: isTitle ? 'title' : 'text', paras });
    }
  }
  return blocks;
}

export async function renderPptxViewerHtml(buf, title) {
  const zip = await JSZip.loadAsync(buf);
  const presXml = await zipText(zip, 'ppt/presentation.xml');
  if (!presXml) throw new Error('PPTX 프레젠테이션 구조를 찾을 수 없습니다.');

  const presRelsXml = (await zipText(zip, 'ppt/_rels/presentation.xml.rels')) || '';
  const presRels = new Map([...presRelsXml.matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => [
    xmlAttr(tag, 'Id'),
    xmlAttr(tag, 'Target'),
  ]));

  const slideOrder = [...presXml.matchAll(/<p:sldId\b[^>]*>/g)].map(([tag]) => {
    const rid = xmlAttr(tag, 'r:id');
    return resolveTarget('ppt', presRels.get(rid) || '');
  }).filter(p => p && zip.file(p));

  if (!slideOrder.length) {
    // 폴백: slides 폴더에서 번호순 정렬
    for (const name of Object.keys(zip.files).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) {
      if (/^ppt\/slides\/slide\d+\.xml$/i.test(name)) slideOrder.push(name);
    }
  }
  if (!slideOrder.length) throw new Error('슬라이드를 찾을 수 없습니다.');

  const slidesHtml = [];
  for (let i = 0; i < slideOrder.length; i++) {
    const slidePath = slideOrder[i];
    const slideXml = (await zipText(zip, slidePath)) || '';
    const slideBase = path.posix.basename(slidePath);
    const relPath = path.posix.join(path.posix.dirname(slidePath), '_rels', `${slideBase}.rels`);
    const relXml = (await zipText(zip, relPath)) || '';
    const relEntries = [...relXml.matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => ({
      id: xmlAttr(tag, 'Id'),
      type: xmlAttr(tag, 'Type') || '',
      target: xmlAttr(tag, 'Target') || '',
    }));

    // 슬라이드 이미지 인라인 (data URI, 장당 최대 5MB)
    const images = [];
    for (const rel of relEntries) {
      if (!/\/image$/i.test(rel.type)) continue;
      const imgPart = resolveTarget(path.posix.dirname(slidePath), rel.target);
      const mime = imageMime(imgPart);
      const file = zip.file(imgPart);
      if (mime && file) {
        const imgBuf = await file.async('nodebuffer');
        if (imgBuf.length <= 5 * 1024 * 1024) {
          images.push(`<img src="data:${mime};base64,${imgBuf.toString('base64')}" alt="슬라이드 이미지">`);
        }
      }
    }

    // 발표자 노트
    let notes = '';
    const noteRel = relEntries.find(r => /\/notesSlide$/i.test(r.type));
    if (noteRel) {
      const notePart = resolveTarget(path.posix.dirname(slidePath), noteRel.target);
      const noteXml = (await zipText(zip, notePart)) || '';
      const noteTexts = [...noteXml.matchAll(/<a:p\b[\s\S]*?<\/a:p>/g)].map(m => extractRunsText(m[0]).trim()).filter(t => t && !/^\d+$/.test(t));
      notes = noteTexts.join('\n');
    }

    const blocks = parseSlideBlocks(slideXml);
    const blockHtml = blocks.map(b => {
      if (b.type === 'title') {
        return `<h2 class="sl-title">${b.paras.map(p => esc(p.text)).join('<br>')}</h2>`;
      }
      if (b.type === 'table') {
        const rows = b.rows.map((r, rIdx) => `<tr>${r.map(c => rIdx === 0 ? `<th>${esc(c)}</th>` : `<td>${esc(c)}</td>`).join('')}</tr>`).join('');
        return `<table class="sl-table">${rows}</table>`;
      }
      return `<div class="sl-text">${b.paras.map(p => `<p style="padding-left:${p.lvl * 16}px">${p.lvl > 0 ? '· ' : ''}${esc(p.text)}</p>`).join('')}</div>`;
    }).join('');

    slidesHtml.push(`<article class="slide-wrap">
      <div class="slide-label">슬라이드 ${i + 1} / ${slideOrder.length}</div>
      <section class="slide-card">
        <div class="slide-body">${blockHtml || (!images.length ? '<p class="muted">(텍스트 없음)</p>' : '')}</div>
        ${images.length ? `<div class="slide-images">${images.slice(0, 6).join('')}</div>` : ''}
      </section>
      ${notes ? `<div class="slide-notes"><strong>발표자 노트:</strong> ${esc(notes)}</div>` : ''}
    </article>`);
  }

  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;">
<title>${esc(title)}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 20px 16px 48px; background: #eceef2; color: #191f28; font-family: 'Pretendard', 'Segoe UI', 'Malgun Gothic', sans-serif; }
  .deck-head { max-width: 960px; margin: 0 auto 16px; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .badge { font-size: 11px; font-weight: 800; padding: 3px 9px; border-radius: 999px; background: #fef1d1; color: #a66300; }
  .deck-title { font-size: 14.5px; font-weight: 800; }
  .slide-wrap { max-width: 960px; margin: 0 auto 22px; page-break-after: always; }
  .slide-label { font-size: 11.5px; font-weight: 700; color: #4e5968; margin: 0 0 6px 4px; }
  .slide-card {
    background: #fff; color: #191f28; border-radius: 14px; border: 1px solid #d5dce6;
    box-shadow: 0 8px 24px rgba(25,35,52,.10); padding: 28px 34px;
    min-height: 280px; display: flex; flex-direction: column; gap: 16px;
  }
  .sl-title { margin: 0 0 4px; font-size: 22px; font-weight: 800; color: #191f28; border-bottom: 2px solid #3b86f7; padding-bottom: 8px; line-height: 1.3; }
  .sl-text p { margin: 0 0 6px; font-size: 14.5px; line-height: 1.6; color: #2b3340; }
  .sl-table { border-collapse: collapse; width: 100%; font-size: 13px; margin: 4px 0; }
  .sl-table th, .sl-table td { border: 1px solid #d2d7e0; padding: 7px 10px; text-align: left; vertical-align: top; white-space: pre-wrap; }
  .sl-table th { background: #f2f4f8; font-weight: 700; }
  .slide-images { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; align-items: start; }
  .slide-images img { max-width: 100%; max-height: 360px; object-fit: contain; border-radius: 8px; border: 1px solid #e2e6ee; background: #fafbfd; margin: 0 auto; display: block; }
  .slide-notes { margin-top: 8px; padding: 10px 14px; border-radius: 10px; background: #f8f9fb; border: 1px solid #dde1e8; font-size: 12.5px; color: #4e5968; white-space: pre-wrap; line-height: 1.5; }
  .muted { color: #8b95a1; font-size: 13px; }
  @media (prefers-color-scheme: dark) {
    body { background: #1b1f27; color: #f2f4f8; }
    .slide-label { color: #b4bdcb; }
    .slide-notes { background: #262b36; border-color: #323846; color: #b4bdcb; }
  }
  @media (max-width: 640px) { .slide-card { padding: 18px 16px; min-height: 180px; } .sl-title { font-size: 18px; } }
  @media print { body { background: #fff; padding: 0; } .deck-head { display: none; } .slide-card { box-shadow: none; } }
</style>
</head>
<body>
  <div class="deck-head"><span class="badge">스마트오피스 슬라이드 뷰어 · PPTX (${slideOrder.length}장)</span><span class="deck-title">${esc(title)}</span></div>
  ${slidesHtml.join('\n')}
</body>
</html>`;
}
