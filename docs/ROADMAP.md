# Roadmap

Where BingeIt is going. These are intentions, not promises: the order changes with what the TV shows.

## Principles

- **No server, no login, free.** Everything runs on the TV; nothing needs an account or a paid service.
- **Remote first.** Every screen works with arrows, OK and Back, from the sofa.
- **As smooth as the best streaming apps.** Motion is measured on the TV, frame by frame, and never waits
  for the network or a decode. A rough edge is a bug.
- **Never harm the TV.** Bounded memory and flash, no firmware changes, no root, no native code.
- **Proven technology,** and newer technology only where it earns its place.
- **Test-first, 100% coverage, small commits, checked on the TV.**

## Now

- **The WebGL app (`tv-gl`) on a par with the best apps on the same TV.** Holding a direction key should
  glide at one speed with every picture already there. Next in line: pictures of rows already seen stay
  available (keeping the downloaded files, releasing the furthest pictures first, a memory budget set from
  what the TV holds).
- **The desktop app** (`docs/desktop.md`): a Mac app that fills any window and plays every file. Next in line:
  faster skipping within a film (#7), hover effects, Windows and Linux, signing the Mac app.
- **Releases:** one version number for both apps, a changelog, tagged releases.

## Next

- **Our own player on Media Source Extensions,** with the TV's built-in player as the fallback: faster
  starts and seeks, and control over buffering.
- **Changing quality while playing,** when the download will not keep up.

## Later

- Layouts made for narrow windows and touch, so one build can serve a phone too.
- More TV models and Tizen versions tested.
- Subtitles: more sources, styling, timing correction.

## Not planned

- Accounts, sync through a server, or anything paid.
- Anything that needs root, changed firmware or native code on the TV.
