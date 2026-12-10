// Runs BingeIt on this computer: the engine (the built service, as on the TV)
// and the built screens over http, for testing in a desktop browser at
// 1920x1080 before anything goes to the TV.
//   npm run build && node scripts/local.mjs        # then open http://127.0.0.1:5180
// The engine's cache goes to a temporary folder; Ctrl+C stops both.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serveApp } from './serve-app.mjs';

const dataDir = process.env.BINGEIT_DATA || mkdtempSync(join(tmpdir(), 'bingeit-local-'));
const running = await serveApp({ port: Number(process.env.PORT || 5180), dataDir });
console.log(`engine  ${running.engine} (cache in ${dataDir})`);
console.log(`screens ${running.screens}`);
const stop = () => void running.stop().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
