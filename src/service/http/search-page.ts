// Development builds: a page to search the TV from a phone or a laptop on the same network, at
// http://<tv>:<port>/search. It sends what is typed to the screens as scripts/remote.sh search does
// (POST /api/remote "search:<words>"). A phone's keyboard microphone makes it a voice search.
export const SEARCH_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>Search on the TV</title>
<style>
  body { margin: 0; min-height: 100vh; display: flex; align-items: flex-start; justify-content: center; font: 18px/1.4 system-ui, sans-serif; background: #0e0e14; color: #f2f2f5; }
  main { width: min(32rem, 100% - 2rem); margin-top: 12vh; }
  h1 { font-size: 1.6rem; margin: 0 0 1rem; }
  form { display: flex; gap: .5rem; }
  input { flex: 1; min-width: 0; font: inherit; font-size: 1.2rem; padding: .8rem 1rem; border-radius: .6rem; border: 2px solid #3a3a4a; background: #16161f; color: inherit; }
  input:focus { outline: none; border-color: #e50914; }
  button { font: inherit; font-weight: 700; padding: .8rem 1.2rem; border-radius: .6rem; border: 0; background: #e50914; color: #fff; cursor: pointer; }
  button:disabled { opacity: .5; }
  p { color: #a0a0b0; margin: .8rem 0 0; min-height: 1.4em; }
  ul { list-style: none; padding: 0; margin: 1.5rem 0 0; display: flex; flex-wrap: wrap; gap: .5rem; }
  li button { background: #23232f; font-weight: 500; }
</style>
</head>
<body>
<main>
  <h1>Search on the TV</h1>
  <form id="f">
    <input id="q" type="search" name="q" placeholder="Films, series, people" autocomplete="off" autocapitalize="none" enterkeyhint="search" maxlength="100" autofocus aria-label="What to search for">
    <button id="go" type="submit">Search</button>
  </form>
  <p id="said" role="status">Type, or tap the microphone on your phone's keyboard.</p>
  <ul id="recent" aria-label="Searched from here"></ul>
</main>
<script>
  const form = document.getElementById('f'), q = document.getElementById('q'), go = document.getElementById('go');
  const said = document.getElementById('said'), list = document.getElementById('recent');
  let recent = [];
  try { recent = JSON.parse(localStorage.getItem('bingeit-searches') || '[]'); } catch (e) {}
  function show() {
    list.replaceChildren(...recent.map((words) => {
      const li = document.createElement('li'), b = document.createElement('button');
      b.type = 'button'; b.textContent = words; b.onclick = () => send(words);
      li.append(b); return li;
    }));
  }
  async function send(words) {
    words = words.trim();
    if (!words) return;
    go.disabled = true; said.textContent = 'Sending…';
    try {
      const res = await fetch('/api/remote', { method: 'POST', body: 'search:' + words });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      said.textContent = 'On the TV: “' + words + '”. Pick a title with the remote.';
      recent = [words, ...recent.filter((r) => r !== words)].slice(0, 8);
      try { localStorage.setItem('bingeit-searches', JSON.stringify(recent)); } catch (e) {}
      show(); q.value = '';
    } catch (e) {
      said.textContent = 'The TV did not answer (' + e.message + '). Is BingeIt open on it?';
    } finally { go.disabled = false; q.focus(); }
  }
  form.onsubmit = (e) => { e.preventDefault(); send(q.value); };
  show();
</script>
</body>
</html>
`;
