// Builds the Tizen app into dist/app: the screens (Vite, for Chromium 85) and
// the background service (esbuild, one CommonJS file for the TV's Node 12).
//   node scripts/build.mjs               # the TV app, release: service listens on loopback only
//   node scripts/build.mjs --app tv-gl   # the TV-GL app: its own app on the TV, screens drawn with WebGL
//   node scripts/build.mjs --dev         # a development build: service also reachable from the LAN
// The apps and what sets them apart: src/shared/apps.json (src/shared/identity.ts).
import { build as esbuild } from 'esbuild';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { build as vite } from 'vite';
import { withBootSplash } from './boot-splash.mjs';
import { chromeTarget, chromeVersion, legacyPolyfills, withLowerUnit } from './chrome-target.mjs';
import { grayPixels } from './png-gray.mjs';
import { tsModule } from './ts-module.mjs';

const dev = process.argv.includes('--dev');
// --app <name>: which installed app this build is; each has its own package, name, ports and storage.
const apps = JSON.parse(readFileSync('src/shared/apps.json', 'utf8'));
const named = process.argv.indexOf('--app');
const app = named < 0 ? 'tv' : process.argv[named + 1];
const identity = apps[app];
if (!identity) throw new Error(`--app: unknown app "${app}" (known: ${Object.keys(apps).join(', ')})`);
// The screens drawn by a worker on a canvas under the page (docs/tv-rendering.md).
const gl = identity.gl;
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const out = 'dist/app';

rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/service`, { recursive: true });

await vite({
  configFile: 'vite.config.ts',
  logLevel: 'warn',
  define: {
    'import.meta.env.BINGEIT_DEV': JSON.stringify(dev),
    'import.meta.env.BINGEIT_APP': JSON.stringify(app),
    // The connection assumed until one is measured (src/ui/App.tsx): BINGEIT_BANDWIDTH_MBPS, or the default.
    'import.meta.env.BINGEIT_BANDWIDTH_MBPS': JSON.stringify(process.env.BINGEIT_BANDWIDTH_MBPS ?? ''),
    // How many versions race (src/ui/title/requests.ts): BINGEIT_RACE_SIZE, or the usual.
    'import.meta.env.BINGEIT_RACE_SIZE': JSON.stringify(process.env.BINGEIT_RACE_SIZE ?? ''),
    // A lighter page on a TV short of memory (src/ui/lite.ts): with BINGEIT_MEMORY=low.
    'import.meta.env.BINGEIT_LITE': JSON.stringify(process.env.BINGEIT_MEMORY === 'low' ? '1' : ''),
    // The renderer's and Solid's build switches, each as it is at run time when left undefined: the code
    // they turn off (the DOM renderer, compressed textures, the inspector) is then left out of the worker's
    // script, not read and compiled at every start.
    __DEV__: 'false',
    __renderTextBatching__: 'true',
    __enableCompressedTextures__: 'false',
    __enableInspector__: 'false',
    __emitBoundsEvents__: 'false',
    SOLIDTV_DOM_RENDERING: 'false',
  },
  build: {
    // One classic script: the TV loads the page from file://, where module scripts are not a safe bet.
    rollupOptions: { ...(gl ? { input: 'src/ui/gl.html' } : {}), output: { format: 'iife', entryFileNames: 'assets/[name]-[hash].js' } },
    modulePreload: false,
  },
});
const htmlPath = `${out}/index.html`;
// The WebGL build enters through its own page.
if (gl) renameSync(`${out}/gl.html`, htmlPath);
// Tizen serves its web APIs (AVPlay) from $WEBAPIS; it must load before the app script.
const webapis = '<script src="$WEBAPIS/webapis/webapis.js"></script>\n    ' + (chromeVersion < 76 ? legacyPolyfills : '');
writeFileSync(htmlPath, readFileSync(htmlPath, 'utf8').replace(/ type="module" crossorigin/g, ' defer').replace('<script defer', `${webapis}<script defer`));
// The text atlases in two files, each read by the worker in one request (src/tv/fonts/atlas-pack.ts): Home's
// faces as it starts, the others once Home is up. Each atlas ready as the worker uses it (atlas-binary.ts):
// its data lean (lean.ts: what the renderer reads, kerning between usual characters) as numbers, its distance
// field one byte a pixel; with each tabular twin made here, not at every launch (tabular.ts).
const { packFiles, encodeAtlas, tabularAtlas, leanAtlas, usual, ascii, SDF_FACES, FONT_TABULAR, tabularFaceNames, isLaterFace } = await tsModule(
  "export { packFiles } from './src/tv/fonts/atlas-pack'; export { encodeAtlas } from './src/tv/fonts/atlas-binary'; export { tabularAtlas } from './src/tv/fonts/tabular'; export { leanAtlas, usual, ascii } from './src/tv/fonts/lean'; export { SDF_FACES, FONT_TABULAR, tabularFaceNames, isLaterFace } from './src/ui/design/tokens';",
);
const sdf = 'src/tv/fonts/sdf';
const tabularNames = tabularFaceNames();
const atlasFiles = (faces) =>
  faces.flatMap((face) => {
    const atlas = JSON.parse(readFileSync(`${sdf}/${face.file}.json`, 'utf8'));
    const { width, height, pixels } = grayPixels(readFileSync(`${sdf}/${face.file}.png`));
    if (width !== atlas.common.scaleW || height !== atlas.common.scaleH) throw new Error(`build: ${face.file}.png is ${width}x${height}, its data says ${atlas.common.scaleW}x${atlas.common.scaleH}`);
    const twin = tabularNames.has(face.name) ? [[`${face.file}.tnum.glyphs`, encodeAtlas(leanAtlas(tabularAtlas(atlas, FONT_TABULAR[face.family]), ascii))]] : [];
    return [[`${face.file}.glyphs`, encodeAtlas(leanAtlas(atlas, usual))], [`${face.file}.l8`, pixels], ...twin];
  });
const ATLASES = { first: './assets/atlases-first.pack', later: './assets/atlases-later.pack' };
writeFileSync(`${out}/${ATLASES.first}`, packFiles(atlasFiles(SDF_FACES.filter((face) => !isLaterFace(face)))));
writeFileSync(`${out}/${ATLASES.later}`, packFiles(atlasFiles(SDF_FACES.filter(isLaterFace))));
// The WebGL build: the worker is started by the page itself at its first frame, before the app's script is
// read (src/host/bootstrap.ts), with the files as built.
let boot = '';
if (gl) {
  const assets = readdirSync(`${out}/assets`);
  const one = (pattern, what) => {
    const found = assets.filter((f) => pattern.test(f));
    if (found.length !== 1) throw new Error(`build: expected one ${what}, found ${found.join(', ') || 'none'}`);
    return `./assets/${found[0]}`;
  };
  const { FONT } = await tsModule("export { FONT } from './src/ui/design/tokens';");
  const files = {
    worker: one(/^main-[\w-]+\.js$/, 'worker script'),
    fonts: { [FONT.body]: one(/^Manrope-[\w-]+\.woff2$/, 'Manrope'), [FONT.display]: one(/^BricolageGrotesque-[\w-]+\.woff2$/, 'Bricolage'), [FONT.logo]: one(/^Fraunces-(?!Italic)[\w-]+\.woff2$/, 'Fraunces'), [FONT.logoItalic]: one(/^Fraunces-Italic-[\w-]+\.woff2$/, 'Fraunces Italic') },
    atlases: ATLASES,
    dev,
    service: `${identity.package}.Engine`,
  };
  const bundled = await esbuild({ stdin: { contents: `import { bootstrap } from './src/host/bootstrap'; window.bootSurface = bootstrap(window, ${JSON.stringify(files)});`, resolveDir: '.', loader: 'ts' }, bundle: true, write: false, format: 'iife', target: chromeTarget, minify: true, logLevel: 'warning' });
  boot = bundled.outputFiles[0].text.trim();
}
// The launch screen drawn by the page itself, at its first paint (scripts/boot-splash.mjs).
writeFileSync(htmlPath, withLowerUnit(await withBootSplash(readFileSync(htmlPath, 'utf8'), `${out}/assets`, boot)));

await esbuild({
  entryPoints: ['src/service/main.ts'],
  outfile: `${out}/service/service.js`,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node12.16',
  define: {
    'process.env.BINGEIT_VERSION': JSON.stringify(version),
    // BINGEIT_MEMORY=low: smaller RAM limits for a TV short of memory (src/service/config.ts).
    'process.env.BINGEIT_MEMORY': JSON.stringify(process.env.BINGEIT_MEMORY ?? 'default'),
    'import.meta.env.BINGEIT_APP': JSON.stringify(app),
    ...(dev ? { 'process.env.BINGEIT_LISTEN': '"0.0.0.0"' } : {}),
  },
  logLevel: 'warning',
});

// tizen/config.xml is written for the TV app; another app gets its own ids and name.
const config = readFileSync('tizen/config.xml', 'utf8')
  .split(apps.tv.package).join(identity.package)
  .replace(`id="${apps.tv.widget}"`, `id="${identity.widget}"`)
  .replace(`<name>${apps.tv.name}</name>`, `<name>${identity.name}</name>`)
  // One version for every app: package.json's (docs/RELEASING.md).
  .replace(/(<widget [^>]*\bversion=")[^"]*/, `$1${version}`);
writeFileSync(`${out}/config.xml`, config);
copyFileSync('tizen/icon.png', `${out}/icon.png`);
console.log(`built ${out} (${dev ? 'dev' : 'release'}${gl ? ', WebGL screens' : ''}, ${chromeTarget}, app "${identity.name}", version ${version})`);
