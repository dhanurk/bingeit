// @vitest-environment jsdom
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

const titles = () => [...document.querySelectorAll<HTMLButtonElement>('#titles .title')];
const dune = { n: 1, query: 'dune', titles: [{ id: 'tt1', kind: 'movie', name: 'Dune', year: '2021', poster: 'https://p/1' }, { id: 'tt2', kind: 'series', name: 'Dune: Prophecy', year: '2024' }, { id: 'k1', kind: 'anime', name: 'Dune Anime' }] };

describe('the search page', () => {
  it('sends what is typed to the TV, clears the box, and lists it to send again', async () => {
    const page = open(() => ok());
    await page.search('  dune part two ');
    expect(page.sent()).toEqual(['search:dune part two']);
    expect(page.$('said').textContent).toBe('Searching on the TV…');
    expect(page.$('q').value).toBe('');
    await page.search('blade runner');
    const recent = () => [...document.querySelectorAll('#recent button')].map((b) => b.textContent);
    expect(recent()).toEqual(['blade runner', 'dune part two']);
    (document.querySelectorAll('#recent button')[1] as HTMLButtonElement).click(); // dune again, from the list: first now
    await page.settle();
    expect(recent()).toEqual(['dune part two', 'blade runner']);
    expect(JSON.parse(localStorage.getItem('bingeit-searches') as string)).toEqual(['dune part two', 'blade runner']);
  });

  it('shows what the TV found as posters, a name where there is no poster or it does not load', async () => {
    const page = open(() => ok(), [() => ok(dune)]);
    await page.settle();
    expect(page.fetch).toHaveBeenCalledWith('/api/companion?after=0&hold=20000');
    expect(page.$('said').textContent).toBe('3 titles for “dune”. Choose one to open it on the TV.');
    expect(titles().map((t) => [t.querySelector('.name')?.textContent, t.querySelector('.meta')?.textContent])).toEqual([
      ['Dune', 'Film, 2021'],
      ['Dune: Prophecy', 'Series, 2024'],
      ['Dune Anime', 'Anime'],
    ]);
    const img = titles()[0]!.querySelector('img') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('https://p/1');
    expect(titles()[1]!.querySelector('.alt')?.textContent).toBe('Dune: Prophecy');
    img.dispatchEvent(new Event('error'));
    expect(titles()[0]!.querySelector('.alt')?.textContent).toBe('Dune');
    expect(page.fetch).toHaveBeenLastCalledWith('/api/companion?after=1&hold=20000'); // asks for newer ones
  });

  it('says how many it found, one or none, and keeps the last results when an answer brings nothing newer', async () => {
    const one = { n: 2, query: 'heat', titles: [{ id: 'h', kind: 'movie', name: 'Heat' }] };
    const page = open(() => ok(), [() => ok({ n: 1, query: 'zzz', titles: [] }), () => ok(one), () => ok(one), () => ok({ n: 0, query: '', titles: [] })]);
    await page.settle();
    expect(page.$('said').textContent).toBe('1 title for “heat”. Choose one to open it on the TV.');
    expect(titles()).toHaveLength(1);
    const none = open(() => ok(), [() => ok({ n: 1, query: 'zzz', titles: [] })]);
    await none.settle();
    expect(none.$('said').textContent).toBe('Nothing found for “zzz”. Try fewer words, or a person’s name.');
  });

  it('opens a title on the TV when it is chosen, and marks it', async () => {
    const page = open(() => ok(), [() => ok(dune)]);
    await page.settle();
    titles()[1]!.click();
    await page.settle();
    expect(page.sent()).toEqual(['open:tt2']);
    expect(titles().map((t) => t.classList.contains('sent'))).toEqual([false, true, false]);
    expect(page.$('said').textContent).toBe('Sent “Dune: Prophecy” to the TV. It opens there unless a film is playing; then press OK to play it.');
  });

  it('sends nothing for an empty box, and says when the TV does not answer', async () => {
    const page = open(() => Promise.reject(new TypeError('Failed to fetch')));
    await page.search('   ');
    expect(page.sent()).toEqual([]);
    await page.search('dune');
    expect(page.$('said').textContent).toBe('The TV did not answer (Failed to fetch). Check that BingeIt is open on it.');
    expect(page.$('go').disabled).toBe(false);
    const refused = open(() => Promise.resolve({ ok: false, status: 404 }), [() => ok(dune)]);
    await refused.settle();
    titles()[0]!.click();
    await refused.settle();
    expect(refused.$('said').textContent).toBe('The TV did not answer (HTTP 404). Check that BingeIt is open on it.');
  });

  it('asks again 2 s after the TV did not answer for results, or answered as an older build would', async () => {
    const page = open(() => ok(), [() => Promise.reject(new TypeError('Failed to fetch')), () => Promise.resolve({ ok: false, status: 404 }), () => ok(dune)]);
    await page.settle();
    const asked = () => page.fetch.mock.calls.filter(([url]) => url.startsWith('/api/companion')).length;
    expect(asked()).toBe(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(asked()).toBe(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(asked()).toBe(4); // the third answered, and the next asked for at once
    expect(titles()).toHaveLength(3);
  });

  it('starts with no recent searches when what was kept cannot be read', () => {
    localStorage.setItem('bingeit-searches', 'not json');
    open(() => ok());
    expect(document.querySelectorAll('#recent li')).toHaveLength(0);
  });
});
