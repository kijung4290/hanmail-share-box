const tokenMatch = location.pathname.match(/^\/s\/([A-Za-z0-9_-]+)/);
const token = tokenMatch ? tokenMatch[1] : '';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

let shareData = null;
let activeTab = 'body';
let activeVariant = 'default';

function showView(id) {
  ['loadingView', 'errorView', 'pinView', 'viewerView'].forEach(v => {
    $('#' + v).style.display = v === id ? (v === 'viewerView' ? 'flex' : 'flex') : 'none';
  });
}

function formatSize(bytes = 0) {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function loadShare() {
  if (!token) {
    $('#errorMsg').textContent = '올바른 공유 링크 주소가 아닙니다.';
    return showView('errorView');
  }
  try {
    const res = await fetch(`/api/s/${encodeURIComponent(token)}`);
    const data = await res.json();
    if (res.status === 401 && data.needsPin) {
      $('#pinTitle').textContent = data.title || '보호된 공유 문서';
      $('#pinError').textContent = '';
      return showView('pinView');
    }
    if (!res.ok) {
      $('#errorTitle').textContent = data.canRequestRenew ? '만료되었거나 닫힌 링크입니다' : '링크를 열 수 없습니다';
      $('#errorMsg').textContent = data.error || '링크를 열 수 없습니다.';
      const rf = $('#renewForm');
      if (rf) rf.style.display = data.canRequestRenew ? 'flex' : 'none';
      return showView('errorView');
    }
    shareData = data;
    document.title = `${data.title} · 공유 문서`;
    activeTab = data.includeBody ? 'body' : (data.attachments[0]?.id || 'body');
    activeVariant = 'default';
    renderViewer();
    showView('viewerView');
  } catch {
    $('#errorMsg').textContent = '서버에 연결하지 못했습니다. 보낸 사람의 PC가 꺼져 있거나 네트워크 연결을 확인해 주세요.';
    showView('errorView');
  }
}

function renderViewer() {
  const d = shareData;
  $('#shTitle').textContent = d.title;
  const cat = d.mail.category;
  const metaParts = [];
  if (cat) metaParts.push(`<span class="cat-chip" style="color:${esc(cat.color)};background:${esc(cat.bg)}">${esc(cat.name)}</span>`);
  metaParts.push(`<span>보낸 사람: <strong>${esc(d.mail.fromName)}</strong></span>`);
  metaParts.push(`<span>${formatDate(d.mail.date)}</span>`);
  if (d.expiresAt) metaParts.push(`<span class="exp-chip">만료 ${formatDate(d.expiresAt)}</span>`);
  if (!d.allowDownload) metaParts.push(`<span class="ro-chip">열람 전용</span>`);
  $('#shMeta').innerHTML = metaParts.join('');

  if (d.note) {
    $('#shNote').textContent = d.note;
    $('#shNote').style.display = 'block';
  } else {
    $('#shNote').style.display = 'none';
  }

  const stampBox = $('#shStamp');
  if (d.receipt) {
    const r = d.receipt;
    const dtParts = String(r.receivedAt || '').replace('T', ' ').split(' ');
    const dStr = (dtParts[0] || '').replace(/-/g, '.');
    const tStr = dtParts[1] || '';
    const recv = r.receiver ? `접수 ${r.receiver}` : '접수 ';
    stampBox.innerHTML = `<table class="doc-stamp" aria-label="공문 접수 도장">
      <tr>
        <td class="st-v">전<br>결</td>
        <td class="st-k">관 장</td>
        <td class="st-val-c">${esc(r.director || '')}</td>
        <td class="st-v">지<br>시</td>
        <td class="st-val">${esc(r.instruction || '')}</td>
      </tr>
      <tr>
        <td class="st-v" rowspan="2">접<br>수</td>
        <td class="st-k">일 시</td>
        <td class="st-val-c">${esc(dStr)}${tStr ? `<br>${esc(tStr)}` : ''}</td>
        <td class="st-v" rowspan="2">결<br>재</td>
        <td class="st-val">${esc(r.line1 || '')}</td>
      </tr>
      <tr>
        <td class="st-k">번 호</td>
        <td class="st-val-c st-num">${esc(r.number || '')}</td>
        <td class="st-val">${esc(r.line2 || '')}</td>
      </tr>
      <tr>
        <td class="st-k" colspan="2">처 리 과</td>
        <td class="st-val-c">${esc(r.teamShort || r.teamName || '')}</td>
        <td class="st-v" rowspan="2">공<br>람</td>
        <td class="st-val">${esc(r.line3 || '')}</td>
      </tr>
      <tr>
        <td class="st-k" colspan="2">담 당 자</td>
        <td class="st-val-c">${esc(r.manager || '')}</td>
        <td class="st-val">${esc(recv)}</td>
      </tr>
    </table>`;
    stampBox.style.display = 'block';
  } else {
    stampBox.style.display = 'none';
  }

  const tabs = [];
  if (d.includeBody) {
    tabs.push(`<button class="tab-btn ${activeTab === 'body' ? 'active' : ''}" data-tab="body"><span>메일 본문</span></button>`);
  }
  for (const a of d.attachments) {
    tabs.push(`<button class="tab-btn ${activeTab === a.id ? 'active' : ''}" data-tab="${esc(a.id)}" title="${esc(a.filename)}">
      <span class="file-badge badge-${esc(a.kind)}">${esc(a.badge)}</span>
      <span class="tname">${esc(a.filename)}</span>
    </button>`);
  }
  $('#shTabs').innerHTML = tabs.join('');
  $('#shTabs').querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab;
      activeVariant = 'default';
      renderViewer();
    });
  });

  const tbLeft = $('#shTbLeft');
  const tbRight = $('#shTbRight');
  const stage = $('#shStage');

  if (activeTab === 'body' && d.includeBody) {
    tbLeft.innerHTML = `<span>메일 본문 미리보기</span>`;
    tbRight.innerHTML = `<a class="btn btn-sm" href="/api/s/${encodeURIComponent(token)}/body" target="_blank" rel="noopener">새 탭</a>`;
    stage.innerHTML = `<iframe sandbox="" src="/api/s/${encodeURIComponent(token)}/body"></iframe>`;
    return;
  }

  const att = d.attachments.find(a => a.id === activeTab);
  if (!att) {
    stage.innerHTML = `<div class="unsupported-stage"><p>공유된 파일이 없습니다.</p></div>`;
    return;
  }

  const baseUrl = `/api/s/${encodeURIComponent(token)}/attachments/${encodeURIComponent(att.id)}`;
  const viewUrl = activeVariant === 'text' ? `${baseUrl}?variant=text` : baseUrl;

  tbLeft.innerHTML = `<strong>${esc(att.filename)}</strong><span>${formatSize(att.size)}</span>`;
  const rightParts = [];
  if (att.supportsTextMode) {
    rightParts.push(`<div class="seg-group">
      <button class="seg-btn ${activeVariant === 'default' ? 'active' : ''}" data-var="default">${att.previewMode === 'pdf' ? '원본 PDF' : att.kind === 'sheet' ? '시트 보기' : att.kind === 'slides' ? '슬라이드 보기' : '원본 조판'}</button>
      <button class="seg-btn ${activeVariant === 'text' ? 'active' : ''}" data-var="text">텍스트</button>
    </div>`);
  }
  if (att.previewMode !== 'unsupported') {
    rightParts.push(`<a class="btn btn-sm" href="${viewUrl}" target="_blank" rel="noopener">새 탭</a>`);
  }
  if (d.allowDownload) {
    rightParts.push(`<a class="btn btn-sm btn-soft" href="${baseUrl}?download=1">다운로드</a>`);
  }
  tbRight.innerHTML = rightParts.join('');
  tbRight.querySelectorAll('.seg-btn').forEach(b => {
    b.addEventListener('click', () => {
      activeVariant = b.dataset.var;
      renderViewer();
    });
  });

  if (att.previewMode === 'image' || att.previewMode === 'svg') {
    stage.innerHTML = `<div class="image-stage"><img src="${baseUrl}" alt="${esc(att.filename)}"></div>`;
  } else if (att.previewMode === 'pdf' && activeVariant !== 'text') {
    stage.innerHTML = `<iframe src="${baseUrl}"></iframe>`;
  } else if (att.previewMode === 'converted' || activeVariant === 'text') {
    stage.innerHTML = `<iframe sandbox="" src="${viewUrl}"></iframe>`;
  } else {
    stage.innerHTML = `<div class="unsupported-stage">
      <h3>브라우저에서 바로 열 수 없는 형식입니다</h3>
      <p>${esc(att.filename)} (${formatSize(att.size)})</p>
      ${d.allowDownload ? `<a class="btn btn-primary" href="${baseUrl}?download=1">원본 파일 내려받기</a>` : `<p style="font-size:12.5px;">열람 전용 링크라 다운로드가 꺼져 있습니다.</p>`}
    </div>`;
  }
}

$('#pinForm').addEventListener('submit', async e => {
  e.preventDefault();
  const pin = $('#pinInput').value.trim();
  const errEl = $('#pinError');
  errEl.textContent = '';
  try {
    const res = await fetch(`/api/s/${encodeURIComponent(token)}/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin }),
    });
    const data = await res.json();
    if (!res.ok) {
      errEl.textContent = data.error || '비밀번호가 일치하지 않습니다.';
      return;
    }
    $('#pinInput').value = '';
    await loadShare();
  } catch {
    errEl.textContent = '연결 중 오류가 발생했습니다.';
  }
});

const renewForm = $('#renewForm');
if (renewForm) {
  renewForm.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('#btnRequestRenew');
    const out = $('#renewResult');
    btn.disabled = true;
    out.textContent = '';
    try {
      const res = await fetch(`/api/s/${encodeURIComponent(token)}/request-renew`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: $('#renewName').value.trim(), reason: $('#renewReason').value.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '요청 실패');
      out.textContent = data.message || '요청을 보냈습니다. 승인 후 새로고침해 주세요.';
      btn.textContent = '요청 완료';
    } catch (err) {
      out.textContent = err.message;
      btn.disabled = false;
    }
  });
}

loadShare();
