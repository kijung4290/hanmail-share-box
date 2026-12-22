const { app, BrowserWindow, Menu, Tray, clipboard, dialog, nativeImage, safeStorage, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const APP_NAME = '일잘랩 공문우체국';
const PORT = Number(process.env.HANMAIL_SHARE_PORT || 8799);
const LOCAL_URL = `http://127.0.0.1:${PORT}`;
const APP_ROOT = path.resolve(__dirname, '..');

let mainWindow = null;
let tray = null;
let isQuitting = false;
let shownTrayNotice = false;
let serverHandle = null;

// 단일 인스턴스 보장 (중복 실행 방지)
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

app.setAppUserModelId('kr.iljallab.GongmunPostOffice');

const userDataDir = path.join(app.getPath('appData'), 'IljallabGongmunPostOffice');
app.setPath('userData', userDataDir);
const dataDir = path.join(userDataDir, 'data');
fs.mkdirSync(dataDir, { recursive: true });

// 기존 Node 설치본(%LOCALAPPDATA%\HanmailShareBox\data)에서 최초 1회 자동 데이터 이전
function migrateLegacyDataIfNeeded() {
  try {
    const marker = path.join(dataDir, '.migrated-from-legacy');
    const legacyDir = path.join(process.env.LOCALAPPDATA || '', 'HanmailShareBox', 'data');
    if (fs.existsSync(marker) || !legacyDir || !fs.existsSync(legacyDir)) return;
    const hasOwnMails = fs.existsSync(path.join(dataDir, 'mails.json'));
    const hasOwnConfig = fs.existsSync(path.join(dataDir, 'config.json'));
    if (hasOwnMails || hasOwnConfig) return;
    fs.cpSync(legacyDir, dataDir, { recursive: true, force: false });
    fs.writeFileSync(marker, new Date().toISOString(), 'utf8');
  } catch {
    // 이전 실패가 앱 시작을 막지 않도록 무시
  }
}

function getIconPath() {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'icon.ico') : null,
    process.resourcesPath ? path.join(process.resourcesPath, 'icon.png') : null,
    path.join(APP_ROOT, 'build', 'icon.ico'),
    path.join(APP_ROOT, 'build', 'icon.png'),
  ].filter(Boolean);
  return candidates.find(p => fs.existsSync(p)) || path.join(APP_ROOT, 'build', 'icon.png');
}

function logUpdate(msg) {
  try {
    fs.appendFileSync(path.join(userDataDir, 'updates.log'), `${new Date().toISOString()} ${msg}\n`, 'utf8');
  } catch { /* ignore */ }
}

function setupAutoUpdater() {
  if (!app.isPackaged) return null;
  let autoUpdater;
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch (err) {
    logUpdate(`updater load failed: ${err.message}`);
    return null;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => logUpdate('checking'));
  autoUpdater.on('update-available', info => logUpdate(`available ${info?.version}`));
  autoUpdater.on('update-not-available', info => logUpdate(`latest ${info?.version}`));
  autoUpdater.on('error', err => logUpdate(`error ${err?.message || err}`));
  autoUpdater.on('update-downloaded', info => {
    logUpdate(`downloaded ${info?.version}`);
    if (tray) {
      tray.displayBalloon({
        title: APP_NAME,
        content: `새 버전(v${info?.version})을 내려받았습니다. 앱을 종료하면 자동 설치됩니다.`,
      });
    }
  });
  setTimeout(() => { autoUpdater.checkForUpdates().catch(() => {}); }, 10_000).unref?.();
  setInterval(() => { autoUpdater.checkForUpdates().catch(() => {}); }, 4 * 3600_000).unref?.();
  return autoUpdater;
}

function createWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 620,
    title: APP_NAME,
    icon: getIconPath(),
    autoHideMenuBar: true,
    backgroundColor: '#eceef2',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // 외부 링크(target="_blank", Tailscale 외부 주소 등)는 시스템 기본 브라우저에서 열기
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      if (url.startsWith(LOCAL_URL)) return { action: 'allow' };
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'deny' };
  });

  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      mainWindow.hide();
      if (tray && !shownTrayNotice) {
        shownTrayNotice = true;
        tray.displayBalloon({
          title: APP_NAME,
          content: '트레이에서 계속 실행 중입니다. 외부 링크와 한메일 자동 수집이 유지됩니다.',
        });
      }
    }
  });

  mainWindow.loadURL(LOCAL_URL);
}

async function copyPortalUrl() {
  try {
    const res = await fetch(`${LOCAL_URL}/api/admin/bootstrap`);
    const data = await res.json();
    const url = data?.portalUrls?.externalUrl || `${LOCAL_URL}/portal`;
    clipboard.writeText(url);
    tray?.displayBalloon({ title: APP_NAME, content: `전자결재 포털 주소를 복사했습니다:\n${url}` });
  } catch {
    clipboard.writeText(`${LOCAL_URL}/portal`);
  }
}

function buildTray(autoUpdater) {
  const icon = nativeImage.createFromPath(getIconPath());
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
  tray.setToolTip(`${APP_NAME} (로컬 서버 실행 중)`);

  const rebuildMenu = () => {
    const login = app.getLoginItemSettings();
    const menu = Menu.buildFromTemplate([
      { label: `${APP_NAME} 열기`, click: () => createWindow() },
      { label: '전자결재 포털 링크 복사', click: () => copyPortalUrl() },
      { label: '데이터 폴더 열기', click: () => shell.openPath(dataDir) },
      { type: 'separator' },
      {
        label: '윈도우 시작 시 자동 실행',
        type: 'checkbox',
        checked: Boolean(login.openAtLogin),
        click: (item) => {
          app.setLoginItemSettings({ openAtLogin: item.checked });
          rebuildMenu();
        },
      },
      ...(autoUpdater ? [{
        label: '업데이트 확인',
        click: async () => {
          try {
            const res = await autoUpdater.checkForUpdates();
            const v = res?.updateInfo?.version;
            dialog.showMessageBox({
              type: 'info',
              title: APP_NAME,
              message: v && v !== app.getVersion()
                ? `새 버전(v${v})을 내려받는 중입니다. 종료 시 자동 설치됩니다.`
                : `최신 버전을 사용 중입니다. (v${app.getVersion()})`,
            });
          } catch (err) {
            dialog.showMessageBox({ type: 'warning', title: APP_NAME, message: `업데이트 확인 실패: ${err.message}` });
          }
        },
      }] : []),
      { type: 'separator' },
      {
        label: '완전 종료',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);
    tray.setContextMenu(menu);
  };

  rebuildMenu();
  tray.on('click', () => createWindow());
  tray.on('double-click', () => createWindow());
}

app.on('second-instance', () => {
  createWindow();
});

app.whenReady().then(async () => {
  migrateLegacyDataIfNeeded();
  process.env.HANMAIL_SHARE_DATA = dataDir;
  process.env.HANMAIL_SHARE_PORT = String(PORT);

  try {
    // server.mjs를 불러오는 순간 설정을 읽으므로 그 전에 암호화를 연결한다
    if (safeStorage.isEncryptionAvailable()) {
      const { setSecretCodec } = await import(pathToFileURL(path.join(APP_ROOT, 'lib', 'secret.mjs')).href);
      setSecretCodec({
        encrypt: text => safeStorage.encryptString(text).toString('base64'),
        decrypt: data => safeStorage.decryptString(Buffer.from(data, 'base64')),
      });
    }
    const serverMod = await import(pathToFileURL(path.join(APP_ROOT, 'server.mjs')).href);
    serverHandle = await serverMod.startServer({ port: PORT, dataDir });
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      // 이미 포트 8799에 서버가 떠 있으면 경고 대신 기존 서버 화면을 열어줌
      logUpdate(`port ${PORT} already in use, opening existing server`);
    } else {
      dialog.showErrorBox(APP_NAME, `서버 시작에 실패했습니다.\n${err.message}`);
      app.quit();
      return;
    }
  }

  const autoUpdater = setupAutoUpdater();
  buildTray(autoUpdater);
  createWindow();
});

app.on('window-all-closed', () => {
  // 트레이 상주 유지 (완전 종료 메뉴에서만 종료)
});

app.on('before-quit', () => {
  isQuitting = true;
  try { serverHandle?.close(); } catch { /* ignore */ }
});
