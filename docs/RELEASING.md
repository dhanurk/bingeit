# Versions and releases

## One version for every app

`package.json` holds the version. Every build of every app (`tv`, `tv-gl`, `desktop`) carries it: in the Tizen
package (`config.xml`), and in the engine's answer to `/api/health`. A version therefore names one state
of the code, whichever app it runs as.

Versions follow [Semantic Versioning](https://semver.org/). While the version starts with `0.`, anything
may change between minor versions:

- `0.x.0`: new features, or changes to how something works.
- `0.x.y`: fixes only.

## The changelog

`CHANGELOG.md` follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). A pull request that
changes what a viewer sees adds a line under **Unreleased**. A release moves those lines under its
version and date.

## Making a release

1. On `main`, with everything committed: move the **Unreleased** lines in `CHANGELOG.md` under the new
   version, and commit that.
2. Set the version and tag it:
   ```sh
   npm version minor      # or: patch. Updates package.json, commits, tags v0.x.0
   ```
3. Build both apps and check them:
   ```sh
   npm run release        # types, tests, the Node 12 check; then dist/release/bingeit-<app>-<version>.wgt
   ```
   Install each on a TV (`npm run install:tv`, `npm run install:tv-gl`) and check that it starts, browses
   and plays. Build the Mac app too (`npm run desktop:pack`) and check the same on it.
4. Publish:
   ```sh
   git push origin main --follow-tags
   ```
   The tag starts the release workflow, which checks the code again and creates the GitHub release with
   that version's changelog entry as its notes.

## Packages

`npm run release` signs the packages with your own certificate profile, so they install on TVs that
accept it. Releases on GitHub carry the source and the notes; anyone can build the packages from the tag
with the steps in the README.

`npm run release` packages the two TV apps. The Mac app is built with `npm run desktop:pack` and is not part of
the release script yet.

## Branches

`main` is always releasable: every commit on it passes the checks. Work happens on short-lived branches
merged by pull request. There are no long-lived branches per app: the apps are build targets of the same
code (`src/shared/apps.json`), so a fix reaches all of them at once.
