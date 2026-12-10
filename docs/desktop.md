# The desktop app

`npm run desktop` opens BingeIt in a window on a computer: the `tv` app's screens, with the engine inside.
It is an Electron app (`scripts/desktop/main.mjs`); the pieces below are what make it more than a browser
tab.

## How it is put together

- **One process holds everything.** Electron's main process starts the engine (the same bundle the TV runs,
  `src/service/`) and a small web server for the built screens (`scripts/serve-app.mjs`), and opens a
  window on that server. The engine's cache lives in the app's own data folder.
- **The screens are the TV's.** The build is `node scripts/build.mjs --app desktop`
  (`src/shared/apps.json`): the same code as `tv`, with its own package, ports and storage.
- **Any window shape.** The screens take their size from two properties, the stage's width and height
  (`--canvas-w`, `--canvas-h`, `src/ui/design/tokens.ts`). The app sets them to the window's, so a taller
  window shows more rows and a wider one more tiles. Its side margin is a window's (48 units), not a
  television's (120).

## Pointer and keyboard

The screens are written for a remote: each keeps its own focus and answers arrows, OK and Back. The pointer
is turned into those keys (`src/ui/remote/pointer.ts`), so no screen knows of it:

- a click leads focus to what was clicked with arrows, then presses OK; on a title's tile the first click
  only chooses it (it widens) and the next opens it;
- the wheel is the arrows; the right button is Back;
- a click over a film that is not on a control pauses or plays it; a moving pointer brings the player's bar
  back, and a pointer at rest over a film is hidden.

## Playing every file

A browser's video element plays few of the files a title comes in. The app converts as it plays
(`scripts/desktop/remux.mjs`, with ffmpeg): the picture is copied as it is (H.264, HEVC, AV1 and VP9; any
other is encoded as H.264), the sound becomes stereo AAC, in MP4 fragments. The page's player
(`src/ui/player/remux-player.ts`) takes the length from a probe and seeks by asking for the stream again from
the new place, which takes a few seconds.

The converter opens only the engine on this computer and `https://archive.org/download/` (free copies,
`src/shared/catalog/free.ts`): never a file of the computer or another site.

## Trailers

YouTube draws its own title and buttons over its player for a few seconds. A page cannot reach into another
site's frame, but the app can: in YouTube's embed frames it hides everything but the picture. (The TV apps
cannot do this; the player there is a guest in Samsung's browser.)

## Testing it

```sh
BINGEIT_MUTED=1 BINGEIT_USERDATA=/tmp/bingeit-test npx electron scripts/desktop/main.mjs --remote-debugging-port=9333
```

starts a copy with no sound and its own data, beside an installed one, that a script can drive over the
debugging port.

## What is not done

Windows and Linux builds; signing and notarising the Mac app; hover effects; surround sound; faster skipping
within a film ([#7](https://github.com/dhanurk/bingeit/issues/7)); layouts made for narrow windows and touch (a phone).
