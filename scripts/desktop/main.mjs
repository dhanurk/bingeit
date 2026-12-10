// The desktop app: an Electron window on the screens, with the engine running in this process.
//   npm run desktop
// The engine's cache lives in the app's own data folder (on a Mac: ~/Library/Application Support/BingeIt).
import { app, BrowserWindow, dialog } from 'electron';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { serveApp } from '../serve-app.mjs';
import { remuxRoutes } from './remux.mjs';

// ffmpeg: beside the packed app's other resources (package.json's build), or as its package places it.
const ffmpeg = app.isPackaged ? join(process.resourcesPath, 'ffmpeg') : createRequire(import.meta.url)('ffmpeg-static');

app.setName('BingeIt');
// For testing beside an installed copy: another data folder.
if (process.env.BINGEIT_USERDATA) app.setPath('userData', process.env.BINGEIT_USERDATA);
let running;

async function open() {
  running ??= await serveApp({
    app: fileURLToPath(new URL('../../dist/app', import.meta.url)),
    dataDir: join(app.getPath('userData'), 'data'),
    routes: remuxRoutes(ffmpeg),
    // Tells the page's player of the converter (src/ui/player/video-player.ts).
    // And lets the stage fill a window of any shape (the screens are sized from these two); shows what can
    // be clicked; and hides a resting pointer over a film (src/ui/remote/pointer.ts marks the page).
    head:
      '<script>window.bingeitRemux = location.origin + "/remux";</script>' +
      // (the TV's wide side margin keeps clear of a television's edges: a window needs far less)
      '<style>html { --canvas-w: 100vw !important; --canvas-h: 100vh !important; --gutter: calc(48 * var(--u)) !important; } ' +
      '.tile, .tab, .chip, .btn, .key, .opt, .ep, .cell, .person, .pbar { cursor: pointer; } ' +
      'html.pointer-idle body.playing, html.pointer-idle body.playing * { cursor: none !important; }</style>',
  });
  const window = new BrowserWindow({
    width: 1280,
    height: 720,
    minWidth: 640,
    minHeight: 360,
    useContentSize: true,
    backgroundColor: '#0a0a10',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  // The screens are a page like any other: nothing of this computer is handed to them.
  // YouTube's player draws its own title, buttons and links over a trailer. A page cannot reach into
  // another site's frame; this app can: in YouTube's frames, everything but the picture is hidden.
  window.webContents.on('frame-created', (_event, { frame }) => {
    frame?.on('dom-ready', () => {
      if (!/^https:\/\/www\.youtube(-nocookie)?\.com\/embed\//.test(frame.url)) return;
      void frame.executeJavaScript(`(() => {
        const style = document.createElement('style');
        style.textContent = 'body > :not(#player), .html5-video-player > :not(.html5-video-container) { display: none !important; }';
        document.documentElement.append(style);
      })()`).catch(() => {});
    });
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // For testing and recording: no sound.
  if (process.env.BINGEIT_MUTED) window.webContents.setAudioMuted(true);
  await window.loadURL(running.screens);
}

// Not awaited here: Electron holds the ready event until this module has finished loading.
void app.whenReady().then(open).catch((error) => {
  // Most often: another copy is running and has the engine's port.
  dialog.showErrorBox('BingeIt could not start', `${error.message}\n\nIs BingeIt already open?`);
  app.quit();
});
app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && void open());
app.on('window-all-closed', () => app.quit());
app.on('will-quit', (event) => {
  if (!running) return;
  event.preventDefault();
  const stopping = running;
  running = undefined;
  void stopping.stop().finally(() => app.quit());
});
