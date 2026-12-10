// Development builds: a companion page for a laptop or a phone on the same network, at
// http://<tv>:<port>/search. Words typed (or dictated with a phone keyboard's microphone) go to the TV's Search
// tab, as scripts/remote.sh search does; the titles the TV finds come back as posters (/api/companion), and
// choosing one opens it on the TV. A remote pad sends the TV's keys (/api/remote), as the laptop's arrow keys,
// Return, Esc and Space do when the search box is not in use. One layout for both: the pad beside the posters on
// a wide screen, pinned to the bottom on a phone.
export const SEARCH_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0a0a10">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="TV Search">
<title>BingeIt remote</title>
<style>
  :root { --night: #0a0a10; --panel: #15151e; --line: #2a2a38; --ink: #f2f2f5; --mute: #9b9bb0; --violet: #8b5cff; --violet-soft: #8b5cff33; --pad: 15rem; }
  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body { margin: 0; background: var(--night); color: var(--ink); font: 17px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  button, input { font: inherit; color: inherit; }
  :focus-visible { outline: 3px solid var(--violet); outline-offset: 2px; }
  .page { display: grid; grid-template-columns: minmax(0, 1fr) var(--pad); gap: 2.5rem; max-width: 84rem; margin: 0 auto; padding: 2.5rem 2rem 3rem; }
  h1 { font-size: 2.1rem; line-height: 1.15; letter-spacing: -0.02em; margin: 0 0 1.1rem; font-weight: 750; }
  form { display: flex; gap: .6rem; }
  input[type=search] { flex: 1; min-width: 0; font-size: 1.25rem; padding: .85rem 1.1rem; border-radius: .8rem; border: 2px solid var(--line); background: var(--panel); }
  input[type=search]:focus { outline: none; border-color: var(--violet); }
  .go { padding: .85rem 1.4rem; border-radius: .8rem; border: 0; background: var(--violet); color: #fff; font-weight: 700; cursor: pointer; }
  .go:disabled { opacity: .55; }
  #said { color: var(--mute); margin: .8rem 0 0; min-height: 1.45em; }
  #recent { list-style: none; padding: 0; margin: .9rem 0 0; display: flex; flex-wrap: wrap; gap: .45rem; }
  #recent button { border: 1px solid var(--line); background: transparent; border-radius: 99px; padding: .3rem .85rem; cursor: pointer; font-size: .92rem; }
  #recent button:hover { border-color: var(--mute); }
  #titles { list-style: none; padding: 0; margin: 1.8rem 0 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(9.5rem, 1fr)); gap: 1.4rem 1rem; }
  .title { display: block; width: 100%; padding: 0; border: 0; background: none; text-align: left; cursor: pointer; }
  .art { position: relative; display: block; aspect-ratio: 2 / 3; border-radius: .6rem; overflow: hidden; background: var(--panel); border: 2px solid transparent; }
  .art img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .art .alt { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; padding: .8rem; text-align: center; color: var(--mute); }
  .title:hover .art, .title:focus-visible .art { border-color: var(--mute); }
  .title:focus-visible { outline: none; }
  .title.sent .art { border-color: var(--violet); box-shadow: 0 0 0 4px var(--violet-soft); }
  .title.sent .art::after { content: "On the TV"; position: absolute; left: .5rem; bottom: .5rem; padding: .15rem .55rem; border-radius: 99px; background: var(--violet); color: #fff; font-size: .8rem; font-weight: 700; }
  .name { display: block; margin-top: .5rem; font-weight: 650; line-height: 1.25; }
  .meta { display: block; color: var(--mute); font-size: .88rem; }
  /* The remote: a slab like the one in the hand, the one bold thing on the page. */
  .remote { position: sticky; top: 2.5rem; align-self: start; display: grid; justify-items: center; gap: 1rem; padding: 1.4rem 1.2rem 1.6rem; border-radius: 2.2rem; background: linear-gradient(180deg, #1d1d29, #121219); border: 1px solid var(--line); }
  .remote h2 { margin: 0; font-size: .95rem; color: var(--mute); font-weight: 600; }
  .dpad { position: relative; width: 11rem; height: 11rem; border-radius: 50%; background: #0f0f16; border: 1px solid var(--line); }
  .dpad button { position: absolute; width: 3.6rem; height: 3.6rem; border: 0; border-radius: 50%; background: transparent; cursor: pointer; font-size: 1.3rem; color: var(--ink); }
  .dpad button:hover { background: #ffffff10; }
  .dpad .up { left: calc(50% - 1.8rem); top: .2rem; } .dpad .down { left: calc(50% - 1.8rem); bottom: .2rem; }
  .dpad .left { top: calc(50% - 1.8rem); left: .2rem; } .dpad .right { top: calc(50% - 1.8rem); right: .2rem; }
  .dpad .ok { left: calc(50% - 2.2rem); top: calc(50% - 2.2rem); width: 4.4rem; height: 4.4rem; background: var(--violet); color: #fff; font-weight: 750; font-size: 1.05rem; }
  .dpad .ok:hover { background: #9d76ff; }
  .row { display: flex; gap: .7rem; }
  .row button { min-width: 5.2rem; padding: .65rem .9rem; border-radius: 99px; border: 1px solid var(--line); background: #0f0f16; cursor: pointer; font-weight: 600; }
  .row button:hover { border-color: var(--mute); }
  .hint { margin: 0; color: var(--mute); font-size: .82rem; text-align: center; max-width: 12rem; }
  button.pressed { transform: scale(.94); }
  @media (max-width: 760px) {
    body { font-size: 16px; }
    .page { grid-template-columns: 1fr; gap: 0; padding: 1.2rem 1rem calc(13.5rem + env(safe-area-inset-bottom)); }
    h1 { font-size: 1.6rem; }
    #titles { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 1rem .7rem; }
    .name { font-size: .9rem; } .meta { font-size: .8rem; }
    .remote { position: fixed; left: 0; right: 0; bottom: 0; top: auto; grid-template-columns: auto auto; align-items: center; justify-content: center; gap: 1.2rem; padding: .9rem 1rem calc(.9rem + env(safe-area-inset-bottom)); border-radius: 1.6rem 1.6rem 0 0; }
    .remote h2, .hint { display: none; }
    .dpad { width: 10.5rem; height: 10.5rem; }
    .row { flex-direction: column; }
  }
  @media (prefers-reduced-motion: reduce) { button.pressed { transform: none; } }
</style>
</head>
<body>
<div class="page">
  <main>
    <h1>Find something to watch</h1>
    <form id="f" role="search">
      <input id="q" type="search" name="q" placeholder="Search films, series, people" autocomplete="off" autocapitalize="none" enterkeyhint="search" maxlength="100" autofocus aria-label="Search on the TV">
      <button class="go" id="go" type="submit">Search</button>
    </form>
    <p id="said" role="status">Type a title or a name. Results appear here and on the TV.</p>
    <ul id="recent" aria-label="Recent searches"></ul>
    <ul id="titles" aria-label="Titles found"></ul>
  </main>
  <aside class="remote" aria-label="Remote">
    <h2>Remote</h2>
    <div class="dpad">
      <button class="up" data-key="38" aria-label="Up">▲</button>
      <button class="left" data-key="37" aria-label="Left">◀</button>
      <button class="ok" data-key="13" aria-label="OK">OK</button>
      <button class="right" data-key="39" aria-label="Right">▶</button>
      <button class="down" data-key="40" aria-label="Down">▼</button>
    </div>
    <div class="row">
      <button data-key="10009">Back</button>
      <button data-key="10252" aria-label="Play or pause">Play ⏯</button>
    </div>
    <p class="hint">Arrow keys, Return, Esc and Space work too while the search box is not in use.</p>
  </aside>
</div>
<script>
  const $ = (id) => document.getElementById(id);
  const form = $('f'), q = $('q'), go = $('go'), said = $('said'), recentList = $('recent'), titlesList = $('titles');
  let recent = [];
  try { recent = JSON.parse(localStorage.getItem('bingeit-searches') || '[]'); } catch (e) {}
  let seen = 0, sentId = '';
  const post = (body) => fetch('/api/remote', { method: 'POST', body }).then((res) => { if (!res.ok) throw new Error('HTTP ' + res.status); });
  const unanswered = (e) => { said.textContent = 'The TV did not answer (' + e.message + '). Check that BingeIt is open on it.'; };

  function showRecent() {
    recentList.replaceChildren(...recent.map((words) => {
      const li = document.createElement('li'), b = document.createElement('button');
      b.type = 'button'; b.textContent = words; b.onclick = () => search(words);
      li.append(b); return li;
    }));
  }

  async function search(words) {
    words = words.trim();
    if (!words) return;
    go.disabled = true; said.textContent = 'Searching on the TV…';
    try {
      await post('search:' + words);
      recent = [words, ...recent.filter((r) => r !== words)].slice(0, 8);
      try { localStorage.setItem('bingeit-searches', JSON.stringify(recent)); } catch (e) {}
      showRecent(); q.value = '';
    } catch (e) { unanswered(e); }
    finally { go.disabled = false; }
  }

  function showTitles(found) {
    if (!found.query) return;
    said.textContent = found.titles.length === 0
      ? 'Nothing found for “' + found.query + '”. Try fewer words, or a person’s name.'
      : found.titles.length + (found.titles.length === 1 ? ' title' : ' titles') + ' for “' + found.query + '”. Choose one to open it on the TV.';
    titlesList.replaceChildren(...found.titles.map((t) => {
      const li = document.createElement('li'), b = document.createElement('button'), art = document.createElement('span');
      b.type = 'button'; b.className = 'title'; b.dataset.id = t.id; art.className = 'art';
      const alt = document.createElement('span'); alt.className = 'alt'; alt.textContent = t.name;
      if (t.poster) {
        // A poster that does not load gives way to the title's name.
        const img = document.createElement('img'); img.alt = ''; img.loading = 'lazy'; img.onerror = () => img.replaceWith(alt); img.src = t.poster;
        art.append(img);
      } else art.append(alt);
      const name = document.createElement('span'), meta = document.createElement('span');
      name.className = 'name'; name.textContent = t.name;
      meta.className = 'meta'; meta.textContent = [t.kind === 'series' ? 'Series' : t.kind === 'anime' ? 'Anime' : 'Film', t.year].filter(Boolean).join(', ');
      b.append(art, name, meta); b.onclick = () => open(t);
      li.append(b); return li;
    }));
  }

  async function open(title) {
    try {
      await post('open:' + title.id);
      sentId = title.id;
      for (const el of titlesList.querySelectorAll('.title')) el.classList.toggle('sent', el.dataset.id === sentId);
      said.textContent = 'Sent “' + title.name + '” to the TV. It opens there unless a film is playing; then press OK to play it.';
    } catch (e) { unanswered(e); }
  }

  // What the TV's Search tab finds, whoever typed it: asked again as soon as each answer comes.
  async function follow() {
    for (;;) {
      try {
        const res = await fetch('/api/companion?after=' + seen + '&hold=20000');
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const found = await res.json();
        if (found.n > seen) { seen = found.n; showTitles(found); }
      } catch (e) { await new Promise((r) => setTimeout(r, 2000)); } // the TV restarting, or an older build
      if (window.bingeitStop) return;
    }
  }

  function press(code, button) {
    if (button) { button.classList.add('pressed'); setTimeout(() => button.classList.remove('pressed'), 120); }
    post(String(code)).catch(unanswered);
  }
  for (const b of document.querySelectorAll('[data-key]')) b.addEventListener('click', () => press(b.dataset.key, b));
  const KEYS = { ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Enter: 13, Escape: 10009, Backspace: 10009, ' ': 10252 };
  document.addEventListener('keydown', (e) => {
    const typing = document.activeElement === q;
    const code = KEYS[e.key];
    if (typing || code === undefined || e.metaKey || e.ctrlKey || e.altKey) return;
    // Return and Space on a focused button press that button, not the TV's key.
    if ((e.key === 'Enter' || e.key === ' ') && document.activeElement && document.activeElement.tagName === 'BUTTON') return;
    e.preventDefault(); press(code, document.querySelector('[data-key="' + code + '"]'));
  });
  form.onsubmit = (e) => { e.preventDefault(); search(q.value); };
  showRecent();
  follow();
</script>
</body>
</html>
`;
