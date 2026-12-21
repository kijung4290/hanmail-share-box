const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

let meData = null;
let activeTab = 'pending';
let docs = [];
let selectedKey = null;
let activePreviewTab = 'body';

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 2800);
}

function nowLocal() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function renderStamp(r) {
  const dtParts = String(r.receivedAt || '').replace('T', ' ').split(' ');
  const dStr = (dtParts[0] || '').replace(/-/g, '.');
  const tStr = dtParts[1] || '';
  const recv = r.receiver ? `접수 ${r.receiver}` : '접수 ';
  return `<table class="doc-stamp" aria-label="공문 접수 도장">
    <tr>
      <td class="st-v">전<br>결</td><td class="st-k">관 장</td><td class="st-val-c">${esc(r.director || '')}</td>
      <td class="st-v">지<br>시</td><td class="st-val">${esc(r.instruction || '')}</td>
    </tr>
    <tr>
      <td class="st-v" rowspan="2">접<br>수</td><td class="st-k">일 시</td><td class="st-val-c">${esc(dStr)}${tStr ? `<br>${esc(tStr)}` : ''}</td>
      <td class="st-v" rowspan="2">결<br>재</td><td class="st-val">${esc(r.line1 || '')}</td>
    </tr>
    <tr><td class="st-k">번 호</td><td class="st-val-c st-num">${esc(r.number || '')}</td><td class="st-val">${esc(r.line2 || '')}</td></tr>
    <tr>
      <td class="st-k" colspan="2">처 리 과</td><td class="st-val-c">${esc(r.teamShort || r.teamName || '')}</td>
      <td class="st-v" rowspan="2">공<br>람</td><td class="st-val">${esc(r.line3 || '')}</td>
    </tr>
    <tr><td class="st-k" colspan="2">담 당 자</td><td class="st-val-c">${esc(r.manager || '')}</td><td class="st-val">${esc(recv)}</td></tr>
  </table>`;
}

function fileToPayload(inputEl) {
  const file = inputEl.files?.[0];
  if (!file) return Promise.resolve(null);
  if (file.size > 25 * 1024 * 1024) return Promise.reject(new Error('파일 크기는 25MB 이하여야 합니다.'));
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve({ filename: file.name, contentType: file.type || 'application/octet-stream', base64: String(r.result).split(',')[1] || '' });
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (res.status === 401 && data?.needsLogin) {
    $('#portalView').style.display = 'none';
    $('#loginView').style.display = 'flex';
    throw new Error('로그인이 필요합니다.');
  }
  if (!res.ok) throw new Error(data?.error || '요청 실패');
  return data;
}

async function boot() {
  try {
    meData = await api('/api/portal/me');
    $('#loginView').style.display = 'none';
    $('#portalView').style.display = 'flex';
    const u = meData.user;
    $('#userPill').textContent = `${u.displayName} (${u.title || u.roleLabel})`;
    if (u.teamName) {
      $('#teamPill').textContent = u.teamName;
      $('#teamPill').style.display = 'inline-flex';
    } else {
      $('#teamPill').style.display = 'none';
    }
    $('#cntPending').textContent = meData.counts.pending;
    $('#cntDocs').textContent = meData.counts.receipts;
    $('#cntDp').textContent = meData.counts.dispatches;

    const lockTeam = ['team_lead', 'staff'].includes(u.role) && !u.viewAll && Boolean(u.teamId);
    const teamOpts = `<option value="">처리과 선택…</option>` + (meData.teams || []).map(t =>
      `<option value="${esc(t.id)}">${esc(t.name)}${t.leader ? ` (${esc(t.leader)})` : ''}</option>`
    ).join('');
    $('#rcTeam').innerHTML = teamOpts;
    $('#dpTeam').innerHTML = teamOpts;
    if (lockTeam) {
      $('#rcTeam').value = u.teamId;
      $('#dpTeam').value = u.teamId;
      $('#rcTeam').disabled = true;
      $('#dpTeam').disabled = true;
      $('#rcManager').value = u.displayName;
      $('#dpManager').value = u.displayName;
    }

    $('#rcNextBadge').textContent = `#${meData.nextReceiptNumber}`;
    $('#rcNumber').value = String(meData.nextReceiptNumber);
    $('#rcDateTime').value = nowLocal();
    $('#rcReceiver').value = u.displayName;

    $('#dpNextBadge').textContent = meData.nextDispatch?.docNumber || '원주사 2026-001';
    $('#dpDocNumber').value = meData.nextDispatch?.docNumber || '';
    $('#dpSentAt').value = nowLocal();
    $('#dpMethod').innerHTML = (meData.methods || ['전자문서', '이메일', '우편', '팩스', '직접전달', '기타'])
      .map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');

    await switchTab(activeTab);
  } catch {
    $('#portalView').style.display = 'none';
    $('#loginView').style.display = 'flex';
  }
}

async function switchTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.ptab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  $('#pane-docs').style.display = (tab === 'pending' || tab === 'docs') ? 'flex' : 'none';
  $('#pane-dispatch').style.display = tab === 'dispatch' ? 'flex' : 'none';
  $('#pane-new-receipt').style.display = tab === 'new-receipt' ? 'flex' : 'none';
  if (tab === 'pending' || tab === 'docs') await loadDocs();
  if (tab === 'dispatch') await loadDispatches();
}

function approvalPill(receipt, myTurn) {
  const st = receipt?.approval?.status;
  if (myTurn) return `<span class="pill">내 결재 차례</span>`;
  if (st === 'approved') return `<span class="pill pill-ok">결재완료</span>`;
  if (st === 'rejected') return `<span class="pill pill-danger">반려됨</span>`;
  if (st === 'in_progress') return `<span class="pill pill-warn">결재중</span>`;
  return `<span class="pill pill-muted">접수</span>`;
}

async function loadDocs() {
  const mode = activeTab === 'pending' ? 'pending' : 'all';
  const q = $('#docSearch').value.trim();
  const res = await api(`/api/portal/docs?mode=${mode}&q=${encodeURIComponent(q)}`);
  docs = res.items;
  const listEl = $('#docList');
  if (!docs.length) {
    listEl.innerHTML = `<div style="text-align:center;color:var(--faint);padding:28px;">${mode === 'pending' ? '현재 결재 대기 중인 문서가 없습니다.' : '열람 가능한 접수 공문이 없습니다.'}</div>`;
    $('#docDetail').innerHTML = `<p style="color:var(--faint);text-align:center;margin:auto;">표시할 문서가 없습니다.</p>`;
    return;
  }
  if (!selectedKey || !docs.some(d => d.key === selectedKey)) selectedKey = docs[0].key;
  listEl.innerHTML = docs.map(d => `<button class="doc-card ${d.key === selectedKey ? 'active' : ''}" data-key="${esc(d.key)}" type="button">
    <div class="doc-card-top">
      <span class="doc-num">#${esc(d.receipt.number)} · ${esc(d.receipt.teamShort || d.receipt.teamName || '-')}</span>
      ${approvalPill(d.receipt, d.myTurn)}
    </div>
    <div class="doc-title">${esc(d.subject)}</div>
    <div class="doc-sub">${esc(d.fromName)} · ${esc(String(d.receipt.receivedAt || '').replace('T', ' '))}</div>
  </button>`).join('');
  listEl.querySelectorAll('.doc-card').forEach(btn => {
    btn.addEventListener('click', () => { selectedKey = btn.dataset.key; activePreviewTab = 'body'; renderDocListSelection(); loadDocDetail(selectedKey); });
  });
  await loadDocDetail(selectedKey);
}

function renderDocListSelection() {
  document.querySelectorAll('.doc-card').forEach(b => b.classList.toggle('active', b.dataset.key === selectedKey));
}

async function loadDocDetail(key) {
  const detail = await api(`/api/portal/docs/${encodeURIComponent(key)}`);
  const pane = $('#docDetail');
  const app = detail.receipt.approval;
  const stepHtml = app?.steps?.length
    ? `<div class="step-bar">${app.steps.map((s, idx) => {
        const cls = s.status === 'approved' ? 'approved' : s.status === 'rejected' ? 'rejected' : (app.status === 'in_progress' && idx === app.currentStep ? 'current' : '');
        const mark = s.status === 'approved' ? '✓' : s.status === 'rejected' ? '반려' : (idx === app.currentStep && app.status === 'in_progress' ? '대기' : '');
        return `<span class="step-chip ${cls}">${esc(s.label)} ${esc(s.approverName)} ${mark}</span>`;
      }).join('')}</div>`
    : '';

  const decisionHtml = detail.myTurn
    ? `<div class="decision-box">
        <strong>내 결재 차례입니다 (${esc(app.steps[app.currentStep]?.label || '')})</strong>
        <textarea id="decComment" rows="2" placeholder="의견 또는 지시사항 (반려 시 사유 필수)"></textarea>
        <div style="display:flex; gap:8px; justify-content:flex-end;">
          <button id="btnReject" class="btn btn-sm btn-danger" type="button">반려</button>
          <button id="btnApprove" class="btn btn-sm btn-primary" type="button">승인</button>
        </div>
      </div>`
    : '';

  let previewHtml = '';
  if (!detail.standalone) {
    const tabs = [
      `<button class="btn btn-sm ${activePreviewTab === 'body' ? 'btn-soft' : ''}" data-pt="body" type="button">메일 본문</button>`,
      ...detail.attachments.map(a => `<button class="btn btn-sm ${activePreviewTab === a.id ? 'btn-soft' : ''}" data-pt="${esc(a.id)}" type="button">${esc(a.badge)} ${esc(a.filename)}</button>`),
    ].join('');
    const base = `/api/portal/docs/${encodeURIComponent(key)}`;
    let frame = '';
    if (activePreviewTab === 'body') {
      frame = `<iframe class="preview-frame" sandbox="" src="${base}/body"></iframe>`;
    } else {
      const att = detail.attachments.find(a => a.id === activePreviewTab);
      if (att?.previewMode === 'image' || att?.previewMode === 'svg') {
        frame = `<div style="text-align:center;padding:12px;"><img src="${base}/attachments/${att.id}" style="max-width:100%;border-radius:10px;"></div>`;
      } else if (att?.previewMode === 'pdf') {
        frame = `<iframe class="preview-frame" src="${base}/attachments/${att.id}"></iframe>`;
      } else if (att?.previewMode === 'converted') {
        frame = `<iframe class="preview-frame" sandbox="" src="${base}/attachments/${att.id}"></iframe>`;
      } else if (att) {
        frame = `<a class="btn btn-soft" href="${base}/attachments/${att.id}?download=1">${esc(att.filename)} 내려받기</a>`;
      }
    }
    previewHtml = `<div class="att-tabs">${tabs}</div>${frame}`;
  } else if (detail.attachment) {
    previewHtml = `<a class="btn btn-soft" href="/api/portal/files/${detail.attachment.id}">첨부파일 내려받기: ${esc(detail.attachment.filename)}</a>`;
  }

  pane.innerHTML = `
    <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;align-items:flex-start;">
      <div>
        <h3 style="margin:0;font-size:17px;font-weight:800;">${esc(detail.subject)}</h3>
        <div style="font-size:12.5px;color:var(--muted);margin-top:3px;">${esc(detail.fromName)} · 접수 #${esc(detail.receipt.number)}</div>
      </div>
      ${approvalPill(detail.receipt, detail.myTurn)}
    </div>
    ${stepHtml}
    ${decisionHtml}
    ${renderStamp(detail.receipt)}
    ${previewHtml}
  `;

  pane.querySelectorAll('[data-pt]').forEach(b => {
    b.addEventListener('click', () => { activePreviewTab = b.dataset.pt; loadDocDetail(key); });
  });
  const btnApp = $('#btnApprove');
  const btnRej = $('#btnReject');
  if (btnApp) btnApp.addEventListener('click', () => sendDecision(key, 'approve'));
  if (btnRej) btnRej.addEventListener('click', () => sendDecision(key, 'reject'));
}

async function sendDecision(key, decision) {
  try {
    const comment = $('#decComment').value.trim();
    await api(`/api/portal/docs/${encodeURIComponent(key)}/decide`, { method: 'POST', body: { decision, comment } });
    toast(decision === 'approve' ? '승인 처리했습니다.' : '반려 처리했습니다.');
    await boot();
  } catch (err) {
    toast(err.message);
  }
}

async function loadDispatches() {
  const res = await api('/api/portal/dispatches');
  const wrap = $('#dpTableWrap');
  if (!res.items.length) {
    wrap.innerHTML = `<p style="text-align:center;color:var(--faint);padding:20px;">발송 내역이 없습니다.</p>`;
    return;
  }
  wrap.innerHTML = `<table class="ledger-table">
    <thead><tr><th>발송번호</th><th>발송일시</th><th>발송처</th><th>제목</th><th>발송방법</th><th>담당</th><th>첨부</th></tr></thead>
    <tbody>${res.items.map(d => `<tr>
      <td style="font-weight:800;color:var(--accent-text);white-space:nowrap;">${esc(d.docNumber)}</td>
      <td style="white-space:nowrap;">${esc(String(d.sentAt || '').replace('T', ' '))}</td>
      <td>${esc(d.target)}</td>
      <td>${esc(d.title)}</td>
      <td style="white-space:nowrap;">${esc(d.method)}</td>
      <td style="white-space:nowrap;">${esc([d.teamName, d.manager].filter(Boolean).join(' · ') || '-')}</td>
      <td>${d.attachment ? `<a class="btn btn-sm btn-soft" href="/api/portal/files/${d.attachment.id}">파일</a>` : '-'}</td>
    </tr>`).join('')}</tbody>
  </table>`;
}

$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('#loginErr').textContent = '';
  try {
    await api('/api/portal/login', { method: 'POST', body: { username: $('#loginUser').value.trim(), password: $('#loginPass').value } });
    $('#loginPass').value = '';
    await boot();
  } catch (err) {
    $('#loginErr').textContent = err.message;
  }
});

$('#btnLogout').addEventListener('click', async () => {
  await fetch('/api/portal/logout', { method: 'POST' });
  meData = null;
  $('#portalView').style.display = 'none';
  $('#loginView').style.display = 'flex';
});
$('#btnRefresh').addEventListener('click', () => boot());
document.querySelectorAll('.ptab').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));
$('#docSearch').addEventListener('input', loadDocs);

$('#rcTeam').addEventListener('change', e => {
  const t = (meData?.teams || []).find(x => x.id === e.target.value);
  if (t) $('#rcManager').value = t.leader || '';
});
$('#dpTeam').addEventListener('change', e => {
  const t = (meData?.teams || []).find(x => x.id === e.target.value);
  if (t) $('#dpManager').value = t.leader || '';
});

$('#rcForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const file = await fileToPayload($('#rcFile'));
    const res = await api('/api/portal/receipts', {
      method: 'POST',
      body: {
        number: $('#rcNumber').value.trim(),
        receivedAt: $('#rcDateTime').value || nowLocal(),
        teamId: $('#rcTeam').value,
        manager: $('#rcManager').value.trim(),
        receiver: $('#rcReceiver').value.trim(),
        subject: $('#rcSubject').value.trim(),
        fromName: $('#rcFrom').value.trim(),
        instruction: $('#rcInstruction').value.trim(),
        file,
      },
    });
    $('#rcResult').innerHTML = `접수 완료: <strong>#${esc(res.item.receipt.number)}</strong> · ${esc(res.item.subject)}`;
    $('#rcResult').style.display = 'block';
    $('#rcSubject').value = '';
    $('#rcFrom').value = '';
    $('#rcInstruction').value = '';
    $('#rcFile').value = '';
    await boot();
  } catch (err) {
    toast(err.message);
  }
});

$('#dpForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const file = await fileToPayload($('#dpFile'));
    const res = await api('/api/portal/dispatches', {
      method: 'POST',
      body: {
        docNumber: $('#dpDocNumber').value.trim(),
        sentAt: $('#dpSentAt').value || nowLocal(),
        target: $('#dpTarget').value.trim(),
        title: $('#dpTitle').value.trim(),
        method: $('#dpMethod').value,
        teamId: $('#dpTeam').value,
        manager: $('#dpManager').value.trim(),
        note: $('#dpNote').value.trim(),
        file,
      },
    });
    $('#dpResult').innerHTML = `발송 등록 완료: <strong>${esc(res.item.docNumber)}</strong> · ${esc(res.item.target)} · ${esc(res.item.title)}`;
    $('#dpResult').style.display = 'block';
    $('#dpTarget').value = '';
    $('#dpTitle').value = '';
    $('#dpNote').value = '';
    $('#dpFile').value = '';
    await boot();
  } catch (err) {
    toast(err.message);
  }
});

boot();
