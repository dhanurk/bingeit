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
