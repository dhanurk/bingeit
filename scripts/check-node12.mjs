// Proves the built service runs on the TV's runtime: parses as ES2019 (no
// newer syntax), then starts it under Node 12.16.3, asks for health, stops it;
// then streams a torrent end to end on Node 12 (worker threads, cache, wire).
// Run `npm run build` first; scripts/fetch-node12.sh provides the runtime.
import { parse } from 'acorn';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const bundle = 'dist/app/service/service.js';
parse(readFileSync(bundle, 'utf8'), { ecmaVersion: 2019, sourceType: 'script' });

// Outside this repo, whose package.json says "type": "module"; on the TV the file loads as CommonJS.
const copy = join(mkdtempSync(join(tmpdir(), 'bingeit-node12-')), 'service.js');
copyFileSync(bundle, copy);

const node = execFileSync('bash', ['scripts/fetch-node12.sh'], { encoding: 'utf8' }).trim().split('\n').pop();
const smoke = `
  const http = require('http');
  const service = require(${JSON.stringify(copy)});
  service.onStart().then((port) => {
    http.get({ host: '127.0.0.1', port, path: '/api/health' }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => { console.log(body); service.onStop().then(() => process.exit(res.statusCode === 200 ? 0 : 1)); });
    });
  });
  setTimeout(() => { console.error('timed out'); process.exit(1); }, 10000);
`;
const env = { ...process.env, BINGEIT_DATA: mkdtempSync(join(tmpdir(), 'bingeit-data-')) };
const out = execFileSync(node, ['-e', smoke], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], env });
const health = JSON.parse(out);
if (health.app !== 'bingeit' || !health.runtime.startsWith(`node ${process.env.NODE12 ?? 'v12.16.3'}`)) throw new Error(`unexpected health: ${out}`);
console.log(`service bundle ok on ${health.runtime}`);

const download = join(mkdtempSync(join(tmpdir(), 'bingeit-node12-')), 'download.cjs');
await build({
  entryPoints: ['src/service/torrent/testing/node12-download.ts'],
  outfile: download,
  bundle: true,
  platform: 'node',
  target: 'node12.16',
  external: ['utp-native', 'bufferutil', 'utf-8-validate'],
  logLevel: 'warning',
});
const result = JSON.parse(execFileSync(node, [download], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }));
console.log(`torrent streamed on ${result.runtime}: ${result.verifiedPieces} pieces verified, ${result.evictedPieces} evicted`);
