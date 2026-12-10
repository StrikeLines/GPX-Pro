# GPX Pro

**Fast waypoint management for marine GPS users.** GPX Pro is a free Windows and Mac program for opening, cleaning up and organizing big waypoint lists from Garmin, Lowrance, Simrad and Humminbird units. It shows them on NOAA nautical charts or satellite imagery.

**[Download the latest version](https://github.com/StrikeLines/GPX-Pro/releases/latest)**: get `GPX-Pro-Setup-<version>.exe` (Windows installer), the portable Windows `.zip`, or `GPX-Pro-<version>-mac.dmg` (Mac).

![Every Florida public reef, 2,872 waypoints, on the NOAA chart](docs/screenshots/overview.png)

## Built for big lists

- **Fast:** tens of thousands of waypoints open in seconds. A 50,000-waypoint file opens in about 2 seconds, and the map stays smooth while you pan and zoom.
- **Readable:** name labels never pile up. More names appear as you zoom in.
- **Organized:** folders, sorting (name, symbol, time, depth, position) and a quick filter by name.
- **Box Select:** select a whole area of spots at once, then move them to a folder, change their symbol, export them or delete them in one step.

![Box Select a reef area, then right-click for Change Symbol, Move to Folder and more](docs/screenshots/select.png)

## Reads your chartplotter's files

Open or drag in files straight from your unit's card:

| Brand | Files |
|---|---|
| Garmin | `.adm` (chartplotter user data), `.gpx` |
| Lowrance / Simrad / B&G | `.usr` |
| Humminbird | `.hwr`, `.ht` |
| Google Earth | `.kml`, `.kmz` |

GPX Pro reads waypoints, routes and tracks, keeping depths and symbols. It saves standard GPX that every chartplotter and mapping program reads, and can export KML or KMZ for Google Earth.

## Edit with the chart under you

![Edit a waypoint's name, position, symbol and notes in the side panel](docs/screenshots/edit.png)

- **Editing:** click any waypoint to change its name, position, symbol, folder or notes. Undo and redo cover everything.
- **Map choices:** NOAA nautical chart, satellite imagery, NOAA ENC and ocean maps, or add your own map layers.
- **Routes and tracks:** build routes from waypoints, convert tracks to routes and back, simplify, reverse and join them.
- **Line colours:** give tracks and routes Garmin's display colours, which show the same on your chartplotter.
- **Measuring and grids:** measure distances and areas, and lay out survey grids of waypoints.
- **Side-scan overlays:** view side-scan pictures and large tiled mosaics saved as KML / KMZ right under your spots.
- **Sharing:** copy and paste spots between files and other programs.

## Install

### Windows

1. Download `GPX-Pro-Setup-<version>.exe` from the **[latest release](https://github.com/StrikeLines/GPX-Pro/releases/latest)**.
2. Run it. It needs no administrator rights, and installing a new version over an old one upgrades it.
3. Windows SmartScreen may warn because the file isn't code-signed. Choose **More info**, then **Run anyway**.

The installer can set GPX Pro to open `.gpx`, `.adm`, `.usr`, `.hwr`, `.ht` and `.kmz` files when you double-click them. To use it without installing, unzip the portable `.zip` anywhere and run `GPX Pro.exe`.

### Mac

1. Download `GPX-Pro-<version>-mac.dmg` from the **[latest release](https://github.com/StrikeLines/GPX-Pro/releases/latest)**. It works on Apple Silicon and Intel Macs (macOS 11 or later).
2. Open it and drag **GPX Pro** onto the **Applications** folder.
3. Open GPX Pro from Applications. It's signed and notarized by Apple, so it opens without warnings.

GPX Pro opens `.gpx`, `.adm`, `.usr`, `.hwr`, `.ht` and `.kmz` files when you double-click them. For `.kml` files, right-click and choose **Open With > GPX Pro**.

The base maps need an internet connection.
