# TV models

The code never asks which TV it is on: every adaptation is turned on by a setting (which browser to build for,
how much memory to expect, how fast downloads usually are). Each `.env` file here holds those settings for
one TV model. They carry no addresses, so they are committed. With no model chosen, the build is the default
one (Chromium 85, Node 12.16), the same as `samsung-qn90b-2022`.

Pick one in `.env.local`, which stays private:

```
TV=192.168.0.10
PROFILE=bingeit
TV_MODEL=samsung-tu7000-2021
```

`scripts/app.sh` loads `.env.local`, then `tvs/$TV_MODEL.env`, then `.env.local` again, so a setting in
`.env.local` always wins.

| Model | File | Platform | Checked on the TV |
|---|---|---|---|
| Samsung QN90B, 2022 (QN85QN90B) | `samsung-qn90b-2022.env` | Tizen 6.5, Chromium 85, Node 12.16.3 | the original TV (docs/tv-runtime.md) |
| Samsung TU7000, 2021 (UN55TU700DFXZA) | `samsung-tu7000-2021.env` | Tizen 6.0, Chromium 76, Node 12.4.0, ~23-70 MB free | `reports/samsung-tu7000-2021.md` |

## Checking

| Command | Needs | What it does |
|---|---|---|
| `npm run check:tvs` | nothing | Builds for every model and checks each build: no CSS or script the TV's browser cannot run, and the engine starts and streams on that TV's Node 12. ~10 s. Builds are kept in `dist/tvs/<model>/`. |
| `npm run check:tvs -- <model> --no-node` | nothing | One model, without the Node 12 run. |
| `npm run check:tv` | the TV on, in Developer Mode | The TV in `.env.local`: checks its model and Developer Mode, installs a development build, then checks on the TV that its Node and Chromium are the profile's, that no script errors, and how much memory is free. Writes `reports/<model>.md`. Leaves the development build on the TV (`npm run install:tv` puts the release back). |

Run `npm run check:tvs` after every change; run `npm run check:tv` on each TV you have before a release.

## Adding a TV

```
npm run add:tv -- <tv address> --use
npm run check:tv
```

`add:tv` reads the TV's model and year from the TV itself, and writes `tvs/samsung-<series>-<year>.env` from
what Samsung ships that year (Tizen version, Chromium version, Node where it is known), then checks the build.
`--use` points `.env.local` at it. `check:tv` then says what to change in the new file, if anything. Add a row
to the table above.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `BINGEIT_CHROME` | 85 | Browser version to build for. Below 84 flex `gap` is rewritten, below 79 CSS `min()`, below 76 polyfills are added. |
| `BINGEIT_MEMORY` | (normal) | `low`: smaller engine buffers, no hash workers, connection budget, lite UI (no motion, lazy images, no trailer previews). |
| `BINGEIT_BANDWIDTH_MBPS` | (built in) | Starting bandwidth guess, used to pick a quality before any measurement. |
| `BINGEIT_RACE_SIZE` | 5 | How many versions of a film race at start. |
| `NODE12` | v12.16.3 | The TV's Node version, for the Node 12 run in `check:tvs` and `check:node12`. |
