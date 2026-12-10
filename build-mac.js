// Builds the signed, notarized Mac version (Apple Silicon and Intel in one app) and its .dmg.
// Run on a Mac:  node build-mac.js [output-dir]          (default: ./dist)
//
// Needs, once per Mac:
//   - Xcode command line tools:  xcode-select --install
//   - your "Developer ID Application" certificate in the login keychain
//   - notarization credentials stored in the keychain under the name gpx-pro-notary:
//       xcrun notarytool store-credentials gpx-pro-notary --apple-id <apple id> --team-id <team id>
//     (it asks for an app-specific password made at account.apple.com)
//
// Environment (optional):
//   MAC_SIGN_IDENTITY   certificate to sign with, e.g. "Developer ID Application: StrikeLines (TEAMID)";
//                       by default the Developer ID Application certificate in the keychain is used
//   NOTARY_PROFILE      keychain profile name (default gpx-pro-notary)
//   NO_NOTARIZE=1       sign only, skip notarization (quick local test builds)
//   NO_SIGN=1           no Developer ID: ad-hoc signed, not notarized; runs only on the Mac that built it
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const { packager } = require('@electron/packager');
const pkg = require('./package.json');

if (process.platform !== 'darwin') {
  console.error('build-mac.js must be run on a Mac (signing and notarization need macOS).');
  process.exit(1);
}

const out = path.resolve(process.argv[2] || path.join(__dirname, 'dist'));
const profile = process.env.NOTARY_PROFILE || 'gpx-pro-notary';
const sign = !process.env.NO_SIGN;
const notarize = sign && !process.env.NO_NOTARIZE;
const identity = process.env.MAC_SIGN_IDENTITY || undefined;
const run = (cmd, args) => { console.log('> ' + cmd + ' ' + args.join(' ')); execFileSync(cmd, args, { stdio: 'inherit' }); };

// The file types GPX Pro opens from Finder. KML is listed as an alternate handler only, so Google Earth
// (or whatever opens it today) stays the default; the rest default to GPX Pro.
const TYPES = [
  { ext: 'gpx', name: 'GPS Exchange file', uti: 'com.topografix.gpx', conforms: ['public.xml'], rank: 'Default' },
  { ext: 'kml', name: 'Google Earth KML file', uti: 'com.google.earth.kml', conforms: ['public.xml'], rank: 'Alternate' },
  { ext: 'kmz', name: 'Google Earth KMZ file', uti: 'com.google.earth.kmz', conforms: ['public.zip-archive'], rank: 'Default' },
  { ext: 'adm', name: 'Garmin chartplotter user data', uti: 'com.strikelines.gpxpro.adm', conforms: ['public.data'], rank: 'Default' },
  { ext: 'usr', name: 'Lowrance / Simrad user data', uti: 'com.strikelines.gpxpro.usr', conforms: ['public.data'], rank: 'Default' },
  { ext: 'hwr', name: 'Humminbird waypoints', uti: 'com.strikelines.gpxpro.hwr', conforms: ['public.data'], rank: 'Default' },
  { ext: 'ht', name: 'Humminbird track', uti: 'com.strikelines.gpxpro.ht', conforms: ['public.data'], rank: 'Default' },
];

(async () => {
  const [appDir] = await packager({
    dir: __dirname,
    out,
    name: 'GPX Pro',
    platform: 'darwin',
    arch: 'universal', // one app for Apple Silicon and Intel Macs
    overwrite: true,
    icon: path.join(__dirname, 'icon', 'icon.icns'),
    asar: false,
    prune: true,
    appBundleId: 'com.strikelines.gpxpro',
    appCategoryType: 'public.app-category.navigation',
    appCopyright: 'StrikeLines',
    darwinDarkModeSupport: true,
    ignore: [/^\/dist($|\/)/, /^\/test($|\/)/, /^\/build(-mac)?\.js$/, /^\/installer($|\/)/, /^\/mac($|\/)/, /^\/docs($|\/)/, /^\/icon($|\/)/, /^\/\.git/, /^\/\.claude($|\/)/, /^\/[^/]+\.md$/],
    extendInfo: {
      CFBundleDocumentTypes: TYPES.map((t) => ({
        CFBundleTypeName: t.name,
        CFBundleTypeRole: 'Editor',
        LSHandlerRank: t.rank,
        LSItemContentTypes: [t.uti],
        CFBundleTypeExtensions: [t.ext],
      })),
      UTImportedTypeDeclarations: TYPES.map((t) => ({
        UTTypeIdentifier: t.uti,
        UTTypeDescription: t.name,
        UTTypeConformsTo: t.conforms,
        UTTypeTagSpecification: { 'public.filename-extension': [t.ext] },
      })),
    },
    osxSign: sign && {
      identity,
      optionsForFile: () => ({
        hardenedRuntime: true,
        entitlements: path.join(__dirname, 'mac', 'entitlements.plist'),
      }),
    },
    osxNotarize: notarize ? { keychainProfile: profile } : undefined, // notarizes and staples the app
  });
  const app = path.join(appDir, 'GPX Pro.app');
  // ad-hoc signature, needed for the merged universal binaries to run on Apple Silicon
  if (!sign) run('codesign', ['--force', '--deep', '--sign', '-', app]);
  console.log('Built ' + app);

  // .dmg: the app plus an Applications shortcut to drag it onto
  const stage = path.join(out, 'dmg-stage');
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  run('ditto', [app, path.join(stage, 'GPX Pro.app')]);
  fs.symlinkSync('/Applications', path.join(stage, 'Applications'));
  const dmg = path.join(out, 'GPX-Pro-' + pkg.version + '-mac.dmg');
  fs.rmSync(dmg, { force: true });
  run('hdiutil', ['create', '-volname', 'GPX Pro ' + pkg.version, '-srcfolder', stage, '-ov', '-format', 'UDZO', dmg]);
  fs.rmSync(stage, { recursive: true, force: true });

  const signId = identity || 'Developer ID Application';
  if (sign) run('codesign', ['--sign', signId, '--timestamp', dmg]);
  if (notarize) {
    run('xcrun', ['notarytool', 'submit', dmg, '--keychain-profile', profile, '--wait']);
    run('xcrun', ['stapler', 'staple', dmg]);
    run('spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', '-v', dmg]);
  }
  console.log('Done: ' + dmg);
})().catch((e) => { console.error(e); process.exit(1); });
