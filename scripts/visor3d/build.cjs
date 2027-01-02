'use strict';
// Builds assets/visor3d/visor.js (player + three.js in one file). The tools are not product dependencies:
//   npm install --no-save three@0.188.0 esbuild@0.25.12
//   node scripts/visor3d/build.cjs            (or set VISOR3D_MODULES to another node_modules folder)
// player/*.ts is copied from github.com/cihataykas/talktofit-3d-exercises (MIT), commit 45de7f1d, with one change: asset.ts unpacks gzipped data files.
const path = require('node:path');
const modules = process.env.VISOR3D_MODULES || path.join(__dirname, '..', '..', 'node_modules');
require(path.join(modules, 'esbuild')).build({
  entryPoints: [path.join(__dirname, 'visor.ts')],
  outfile: path.join(__dirname, '..', '..', 'assets', 'visor3d', 'visor.js'),
  bundle: true, format: 'esm', target: 'es2020', minify: true, legalComments: 'eof', charset: 'utf8', nodePaths: [modules],
  banner: { js: '/* Built by scripts/visor3d/build.cjs. Player: MIT (LICENSE.txt). three.js: MIT (three-LICENSE.txt). */' },
}).catch(() => process.exit(1));
