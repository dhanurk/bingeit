// BingeIt on this computer: the engine (the built service, as on the TV) and the built screens over http.
// Used by scripts/local.mjs (a desktop browser) and scripts/desktop/main.mjs (the desktop app).
import { createRequire } from 'node:module';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };

/**
 * Starts the engine and serves the screens from `app` (a built dist/app) on 127.0.0.1:`port` (0: any free one).
 * The engine keeps its cache in `dataDir`. `routes(req, res)` may answer a request itself (true where it did);
 * `head` is put into the page's head. Resolves with both addresses and a `stop`.
 */
export async function serveApp({ app = 'dist/app', port = 0, dataDir, routes, head = '' }) {
  process.env.BINGEIT_DATA = dataDir;
  // The bundle is CommonJS, as on the TV; this repo's package.json says "type": "module".
  const copy = join(mkdtempSync(join(tmpdir(), 'bingeit-service-')), 'service.cjs');
  copyFileSync(join(app, 'service/service.js'), copy);
  const service = createRequire(import.meta.url)(copy);
  const enginePort = await service.onStart();

  const screens = createServer((req, res) => {
    if (routes?.(req, res)) return;
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
    let file = join(app, path === '/' ? 'index.html' : path);
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(app, 'index.html');
    res.setHeader('Content-Type', TYPES[extname(file)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    let body = readFileSync(file);
    // The TV's video plane (AVPlay) draws nothing on the TV until it plays; a desktop browser shows the
    // unknown plugin as a pale box over the page. Without AVPlay the screens use an HTML video instead.
    if (file.endsWith('index.html')) body = Buffer.from(body.toString().replace(/<object id="av-player"[^>]*><\/object>/, '').replace('<head>', `<head>${head}`));
    res.end(body);
  });
  await new Promise((resolve) => screens.listen(port, '127.0.0.1', resolve));
  return {
    engine: `http://127.0.0.1:${enginePort}`,
    screens: `http://127.0.0.1:${screens.address().port}`,
    stop: async () => {
      screens.close();
      await service.onStop();
    },
  };
}
