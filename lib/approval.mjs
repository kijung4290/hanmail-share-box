import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readJson, writeJsonAtomic } from './store.mjs';

export const ROLES = [
  { id: 'admin', label: '관리자(회계·총괄)' },
  { id: 'director', label: '관장' },
  { id: 'manager2', label: '부장' },
  { id: 'manager1', label: '과장' },
  { id: 'team_lead', label: '팀장' },
  { id: 'staff', label: '직원' },
];

export const ROLE_LABEL_MAP = Object.fromEntries(ROLES.map(r => [r.id, r.label]));

export function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 64).toString('hex');
}

export function verifyPassword(password, user) {
  if (!user?.passwordHash || !user?.salt) return false;
  const a = Buffer.from(hashPassword(password, user.salt), 'hex');
  const b = Buffer.from(user.passwordHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function createApprovalManager(dataDir) {
  const usersFile = path.join(dataDir, 'users.json');
  const sessionsFile = path.join(dataDir, 'portal-sessions.json');
  fs.mkdirSync(dataDir, { recursive: true });

  const loginFailures = new Map();

  function loadUsers() {
    return readJson(usersFile, []);
  }

  function saveUsers(users) {
    writeJsonAtomic(usersFile, users);
  }

  function toPublicUser(u) {
    if (!u) return null;
    const { salt, passwordHash, ...rest } = u;
    return {
      ...rest,
      roleLabel: ROLE_LABEL_MAP[u.role] || u.role,
    };
  }

  function listUsers() {
    return loadUsers().map(toPublicUser);
  }

  function getUserById(id) {
    return loadUsers().find(u => u.id === id) || null;
  }

  function getUserByUsername(username) {
    const target = String(username || '').trim().toLowerCase();
    return loadUsers().find(u => String(u.username || '').toLowerCase() === target) || null;
  }

  function createUser({ username, password, displayName, role = 'team_lead', teamId = '', teamName = '', title = '', viewAll = false }) {
    const cleanUsername = String(username || '').trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(cleanUsername)) {
      throw new Error('아이디는 영문 소문자·숫자·점(.)·밑줄(_)·하이픈(-) 3~32자로 입력해 주세요.');
    }
    const cleanPass = String(password || '');
    if (cleanPass.length < 6) {
      throw new Error('비밀번호는 6자 이상으로 설정해 주세요.');
    }
    if (!ROLE_LABEL_MAP[role]) {
      throw new Error('올바른 역할을 선택해 주세요.');
    }
    const users = loadUsers();
    if (users.some(u => u.username.toLowerCase() === cleanUsername)) {
      throw new Error('이미 사용 중인 아이디입니다.');
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const user = {
      id: `u_${crypto.randomBytes(6).toString('hex')}`,
      username: cleanUsername,
      displayName: String(displayName || cleanUsername).trim().slice(0, 30),
      role,
      teamId: String(teamId || '').trim().slice(0, 32),
      teamName: String(teamName || '').trim().slice(0, 30),
      title: String(title || ROLE_LABEL_MAP[role] || '').trim().slice(0, 24),
      viewAll: Boolean(viewAll || role === 'admin'),
      active: true,
      salt,
      passwordHash: hashPassword(cleanPass, salt),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    users.push(user);
    saveUsers(users);
    return toPublicUser(user);
  }

  function updateUser(id, patch = {}) {
    const users = loadUsers();
    const idx = users.findIndex(u => u.id === id);
    if (idx < 0) return null;
    const prev = users[idx];
    const next = { ...prev, updatedAt: new Date().toISOString() };
    if (typeof patch.displayName === 'string' && patch.displayName.trim()) {
      next.displayName = patch.displayName.trim().slice(0, 30);
    }
    if (patch.role && ROLE_LABEL_MAP[patch.role]) next.role = patch.role;
    if (patch.teamId !== undefined) next.teamId = String(patch.teamId || '').trim().slice(0, 32);
    if (patch.teamName !== undefined) next.teamName = String(patch.teamName || '').trim().slice(0, 30);
    if (patch.title !== undefined) next.title = String(patch.title || '').trim().slice(0, 24);
    if (typeof patch.viewAll === 'boolean') next.viewAll = patch.viewAll;
    if (typeof patch.active === 'boolean') next.active = patch.active;
    if (typeof patch.password === 'string' && patch.password !== '') {
      if (patch.password.length < 6) throw new Error('비밀번호는 6자 이상으로 설정해 주세요.');
      next.salt = crypto.randomBytes(16).toString('hex');
      next.passwordHash = hashPassword(patch.password, next.salt);
      // 비밀번호 변경 시 기존 세션 종료
      const sessions = readJson(sessionsFile, {});
      for (const [sid, rec] of Object.entries(sessions)) {
        if (rec.userId === id) delete sessions[sid];
      }
      writeJsonAtomic(sessionsFile, sessions);
    }
    users[idx] = next;
    saveUsers(users);
    return toPublicUser(next);
  }

  function deleteUser(id) {
    const users = loadUsers();
    const next = users.filter(u => u.id !== id);
    if (next.length === users.length) return false;
    saveUsers(next);
    const sessions = readJson(sessionsFile, {});
    for (const [sid, rec] of Object.entries(sessions)) {
      if (rec.userId === id) delete sessions[sid];
    }
    writeJsonAtomic(sessionsFile, sessions);
    return true;
  }

  function authenticate(username, password, ip = 'unknown') {
    const key = `${String(username || '').trim().toLowerCase()}|${ip}`;
    const fail = loginFailures.get(key) || { count: 0, until: 0 };
    if (Date.now() < fail.until) {
      const remain = Math.ceil((fail.until - Date.now()) / 1000);
      return { ok: false, status: 429, error: `로그인 시도가 너무 많습니다. ${remain}초 후 다시 시도해 주세요.` };
    }
    const user = getUserByUsername(username);
    if (!user || !user.active || !verifyPassword(password, user)) {
      fail.count += 1;
      if (fail.count >= 5) {
        fail.until = Date.now() + 60_000;
        fail.count = 0;
      }
      loginFailures.set(key, fail);
      return { ok: false, status: 401, error: '아이디 또는 비밀번호가 일치하지 않습니다.' };
    }
    loginFailures.delete(key);
    const sid = crypto.randomBytes(24).toString('hex');
    const sessions = readJson(sessionsFile, {});
    const now = Date.now();
    for (const [k, v] of Object.entries(sessions)) {
      if (v.exp <= now) delete sessions[k];
    }
    sessions[sid] = { userId: user.id, exp: now + 12 * 3600_000 };
    writeJsonAtomic(sessionsFile, sessions);
    return { ok: true, sid, user: toPublicUser(user) };
  }

  function getSessionUser(sid) {
    if (!sid || !/^[a-f0-9]{48}$/.test(sid)) return null;
    const sessions = readJson(sessionsFile, {});
    const rec = sessions[sid];
    if (!rec || rec.exp <= Date.now()) return null;
    const user = getUserById(rec.userId);
    if (!user || !user.active) return null;
    return toPublicUser(user);
  }

  function destroySession(sid) {
    if (!sid) return;
    const sessions = readJson(sessionsFile, {});
    if (sessions[sid]) {
      delete sessions[sid];
      writeJsonAtomic(sessionsFile, sessions);
    }
  }

  // ── 권한 체크 ──
  function isUserInApproval(user, receipt) {
    const steps = receipt?.approval?.steps || [];
    return steps.some(s => s.approverId === user.id);
  }

  function isUserCurrentApprover(user, receipt) {
    const app = receipt?.approval;
    if (!app || app.status !== 'in_progress') return false;
    const step = app.steps?.[app.currentStep];
    if (!step || step.status !== 'pending') return false;
    return step.approverId === user.id;
  }

  function isSameTeam(user, teamId, teamName) {
    if (!user.teamId && !user.teamName) return false;
    if (user.teamId && teamId && user.teamId === teamId) return true;
    if (user.teamName && teamName && user.teamName === teamName) return true;
    return false;
  }

  function canViewReceipt(user, receipt) {
    if (!user) return false;
    if (user.role === 'admin' || user.viewAll) return true;
    if (isUserInApproval(user, receipt)) return true;
    if (isSameTeam(user, receipt?.teamId, receipt?.teamName)) return true;
    return false;
  }

  function canViewDispatch(user, dispatch) {
    if (!user) return false;
    if (user.role === 'admin' || user.viewAll) return true;
    if (['director', 'manager2', 'manager1'].includes(user.role)) return true;
    return isSameTeam(user, dispatch?.teamId, dispatch?.teamName);
  }

  function buildApprovalState(stepsInput = [], actorName = '관리자') {
    const users = loadUsers();
    const cleaned = [];
    for (let i = 0; i < stepsInput.length; i++) {
      const s = stepsInput[i];
      const u = users.find(x => x.id === s.approverId && x.active);
      if (!u) continue;
      cleaned.push({
        id: `st_${i + 1}_${crypto.randomBytes(3).toString('hex')}`,
        slot: String(s.slot || 'line').slice(0, 20), // 'director' | 'line1' | 'line2' | 'line3' | 'manager'
        label: String(s.label || u.title || ROLE_LABEL_MAP[u.role] || '결재').trim().slice(0, 20),
        approverId: u.id,
        approverName: u.displayName,
        approverTitle: u.title || ROLE_LABEL_MAP[u.role] || '',
        status: 'pending',
        comment: '',
        decidedAt: null,
      });
    }
    if (!cleaned.length) {
      throw new Error('결재선에 유효한 계정을 1명 이상 지정해 주세요.');
    }
    const now = new Date().toISOString();
    return {
      status: 'in_progress',
      currentStep: 0,
      steps: cleaned,
      history: [
        { at: now, actorName, action: 'submitted', stepLabel: cleaned[0].label, comment: '결재 상신' },
      ],
      updatedAt: now,
    };
  }

  function applyDecision(receipt, user, decision, comment = '') {
    if (!isUserCurrentApprover(user, receipt)) {
      throw new Error('현재 차례의 결재자만 승인 또는 반려할 수 있습니다.');
    }
    const app = JSON.parse(JSON.stringify(receipt.approval));
    const step = app.steps[app.currentStep];
    const now = new Date().toISOString();
    const d = new Date(now);
    const pad = n => String(n).padStart(2, '0');
    const shortStamp = `${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
    const cleanComment = String(comment || '').trim().slice(0, 200);

    if (decision === 'reject') {
      if (!cleanComment) throw new Error('반려 사유를 입력해 주세요.');
      step.status = 'rejected';
      step.comment = cleanComment;
      step.decidedAt = now;
      app.status = 'rejected';
      app.history.push({ at: now, actorName: user.displayName, action: 'rejected', stepLabel: step.label, comment: cleanComment });
    } else if (decision === 'approve') {
      step.status = 'approved';
      step.comment = cleanComment;
      step.decidedAt = now;
      app.history.push({ at: now, actorName: user.displayName, action: 'approved', stepLabel: step.label, comment: cleanComment });
      if (app.currentStep + 1 < app.steps.length) {
        app.currentStep += 1;
      } else {
        app.status = 'approved';
      }
    } else {
      throw new Error('결재 처리 유형이 올바르지 않습니다. (approve / reject)');
    }
    app.updatedAt = now;

    // 도장 칸 자동 반영
    const updatedReceipt = { ...receipt, approval: app, updatedAt: now };
    const mark = decision === 'approve'
      ? `${step.approverTitle ? step.approverTitle + ' ' : ''}${step.approverName} ✓${shortStamp}`
      : `${step.approverName} (반려)`;
    if (step.slot === 'director') {
      updatedReceipt.director = mark;
      if (cleanComment) updatedReceipt.instruction = cleanComment;
    } else if (step.slot === 'line1') {
      updatedReceipt.line1 = mark;
    } else if (step.slot === 'line2') {
      updatedReceipt.line2 = mark;
    } else if (step.slot === 'line3') {
      updatedReceipt.line3 = mark;
    } else if (step.slot === 'manager') {
      updatedReceipt.manager = `${step.approverName}${decision === 'approve' ? ` ✓${shortStamp}` : ' (반려)'}`;
    }

    return updatedReceipt;
  }

  return {
    ROLES,
    listUsers,
    getUserById,
    createUser,
    updateUser,
    deleteUser,
    authenticate,
    getSessionUser,
    destroySession,
    isUserInApproval,
    isUserCurrentApprover,
    canViewReceipt,
    canViewDispatch,
    buildApprovalState,
    applyDecision,
  };
}
