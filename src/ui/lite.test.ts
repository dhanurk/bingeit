import { afterEach, describe, expect, it, vi } from 'vitest';
import { isLite, markLite, progressEveryMs } from './lite';

afterEach(() => vi.unstubAllEnvs());

describe('lite builds', () => {
  it('are lite only when the build says 1', () => {
    expect(isLite()).toBe(false);
    expect(isLite('')).toBe(false);
    expect(isLite('0')).toBe(false);
    expect(isLite('1')).toBe(true);
    vi.stubEnv('BINGEIT_LITE', '1');
    expect(isLite()).toBe(true);
  });

  it('mark the page for the stylesheet', () => {
    const root = document.createElement('html');
    markLite(root, true);
    expect(root.classList.contains('lite')).toBe(true);
    markLite(root, false);
    expect(root.classList.contains('lite')).toBe(false);
    markLite(root);
    expect(root.classList.contains('lite')).toBe(false);
  });

  it('save a playing film less often', () => {
    expect(progressEveryMs(true)).toBe(30_000);
    expect(progressEveryMs(false)).toBe(10_000);
    expect(progressEveryMs()).toBe(10_000);
  });
});
