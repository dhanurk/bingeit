# Third-party notices

BingeIt is licensed under the PolyForm Noncommercial License 1.0.0 (see `LICENSE`). It includes or is
built with the following works, each under its own licence.

## Fonts (bundled in `src/ui/fonts/`)

| Font | Copyright | Licence |
|---|---|---|
| Bricolage Grotesque | 2022 The Bricolage Grotesque Project Authors | SIL Open Font License 1.1 (`src/ui/fonts/licenses/bricolagegrotesque-OFL.txt`) |
| Manrope | 2018 The Manrope Project Authors | SIL Open Font License 1.1 (`src/ui/fonts/licenses/manrope-OFL.txt`) |
| Fraunces | 2018 The Fraunces Project Authors | SIL Open Font License 1.1 (`src/ui/fonts/licenses/fraunces-OFL.txt`) |

The text atlases in `src/tv/fonts/sdf/` are generated from these fonts.

## Libraries (installed by `npm install`, bundled into the built app)

| Library | Licence |
|---|---|
| solid-js, @solidjs/router | MIT |
| @solidtv/renderer, @solidtv/solid | Apache-2.0 |
| bittorrent-protocol, parse-torrent, torrent-discovery, ut_metadata, ut_pex, bitfield | MIT |

The desktop app is built with Electron (MIT) and carries a copy of ffmpeg as a separate program
(GPL-3.0-or-later, from the ffmpeg-static package; its licence is beside it in the app).

Each library's full licence text is in its folder under `node_modules/` after `npm install`.
`scripts/renderer-patches.mjs` changes a few lines of `@solidtv/renderer` and `@solidtv/solid` at build
time; the changes are listed in that file.

## Services

BingeIt holds no films, series or subtitles. At run time it asks public, third-party services for
catalogue data, artwork, sources and subtitles (see the README). They are not part of this project and
have their own terms.

This product uses the TMDB API but is not endorsed or certified by TMDB. Film and series data, posters and
backdrops come from TMDB.
