#!/usr/bin/env node
'use strict';
// Builds the package folder (row C-010): `node packaging/build.js [--out <dir>] [--node <node.exe>] [--version <v>]`.
// Default out: dist/. Default Node: the one running this. It must be packaging/node-pin.json's version, platform
// and arch (win32 x64) with the official SHA-256, else the build stops; node/node.json records what was packed, with its SHA-256.
//   <out>/PiRaiders Courier/
//     Install.cmd                       double-click: install or update, then start
//     program/node/node.exe             its own Node, nothing system-wide (node.json beside it)
//     program/app/                      package.json, src/, vendor/, packaging/ (installer, Uninstall.cmd)
// Zipping the folder is CI's step (.github/workflows/check.yml); the zip is what goes on a machine.
// `--version X.Y.Z-build.N` (row C-038, the publishing workflow) stamps the release's version into the package's own
// copy of package.json, which courierVersion() reads, so its reports carry it as engineVersion (updates.md U6); the
// repository's package.json is never changed. Anything but a format 1 version (M2) stops the build.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), cp = require('child_process');
const { copyTree } = require('./install.js');
const { VERSION_RE } = require('../src/core/update.js');

const ROOT = path.join(__dirname, '..');
const APP_PARTS = ['package.json', 'src', 'vendor', 'packaging'];

const PIN = JSON.parse(fs.readFileSync(path.join(__dirname, 'node-pin.json'), 'utf8'));

// What the Node binary says it is (it is run once to ask).
function describeNode(node) {
  const r = cp.spawnSync(node, ['-p', 'JSON.stringify([process.version, process.platform, process.arch])'], { encoding: 'utf8', timeout: 60000, windowsHide: true });
  if (r.status !== 0) throw new Error('NODE_NOT_RUNNABLE');
  const [version, platform, arch] = JSON.parse(r.stdout);
  return { version, platform, arch };
}

// pin: { version, platform, arch, sha256 } the package must carry: the bytes (the official file's SHA-256) and what it
// says it is (default packaging/node-pin.json; tests give their own).
function build({ out, node = process.execPath, pin = PIN, version }) {
  if (version !== undefined && (typeof version !== 'string' || !VERSION_RE.test(version))) throw new Error('VERSION_INVALID');
  if (!pin || !/^[0-9a-f]{64}$/.test(pin.sha256 || '')) throw new Error('NODE_NOT_PINNED: the pin has no SHA-256');
  const hash = crypto.createHash('sha256').update(fs.readFileSync(node)).digest('hex');
  if (hash !== pin.sha256) throw new Error('NODE_NOT_PINNED: its SHA-256 is not the pinned one');
  const got = describeNode(node);
  if (got.version !== pin.version || got.platform !== pin.platform || got.arch !== pin.arch)
    throw new Error('NODE_NOT_PINNED: got ' + [got.version, got.platform, got.arch].join(' ') + ', want ' + [pin.version, pin.platform, pin.arch].join(' '));
  const platform = got.platform;
  const pkg = path.join(out, 'PiRaiders Courier');
  fs.rmSync(pkg, { recursive: true, force: true });
  const app = path.join(pkg, 'program', 'app');
  fs.mkdirSync(app, { recursive: true });
  for (const part of APP_PARTS) {
    const from = path.join(ROOT, part);
    if (fs.statSync(from).isDirectory()) copyTree(from, path.join(app, part), src => path.basename(src) !== 'Install.cmd');
    else fs.copyFileSync(from, path.join(app, part));
  }
  if (version !== undefined) {
    const pkgJson = JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8'));
    pkgJson.version = version;
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify(pkgJson, null, 2) + '\n');
  }
  fs.mkdirSync(path.join(pkg, 'program', 'node'), { recursive: true });
  const copied = path.join(pkg, 'program', 'node', platform === 'win32' ? 'node.exe' : 'node');
  fs.copyFileSync(node, copied);
  if (platform !== 'win32') fs.chmodSync(copied, 0o755);
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(copied)).digest('hex');
  fs.writeFileSync(path.join(pkg, 'program', 'node', 'node.json'), JSON.stringify(Object.assign(got, { sha256 }), null, 2) + '\n');
  fs.copyFileSync(path.join(ROOT, 'packaging', 'Install.cmd'), path.join(pkg, 'Install.cmd'));
  return pkg;
}

module.exports = { build, describeNode, PIN, APP_PARTS };

if (require.main === module) {
  const args = process.argv.slice(2), opt = {};
  for (let i = 0; i < args.length; i += 2) {
    if (args[i] === '--out' && args[i + 1]) opt.out = path.resolve(args[i + 1]);
    else if (args[i] === '--node' && args[i + 1]) opt.node = path.resolve(args[i + 1]);
    else if (args[i] === '--version' && args[i + 1]) opt.version = args[i + 1];
    else { console.log('usage: node packaging/build.js [--out <dir>] [--node <node.exe>] [--version X.Y.Z-build.N]'); process.exit(1); }
  }
  console.log(build(Object.assign({ out: path.join(ROOT, 'dist') }, opt)));
}
