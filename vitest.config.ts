import solid from 'vite-plugin-solid';
import { defineConfig } from 'vitest/config';

// Two projects: the service runs on Node and must load packages' Node builds;
// the screens run in a browser and need Solid's browser build.
export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/**/testing/**', 'src/**/*.d.ts'],
      thresholds: { lines: 100, functions: 100, branches: 100, statements: 100 },
    },
    projects: [
      {
        test: { name: 'service', include: ['src/service/**/*.test.ts', 'src/shared/**/*.test.ts', 'src/playback/**/*.test.ts', 'scripts/**/*.test.ts'], environment: 'node' },
      },
      {
        plugins: [solid()],
        resolve: { conditions: ['development', 'browser'] },
        test: { name: 'ui', include: ['src/ui/**/*.test.{ts,tsx}'], environment: 'jsdom' },
      },
      {
        // The screens drawn with WebGL in a worker (docs/tv-rendering.md): JSX for @solidtv/solid's renderer,
        // which under test renders the same tree as HTML.
        plugins: [solid({ solid: { moduleName: '@solidtv/solid', generate: 'universal' } })],
        define: { SOLIDTV_DOM_RENDERING: 'true' },
        resolve: { conditions: ['development', 'browser'], dedupe: ['solid-js', '@solidtv/solid'] },
        test: { name: 'tv', include: ['src/tv/**/*.test.{ts,tsx}', 'src/host/**/*.test.{ts,tsx}', 'src/tools/**/*.test.ts'], environment: 'jsdom', setupFiles: ['src/tv/testing/setup.ts'] },
      },
    ],
  },
});
