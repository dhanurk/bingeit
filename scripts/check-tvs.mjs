// Builds the app once for every TV model in tvs/ and checks what would be installed on that TV:
//   - the screens' CSS: no min()/max()/clamp() below Chromium 79, every flex gap given as margins below 84;
//   - the screens' scripts: syntax the engine parses, no built-in method it lacks;
//   - the service: ES2019 syntax, and (unless --no-node) it starts and streams on that TV's Node 12.
// Each build is kept in dist/tvs/<model>/ to look at; dist/app holds the last one.
//   node scripts/check-tvs.mjs                         every model
//   node scripts/check-tvs.mjs samsung-tu7000-2021     only these
//   node scripts/check-tvs.mjs --no-node               skip running the service on Node 12 (faster)
//   node scripts/check-tvs.mjs --app tv-gl             the TV-GL app instead
import { parse } from 'acorn';
import { execFileSync } from 'node:child_process';
import { cpSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import postcss from 'postcss';
import { profileEnv, profileNames, readProfile } from './tv-profiles.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const appAt = args.indexOf('--app');
const app = appAt < 0 ? 'tv' : args[appAt + 1];
const wanted = args.filter((a, i) => !a.startsWith('--') && (appAt < 0 || i !== appAt + 1));
const names = wanted.length ? wanted : profileNames();
const unknown = names.filter((n) => !profileNames().includes(n));
if (unknown.length) throw new Error(`no profile tvs/${unknown[0]}.env (known: ${profileNames().join(', ')})`);

/** Built-ins esbuild does not lower, with the Chromium that brought them. */
const BUILT_INS = [
  [/\.at\(/, 92, 'Array/String .at()'],
  [/\.findLast(Index)?\(/, 97, '.findLast()'],
  [/\bstructuredClone\(/, 98, 'structuredClone'],
  [/\bObject\.hasOwn\(/, 93, 'Object.hasOwn'],
  [/\.toSorted\(|\.toReversed\(|\.toSpliced\(/, 110, 'change-array-by-copy'],
  [/\bAbortSignal\.timeout\(/, 103, 'AbortSignal.timeout'],
  [/\.replaceAll\(/, 85, 'String .replaceAll()'],
  [/\bPromise\.any\(/, 85, 'Promise.any'],
  [/\bnew AggregateError\(/, 85, 'AggregateError'],
  [/\bnew (WeakRef|FinalizationRegistry)\(/, 84, 'WeakRef'],
  [/\bIntl\.DisplayNames\b/, 81, 'Intl.DisplayNames'],
  [/\bPromise\.allSettled\(/, 76, 'Promise.allSettled'],
  [/\.matchAll\(/, 73, 'String .matchAll()'],
  [/\.flat(Map)?\(/, 69, 'Array .flat()'],
];
/** The newest syntax each engine parses, as acorn names it. */
const ecmaFor = (chrome) => (chrome >= 85 ? 2021 : chrome >= 80 ? 2020 : 2019);

const walk = (dir) => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
// Minified CSS drops the spaces around combinators: compare selectors without them.
const tight = (selector) => selector.replace(/\s*([>+~])\s*/g, '$1').replace(/\s+/g, ' ').trim();
const near = (text, index) => text.slice(Math.max(0, index - 40), index + 40).replace(/\s+/g, ' ');

function checkBuild(dir, chrome) {
  const issues = [];
  const files = walk(dir);
  const screens = files.filter((f) => !f.includes('/service/'));
  const html = screens.filter((f) => f.endsWith('.html')).map((f) => [f, readFileSync(f, 'utf8')]);
  const css = [
    ...screens.filter((f) => f.endsWith('.css')).map((f) => [f, readFileSync(f, 'utf8')]),
    ...html.flatMap(([f, t]) => [...t.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => [`${f} <style>`, m[1]])),
  ];
  const js = screens.filter((f) => /\.m?js$/.test(f)).map((f) => [f, readFileSync(f, 'utf8')]);
  const where = (f) => relative(dir, f.split(' ')[0]) + (f.includes(' ') ? ` ${f.split(' ').slice(1).join(' ')}` : '');

  for (const [file, text] of css) {
    const root = postcss.parse(text);
    if (chrome < 79) {
      root.walkDecls((d) => {
        if (/(^|[^\w-])(min|max|clamp)\(/.test(d.value)) issues.push(`${where(file)}: ${d.prop}: ${d.value} (CSS min/max/clamp: Chromium 79)`);
      });
    }
    if (chrome < 84) {
      const selectors = new Set();
      root.walkRules((r) => r.selectors.forEach((s) => selectors.add(s)));
      const lowered = [...selectors].map(tight);
      root.walkRules((r) => {
        const get = (p) => r.nodes.filter((n) => n.type === 'decl' && n.prop === p).pop()?.value.trim();
        if (!/^(inline-)?flex$/.test(get('display') ?? '')) return;
        const gap = get('gap') ?? get('column-gap') ?? get('row-gap');
        if (!gap || gap === '0' || gap === 'normal') return;
        for (const s of r.selectors) {
          if (!lowered.some((x) => x.startsWith(`${tight(s)}>*+*`))) issues.push(`${where(file)}: ${s} { gap: ${gap} } has no margins (flex gap: Chromium 84)`);
        }
      });
    }
  }
  for (const [file, text] of [...js, ...html]) {
    if (chrome < 79) {
      const m = /\b(min|max|clamp)\(calc\(/.exec(text);
      if (m) issues.push(`${where(file)}: …${near(text, m.index)}… (CSS min/max/clamp in a style: Chromium 79)`);
    }
    if (file.endsWith('.html')) continue;
    try {
      parse(text, { ecmaVersion: ecmaFor(chrome), sourceType: 'script' });
    } catch (error) {
      issues.push(`${where(file)}: syntax Chromium ${chrome} cannot parse: ${error.message} …${near(text, error.pos ?? 0)}…`);
    }
    for (const [pattern, since, what] of BUILT_INS) {
      if (since <= chrome) continue;
      const m = pattern.exec(text);
      if (m) issues.push(`${where(file)}: ${what} (Chromium ${since}) …${near(text, m.index)}…`);
    }
  }
  const service = join(dir, 'service/service.js');
  try {
    parse(readFileSync(service, 'utf8'), { ecmaVersion: 2019, sourceType: 'script' });
  } catch (error) {
    issues.push(`service/service.js: syntax Node 12 cannot parse: ${error.message}`);
  }
  return issues;
}

const sizeOf = (dir) => walk(dir).reduce((n, f) => n + statSync(f).size, 0);
const results = [];
for (const name of names) {
  const profile = readProfile(name);
  // Newer Node prints a harmless notice about Vite's config loader into every build.
  const env = { VITE_CONFIG_NATIVE_IGNORE_WARNING: 'true', ...profileEnv(profile) };
  process.stdout.write(`\n== ${name}: Chromium ${profile.chrome}, Node ${profile.node}${profile.vars.BINGEIT_MEMORY ? `, memory ${profile.vars.BINGEIT_MEMORY}` : ''}\n`);
  const started = Date.now();
  execFileSync('node', ['scripts/build.mjs', '--app', app], { env, stdio: ['ignore', 'inherit', 'inherit'] });
  const issues = checkBuild('dist/app', profile.chrome);
  for (const issue of issues) console.log(`   FAIL ${issue}`);
  if (!issues.length) console.log('   screens and service: nothing this TV cannot run');
  let node = 'skipped';
  if (!flag('--no-node')) {
    try {
      execFileSync('node', ['scripts/check-node12.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' })
        .trim().split('\n').forEach((l) => console.log(`   ${l}`));
      node = 'ok';
    } catch (error) {
      node = 'FAIL';
      console.log(`   FAIL the service on Node ${profile.node}: ${String(error.stderr || error.message).trim().split('\n').slice(-3).join(' | ')}`);
    }
  }
  rmSync(`dist/tvs/${name}`, { recursive: true, force: true });
  cpSync('dist/app', `dist/tvs/${name}`, { recursive: true });
  results.push({ name, chrome: profile.chrome, node: profile.node, issues: issues.length, run: node, size: sizeOf('dist/app'), seconds: (Date.now() - started) / 1000 });
}

console.log('\nmodel                        build      screens  service on Node 12     size');
for (const r of results) {
  console.log(`${r.name.padEnd(28)} ${`chrome${r.chrome}`.padEnd(10)} ${(r.issues ? `${r.issues} FAIL` : 'ok').padEnd(8)} ${`${r.run} (${r.node})`.padEnd(22)} ${(r.size / 1048576).toFixed(1)} MiB`);
}
const failed = results.filter((r) => r.issues || r.run === 'FAIL');
console.log(failed.length ? `\n${failed.length} of ${results.length} failed` : `\nall ${results.length} pass (builds kept in dist/tvs/)`);
process.exit(failed.length ? 1 : 0);
