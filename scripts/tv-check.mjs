// Checks the app on a real TV, the one in .env.local, against its profile (TV_MODEL: tvs/<model>.env).
//   node scripts/tv-check.mjs            the TV app
//   node scripts/tv-check.mjs tv-gl      the TV-GL app
// 1. The TV, from its own network API: on, its model and year, Developer Mode pointed at this computer.
// 2. The build for its profile, checked as npm run check:tvs checks it.
// 3. A development build installed and launched (scripts/install.sh --dev): the engine must answer.
// 4. On the TV: the engine's Node and the page's Chromium are those the profile names, no script errors,
//    and the free memory the engine last saw.
// Leaves the development build running (npm run install:tv puts the release back) and writes what it found to
// tvs/reports/<model>.md, with no addresses in it.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { profileNames, readProfile } from './tv-profiles.mjs';

const app = process.argv[2] ?? 'tv';
const apps = JSON.parse(readFileSync('src/shared/apps.json', 'utf8'));
if (!apps[app]) throw new Error(`unknown app "${app}" (known: ${Object.keys(apps).join(', ')})`);
const local = existsSync('.env.local')
  ? Object.fromEntries([...readFileSync('.env.local', 'utf8').matchAll(/^([A-Z0-9_]+)=(.*)$/gm)].map((m) => [m[1], m[2].trim()]))
  : {};
const TV = process.env.TV || local.TV;
const MODEL = process.env.TV_MODEL || local.TV_MODEL;
if (!TV) throw new Error('Set TV in .env.local (see .env.example), or add the TV with: npm run add:tv -- <address>');
if (!MODEL) throw new Error(`Set TV_MODEL in .env.local to one of: ${profileNames().join(', ')} (or: npm run add:tv -- ${TV})`);
const profile = readProfile(MODEL);
const port = apps[app].servicePort;

const checks = [];
const note = (ok, what, detail = '') => {
  checks.push({ ok, what, detail });
  console.log(`${ok === true ? ' ok ' : ok === false ? 'FAIL' : 'note'}  ${what}${detail ? `: ${detail}` : ''}`);
};
const get = async (url, ms = 4000) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const finish = () => {
  mkdirSync('tvs/reports', { recursive: true });
  const failed = checks.filter((c) => c.ok === false).length;
  const lines = [
    `# ${MODEL}: checked on the TV`,
    '',
    `${new Date().toISOString().slice(0, 10)}, app \`${app}\` (development build), by \`scripts/tv-check.mjs\`. ${failed ? `**${failed} failed.**` : '**All passed.**'}`,
    '',
    '| | Check | Found |',
    '|---|---|---|',
    ...checks.map((c) => `| ${c.ok === true ? 'ok' : c.ok === false ? 'FAIL' : 'note'} | ${c.what} | ${c.detail.replace(/\|/g, '\\|')} |`),
    '',
  ];
  writeFileSync(`tvs/reports/${MODEL}.md`, lines.join('\n'));
  console.log(`\n${failed ? `${failed} failed` : 'all passed'}; written to tvs/reports/${MODEL}.md`);
  process.exit(failed ? 1 : 0);
};

console.log(`== ${MODEL} (${app}), the TV at ${TV}\n`);

// 1. The TV itself.
let device;
try {
  device = (await get(`http://${TV}:8001/api/v2/`)).device;
} catch (error) {
  note(false, 'TV answers on the network', `${error.message}: is it on, and at this address?`);
  finish();
}
const year = /^(\d{2})_/.test(device.model) ? 2000 + Number(device.model.slice(0, 2)) : undefined;
note(true, 'TV answers on the network', `${device.name}, ${device.modelName}, ${year ?? 'year unknown'}, ${device.resolution}, ${device.networkType}`);
note(profile.models.includes(device.modelName) || 'note', 'profile written for this model',
  profile.models.includes(device.modelName) ? MODEL : `${MODEL} lists ${profile.models.join(', ') || 'no models'}; add ${device.modelName} to its "# Models:" line if this check passes`);
if (profile.year && year) note(profile.year === year || 'note', 'profile is for this year', `${profile.year} profile, ${year} TV`);
const mine = Object.values(networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
const devOk = device.developerMode === '1' && mine.includes(device.developerIP);
note(devOk, 'Developer Mode on, pointed at this computer',
  devOk ? 'yes' : device.developerMode !== '1' ? 'off: Apps, then 1 2 3 4 5 (or README: Install it on your TV, step 3), then restart the TV' : 'on, but for another computer: set Host PC IP to this one, then restart the TV');
if (!devOk) finish();

// 2. The build for its profile.
const built = spawnSync('node', ['scripts/check-tvs.mjs', MODEL, '--no-node', '--app', app], { encoding: 'utf8' });
note(built.status === 0, `build for Chromium ${profile.chrome} has nothing this TV cannot run`,
  built.status === 0 ? `chrome${profile.chrome}` : built.stdout.split('\n').filter((l) => l.includes('FAIL')).slice(0, 3).join('; '));
if (built.status !== 0) finish();

// 3. Installed and launched; the engine answers (install.sh waits for a fresh start).
// The TV and model checked here, whatever .env.local says (scripts/app.sh lets the environment's win).
const install = spawnSync('bash', ['scripts/install.sh', app, '--dev'], { stdio: 'inherit', env: { ...process.env, TV, TV_MODEL: MODEL } });
note(install.status === 0, 'installed and launched, engine answers', install.status === 0 ? 'development build' : 'see the install output above');
if (install.status !== 0) finish();

// 4. On the TV.
const health = await get(`http://${TV}:${port}/api/health`);
const node = health.runtime.replace(/^node /, '');
note(node === profile.node, `engine runs on the profile's Node (${profile.node})`, node === profile.node ? node : `the TV runs ${node}: set NODE12=${node} in tvs/${MODEL}.env and run npm run check:tvs`);
let ua;
for (let i = 0; i < 40 && !ua; i++) {
  const log = await get(`http://${TV}:${port}/api/log`).catch(() => []);
  ua = log.find((e) => e.message.startsWith('ui started: '))?.message.slice('ui started: '.length);
  if (!ua) await sleep(1000);
}
if (!ua) {
  note(false, 'screens started', 'no "ui started" in the engine log after 40 s: is the app on screen?');
} else {
  // Samsung's engine names its Chromium without the word: "... (KHTML, like Gecko) 76.0.3809.146/6.0 TV Safari".
  const chrome = Number((/Chrome\/(\d+)/.exec(ua) ?? /\) (\d+)\.\d+\.\d+\.\d+\/[\d.]+ TV/.exec(ua))?.[1]);
  const tizen = /Tizen ([\d.]+)/.exec(ua)?.[1];
  note(true, 'screens started', `Tizen ${tizen ?? '?'}, Chromium ${chrome || '?'}`);
  if (chrome) {
    note(chrome >= profile.chrome, `built for Chromium ${profile.chrome}, which this TV runs`,
      chrome < profile.chrome ? `the TV has Chromium ${chrome}: set BINGEIT_CHROME=${chrome} in tvs/${MODEL}.env`
        : chrome > profile.chrome && profile.chrome < 85 ? `the TV has Chromium ${chrome}: BINGEIT_CHROME=${Math.min(chrome, 85)} would need less lowering` : `Chromium ${chrome}`);
  }
}
await sleep(3000); // a moment on Home, for errors the first screen raises
const log = await get(`http://${TV}:${port}/api/log`).catch(() => []);
const errors = log.filter((e) => /^ui (error|rejection)/.test(e.message));
note(errors.length === 0, 'no script errors on the TV', errors.length ? errors.slice(0, 3).map((e) => e.message.slice(0, 160)).join('; ') : 'none');
const blackbox = await get(`http://${TV}:${port}/api/blackbox`).catch(() => ({}));
const beats = blackbox.previous?.beats ?? [];
const free = beats.map((b) => b.freeMB).filter((n) => typeof n === 'number');
if (free.length) {
  const least = Math.min(...free);
  const low = profile.vars.BINGEIT_MEMORY === 'low';
  note(least >= 100 || low || 'note', 'free memory (the engine\'s last run)',
    `${least}-${Math.max(...free)} MB free, heap ${beats.at(-1).heapMB} MB${least < 100 && !low ? `: consider BINGEIT_MEMORY=low in tvs/${MODEL}.env` : ''}`);
} else {
  note('note', 'free memory', 'none recorded yet: run this again after using the app');
}
finish();
