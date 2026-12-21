import fs from 'node:fs';
import path from 'node:path';
import * as kordoc from 'kordoc';
import { detectFileKind } from './classifier.mjs';
import { renderPptxViewerHtml, renderXlsxViewerHtml } from './office-viewer.mjs';

const PREVIEW_CSS = `
  :root { color-scheme: light dark; }
  body {
    margin: 0; padding: 28px 20px 48px;
    background: #eceef2; color: #191f28;
    font-family: 'Pretendard', 'Segoe UI', 'Malgun Gothic', 'Apple SD Gothic Neo', sans-serif;
    line-height: 1.65;
  }
  .doc-sheet {
    max-width: 920px; margin: 0 auto;
    background: #ffffff; color: #191f28;
    padding: 36px 40px; border-radius: 14px;
    box-shadow: 0 6px 20px rgba(25, 35, 52, .08);
    overflow-x: auto;
  }
  .doc-badge {
    display: inline-block; font-size: 11px; font-weight: 700;
    padding: 3px 9px; border-radius: 999px;
    background: #dce9fe; color: #2266cc; margin-bottom: 14px;
  }
  h1, h2, h3, h4 { color: #191f28; line-height: 1.35; margin: 1.2em 0 .5em; }
  h1 { font-size: 1.55em; border-bottom: 1px solid #e5e8ee; padding-bottom: .35em; }
  h2 { font-size: 1.25em; }
  table { border-collapse: collapse; width: 100%; margin: 14px 0; font-size: 13.5px; }
  th, td { border: 1px solid #d2d7e0; padding: 7px 10px; vertical-align: top; text-align: left; }
  th { background: #f2f4f8; font-weight: 700; }
  tr:nth-child(even) td { background: #fafbfd; }
  pre {
    white-space: pre-wrap; word-break: break-word;
    background: #f5f7fa; border: 1px solid #e2e6ee;
    border-radius: 10px; padding: 14px 16px;
    font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
    font-size: 13px; line-height: 1.6;
  }
  blockquote { margin: 12px 0; padding: 8px 14px; border-left: 3px solid #3b86f7; background: #f4f8ff; border-radius: 0 8px 8px 0; }
  img { max-width: 100%; height: auto; border-radius: 6px; }
  .sheet-table-wrap { overflow-x: auto; max-height: 78vh; }
  .sheet-table-wrap th { position: sticky; top: 0; z-index: 1; }
  .note { color: #4e5968; font-size: 13px; background: #f5f7fa; padding: 10px 14px; border-radius: 10px; margin-bottom: 16px; }
  @media (prefers-color-scheme: dark) {
    body { background: #1b1f27; color: #f2f4f8; }
    .doc-sheet { background: #262b36; color: #f2f4f8; box-shadow: 0 8px 24px rgba(0,0,0,.35); }
    h1, h2, h3, h4 { color: #f2f4f8; }
    h1 { border-bottom-color: #3a4150; }
    th, td { border-color: #3c4353; }
    th { background: #2f3644; }
    tr:nth-child(even) td { background: #2a303d; }
    pre { background: #1f242e; border-color: #323846; color: #e5e8ee; }
    blockquote { background: #243146; }
    .note { background: #1f242e; color: #b4bdcb; }
  }
  @media (max-width: 640px) {
    body { padding: 12px 8px 32px; }
    .doc-sheet { padding: 20px 16px; border-radius: 10px; }
  }
  @media print {
    body { background: #fff; padding: 0; }
    .doc-sheet { box-shadow: none; padding: 0; max-width: none; }
    .doc-badge { display: none; }
  }
`;

export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapDocHtml(title, bodyHtml, badgeText = '') {
  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;">
<title>${escapeHtml(title)}</title>
<style>${PREVIEW_CSS}</style>
</head>
<body>
<div class="doc-sheet">
${badgeText ? `<div class="doc-badge">${escapeHtml(badgeText)}</div>` : ''}
${bodyHtml}
</div>
</body>
</html>`;
}

function enhanceKordocSvgHtml(html) {
  // kordoc renderDocument(html)의 자체 페이지를 모바일/데스크톱에서 보기 좋게 여백과 그림자를 조금 다듬는다.
  const tweak = `<style>
    html, body { background: #eceef2 !important; }
    .kordoc-page { margin: 18px auto !important; box-shadow: 0 6px 20px rgba(25,35,52,.12) !important; border-radius: 4px; background: #fff; max-width: calc(100vw - 24px); overflow: hidden; }
    .kordoc-page svg { width: 100% !important; height: auto !important; display: block; }
    @media (prefers-color-scheme: dark) { html, body { background: #1b1f27 !important; } }
    @media print { html, body { background: #fff !important; } .kordoc-page { margin: 0 !important; box-shadow: none !important; max-width: none; } }
  </style>`;
  if (html.includes('</head>')) return html.replace('</head>', `${tweak}\n</head>`);
  return tweak + html;
}

function decodeSmartText(buf) {
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  const replacementCount = (utf8.match(/\uFFFD/g) || []).length;
  if (replacementCount === 0) return utf8.replace(/^\uFEFF/, '');
  try {
    const euckr = new TextDecoder('euc-kr', { fatal: false }).decode(buf);
    const euckrRep = (euckr.match(/\uFFFD/g) || []).length;
    if (euckrRep < replacementCount) return euckr;
  } catch { /* ignore */ }
  return utf8.replace(/^\uFEFF/, '');
}

function parseDelimited(text, delimiter = ',') {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') inQuotes = true;
      else if (ch === delimiter) { row.push(field); field = ''; }
      else if (ch === '\r') {
        if (text[i + 1] === '\n') i++;
        row.push(field); rows.push(row); row = []; field = '';
      } else if (ch === '\n') {
        row.push(field); rows.push(row); row = []; field = '';
      } else {
        field += ch;
      }
    }
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function markdownToSafeHtml(md, title) {
  try {
    const rendered = kordoc.renderHtml(md, { title });
    // kordoc.renderHtml은 자체 HTML 문서를 반환한다. body 안쪽만 추출해 우리 스타일로 감싼다.
    const match = rendered.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    const inner = match ? match[1] : `<pre>${escapeHtml(md)}</pre>`;
    return inner;
  } catch {
    return `<pre>${escapeHtml(md)}</pre>`;
  }
}

export function getPreviewDescriptor(filename) {
  const { kind, ext, label } = detectFileKind(filename);
  if (kind === 'pdf') return { mode: 'pdf', supportsTextMode: true, supportsLayoutMode: false, label };
  if (kind === 'image') return { mode: ext === '.svg' ? 'svg' : 'image', supportsTextMode: false, supportsLayoutMode: false, label };
  if (kind === 'hwp') return { mode: 'converted', supportsTextMode: true, supportsLayoutMode: ext === '.hwp' || ext === '.hwpx', label };
  // 구버전 바이너리(.ppt / .doc)는 kordoc 미지원 → 다운로드 안내로 깔끔하게 처리
  if (ext === '.ppt' || ext === '.doc') return { mode: 'unsupported', supportsTextMode: false, supportsLayoutMode: false, label };
  if (['.xlsx', '.pptx'].includes(ext)) return { mode: 'converted', supportsTextMode: true, supportsLayoutMode: true, label };
  if (['word', 'sheet', 'slides', 'text', 'html'].includes(kind)) return { mode: 'converted', supportsTextMode: false, supportsLayoutMode: false, label };
  return { mode: 'unsupported', supportsTextMode: false, supportsLayoutMode: false, label };
}

export async function ensureConvertedPreview(srcPath, convertedDir, attId, originalName, variant = 'default', force = false) {
  fs.mkdirSync(convertedDir, { recursive: true });
  const ext = path.extname(originalName).toLowerCase();
  const safeVariant = variant === 'text' ? 'text' : 'default';
  const outHtml = path.join(convertedDir, `${attId}.${safeVariant}.html`);

  if (!force && fs.existsSync(outHtml)) {
    return {
      ok: true,
      outPath: outHtml,
      renderer: safeVariant === 'text' ? 'kordoc-text' : 'cached',
      variant: safeVariant,
    };
  }

  const buf = fs.readFileSync(srcPath);
  const title = originalName;
  let html = '';
  let renderer = 'kordoc';
  let warning = null;

  try {
    if (ext === '.csv' || ext === '.tsv') {
      const text = decodeSmartText(buf);
      const rows = parseDelimited(text, ext === '.tsv' ? '\t' : ',').slice(0, 1000);
      const header = rows[0] || [];
      const bodyRows = rows.slice(1);
      const ths = header.map(c => `<th>${escapeHtml(c)}</th>`).join('');
      const trs = bodyRows.map(r => `<tr>${header.map((_, i) => `<td>${escapeHtml(r[i] ?? '')}</td>`).join('')}</tr>`).join('');
      html = wrapDocHtml(
        title,
        `<h1>${escapeHtml(title)}</h1><div class="sheet-table-wrap"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`,
        `표 미리보기 · ${rows.length}행`
      );
      renderer = 'csv-table';
    } else if (['.txt', '.log', '.json', '.xml'].includes(ext)) {
      let text = decodeSmartText(buf);
      if (ext === '.json') {
        try { text = JSON.stringify(JSON.parse(text), null, 2); } catch { /* raw */ }
      }
      html = wrapDocHtml(title, `<h1>${escapeHtml(title)}</h1><pre>${escapeHtml(text)}</pre>`, '텍스트 미리보기');
      renderer = 'plain-text';
    } else if (ext === '.md') {
      const text = decodeSmartText(buf);
      html = wrapDocHtml(title, markdownToSafeHtml(text, title), '마크다운 미리보기');
      renderer = 'markdown';
    } else if (ext === '.html' || ext === '.htm') {
      const text = decodeSmartText(buf);
      // 스크립트 실행은 CSP + iframe sandbox="" 이중으로 차단한다.
      const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;">`;
      html = text.includes('<head') ? text.replace(/<head[^>]*>/i, m => `${m}\n${csp}`) : `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8">${csp}</head><body>${text}</body></html>`;
      renderer = 'html-sandboxed';
    } else if (ext === '.xlsx' && safeVariant !== 'text') {
      // 스마트오피스 시트 뷰어 (다중 시트 CSS 탭 + 행/열 고정 + 날짜/수식 지원)
      try {
        html = await renderXlsxViewerHtml(buf, title);
        renderer = 'smartoffice-sheet';
      } catch (sheetErr) {
        warning = `시트 뷰어 대신 kordoc 표 변환으로 표시했습니다 (${sheetErr.message})`;
        const parsed = await kordoc.parse(buf, { ocr: false, layoutTables: 'keep', keepTrailingEmptyCols: true });
        if (!parsed.success) throw new Error(parsed.error || '엑셀 문서를 읽지 못했습니다.');
        html = wrapDocHtml(title, `<div class="note">${escapeHtml(warning)}</div>` + markdownToSafeHtml(parsed.markdown || '(내용 없음)', title), '스마트오피스 엔진(kordoc) · XLSX');
        renderer = 'kordoc-markdown-fallback';
      }
    } else if (ext === '.pptx' && safeVariant !== 'text') {
      // 스마트오피스 슬라이드 뷰어 (16:9 카드 + 이미지 인라인 + 표 + 발표자 노트)
      try {
        html = await renderPptxViewerHtml(buf, title);
        renderer = 'smartoffice-slides';
      } catch (slideErr) {
        warning = `슬라이드 뷰어 대신 kordoc 문서 변환으로 표시했습니다 (${slideErr.message})`;
        const parsed = await kordoc.parse(buf, { ocr: false, layoutTables: 'keep', keepTrailingEmptyCols: true });
        if (!parsed.success) throw new Error(parsed.error || 'PPTX 문서를 읽지 못했습니다.');
        html = wrapDocHtml(title, `<div class="note">${escapeHtml(warning)}</div>` + markdownToSafeHtml(parsed.markdown || '(내용 없음)', title), '스마트오피스 엔진(kordoc) · PPTX');
        renderer = 'kordoc-markdown-fallback';
      }
    } else if ((ext === '.hwpx' || ext === '.hwp') && safeVariant !== 'text') {
      // 스마트오피스와 같은 kordoc 엔진: 원본 조판 보존 SVG → 자급자족 HTML
      try {
        const rendered = await kordoc.renderDocument(buf, { format: 'html', title, reflow: true });
        const asset = rendered.assets?.find(a => a.format === 'html');
        if (asset && typeof asset.data === 'string' && asset.data.includes('<svg')) {
          html = enhanceKordocSvgHtml(asset.data);
          renderer = 'kordoc-layout';
        } else {
          throw new Error('SVG 조판 결과를 만들지 못했습니다.');
        }
      } catch (layoutErr) {
        warning = `원본 조판 변환 대신 텍스트·표 추출로 표시했습니다 (${layoutErr.message})`;
        const parsed = await kordoc.parse(buf, { ocr: false, layoutTables: 'keep', keepTrailingEmptyCols: true });
        if (!parsed.success) throw new Error(parsed.error || '한글 문서를 읽지 못했습니다.');
        const note = `<div class="note">${escapeHtml(warning)}</div>`;
        html = wrapDocHtml(title, note + markdownToSafeHtml(parsed.markdown || '(내용 없음)', title), `스마트오피스 엔진(kordoc) · ${ext.slice(1).toUpperCase()}`);
        renderer = 'kordoc-markdown-fallback';
      }
    } else {
      // HWP(텍스트 모드), DOCX, XLSX, XLS, PPTX, PDF(텍스트 추출 모드), HWPML 등
      const parsed = await kordoc.parse(buf, { ocr: false, layoutTables: 'keep', keepTrailingEmptyCols: true });
      if (!parsed.success) throw new Error(parsed.error || '문서 내용을 추출하지 못했습니다.');
      const md = parsed.markdown || '';
      if (!md.trim()) {
        html = wrapDocHtml(title, `<div class="note">추출할 텍스트가 없습니다. 스캔된 이미지 PDF이거나 빈 문서일 수 있습니다.</div>`, '내용 없음');
      } else {
        const badge = ext === '.pdf' ? 'PDF 텍스트 추출 · kordoc' : `스마트오피스 엔진(kordoc) · ${(parsed.fileType || ext.slice(1)).toUpperCase()}`;
        html = wrapDocHtml(title, markdownToSafeHtml(md, title), badge);
      }
      renderer = 'kordoc-markdown';
    }
  } catch (err) {
    return {
      ok: false,
      error: err.message || '변환 중 오류가 발생했습니다.',
      renderer: 'error',
    };
  }

  fs.writeFileSync(outHtml, html, 'utf8');
  return { ok: true, outPath: outHtml, renderer, warning, variant: safeVariant };
}

export function buildMailBodyHtml(mail, bodyHtmlRaw, bodyTextRaw, inlineImages = []) {
  // 메일 본문 HTML은 iframe sandbox="" 안에서 CSP와 함께 표시한다.
  let content = '';
  if (bodyHtmlRaw && bodyHtmlRaw.trim()) {
    content = bodyHtmlRaw;
    // 인라인 CID 이미지 치환 (data URI)
    for (const img of inlineImages) {
      if (img.cid && img.dataUri) {
        const cid = img.cid.replace(/[<>]/g, '');
        const esc = cid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        content = content.replace(new RegExp(`cid:${esc}`, 'gi'), img.dataUri);
      }
    }
  } else {
    content = `<pre style="white-space:pre-wrap;word-break:break-word;font-family:inherit;font-size:14px;line-height:1.7;">${escapeHtml(bodyTextRaw || '(본문 없음)')}</pre>`;
  }

  const bigNote = Array.isArray(mail.bigFileLinks) && mail.bigFileLinks.length
    ? `<div style="margin:0 0 18px;padding:12px 14px;border-radius:10px;background:#fef1d1;color:#7a4800;font-size:13px;line-height:1.5;">
        <strong>대용량 첨부파일 안내:</strong> 다음 메일의 대용량 첨부는 IMAP으로 파일 본체가 내려오지 않습니다. 아래 링크(유효기간 내)는 원본 다음 메일에서 확인하세요.<br>
        ${mail.bigFileLinks.map(u => `· ${escapeHtml(u)}`).join('<br>')}
      </div>`
    : '';

  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;">
<title>${escapeHtml(mail.subject || '메일 본문')}</title>
<style>
  body { margin: 0; padding: 24px 26px; font-family: 'Pretendard', 'Segoe UI', 'Malgun Gothic', sans-serif; font-size: 14.5px; line-height: 1.7; color: #191f28; background: #fff; word-break: break-word; overflow-x: auto; }
  img { max-width: 100%; height: auto; }
  table { max-width: 100%; border-collapse: collapse; }
  a { color: #2266cc; }
  @media (max-width: 640px) { body { padding: 16px 14px; font-size: 14px; } }
</style>
</head>
<body>${bigNote}${content}</body>
</html>`;
}
