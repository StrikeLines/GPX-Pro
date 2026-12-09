# Building the Mac version

Run these on a Mac. The result is `dist/GPX-Pro-<version>-mac.dmg`: one app for Apple Silicon and Intel Macs,
signed with your Developer ID and notarized by Apple, so it opens without Gatekeeper warnings.

## Once per Mac

1. Install the Xcode command line tools and Node.js (LTS, from nodejs.org):

       xcode-select --install

2. Check that your **Developer ID Application** certificate is in the login keychain:

       security find-identity -v -p codesigning

   If it isn't listed, create it in Xcode > Settings > Accounts > Manage Certificates, or at
   developer.apple.com > Certificates.

3. Store the notarization credentials in the keychain. Make an app-specific password at account.apple.com
   (Sign-In and Security > App-Specific Passwords) first. Your team ID is at developer.apple.com > Membership.

       xcrun notarytool store-credentials gpx-pro-notary --apple-id <your Apple ID> --team-id <team ID>

   It asks for the app-specific password and keeps it in the keychain. The build refers to it only by the
   name `gpx-pro-notary`.

## Each release

    git pull
    npm install
    npm test
    npm run package:mac

Notarization uploads to Apple twice (the app, then the .dmg) and usually takes a few minutes each.

Options, as environment variables:

- `NO_NOTARIZE=1 npm run package:mac`: sign only, for a quick test build on your own Mac.
- `MAC_SIGN_IDENTITY="Developer ID Application: Name (TEAMID)"`: pick the certificate if there's more than one.
- `NOTARY_PROFILE=<name>`: use a different keychain profile name.

## What to check on the Mac

- Double-click the .dmg, drag GPX Pro to Applications, open it: no "unidentified developer" or "damaged" message.
- Finder: double-click a .gpx, .adm, .usr, .hwr, .ht or .kmz file; Open With > GPX Pro for a .kml file; drop a
  file on the Dock icon; open a file while GPX Pro is closed.
- Menus: GPX Pro menu (About, Quit), Cmd+Z / Cmd+Shift+Z, Cmd+1/2/3 labels, Window menu.
- Cmd-click and Shift-click add to the selection; the Delete (backspace) key deletes the selection.
- Trackpad: pinch to zoom, two-finger scroll; Box Select dragging.
- Closing the window leaves GPX Pro in the Dock; clicking the Dock icon opens a new window.
- Files from an SD card and KMZ side-scan mosaics.

The app has no custom icon yet (it shows Electron's default on both Windows and Mac).
