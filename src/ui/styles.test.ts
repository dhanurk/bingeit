// The TV runs Chromium 85: the stylesheets must not use what it lacks. esbuild
// lowers `inset: 0` for it, but not `inset` with any other value.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss, { type Rule } from 'postcss';
import { describe, expect, it } from 'vitest';

// Comments may name what is avoided; only the rules count.
const rules = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
// Tests run from the repository root.
const SHEETS = ['styles.css', 'legacy.css'].map((name) => ({ name, css: rules(readFileSync(resolve('src/ui', name), 'utf8')) }));

/** What Chromium 85 does not support, and the version that brought it. */
const UNSUPPORTED: Array<[RegExp, string]> = [
  [/\binset:(?!\s*0\s*;)/, 'inset other than 0 (Chrome 87; write top/right/bottom/left)'],
  [/aspect-ratio\s*:/, 'aspect-ratio (Chrome 88)'],
  [/:is\(|:where\(/, ':is() / :where() (Chrome 88)'],
  [/:has\(/, ':has() (Chrome 105)'],
  [/@container|container-type/, 'container queries (Chrome 105)'],
  [/color-mix\(/, 'color-mix() (Chrome 111)'],
  [/@layer/, 'cascade layers (Chrome 99)'],
  [/:focus-visible/, ':focus-visible (Chrome 86)'],
  [/overflow:\s*clip/, 'overflow: clip (Chrome 90)'],
  [/\b(dvh|svh|lvh)\b/, 'dynamic viewport units (Chrome 108)'],
];

describe('trailer frames on the TV', () => {
  it('fills its box exactly: the TV draws video on its own layer and ignores clipping, so a bigger frame shows as a window', () => {
    const css = (SHEETS[0] as { css: string }).css;
    const rules = css.match(/\.yt[^{]*iframe\s*\{[^}]*\}/g) ?? [];
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) {
      expect(rule).not.toMatch(/transform|width:\s*(?!100%)\d|height:\s*(?!100%)\d/);
    }
  });
});

describe('tiles', () => {
  it('sit in the page\'s flow, and only the rows place theirs absolutely (by transform)', () => {
    const css = (SHEETS[0] as { css: string }).css;
    // Absolute tiles in a grid take no room: search results and a person's titles fell on each other.
    expect(css).toMatch(/(^|\n)\.tile \{ position: relative;/);
    expect(css).toMatch(/\.strip \.tile \{ position: absolute; left: 0; top: 0; \}/);
    expect(css).not.toMatch(/(^|\n)\.tile \{[^}]*position: absolute/);
  });
});

describe('stylesheets on Chromium 85', () => {
  for (const { name, css } of SHEETS) {
    it(`${name} uses nothing Chromium 85 lacks`, () => {
      const found = UNSUPPORTED.filter(([pattern]) => pattern.test(css)).map(([, what]) => what);
      expect(found).toEqual([]);
    });
  }
});

describe('lite builds, which turn animations off (src/ui/lite.ts)', () => {
  it('give every animation held at its end (forwards) that end outright, or it stays at its start', () => {
    const root = postcss.parse((SHEETS[0] as { css: string }).css);
    // Each @keyframes' last frame.
    const ends = new Map<string, Record<string, string>>();
    root.walkAtRules('keyframes', (at) => {
      const end: Record<string, string> = {};
      at.walkRules((r) => {
        if (/^(to|100%)$/.test(r.selector.trim())) r.walkDecls((d) => void (end[d.prop] = d.value));
      });
      ends.set(at.params.trim(), end);
    });
    // What the .lite rules set, by the selector they qualify.
    const lite = new Map<string, Record<string, string>>();
    root.walkRules((r) => {
      for (const s of r.selectors) {
        if (!s.startsWith('.lite ')) continue;
        const key = s.slice('.lite '.length);
        const set = lite.get(key) ?? {};
        r.walkDecls((d) => void (set[d.prop] = d.value));
        lite.set(key, set);
      }
    });
    const missing: string[] = [];
    root.walkDecls('animation', (d) => {
      const rule = d.parent as Rule;
      if (rule.parent?.type === 'atrule') return; // inside @media (reduced motion) or @keyframes
      for (const part of d.value.split(',').filter((p) => /\bforwards\b/.test(p))) {
        const end = ends.get(part.trim().split(/\s+/)[0] as string) ?? {};
        for (const s of rule.selectors) {
          for (const [prop, value] of Object.entries(end)) if (lite.get(s)?.[prop] !== value) missing.push(`.lite ${s} { ${prop}: ${value} }`);
        }
      }
    });
    expect(missing).toEqual([]);
  });
});
