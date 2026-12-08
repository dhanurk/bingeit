# BingeIt

[![CI](https://github.com/dhanurk/bingeit/actions/workflows/ci.yml/badge.svg)](https://github.com/dhanurk/bingeit/actions/workflows/ci.yml)
[![Licence: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/licence-PolyForm%20Noncommercial%201.0.0-blue)](LICENSE)

A streaming app for Samsung Tizen TVs. Browse films, series and anime with the TV's remote and play them
on the TV itself. Everything runs on the TV: there is no server, no account and nothing to pay for.

> **Status: early development (0.x).** Both apps have known issues and are being worked on. So far they
> have been built and tested on two TVs, a 2022 Samsung QN90B (Tizen 6.5) and a 2021 Samsung TU7000
> (Tizen 6.0, the TV app; see [`tvs/`](tvs/README.md)); other models are untested.

## What it does

- **Home, Movies, TV and Anime tabs** with Top 10 rows, trending and genre rows, and rows made from what
  was watched, liked and listed on this TV. Nothing about you leaves the TV.
- **Filters** by genre, rating, decade, cast and crew; **search** with an on-screen keyboard built for
  the remote; **My List**.
- **Title pages** with seasons and episodes, cast, and more like this.
- **Playback on the TV's own player:** the engine starts several versions of a title at once and keeps the
  best one that plays without stalling. Audio tracks, subtitles, resume and Continue watching.
- **A bounded footprint:** the cache cleans itself by age and size, memory and flash use are capped, and
  the app never needs root or changed firmware.

## Two apps

The same code builds two apps. They install side by side, each with its own name, storage and settings.

| App | On the TV | Screens |
|---|---|---|
| `tv` | BingeIt | Web pages (HTML and CSS). |
| `tv-gl` | BingeIt WebGL | Drawn with WebGL from a worker thread, aiming for smoother motion. |

Both are under development.

Why there are two, and how the WebGL one is built: [`docs/tv-rendering.md`](docs/tv-rendering.md).

## Install it on your TV

You need a Samsung TV running Tizen 5.0 or later, a computer on the same network, and about 20 minutes
the first time.

1. **Install the tools.** [Node.js 26](https://nodejs.org/) and
   [Tizen Studio](https://developer.tizen.org/development/tizen-studio/download) with its *TV Extensions*
   package (Tizen Studio > Package Manager > Extension SDK).
2. **Create a certificate.** In Tizen Studio open Tools > Certificate Manager and create a profile named
   `bingeit`. A Tizen certificate was enough for the TV this is tested on.
3. **Turn on Developer Mode on the TV.** Open Apps, press `1` `2` `3` `4` `5` on the remote, switch
   Developer mode on, enter your computer's IP address, and restart the TV.
4. **Get the code and tell it where the TV is.**
   ```sh
   git clone https://github.com/dhanurk/bingeit.git
   cd bingeit
   npm install
   ```
   The first install asks for your TV's IP address and certificate profile and keeps them in
   `.env.local`, a file that is never committed. (Or write it yourself from `.env.example`.) For a TV other
   than a 2022 one, add `TV_MODEL` there too: [`tvs/README.md`](tvs/README.md) lists the models and adds
   new ones (`npm run add:tv`). If Tizen
   Studio is not in your home folder, set `TIZEN` and `SDB` to its `tizen` and `sdb` tools there too.
5. **Install an app.**
   ```sh
   npm run install:tv-gl    # BingeIt WebGL
   npm run install:tv       # BingeIt
   ```

The app appears in the TV's app list and opens by itself after the install.

## Development

```sh
npm test               # unit tests; 100% coverage is required
npm run typecheck
npm run check:node12   # builds, then runs the engine on the TV's own runtime, Node 12.16.3
npm run local:gl       # the WebGL app in a desktop browser, at http://127.0.0.1:5180
npm run local          # the web-page app, the same way
npm run dev:tv-gl      # a development build onto the TV
```

A development build can be driven and read from the computer: `scripts/remote.sh down down ok` presses
keys, and the engine answers on the network with its log and status. A release build
(`npm run install:*`) keeps the engine on the TV's loopback address and has none of this.

### Layout

| Path | What is there |
|---|---|
| `src/service/` | The engine: the app's background service. Torrents, the cache, the stream the player reads. One CommonJS file for the TV's Node 12.16. |
| `src/ui/` | The screens of `tv`, a SolidJS app for the TV's Chromium 85; the design tokens every screen shares. |
| `src/tv/`, `src/host/` | The screens of `tv-gl`: drawn by a worker (`src/tv/`), with a thin page that hosts it (`src/host/`). |
| `src/playback/`, `src/shared/` | Choosing what to play; what the engine and the screens agree on. |
| `scripts/` | Building, installing, releasing, and measuring on the TV (`scripts/tv-lab/`). |
| `docs/` | How it works and why. |

### Documents

- [`docs/tv-runtime.md`](docs/tv-runtime.md): what the TV can and cannot do, measured.
- [`docs/tv-rendering.md`](docs/tv-rendering.md): drawing the screens with WebGL from a worker.
- [`docs/loading.md`](docs/loading.md): loading that never costs a frame.
- [`docs/RELEASING.md`](docs/RELEASING.md): versions and releases.
- [`docs/ROADMAP.md`](docs/ROADMAP.md): principles and what is next.

## Contributing

Bug reports and pull requests are welcome. Start with [`CONTRIBUTING.md`](CONTRIBUTING.md). Security
problems go through the private channel in [`SECURITY.md`](SECURITY.md).

## Content and the law

BingeIt holds no films, series or subtitles and runs no servers. It asks public, third-party services for
what it shows and plays: Cinemeta and Kitsu for the catalogue and artwork, Torrentio for sources,
OpenSubtitles for subtitles, YouTube for trailers. Playback uses the BitTorrent network. What is available
through them is outside this project's control, and what is legal to watch depends on where you are. You
are responsible for how you use it.

## Licence

[PolyForm Noncommercial 1.0.0](LICENSE): you may use, change and share BingeIt for any noncommercial
purpose. Commercial use is not allowed. The bundled fonts and the libraries have their own licences:
[`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).
