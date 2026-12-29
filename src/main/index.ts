import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  net,
  protocol,
  session,
  shell,
  type IpcMainInvokeEvent,
} from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../core/config';
import { resolveInside } from '../core/fsutil';
import { invoke, type OpName } from '../core/ops';
import type { Reply } from '../preload/api';

const RENDERER = path.join(import.meta.dirname, '../renderer');
const DEV_URL = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
const ORIGIN = DEV_URL ? new URL(DEV_URL).origin : 'app://skillbricks';

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let running = 0;

function assertTrusted(event: IpcMainInvokeEvent) {
  const url = event.senderFrame?.url ?? '';
  if (url !== ORIGIN && !url.startsWith(`${ORIGIN}/`)) throw new Error('Request from an unexpected page');
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 760,
    minHeight: 520,
    backgroundColor: '#e9eef1',
    icon: path.join(import.meta.dirname, '../../build/icons/256x256.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${ORIGIN}/`)) event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.on('close', (event) => {
    if (!running) return;
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning',
      message: 'An experiment is still running',
      detail: 'Closing the window stops its agents. Finished runs are kept.',
      buttons: ['Keep running', 'Stop and close'],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice === 0) event.preventDefault();
  });
  void window.loadURL(DEV_URL ?? `${ORIGIN}/index.html`);
}

ipcMain.handle('op', async (event, name: OpName, input: unknown): Promise<Reply<unknown>> => {
  try {
    assertTrusted(event);
    const long = name === 'experiment.run';
    if (long) running++;
    try {
      return {
        ok: true,
        value: await invoke(name, input, {
          config: loadConfig(),
          onProgress: (message) => {
            if (!event.sender.isDestroyed()) event.sender.send('progress', name, message);
          },
        }),
      };
    } finally {
      if (long) running--;
    }
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
});
ipcMain.handle('pick-folder', async (event) => {
  assertTrusted(event);
  const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
  return result.filePaths[0] ?? null;
});
ipcMain.handle('pick-save-file', async (event, suggested: unknown) => {
  assertTrusted(event);
  const result = await dialog.showSaveDialog({
    defaultPath: String(suggested),
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  });
  return result.filePath || null;
});

void app.whenReady().then(() => {
  protocol.handle('app', (request) => {
    try {
      const { host, pathname } = new URL(request.url);
      if (host !== 'skillbricks') return new Response(null, { status: 404 });
      return net.fetch(pathToFileURL(resolveInside(RENDERER, `.${decodeURIComponent(pathname)}`)).href);
    } catch {
      return new Response(null, { status: 404 });
    }
  });
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  createWindow();
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) createWindow();
  });
});
// Experiments live in this process, so on every platform closing the window ends it.
app.on('window-all-closed', () => app.quit());
