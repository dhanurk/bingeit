// The launch screen in the page's HTML, drawn at the first paint, before any script runs: the TV showed
// nothing for the first ~1.4 s after launch, until the app's script had run and drawn it (measured
// 2026-11-28). The page gets the stylesheet inline, the design's custom properties as the app sets them,
// and the launch screen's markup (src/ui/shell/splash.html, kept the same as Splash by its test); the WebGL
// build's page only the rules it draws with before its script, lowered for Chromium 85, as its script
// brings the rest (src/ui/shell/launch-styles.ts). The scripts (Samsung's webapis.js, then the app's) are
// only asked for once a frame with the launch screen is on the screen: the web engine otherwise runs them,
// ~1 s of parsing on the TV, before its first paint. The app removes this copy as it draws its own.
import { transform } from 'esbuild';
import { readdirSync, readFileSync } from 'node:fs';
import postcss from 'postcss';
import { chromeTarget, flexGapPlugin, lowerFlexGap } from './chrome-target.mjs';
import { tsModule } from './ts-module.mjs';

/** The design tokens, the stylesheet's unit conversion and the launch screen's rules, as the app has them. */
const design = () =>
  tsModule("export { designProperties } from './src/ui/design/tokens'; export { toUnits } from './src/ui/design/units'; export { launchRules, usedProperties, canvasGround, LAUNCH_LOWERING } from './src/ui/shell/launch-styles';");

/** `boot`: script run at once, before the first frame and before the scripts are asked for (the WebGL build's worker). */
export async function withBootSplash(html, assetsDir, boot = '') {
  const { designProperties, toUnits, launchRules, usedProperties, canvasGround, LAUNCH_LOWERING } = await design();
  const assets = readdirSync(assetsDir);
  const css = readFileSync('src/ui/styles.css', 'utf8')
    // The fonts as built: ./fonts/Name.woff2 is assets/Name-hash.woff2.
    .replace(/url\('\.\/fonts\/([A-Za-z-]+)\.woff2'\)/g, (_, name) => {
      const file = assets.find((f) => f.startsWith(`${name}-`) && f.endsWith('.woff2'));
      if (!file) throw new Error(`boot splash: no built font for ${name}`);
      return `url('./assets/${file}')`;
    })
    .split('\n')
    .map((line) => (line.includes('px') && !line.trim().startsWith('/*') ? toUnits(line) : line))
    .join('\n');
  // The WebGL build: the launch screen's rules, the canvas's and the page's, with the custom properties they
  // use. The page's script puts the whole stylesheet after them (Vite's, in the script) and the properties on
  // the page (applyDesign) before it draws anything else. The other build keeps the whole stylesheet here.
  const lowered = boot ? (await transform(launchRules(css), { ...LAUNCH_LOWERING, target: chromeTarget })).code.trim() : css;
  // The WebGL build's launch screen ground: a canvas, not a CSS gradient (launch-styles.ts: canvasGround).
  const ground = boot ? canvasGround(lowered, designProperties()['--bg']) : undefined;
  // Below Chromium 84 the page's own copy needs flex gaps as margins too, as Vite's copy has them: the launch
  // screen is drawn from this one until the script's arrives (found by scripts/check-tvs.mjs).
  const raw = ground ? ground.css : lowered;
  const sheet = lowerFlexGap ? (await postcss([flexGapPlugin()]).process(raw, { from: undefined })).css : raw;
  const vars = Object.entries(boot ? usedProperties(designProperties(), sheet) : designProperties()).map(([name, value]) => `${name}:${value}`).join(';');
  const splash = readFileSync('src/ui/shell/splash.html', 'utf8').trim().replace('<div class="splash" data-testid="splash">', `<div id="boot-splash" class="splash" data-testid="splash">${ground ? ground.markup : ''}`);
  // Every script the page had, in order, loaded after the first frame (dynamic scripts not async run in order).
  const scripts = [...html.matchAll(/\s*<script (?:defer )?src="([^"]+)"><\/script>/g)];
  // The WebGL build reads Samsung's webapis.js later, when the page is still (boot.tsx): only playing a film
  // needs it, and reading it held the page's thread 356 ms just after Home appeared (traced on the TV).
  const sources = scripts.map((m) => m[1]).filter((src) => !boot || !src.includes('webapis'));
  let page = html;
  for (const m of scripts) page = page.replace(m[0], '');
  // It notes when that frame came (window.bootFrame): the app's starting steps include it (main.gl.tsx).
  // The worker's start (`boot`, the WebGL build) begins at once, before that frame: its files are read while
  // the page parses and paints (it began at the first frame, ~0.5 s after the page on the TV). The scripts
  // are asked for once it has handed the worker its start: reading them takes the page's thread, which the
  // start's replies (the files it reads, making the worker) wait for.
  const load = `function(){${JSON.stringify(sources)}.forEach(function(src){var s=document.createElement('script');s.src=src;s.async=false;document.head.appendChild(s);});}`;
  // In the WebGL build they are asked for once Home is shown and its first screen has its pictures
  // (bootstrap.ts: `pageMay`): read before, they took the TV's CPU from the worker's own start and Home came
  // ~0.8 s later (measured 2026-11-28); the loader shows Home and hands it the remote meanwhile.
  const loader = `<script>requestAnimationFrame(function(){window.bootFrame=performance.now();var load=${load};if(window.bootSurface)window.bootSurface.then(function(b){return b.pageMay}).then(load,load);else setTimeout(load,0);});</script>`;
  // The worker's start runs first of all, at the top of the page: read at its end, after the styles and the
  // launch screen, it began ~0.3-0.45 s later on the TV (measured 2026-11-28). It hands the canvas over once
  // the page has been read (bootstrap.ts).
  return page
    .replace('<meta charset="utf-8" />', boot ? `<meta charset="utf-8" />\n    <script>${boot}</script>` : '<meta charset="utf-8" />')
    .replace('</head>', `  <style>:root{${vars}}\n${sheet}</style>\n  </head>`)
    .replace('<div id="root"></div>', `<div id="root">${splash}</div>`)
    .replace('</body>', `  ${loader}\n  </body>`);
}
