/**
 * World Sim window (Electron main process), launched by `npm run dev` / ▶ in VS Code.
 *
 * In dev it opens the UI served by the Vite dev server (hot reload). Without the dev server
 * (`npm start` after `npm run build`) it serves the built UI in dist/ from a tiny local server.
 * A real http origin (not file://) is needed for module workers and IndexedDB.
 */
import { app, BrowserWindow, Menu, shell, screen, type MenuItemConstructorOptions } from 'electron';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';

/** Set by scripts/dev.mjs when running against the Vite dev server. */
const DEV_URL = process.env.WORLDSIM_DEV_URL || null;

// Optional: WORLDSIM_DEBUG_PORT=9334 lets Chrome DevTools / automation attach to the window.
if (process.env.WORLDSIM_DEBUG_PORT) app.commandLine.appendSwitch('remote-debugging-port', process.env.WORLDSIM_DEBUG_PORT);
// Optional: WORLDSIM_USER_DATA runs against another data folder (saved world, OSM cache), e.g. for testing.
if (process.env.WORLDSIM_USER_DATA) app.setPath('userData', process.env.WORLDSIM_USER_DATA);
// Optional: WORLDSIM_HIDDEN=1 runs without ever showing a window, taking focus or a Dock icon
// (for automated checks while someone else is using the machine).
const HIDDEN = process.env.WORLDSIM_HIDDEN === '1';

let mainWindow: BrowserWindow | null = null;
let staticUrl: Promise<string> | null = null;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
  '.bin': 'application/octet-stream',
};

/**
 * Serve dist/ (built mode only) at the dev server's address, so built and dev runs share one origin
 * and with it the saved world, layer choices and building corrections (browser storage is per origin).
 */
const PORT = 5183;
function serveDist(): Promise<string> {
  staticUrl ??= new Promise((resolve, reject) => {
    const root = path.join(app.getAppPath(), 'dist');
    if (!fs.existsSync(path.join(root, 'index.html'))) {
      reject(new Error('dist/ is missing: run `npm run build` first, or use `npm run dev`.'));
      return;
    }
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
      let file = path.normalize(path.join(root, urlPath));
      if (!file.startsWith(root)) {
        res.writeHead(403).end();
        return;
      }
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    const home = `http://localhost:${PORT}/`;
    server.once('error', async (err: NodeJS.ErrnoException) => {
      if (err.code !== 'EADDRINUSE') return reject(err);
      // The dev server already runs there: use it (same origin, same saved world).
      try {
        if ((await (await fetch(home)).text()).includes('<title>World Sim</title>')) return resolve(home);
      } catch {
        /* something else holds the port */
      }
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        resolve(`http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/`);
      });
    });
    server.listen(PORT, 'localhost', () => resolve(home));
  });
  return staticUrl;
}

// ── Window size/position memory ──────────────────────────────────────────
interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}
const stateFile = () => path.join(app.getPath('userData'), 'window-state.json');

function loadWindowState(): WindowState {
  const fallback: WindowState = { width: 1440, height: 900 };
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as WindowState;
    const visible = screen.getAllDisplays().some(({ workArea: a }) =>
      s.x != null && s.y != null && s.x < a.x + a.width && s.x + s.width > a.x && s.y < a.y + a.height && s.y + s.height > a.y,
    );
    return visible ? s : { ...fallback, width: s.width, height: s.height };
  } catch {
    return fallback;
  }
}

function saveWindowState(win: BrowserWindow) {
  try {
    fs.writeFileSync(stateFile(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }));
  } catch {
    /* non-critical */
  }
}

function buildMenu() {
  const template: MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createWindow() {
  const appUrl = DEV_URL ?? (await serveDist());
  const appOrigin = new URL(appUrl).origin;
  const state = loadWindowState();
  const win = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    minWidth: 1024,
    minHeight: 640,
    title: 'World Sim',
    backgroundColor: '#03060c',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    show: false,
    focusable: !HIDDEN,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false, backgroundThrottling: !HIDDEN },
  });
  mainWindow = win;
  if (state.maximized && !HIDDEN) win.maximize();
  if (!HIDDEN) win.once('ready-to-show', () => win.show());
  // Save the world before the window goes away (Cmd+Q included); give up after a few seconds.
  let saved = false;
  win.on('close', (e) => {
    saveWindowState(win);
    if (saved) return;
    e.preventDefault();
    const finish = () => {
      if (saved) return;
      saved = true;
      win.close();
    };
    setTimeout(finish, 4000);
    win.webContents
      .executeJavaScript('window.worldSim && window.worldSim.saveNow()', true)
      .then(finish, finish);
  });
  win.on('closed', () => {
    mainWindow = null;
  });

  // Links (OSM pages, attribution) open in the default browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== appOrigin) {
      event.preventDefault();
      if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    }
  });
  await win.loadURL(appUrl);
}

// One window per data folder: a run against another folder (WORLDSIM_USER_DATA) is its own world.
if (!process.env.WORLDSIM_USER_DATA && !app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (!mainWindow || HIDDEN) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.setName('World Sim');
  if (HIDDEN && process.platform === 'darwin') app.dock?.hide();
  app.whenReady().then(async () => {
    if (HIDDEN && process.platform === 'darwin') app.setActivationPolicy('accessory');
    buildMenu();
    try {
      await createWindow();
    } catch (err) {
      console.error('[world-sim] failed to start:', (err as Error).message);
      app.quit();
    }
  });
  app.on('activate', () => {
    if (HIDDEN) return;
    if (BrowserWindow.getAllWindows().length === 0 && app.isReady()) void createWindow().catch(() => app.quit());
  });
  app.on('window-all-closed', () => app.quit());
}
