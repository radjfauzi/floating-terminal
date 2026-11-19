'use strict';

const {
  app, BrowserWindow, globalShortcut, ipcMain, Tray, Menu,
  nativeImage, clipboard, shell, screen,
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const pty = require('@lydell/node-pty');

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
const CONFIG_PATH = path.join(app.getPath('userData'), 'config.json');

const DEFAULTS = {
  shortcut: 'CommandOrControl+Shift+Space', // global show/hide
  hideFromCapture: true,                    // excluded from screen share / screenshots
  alwaysOnTop: true,
  skipTaskbar: true,                        // no taskbar button / Alt+Tab entry
  opacity: 0.95,
  shell: 'powershell.exe',
  shellArgs: ['-NoLogo'],
  startupCommand: 'claude',                 // run on start; empty string = plain shell
  cwd: os.homedir(),
  fontFamily: "'Cascadia Mono', 'Cascadia Code', Consolas, monospace",
  fontSize: 14,
  monochrome: true,                         // plain white text: programs are told not to use colour
  startWithWindows: false,                  // launch at Windows sign-in
};

function loadConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return { ...DEFAULTS, ...raw };
  } catch {
    return { ...DEFAULTS };
  }
}

function saveConfig() {
  try {
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
  } catch (err) {
    console.error('Failed to save config:', err);
  }
}

let config = loadConfig();
if (!fs.existsSync(CONFIG_PATH)) saveConfig();

// ---------------------------------------------------------------------------
// Single instance: launching again just toggles the existing window
// ---------------------------------------------------------------------------
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let win = null;
let tray = null;
let term = null;
let quitting = false;

app.on('second-instance', () => showWindow());

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------
// Docked to the right edge of the primary display, tall and narrow, sitting
// just above the taskbar. The app always starts here.
function defaultBounds() {
  const { workArea } = screen.getPrimaryDisplay();
  const margin = 8;
  const width = Math.max(420, Math.round(workArea.width * 0.29));
  const height = Math.max(360, Math.round(workArea.height * 0.68));
  return {
    width,
    height,
    x: Math.round(workArea.x + workArea.width - width - margin),
    y: Math.round(workArea.y + workArea.height - height - margin),
  };
}

function applyCaptureProtection() {
  const on = !!config.hideFromCapture;
  if (win) win.setContentProtection(on);
}

function createWindow() {
  const bounds = defaultBounds();

  win = new BrowserWindow({
    ...bounds,
    minWidth: 320,
    minHeight: 160,
    frame: false,
    show: false,
    backgroundColor: '#1a1a1a',
    alwaysOnTop: config.alwaysOnTop,
    skipTaskbar: config.skipTaskbar,
    title: 'Floating Terminal',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Must be applied before the window is first shown.
  applyCaptureProtection();
  if (config.alwaysOnTop) win.setAlwaysOnTop(true, 'screen-saver');
  win.setOpacity(config.opacity);

  win.loadFile(path.join(__dirname, 'index.html'));

  win.once('ready-to-show', () => {
    applyCaptureProtection();
    win.show();
    win.focus();
  });

  // Closing the window just hides it; quit from the tray or the × button.
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      hideWindow();
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

// ---------------------------------------------------------------------------
// Show / hide with a short fade. Time-based so timer jitter doesn't stutter.
// ---------------------------------------------------------------------------
const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

function tween(ms, ease, onFrame, done) {
  const t0 = Date.now();
  const h = setInterval(() => {
    const p = Math.min(1, (Date.now() - t0) / ms);
    onFrame(ease(p));
    if (p >= 1) {
      clearInterval(h);
      if (done) done();
    }
  }, 8);
  return { stop: () => clearInterval(h) };
}

let winFade = null;
function stopWinFade() {
  if (winFade) winFade.stop();
  winFade = null;
}

function showWindow() {
  if (!win) return;
  applyCaptureProtection(); // re-assert in case Windows reset the affinity
  stopWinFade();
  const fadeIn = !win.isVisible() || win.getOpacity() < config.opacity;
  if (!win.isVisible()) win.setOpacity(0);
  win.show();
  win.focus();
  win.webContents.send('focus-terminal');
  if (fadeIn) {
    const from = win.getOpacity();
    const to = config.opacity;
    winFade = tween(170, easeOutCubic, (t) => win.setOpacity(from + (to - from) * t),
      () => { winFade = null; });
  }
}

function hideWindow() {
  if (!win) return;
  stopWinFade();
  if (!win.isVisible()) return;
  const from = win.getOpacity();
  winFade = tween(140, easeOutCubic, (t) => win.setOpacity(from * (1 - t)), () => {
    winFade = null;
    win.hide();
    win.setOpacity(config.opacity);
  });
}

function toggleWindow() {
  if (!win) return;
  if (win.isVisible() && win.isFocused() && !winFade) hideWindow();
  else showWindow();
}

function setOpacity(value) {
  config.opacity = Math.min(1, Math.max(0.3, Math.round(value * 100) / 100));
  if (win) win.setOpacity(config.opacity);
  saveConfig();
  sendState();
}

function sendState() {
  if (!win) return;
  win.webContents.send('state', {
    opacity: config.opacity,
    hideFromCapture: config.hideFromCapture,
    alwaysOnTop: config.alwaysOnTop,
    shortcut: config.shortcut,
  });
}

// ---------------------------------------------------------------------------
// PTY
// ---------------------------------------------------------------------------
function spawnShell(cols, rows, runStartup) {
  killShell();

  const args = [...config.shellArgs];
  const isPowerShell = /(^|[\\/])(powershell|pwsh)(\.exe)?$/i.test(config.shell);
  if (runStartup && config.startupCommand) {
    if (isPowerShell) args.push('-NoExit', '-Command', config.startupCommand);
    else args.push('/K', config.startupCommand); // cmd.exe
  }

  const cwd = fs.existsSync(config.cwd) ? config.cwd : os.homedir();

  term = pty.spawn(config.shell, args, {
    name: 'xterm-256color',
    cols: cols || 100,
    rows: rows || 30,
    cwd,
    env: shellEnv(),
  });

  const current = term;
  current.onData((data) => {
    if (win && !win.isDestroyed()) win.webContents.send('pty:data', data);
  });
  current.onExit(({ exitCode }) => {
    if (term !== current) return;
    term = null;
    if (win && !win.isDestroyed()) win.webContents.send('pty:exit', exitCode);
  });
}

// Claude Code sends 24-bit colours, which a terminal theme cannot remap, so
// monochrome asks programs not to colour at all: NO_COLOR (no-color.org, the
// widest-supported convention) plus FORCE_COLOR=0 for chalk / supports-color
// CLIs. Both are set or cleared explicitly so the result never depends on what
// the launching process happened to have in its environment.
function shellEnv() {
  const env = { ...process.env, TERM_PROGRAM: 'floating-terminal' };
  if (config.monochrome) {
    env.NO_COLOR = '1';
    env.FORCE_COLOR = '0';
    delete env.COLORTERM;
  } else {
    delete env.NO_COLOR;
    delete env.FORCE_COLOR;
    env.COLORTERM = 'truecolor';
  }
  return env;
}

function killShell() {
  if (!term) return;
  const old = term;
  term = null;
  try { old.kill(); } catch { /* already gone */ }
}

ipcMain.on('pty:start', (_e, { cols, rows, runStartup }) => spawnShell(cols, rows, runStartup !== false));
ipcMain.on('pty:input', (_e, data) => { if (term) term.write(data); });
ipcMain.on('pty:resize', (_e, { cols, rows }) => {
  if (term && cols > 0 && rows > 0) {
    try { term.resize(cols, rows); } catch { /* ignore */ }
  }
});

ipcMain.on('clipboard:write', (_e, text) => clipboard.writeText(text));
ipcMain.handle('clipboard:read', () => clipboard.readText());
ipcMain.on('open-external', (_e, url) => {
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
});

ipcMain.handle('get-config', () => ({
  fontFamily: config.fontFamily,
  fontSize: config.fontSize,
  monochrome: config.monochrome,
}));
ipcMain.on('get-state', () => sendState());
ipcMain.on('win:hide', () => hideWindow());
ipcMain.on('win:quit', () => quitApp());
ipcMain.on('win:opacity', (_e, delta) => setOpacity(config.opacity + delta));
ipcMain.on('win:toggle-capture', () => toggleCapture());
ipcMain.on('win:toggle-top', () => toggleAlwaysOnTop());

function toggleCapture() {
  config.hideFromCapture = !config.hideFromCapture;
  applyCaptureProtection();
  saveConfig();
  sendState();
  buildTrayMenu();
}

// Registers (or removes) the Windows sign-in entry. The installed app
// registers its own exe; an unpacked run (npm start / launch.vbs) registers
// electron.exe with the project folder so it also starts the app.
function applyLoginItem() {
  const opts = { openAtLogin: !!config.startWithWindows };
  if (!app.isPackaged) {
    opts.path = process.execPath;
    opts.args = [app.getAppPath()];
  }
  app.setLoginItemSettings(opts);
}

function toggleStartWithWindows() {
  config.startWithWindows = !config.startWithWindows;
  applyLoginItem();
  saveConfig();
  buildTrayMenu();
}

// Colour is fixed when the shell starts (it comes from the environment), so
// switching mode restarts the terminal session in the renderer.
function toggleMonochrome() {
  config.monochrome = !config.monochrome;
  saveConfig();
  buildTrayMenu();
  if (win && !win.isDestroyed()) {
    win.webContents.send('restart-shell', { monochrome: config.monochrome });
    showWindow();
  }
}

function toggleAlwaysOnTop() {
  config.alwaysOnTop = !config.alwaysOnTop;
  if (win) win.setAlwaysOnTop(config.alwaysOnTop, 'screen-saver');
  saveConfig();
  sendState();
  buildTrayMenu();
}

// ---------------------------------------------------------------------------
// Tray
// ---------------------------------------------------------------------------
function makeTrayIcon() {
  // 16x16 BGRA bitmap: rounded orange square with a light ">" prompt.
  const size = 16;
  const buf = Buffer.alloc(size * size * 4);
  const prompt = new Set(['4,5', '5,6', '6,7', '7,8', '6,9', '5,10', '4,11',
    '5,5', '6,6', '7,7', '8,8', '7,9', '6,10', '5,11']);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const corner = (x < 2 || x > 13) && (y < 2 || y > 13) &&
        Math.hypot(x < 2 ? 2 - x : x - 13, y < 2 ? 2 - y : y - 13) > 2;
      if (corner) continue; // transparent
      let [r, g, b] = [0xd9, 0x77, 0x57];
      if (prompt.has(`${x},${y}`) || (y === 11 && x >= 9 && x <= 12)) [r, g, b] = [0xff, 0xf6, 0xee];
      buf[i] = b; buf[i + 1] = g; buf[i + 2] = r; buf[i + 3] = 0xff;
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function buildTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Show / Hide   (${config.shortcut.replace(/CommandOrControl|CmdOrCtrl/g, 'Ctrl')})`, click: toggleWindow },
    { label: 'Hotkeys…   (F1)', click: () => { showWindow(); win.webContents.send('show-help'); } },
    { type: 'separator' },
    { label: 'Hidden from screen share', type: 'checkbox', checked: config.hideFromCapture, click: toggleCapture },
    { label: 'Always on top', type: 'checkbox', checked: config.alwaysOnTop, click: toggleAlwaysOnTop },
    { label: 'Monochrome (restarts terminal)', type: 'checkbox', checked: config.monochrome, click: toggleMonochrome },
    { label: 'Start with Windows', type: 'checkbox', checked: config.startWithWindows, click: toggleStartWithWindows },
    { label: 'Reset window position', click: () => { if (win) { win.setBounds(defaultBounds()); showWindow(); } } },
    { label: 'Open config file', click: () => shell.openPath(CONFIG_PATH) },
    { type: 'separator' },
    { label: 'Quit', click: quitApp },
  ]));
}

function createTray() {
  tray = new Tray(makeTrayIcon());
  tray.setToolTip('Floating Terminal');
  tray.on('click', toggleWindow);
  buildTrayMenu();
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------
function quitApp() {
  quitting = true;
  killShell();
  app.quit();
}

app.whenReady().then(() => {
  createWindow();
  createTray();
  applyLoginItem(); // keep the sign-in entry in sync with config.json

  const ok = globalShortcut.register(config.shortcut, toggleWindow);
  if (!ok) console.error(`Could not register global shortcut ${config.shortcut} (already in use?)`);
});

app.on('before-quit', () => { quitting = true; killShell(); });
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => { /* keep running in tray */ });
