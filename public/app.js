const state = {
  app: null,
  config: null,
  nextReceiptNumber: 1,
  nextDispatch: null,
  receiptCount: 0,
  dispatchCount: 0,
  usersCount: 0,
  portalUrls: null,
  tailscale: null,
  mails: [],
  shares: [],
  deskLinks: [],
  usersCache: [],
  rolesCache: [],
  editingDispatchId: null,
  ledgerTab: 'receipt',
  localPort: 8799,
  selectedTeam: 'all', // 'all' | 'unassigned' | teamId
  selectedCategory: 'all',
  search: '',
  selectedMailId: null,
  activeTab: 'body', // 'body' | attId
  activeVariant: 'default', // 'default' | 'text'
  pendingFiles: [],
};

const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 2800);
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

function shortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = n => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: {
      ...(opts.body && !(opts.body instanceof ArrayBuffer) && typeof opts.body !== 'string' ? { 'Content-Type': 'application/json' } : {}),
      ...(opts.headers || {}),
    },
    body: opts.body && !(opts.body instanceof ArrayBuffer) && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body,
  });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) throw new Error(data?.error || data || `요청 실패 (${res.status})`);
  return data;
}

function openModal(id) { $('#' + id).classList.add('open'); }
function closeModal(id) { $('#' + id).classList.remove('open'); }

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('링크를 복사했습니다.');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast('링크를 복사했습니다.');
  }
}

function activeSharesForMail(mailId) {
  return state.shares.filter(s => s.mailId === mailId && s.active);
}

function filteredMails() {
  const q = state.search.trim().toLowerCase();
  return state.mails.filter(m => {
    if (state.selectedTeam === 'unassigned') {
      if (m.receipt?.teamId || m.receipt?.teamName) return false;
    } else if (state.selectedTeam !== 'all') {
      const team = (state.config?.receipt?.teams || []).find(t => t.id === state.selectedTeam);
      const matchId = m.receipt?.teamId && m.receipt.teamId === state.selectedTeam;
      const matchName = team?.name && m.receipt?.teamName === team.name;
      if (!matchId && !matchName) return false;
    }
    if (state.selectedCategory !== 'all' && m.category?.id !== state.selectedCategory) return false;
    if (!q) return true;
    const hay = `${m.subject} ${m.fromName} ${m.fromEmail} ${m.snippet} ${m.attachments.map(a => a.filename).join(' ')}`.toLowerCase();
    return hay.includes(q);
  });
}

function renderStampTableHtml(r) {
  const dtParts = String(r.receivedAt || '').replace('T', ' ').split(' ');
  const dStr = (dtParts[0] || '').replace(/-/g, '.');
  const tStr = dtParts[1] || '';
  const recv = r.receiver ? `접수 ${r.receiver}` : '접수 ';
  return `<table class="doc-stamp" aria-label="공문 접수 도장">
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
}

function nowDateTimeLocal() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function renderAll() {
  renderTeamsNav();
  renderCategories();
  renderTailscaleBadge();
  renderMailList();
  renderViewer();
  $('#shareCount').textContent = state.shares.filter(s => s.active).length;
  const renewCount = state.shares.filter(s => s.pendingRenew && !s.active).length;
  const rb = $('#renewBadge');
  if (rb) {
    rb.textContent = renewCount;
    rb.style.display = renewCount > 0 ? 'inline-flex' : 'none';
  }
  const rcEl = $('#receiptCount');
  if (rcEl) rcEl.textContent = state.receiptCount ?? state.mails.filter(m => m.receipt).length;
  const dpEl = $('#dispatchCount');
  if (dpEl) dpEl.textContent = state.dispatchCount ?? 0;
  const dlEl = $('#deskLinkCount');
  if (dlEl) dlEl.textContent = (state.deskLinks || []).filter(l => l.active).length;
  const uEl = $('#userCount');
  if (uEl) uEl.textContent = state.usersCount ?? 0;
}

function renderTeamsNav() {
  const nav = $('#teamNav');
  if (!nav) return;
  const teams = state.config?.receipt?.teams || [];
  const counts = new Map();
  let unassigned = 0;
  for (const m of state.mails) {
    const tid = m.receipt?.teamId || '';
    const tname = m.receipt?.teamName || '';
    if (!tid && !tname) { unassigned++; continue; }
    const matched = teams.find(t => (tid && t.id === tid) || (tname && t.name === tname));
    if (matched) counts.set(matched.id, (counts.get(matched.id) || 0) + 1);
    else unassigned++;
  }
  const palette = ['#2266cc', '#13865a', '#a66300', '#7c3aed', '#c63b47', '#0e7490'];
  const items = [
    `<button class="nav-item ${state.selectedTeam === 'all' ? 'active' : ''}" data-team="all" type="button">
      <span class="nav-left"><span class="dot" style="background:var(--accent)"></span><span>전체 메일</span></span>
      <span class="count-pill">${state.mails.length}</span>
    </button>`,
    ...teams.map((t, i) => `<button class="nav-item ${state.selectedTeam === t.id ? 'active' : ''}" data-team="${esc(t.id)}" type="button">
      <span class="nav-left"><span class="dot" style="background:${palette[i % palette.length]}"></span><span>${esc(t.name)}</span></span>
      <span class="count-pill">${counts.get(t.id) || 0}</span>
    </button>`),
    `<button class="nav-item ${state.selectedTeam === 'unassigned' ? 'active' : ''}" data-team="unassigned" type="button">
      <span class="nav-left"><span class="dot" style="background:var(--faint)"></span><span>미배정</span></span>
      <span class="count-pill">${unassigned}</span>
    </button>`,
  ];
  nav.innerHTML = items.join('');
  nav.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => {
      state.selectedTeam = btn.dataset.team;
      renderTeamsNav();
      renderMailList();
    });
  });
}

function renderCategories() {
  const nav = $('#categoryNav');
  const rules = state.config?.rules || [];
  const counts = new Map();
  for (const m of state.mails) {
    const cid = m.category?.id || 'general';
    counts.set(cid, (counts.get(cid) || 0) + 1);
  }
  const items = [
    `<button class="nav-item ${state.selectedCategory === 'all' ? 'active' : ''}" data-cat="all" type="button">
      <span class="nav-left"><span class="dot" style="background:var(--border-strong)"></span><span>전체 유형</span></span>
      <span class="count-pill">${state.mails.length}</span>
    </button>`,
    ...rules.map(r => `<button class="nav-item ${state.selectedCategory === r.id ? 'active' : ''}" data-cat="${esc(r.id)}">
      <span class="nav-left"><span class="dot" style="background:${esc(r.color)}"></span><span>${esc(r.name)}</span></span>
      <span class="count-pill">${counts.get(r.id) || 0}</span>
    </button>`),
  ];
  nav.innerHTML = items.join('');
  nav.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => {
      state.selectedCategory = btn.dataset.cat;
      renderCategories();
      renderMailList();
    });
  });
}

function renderTailscaleBadge() {
  const ts = state.tailscale;
  const badge = $('#tsBadge');
  const text = $('#tsUrlText');
  if (!ts) return;
  if (ts.mode === 'funnel') {
    badge.className = 'ts-badge ts-funnel';
    badge.textContent = '외부 공개 중';
    text.textContent = `${ts.publicBaseUrl} (PC 켜짐 시 외부 접속 가능)`;
  } else if (ts.mode === 'serve') {
    badge.className = 'ts-badge ts-serve';
    badge.textContent = 'Tailnet 전용';
    text.textContent = `${ts.publicBaseUrl} (내 기기 전용)`;
  } else if (ts.mode === 'conflict') {
    badge.className = 'ts-badge ts-conflict';
    badge.textContent = '포트 충돌';
    text.textContent = `${ts.httpsPort} 포트가 다른 앱(${ts.conflictProxy})에 연결됨`;
  } else {
    badge.className = 'ts-badge ts-off';
    badge.textContent = '로컬 전용';
    text.textContent = ts.installed
      ? '외부 사람에게 링크를 보내려면 Funnel을 켜세요.'
      : 'Tailscale이 설치되어 있지 않습니다.';
  }
}

function renderMailList() {
  const list = filteredMails();
  const teamName = state.selectedTeam === 'all'
    ? ''
    : state.selectedTeam === 'unassigned'
      ? '미배정'
      : (state.config?.receipt?.teams?.find(t => t.id === state.selectedTeam)?.name || '');
  const catName = state.selectedCategory === 'all'
    ? ''
    : (state.config?.rules?.find(r => r.id === state.selectedCategory)?.name || '분류');
  const label = [teamName, catName].filter(Boolean).join(' · ') || '전체 메일';
  $('#listTitle').textContent = label;
  $('#listCount').textContent = `${list.length}건`;

  const container = $('#mailList');
  if (!list.length) {
    container.innerHTML = `<div style="text-align:center;color:var(--faint);padding:40px 14px;font-size:13px;line-height:1.6;">
      표시할 메일·자료가 없습니다.<br>왼쪽의 <b>한메일 가져오기</b> 또는<br><b>파일·EML 직접 추가</b>를 눌러 보세요.
    </div>`;
    return;
  }

  container.innerHTML = list.map(m => {
    const active = m.id === state.selectedMailId ? 'active' : '';
    const cat = m.category || { name: '일반', color: '#4e5968', bg: '#e5e8ee' };
    const sharedCount = activeSharesForMail(m.id).length;
    const srcLabel = m.source === 'hanmail' ? '' : m.source === 'eml' ? '<span class="mini-tag">EML</span>' : '<span class="mini-tag">직접추가</span>';
    return `<button class="mail-card ${active}" data-id="${esc(m.id)}">
      <div class="mail-card-top">
        <span class="cat-chip" style="color:${esc(cat.color)};background:${esc(cat.bg)}">${esc(cat.name)}</span>
        <span class="mail-date">${shortDate(m.date)}</span>
      </div>
      <div class="mail-subject">${esc(m.subject)}</div>
      <div class="mail-from">${esc(m.fromName)}</div>
      <div class="mail-badges">
        ${srcLabel}
        ${m.receipt ? `<span class="mini-tag receipt">#${esc(m.receipt.number)} ${esc(m.receipt.teamShort || m.receipt.teamName || '')}</span>` : ''}
        ${m.attachments.length ? `<span class="mini-tag">붙임 ${m.attachments.length}</span>` : ''}
        ${sharedCount ? `<span class="mini-tag shared">공유중 ${sharedCount}</span>` : ''}
      </div>
    </button>`;
  }).join('');

  container.querySelectorAll('.mail-card').forEach(card => {
    card.addEventListener('click', () => {
      state.selectedMailId = card.dataset.id;
      state.activeTab = 'body';
      state.activeVariant = 'default';
      renderMailList();
      renderViewer();
    });
  });
}

function renderViewer() {
  const mail = state.mails.find(m => m.id === state.selectedMailId);
  if (!mail) {
    $('#emptyState').style.display = 'flex';
    $('#viewerContent').style.display = 'none';
    return;
  }
  $('#emptyState').style.display = 'none';
  $('#viewerContent').style.display = 'flex';

  $('#vhTitle').textContent = mail.subject;
  $('#vhMeta').innerHTML = `
    <span>보낸 사람: <strong>${esc(mail.fromText || mail.fromName)}</strong></span>
    <span>일시: ${formatDate(mail.date)}</span>
    <span>붙임파일: ${mail.attachments.length}개</span>
  `;

  const catSel = $('#vhCategory');
  catSel.innerHTML = (state.config?.rules || []).map(r =>
    `<option value="${esc(r.id)}" ${r.id === mail.category?.id ? 'selected' : ''}>${esc(r.name)}</option>`
  ).join('');

  const rcBtn = $('#btnReceipt');
  if (rcBtn) {
    rcBtn.textContent = mail.receipt ? `접수 #${mail.receipt.number}` : '공문 접수';
    rcBtn.className = mail.receipt ? 'btn btn-sm btn-soft' : 'btn btn-sm';
  }

  const stampWrap = $('#stampWrap');
  if (mail.receipt) {
    const app = mail.receipt.approval;
    const appBadge = app
      ? (app.status === 'approved'
        ? `<span class="ts-badge ts-funnel">결재완료</span>`
        : app.status === 'rejected'
          ? `<span class="ts-badge ts-conflict">반려됨</span>`
          : `<span class="ts-badge ts-serve">결재중 ${app.currentStep + 1}/${app.steps.length}</span>`)
      : '';
    stampWrap.innerHTML = `${renderStampTableHtml(mail.receipt)}
      <div class="stamp-actions">
        ${appBadge}
        <button id="btnSubmitApprovalOpen" class="btn btn-sm btn-primary">${app ? '결재선 재지정' : '결재 올리기'}</button>
        <button id="btnEditStamp" class="btn btn-sm">도장 수정</button>
        <button id="btnOpenLedgerQuick" class="btn btn-sm btn-ghost">접수 대장</button>
      </div>`;
    stampWrap.style.display = 'flex';
    $('#btnEditStamp').addEventListener('click', openReceiptModal);
    $('#btnOpenLedgerQuick').addEventListener('click', () => openLedgerModal('receipt'));
    $('#btnSubmitApprovalOpen').addEventListener('click', () => openApprovalModal(`mail_${mail.id}`, mail.subject));
  } else {
    stampWrap.style.display = 'none';
    stampWrap.innerHTML = '';
  }

  const tabBar = $('#tabBar');
  const tabs = [
    `<button class="tab-btn ${state.activeTab === 'body' ? 'active' : ''}" data-tab="body">
      <span>메일 본문</span>
    </button>`,
    ...mail.attachments.map(a => `
      <button class="tab-btn ${state.activeTab === a.id ? 'active' : ''}" data-tab="${esc(a.id)}" title="${esc(a.filename)}">
        <span class="file-badge badge-${esc(a.kind)}">${esc(a.badge)}</span>
        <span class="tname">${esc(a.filename)}</span>
      </button>
    `),
  ];
  tabBar.innerHTML = tabs.join('');
  tabBar.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.tab;
      state.activeVariant = 'default';
      renderViewer();
    });
  });

  const tbLeft = $('#tbLeft');
  const tbRight = $('#tbRight');
  const stage = $('#viewerStage');

  if (state.activeTab === 'body') {
    tbLeft.innerHTML = `<span>메일 본문 안전 미리보기 (스크립트·추적 픽셀 차단)</span>`;
    tbRight.innerHTML = `<a class="btn btn-sm" href="/api/admin/mails/${esc(mail.id)}/body" target="_blank" rel="noopener">새 탭</a>`;
    stage.innerHTML = `<iframe sandbox="" src="/api/admin/mails/${esc(mail.id)}/body"></iframe>`;
    return;
  }

  const att = mail.attachments.find(a => a.id === state.activeTab);
  if (!att) return;

  const baseUrl = `/api/admin/mails/${encodeURIComponent(mail.id)}/attachments/${encodeURIComponent(att.id)}`;
  const viewUrl = state.activeVariant === 'text' ? `${baseUrl}?variant=text` : baseUrl;

  const leftParts = [`<strong>${esc(att.filename)}</strong>`, `<span>${formatSize(att.size)}</span>`];
  if (att.renderer === 'kordoc-layout') leftParts.push(`<span class="mini-tag" style="background:var(--accent-soft);color:var(--accent-text)">스마트오피스 조판</span>`);
  if (att.renderer === 'smartoffice-sheet') leftParts.push(`<span class="mini-tag" style="background:#d7f5e7;color:#13865a">스마트오피스 시트</span>`);
  if (att.renderer === 'smartoffice-slides') leftParts.push(`<span class="mini-tag" style="background:#fef1d1;color:#a66300">스마트오피스 슬라이드</span>`);
  if (att.renderer === 'kordoc-markdown' || att.renderer === 'kordoc-markdown-fallback') leftParts.push(`<span class="mini-tag">kordoc 변환</span>`);
  if (att.convertWarning) leftParts.push(`<span class="mini-tag" style="background:var(--warn-soft);color:var(--warn)" title="${esc(att.convertWarning)}">폴백 변환</span>`);
  tbLeft.innerHTML = leftParts.join('');

  const rightParts = [];
  if (att.supportsTextMode) {
    rightParts.push(`<div class="seg-group">
      <button class="seg-btn ${state.activeVariant === 'default' ? 'active' : ''}" data-var="default">${att.previewMode === 'pdf' ? '원본 PDF' : att.ext === '.xlsx' ? '시트 보기' : att.ext === '.pptx' ? '슬라이드 보기' : '원본 조판'}</button>
      <button class="seg-btn ${state.activeVariant === 'text' ? 'active' : ''}" data-var="text">텍스트 추출</button>
    </div>`);
  }
  if (att.previewMode === 'converted') {
    rightParts.push(`<button id="btnReconvert" class="btn btn-sm">다시 변환</button>`);
  }
  rightParts.push(`<a class="btn btn-sm" href="${viewUrl}" target="_blank" rel="noopener">새 탭</a>`);
  rightParts.push(`<a class="btn btn-sm btn-soft" href="${baseUrl}?download=1">다운로드</a>`);
  tbRight.innerHTML = rightParts.join('');

  tbRight.querySelectorAll('.seg-btn').forEach(b => {
    b.addEventListener('click', () => {
      state.activeVariant = b.dataset.var;
      renderViewer();
    });
  });

  const reconv = $('#btnReconvert');
  if (reconv) {
    reconv.addEventListener('click', async () => {
      reconv.disabled = true;
      reconv.textContent = '변환 중…';
      try {
        const res = await api(`/api/admin/mails/${mail.id}/convert`, { method: 'POST', body: { variant: state.activeVariant } });
        const idx = state.mails.findIndex(m => m.id === mail.id);
        if (idx >= 0) state.mails[idx] = res.mail;
        toast('다시 변환했습니다.');
        renderViewer();
      } catch (err) {
        toast(`변환 실패: ${err.message}`);
      }
    });
  }

  if (att.previewMode === 'image' || att.previewMode === 'svg') {
    stage.innerHTML = `<div class="image-stage"><img src="${baseUrl}" alt="${esc(att.filename)}"></div>`;
  } else if (att.previewMode === 'pdf' && state.activeVariant !== 'text') {
    stage.innerHTML = `<iframe src="${baseUrl}"></iframe>`;
  } else if (att.previewMode === 'converted' || state.activeVariant === 'text') {
    stage.innerHTML = `<iframe sandbox="" src="${viewUrl}"></iframe>`;
  } else {
    stage.innerHTML = `<div class="unsupported-stage">
      <h3>미리보기를 지원하지 않는 형식입니다</h3>
      <p>${esc(att.filename)} (${formatSize(att.size)})</p>
      <a class="btn btn-primary" href="${baseUrl}?download=1">원본 파일 내려받기</a>
    </div>`;
  }
}

// ── 링크 생성 ──
function openCreateShareModal() {
  const mail = state.mails.find(m => m.id === state.selectedMailId);
  if (!mail) return;
  $('#shTitle').value = mail.subject;
  $('#shNote').value = '';
  $('#shPin').value = '';
  $('#shExpires').value = '72';
  $('#shAllowDownload').checked = false;
  $('#shResultArea').innerHTML = '';

  const scope = [
    `<label class="check-row"><input type="checkbox" id="shIncludeBody" checked><span><strong>메일 본문</strong> 포함</span></label>`,
    ...(mail.receipt ? [`<label class="check-row"><input type="checkbox" id="shIncludeReceipt" checked><span><strong>공문 접수 도장 (#${esc(mail.receipt.number)} · ${esc(mail.receipt.teamShort || mail.receipt.teamName)})</strong> 포함</span></label>`] : []),
    ...mail.attachments.map(a => `<label class="check-row">
      <input type="checkbox" class="sh-att-cb" value="${esc(a.id)}" checked>
      <span class="file-badge badge-${esc(a.kind)}">${esc(a.badge)}</span>
      <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(a.filename)}</span>
      <span style="color:var(--faint);font-size:12px;">${formatSize(a.size)}</span>
    </label>`),
  ];
  $('#shScopeList').innerHTML = scope.join('');
  openModal('shareModal');
}

async function confirmCreateShare() {
  const mail = state.mails.find(m => m.id === state.selectedMailId);
  if (!mail) return;
  const includeBody = $('#shIncludeBody').checked;
  const includeReceiptEl = $('#shIncludeReceipt');
  const includeReceipt = includeReceiptEl ? includeReceiptEl.checked : true;
  const attachmentIds = [...document.querySelectorAll('.sh-att-cb:checked')].map(el => el.value);
  if (!includeBody && !attachmentIds.length) {
    toast('본문 또는 붙임파일을 하나 이상 선택해 주세요.');
    return;
  }
  const btn = $('#btnConfirmShare');
  btn.disabled = true;
  try {
    const res = await api('/api/admin/shares', {
      method: 'POST',
      body: {
        mailId: mail.id,
        title: $('#shTitle').value.trim() || mail.subject,
        note: $('#shNote').value.trim(),
        includeBody,
        includeReceipt,
        attachmentIds,
        expiresHours: Number($('#shExpires').value),
        pin: $('#shPin').value.trim(),
        allowDownload: $('#shAllowDownload').checked,
      },
    });
    state.shares.unshift(res.share);
    state.tailscale = res.tailscale;
    renderAll();

    const s = res.share;
    const extHtml = s.externalUrl
      ? `<div style="font-size:12px;font-weight:700;color:var(--ok);">
          ${res.tailscale.mode === 'funnel' ? '외부(다른 네트워크) 공유 링크' : 'Tailnet 전용 공유 링크'}
         </div>
         <div class="url-row">
           <input type="text" readonly value="${esc(s.externalUrl)}">
           <button class="btn btn-sm btn-primary" data-copy="${esc(s.externalUrl)}">복사</button>
           <a class="btn btn-sm" href="${esc(s.externalUrl)}" target="_blank" rel="noopener">열기</a>
         </div>`
      : `<div class="warn-box">현재 <b>로컬 전용</b> 모드라서 다른 네트워크에서는 아직 안 열립니다.<br><b>환경설정 → Tailscale 공유</b>에서 Funnel을 켜면 외부 링크가 자동으로 발급됩니다.</div>`;

    $('#shResultArea').innerHTML = `<div class="result-url-card">
      ${extHtml}
      <div style="font-size:12px;font-weight:700;color:var(--muted);margin-top:4px;">내 PC 로컬 테스트 링크</div>
      <div class="url-row">
        <input type="text" readonly value="${esc(s.localUrl)}">
        <button class="btn btn-sm" data-copy="${esc(s.localUrl)}">복사</button>
        <a class="btn btn-sm" href="${esc(s.localUrl)}" target="_blank" rel="noopener">열기</a>
      </div>
    </div>`;
    $('#shResultArea').querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', () => copyText(b.dataset.copy)));
    toast('공유 링크를 만들었습니다.');
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
  }
}

// ── 공유 링크 관리 ──
function renderSharesModal() {
  const box = $('#sharesList');
  if (!state.shares.length) {
    box.innerHTML = `<div style="text-align:center;color:var(--faint);padding:28px;">아직 생성한 공유 링크가 없습니다.</div>`;
    return;
  }
  box.innerHTML = state.shares.map(s => {
    const statusLabel = s.revoked ? '폐기됨' : s.expired ? '만료됨' : '활성';
    const statusCls = s.active ? 'ts-funnel' : s.pendingRenew ? 'ts-conflict' : 'ts-off';
    const primaryUrl = s.externalUrl || s.localUrl;
    const latestReq = (s.renewRequests || [])[0];
    const renewBox = s.pendingRenew && latestReq
      ? `<div class="renew-alert-box">
          <strong>재열람 요청 도착:</strong> ${esc(latestReq.name)} (${formatDate(latestReq.at)})
          ${latestReq.reason ? `<br>사유: ${esc(latestReq.reason)}` : ''}
        </div>`
      : '';
    const reviveControls = !s.active
      ? `<div class="revive-row">
          <select class="revive-hours" data-tk="${esc(s.token)}">
            <option value="24">24시간 연장</option>
            <option value="72" selected>3일 연장</option>
            <option value="168">7일 연장</option>
            <option value="720">30일 연장</option>
            <option value="0">만료 없음</option>
          </select>
          <button class="btn btn-sm btn-primary" data-revive="${esc(s.token)}" type="button">링크 살리기</button>
        </div>`
      : '';
    return `<div class="share-item">
      <div class="share-item-head">
        <div class="share-item-title">${esc(s.title)}</div>
        <span class="ts-badge ${statusCls}">${s.pendingRenew && !s.active ? '재요청 대기' : statusLabel}</span>
      </div>
      ${renewBox}
      <div class="share-meta">
        <span>생성: ${formatDate(s.createdAt)}</span>
        <span>만료: ${s.expiresAt ? formatDate(s.expiresAt) : '없음'}</span>
        <span>조회: ${s.views || 0}회</span>
        <span>${s.hasPin ? '비밀번호 보호' : '비밀번호 없음'}</span>
        <span>${s.allowDownload ? '다운로드 허용' : '열람 전용'}</span>
      </div>
      <div class="url-row">
        <input type="text" readonly value="${esc(primaryUrl)}">
        <button class="btn btn-sm" data-copy="${esc(primaryUrl)}">복사</button>
        <a class="btn btn-sm" href="${esc(s.localUrl)}" target="_blank" rel="noopener">보기</a>
        ${s.active ? `<button class="btn btn-sm btn-danger" data-revoke="${esc(s.token)}">폐기</button>` : ''}
        <button class="btn btn-sm btn-ghost" data-delshare="${esc(s.token)}">삭제</button>
      </div>
      ${reviveControls}
    </div>`;
  }).join('');

  box.querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', () => copyText(b.dataset.copy)));
  box.querySelectorAll('[data-revive]').forEach(b => b.addEventListener('click', async () => {
    const tk = b.dataset.revive;
    const sel = box.querySelector(`.revive-hours[data-tk="${tk}"]`);
    const expiresHours = Number(sel?.value ?? 72);
    await api(`/api/admin/shares/${tk}/revive`, { method: 'POST', body: { expiresHours } });
    await refreshBootstrap();
    renderSharesModal();
    toast('같은 링크를 다시 살렸습니다!');
  }));
  box.querySelectorAll('[data-revoke]').forEach(b => b.addEventListener('click', async () => {
    await api(`/api/admin/shares/${b.dataset.revoke}/revoke`, { method: 'POST' });
    await refreshBootstrap();
    renderSharesModal();
    toast('링크를 폐기했습니다.');
  }));
  box.querySelectorAll('[data-delshare]').forEach(b => b.addEventListener('click', async () => {
    await api(`/api/admin/shares/${b.dataset.delshare}`, { method: 'DELETE' });
    await refreshBootstrap();
    renderSharesModal();
    toast('링크를 삭제했습니다.');
  }));
}

// ── 환경설정 ──
function switchSettingsTab(name) {
  document.querySelectorAll('#settingsModal .stab').forEach(b => b.classList.toggle('active', b.dataset.stab === name));
  document.querySelectorAll('#settingsModal .stab-panel').forEach(p => { p.style.display = p.id === `stab-${name}` ? 'flex' : 'none'; });
}

function populateSettings() {
  const h = state.config.hanmail;
  $('#cfgUser').value = h.user || '';
  $('#cfgPw').value = '';
  $('#cfgPwStatus').textContent = h.hasPassword ? '(저장됨)' : '';
  $('#cfgHost').value = h.host || 'imap.daum.net';
  $('#cfgPort').value = h.port || 993;
  $('#cfgMailbox').value = h.mailbox || 'INBOX';
  $('#cfgLimit').value = h.fetchLimit || 20;
  $('#cfgAutoMin').value = h.autoSyncMinutes || 0;
  $('#cfgOnlyUnread').checked = Boolean(h.onlyUnread);
  $('#imapTestMsg').textContent = '';

  renderTailscaleSettings();
  renderRulesEditor();
  renderReceiptSettingsEditor();
}

// ── 공문 접수 모달 & 미리보기 ──
function readReceiptForm() {
  const teams = state.config?.receipt?.teams || [];
  const teamId = $('#rcTeam').value;
  const team = teams.find(t => t.id === teamId) || null;
  return {
    number: $('#rcNumber').value.trim(),
    receivedAt: $('#rcDateTime').value || nowDateTimeLocal(),
    teamId,
    teamName: team?.name || '',
    teamShort: team?.shortName || '',
    manager: $('#rcManager').value.trim(),
    director: $('#rcDirector').value.trim(),
    instruction: $('#rcInstruction').value.trim(),
    line1: $('#rcLine1').value.trim(),
    line2: $('#rcLine2').value.trim(),
    line3: $('#rcLine3').value.trim(),
    receiver: $('#rcReceiver').value.trim(),
  };
}

function updateReceiptPreview() {
  $('#rcPreviewStamp').innerHTML = renderStampTableHtml(readReceiptForm());
}

function openReceiptModal() {
  const mail = state.mails.find(m => m.id === state.selectedMailId);
  if (!mail) return;
  const cfg = state.config?.receipt || {};
  const teams = cfg.teams || [];
  const existing = mail.receipt || null;

  $('#rcModalTitle').textContent = existing ? `공문 접수 수정 (#${existing.number})` : '공문 접수 등록';
  const teamSel = $('#rcTeam');
  teamSel.innerHTML = `<option value="">처리과 선택…</option>` + teams.map(t =>
    `<option value="${esc(t.id)}">${esc(t.name)}${t.leader ? ` (${esc(t.leader)})` : ''}</option>`
  ).join('');
  const hintEl = $('#rcTeamHint');
  if (hintEl) hintEl.style.display = teams.length ? 'none' : 'block';

  $('#rcNumber').value = existing?.number ?? String(state.nextReceiptNumber || cfg.nextNumber || 1);
  $('#rcDateTime').value = existing?.receivedAt || nowDateTimeLocal();
  teamSel.value = existing?.teamId || '';
  $('#rcManager').value = existing?.manager || (teams.find(t => t.id === teamSel.value)?.leader || '');
  $('#rcDirector').value = existing?.director ?? cfg.directorDefault ?? '';
  $('#rcInstruction').value = existing?.instruction ?? '';
  $('#rcLine1').value = existing?.line1 ?? cfg.line1 ?? '';
  $('#rcLine2').value = existing?.line2 ?? cfg.line2 ?? '';
  $('#rcLine3').value = existing?.line3 ?? cfg.line3 ?? '';
  $('#rcReceiver').value = existing?.receiver ?? cfg.defaultReceiver ?? '';
  $('#btnClearReceipt').style.display = existing ? 'inline-flex' : 'none';

  updateReceiptPreview();
  openModal('receiptModal');
}

async function saveReceipt() {
  const mail = state.mails.find(m => m.id === state.selectedMailId);
  if (!mail) return;
  const payload = readReceiptForm();
  const btn = $('#btnSaveReceipt');
  btn.disabled = true;
  try {
    const res = await api(`/api/admin/mails/${mail.id}/receipt`, { method: 'POST', body: payload });
    const idx = state.mails.findIndex(m => m.id === mail.id);
    if (idx >= 0) state.mails[idx] = res.mail;
    state.nextReceiptNumber = res.nextReceiptNumber;
    if (res.config) state.config = res.config;
    closeModal('receiptModal');
    renderAll();
    toast(`공문 #${res.mail.receipt.number} 접수 저장 완료`);
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
  }
}

async function clearReceipt() {
  const mail = state.mails.find(m => m.id === state.selectedMailId);
  if (!mail) return;
  if (!confirm('이 메일의 공문 접수 정보를 취소할까요?')) return;
  const res = await api(`/api/admin/mails/${mail.id}/receipt`, { method: 'DELETE' });
  const idx = state.mails.findIndex(m => m.id === mail.id);
  if (idx >= 0) state.mails[idx] = res.mail;
  state.nextReceiptNumber = res.nextReceiptNumber;
  closeModal('receiptModal');
  renderAll();
  toast('접수를 취소했습니다.');
}

// ── 공문 접수 · 발송 대장 ──
function switchLedgerTab(tab) {
  state.ledgerTab = tab;
  document.querySelectorAll('[data-ltab]').forEach(b => b.classList.toggle('active', b.dataset.ltab === tab));
  $('#ledgerRcPane').style.display = tab === 'receipt' ? 'flex' : 'none';
  $('#ledgerDpPane').style.display = tab === 'dispatch' ? 'flex' : 'none';
  if (tab === 'receipt') refreshLedger();
  else refreshDispatches();
}

async function openLedgerModal(initialTab = 'receipt') {
  const teams = state.config?.receipt?.teams || [];
  const teamOpts = `<option value="all">전체 팀</option>` + teams.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');
  $('#ledgerTeamFilter').innerHTML = teamOpts;
  $('#dpTeamFilter').innerHTML = teamOpts;
  const methods = state.config?.dispatch?.methods || ['전자문서', '이메일', '우편', '팩스', '직접전달', '기타'];
  $('#dpMethodFilter').innerHTML = `<option value="all">전체 발송방법</option>` + methods.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
  $('#ledgerSearch').value = '';
  $('#dpSearch').value = '';
  switchLedgerTab(initialTab);
  openModal('ledgerModal');
}

async function refreshLedger() {
  const team = $('#ledgerTeamFilter').value || 'all';
  const q = $('#ledgerSearch').value.trim();
  const res = await api(`/api/admin/receipts?team=${encodeURIComponent(team)}&q=${encodeURIComponent(q)}`);
  state.nextReceiptNumber = res.nextNumber;
  const wrap = $('#ledgerTableWrap');
  if (!res.items.length) {
    wrap.innerHTML = `<div style="text-align:center;color:var(--faint);padding:28px;">접수된 공문이 없습니다.</div>`;
    return;
  }
  wrap.innerHTML = `<table class="ledger-table">
    <thead>
      <tr>
        <th>번호</th>
        <th>접수일시</th>
        <th>처리과</th>
        <th>담당자</th>
        <th>결재선</th>
        <th>접수자</th>
        <th>공문 제목</th>
        <th>파일/관리</th>
      </tr>
    </thead>
    <tbody>
      ${res.items.map(item => {
        const r = item.receipt;
        const lines = [r.line1, r.line2].filter(Boolean).join(' / ');
        const fileBtn = item.attachment
          ? `<a class="btn btn-sm btn-soft" href="/api/admin/desk-files/${item.attachment.id}" onclick="event.stopPropagation()">파일</a>`
          : '';
        const delBtn = item.standalone
          ? `<button class="btn btn-sm btn-danger rc-del-btn" data-id="${esc(item.id)}" type="button">삭제</button>`
          : '';
        return `<tr data-mailid="${esc(item.mailId || '')}">
          <td class="ledger-num">#${esc(r.number)}</td>
          <td style="white-space:nowrap;">${esc(String(r.receivedAt || '').replace('T', ' '))}</td>
          <td style="white-space:nowrap;">${esc(r.teamName || r.teamShort || '-')}</td>
          <td style="white-space:nowrap;">${esc(r.manager || '-')}</td>
          <td style="font-size:11.5px;color:var(--muted);white-space:nowrap;">${esc(lines || '-')}</td>
          <td style="white-space:nowrap;">${esc(r.receiver || '-')}</td>
          <td>${esc(item.subject)}${item.standalone ? ` <span class="mini-tag">링크접수</span>` : ''}</td>
          <td style="white-space:nowrap;">${fileBtn} ${delBtn}</td>
        </tr>`;
      }).join('')}
    </tbody>
  </table>`;
  wrap.querySelectorAll('tbody tr').forEach(tr => {
    tr.addEventListener('click', () => {
      if (!tr.dataset.mailid) return;
      state.selectedMailId = tr.dataset.mailid;
      state.activeTab = 'body';
      closeModal('ledgerModal');
      renderMailList();
      renderViewer();
    });
  });
  wrap.querySelectorAll('.rc-del-btn').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      if (!confirm('이 접수 기록을 삭제할까요?')) return;
      await api(`/api/admin/receipts/${btn.dataset.id}`, { method: 'DELETE' });
      await refreshBootstrap();
      refreshLedger();
      toast('접수 기록을 삭제했습니다.');
    });
  });
}

async function refreshDispatches() {
  const team = $('#dpTeamFilter').value || 'all';
  const method = $('#dpMethodFilter').value || 'all';
  const q = $('#dpSearch').value.trim();
  const res = await api(`/api/admin/dispatches?team=${encodeURIComponent(team)}&method=${encodeURIComponent(method)}&q=${encodeURIComponent(q)}`);
  state.nextDispatch = res.nextDispatch;
  const wrap = $('#dpTableWrap');
  if (!res.items.length) {
    wrap.innerHTML = `<div style="text-align:center;color:var(--faint);padding:28px;">발송 등록된 공문이 없습니다. 오른쪽 위 <b>+ 발송 등록</b> 버튼을 눌러 보세요.</div>`;
    return;
  }
  wrap.innerHTML = `<table class="ledger-table">
    <thead>
      <tr>
        <th>발송번호</th>
        <th>발송일시</th>
        <th>발송처</th>
        <th>제목</th>
        <th>발송방법</th>
        <th>담당</th>
        <th>관리</th>
      </tr>
    </thead>
    <tbody>
      ${res.items.map(d => `<tr>
        <td class="ledger-num">${esc(d.docNumber)}</td>
        <td style="white-space:nowrap;">${esc(String(d.sentAt || '').replace('T', ' '))}</td>
        <td>${esc(d.target)}</td>
        <td>${esc(d.title)}${d.source === 'desk-link' ? ` <span class="mini-tag">링크발송</span>` : ''}</td>
        <td style="white-space:nowrap;">${esc(d.method)}</td>
        <td style="white-space:nowrap;">${esc([d.teamName, d.manager].filter(Boolean).join(' · ') || '-')}</td>
        <td style="white-space:nowrap;">
          ${d.attachment ? `<a class="btn btn-sm btn-soft" href="/api/admin/desk-files/${d.attachment.id}">파일</a>` : ''}
          <button class="btn btn-sm dp-edit-btn" data-dp='${esc(JSON.stringify(d))}' type="button">수정</button>
          <button class="btn btn-sm btn-danger dp-del-btn" data-id="${esc(d.id)}" type="button">삭제</button>
        </td>
      </tr>`).join('')}
    </tbody>
  </table>`;
  wrap.querySelectorAll('.dp-edit-btn').forEach(btn => {
    btn.addEventListener('click', () => openDispatchModal(JSON.parse(btn.dataset.dp)));
  });
  wrap.querySelectorAll('.dp-del-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm('이 발송 기록을 삭제할까요?')) return;
      await api(`/api/admin/dispatches/${btn.dataset.id}`, { method: 'DELETE' });
      await refreshBootstrap();
      refreshDispatches();
      toast('발송 기록을 삭제했습니다.');
    });
  });
}

function openDispatchModal(existing = null) {
  state.editingDispatchId = existing?.id || null;
  $('#dpModalTitle').textContent = existing ? `발송 수정 (${existing.docNumber})` : '공문 발송 등록';
  const teams = state.config?.receipt?.teams || [];
  $('#dpTeam').innerHTML = `<option value="">담당 팀 선택…</option>` + teams.map(t =>
    `<option value="${esc(t.id)}">${esc(t.name)}${t.leader ? ` (${esc(t.leader)})` : ''}</option>`
  ).join('');
  const methods = state.config?.dispatch?.methods || ['전자문서', '이메일', '우편', '팩스', '직접전달', '기타'];
  $('#dpMethod').innerHTML = methods.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');

  $('#dpDocNumber').value = existing?.docNumber || state.nextDispatch?.docNumber || '원주사 2026-001';
  $('#dpSentAt').value = existing?.sentAt || nowDateTimeLocal();
  $('#dpTarget').value = existing?.target || '';
  $('#dpTitle').value = existing?.title || '';
  $('#dpMethod').value = existing?.method || methods[0];
  $('#dpTeam').value = existing?.teamId || '';
  $('#dpManager').value = existing?.manager || '';
  $('#dpSender').value = existing?.sender || '';
  $('#dpNote').value = existing?.note || '';
  openModal('dispatchModal');
}

async function saveDispatch() {
  const payload = {
    docNumber: $('#dpDocNumber').value.trim(),
    sentAt: $('#dpSentAt').value || nowDateTimeLocal(),
    target: $('#dpTarget').value.trim(),
    title: $('#dpTitle').value.trim(),
    method: $('#dpMethod').value,
    teamId: $('#dpTeam').value,
    manager: $('#dpManager').value.trim(),
    sender: $('#dpSender').value.trim(),
    note: $('#dpNote').value.trim(),
  };
  try {
    if (state.editingDispatchId) {
      await api(`/api/admin/dispatches/${state.editingDispatchId}`, { method: 'PUT', body: payload });
      toast('발송 기록을 수정했습니다.');
    } else {
      const res = await api('/api/admin/dispatches', { method: 'POST', body: payload });
      toast(`${res.item.docNumber} 발송 등록 완료`);
    }
    closeModal('dispatchModal');
    await refreshBootstrap();
    refreshDispatches();
  } catch (err) {
    toast(err.message);
  }
}

// ── 직원용 접수·발송 전용 링크 (/desk/<token>) ──
async function openDeskLinksModal() {
  await refreshBootstrap();
  $('#dlResultArea').innerHTML = '';
  renderDeskLinksList();
  openModal('deskLinksModal');
}

function renderDeskLinksList() {
  const box = $('#dlList');
  const links = state.deskLinks || [];
  if (!links.length) {
    box.innerHTML = `<div style="text-align:center;color:var(--faint);padding:20px;">생성된 접수·발송 링크가 없습니다.</div>`;
    return;
  }
  box.innerHTML = links.map(l => {
    const statusLabel = l.revoked ? '폐기됨' : l.expired ? '만료됨' : '활성';
    const statusCls = l.active ? 'ts-funnel' : 'ts-off';
    const primaryUrl = l.externalUrl || l.localUrl;
    const perms = [l.allowReceipt ? '접수' : '', l.allowDispatch ? '발송' : '', l.allowViewHistory ? '조회' : ''].filter(Boolean).join('·');
    return `<div class="share-item">
      <div class="share-item-head">
        <div class="share-item-title">${esc(l.title)}</div>
        <span class="ts-badge ${statusCls}">${statusLabel}</span>
      </div>
      <div class="share-meta">
        <span>권한: ${esc(perms || '없음')}</span>
        <span>등록: ${l.uses || 0}건</span>
        <span>만료: ${l.expiresAt ? formatDate(l.expiresAt) : '없음'}</span>
        <span>${l.hasPin ? '비밀번호 보호' : '비밀번호 없음'}</span>
      </div>
      <div class="url-row">
        <input type="text" readonly value="${esc(primaryUrl)}">
        <button class="btn btn-sm" data-copy="${esc(primaryUrl)}">복사</button>
        <a class="btn btn-sm" href="${esc(l.localUrl)}" target="_blank" rel="noopener">열기</a>
        ${l.active ? `<button class="btn btn-sm btn-danger" data-drevoke="${esc(l.token)}">폐기</button>` : ''}
        <button class="btn btn-sm btn-ghost" data-ddel="${esc(l.token)}">삭제</button>
      </div>
    </div>`;
  }).join('');

  box.querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', () => copyText(b.dataset.copy)));
  box.querySelectorAll('[data-drevoke]').forEach(b => b.addEventListener('click', async () => {
    await api(`/api/admin/desk-links/${b.dataset.drevoke}/revoke`, { method: 'POST' });
    await refreshBootstrap();
    renderDeskLinksList();
    toast('링크를 폐기했습니다.');
  }));
  box.querySelectorAll('[data-ddel]').forEach(b => b.addEventListener('click', async () => {
    await api(`/api/admin/desk-links/${b.dataset.ddel}`, { method: 'DELETE' });
    await refreshBootstrap();
    renderDeskLinksList();
    toast('링크를 삭제했습니다.');
  }));
}

async function createDeskLink() {
  try {
    const res = await api('/api/admin/desk-links', {
      method: 'POST',
      body: {
        title: $('#dlTitle').value.trim() || '공문 접수·발송 포털',
        pin: $('#dlPin').value.trim(),
        expiresHours: Number($('#dlExpires').value),
        allowReceipt: $('#dlAllowRc').checked,
        allowDispatch: $('#dlAllowDp').checked,
        allowViewHistory: $('#dlAllowHist').checked,
      },
    });
    const l = res.link;
    state.deskLinks.unshift(l);
    state.tailscale = res.tailscale;
    renderAll();
    renderDeskLinksList();
    const extHtml = l.externalUrl
      ? `<div style="font-size:12px;font-weight:700;color:var(--ok);">다른 네트워크 직원 전달용 링크 (${res.tailscale.mode === 'funnel' ? 'Funnel' : 'Tailnet'})</div>
         <div class="url-row"><input type="text" readonly value="${esc(l.externalUrl)}"><button class="btn btn-sm btn-primary" data-copy="${esc(l.externalUrl)}">복사</button></div>`
      : `<div class="warn-box">현재 <b>로컬 전용</b> 모드입니다. 외부 직원이 접속하려면 <b>환경설정 → Tailscale 공유</b>에서 Funnel을 켜 주세요.</div>`;
    $('#dlResultArea').innerHTML = `<div class="result-url-card">
      ${extHtml}
      <div style="font-size:12px;font-weight:700;color:var(--muted);">로컬 테스트 링크</div>
      <div class="url-row"><input type="text" readonly value="${esc(l.localUrl)}"><button class="btn btn-sm" data-copy="${esc(l.localUrl)}">복사</button><a class="btn btn-sm" href="${esc(l.localUrl)}" target="_blank" rel="noopener">열기</a></div>
    </div>`;
    $('#dlResultArea').querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', () => copyText(b.dataset.copy)));
    $('#dlPin').value = '';
    toast('접수·발송 링크를 만들었습니다.');
  } catch (err) {
    toast(err.message);
  }
}

// ── 설정: 공문 접수 기본값 & 팀 편집 ──
let editingTeams = [];
function renderReceiptSettingsEditor() {
  const rc = state.config?.receipt || {};
  $('#cfgRcNextNum').value = state.nextReceiptNumber || rc.nextNumber || 1;
  $('#cfgRcDirector').value = rc.directorDefault || '';
  $('#cfgRcLine1').value = rc.line1 || '';
  $('#cfgRcLine2').value = rc.line2 || '';
  $('#cfgRcLine3').value = rc.line3 || '';
  $('#cfgRcReceiver').value = rc.defaultReceiver || '';
  const dp = state.config?.dispatch || {};
  $('#cfgDpPrefix').value = dp.prefix || '원주사';
  $('#cfgDpYear').value = dp.year || new Date().getFullYear();
  $('#cfgDpNextNum').value = state.nextDispatch?.seq || dp.nextNumber || 1;
  $('#cfgDpPad').value = dp.padLength || 3;
  $('#cfgDpMethods').value = (dp.methods || ['전자문서', '이메일', '우편', '팩스', '직접전달', '기타']).join(', ');
  editingTeams = JSON.parse(JSON.stringify(rc.teams || []));
  drawTeamsEditor();
  updateSettingsReceiptPreview();
}

function drawTeamsEditor() {
  const box = $('#rcTeamsEditor');
  if (!editingTeams.length) {
    box.innerHTML = `<div style="font-size:12.5px;color:var(--faint);padding:12px;border-radius:11px;background:var(--sunken);text-align:center;">등록된 처리과가 없습니다. 오른쪽 위 <b>+ 팀 추가</b> 버튼으로 등록해 주세요.</div>`;
    return;
  }
  box.innerHTML = `<div class="team-grid-head"><span>처리과 (팀명)</span><span>도장 약칭</span><span>담당자 (자동입력)</span><span></span></div>` +
    editingTeams.map((t, i) => `
    <div class="team-row" data-idx="${i}">
      <input type="text" class="t-name" value="${esc(t.name)}" placeholder="예: 1팀">
      <input type="text" class="t-short" value="${esc(t.shortName || '')}" placeholder="예: 1팀">
      <input type="text" class="t-leader" value="${esc(t.leader || '')}" placeholder="담당자 이름">
      <button class="btn btn-sm btn-danger t-del" type="button">삭제</button>
    </div>
  `).join('');

  box.querySelectorAll('.team-row').forEach(row => {
    const i = Number(row.dataset.idx);
    row.querySelector('.t-name').addEventListener('input', e => { editingTeams[i].name = e.target.value; updateSettingsReceiptPreview(); });
    row.querySelector('.t-short').addEventListener('input', e => { editingTeams[i].shortName = e.target.value; updateSettingsReceiptPreview(); });
    row.querySelector('.t-leader').addEventListener('input', e => { editingTeams[i].leader = e.target.value; updateSettingsReceiptPreview(); });
    row.querySelector('.t-del').addEventListener('click', () => {
      editingTeams.splice(i, 1);
      drawTeamsEditor();
      updateSettingsReceiptPreview();
    });
  });
}

function updateSettingsRailMeta() {
  const hm = state.config?.hanmail;
  const ts = state.tailscale;
  const hmMeta = $('#stabMetaHanmail');
  const hmPill = $('#hmStatusPill');
  if (hmMeta) hmMeta.textContent = hm?.user && hm?.hasPassword ? '계정 저장됨' : '설정 필요';
  if (hmPill) {
    hmPill.className = `ts-badge ${hm?.user && hm?.hasPassword ? 'ts-serve' : 'ts-off'}`;
    hmPill.textContent = hm?.user && hm?.hasPassword ? '계정 저장됨' : '미설정';
  }
  const tsMeta = $('#stabMetaTs');
  const tsModalBadge = $('#tsModalBadge');
  if (ts) {
    const label = ts.mode === 'funnel' ? 'Funnel 공개' : ts.mode === 'serve' ? 'Tailnet 전용' : ts.mode === 'conflict' ? '포트 충돌' : '로컬 전용';
    const cls = ts.mode === 'funnel' ? 'ts-funnel' : ts.mode === 'serve' ? 'ts-serve' : ts.mode === 'conflict' ? 'ts-conflict' : 'ts-off';
    if (tsMeta) tsMeta.textContent = label;
    if (tsModalBadge) { tsModalBadge.className = `ts-badge ${cls}`; tsModalBadge.textContent = label; }
  }
  const rMeta = $('#stabMetaRules');
  if (rMeta) rMeta.textContent = `${(state.config?.rules || []).length}개 규칙`;
  const rcMeta = $('#stabMetaReceipt');
  if (rcMeta) rcMeta.textContent = `팀 ${(state.config?.receipt?.teams || []).length}개`;
  const uMeta = $('#stabMetaUpdate');
  if (uMeta && state.app?.version) uMeta.textContent = `v${state.app.version}`;
  const heroVer = $('#updateHeroVer');
  if (heroVer && state.app?.version) heroVer.textContent = `v${state.app.version}`;
}

function updateSettingsReceiptPreview() {
  const stampEl = $('#cfgStampPreview');
  if (stampEl) {
    const firstTeam = editingTeams[0] || null;
    stampEl.innerHTML = renderStampTableHtml({
      number: $('#cfgRcNextNum')?.value || 1,
      receivedAt: nowDateTimeLocal(),
      teamShort: firstTeam?.shortName || firstTeam?.name || '처리과',
      manager: firstTeam?.leader || '담당자',
      director: $('#cfgRcDirector')?.value.trim() || '',
      line1: $('#cfgRcLine1')?.value.trim() || '',
      line2: $('#cfgRcLine2')?.value.trim() || '',
      line3: $('#cfgRcLine3')?.value.trim() || '',
      receiver: $('#cfgRcReceiver')?.value.trim() || '',
    });
  }
  const dpPrev = $('#cfgDpCodePreview');
  if (dpPrev) {
    const prefix = $('#cfgDpPrefix')?.value.trim() || '원주사';
    const year = $('#cfgDpYear')?.value || new Date().getFullYear();
    const num = Number($('#cfgDpNextNum')?.value || 1);
    const pad = Math.max(1, Math.min(6, Number($('#cfgDpPad')?.value || 3)));
    dpPrev.textContent = `${prefix} ${year}-${String(num).padStart(pad, '0')}`;
  }
}

function renderTailscaleSettings() {
  const ts = state.tailscale;
  if (!ts) return;
  updateSettingsRailMeta();
  $('#cfgTsPort').value = String(ts.httpsPort || 8443);
  const existing = (ts.existingPorts || [])
    .map(p => `${p.port}→${p.proxy} (${p.isFunnel ? 'Funnel' : 'Serve'})`)
    .join(', ');
  const statusBox = $('#tsStatusBox');
  if (!ts.installed) {
    statusBox.innerHTML = `<div class="ts-kv" style="grid-column:1 / -1;"><span>상태</span><strong>Tailscale 미설치 — ${esc(ts.error || '')}</strong></div>`;
  } else {
    const modeText = ts.mode === 'funnel' ? '외부 공개 (Funnel)' : ts.mode === 'serve' ? 'Tailnet 전용 (Serve)' : ts.mode === 'conflict' ? '포트 충돌' : '로컬 전용 (끔)';
    statusBox.innerHTML = `
      <div class="ts-kv"><span>기기 주소</span><strong>${esc(ts.dnsName || '-')}</strong></div>
      <div class="ts-kv"><span>현재 연결 모드</span><strong>${modeText}</strong></div>
      <div class="ts-kv"><span>Funnel 권한</span><strong>${ts.canFunnel ? '사용 가능' : '관리 콘솔에서 허용 필요'}</strong></div>
      <div class="ts-kv"><span>기존 보호 포트</span><strong>${esc(existing || '없음')}</strong></div>
    `;
  }
  document.querySelectorAll('.mode-card').forEach(c => {
    c.classList.toggle('active', c.dataset.tsmode === ts.mode);
  });
  $('#tsManualCmd').textContent = `${ts.commands.funnel}\n# 끄기: ${ts.commands.off}`;
}

let editingRules = [];
function renderRulesEditor() {
  editingRules = JSON.parse(JSON.stringify(state.config?.rules || []));
  drawRulesEditor();
}
function drawRulesEditor() {
  const box = $('#rulesEditor');
  box.innerHTML = editingRules.map((r, i) => `
    <div class="rule-row" data-idx="${i}">
      <div class="rule-head">
        <span class="dot" style="background:${esc(r.color)}"></span>
        <input type="text" class="r-name" value="${esc(r.name)}" placeholder="분류 이름">
        ${r.id !== 'general' ? `<button class="btn btn-sm btn-danger r-del">삭제</button>` : `<span class="mini-tag">기본</span>`}
      </div>
      <div class="field-grid">
        <div class="field"><label>키워드 (쉼표 구분)</label><input type="text" class="r-kw" value="${esc((r.keywords || []).join(', '))}"></div>
        <div class="field"><label>보낸 사람/도메인 · 확장자</label><input type="text" class="r-extra" value="${esc([...(r.senders || []), ...(r.extensions || [])].join(', '))}" placeholder=".go.kr, .xlsx"></div>
      </div>
    </div>
  `).join('');

  box.querySelectorAll('.rule-row').forEach(row => {
    const i = Number(row.dataset.idx);
    row.querySelector('.r-name').addEventListener('input', e => { editingRules[i].name = e.target.value; });
    row.querySelector('.r-kw').addEventListener('input', e => {
      editingRules[i].keywords = e.target.value.split(',').map(s => s.trim()).filter(Boolean);
    });
    row.querySelector('.r-extra').addEventListener('input', e => {
      const parts = e.target.value.split(',').map(s => s.trim()).filter(Boolean);
      editingRules[i].extensions = parts.filter(p => /^\.[a-z0-9]{1,6}$/i.test(p) && !p.includes('.', 1));
      editingRules[i].senders = parts.filter(p => !editingRules[i].extensions.includes(p));
    });
    const del = row.querySelector('.r-del');
    if (del) del.addEventListener('click', () => { editingRules.splice(i, 1); drawRulesEditor(); });
  });
}

// ── 로컬 파일/EML 추가 ──
function handleSelectedFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  const emls = files.filter(f => f.name.toLowerCase().endsWith('.eml'));
  const others = files.filter(f => !f.name.toLowerCase().endsWith('.eml'));

  if (emls.length) {
    (async () => {
      for (const eml of emls) {
        try {
          const buf = await eml.arrayBuffer();
          const res = await api('/api/admin/import/eml', {
            method: 'POST',
            headers: { 'X-Filename': encodeURIComponent(eml.name) },
            body: buf,
          });
          state.mails = res.mails;
          state.selectedMailId = res.mail.id;
          toast(res.skipped ? '이미 추가된 EML 메일입니다.' : `EML 추가 완료: ${res.mail.subject}`);
        } catch (err) {
          toast(`EML 실패: ${err.message}`);
        }
      }
      renderAll();
    })();
  }

  if (others.length) {
    state.pendingFiles = others;
    $('#upTitle').value = others.length === 1 ? others[0].name.replace(/\.[^.]+$/, '') : `${others[0].name} 외 ${others.length - 1}건`;
    $('#upBody').value = '';
    $('#upFileList').innerHTML = others.map(f => `<div class="check-row" style="cursor:default;"><span style="flex:1;">${esc(f.name)}</span><span style="color:var(--faint);font-size:12px;">${formatSize(f.size)}</span></div>`).join('');
    openModal('uploadModal');
  }
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function confirmUploadFiles() {
  const btn = $('#btnConfirmUpload');
  btn.disabled = true;
  btn.textContent = '변환 중…';
  try {
    const files = [];
    for (const f of state.pendingFiles) {
      files.push({ filename: f.name, contentType: f.type || 'application/octet-stream', base64: await fileToBase64(f) });
    }
    const res = await api('/api/admin/import/files', {
      method: 'POST',
      body: { title: $('#upTitle').value.trim(), body: $('#upBody').value.trim(), files },
    });
    state.mails = res.mails;
    state.selectedMailId = res.mail.id;
    state.activeTab = res.mail.attachments[0]?.id || 'body';
    closeModal('uploadModal');
    renderAll();
    toast('파일을 변환해서 추가했습니다.');
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '변환해서 추가';
  }
}

async function refreshBootstrap() {
  const data = await api('/api/admin/bootstrap');
  state.app = data.app || { version: '1.0.0', repository: 'kijung4290/hanmail-share-box' };
  state.config = data.config;
  state.nextReceiptNumber = data.nextReceiptNumber || 1;
  state.nextDispatch = data.nextDispatch || null;
  state.receiptCount = data.receiptCount ?? 0;
  state.dispatchCount = data.dispatchCount ?? 0;
  state.usersCount = data.usersCount ?? 0;
  state.portalUrls = data.portalUrls || null;
  state.deskLinks = data.deskLinks || [];
  state.tailscale = data.tailscale;
  state.mails = data.mails;
  state.shares = data.shares;
  state.localPort = data.localPort;
  const vp = $('#appVersionPill');
  if (vp) vp.textContent = `v${state.app.version}`;
  updateSettingsRailMeta();
  if (!state.selectedMailId && state.mails.length) {
    state.selectedMailId = state.mails[0].id;
  }
  renderAll();
}

async function runUpdateCheck() {
  const box = $('#updateStatusBox');
  const notesBox = $('#updateNotesBox');
  const applyBtn = $('#btnApplyUpdate');
  const linkEl = $('#updateReleaseLink');
  const repo = state.app?.repository || 'kijung4290/hanmail-share-box';
  $('#updateManualCmd').textContent = `irm https://raw.githubusercontent.com/${repo}/main/install.ps1 | iex`;
  box.textContent = `GitHub(${repo})에서 최신 릴리스 확인 중…`;
  notesBox.style.display = 'none';
  applyBtn.style.display = 'none';
  linkEl.style.display = 'none';
  try {
    const info = await api('/api/admin/update/check');
    if (!info.ok) {
      box.textContent = `현재 v${info.version} · ${info.error || '확인 실패'}`;
      return;
    }
    linkEl.href = info.htmlUrl;
    linkEl.style.display = 'inline-flex';
    if (info.hasUpdate) {
      box.innerHTML = `새 버전이 있습니다! v${esc(info.version)} → <strong>v${esc(info.latestVersion)}</strong>${info.desktop ? '<br>자동으로 내려받아 앱을 종료할 때 설치합니다.' : ''}`;
      if (info.notes) {
        notesBox.textContent = info.notes;
        notesBox.style.display = 'block';
      }
      if (info.asset) applyBtn.style.display = 'inline-flex';
    } else {
      box.innerHTML = `최신 버전을 사용 중입니다. (<strong>v${esc(info.version)}</strong>)`;
    }
  } catch (err) {
    box.textContent = `업데이트 확인 오류: ${err.message}`;
  }
}

function bindEvents() {
  document.querySelectorAll('[data-close]').forEach(btn => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });
  document.querySelectorAll('.modal-backdrop').forEach(bd => {
    bd.addEventListener('click', e => { if (e.target === bd) bd.classList.remove('open'); });
  });
  document.querySelectorAll('#settingsModal .stab').forEach(b => b.addEventListener('click', () => {
    switchSettingsTab(b.dataset.stab);
    if (b.dataset.stab === 'update') runUpdateCheck();
  }));
  $('#btnCheckUpdate').addEventListener('click', runUpdateCheck);
  $('#btnApplyUpdate').addEventListener('click', async () => {
    if (!confirm('GitHub에서 최신 버전을 내려받아 적용할까요?\n(data 폴더의 메일·설정·공유 링크는 유지됩니다.)')) return;
    const btn = $('#btnApplyUpdate');
    btn.disabled = true;
    btn.textContent = '업데이트 중…';
    try {
      const res = await api('/api/admin/update/apply', { method: 'POST', body: {} });
      toast(res.message);
      $('#updateStatusBox').innerHTML = `<strong>완료:</strong> ${esc(res.message)}`;
      btn.style.display = 'none';
    } catch (err) {
      toast(`업데이트 실패: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '지금 업데이트 적용';
    }
  });

  $('#searchInput').addEventListener('input', e => { state.search = e.target.value; renderMailList(); });

  $('#btnSync').addEventListener('click', async () => {
    const btn = $('#btnSync');
    btn.disabled = true;
    const label = btn.querySelector('span');
    label.textContent = '가져오는 중…';
    try {
      const res = await api('/api/admin/hanmail/sync', { method: 'POST', body: {} });
      state.mails = res.mails;
      if (res.result.addedIds.length) state.selectedMailId = res.result.addedIds[0];
      renderAll();
      toast(`새 메일 ${res.result.fetched}건 가져옴 (중복 건너뜀 ${res.result.skipped}건)`);
    } catch (err) {
      toast(err.message);
      if (/환경설정/.test(err.message)) { populateSettings(); switchSettingsTab('hanmail'); openModal('settingsModal'); }
    } finally {
      btn.disabled = false;
      label.textContent = '한메일 가져오기';
    }
  });

  const drop = $('#dropZone');
  const fi = $('#fileInput');
  drop.addEventListener('click', () => fi.click());
  drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') fi.click(); });
  fi.addEventListener('change', () => { handleSelectedFiles(fi.files); fi.value = ''; });
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('dragover'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('dragover'); }));
  drop.addEventListener('drop', e => handleSelectedFiles(e.dataTransfer.files));

  $('#btnEmptyUpload').addEventListener('click', () => fi.click());
  $('#btnEmptySettings').addEventListener('click', () => { populateSettings(); switchSettingsTab('hanmail'); openModal('settingsModal'); });
  $('#btnConfirmUpload').addEventListener('click', confirmUploadFiles);

  $('#btnCreateShare').addEventListener('click', openCreateShareModal);
  $('#btnConfirmShare').addEventListener('click', confirmCreateShare);

  $('#btnReceipt').addEventListener('click', openReceiptModal);
  $('#btnSaveReceipt').addEventListener('click', saveReceipt);
  $('#btnClearReceipt').addEventListener('click', clearReceipt);
// ── 전자결재 계정 관리 & 결재 상신 ──
async function openUsersModal() {
  const res = await api('/api/admin/users');
  state.usersCache = res.users || [];
  state.rolesCache = res.roles || [];
  state.usersCount = state.usersCache.length;
  renderAll();

  const ext = res.portalUrls?.externalUrl;
  const loc = res.portalUrls?.localUrl;
  $('#portalUrlCard').innerHTML = `
    ${ext ? `<div style="font-size:12px;font-weight:700;color:var(--ok);">외부 직원 접속 링크 (${res.tailscale?.mode === 'funnel' ? 'Funnel 외부 공개' : 'Tailnet 전용'})</div>
      <div class="url-row"><input type="text" readonly value="${esc(ext)}"><button class="btn btn-sm btn-primary" data-copy="${esc(ext)}">복사</button><a class="btn btn-sm" href="${esc(ext)}" target="_blank" rel="noopener">열기</a></div>`
      : `<div class="warn-box">Tailscale 공유를 켜면 외부 링크가 표시됩니다.</div>`}
    <div style="font-size:12px;font-weight:700;color:var(--muted);">로컬 테스트 링크</div>
    <div class="url-row"><input type="text" readonly value="${esc(loc)}"><button class="btn btn-sm" data-copy="${esc(loc)}">복사</button><a class="btn btn-sm" href="${esc(loc)}" target="_blank" rel="noopener">열기</a></div>
  `;
  $('#portalUrlCard').querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', () => copyText(b.dataset.copy)));

  $('#uRole').innerHTML = (res.roles || []).map(r => `<option value="${esc(r.id)}">${esc(r.label)}</option>`).join('');
  $('#uTeam').innerHTML = `<option value="">소속 없음 (전체/결재자)</option>` + (res.teams || []).map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');
  renderUsersList();
  openModal('usersModal');
}

function renderUsersList() {
  const box = $('#usersList');
  if (!state.usersCache.length) {
    box.innerHTML = `<div style="text-align:center;color:var(--faint);padding:20px;">등록된 계정이 없습니다. 위 양식으로 팀장·결재자 계정을 추가하세요.</div>`;
    return;
  }
  box.innerHTML = state.usersCache.map(u => `<div class="share-item">
    <div class="share-item-head">
      <div class="share-item-title">${esc(u.displayName)} <span style="font-weight:500;color:var(--muted);">(${esc(u.username)})</span></div>
      <span class="ts-badge ${u.active ? 'ts-funnel' : 'ts-off'}">${esc(u.title || u.roleLabel)}${u.teamName ? ` · ${esc(u.teamName)}` : ''}</span>
    </div>
    <div class="url-row" style="justify-content:flex-end;">
      <button class="btn btn-sm btn-danger u-del" data-id="${esc(u.id)}" type="button">삭제</button>
    </div>
  </div>`).join('');
  box.querySelectorAll('.u-del').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('이 계정을 삭제할까요?')) return;
    await api(`/api/admin/users/${b.dataset.id}`, { method: 'DELETE' });
    openUsersModal();
    toast('계정을 삭제했습니다.');
  }));
}

let approvalTargetKey = null;
let editingAppSteps = [];

async function openApprovalModal(docKey, subject) {
  approvalTargetKey = docKey;
  $('#appModalTitle').textContent = `결재 올리기 · ${subject}`;
  const res = await api('/api/admin/users');
  state.usersCache = (res.users || []).filter(u => u.active);
  if (!state.usersCache.length) {
    toast('먼저 [전자결재 계정 · 포털]에서 결재자 계정을 추가해 주세요.');
    return openUsersModal();
  }
  // 기본 추천 결재선 (계정이 있으면 자동 배치)
  editingAppSteps = [];
  const slots = [
    ['director', '관장', u => u.role === 'director'],
    ['line1', '부장', u => u.role === 'manager2'],
    ['line2', '과장', u => u.role === 'manager1'],
    ['manager', '담당 팀장', u => u.role === 'team_lead'],
  ];
  for (const [slot, label, match] of slots) {
    const found = state.usersCache.find(match);
    if (found) editingAppSteps.push({ slot, label, approverId: found.id });
  }
  if (!editingAppSteps.length) {
    editingAppSteps.push({ slot: 'line1', label: '결재', approverId: state.usersCache[0].id });
  }
  drawApprovalSteps();
  openModal('approvalModal');
}

function drawApprovalSteps() {
  const box = $('#approvalStepsEditor');
  const userOpts = state.usersCache.map(u => `<option value="${esc(u.id)}">${esc(u.displayName)} (${esc(u.title || u.roleLabel)}${u.teamName ? ` · ${esc(u.teamName)}` : ''})</option>`).join('');
  box.innerHTML = editingAppSteps.map((s, i) => `
    <div class="team-row" data-idx="${i}" style="grid-template-columns:110px 100px 1fr auto;">
      <select class="ap-slot">
        <option value="director" ${s.slot === 'director' ? 'selected' : ''}>관장칸</option>
        <option value="line1" ${s.slot === 'line1' ? 'selected' : ''}>결재 1행</option>
        <option value="line2" ${s.slot === 'line2' ? 'selected' : ''}>결재 2행</option>
        <option value="line3" ${s.slot === 'line3' ? 'selected' : ''}>공람/추가</option>
        <option value="manager" ${s.slot === 'manager' ? 'selected' : ''}>담당자칸</option>
      </select>
      <input type="text" class="ap-label" value="${esc(s.label)}" placeholder="표시 이름">
      <select class="ap-user">${userOpts}</select>
      <button class="btn btn-sm btn-danger ap-del" type="button">삭제</button>
    </div>
  `).join('');
  box.querySelectorAll('.team-row').forEach(row => {
    const i = Number(row.dataset.idx);
    row.querySelector('.ap-user').value = editingAppSteps[i].approverId;
    row.querySelector('.ap-slot').addEventListener('change', e => { editingAppSteps[i].slot = e.target.value; });
    row.querySelector('.ap-label').addEventListener('input', e => { editingAppSteps[i].label = e.target.value; });
    row.querySelector('.ap-user').addEventListener('change', e => { editingAppSteps[i].approverId = e.target.value; });
    row.querySelector('.ap-del').addEventListener('click', () => { editingAppSteps.splice(i, 1); drawApprovalSteps(); });
  });
}

  $('#btnLedger').addEventListener('click', () => openLedgerModal('receipt'));
  $('#btnDeskLinks').addEventListener('click', openDeskLinksModal);
  $('#btnUsers').addEventListener('click', openUsersModal);
  $('#btnCreateUser').addEventListener('click', async () => {
    try {
      const teamId = $('#uTeam').value;
      const team = (state.config?.receipt?.teams || []).find(t => t.id === teamId);
      await api('/api/admin/users', {
        method: 'POST',
        body: {
          username: $('#uUsername').value.trim(),
          password: $('#uPassword').value,
          displayName: $('#uDisplayName').value.trim(),
          title: $('#uTitle').value.trim(),
          role: $('#uRole').value,
          teamId,
          teamName: team?.name || '',
        },
      });
      $('#uUsername').value = '';
      $('#uPassword').value = '';
      $('#uDisplayName').value = '';
      $('#uTitle').value = '';
      await openUsersModal();
      toast('계정을 추가했습니다.');
    } catch (err) {
      toast(err.message);
    }
  });
  $('#btnAddAppStep').addEventListener('click', () => {
    if (!state.usersCache.length) return;
    editingAppSteps.push({ slot: 'line3', label: '결재', approverId: state.usersCache[0].id });
    drawApprovalSteps();
  });
  $('#btnSubmitApproval').addEventListener('click', async () => {
    if (!approvalTargetKey) return;
    try {
      const res = await api(`/api/admin/receipts/${encodeURIComponent(approvalTargetKey)}/approval/submit`, {
        method: 'POST',
        body: { steps: editingAppSteps },
      });
      if (res.mail) {
        const idx = state.mails.findIndex(m => m.id === res.mail.id);
        if (idx >= 0) state.mails[idx] = res.mail;
      }
      closeModal('approvalModal');
      renderAll();
      toast('결재를 상신했습니다.');
    } catch (err) {
      toast(err.message);
    }
  });
  $('#btnOpenDeskLinksFromLedger').addEventListener('click', openDeskLinksModal);
  $('#btnCreateDeskLink').addEventListener('click', createDeskLink);
  document.querySelectorAll('[data-ltab]').forEach(b => b.addEventListener('click', () => switchLedgerTab(b.dataset.ltab)));
  $('#ledgerTeamFilter').addEventListener('change', refreshLedger);
  $('#ledgerSearch').addEventListener('input', refreshLedger);
  $('#dpTeamFilter').addEventListener('change', refreshDispatches);
  $('#dpMethodFilter').addEventListener('change', refreshDispatches);
  $('#dpSearch').addEventListener('input', refreshDispatches);
  $('#btnNewDispatch').addEventListener('click', () => openDispatchModal(null));
  $('#btnSaveDispatch').addEventListener('click', saveDispatch);
  $('#rcTeam').addEventListener('change', e => {
    const team = (state.config?.receipt?.teams || []).find(t => t.id === e.target.value);
    const mgr = $('#rcManager');
    mgr.value = team ? (team.leader || '') : '';
    if (team?.leader) {
      mgr.classList.add('autofill-flash');
      setTimeout(() => mgr.classList.remove('autofill-flash'), 650);
    }
    updateReceiptPreview();
  });
  $('#dpTeam').addEventListener('change', e => {
    const team = (state.config?.receipt?.teams || []).find(t => t.id === e.target.value);
    const mgr = $('#dpManager');
    mgr.value = team ? (team.leader || '') : '';
    if (team?.leader) {
      mgr.classList.add('autofill-flash');
      setTimeout(() => mgr.classList.remove('autofill-flash'), 650);
    }
  });
  $('#btnRcGoTeamCfg')?.addEventListener('click', () => {
    closeModal('receiptModal');
    populateSettings();
    switchSettingsTab('receipt');
    openModal('settingsModal');
  });
  $('#btnDpGoTeamCfg')?.addEventListener('click', () => {
    closeModal('dispatchModal');
    populateSettings();
    switchSettingsTab('receipt');
    openModal('settingsModal');
  });
  $('#btnSidebarTeamCfg')?.addEventListener('click', () => {
    populateSettings();
    switchSettingsTab('receipt');
    openModal('settingsModal');
  });
  ['#rcNumber', '#rcDateTime', '#rcManager', '#rcDirector', '#rcInstruction', '#rcLine1', '#rcLine2', '#rcLine3', '#rcReceiver'].forEach(sel => {
    $(sel).addEventListener('input', updateReceiptPreview);
  });

  $('#btnAddTeam').addEventListener('click', () => {
    editingTeams.push({ id: `team_${Date.now().toString(36)}`, name: '새 팀', shortName: '새팀', leader: '' });
    drawTeamsEditor();
    updateSettingsReceiptPreview();
  });
  ['#cfgRcNextNum', '#cfgRcDirector', '#cfgRcLine1', '#cfgRcLine2', '#cfgRcLine3', '#cfgRcReceiver', '#cfgDpPrefix', '#cfgDpYear', '#cfgDpNextNum', '#cfgDpPad'].forEach(sel => {
    const el = $(sel);
    if (el) el.addEventListener('input', updateSettingsReceiptPreview);
  });
  $('#btnCopyTsCmd')?.addEventListener('click', () => copyText($('#tsManualCmd').textContent.split('\n')[0]));
  $('#btnCopyInstallCmd')?.addEventListener('click', () => copyText($('#updateManualCmd').textContent));
  $('#btnSaveReceiptCfg').addEventListener('click', async () => {
    try {
      const res = await api('/api/admin/config', {
        method: 'POST',
        body: {
          receipt: {
            nextNumber: Number($('#cfgRcNextNum').value) || 1,
            directorDefault: $('#cfgRcDirector').value.trim(),
            line1: $('#cfgRcLine1').value.trim(),
            line2: $('#cfgRcLine2').value.trim(),
            line3: $('#cfgRcLine3').value.trim(),
            defaultReceiver: $('#cfgRcReceiver').value.trim(),
            teams: editingTeams.map(t => ({
              ...t,
              shortName: (t.shortName || '').trim() || String(t.name || '').trim().replace(/팀$/, ''),
            })),
          },
          dispatch: {
            prefix: $('#cfgDpPrefix').value.trim() || '원주사',
            year: Number($('#cfgDpYear').value) || new Date().getFullYear(),
            nextNumber: Number($('#cfgDpNextNum').value) || 1,
            padLength: Number($('#cfgDpPad').value) || 3,
            methods: $('#cfgDpMethods').value.split(',').map(s => s.trim()).filter(Boolean),
          },
        },
      });
      state.config = res.config;
      await refreshBootstrap();
      renderReceiptSettingsEditor();
      toast('공문 접수 기본 설정을 저장했습니다.');
    } catch (err) {
      toast(err.message);
    }
  });

  $('#btnShares').addEventListener('click', async () => { await refreshBootstrap(); renderSharesModal(); openModal('sharesModal'); });
  $('#btnSettings').addEventListener('click', async () => { await refreshBootstrap(); populateSettings(); switchSettingsTab('hanmail'); openModal('settingsModal'); });
  $('#btnOpenTailscale').addEventListener('click', async () => { await refreshBootstrap(); populateSettings(); switchSettingsTab('tailscale'); openModal('settingsModal'); });

  $('#vhCategory').addEventListener('change', async e => {
    const mail = state.mails.find(m => m.id === state.selectedMailId);
    if (!mail) return;
    const res = await api(`/api/admin/mails/${mail.id}/category`, { method: 'POST', body: { categoryId: e.target.value } });
    const idx = state.mails.findIndex(m => m.id === mail.id);
    if (idx >= 0) state.mails[idx] = res.mail;
    renderCategories();
    renderMailList();
    toast('분류를 변경했습니다.');
  });

  $('#btnOpenFolder').addEventListener('click', async () => {
    const mail = state.mails.find(m => m.id === state.selectedMailId);
    if (!mail) return;
    await api(`/api/admin/mails/${mail.id}/open-folder`, { method: 'POST' });
    toast('저장 폴더를 열었습니다.');
  });

  $('#btnDeleteMail').addEventListener('click', async () => {
    const mail = state.mails.find(m => m.id === state.selectedMailId);
    if (!mail) return;
    if (!confirm(`"${mail.subject}" 항목과 생성한 공유 링크를 모두 삭제할까요?`)) return;
    const res = await api(`/api/admin/mails/${mail.id}`, { method: 'DELETE' });
    state.mails = res.mails;
    state.shares = res.shares;
    state.selectedMailId = state.mails[0]?.id || null;
    renderAll();
    toast('삭제했습니다.');
  });

  $('#btnTestImap').addEventListener('click', async () => {
    const msg = $('#imapTestMsg');
    msg.textContent = '연결 확인 중…';
    msg.style.color = 'var(--muted)';
    try {
      const res = await api('/api/admin/hanmail/test', {
        method: 'POST',
        body: {
          host: $('#cfgHost').value,
          port: Number($('#cfgPort').value),
          user: $('#cfgUser').value,
          appPassword: $('#cfgPw').value || undefined,
        },
      });
      msg.textContent = `연결 성공! 메일함 ${res.mailboxes.length}개 확인`;
      msg.style.color = 'var(--ok)';
    } catch (err) {
      msg.textContent = err.message;
      msg.style.color = 'var(--danger)';
    }
  });

  $('#btnSaveHanmail').addEventListener('click', async () => {
    try {
      const res = await api('/api/admin/config', {
        method: 'POST',
        body: {
          hanmail: {
            host: $('#cfgHost').value,
            port: Number($('#cfgPort').value),
            secure: true,
            user: $('#cfgUser').value,
            appPassword: $('#cfgPw').value,
            mailbox: $('#cfgMailbox').value,
            fetchLimit: Number($('#cfgLimit').value),
            autoSyncMinutes: Number($('#cfgAutoMin').value),
            onlyUnread: $('#cfgOnlyUnread').checked,
          },
        },
      });
      state.config = res.config;
      state.tailscale = res.tailscale;
      populateSettings();
      toast('한메일 설정을 저장했습니다.');
    } catch (err) {
      toast(err.message);
    }
  });

  document.querySelectorAll('.mode-card').forEach(card => {
    card.addEventListener('click', async () => {
      const mode = card.dataset.tsmode;
      const httpsPort = Number($('#cfgTsPort').value || 8443);
      if (mode === 'funnel' && !confirm(`Tailscale Funnel을 켜면 이 PC가 켜져 있는 동안\n다른 네트워크 사람도 /s/토큰 링크로 조회할 수 있게 됩니다.\n(관리 화면은 외부 차단 유지)\n계속할까요?`)) {
        return;
      }
      try {
        toast('Tailscale 설정 적용 중…');
        const res = await api('/api/admin/tailscale/mode', { method: 'POST', body: { mode, httpsPort } });
        state.tailscale = res.tailscale;
        state.shares = res.shares;
        renderTailscaleBadge();
        renderTailscaleSettings();
        toast(mode === 'funnel' ? '외부 공개(Funnel)가 켜졌습니다.' : mode === 'serve' ? 'Tailnet 전용(Serve)이 켜졌습니다.' : '외부 공유를 껐습니다.');
      } catch (err) {
        toast(err.message);
      }
    });
  });

  $('#btnAddRule').addEventListener('click', () => {
    const palette = [
      ['#2266cc', '#dce9fe'],
      ['#13865a', '#d7f5e7'],
      ['#a66300', '#fef1d1'],
      ['#7c3aed', '#ede9fe'],
      ['#c63b47', '#fde2e4'],
    ];
    const [color, bg] = palette[editingRules.length % palette.length];
    editingRules.splice(Math.max(0, editingRules.length - 1), 0, {
      id: `rule_${Date.now().toString(36)}`,
      name: '새 분류',
      color,
      bg,
      keywords: [],
      senders: [],
      extensions: [],
    });
    drawRulesEditor();
  });

  $('#btnSaveRules').addEventListener('click', async () => {
    try {
      const res = await api('/api/admin/config', { method: 'POST', body: { rules: editingRules } });
      state.config = res.config;
      renderCategories();
      renderRulesEditor();
      toast('분류 규칙을 저장했습니다.');
    } catch (err) {
      toast(err.message);
    }
  });
}

bindEvents();
refreshBootstrap().catch(err => toast(`초기 로드 실패: ${err.message}`));
