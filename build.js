// Builds the portable Windows package into the output directory.
// Usage: node build.js [output-dir]   (default: ./dist)
const path = require('path');
const { packager } = require('@electron/packager');

const out = path.resolve(process.argv[2] || path.join(__dirname, 'dist'));

packager({
  dir: __dirname,
  out,
  name: 'GPX Pro',
  platform: 'win32',
  arch: 'x64',
  overwrite: true,
  asar: false, // keep the app source readable in resources/app
  prune: true,
  ignore: [/^\/dist($|\/)/, /^\/test($|\/)/, /^\/build(-mac)?\.js$/, /^\/installer($|\/)/, /^\/mac($|\/)/, /^\/docs($|\/)/, /^\/\.git/],
}).then((paths) => console.log('Built: ' + paths.join(', ')));
