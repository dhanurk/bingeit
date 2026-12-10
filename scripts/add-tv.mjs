// Adds a TV model: reads the TV's details from its network API and writes a starting profile, tvs/<model>.env,
// from what Samsung ships that year, then checks the build for it (scripts/check-tvs.mjs).
//   node scripts/add-tv.mjs <tv address>                 a profile, if no profile lists this model yet
//   node scripts/add-tv.mjs <tv address> --name <name>   under this name (default: samsung-<series>-<year>)
//   node scripts/add-tv.mjs <tv address> --use           and point .env.local at this TV and profile
// Then, with the TV in Developer Mode: npm run check:tv
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { SAMSUNG_YEARS, profileNames, readProfile } from './tv-profiles.mjs';

const args = process.argv.slice(2);
const address = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--name');
const nameAt = args.indexOf('--name');
const use = args.includes('--use');
const usage = 'usage: node scripts/add-tv.mjs <tv address> [--name <name>] [--use]';
if (!address) throw new Error(usage);
if (nameAt >= 0 && (args[nameAt + 1] === undefined || args[nameAt + 1].startsWith('--'))) throw new Error(`--name needs a name. ${usage}`);

const res = await fetch(`http://${address}:8001/api/v2/`, { signal: AbortSignal.timeout(4000) }).catch((error) => {
  throw new Error(`the TV at ${address} does not answer (${error.message}): is it on, and is this a Samsung TV?`);
});
if (!res.ok) throw new Error(`the TV at ${address} answered HTTP ${res.status}: is this a Samsung TV?`);
const answer = (await res.json()).device;
// What the TV says is written into a profile that scripts/app.sh runs as shell: keep its names to one line of plain text.
const plain = (value) => String(value ?? '').replace(/[^\x20-\x7e]/g, ' ').trim();
const device = { ...answer, name: plain(answer.name), modelName: plain(answer.modelName) };
const year = /^(\d{2})_/.test(device.model) ? 2000 + Number(device.model.slice(0, 2)) : undefined;
console.log(`${device.name}: ${device.modelName}, ${year ?? 'year unknown'}, ${device.resolution}, ${device.networkType}, ${device.OS}`);

/** Points .env.local at this TV and profile, keeping its other lines. */
const useIt = (model) => {
  let text = existsSync('.env.local') ? readFileSync('.env.local', 'utf8') : 'PROFILE=bingeit\n';
  for (const [key, value] of [['TV', address], ['TV_MODEL', model]]) {
    text = new RegExp(`^${key}=.*$`, 'm').test(text) ? text.replace(new RegExp(`^${key}=.*$`, 'm'), `${key}=${value}`) : `${text.trimEnd()}\n${key}=${value}\n`;
  }
  writeFileSync('.env.local', text);
  console.log(`.env.local now points at ${address}, TV_MODEL=${model}`);
};
const nextSteps = (model) => {
  const mine = Object.values(networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
  console.log('\nNext:');
  if (!use) console.log(`  - in .env.local: TV=${address} and TV_MODEL=${model} (or run this again with --use)`);
  if (device.developerMode !== '1' || !mine.includes(device.developerIP)) {
    console.log(`  - on the TV: Developer Mode on with Host PC IP ${mine[0] ?? '(this computer)'}, then restart the TV (README: Install it on your TV, step 3)`);
  }
  console.log('  - npm run check:tv: installs on the TV and checks it there, and writes tvs/reports/');
};

const known = profileNames().find((n) => readProfile(n).models.includes(device.modelName));
if (known) {
  console.log(`already known: tvs/${known}.env`);
  if (use) useIt(known);
  nextSteps(known);
  process.exit(0);
}

const platform = SAMSUNG_YEARS[year];
if (device.OS !== 'Tizen' || !platform) throw new Error(`no Tizen web platform known for ${year ?? 'this TV'} (known: ${Object.keys(SAMSUNG_YEARS).join(', ')})`);
const series = /^[A-Z]{2}\d{2}([A-Z]{1,3}\d{2,4}[A-Z]?)/.exec(device.modelName)?.[1]?.toLowerCase() ?? device.modelName.toLowerCase();
const name = nameAt < 0 ? `samsung-${series}-${year}` : args[nameAt + 1];
if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`a profile name is lowercase letters, digits and dashes: "${name}"`);
if (existsSync(`tvs/${name}.env`)) throw new Error(`tvs/${name}.env exists already: add ${device.modelName} to its "# Models:" line, or pass --name`);

// The app is built for Chromium 85 at most: newer engines run that build.
const chrome = Math.min(platform.chrome, 85);
const older = year < 2021;
const lines = [
  `# ${device.name} (${device.modelName}), ${year}: Tizen ${platform.tizen}, Chromium ${platform.chrome}.`,
  `# Written by scripts/add-tv.mjs on ${new Date().toISOString().slice(0, 10)} from what Samsung ships that year: check it on`,
  '# the TV (npm run check:tv), which says what to change here.',
  `# Models: ${device.modelName}`,
  `# Year: ${year}`,
  '',
  platform.chrome > 85
    ? `# Chromium ${platform.chrome}: runs the build for 85, the newest the app is built for.`
    : `# Chromium ${platform.chrome}${platform.chrome < 84 ? ': CSS min() and flex gap are lowered for it' : ''}${older ? '. Untested below 76 (2021): only polyfills are added' : ''}.`,
  `BINGEIT_CHROME=${chrome}`,
  platform.node
    ? `# The service runs Node ${platform.node} (measured on a ${year} TV).\nNODE12=${platform.node}`
    : `# The service's Node for ${year} is not known yet: npm run check:tv reports it; then set NODE12.\n# NODE12=v12.16.3`,
  year <= 2021
    ? '# A 2021 TV had ~23 MB free: smaller engine buffers, no motion. Remove if check:tv shows plenty free.\nBINGEIT_MEMORY=low'
    : '# If npm run check:tv shows under ~100 MB free: smaller engine buffers, no motion.\n# BINGEIT_MEMORY=low',
  '# A slow connection: start at 1080p, not 4K, and race fewer versions of a film.',
  '# BINGEIT_BANDWIDTH_MBPS=12',
  '# BINGEIT_RACE_SIZE=2',
  '',
];
writeFileSync(`tvs/${name}.env`, lines.join('\n'));
console.log(`wrote tvs/${name}.env (Chromium ${chrome}${platform.node ? `, Node ${platform.node}` : ''}${year <= 2021 ? ', memory low' : ''})`);
if (older) console.log(`note: ${year} is older than any TV this app was tried on (2021): expect to find things on the TV`);

const check = spawnSync('node', ['scripts/check-tvs.mjs', name, ...(platform.node ? [] : ['--no-node'])], { stdio: 'inherit' });
if (use) useIt(name);
nextSteps(name);
console.log(`  - add a row for it to the table in tvs/README.md`);
process.exit(check.status ?? 1);
