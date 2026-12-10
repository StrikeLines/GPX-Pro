# GPX Pro: project context

Notes for working on GPX Pro, especially on the Mac. The repo is public: keep anything private out of this file.

## What it is

A free desktop program from StrikeLines for managing very large waypoint lists copied from marine GPS units
(Garmin, Lowrance/Simrad, Humminbird), shown on NOAA charts or satellite imagery. Performance with tens of
thousands of waypoints is the main point. A 50,000-waypoint GPX opens in about 2 s, and 100,000 in about 6 s.

- Repo: https://github.com/StrikeLines/GPX-Pro (public, branch `main`). Releases carry the Windows installer
  and portable zip. The latest release is 1.8.0.
- Users: fishermen, divers and side-scan sonar surveyors. The README is user-facing only (features,
  download link, screenshots). Keep developer material out of it.
- The owner prefers plain, short explanations and testing against real files.

## Stack and layout

- Electron 33 with Leaflet 1.9.4 (canvas renderer), plain JavaScript, no bundler or framework.
  `asar: false` in packaging.
- `main.js`: window, menus, file reading/writing, IPC, overlay file serving (`gpxpro-ov://` custom protocol).
- `preload.js`: the `window.api` bridge, including `platform`.
- `src/app.js`: the whole UI (map, list, properties panel, tools, commands).
- `src/gpx.js`: GPX engine (parse/write, geodesy on WGS84, convert, simplify, line colours).
- `src/formats.js`: third-party formats (Garmin ADM, Lowrance USR v2–6, Humminbird HWR/HT, KML/KMZ).
- `src/overlays.js`: KML/KMZ image overlays and super-overlays (Regions with level of detail, NetworkLinks,
  rotated images, gx:LatLonQuad drawn with a CSS homography).
- `src/zip.js`: minimal ZIP reader/writer with random access (ZIP64), so huge KMZ mosaics aren't read whole.
- `src/labels.js` (label decluttering), `src/symbols.js` (symbol to colour and shape).
- `installer/installer.nsi`: Windows NSIS installer with per-user install and file associations for
  .gpx/.adm/.usr/.hwr/.ht/.kmz (deliberately not .kml).
- `build.js`: Windows package. `build-mac.js`, `mac/entitlements.plist` and `mac/BUILD.md` hold the Mac build.
- `docs/screenshots/`: README images, made from the public Florida artificial reef lists only. The owner's
  own spots and client side-scan surveys must never appear in anything public.

## Tests

    npm test                                        # unit tests: gpx, labels, symbols, formats, overlays
    mkdir -p /tmp/smoke && npx electron test/smoke.js test/sample.gpx /tmp/smoke   # end-to-end in the real window

The smoke test needs both arguments, and the output folder must exist. It prints `SMOKE TEST PASSED` and
drives the real app through `window.__app` (state, run, select, loadFiles, map, overlays). Some checks send
real mouse events, so they can be timing-sensitive on a new machine.

## Mac port status (December 2026)

Done on Windows and pushed (commit ca75669). It is not yet built or tested on a Mac.

- `open-file` event (Finder, Open With, Dock drop, files opened before the app is ready). The app stays in the
  Dock with no window, and `activate` reopens one.
- Mac app menu (About, Services, Hide, Quit), Window menu, `&` mnemonics stripped, Close instead of Exit,
  Cmd+Shift+Z redo.
- In app.js: `isMac`, `addKey(e)` (Ctrl or Cmd adds to a selection, because Ctrl-click is right-click on a Mac),
  Backspace deletes the selection on a Mac, and `keyText()` rewrites shortcut names in status, menu hints and
  help (Ctrl to Cmd, Ctrl+Y to Cmd+Shift+Z, Del to Delete).
- `build-mac.js`: universal app (arm64 + x64 via @electron/universal), bundle id `com.strikelines.gpxpro`,
  Finder document types with imported UTIs (KML rank Alternate, the rest Default), hardened runtime with
  entitlements, Developer ID signing (osx-sign finds the identity, or use `MAC_SIGN_IDENTITY`), notarization
  through the keychain profile `gpx-pro-notary` (`NOTARY_PROFILE`), then a .dmg made with hdiutil, which is
  signed, notarized, stapled and checked with spctl. `NO_NOTARIZE=1` signs only.

Next steps on the Mac:

1. `npm install`, `npm test`, then run from source with `npm start` and work through the checklist in
   `mac/BUILD.md`.
2. One-time signing setup from `mac/BUILD.md`. The owner stores the notary credentials themselves with
   `xcrun notarytool store-credentials`. Never handle the Apple ID password or app-specific password.
3. `NO_NOTARIZE=1 npm run package:mac` for a first test, then a full `npm run package:mac`.
4. Fix whatever comes up. Likely areas: menu template on darwin, file-type registration (check with
   `mdls` or Get Info > Open with), trackpad gestures, and smoke-test timings.
5. Not done yet: an app icon (none on either platform; a Mac one would be `.icns` passed as `icon` to
   packager), and a GitHub Actions build.

## Conventions and gotchas

- Commits: `git -c user.name=Claude -c user.email=noreply@anthropic.com commit ...`, with messages ending in
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Push to `main`, but only when the owner asks.
- Windows releases are built on the Windows PC (NSIS + Compress-Archive) and published through the GitHub
  API. A Mac .dmg can be added to an existing release with
  `gh release upload <tag> dist/GPX-Pro-<version>-mac.dmg`.
- Version lives in `package.json` (and `package-lock.json`). Bump both for a release.
- On Windows several files are checked out with CRLF line endings. This copy is LF. Keep the existing
  endings when editing.
- Third-party format parsers were checked against the owner's real files from chartplotters, to within about
  1 cm (ADM, USR) and 0.6 m (HWR). Don't change the decoding without re-checking. Known facts:
  - USR trail point flag 3 starts a new segment, and altitude 0 means unset.
  - HWR time 946684800 means none.
  - Lowrance v4 icon numbers map to names (7 dropoff, 8 hole, 9 hump, 12 rocks, 38 fish, 40 diveflag, and
    so on).
- Line colours are Garmin's 16 `gpxx:DisplayColor` values. KML styles are mapped to the nearest one, and
  GPX Pro's own KML style ids start with `gpxpro-` so they aren't read back as colours.
- Leaflet in a hidden or background window: an animated zoom can finish late and undo a later `fitBounds`.
  Use `animate: false` and wait for `zoomend` when `map._animatingZoom`.
- Settings migrate from the old name "GPX Workbench" (before 1.5.0) on first start.
