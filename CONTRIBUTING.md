# Contributing to BingeIt

Thank you for looking. Bug reports, measurements from other TVs and pull requests are all welcome.

## Before you start

- **A bug or an idea:** open an issue first, using the forms. For a bug, the TV model, the Tizen version,
  the app (TV or TV-GL) and its version matter most.
- **A security problem:** not in an issue. See [`SECURITY.md`](SECURITY.md).
- **A larger change:** open an issue describing it before writing code, so the direction is agreed.
  [`docs/ROADMAP.md`](docs/ROADMAP.md) says what the project is and is not aiming for.
- **The contributor agreement:** opening a pull request means agreeing to [`CLA.md`](CLA.md). It is short:
  you keep your copyright, and you let the project's owner license your contribution under any terms.

## Setting up

The README's install steps cover the tools: [for a TV](README.md#install-it-on-your-tv) (Tizen Studio) or
[for a Mac](README.md#run-it-on-your-mac) (only Node.js). You do not need a TV to work on most of the code:

```sh
npm install
npm test             # unit tests with coverage
npm run typecheck
npm run local:gl     # the WebGL app in a desktop browser, at http://127.0.0.1:5180
npm run desktop      # the desktop app, in a window
```

## How the code is written

- **Test first.** A failing test, then the code. Every module has its test beside it (`thing.ts`,
  `thing.test.ts`). A bug gets a test that reproduces it before the fix.
- **100% coverage** of statements, branches, functions and lines. `npm test` fails below it.
- **Types clean:** `npm run typecheck`.
- **The engine runs on Node 12.16** on the TV, and the screens on Chromium 85. For anything in
  `src/service/`, run `npm run check:node12`. For the screens, avoid web features newer than Chromium 85.
  Older TVs get their own build (`tvs/`): `npm run check:tvs` checks every model's.
- **No hardcoded sizes.** Every shared size is a design token in `src/ui/design/tokens.ts`, in design
  units on a 1920×1080 grid.
- **Smoothness is a requirement, not a polish step.** Motion never waits for the network or a decode
  ([`docs/loading.md`](docs/loading.md)). If your change touches what moves on screen, say in the pull
  request how you checked it, and on which device.
- **Never harm the TV:** nothing that loads native code, changes firmware or needs root; memory, flash
  and CPU use stay bounded.
- **Comments say why,** in plain words, where the code cannot.

## Pull requests

- Branch from `main`; keep a pull request to one idea.
- A commit message says what changed and why, in one line a reader can scan, with evidence in the body
  when there is a measurement.
- If a viewer would notice the change, add a line to **Unreleased** in `CHANGELOG.md`.
- The checks (`typecheck`, `test`, `check:node12`) must pass; CI runs them on every pull request.

## Licence

BingeIt is under the [PolyForm Noncommercial License 1.0.0](LICENSE). Contributions are accepted under
the agreement in [`CLA.md`](CLA.md).
