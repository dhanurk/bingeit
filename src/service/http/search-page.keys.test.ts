// @vitest-environment jsdom
// The page's keys on their own: each page loaded adds its key listener to the document, so this file loads it once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEARCH_PAGE } from './search-page';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  (window as { bingeitStop?: boolean }).bingeitStop = true;
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  delete (window as { bingeitStop?: boolean }).bingeitStop;
});

type Answer = { ok: boolean; status: number; json?: () => Promise<unknown> };
const ok = (body?: unknown): Promise<Answer> => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
const never = () => new Promise<Answer>(() => {});

/**
 * The page as a browser runs it: its markup, then its script. `remote` answers what it sends to /api/remote;
 * `found` answers its requests for the TV's results, one call each (then they are held for ever).
 */
function open(remote: (body: string) => Promise<Answer>, found: Array<() => Promise<Answer>> = []) {
  const fetch = vi.fn((url: string, init?: { body: string }) => (url.startsWith('/api/companion') ? (found.shift() ?? never)() : remote(init?.body ?? '')));
  vi.stubGlobal('fetch', fetch);
  document.body.innerHTML = /<body>([\s\S]*)<script>/.exec(SEARCH_PAGE)?.[1] ?? '';
  new Function(/<script>([\s\S]*)<\/script>/.exec(SEARCH_PAGE)?.[1] ?? '')();
  const $ = (id: string) => document.getElementById(id) as HTMLInputElement;
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const search = async (words: string) => {
    $('q').value = words;
    $('f').dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
  };
  const sent = () => fetch.mock.calls.filter(([url]) => url === '/api/remote').map(([, init]) => init?.body);
  return { $, search, settle, fetch, sent };
}

describe('the search page\'s remote', () => {
  it('presses the TV\'s keys from its pad, and from the keyboard while the search box is not in use', async () => {
    const page = open(() => ok());
    (document.querySelector('.dpad .up') as HTMLButtonElement).click();
    (document.querySelector('[data-key="10009"]') as HTMLButtonElement).click();
    expect(document.querySelector('.dpad .up')?.classList.contains('pressed')).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(document.querySelector('.dpad .up')?.classList.contains('pressed')).toBe(false);
    const key = (k: string, extra: KeyboardEventInit = {}) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
    page.$('q').blur();
    for (const k of ['ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Escape', 'Backspace', ' ']) key(k);
    key('ArrowUp', { metaKey: true }); // a browser shortcut: left alone
    key('a'); // not a TV key
    page.$('q').focus();
    key('ArrowDown'); // typing: the box's own
    (document.querySelector('.dpad .ok') as HTMLButtonElement).focus();
    key('Enter'); // presses the focused button itself, as a browser does
    key(' ');
    await page.settle();
    expect(page.sent()).toEqual(['38', '10009', '40', '37', '39', '13', '10009', '10009', '10252']);
  });

});
