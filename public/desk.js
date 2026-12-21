const tokenMatch = location.pathname.match(/^\/desk\/([A-Za-z0-9_-]+)/);
const token = tokenMatch ? tokenMatch[1] : '';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

let deskData = null;
let activeTab = 'receipt';
let historyMode = 'receipt';

function showView(id) {
  ['loadingView', 'errorView', 'pinView', 'deskView'].forEach(v => {
    $('#' + v).style.display = v === id ? (v === 'deskView' ? 'flex' : 'flex') : 'none';
  });
}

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

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function renderStamp(r) {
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

function fileToPayload(inputEl) {
  const file = inputEl.files?.[0];
  if (!file) return Promise.resolve(null);
  if (file.size > 25 * 1024 * 1024) return Promise.reject(new Error('파일 크기는 25MB 이하여야 합니다.'));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({
      filename: file.name,
      contentType: file.type || 'application/octet-stream',
      base64: String(reader.result).split(',')[1] || '',
    });
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function loadDesk() {
  if (!token) {
    $('#errorMsg').textContent = '올바른 접수·발송 링크 주소가 아닙니다.';
    return showView('errorView');
  }
  try {
    const res = await fetch(`/api/desk/${encodeURIComponent(token)}`);
    const data = await res.json();
    if (res.status === 401 && data.needsPin) {
      $('#pinTitle').textContent = data.title || '공문 접수·발송 포털';
      $('#pinError').textContent = '';
      return showView('pinView');
    }
    if (!res.ok) {
      $('#errorMsg').textContent = data.error || '링크를 열 수 없습니다.';
      return showView('errorView');
    }
    deskData = data;
    document.title = data.title || '공문 접수·발송 포털';
    initDeskUI();
    showView('deskView');
  } catch {
    $('#errorMsg').textContent = '서버에 연결하지 못했습니다. 관리 PC가 켜져 있는지 확인해 주세요.';
    showView('errorView');
  }
}

function initDeskUI() {
  const d = deskData;
  $('#deskTitle').textContent = d.title || '공문 접수 · 발송 포털';
  const meta = [];
  if (d.allowReceipt) meta.push('<span class="pill">접수 가능</span>');
  if (d.allowDispatch) meta.push('<span class="pill">발송 가능</span>');
  if (d.expiresAt) meta.push(`<span class="pill pill-warn">만료 ${formatDate(d.expiresAt)}</span>`);
  $('#deskMeta').innerHTML = meta.join('');

  const tabs = [];
  if (d.allowReceipt) tabs.push({ id: 'receipt', label: '공문 접수 등록' });
  if (d.allowDispatch) tabs.push({ id: 'dispatch', label: '공문 발송 등록' });
  if (d.allowViewHistory) tabs.push({ id: 'history', label: `대장 조회 (${d.receipts.length + d.dispatches.length})` });

  if (!tabs.some(t => t.id === activeTab)) activeTab = tabs[0]?.id || 'receipt';
  $('#deskTabs').innerHTML = tabs.map(t => `<button class="dtab ${activeTab === t.id ? 'active' : ''}" data-tab="${t.id}" type="button">${esc(t.label)}</button>`).join('');
  $('#deskTabs').querySelectorAll('.dtab').forEach(btn => {
    btn.addEventListener('click', () => { activeTab = btn.dataset.tab; renderTabState(); });
  });

  // 팀 드롭다운 & 기본값 채우기
  const teamOpts = `<option value="">처리과(팀) 선택…</option>` + (d.teams || []).map(t =>
    `<option value="${esc(t.id)}">${esc(t.name)}${t.leader ? ` (${esc(t.leader)})` : ''}</option>`
  ).join('');
  $('#rcTeam').innerHTML = teamOpts;
  $('#dpTeam').innerHTML = teamOpts;

  $('#rcNextBadge').textContent = `#${d.nextReceiptNumber}`;
  $('#rcNumber').value = String(d.nextReceiptNumber);
  $('#rcDateTime').value = nowLocal();
  $('#rcDirector').value = d.receiptDefaults?.directorDefault || '';
  $('#rcLine1').value = d.receiptDefaults?.line1 || '';
  $('#rcLine2').value = d.receiptDefaults?.line2 || '';
  if (!$('#rcReceiver').value && d.receiptDefaults?.defaultReceiver) {
    $('#rcReceiver').value = d.receiptDefaults.defaultReceiver;
  }

  $('#dpNextBadge').textContent = d.nextDispatch?.docNumber || '원주사 2026-001';
  $('#dpDocNumber').value = d.nextDispatch?.docNumber || '';
  $('#dpSentAt').value = nowLocal();
  $('#dpMethod').innerHTML = (d.methods || ['전자문서', '이메일', '우편', '팩스', '직접전달', '기타'])
    .map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');

  updateStampPreview();
  renderTabState();
  renderHistory();
}

function renderTabState() {
  $('#deskTabs').querySelectorAll('.dtab').forEach(b => b.classList.toggle('active', b.dataset.tab === activeTab));
  ['receipt', 'dispatch', 'history'].forEach(t => {
    $('#tab-' + t).style.display = t === activeTab ? 'flex' : 'none';
  });
}

function currentReceiptDraft() {
  const team = (deskData?.teams || []).find(t => t.id === $('#rcTeam').value);
  return {
    number: $('#rcNumber').value.trim(),
    receivedAt: $('#rcDateTime').value || nowLocal(),
    teamId: team?.id || '',
    teamName: team?.name || '',
    teamShort: team?.shortName || '',
    manager: $('#rcManager').value.trim(),
    director: $('#rcDirector').value.trim(),
    instruction: $('#rcInstruction').value.trim(),
    line1: $('#rcLine1').value.trim(),
    line2: $('#rcLine2').value.trim(),
    receiver: $('#rcReceiver').value.trim(),
  };
}

function updateStampPreview() {
  $('#rcStampPreview').innerHTML = renderStamp(currentReceiptDraft());
}

function renderHistory() {
  if (!deskData?.allowViewHistory) return;
  const q = $('#hSearch').value.trim().toLowerCase();
  const wrap = $('#historyTableWrap');
  $('#hTabRc').classList.toggle('active', historyMode === 'receipt');
  $('#hTabDp').classList.toggle('active', historyMode === 'dispatch');

  if (historyMode === 'receipt') {
    const items = (deskData.receipts || []).filter(r => !q || `${r.receipt.number} ${r.subject} ${r.fromName} ${r.receipt.teamName} ${r.receipt.manager} ${r.receipt.receiver}`.toLowerCase().includes(q));
    if (!items.length) { wrap.innerHTML = `<p style="text-align:center;color:var(--faint);padding:20px;">접수 내역이 없습니다.</p>`; return; }
    wrap.innerHTML = `<table class="ledger-table">
      <thead><tr><th>번호</th><th>일시</th><th>처리과</th><th>담당자</th><th>접수자</th><th>제목</th><th>첨부</th></tr></thead>
      <tbody>${items.map(item => `<tr>
        <td class="num-cell">#${esc(item.receipt.number)}</td>
        <td style="white-space:nowrap;">${esc(String(item.receipt.receivedAt || '').replace('T', ' '))}</td>
        <td style="white-space:nowrap;">${esc(item.receipt.teamName || '-')}</td>
        <td style="white-space:nowrap;">${esc(item.receipt.manager || '-')}</td>
        <td style="white-space:nowrap;">${esc(item.receipt.receiver || '-')}</td>
        <td>${esc(item.subject)}</td>
        <td>${item.attachment ? `<a class="btn btn-sm btn-soft" href="/api/desk/${encodeURIComponent(token)}/files/${item.attachment.id}">파일</a>` : '-'}</td>
      </tr>`).join('')}</tbody>
    </table>`;
  } else {
    const items = (deskData.dispatches || []).filter(d => !q || `${d.docNumber} ${d.target} ${d.title} ${d.method} ${d.teamName} ${d.manager} ${d.sender}`.toLowerCase().includes(q));
    if (!items.length) { wrap.innerHTML = `<p style="text-align:center;color:var(--faint);padding:20px;">발송 내역이 없습니다.</p>`; return; }
    wrap.innerHTML = `<table class="ledger-table">
      <thead><tr><th>발송번호</th><th>발송일시</th><th>발송처</th><th>제목</th><th>발송방법</th><th>담당</th><th>첨부</th></tr></thead>
      <tbody>${items.map(d => `<tr>
        <td class="num-cell">${esc(d.docNumber)}</td>
        <td style="white-space:nowrap;">${esc(String(d.sentAt || '').replace('T', ' '))}</td>
        <td>${esc(d.target)}</td>
        <td>${esc(d.title)}</td>
        <td style="white-space:nowrap;">${esc(d.method)}</td>
        <td style="white-space:nowrap;">${esc([d.teamName, d.manager].filter(Boolean).join(' · ') || '-')}</td>
        <td>${d.attachment ? `<a class="btn btn-sm btn-soft" href="/api/desk/${encodeURIComponent(token)}/files/${d.attachment.id}">파일</a>` : '-'}</td>
      </tr>`).join('')}</tbody>
    </table>`;
  }
}

$('#pinForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('#pinError').textContent = '';
  const res = await fetch(`/api/desk/${encodeURIComponent(token)}/unlock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin: $('#pinInput').value.trim() }),
  });
  const data = await res.json();
  if (!res.ok) { $('#pinError').textContent = data.error || '비밀번호가 일치하지 않습니다.'; return; }
  $('#pinInput').value = '';
  await loadDesk();
});

$('#rcTeam').addEventListener('change', e => {
  const team = (deskData?.teams || []).find(t => t.id === e.target.value);
  $('#rcManager').value = team?.leader || '';
  updateStampPreview();
});
$('#dpTeam').addEventListener('change', e => {
  const team = (deskData?.teams || []).find(t => t.id === e.target.value);
  $('#dpManager').value = team?.leader || '';
});
['#rcNumber', '#rcDateTime', '#rcManager', '#rcDirector', '#rcInstruction', '#rcLine1', '#rcLine2', '#rcReceiver'].forEach(sel => {
  $(sel).addEventListener('input', updateStampPreview);
});

$('#rcForm').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = $('#btnRcSubmit');
  btn.disabled = true;
  try {
    const file = await fileToPayload($('#rcFile'));
    const draft = currentReceiptDraft();
    const res = await fetch(`/api/desk/${encodeURIComponent(token)}/receipt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...draft,
        subject: $('#rcSubject').value.trim(),
        fromName: $('#rcFrom').value.trim(),
        file,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '접수 등록 실패');
    $('#rcResult').innerHTML = `<strong>접수 완료!</strong> 접수번호 <strong>#${esc(data.item.receipt.number)}</strong> · ${esc(data.item.subject)} (${esc(data.item.receipt.receivedAt.replace('T', ' '))})`;
    $('#rcResult').style.display = 'block';
    $('#rcSubject').value = '';
    $('#rcFrom').value = '';
    $('#rcFile').value = '';
    toast(`공문 #${data.item.receipt.number} 접수 완료`);
    await loadDesk();
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
  }
});

$('#dpForm').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = $('#btnDpSubmit');
  btn.disabled = true;
  try {
    const file = await fileToPayload($('#dpFile'));
    const team = (deskData?.teams || []).find(t => t.id === $('#dpTeam').value);
    const res = await fetch(`/api/desk/${encodeURIComponent(token)}/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        docNumber: $('#dpDocNumber').value.trim(),
        sentAt: $('#dpSentAt').value || nowLocal(),
        target: $('#dpTarget').value.trim(),
        title: $('#dpTitle').value.trim(),
        method: $('#dpMethod').value,
        teamId: team?.id || '',
        teamName: team?.name || '',
        manager: $('#dpManager').value.trim(),
        sender: $('#dpSender').value.trim(),
        note: $('#dpNote').value.trim(),
        file,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '발송 등록 실패');
    $('#dpResult').innerHTML = `<strong>발송 등록 완료!</strong> 문서번호 <strong>${esc(data.item.docNumber)}</strong> · ${esc(data.item.target)} · ${esc(data.item.title)} (${esc(data.item.method)})`;
    $('#dpResult').style.display = 'block';
    $('#dpTarget').value = '';
    $('#dpTitle').value = '';
    $('#dpNote').value = '';
    $('#dpFile').value = '';
    toast(`${data.item.docNumber} 발송 등록 완료`);
    await loadDesk();
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
  }
});

$('#hTabRc').addEventListener('click', () => { historyMode = 'receipt'; renderHistory(); });
$('#hTabDp').addEventListener('click', () => { historyMode = 'dispatch'; renderHistory(); });
$('#hSearch').addEventListener('input', renderHistory);

loadDesk();
