#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..', '..');
const outPath = path.join(repoRoot, 'assets', 'ux', 'vdsen-coach-tailwind.css');

function resolveTailwindCli() {
  const fromEnv = (process.env.VDSEN_TAILWIND_CLI || '').trim();
  if (fromEnv && fs.existsSync(fromEnv)) return path.resolve(fromEnv);
  const searchPaths = [repoRoot];
  if (process.env.NODE_PATH) {
    for (const p of process.env.NODE_PATH.split(path.delimiter)) {
      if (p && p.trim()) searchPaths.push(p.trim());
    }
  }
  return require.resolve('tailwindcss/lib/cli.js', { paths: searchPaths });
}

function getContentGlobs() {
  const posix = (rel) => path.join(repoRoot, rel).replace(/\\/g, '/');
  return [
    posix('vdsen-coach.html'),
    posix('assets/coach-*.js'),
    posix('assets/coach-image-upload/*.js'),
    posix('assets/client-export/*.js'),
    posix('assets/exercise-visual-*.js'),
    posix('assets/engine-diagnostics.js'),
    posix('assets/renewals.js'),
    posix('assets/sra-context.js'),
    posix('assets/progression-*.js'),
    posix('assets/equipment-*.js'),
    posix('assets/ux/vdsen-coach-ux.js'),
    posix('assets/ux/vdsen-photo-comparator.js'),
  ];
}

function compile(targetFile) {
  const cliPath = resolveTailwindCli();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdsen-tw-build-'));
  try {
    const inCss = path.join(tmpDir, 'input.css');
    const cfgPath = path.join(tmpDir, 'tailwind.config.cjs');
    fs.writeFileSync(inCss, '@tailwind base;\n@tailwind components;\n@tailwind utilities;\n', 'utf8');
    fs.writeFileSync(
      cfgPath,
      'module.exports = ' + JSON.stringify({ content: getContentGlobs() }, null, 2) + ';\n',
      'utf8'
    );
    execFileSync(
      process.execPath,
      [cliPath, '-c', cfgPath, '-i', inCss, '-o', targetFile, '--minify'],
      { cwd: repoRoot, stdio: 'inherit' }
    );
    return fs.readFileSync(targetFile);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function main() {
  const isCheck = process.argv.includes('--check');
  if (isCheck) {
    if (!fs.existsSync(outPath)) {
      console.error('MISSING generated stylesheet:', path.relative(repoRoot, outPath));
      process.exitCode = 1;
      return;
    }
    const checkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdsen-tw-check-'));
    try {
      const tmpOut = path.join(checkDir, 'vdsen-coach-tailwind.css');
      const compiled = compile(tmpOut);
      const existing = fs.readFileSync(outPath);
      if (Buffer.compare(compiled, existing) !== 0) {
        console.error('STALE generated stylesheet: run build-coach-tailwind.cjs to refresh', path.relative(repoRoot, outPath));
        process.exitCode = 1;
        return;
      }
      console.log('PASS build-coach-tailwind --check (' + existing.length + ' bytes)');
    } finally {
      fs.rmSync(checkDir, { recursive: true, force: true });
    }
    return;
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const bytes = compile(outPath);
  console.log('BUILT', path.relative(repoRoot, outPath), bytes.length, 'bytes');
}

main();
