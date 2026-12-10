// The TV web engine the screens are built for. Chromium 85 (Tizen 6.5) unless BINGEIT_CHROME names
// another version, e.g. BINGEIT_CHROME=69 for a 2020 TV on Tizen 5.5. esbuild lowers syntax to it;
// newer built-in methods are not lowered (src/ui/chromium85.test.ts).
const version = process.env.BINGEIT_CHROME ?? '85';
if (!/^\d+$/.test(version)) throw new Error(`BINGEIT_CHROME: expected a Chromium version number, got "${version}"`);
export const chromeTarget = `chrome${version}`;
export const chromeVersion = Number(version);

// Built-ins the screens use that esbuild does not lower, for engines older than Chromium 76 (2020 TVs and
// earlier). An inline script that runs before the app's own.
export const legacyPolyfills = `<script>(function (g) {
  if (typeof globalThis === 'undefined') g.globalThis = g;
  if (!Object.fromEntries) Object.fromEntries = function (entries) { var o = {}; for (var e of entries) o[e[0]] = e[1]; return o; };
  if (!g.queueMicrotask) g.queueMicrotask = function (f) { Promise.resolve().then(f).catch(function (e) { setTimeout(function () { throw e; }); }); };
})(typeof self !== 'undefined' ? self : this);</script>
    `;

// CSS min() arrived in Chromium 79. The design unit is `min(100vw / 1920, 100vh / 1080)`
// (src/ui/design/tokens.ts); before 79 the whole layout collapses. A TV screen is 16:9, where both sides
// are equal, so an older engine gets the width alone. Rewrites the unit in source (tokens.ts) and in
// built text (the launch screen's inline styles).
export const lowerUnit = chromeVersion < 79;
const UNIT_MIN = /min\(calc\(100vw \/ ([^()]+)\), calc\(100vh \/ [^()]+\)\)/g;
export const withLowerUnit = (text) => (lowerUnit ? text.replace(UNIT_MIN, 'calc(100vw / $1)') : text);
/** The same as a Vite plugin, for the page's and the worker's builds. */
export const lowerUnitPlugin = () => ({
  name: 'bingeit-lower-unit',
  enforce: 'pre',
  transform(code, id) {
    if (!lowerUnit || !id.endsWith('/src/ui/design/tokens.ts')) return null;
    const out = withLowerUnit(code);
    if (out === code) throw new Error('lower-unit: the design unit in tokens.ts was not found; update UNIT_MIN in scripts/chrome-target.mjs');
    return { code: out, map: null };
  },
});

// Flexbox `gap` arrived in Chromium 84 (grid gap long before). On an older engine every flex container with a
// gap gets the same space as margins between its items: on the left of each item but the first in a row, on
// top in a column. Exact for one line of items; a wrapping row (.meta) only loses the gap between its lines.
// The added rule follows its container's, so an item's own later margin (margin-left: auto) still wins.
// Items placed with position: absolute ignore gap, but not margins: the row's tiles (.strip .tile, placed by
// transform) would each shift by a gap, so items a stylesheet rule makes absolute are left out with :not().
export const lowerFlexGap = chromeVersion < 84;
const splitTop = (value) => {
  const parts = [];
  let depth = 0, word = '';
  for (const c of value.trim()) {
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (/\s/.test(c) && depth === 0) { if (word) parts.push(word); word = ''; } else word += c;
  }
  if (word) parts.push(word);
  return parts;
};
export const flexGapPlugin = () => ({
  postcssPlugin: 'bingeit-flex-gap',
  Once(root) {
    if (!lowerFlexGap) return;
    // "S .x { position: absolute }": in container S, items with the simple selector .x are placed absolutely.
    const absolute = new Map();
    root.walkRules((rule) => {
      if (!rule.nodes.some((n) => n.type === 'decl' && n.prop === 'position' && n.value.trim() === 'absolute')) return;
      for (const selector of rule.selectors) {
        const m = /^(.+?)\s*(?:>\s*|\s+)([.#]?[\w-]+)$/.exec(selector.trim());
        if (m) absolute.set(m[1].trim(), [...(absolute.get(m[1].trim()) ?? []), m[2]]);
      }
    });
    root.walkRules((rule) => {
      const decls = rule.nodes.filter((n) => n.type === 'decl');
      const get = (prop) => [...decls].reverse().find((d) => d.prop === prop)?.value;
      const display = get('display');
      if (!display || !/^(inline-)?flex$/.test(display.trim())) return;
      const [rowGap, colGap = rowGap] = get('gap') ? splitTop(get('gap')) : [get('row-gap'), get('column-gap')];
      const column = /^column/.test((get('flex-direction') ?? get('flex-flow') ?? '').trim());
      const space = column ? rowGap : colGap;
      if (!space || space === '0' || space === 'normal') return;
      const selector = rule.selectors.map((s) => `${s} > * + *${(absolute.get(s) ?? []).map((x) => `:not(${x})`).join('')}`).join(', ');
      // A copy of the container's rule, so the new one keeps its source (PostCSS warns otherwise).
      rule.cloneAfter({ selector }).removeAll().append(decls[0].clone({ prop: column ? 'margin-top' : 'margin-left', value: space, important: false }));
    });
  },
});
flexGapPlugin.postcss = true;
