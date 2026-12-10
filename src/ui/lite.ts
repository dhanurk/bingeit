// A lighter page for a TV short of memory and paint time (a 2021 TU700D: Chromium 76, ~20-50 MB free). The build
// sets BINGEIT_LITE with BINGEIT_MEMORY=low; unset, every screen behaves as it always has.

/** Whether this build is the lighter one. */
export function isLite(env: string | undefined = import.meta.env.BINGEIT_LITE): boolean {
  return env === '1';
}

/** Marks the page, so the stylesheet can leave out what costs paint time (`.lite` rules in styles.css). */
export function markLite(root: { classList: { toggle(name: string, on: boolean): unknown } }, lite = isLite()): void {
  root.classList.toggle('lite', lite);
}

/** How often a film's position is saved while it plays: every 30 s on a lite build (each save writes the whole
 * watch history to storage), every 10 s otherwise. It is always saved when the film stops. */
export function progressEveryMs(lite = isLite()): number {
  return lite ? 30_000 : 10_000;
}
