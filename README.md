# GPX Pro

GPX waypoint, route and track editor for Windows.

Called GPX Workbench before version 1.5.0. GPX Pro takes over its settings on first start, and the
GPX Pro installer removes an installed GPX Workbench.

## Run
Unzip anywhere and start `GPX Pro.exe`. No installer is needed.
GPX files can be passed on the command line (or dragged onto the exe or the window):

    "GPX Pro.exe" C:\data\spots.gpx C:\data\routes.gpx

## What it does
- Create waypoints, routes and tracks from the New menu (F2 / F3 / F4). Click an item on the map, its
  label or its row in the list to select it and edit it in the side panel.
- Box Select (toolbar button or F8) turns left-drag into a selection box: drag around waypoints to select
  them (Ctrl/Shift adds). Click it again to go back to dragging to pan.
- Image overlays: KML / KMZ ground overlays show under your waypoints, on the Overlays tab. A single image
  (DeepView and other side-scan exports) or a tiled super-overlay mosaic (Global Mapper, GDAL, SonarTRX and
  others: Regions with level-of-detail limits, nested folders or NetworkLinks) is supported, as are rotated
  images and gx:LatLonQuad. Only the tiles the view needs are read from the KMZ, so mosaics of hundreds of MB
  open at once. Show / hide, opacity, stacking order, zoom to and remove; overlays are view only and are not
  saved in the GPX. A KML / KMZ holding only overlays does not replace the open document.
- Tracks and routes can have their own line colour: pick one of Garmin's 16 display colours in the panel, or
  right-click several and choose Change Colour. It is saved as a Garmin DisplayColor, which BaseCamp and
  chartplotters show, read from KML styles on import and written to KML / KMZ exports.
- Right-click an item on the map or in the list for Copy, Edit, Zoom To, Move to Folder, Change Symbol (several waypoints at once), Change Colour (tracks and routes), Track -> Route /
  Route -> Track and Delete. Copy puts it on the clipboard as GPX, so it pastes
  into other programs; Ctrl+V on the map pastes GPX (copied here or elsewhere) in as new items.
- Open one file as the document, or import (merge) any number of files: GPX 1.0/1.1, Google Earth KML / KMZ,
  Garmin chartplotter ADM, Lowrance / Simrad USR (versions 2-6) and Humminbird HWR / HT. Waypoints, routes and
  tracks are read, with depths where the format has them. KML folders become waypoint folders.
- Export everything, or only the selection, choosing waypoints, routes and/or tracks, as GPX 1.1, KML or KMZ.
- Convert track -> route (unique route-point names, symbols, optional thinning to a maximum point count)
  and route -> track (Convert menu or right-click). Also waypoints -> route, route points -> waypoints, reverse, simplify, join segments.
- Survey Grid (Tools menu, F5): click a base point, enter the point spacing and the grid width and height in points,
  then rotate the preview clockwise or counterclockwise (buttons, `[` / `]` keys, typed heading, or drag the
  blue dot) and create the points as waypoints. Trace them with New > Route or Track: clicks snap to waypoints.
- Measure Line (F6) and Measure Area (F7): draw and edit lines and polygons with a live readout of length, or
  area and perimeter, in nautical miles / metres / feet and acres / m2 / ft2 / hectares / sq nm. Lines are
  saved as tracks; polygons as closed tracks with `<type>Polygon</type>`, which reload as polygons.
  All distances, bearings and areas are computed on the WGS84 ellipsoid.
- Name labels for waypoints, routes and tracks can be switched on and off separately in the View menu
  (Ctrl+1 / Ctrl+2 / Ctrl+3), or all together with Ctrl+L or the toolbar Labels box.
  Labels are decluttered: each is placed beside its point where it overlaps no other label or point, so
  zoomed out only some are shown and more appear as you zoom in. Selected items are labelled first.
- Waypoint folders: New Folder above the list (Ctrl+Shift+N) adds one and selects its name for typing. Drag
  waypoints (or a Ctrl/Shift-click selection) onto a folder, or right-click > Move to Folder (Ctrl+M) to pick
  or create one. Right-click a folder to export only its waypoints, rename or delete it. Folders are stored in
  the GPX file as GPX Pro extensions (`<gpxpro:folder>`), which other programs ignore.
- Sort the waypoint list by name, symbol, time, elevation, latitude or longitude, or drag waypoints to
  reorder them in Manual order (the order they are saved in).
- Waypoint symbols: each symbol name in the document gets its own colour and shape (8 colours x 5 shapes),
  on the map, in the list and in the properties panel. The icon is picked from a hash of the name, so the
  same name always gets the same icon; it does not picture what the symbol means. No symbol, or `Waypoint`,
  is a red dot. The `<sym>` text is written back unchanged.
- Base maps: NOAA nautical chart (the default), satellite imagery, NOAA ENC, Esri ocean and street maps, and
  your own XYZ/WMS layers (View > Add Custom Map Layer). Maps need an internet connection.

## Install (optional)
`GPX-Pro-Setup-<version>.exe` installs the program for the current Windows user, adds Start menu and
desktop shortcuts, and registers it to open `.gpx` files. Uninstall from Windows Settings > Apps.

## Develop
    npm install
    npm start                 # run from source
    npm test                  # GPX engine tests
    node build.js [out-dir]   # build the Windows package
    makensis -DSRCDIR=<package folder> -DOUTFILE=<setup.exe> -DVERSION=<x.y.z> installer/installer.nsi
                              # build the installer (needs NSIS 3)

The app source is in `resources/app` inside the package: `src/gpx.js` (GPX engine), `src/app.js` (UI),
`main.js` (window, menus, file access).
