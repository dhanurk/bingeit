import solid from 'vite-plugin-solid';
import { defineConfig } from 'vite';
import { designUnits } from './src/ui/design/units';
// @ts-expect-error: a build script, plain JavaScript
import { rendererPatches } from './scripts/renderer-patches.mjs';
// @ts-expect-error: a build script, plain JavaScript
import { chromeTarget, flexGapPlugin, lowerUnitPlugin } from './scripts/chrome-target.mjs';

// In the WebGL build (docs/tv-rendering.md) the browse tabs are drawn by a worker (src/tv), whose JSX
// targets @solidtv/solid's renderer rather than the page.
const universal = () => solid({ solid: { moduleName: '@solidtv/solid', generate: 'universal' } });

// The screens run in the TV's web engine: Chromium 85 unless BINGEIT_CHROME says otherwise.
export default defineConfig({
  root: 'src/ui',
  base: './',
  plugins: [lowerUnitPlugin(), solid()],
  resolve: { dedupe: ['solid-js', '@solidtv/solid'] },
  // The renderer as patched for ready-made text atlases (scripts/renderer-patches.mjs).
  worker: { format: 'iife', plugins: () => [lowerUnitPlugin(), universal(), rendererPatches()] },
  // The stylesheet is written in design pixels; they become screen-relative units (src/ui/design).
  css: { postcss: { plugins: [flexGapPlugin(), designUnits()] } },
  build: {
    target: chromeTarget,
    outDir: '../../dist/app',
    emptyOutDir: false,
    assetsInlineLimit: 0,
  },
});
