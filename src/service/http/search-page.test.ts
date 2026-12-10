// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SEARCH_PAGE } from './search-page';

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

/** The page as a phone's browser runs it: its markup, then its script, with the TV's answers given by `answer`. */
function open(answer: (body: string) => Promise<{ ok: boolean; status: number }>) {
  const fetch = vi.fn((_url: string, init: { body: string }) => answer(init.body));
  vi.stubGlobal('fetch', fetch);
  document.body.innerHTML = /<body>([\s\S]*)<script>/.exec(SEARCH_PAGE)?.[1] ?? '';
  new Function(/<script>([\s\S]*)<\/script>/.exec(SEARCH_PAGE)?.[1] ?? '')();
  const $ = (id: string) => document.getElementById(id) as HTMLInputElement;
  const search = async (words: string) => {
    $('q').value = words;
    $('f').dispatchEvent(new Event('submit', { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
  };
  return { $, search, fetch };
}

describe('the search page', () => {
  it('sends what is typed to the TV as a laptop search, then clears the box and lists it to send again', async () => {
    const page = open(() => Promise.resolve({ ok: true, status: 200 }));
    await page.search('  dune part two ');
    expect(page.fetch).toHaveBeenCalledWith('/api/remote', { method: 'POST', body: 'search:dune part two' });
    expect(page.$('said').textContent).toBe('On the TV: “dune part two”. Pick a title with the remote.');
    expect(page.$('q').value).toBe('');
    await page.search('blade runner');
    const recent = () => [...document.querySelectorAll('#recent button')].map((b) => b.textContent);
    expect(recent()).toEqual(['blade runner', 'dune part two']);
    (document.querySelectorAll('#recent button')[1] as HTMLButtonElement).click(); // dune again, from the list: first now
    await new Promise((r) => setTimeout(r, 0));
    expect(recent()).toEqual(['dune part two', 'blade runner']);
    expect(JSON.parse(localStorage.getItem('bingeit-searches') as string)).toEqual(['dune part two', 'blade runner']);
  });

  it('sends nothing for an empty box, and says when the TV does not answer', async () => {
    const page = open(() => Promise.reject(new TypeError('Failed to fetch')));
    await page.search('   ');
    expect(page.fetch).not.toHaveBeenCalled();
    await page.search('dune');
    expect(page.$('said').textContent).toBe('The TV did not answer (Failed to fetch). Is BingeIt open on it?');
    const refused = open(() => Promise.resolve({ ok: false, status: 404 }));
    await refused.search('dune');
    expect(refused.$('said').textContent).toBe('The TV did not answer (HTTP 404). Is BingeIt open on it?');
    expect(refused.$('go').disabled).toBe(false);
  });
});
