# Changelog

What changed for a viewer, release by release. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/) (see [`docs/RELEASING.md`](docs/RELEASING.md)).

## [Unreleased]

### Added

- **A desktop app** (`npm run desktop`, `npm run desktop:pack`): the screens in a window on a Mac, filling
  a window of any shape and driven by mouse, trackpad or keyboard (a click chooses a title, the next opens
  it; the wheel, right-click and a click on a film do what the remote's keys do). Every file plays: a
  converter repackages it as it plays, and free copies from the Internet Archive play too. Trailers show
  without YouTube's own title and buttons. See `docs/desktop.md`. An early version: Mac only, not signed.
- **2021 TVs (Tizen 6.0, Chromium 76):** the TV app builds for a TV model chosen in `.env.local`
  (`TV_MODEL`, profiles in `tvs/`). On a 2021 Samsung TU7000 the layout no longer collapses to a blank
  screen (CSS `min()` and flex `gap` are rewritten for its browser), and a lighter mode for TVs short of
  memory turns off motion and trailer previews and keeps the engine's buffers small.
- **Faster starts on a slow connection** (set per TV model): the stream's own trackers are used, the piece
  a film starts or resumes at is fetched first, and fewer versions race.
- **Starting a film tries again:** if the engine does not answer, it is asked up to three times and then
  the next best version is tried, before an error is shown.
- **Checks for every TV model:** `npm run check:tvs` builds for each one and checks what its browser and
  its Node can run; `npm run check:tv` checks the app on a real TV; `npm run add:tv` writes a profile for
  a new one.

### Fixed

- **The engine starts reliably** when the app is opened again soon after closing: it waits for the old
  engine's port instead of failing with "The BingeIt engine did not start".
- **Resuming a film** waits for the part it resumes at, not the beginning, and a new film's start screen
  no longer shows the previous film's progress.

## [0.1.0] - 2026-12-05

The first public version: two apps from one codebase, running on a 2022 Samsung QN90B (Tizen 6.5).

### Added

- **The engine,** a background service on the TV: BitTorrent in JavaScript on the TV's Node 12, hashing on
  worker threads, peers found through trackers, DHT and peer exchange, and a ranged HTTP stream the TV's
  player reads. Download only.
- **A start-up race:** several versions of a title open at once, and the best one that plays without
  stalling is kept; the others stand by in case it fails later.
- **A cache that looks after itself:** cleaned by age and by a size budget, and shrunk when the TV's
  storage fills.
- **Browsing:** Home, Movies, TV and Anime tabs with Top 10, trending and genre rows; rows made from what
  was watched, liked and listed on this TV; filters by genre, rating, decade, cast and crew; My List.
- **Search** with a six-column on-screen keyboard beside the results.
- **Title pages:** seasons and episodes, cast and crew, a person's titles, more like this, trailers.
- **The player:** audio tracks and subtitles (SRT and WebVTT), seeking with a live picture of what is
  downloaded, resume, and Continue watching.
- **One design system** shared by every screen: tokens for colour, type, spacing and motion, in units that
  scale with the screen.
- **The TV app (`tv`):** the screens as web pages.
- **The TV-GL app (`tv-gl`):** the same screens drawn with WebGL from a worker thread, installed beside
  the TV app. Text from generated atlases, pictures decoded on their own thread at the size shown, and
  uploads to the GPU sized to fit a frame.
- **Held keys in TV-GL:** a held direction key glides at one speed, with the pictures ahead loaded in the
  direction of travel.
- **Tools for measuring on the TV:** frame timing around key presses, start-up timing, traces and
  profiles (`scripts/tv-lab/`).

### Known issues

- In TV-GL, after browsing quickly through many rows, pictures of rows already seen can be released and
  take a moment to come back.
- Tested on one TV model only.

[Unreleased]: https://github.com/dhanurk/bingeit/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/dhanurk/bingeit/releases/tag/v0.1.0
