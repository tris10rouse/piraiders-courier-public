'use strict';
// C-039: the courier installs a new version itself (docs/contract/updates.md § 4-5). The install rules (I1-I5, pure),
// the look in Courier updates/ (only its own note and the manifest beside it), the parts and the build checked, the
// build's zip unpacked, the update check in the worker (Fast, Safe at night, Update now, never in a hold or with a
// file open), and the installer's update mode on made-up profile folders: the version before kept, and going back by
// itself when the new one does not start. Everything here is made up.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), zlib = require('zlib'), cp = require('child_process');
const up = require('../src/core/update.js');
const updater = require('../src/machine/update.js');
const gen = require('../tools/update_fixtures');
const jobs = require('../src/core/jobs.js');
const store = require('../src/machine/settings.js');
const setupStore = require('../src/machine/setup.js');
const ondisk = require('../src/machine/ondisk.js');
const { createPass } = require('../src/machine/pass.js');
const instance = require('../src/app/instance.js');
const logfmt = require('../src/app/log.js');
const { build } = require('../packaging/build.js');
const installer = require('../packaging/install.js');
const { uninstall } = require('../packaging/uninstall.js');

const ROOT = path.join(__dirname, '..');
const WIN = process.platform === 'win32';
const MIN = 60e3, HOUR = 60 * MIN;
const EX = 'PiRaiders Broadcast Exchange';
const CTX = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'contract', 'fixtures', 'updates', 'context.json'), 'utf8'));
const OTHER = '0b9d8c7e-6f5a-4b3c-8d2e-1f0a9b8c7d6e';
const KEY = { keyId: CTX.keyId, secret: Buffer.from(CTX.secretHex, 'hex') };
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms = 20000) {
  for (let t = 0; t < ms; t += 100) { const v = await fn(); if (v) return v; await sleep(100); }
  return null;
}
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
// Central time, as the lists carry it (December: -06:00).
const iso = ms => new Date(ms - 6 * 3600e3).toISOString().slice(0, 19) + '-06:00';
const list = (boardKey, windows = []) => ({ contractVersion: 'piraiders-board-list/1', boardKey, boardName: 'East gym', schoolYear: '2026-2027',
  listSequence: 3, publishedAt: '2026-12-04T15:00:00-06:00', windows, files: [] });
const game = (start, end) => ({ eventKey: 'EV0101', start: iso(start), end: iso(end) });

function memLog() {
  const lines = [];
  const log = (code, ...counts) => { lines.push(logfmt.format(0, code, counts)); };
  log.lines = lines;
  log.codes = () => lines.map(l => l.split(' ')[1]);
  return log;
}
// I7 and hard rule 3: every line a code and numbers, never a path, a name or a version.
function cleanLogs(lines) {
  for (const l of lines) { assert.match(l, logfmt.LINE); assert.ok(!/build|\.zip|\/|\\|Marker/i.test(l.split(' ').slice(1).join(' ')), l); }
}

// ---------- I1-I5, pure ----------

test('I2: the hold runs from 2 hours before any window\'s start until 60 minutes after its end, in any served list', () => {
  const start = Date.parse('2026-12-04T19:00:00-06:00'), end = start + 3 * HOUR;
  const l = list('BD0001', [game(start, end)]);
  assert.equal(up.inHold([l], start - 2 * HOUR - 1), false);
  assert.equal(up.inHold([l], start - 2 * HOUR), true, 'exactly 2 hours before');
  assert.equal(up.inHold([l], end + HOUR - 1), true);
  assert.equal(up.inHold([l], end + HOUR), false, 'exactly 60 minutes after the end');
  assert.equal(up.inHold([list('BD0002'), l], start), true, 'any board this machine serves');
  assert.equal(up.inHold([{ windows: [{ eventKey: 'EV0102', start: 'x', end: 'y' }] }], start), true, 'times that don\'t read hold');
  assert.equal(up.HOLD_BEFORE_MS, 2 * HOUR);
  assert.equal(up.HOLD_AFTER_MS, HOUR);
});

test('I1-I3: copying, no list, a list not read in 24 hours, the hold and an open file each stop an install, in that order', () => {
  const now = Date.parse('2026-12-04T10:00:00-06:00');
  const fresh = { boards: ['BD0001'], applied: { BD0001: list('BD0001') }, readAtMs: { BD0001: now - 10 * MIN }, nowMs: now, copying: false, openFiles: () => 0 };
  assert.equal(up.installWait(fresh), null);
  assert.equal(up.installWait({ ...fresh, copying: true }), 'UPDATE_WAIT_COPY');
  assert.equal(up.installWait({ ...fresh, applied: {} }), 'UPDATE_WAIT_NO_LIST');
  assert.equal(up.installWait({ ...fresh, readAtMs: {} }), 'UPDATE_WAIT_LIST_STALE');
  assert.equal(up.installWait({ ...fresh, readAtMs: { BD0001: now - 24 * HOUR + 1 } }), null);
  assert.equal(up.installWait({ ...fresh, readAtMs: { BD0001: now - 24 * HOUR } }), 'UPDATE_WAIT_LIST_STALE', 'exactly 24 hours');
  assert.equal(up.installWait({ ...fresh, readAtMs: { BD0001: now + MIN } }), 'UPDATE_WAIT_LIST_STALE', 'a read "in the future": the clock moved back');
  assert.equal(up.installWait({ ...fresh, applied: { BD0001: list('BD0001', [game(now + HOUR, now + 3 * HOUR)]) } }), 'UPDATE_WAIT_HOLD');
  assert.equal(up.installWait({ ...fresh, openFiles: () => 1 }), 'UPDATE_WAIT_FILE_OPEN');
  // A machine that serves no board (not set up yet) has nothing to protect; the open-file test is asked last.
  let asked = 0;
  assert.equal(up.installWait({ boards: [], applied: {}, readAtMs: {}, nowMs: now, copying: false, openFiles: () => { asked++; return 0; } }), null);
  up.installWait({ ...fresh, applied: { BD0001: list('BD0001', [game(now, now + HOUR)]) }, openFiles: () => { asked++; return 0; } });
  assert.equal(asked, 1, 'not asked during a hold');
});

test('I4: Fast and Update now at once; Safe only between 1:00 and 5:00 am, once a night', () => {
  assert.equal(up.installDue({ mode: 'fast', now: false, localHour: 14, localDay: '2026-12-04', lastSafeDay: null }), true);
  assert.equal(up.installDue({ mode: 'safe', now: true, localHour: 14, localDay: '2026-12-04', lastSafeDay: '2026-12-04' }), true);
  assert.equal(up.installDue({ mode: 'safe', now: false, localHour: 14, localDay: '2026-12-04', lastSafeDay: null }), false);
  assert.equal(up.installDue({ mode: 'safe', now: false, localHour: 0, localDay: '2026-12-05', lastSafeDay: null }), false);
  assert.equal(up.installDue({ mode: 'safe', now: false, localHour: 1, localDay: '2026-12-05', lastSafeDay: '2026-12-04' }), true);
  assert.equal(up.installDue({ mode: 'safe', now: false, localHour: 4, localDay: '2026-12-05', lastSafeDay: null }), true);
  assert.equal(up.installDue({ mode: 'safe', now: false, localHour: 5, localDay: '2026-12-05', lastSafeDay: null }), false);
  assert.equal(up.installDue({ mode: 'safe', now: false, localHour: 2, localDay: '2026-12-05', lastSafeDay: '2026-12-05' }), false, 'one a night');
});

test('I5 and I6: only a newer version, the newest; never an older or equal one, never one that went back here', () => {
  const n = v => ({ result: 'ready', version: v });
  assert.equal(up.pickNote([n('0.1.0-build.99'), n('0.1.0-build.100')], '0.1.0-build.58', []).version, '0.1.0-build.100');
  assert.equal(up.pickNote([n('0.1.0-build.58')], '0.1.0-build.58', []), null, 'equal');
  assert.equal(up.pickNote([n('0.1.0-build.57')], '0.1.0-build.58', []), null, 'older');
  assert.equal(up.pickNote([n('0.1.0-build.60')], '0.1.0-build.58', ['0.1.0-build.60']), null, 'went back here');
  assert.equal(up.pickNote([n('0.1.0-build.60'), n('0.1.0-build.59')], '0.1.0-build.58', ['0.1.0-build.60']).version, '0.1.0-build.59');
  assert.equal(up.pickNote([{ result: 'UPDATE_NOT_MINE', version: '9.0.0-build.1' }], '0.1.0-build.58', []), null);
  // A package built by hand (no release number, as the CI artifact's 0.1.0) is older than every release.
  assert.equal(up.isNewer('0.1.0-build.1', '0.1.0'), true);
  assert.equal(up.isNewer('not-a-version', '0.1.0'), false);
  assert.equal(up.START_WAIT_MS, 5 * MIN);
  assert.equal(up.LOOK_MS, 5 * MIN);
});

// ---------- the build's zip ----------

// A plain zip (stored or deflate), as Compress-Archive writes one: local headers, the data, the central directory.
// Per file: madeBy and attrs (the external attributes), usize (a declared size), offset (where its directory entry says
// it is). Options: comment, gap (bytes between the data and the directory), trailing (bytes after the end record).
function zipOf(files, { tamper, comment = '', gap = 0, trailing = 0 } = {}) {
  const locals = [], central = [];
  let off = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const data = f.data === undefined ? Buffer.alloc(0) : Buffer.from(f.data);
    const method = f.method === undefined ? (data.length ? 8 : 0) : f.method;
    const body = method === 8 ? zlib.deflateRawSync(data) : data;
    const crc = zlib.crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(f.flags || 0, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(((f.madeBy || 0) << 8) | 20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(f.flags || 0, 8); ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(tamper === f.name ? (crc ^ 1) >>> 0 : crc, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(f.usize === undefined ? data.length : f.usize, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE((f.attrs || 0) >>> 0, 38); ch.writeUInt32LE(f.offset === undefined ? off : f.offset, 42);
    locals.push(lh, name, body);
    central.push(ch, name);
    off += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(central);
  const c = Buffer.from(comment, 'latin1');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off + gap, 16); end.writeUInt16LE(c.length, 20);
  return Buffer.concat(locals.concat([Buffer.alloc(gap), cd, end, c, Buffer.alloc(trailing)]));
}

// A made-up package as the release's zip holds it: PiRaiders Courier/program/{node, app}.
function packageZip(version, extra = []) {
  const T = 'PiRaiders Courier/';
  return zipOf([
    { name: T }, { name: T + 'Install.cmd', data: '@echo off\r\n' }, { name: T + 'program/' },
    { name: T + 'program/node/' + (WIN ? 'node.exe' : 'node'), data: 'not really node '.repeat(50) },
    { name: T + 'program/app/package.json', data: JSON.stringify({ name: 'piraiders-courier', version }) },
    { name: T + 'program/app/packaging/install.js', data: '// made up\n' },
    { name: T + 'program/app/src/empty.txt', data: '', method: 0 },
    { name: T + 'program/app/src/app/watcher.js', data: '// made up\n' },
  ].concat(extra));
}

const tmp = name => fs.mkdtempSync(path.join(os.tmpdir(), name));

test('zip: the package is unpacked under its top folder, sizes and CRC-32 checked', async () => {
  const base = tmp('cz-');
  const z = path.join(base, 'b.zip');
  fs.writeFileSync(z, packageZip('0.1.0-build.60'));
  const out = path.join(base, 'out');
  assert.ok((await updater.unzip(z, out)) > 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'program', 'app', 'package.json'), 'utf8')).version, '0.1.0-build.60');
  assert.equal(fs.readFileSync(path.join(out, 'Install.cmd'), 'utf8'), '@echo off\r\n');
  assert.equal(fs.statSync(path.join(out, 'program', 'app', 'src', 'empty.txt')).size, 0);
  assert.equal(await updater.unpackedBytes(z), fs.readFileSync(path.join(out, 'program', 'node', WIN ? 'node.exe' : 'node')).length + 11 + 11 + 11 +
    JSON.stringify({ name: 'piraiders-courier', version: '0.1.0-build.60' }).length);
});

test('zip: anything it can\'t read plainly is refused, and nothing lands outside its folder', async () => {
  const base = tmp('czb-');
  const T = 'PiRaiders Courier/';
  const cases = {
    traversal: zipOf([{ name: T + '../../evil.txt', data: 'x' }]),
    absolute: zipOf([{ name: '/' + T + 'a.txt', data: 'x' }]),
    drive: zipOf([{ name: T + 'C:evil.txt', data: 'x' }]),
    backslash: zipOf([{ name: 'PiRaiders Courier\\..\\evil.txt', data: 'x' }]),
    outside: zipOf([{ name: 'Other/a.txt', data: 'x' }]),
    twice: zipOf([{ name: T + 'a.txt', data: 'x' }, { name: T + 'A.TXT', data: 'y' }]),
    crc: zipOf([{ name: T + 'a.txt', data: 'hello' }], { tamper: T + 'a.txt' }),
    encrypted: zipOf([{ name: T + 'a.txt', data: 'x', flags: 1 }]),
    method: zipOf([{ name: T + 'a.txt', data: 'x', method: 12 }]),
    control: zipOf([{ name: T + 'a\u0001.txt', data: 'x' }]),
    truncated: zipOf([{ name: T + 'a.txt', data: 'x' }]).subarray(0, 40),
    empty: Buffer.alloc(0),
  };
  for (const [k, bytes] of Object.entries(cases)) {
    const z = path.join(base, k + '.zip'), out = path.join(base, k);
    fs.writeFileSync(z, bytes);
    await assert.rejects(updater.unzip(z, out), e => e.code === 'UPDATE_PACKAGE_INVALID', k);
  }
  assert.ok(!fs.existsSync(path.join(base, 'evil.txt')) && !fs.existsSync(path.join(path.dirname(base), 'evil.txt')));
  // Over the limits: too many files, too many bytes.
  const z = path.join(base, 'big.zip');
  fs.writeFileSync(z, zipOf([{ name: T + 'a.txt', data: 'x'.repeat(100) }, { name: T + 'b.txt', data: 'y' }]));
  await assert.rejects(updater.unzip(z, path.join(base, 'big1'), { limits: { entries: 1, bytes: 1e6 } }), e => e.code === 'UPDATE_PACKAGE_INVALID');
  await assert.rejects(updater.unzip(z, path.join(base, 'big2'), { limits: { entries: 10, bytes: 50 } }), e => e.code === 'UPDATE_PACKAGE_INVALID');
});

test('zip: Windows reserved names, a dot or space at a name\'s end, Zip64, a data descriptor, wrong sizes, links, overlaps and stray bytes are refused', async () => {
  const base = tmp('czh-');
  const T = 'PiRaiders Courier/';
  const ok = [{ name: T + 'a.txt', data: 'hello hello hello' }, { name: T + 'b.txt', data: 'world' }];
  const cases = {
    con: zipOf([{ name: T + 'CON', data: 'x' }]),
    nulExt: zipOf([{ name: T + 'nul.txt', data: 'x' }]),
    com1: zipOf([{ name: T + 'app/Com1.js', data: 'x' }]),
    lpt9: zipOf([{ name: T + 'lpt9.tar.gz', data: 'x' }]),
    dotEnd: zipOf([{ name: T + 'a.txt.', data: 'x' }]),
    spaceEnd: zipOf([{ name: T + 'folder /a.txt', data: 'x' }]),
    zip64: zipOf([{ name: T + 'a.txt', data: 'x', usize: 0xffffffff }]),
    descriptor: zipOf([{ name: T + 'a.txt', data: 'x', flags: 8 }]),
    deflateOver: zipOf([{ name: T + 'a.txt', data: 'hello hello hello hello', method: 8, usize: 5 }]),
    storedSizes: zipOf([{ name: T + 'a.txt', data: 'hello', method: 0, usize: 4 }]),
    symlink: zipOf([{ name: T + 'link', data: '/etc/passwd', method: 0, madeBy: 3, attrs: (0o120777 << 16) >>> 0 }]),
    overlap: zipOf([ok[0], { ...ok[1], offset: 0 }]),
    gap: zipOf(ok, { gap: 7 }),
    trailing: zipOf(ok, { trailing: 9 }),
  };
  for (const [k, bytes] of Object.entries(cases)) {
    const z = path.join(base, k + '.zip');
    fs.writeFileSync(z, bytes);
    await assert.rejects(updater.unzip(z, path.join(base, k)), e => e.code === 'UPDATE_PACKAGE_INVALID', k);
  }
  // A comment after the end record (its length said) is fine; a Unix file with a plain mode is fine.
  const z = path.join(base, 'fine.zip');
  fs.writeFileSync(z, zipOf([...ok, { name: T + 'run.sh', data: 'x', madeBy: 3, attrs: (0o100755 << 16) >>> 0 }, { name: T + 'dir/', madeBy: 3, attrs: (0o040755 << 16) >>> 0 }], { comment: 'made up' }));
  assert.ok((await updater.unzip(z, path.join(base, 'fine'))) > 0);
});

test('Windows: the zip Compress-Archive makes of the real package (the release\'s build) unpacks file for file', { skip: !WIN && 'Windows only (the release is zipped by Compress-Archive on the Windows runner)', timeout: 240000 }, async () => {
  const base = fs.realpathSync.native(tmp('courier zip '));
  const pkg = build({ out: path.join(base, 'out'), version: '0.1.0-build.61' });
  const z = path.join(base, 'b.zip');
  const r = cp.spawnSync('pwsh', ['-NoProfile', '-Command', 'Compress-Archive -Path $env:PKG -DestinationPath $env:ZIP'], { env: { ...process.env, PKG: pkg, ZIP: z }, encoding: 'utf8', timeout: 180000 });
  assert.equal(r.status, 0, r.stderr);
  const out = path.join(base, 'unpacked');
  await updater.unzip(z, out);
  const files = d => { const o = []; const walk = (x, rel) => { for (const e of fs.readdirSync(x, { withFileTypes: true })) { const p = path.join(x, e.name); if (e.isDirectory()) walk(p, rel + e.name + '/'); else o.push(rel + e.name); } }; walk(d, ''); return o.sort(); };
  const want = files(pkg);
  assert.deepEqual(files(out), want);
  for (const f of want) assert.equal(sha(fs.readFileSync(path.join(out, f))), sha(fs.readFileSync(path.join(pkg, f))), f);
  assert.equal(updater.versionOf(path.join(out, 'program')), '0.1.0-build.61');
});

// ---------- Courier updates/ in a made-up Drive folder ----------

// A version folder as the Scheduler writes it: the manifest, the parts, and a note per machine (written last).
function publish(root, version, { zip, parts = 2, mode = 'fast', now = false, notes = [CTX.installationId], keyId = 'k3', secretHex = CTX.secretHex, damage } = {}) {
  const at = path.join(root, EX, 'Courier updates', version);
  fs.mkdirSync(at, { recursive: true });
  const build = zip || packageZip(version);
  const step = Math.ceil(build.length / parts);
  const ps = [];
  for (let i = 0; i < parts; i++) {
    const bytes = build.subarray(i * step, Math.min(build.length, (i + 1) * step));
    const name = 'piraiders-courier-' + version + '-win-x64.zip.00' + (i + 1);
    ps.push({ name, bytes: bytes.length, sha256: sha(bytes) });
    fs.writeFileSync(path.join(at, name), bytes);
  }
  const manifest = { format: 'piraiders-courier-release', formatVersion: 1, version, commit: sha('commit ' + version).slice(0, 40),
    build: { name: 'piraiders-courier-' + version + '-win-x64.zip', bytes: build.length, sha256: sha(build) }, partBytesMax: 40000000, parts: ps };
  const mBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  fs.writeFileSync(path.join(at, 'release-manifest.json'), mBytes);
  for (const id of notes) {
    const note = gen.sign({ format: 'piraiders-courier-update', formatVersion: 1, installationId: id, version, commit: manifest.commit, kind: 'full',
      buildSha256: manifest.build.sha256, manifestSha256: sha(mBytes), appliesTo: null, mode, now, completedAt: '2026-12-04T14:05:00Z' }, keyId, secretHex);
    fs.writeFileSync(path.join(at, up.noteName(id)), JSON.stringify(note, null, 2) + '\n');
  }
  if (damage) damage(at, ps);
  return { at, manifest };
}

function machineWorld({ boards = ['BD0001'] } = {}) {
  const base = tmp('cs-');
  const root = path.join(base, 'drive'), dir = path.join(base, 'courier'), hype = path.join(base, 'Hype Folder Marker');
  for (const d of [root, dir, hype]) fs.mkdirSync(d, { recursive: true });
  const s = jobs.defaultSettings('arena_laptop');
  s.jobs.hype_videos.folder = hype;
  store.saveSettings(dir, s);
  setupStore.saveSetup(dir, { setupVersion: 1, root, boards, installationId: CTX.installationId });
  // The Engine's parts of the exchange, each with a file in it (never opened by the courier).
  fs.mkdirSync(path.join(root, EX, 'Engine updates', '9.9.9'), { recursive: true });
  fs.writeFileSync(path.join(root, EX, 'Engine updates', '9.9.9', 'complete-' + CTX.installationId + '.json'), '{}');
  return { base, root, dir, hype, settings: s };
}

const validators = updater.makeUpdateValidators();

test('look: the newest ready note for this machine, its own note and manifest only, newest folder first', async () => {
  const w = machineWorld();
  publish(w.root, '0.1.0-build.59', { notes: [CTX.installationId, OTHER] });
  publish(w.root, '0.1.0-build.60', { notes: [CTX.installationId, OTHER] });
  publish(w.root, '0.1.0-build.58');                               // equal to the running one: never opened
  publish(w.root, '0.1.0-build.57');                               // older: never opened
  fs.mkdirSync(path.join(w.root, EX, 'Courier updates', 'not a version'));
  const opened = [];
  const read = opts => { opened.push(opts.relative); return require('../vendor/engine/exchange-safe-read.cjs').safeReadFile(opts); };
  let keys = 0;
  const r = await updater.scan({ root: w.root, installationId: CTX.installationId, running: '0.1.0-build.58', failed: [], readKey: async () => { keys++; return KEY; }, validators, read });
  assert.equal(r.note.result, 'ready');
  assert.equal(r.note.version, '0.1.0-build.60');
  assert.equal(r.note.mode, 'fast');
  assert.equal(r.note.manifest.parts.length, 2);
  assert.deepEqual(r.codes, []);
  assert.deepEqual(opened, [EX + '/Courier updates/0.1.0-build.60/complete-' + CTX.installationId + '.json', EX + '/Courier updates/0.1.0-build.60/release-manifest.json']);
  assert.equal(keys, 1);
  // A version that went back here is skipped: the next newest.
  const r2 = await updater.scan({ root: w.root, installationId: CTX.installationId, running: '0.1.0-build.58', failed: ['0.1.0-build.60'], readKey: async () => KEY, validators });
  assert.equal(r2.note.version, '0.1.0-build.59');
  // Nothing newer: nothing opened, the key never read.
  const r3 = await updater.scan({ root: w.root, installationId: CTX.installationId, running: '0.1.0-build.60', failed: [], readKey: async () => { throw new Error('not asked'); }, validators });
  assert.deepEqual(r3, { note: null, codes: [] });
});

test('look: a note signed with a retired key, another machine\'s only, or a folder with no note yet gives its code or nothing', async () => {
  const w = machineWorld();
  publish(w.root, '0.1.0-build.62', { keyId: 'k2', secretHex: CTX.retired[0].secretHex });
  publish(w.root, '0.1.0-build.61', { notes: [OTHER] });           // not complete for this machine yet
  publish(w.root, '0.1.0-build.60', { damage: at => fs.writeFileSync(path.join(at, 'release-manifest.json'), '{}') });
  const r = await updater.scan({ root: w.root, installationId: CTX.installationId, running: '0.1.0-build.58', failed: [], readKey: async () => KEY, validators });
  assert.equal(r.note, null);
  assert.deepEqual(r.codes, [['0.1.0-build.62', 'UPDATE_NOT_AUTHORIZED'], ['0.1.0-build.60', 'UPDATE_MANIFEST_MISMATCH']]);
  // Not paired yet (no key): nothing can be checked.
  const r2 = await updater.scan({ root: w.root, installationId: CTX.installationId, running: '0.1.0-build.58', failed: [], readKey: async () => null, validators });
  assert.deepEqual(r2, { note: null, codes: [['0.1.0-build.62', 'UPDATE_NOT_PAIRED']] });
  // The newest folder's note still being written (Drive): wait for the next look, never fall back to an older one.
  publish(w.root, '0.1.0-build.59');
  const busy = async opts => { if (opts.relative.includes('build.62')) throw new Error('INPUT_CHANGED'); return require('../vendor/engine/exchange-safe-read.cjs').safeReadFile(opts); };
  assert.deepEqual(await updater.scan({ root: w.root, installationId: CTX.installationId, running: '0.1.0-build.58', failed: [], readKey: async () => KEY, validators, read: busy }), { note: null, codes: [] });
  assert.equal((await updater.scan({ root: w.root, installationId: CTX.installationId, running: '0.1.0-build.58', failed: ['0.1.0-build.62'], readKey: async () => KEY, validators })).note.version, '0.1.0-build.59');
  // No Courier updates folder at all.
  assert.deepEqual(await updater.listVersions(path.join(w.base, 'nowhere')), []);
});

test('stage: every part and the joined build checked, then unpacked in the courier\'s own folder', async () => {
  const w = machineWorld();
  const note = v => ({ version: v, buildSha256: null, manifest: null });
  const ready = async v => {
    const r = await updater.scan({ root: w.root, installationId: CTX.installationId, running: '0.1.0-build.58', failed: [], readKey: async () => KEY, validators });
    assert.equal(r.note.version, v);
    return r.note;
  };
  publish(w.root, '0.1.0-build.60', { parts: 3 });
  const n = await ready('0.1.0-build.60');
  const s = await updater.stage({ dir: w.dir, root: w.root, note: n });
  assert.equal(s.ok, true);
  assert.equal(s.program, path.join(w.dir, 'Updates', 'stage', '0.1.0-build.60', 'program'));
  assert.equal(updater.versionOf(s.program), '0.1.0-build.60');
  assert.ok(!fs.existsSync(path.join(w.dir, 'Updates', 'stage', '0.1.0-build.60', 'build.zip')), 'the joined zip is not kept');
  // Already staged: used as it is.
  assert.deepEqual(await updater.stage({ dir: w.dir, root: w.root, note: n, freeBytes: () => { throw new Error('not asked'); } }), s);

  const cases = [
    ['RELEASE_PART_MISSING', (at, ps) => fs.rmSync(path.join(at, ps[1].name))],
    ['RELEASE_PART_MISMATCH', (at, ps) => { const p = path.join(at, ps[0].name); const b = fs.readFileSync(p); b[3] ^= 1; fs.writeFileSync(p, b); }],
    ['RELEASE_PART_MISMATCH', (at, ps) => fs.appendFileSync(path.join(at, ps[0].name), 'x')],
  ];
  let k = 61;
  for (const [code, damage] of cases) {
    const v = '0.1.0-build.' + k++;
    publish(w.root, v, { damage });
    assert.deepEqual(await updater.stage({ dir: w.dir, root: w.root, note: await ready(v) }), { ok: false, code }, code);
    assert.ok(!fs.existsSync(path.join(w.dir, 'Updates', 'stage', v)), 'nothing half made is kept');
  }
  // The parts check out but their join is not the build (a manifest whose build hash lies cannot pass N7, so the
  // build is checked as the manifest says, here with the manifest read and then changed in memory).
  const v = '0.1.0-build.70';
  publish(w.root, v);
  const bad = await ready(v);
  bad.manifest = JSON.parse(JSON.stringify(bad.manifest));
  bad.manifest.build.sha256 = sha('another build');
  assert.deepEqual(await updater.stage({ dir: w.dir, root: w.root, note: bad }), { ok: false, code: 'RELEASE_BUILD_MISMATCH' });
  // No space: nothing fetched.
  const v2 = '0.1.0-build.71';
  publish(w.root, v2);
  assert.deepEqual(await updater.stage({ dir: w.dir, root: w.root, note: await ready(v2), freeBytes: () => 10 }), { ok: false, code: 'UPDATE_NO_SPACE' });
  // A package whose own version is not the note's.
  const v3 = '0.1.0-build.72';
  publish(w.root, v3, { zip: packageZip('0.1.0-build.1') });
  assert.deepEqual(await updater.stage({ dir: w.dir, root: w.root, note: await ready(v3) }), { ok: false, code: 'UPDATE_PACKAGE_INVALID' });
  // A link in Courier updates is never followed.
  if (!WIN) {
    const v4 = '0.1.0-build.73';
    const { at } = publish(w.root, v4);
    const n4 = await ready(v4);
    const part = path.join(at, n4.manifest.parts[0].name);
    const outside = path.join(w.base, 'outside.bin');
    fs.renameSync(part, outside);
    fs.symlinkSync(outside, part);
    assert.deepEqual(await updater.stage({ dir: w.dir, root: w.root, note: n4 }), { ok: false, code: 'RELEASE_PART_MISMATCH' });
  }
  assert.equal(typeof note, 'function');
});

// ---------- the update check in the worker ----------

// A fake delivery pass: what it shows the update check, whether a pass runs, and its install lock.
function fakePass(w, { boards = ['BD0001'], windows = [], readAgo = 10 * MIN, fixedRead = false, now } = {}) {
  const p = { locked: 0, running: false };
  // The lists read readAgo before now (passes keep reading them), or, fixedRead, once and never again.
  const first = now() - readAgo, readAt = () => (fixedRead ? first : now() - readAgo);
  p.forUpdate = () => ({ boards, applied: Object.fromEntries(boards.map(b => [b, list(b, windows)])), readAtMs: Object.fromEntries(boards.map(b => [b, readAt()])) });
  p.busy = () => p.running;
  p.forInstall = async fn => { p.locked++; return fn(); };
  return p;
}

function checkWorld(opts = {}) {
  const w = machineWorld();
  w.t = opts.t || new Date(2026, 11, 4, 14, 0).getTime();          // 2:00 pm on the machine's clock
  w.log = memLog();
  w.spawned = [];
  w.pass = fakePass(w, { ...opts, now: () => w.t });
  w.inUse = new Set();
  w.updater = () => updater.createUpdater({ dir: w.dir, log: w.log, pass: w.pass, running: '0.1.0-build.58', readKey: async () => KEY,
    hooks: { now: () => w.t, validators, freeBytes: (...a) => w.free(...a), fileInUse: f => w.inUse.has(f), goMs: opts.goMs || 50,
      spawn: (exe, args, o) => { w.spawned.push({ exe, args, o }); return w.child ? w.child() : { on: () => {}, unref: () => {} }; } } });
  w.free = () => 1e12;
  return w;
}

test('check: Fast installs at the first moment allowed: the new release\'s own installer, the install marked as under way', async () => {
  const w = checkWorld();
  publish(w.root, '0.1.0-build.60', { mode: 'fast' });
  const u = w.updater();
  assert.equal(await u.look(), 'UPDATE_STARTING');
  assert.equal(w.spawned.length, 1);
  const prog = path.join(w.dir, 'Updates', 'stage', '0.1.0-build.60', 'program');
  assert.equal(w.spawned[0].exe, updater.nodeOf(prog));
  assert.deepEqual(w.spawned[0].args, [path.join(prog, 'app', 'packaging', 'install.js'), '--update']);
  assert.ok(fs.existsSync(w.spawned[0].exe) && fs.existsSync(w.spawned[0].args[0]), 'both are in the unpacked release');
  assert.deepEqual({ cwd: w.spawned[0].o.cwd, detached: w.spawned[0].o.detached, windowsHide: w.spawned[0].o.windowsHide }, { cwd: w.dir, detached: true, windowsHide: true });
  assert.equal(w.pass.locked, 1, 'started inside the install lock (no pass, no copy)');
  assert.deepEqual(updater.loadState(w.dir).pending, { version: '0.1.0-build.60', atMs: w.t, safe: false });
  assert.ok(updater.preparedOk(w.dir, '0.1.0-build.60'), 'program.new was copied before the lock');
  assert.equal(updater.versionOf(path.join(w.dir, 'program.new')), '0.1.0-build.60');
  assert.deepEqual(w.log.codes(), ['UPDATE_READY', 'UPDATE_STARTING']);
  // While the installer runs (its beat is fresh), nothing more is done.
  updater.writeInstallerBeat(w.dir, w.t);
  assert.equal(await u.look(), 'UPDATE_INSTALLER_RUNNING');
  // An install started whose installer was never heard from: tried again after a while, at most 3 times, then failed.
  updater.clearInstallerBeat(w.dir);
  for (let i = 1; i <= updater.MAX_TRIES; i++) {
    w.t += 4 * MIN;
    assert.equal(await u.look(), 'UPDATE_NOT_STARTED');
    if (i < updater.MAX_TRIES) {
      assert.deepEqual(updater.loadState(w.dir).tries, { '0.1.0-build.60': i });
      assert.equal(updater.loadState(w.dir).failed.length, 0, 'not failed for a try that never swapped');
      assert.equal(await u.look(), 'UPDATE_RETRY_LATER');
      w.t += updater.RETRY_AFTER_TRY_MS;
      assert.equal(await u.look(), 'UPDATE_STARTING');
    }
  }
  assert.deepEqual(updater.loadState(w.dir).failed, ['0.1.0-build.60']);
  assert.equal(await u.look(), null, 'the failed version is not looked at again');
  assert.equal(w.spawned.length, updater.MAX_TRIES);
  cleanLogs(w.log.lines);
});

test('check: never during a hold, a copy, a list not read for 24 hours or with a file open (Fast and Update now alike); nothing fetched in a hold', async () => {
  for (const [why, opts, code] of [
    ['hold', { windows: [game(new Date(2026, 11, 4, 15, 30).getTime(), new Date(2026, 11, 4, 18, 0).getTime())] }, 'UPDATE_WAIT_HOLD'],
    ['stale', { readAgo: 25 * HOUR }, 'UPDATE_WAIT_LIST_STALE'],
  ]) {
    const w = checkWorld(opts);
    publish(w.root, '0.1.0-build.60', { mode: 'fast', now: true });
    assert.equal(await w.updater().look(), code, why);
    assert.equal(w.spawned.length, 0);
    assert.ok(!fs.existsSync(path.join(w.dir, 'Updates', 'stage', '0.1.0-build.60')), why + ': nothing fetched');
    assert.deepEqual(w.log.codes(), ['UPDATE_READY', code]);
  }
  // A copy running.
  const c = checkWorld();
  publish(c.root, '0.1.0-build.60');
  c.pass.running = true;
  assert.equal(await c.updater().look(), 'UPDATE_WAIT_COPY');
  // A file the courier put in a play folder is open (playing).
  const o = checkWorld();
  publish(o.root, '0.1.0-build.60');
  fs.writeFileSync(path.join(o.hype, 'hype-opening.mp4'), 'x');
  await ondisk.recordOnDisk(o.dir, { job: 'hype_videos', savedName: 'hype-opening.mp4', fileKey: 'EF0012', version: 1, md5: 'a'.repeat(32), source: 'delivery' });
  o.inUse.add(path.join(o.hype, 'hype-opening.mp4'));
  const u = o.updater();
  assert.equal(await u.look(), 'UPDATE_WAIT_FILE_OPEN');
  assert.equal(o.spawned.length, 0);
  assert.equal(await u.look(), 'UPDATE_WAIT_FILE_OPEN');
  assert.deepEqual(o.log.codes(), ['UPDATE_READY', 'UPDATE_WAIT_FILE_OPEN'], 'a wait is logged when it changes, not every look');
  o.inUse.clear();
  assert.equal(await u.look(), 'UPDATE_STARTING', 'closed: it goes');
});

test('check: the open-file test is asked again inside the lock, just before the installer starts', async () => {
  const w = checkWorld();
  publish(w.root, '0.1.0-build.60');
  fs.writeFileSync(path.join(w.hype, 'hype-opening.mp4'), 'x');
  await ondisk.recordOnDisk(w.dir, { job: 'hype_videos', savedName: 'hype-opening.mp4', fileKey: 'EF0012', version: 1, md5: 'a'.repeat(32), source: 'delivery' });
  const realLock = w.pass.forInstall;
  w.pass.forInstall = fn => { w.inUse.add(path.join(w.hype, 'hype-opening.mp4')); return realLock(fn); };
  assert.equal(await w.updater().look(), 'UPDATE_WAIT_FILE_OPEN');
  assert.equal(w.spawned.length, 0);
  assert.equal(updater.loadState(w.dir).pending, null);
});

test('check: Safe waits for 1:00 to 5:00 am and installs once a night; Update now goes at once', async () => {
  const w = checkWorld();
  publish(w.root, '0.1.0-build.60', { mode: 'safe' });
  const u = w.updater();
  assert.equal(await u.look(), 'UPDATE_WAIT_NIGHT');
  assert.ok(!fs.existsSync(path.join(w.dir, 'Updates', 'stage', '0.1.0-build.60')), 'nothing fetched before its time');
  w.t = new Date(2026, 11, 5, 2, 30).getTime();
  assert.equal(await u.look(), 'UPDATE_STARTING');
  assert.equal(updater.loadState(w.dir).pending.safe, true);
  assert.equal(updater.loadState(w.dir).lastSafeDay, null, 'the night is used up only by a swap (the installer)');
  // The installer swapped, then went back: the night is used up. A newer version the same night waits for the next.
  updater.swapped(w.dir, '0.1.0-build.60', w.t);
  updater.markFailed(w.dir, '0.1.0-build.60');
  assert.equal(updater.loadState(w.dir).lastSafeDay, '2026-12-05');
  publish(w.root, '0.1.0-build.61', { mode: 'safe' });
  w.t = new Date(2026, 11, 5, 3, 30).getTime();
  assert.equal(await u.look(), 'UPDATE_WAIT_NIGHT');
  w.t = new Date(2026, 11, 6, 1, 0).getTime();
  assert.equal(await u.look(), 'UPDATE_STARTING');
  assert.equal(w.spawned.length, 2);
  // An unknown mode is Safe (N3); Update now at 2 pm goes in either mode.
  const n = checkWorld();
  publish(n.root, '0.1.0-build.60', { mode: 'Fast', now: true });
  assert.equal(await n.updater().look(), 'UPDATE_STARTING');
  assert.equal(updater.loadState(n.dir).lastSafeDay, null, 'Update now does not use up the night');
});

test('check: a machine not paired yet, or a part that does not match, installs nothing (the part is fetched again an hour later)', async () => {
  const w = checkWorld();
  setupStore.saveSetup(w.dir, { setupVersion: 1, root: w.root, boards: ['BD0001'], installationId: null });
  publish(w.root, '0.1.0-build.60');
  assert.equal(await w.updater().look(), null);
  const p = checkWorld();
  publish(p.root, '0.1.0-build.60', { damage: (at, ps) => fs.appendFileSync(path.join(at, ps[0].name), 'x') });
  const u = p.updater();
  assert.equal(await u.look(), 'RELEASE_PART_MISMATCH');
  assert.equal(await u.look(), 'UPDATE_RETRY_LATER');
  p.t += HOUR;
  assert.equal(await u.look(), 'RELEASE_PART_MISMATCH');
  assert.deepEqual(p.log.codes(), ['UPDATE_READY', 'RELEASE_PART_MISMATCH'], 'each code once per version');
  assert.equal(p.spawned.length, 0);
});

test('check: the lock is held until the installer ends (no timer while it may still stop the courier)', async () => {
  const EventEmitter = require('events');
  const w = checkWorld({ goMs: 60000 });
  publish(w.root, '0.1.0-build.60');
  let child;
  w.child = () => { child = new EventEmitter(); child.unref = () => {}; return child; };
  let done = false, inLock = false;
  const real = w.pass.forInstall;
  w.pass.forInstall = fn => real(async () => { inLock = true; try { return await fn(); } finally { inLock = false; } });
  const looking = w.updater().look().then(r => { done = r; });
  assert.ok(await waitFor(() => w.spawned.length === 1));
  await sleep(300);
  assert.equal(done, false, 'still holding the lock');
  assert.equal(inLock, true);
  child.emit('exit', 0);
  await looking;
  assert.equal(done, 'UPDATE_STARTING');
  assert.equal(inLock, false);
  // The installer refuses to stop the courier once GO_MS has passed, so the lock is let go after that and a margin.
  assert.ok(updater.GO_MS <= 90 * 1000 && updater.LOCK_MARGIN_MS >= 30 * 1000);
});

test('check: the Safe hours are asked again inside the lock: a download that ends after 5:00 am waits for the next night', async () => {
  const w = checkWorld({ t: new Date(2026, 11, 5, 4, 55).getTime() });
  publish(w.root, '0.1.0-build.60', { mode: 'safe' });
  w.free = () => { w.t = new Date(2026, 11, 5, 5, 1).getTime(); return 1e12; };   // the fetch takes past 5:00
  assert.equal(await w.updater().look(), 'UPDATE_WAIT_NIGHT');
  assert.equal(w.spawned.length, 0);
  assert.equal(updater.loadState(w.dir).pending, null);
  assert.equal(updater.loadState(w.dir).lastSafeDay, null);
  // A list not read for 24 hours by then: also asked again inside the lock.
  const s = checkWorld({ readAgo: 24 * HOUR - 2 * MIN, fixedRead: true });
  publish(s.root, '0.1.0-build.60');
  s.free = () => { s.t += 5 * MIN; return 1e12; };
  assert.equal(await s.updater().look(), 'UPDATE_WAIT_LIST_STALE');
  assert.equal(s.spawned.length, 0);
});

test('check: a fetch that throws (a full disk, a Drive file that won\'t open) leaves nothing, and the wait is kept across a restart', async () => {
  const w = checkWorld();
  publish(w.root, '0.1.0-build.60');
  const orig = fs.promises.open;
  fs.promises.open = async function (p, ...a) {
    const h = await orig.call(this, p, ...a);
    if (typeof p === 'string' && p.endsWith('build.zip.tmp')) h.write = async () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }); };
    return h;
  };
  try { assert.equal(await w.updater().look(), 'UPDATE_NO_SPACE'); } finally { fs.promises.open = orig; }
  assert.ok(!fs.existsSync(path.join(w.dir, 'Updates', 'stage', '0.1.0-build.60')), 'no build.zip.tmp, no stage');
  assert.equal(updater.loadState(w.dir).retryAt['0.1.0-build.60'], w.t + updater.RETRY_AFTER_PART_MS);
  // A new worker (a restart): still waits; an hour later, it fetches again.
  assert.equal(await w.updater().look(), 'UPDATE_RETRY_LATER');
  w.t += updater.RETRY_AFTER_PART_MS;
  assert.equal(await w.updater().look(), 'UPDATE_STARTING');
  // Other errors opening a part: a coded failure, retried later.
  const e = checkWorld();
  publish(e.root, '0.1.0-build.60');
  fs.promises.open = async function (p, ...a) { if (typeof p === 'string' && p.includes('win-x64.zip.00')) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return orig.call(this, p, ...a); };
  try { assert.equal(await e.updater().look(), 'UPDATE_FETCH_FAILED'); } finally { fs.promises.open = orig; }
  assert.ok(updater.loadState(e.dir).retryAt['0.1.0-build.60'] > e.t);
});

test('check: free space that can\'t be read means no install (fails closed)', async () => {
  const w = checkWorld();
  publish(w.root, '0.1.0-build.60');
  w.free = () => { throw new Error('statfs'); };
  assert.equal(await w.updater().look(), 'UPDATE_SPACE_UNKNOWN');
  assert.equal(w.spawned.length, 0);
});

test('stage: a checked stage stays when one look finds no note; it goes after a day, or for a newer version', async () => {
  const w = machineWorld();
  publish(w.root, '0.1.0-build.60');
  const r = await updater.scan({ root: w.root, installationId: CTX.installationId, running: '0.1.0-build.58', failed: [], readKey: async () => KEY, validators });
  const t = Date.parse('2026-12-04T10:00:00-06:00');
  assert.equal((await updater.stage({ dir: w.dir, root: w.root, note: r.note, nowMs: t })).ok, true);
  const at = path.join(w.dir, 'Updates', 'stage', '0.1.0-build.60');
  await updater.tidyStage(w.dir, null, '0.1.0-build.58', t + HOUR);
  assert.ok(fs.existsSync(at), 'kept when a look misses the note');
  await updater.tidyStage(w.dir, null, '0.1.0-build.58', t + 24 * HOUR);
  assert.ok(!fs.existsSync(at), 'gone after a day');
  assert.equal((await updater.stage({ dir: w.dir, root: w.root, note: r.note, nowMs: t })).ok, true);
  await updater.tidyStage(w.dir, '0.1.0-build.61', '0.1.0-build.58', t + MIN);
  assert.ok(!fs.existsSync(at), 'gone for a newer version');
  assert.equal((await updater.stage({ dir: w.dir, root: w.root, note: r.note, nowMs: t })).ok, true);
  await updater.tidyStage(w.dir, null, '0.1.0-build.60', t + MIN);
  assert.ok(!fs.existsSync(at), 'gone once that version runs');
});

test('copy marker: the pass marks every copy under its lock; the installer sees a copy running, not a left-over marker', async () => {
  const w = machineWorld();
  const pass = createPass({ dir: w.dir, loadSetup: () => ({ setup: null, problem: null }) });
  const now = Date.now();
  let seen = null;
  await pass.exclusive(async () => { seen = updater.copyRunning(w.dir, now); });
  assert.equal(seen, true, 'marked while a copy holds the lock');
  assert.equal(updater.copyRunning(w.dir, now), false, 'cleared after');
  await pass.forInstall(async () => { seen = updater.copyRunning(w.dir, now); });
  assert.equal(seen, false, 'the install lock is not a copy');
  // The installer's check: a copy running waits; a marker of a process gone, or too old, is left over.
  updater.markCopy(w.dir, now);
  assert.equal(await updater.waitFromDisk({ dir: w.dir, nowMs: now }), 'UPDATE_WAIT_COPY');
  const gone = cp.spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
  updater.markCopy(w.dir, now, Number(gone));
  assert.equal(updater.copyRunning(w.dir, now), false);
  updater.markCopy(w.dir, now - updater.COPY_STALE_MS);
  assert.equal(updater.copyRunning(w.dir, now), false);
  updater.clearCopy(w.dir);
});

test('reads: written when the boards change or a time moves 15 minutes, not at every read', () => {
  assert.equal(updater.readsDue(null, {}), false);
  assert.equal(updater.readsDue(null, { BD0001: 1 }), true);
  assert.equal(updater.readsDue({ BD0001: 0 }, { BD0001: 15 * MIN - 1 }), false);
  assert.equal(updater.readsDue({ BD0001: 0 }, { BD0001: 15 * MIN }), true);
  assert.equal(updater.readsDue({ BD0001: 0 }, { BD0001: 0, BD0002: 0 }), true);
  assert.equal(updater.readsDue({ BD0001: 0, BD0002: 0 }, { BD0001: 0 }), true);
});

test('note: the mac is compared in constant time', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'core', 'update.js'), 'utf8');
  assert.match(src, /crypto\.timingSafeEqual\(got, exp\)/);
  assert.doesNotMatch(src, /n\.auth\.mac !== want/);
});

test('check: the look opens nothing of the Engine\'s, and no other machine\'s note', async () => {
  const w = checkWorld();
  publish(w.root, '0.1.0-build.60', { notes: [CTX.installationId, OTHER] });
  const seen = [];
  const orig = { open: fs.promises.open, readdir: fs.promises.readdir, lstat: fs.promises.lstat, readFile: fs.promises.readFile, openSync: fs.openSync, readFileSync: fs.readFileSync, readdirSync: fs.readdirSync };
  for (const k of ['open', 'readdir', 'readFile']) fs.promises[k] = function (p, ...a) { if (typeof p === 'string') seen.push(path.resolve(p)); return orig[k].call(this, p, ...a); };
  for (const k of ['openSync', 'readFileSync', 'readdirSync']) fs[k] = function (p, ...a) { if (typeof p === 'string') seen.push(path.resolve(p)); return orig[k].call(this, p, ...a); };
  try { assert.equal(await w.updater().look(), 'UPDATE_STARTING'); } finally { Object.assign(fs.promises, { open: orig.open, readdir: orig.readdir, readFile: orig.readFile }); Object.assign(fs, { openSync: orig.openSync, readFileSync: orig.readFileSync, readdirSync: orig.readdirSync }); }
  const under = seen.filter(p => p.startsWith(w.root + path.sep));
  assert.ok(under.length > 0);
  assert.deepEqual(under.filter(p => p.includes('Engine updates') || p.includes(OTHER)), []);
  assert.deepEqual(under.filter(p => !p.startsWith(path.join(w.root, EX, 'Courier updates'))), []);
});

// ---------- the pass's side ----------

test('pass: each list read from Drive is timed (applied or the same bytes) and kept for the installer; forUpdate shows it', async () => {
  const w = machineWorld();
  let t = Date.parse('2026-12-04T10:00:00-06:00');
  const doc = list('BD0001');
  const p = path.join(w.root, EX, 'To Boards', 'BD0001', 'list.json');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(doc));
  const writer = { boardListReceived: async () => ({ ok: true }), courierHeartbeat: async () => ({ ok: true }), buttonCheck: async () => ({ ok: true }), close: async () => {} };
  const pass = createPass({ dir: w.dir, now: () => t, loadSetup: () => ({ setup: setupStore.loadSetup(w.dir).setup, problem: null }), makeReports: () => writer,
    hooks: { copy: { freeBytes: () => 1e12, fileInUse: () => false }, freeBytes: () => 5e9 } });
  assert.deepEqual(pass.forUpdate(), { boards: ['BD0001'], applied: {}, readAtMs: {} });
  await pass.runOnce();
  assert.deepEqual(pass.forUpdate().readAtMs, { BD0001: t });
  assert.equal(pass.forUpdate().applied.BD0001.listSequence, 3);
  assert.deepEqual(updater.loadReads(w.dir), { BD0001: t });
  t += MIN;
  await pass.runOnce();                                             // a minute later: a read, not worth a write
  assert.deepEqual(pass.forUpdate().readAtMs, { BD0001: t });
  assert.deepEqual(updater.loadReads(w.dir), { BD0001: t - MIN });
  t += HOUR;
  await pass.runOnce();                                             // the same bytes: still a read
  assert.deepEqual(updater.loadReads(w.dir), { BD0001: t });
  const read = t;
  fs.rmSync(p);                                                     // the list can't be read: not a read
  t += HOUR;
  await pass.runOnce();
  assert.deepEqual(pass.forUpdate().readAtMs, { BD0001: read });
  // forInstall waits for a pass under way, and no pass starts while it runs.
  const order = [];
  const running = pass.trigger().then(() => order.push('pass'));
  await pass.forInstall(async () => { order.push('install'); assert.equal(pass.busy(), false); });
  await running;
  assert.deepEqual(order, ['pass', 'install']);
});

// ---------- the installer's update mode, on made-up profile folders ----------

const HERE = { version: process.version, platform: process.platform, arch: process.arch };
const sha256Of = f => sha(fs.readFileSync(f));
// A package of this repository with its version stamped. Off Windows its "node" is a tiny launcher for the Node running
// the tests; on Windows the real pinned node.exe (CI's Node is the pinned one).
function pkg(base, version, name) {
  const out = path.join(base, name);
  if (WIN) return path.join(build({ out, version }), 'program');
  const launcher = path.join(base, 'node-launcher');
  if (!fs.existsSync(launcher)) fs.writeFileSync(launcher, '#!/bin/sh\nexec "' + process.execPath + '" "$@"\n', { mode: 0o755 });
  return path.join(build({ out, node: launcher, pin: Object.assign({ sha256: sha256Of(launcher) }, HERE), version }), 'program');
}
const profile = name => {
  const base = WIN ? fs.realpathSync.native(tmp(name)) : tmp(name);
  const env = Object.assign({}, process.env, { LOCALAPPDATA: path.join(base, 'L'), APPDATA: path.join(base, 'R'), COURIER_NO_BROWSER: '1', COURIER_NO_PAUSE: '1',
    COURIER_HEARTBEAT_MS: '300' });
  fs.mkdirSync(env.LOCALAPPDATA, { recursive: true });
  fs.mkdirSync(env.APPDATA, { recursive: true });
  return { base, env, dir: path.join(env.LOCALAPPDATA, 'PiRaiders Courier') };
};
const logCodes = dir => fs.readFileSync(path.join(dir, 'logs', 'courier.log'), 'utf8').trim().split('\n').map(l => l.split(' ')[1]);
// A release whose worker never starts (it ends at once, before its heartbeat).
function broken(program) {
  fs.writeFileSync(path.join(program, 'app', 'src', 'app', 'worker.js'), "'use strict';\nprocess.exit(3);\n");
  return program;
}
// A release whose worker beats once and then dies (the watcher starts it again and again).
function shortLived(program) {
  fs.writeFileSync(path.join(program, 'app', 'src', 'app', 'worker.js'), "'use strict';\nconst u = require('../machine/update.js');\n" +
    "u.writeHeartbeat(require('../machine/settings.js').settingsDir(process.env), require('../../package.json').version, Date.now());\n" +
    'setTimeout(() => process.exit(4), 400);\n');
  return program;
}
// What the courier's worker does before it starts the installer: program.new copied, the install marked as under way.
async function ready(dir, program, { safe = false, atMs = Date.now() } = {}) {
  const version = updater.versionOf(program);
  assert.equal(await updater.prepare({ dir, program, version, buildSha256: 'made-up' }), null);
  const st = updater.loadState(dir);
  st.pending = { version, atMs, safe };
  updater.saveState(dir, st);
}
const NO_COPY = { copy: () => { throw new Error('the installer must not copy: program.new is prepared'); },
  rename: (a, b) => fs.renameSync(a, b), rm: p => fs.rmSync(p, { recursive: true, force: true }), shortcut: (l, s, p) => require('../packaging/shortcut.js').write(l, s, p) };

test('update: the new version starts and stays up, the version before is kept; one that never starts, or keeps dying, goes back by itself', { timeout: 300000 }, async () => {
  const { base, env, dir } = profile('cup-');
  const a = pkg(base, '0.1.0-build.1', 'a'), b = pkg(base, '0.1.0-build.2', 'b'), c = broken(pkg(base, '0.1.0-build.3', 'c'));
  const d = shortLived(pkg(base, '0.1.0-build.4', 'd'));
  assert.deepEqual(await installer.install({ program: a, env }), { ok: true, code: 'INSTALLED_AND_STARTED' });
  assert.ok(await waitFor(() => { const h = updater.readHeartbeat(dir); return h && h.version === '0.1.0-build.1'; }), 'the first worker beats');
  const s1 = await instance.ask(dir, 'status');
  fs.writeFileSync(path.join(dir, 'settings.json.keep'), 'his');   // anything of his outside program/ is never touched

  // B starts and stays up: installed with nothing copied by the installer (program.new prepared), A kept.
  await ready(dir, b);
  assert.deepEqual(await installer.update({ program: b, env, startWaitMs: 60000, healthyMs: 1500, ops: NO_COPY }), { ok: true, code: 'UPDATE_INSTALLED' });
  assert.ok(!alive(s1.watcherPid), 'the old courier was stopped first');
  assert.equal(updater.versionOf(path.join(dir, 'program')), '0.1.0-build.2');
  assert.equal(updater.versionOf(path.join(dir, 'program.old')), '0.1.0-build.1', 'the version before is kept');
  assert.equal(updater.readHeartbeat(dir).version, '0.1.0-build.2');
  assert.equal(updater.loadState(dir).pending, null);
  assert.equal(updater.installerAlive(dir, Date.now()), false, 'the installer\'s beat is cleared when it ends');
  assert.equal(fs.readFileSync(path.join(dir, 'settings.json.keep'), 'utf8'), 'his');

  // C never starts its worker: no board served, so it goes back as soon as it has waited; B runs again; C is failed.
  await ready(dir, c);
  assert.deepEqual(await installer.update({ program: c, env, startWaitMs: 3000, healthyMs: 1500, pollMs: 200 }), { ok: true, code: 'UPDATE_WENT_BACK' });
  assert.equal(updater.versionOf(path.join(dir, 'program')), '0.1.0-build.2');
  assert.ok(!fs.existsSync(path.join(dir, 'program.failed')));
  assert.deepEqual(updater.loadState(dir).failed, ['0.1.0-build.3']);
  assert.ok(await waitFor(async () => { const h = updater.readHeartbeat(dir); const s = await instance.ask(dir, 'status'); return h && h.version === '0.1.0-build.2' && s && s.workerPid; }), 'B runs again');

  // D beats once and dies (restarted by its watcher): it does not stay up, so it goes back too.
  await ready(dir, d);
  assert.deepEqual(await installer.update({ program: d, env, startWaitMs: 20000, healthyMs: 3000, pollMs: 200 }), { ok: true, code: 'UPDATE_WENT_BACK' });
  assert.equal(updater.versionOf(path.join(dir, 'program')), '0.1.0-build.2');
  assert.deepEqual(updater.loadState(dir).failed, ['0.1.0-build.3', '0.1.0-build.4']);
  const codes = logCodes(dir);
  for (const c2 of ['UPDATE_INSTALLING', 'UPDATE_INSTALLED', 'UPDATE_NOT_STARTED', 'UPDATE_WENT_BACK']) assert.ok(codes.includes(c2), c2);
  for (const l of fs.readFileSync(path.join(dir, 'logs', 'courier.log'), 'utf8').trim().split('\n')) assert.match(l, logfmt.LINE);
  assert.deepEqual(await uninstall({ dir, env, remove: true }), { ok: true, code: 'STOPPED' });
});

test('update: the installer checks once more and stops nothing when it is too late, a copy runs, a game is near or a Safe install is past 5:00 am', { timeout: 300000 }, async () => {
  const { base, env, dir } = profile('cug-');
  const a = pkg(base, '0.1.0-build.1', 'a'), b = pkg(base, '0.1.0-build.2', 'b');
  assert.deepEqual(await installer.install({ program: a, env }), { ok: true, code: 'INSTALLED_AND_STARTED' });
  const s1 = await waitFor(async () => { const s = await instance.ask(dir, 'status'); return s && s.workerPid ? s : null; });
  const untouched = async () => {
    const s = await instance.ask(dir, 'status');
    assert.equal(s && s.watcherPid, s1.watcherPid, 'the courier was not stopped');
    assert.equal(updater.versionOf(path.join(dir, 'program')), '0.1.0-build.1');
    assert.equal(updater.loadState(dir).pending, null);
  };
  // Not the install marked as under way.
  assert.deepEqual(await installer.update({ program: b, env }), { ok: false, code: 'UPDATE_NOT_PENDING' });
  await untouched();
  // Too late: the courier's last check was more than GO_MS ago (it may be copying again). A try, not a failure.
  await ready(dir, b, { atMs: Date.now() - updater.GO_MS - 1000 });
  assert.deepEqual(await installer.update({ program: b, env }), { ok: false, code: 'UPDATE_TOO_LATE' });
  await untouched();
  assert.deepEqual(updater.loadState(dir).tries, { '0.1.0-build.2': 1 });
  assert.deepEqual(updater.loadState(dir).failed, []);
  // A copy running (the pass's marker, a live process).
  await ready(dir, b);
  updater.markCopy(dir, Date.now());
  assert.deepEqual(await installer.update({ program: b, env }), { ok: false, code: 'UPDATE_WAIT_COPY' });
  updater.clearCopy(dir);
  await untouched();
  // A game within 2 hours on a served board.
  setupStore.saveSetup(dir, { setupVersion: 1, root: path.join(base, 'drive'), boards: ['BD0001'], installationId: null });
  fs.mkdirSync(path.join(dir, 'Lists'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Lists', 'BD0001.json'), JSON.stringify(list('BD0001', [game(Date.now() + 30 * MIN, Date.now() + 3 * HOUR)])));
  updater.saveReads(dir, { BD0001: Date.now() - MIN });
  await ready(dir, b);
  assert.deepEqual(await installer.update({ program: b, env }), { ok: false, code: 'UPDATE_WAIT_HOLD' });
  await untouched();
  fs.rmSync(path.join(dir, 'setup.json'));
  // Safe, and the machine's clock now past 5:00 am.
  await ready(dir, b, { safe: true });
  const afternoon = new Date(2026, 11, 4, 14, 0).getTime(), offset = afternoon - Date.now();
  assert.deepEqual(await installer.update({ program: b, env, now: () => Date.now() + offset }), { ok: false, code: 'UPDATE_TOO_LATE' },
    'the clock jump is also too late for the deadline');
  await ready(dir, b, { safe: true, atMs: afternoon });
  assert.deepEqual(await installer.update({ program: b, env, now: () => Date.now() + offset }), { ok: false, code: 'UPDATE_WAIT_NIGHT' });
  await untouched();
  assert.equal(updater.loadState(dir).lastSafeDay, null, 'no night used up without a swap');
  assert.deepEqual(updater.loadState(dir).failed, []);
  assert.deepEqual(await uninstall({ dir, env, remove: true }), { ok: true, code: 'STOPPED' });
});

test('update: going back while the new courier runs waits for a copy and for a game\'s hold, and goes when both are over', { timeout: 300000 }, async () => {
  const { base, env, dir } = profile('cuh-');
  const b = pkg(base, '0.1.0-build.2', 'b'), c = broken(pkg(base, '0.1.0-build.3', 'c'));
  assert.deepEqual(await installer.install({ program: b, env }), { ok: true, code: 'INSTALLED_AND_STARTED' });
  await ready(dir, c);
  // As soon as C is in place, a game comes within the hour and a copy is running.
  const root = path.join(base, 'drive');
  fs.mkdirSync(root);
  let armed = false;
  const ops = Object.assign({}, NO_COPY, { shortcut: (l, s, p) => {
    NO_COPY.shortcut(l, s, p);
    setupStore.saveSetup(dir, { setupVersion: 1, root, boards: ['BD0001'], installationId: null });
    fs.mkdirSync(path.join(dir, 'Lists'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Lists', 'BD0001.json'), JSON.stringify(list('BD0001', [game(Date.now() + 30 * MIN, Date.now() + 3 * HOUR)])));
    updater.saveReads(dir, { BD0001: Date.now() - MIN });
    updater.markCopy(dir, Date.now());
    armed = true;
  } });
  const going = installer.update({ program: c, env, startWaitMs: 2000, healthyMs: 1000, pollMs: 200, ops });
  assert.ok(await waitFor(() => { try { return logCodes(dir).includes('UPDATE_WAIT_COPY'); } catch { return false; } }, 60000), 'it waits for the copy');
  assert.ok(armed);
  assert.equal(updater.versionOf(path.join(dir, 'program')), '0.1.0-build.3', 'not gone back during the copy');
  updater.clearCopy(dir);
  assert.ok(await waitFor(() => logCodes(dir).includes('UPDATE_WAIT_HOLD'), 30000), 'then it waits for the hold');
  assert.equal(updater.versionOf(path.join(dir, 'program')), '0.1.0-build.3', 'not gone back during the hold');
  assert.ok(await instance.ask(dir, 'status'), 'the new courier (its watcher) is still running');
  assert.equal(updater.installerAlive(dir, Date.now()), true, 'the installer beats while it waits');
  // The game moves to next week: the hold is over.
  fs.writeFileSync(path.join(dir, 'Lists', 'BD0001.json'), JSON.stringify(list('BD0001', [game(Date.now() + 7 * 24 * HOUR, Date.now() + 7 * 24 * HOUR + 3 * HOUR)])));
  assert.deepEqual(await going, { ok: true, code: 'UPDATE_WENT_BACK' });
  assert.equal(updater.versionOf(path.join(dir, 'program')), '0.1.0-build.2');
  assert.deepEqual(updater.loadState(dir).failed, ['0.1.0-build.3']);
  assert.deepEqual(await uninstall({ dir, env, remove: true }), { ok: true, code: 'STOPPED' });
});

test('update: an install that can\'t swap is tried again a few times, not failed at once; a bad package is failed at once', { skip: WIN && 'same code on Windows; the real package runs above', timeout: 120000 }, async () => {
  const { base, env, dir } = profile('cuf-');
  const a = pkg(base, '0.1.0-build.1', 'a'), b = pkg(base, '0.1.0-build.2', 'b');
  assert.deepEqual(await installer.install({ program: a, env }), { ok: true, code: 'INSTALLED_AND_STARTED' });
  let n = 0;
  const ops = Object.assign({}, NO_COPY, { rename: (x, y) => { if (path.basename(y) === 'program' && path.basename(x) === 'program.new') { n++; throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } fs.renameSync(x, y); } });
  for (let i = 1; i <= updater.MAX_TRIES; i++) {
    await ready(dir, b, { safe: false });
    assert.deepEqual(await installer.update({ program: b, env, ops }), { ok: false, code: 'UPDATE_NOT_SWAPPED' });
    assert.equal(updater.versionOf(path.join(dir, 'program')), '0.1.0-build.1', 'the version before is back');
    assert.ok(await waitFor(() => instance.ask(dir, 'status')), 'and running');
    assert.deepEqual(updater.loadState(dir).failed, i < updater.MAX_TRIES ? [] : ['0.1.0-build.2']);
  }
  assert.equal(n, updater.MAX_TRIES);
  assert.equal(updater.loadState(dir).lastSafeDay, null);
  // A package missing its watcher: bad, failed at once.
  const c = pkg(base, '0.1.0-build.3', 'c');
  fs.rmSync(path.join(c, 'app', 'src', 'app', 'watcher.js'));
  await ready(dir, pkg(base, '0.1.0-build.3', 'c-good'));
  assert.deepEqual(await installer.update({ program: c, env }), { ok: false, code: 'PACKAGE_INCOMPLETE' });
  assert.deepEqual(updater.loadState(dir).failed, ['0.1.0-build.2', '0.1.0-build.3']);
  // A package that is not a release (no format 1 version) is refused before anything is touched.
  assert.deepEqual(await installer.update({ program: pkg(base, undefined, 'hand'), env }), { ok: false, code: 'UPDATE_PACKAGE_INVALID' });
  assert.deepEqual(await uninstall({ dir, env, remove: true }), { ok: true, code: 'STOPPED' });
});

test('update: cut off between its two renames (no program, the version before in program.old), the next run puts it back', { skip: WIN && 'Start.cmd does it on Windows (below)', timeout: 120000 }, async () => {
  const { base, env, dir } = profile('cur-');
  const a = pkg(base, '0.1.0-build.1', 'a'), b = pkg(base, '0.1.0-build.2', 'b');
  assert.deepEqual(await installer.install({ program: a, env, start: false }), { ok: true, code: 'INSTALLED' });
  fs.renameSync(path.join(dir, 'program'), path.join(dir, 'program.old'));
  // restoreProgram alone.
  assert.equal(require('../src/machine/tree.js').restoreProgram(dir), true);
  assert.equal(updater.versionOf(path.join(dir, 'program')), '0.1.0-build.1');
  assert.equal(require('../src/machine/tree.js').restoreProgram(dir), false, 'nothing to do with program there');
  // The next install (by hand or the courier's own) puts it back first, and the version before is kept as program.old.
  fs.renameSync(path.join(dir, 'program'), path.join(dir, 'program.old'));
  await ready(dir, b);
  assert.deepEqual(await installer.update({ program: b, env, startWaitMs: 60000, healthyMs: 1000, ops: NO_COPY }), { ok: true, code: 'UPDATE_INSTALLED' });
  assert.equal(updater.versionOf(path.join(dir, 'program')), '0.1.0-build.2');
  assert.equal(updater.versionOf(path.join(dir, 'program.old')), '0.1.0-build.1');
  assert.deepEqual(await uninstall({ dir, env, remove: true }), { ok: true, code: 'STOPPED' });
});

test('the Startup shortcut on Windows: cmd.exe from the system folder, whatever case the copied environment spells it in', () => {
  for (const [env, root] of [[{ SystemRoot: 'D:\\Win' }, 'D:\\Win'], [{ SYSTEMROOT: 'D:\\Win' }, 'D:\\Win'], [{ WINDIR: 'E:\\W' }, 'E:\\W'], [{}, 'C:\\Windows']]) {
    const spec = installer.startupSpec('C:\\Users\\a\\AppData\\Local\\PiRaiders Courier', 'x', env, 'win32');
    assert.equal(spec.target, path.join(root, 'System32', 'cmd.exe'));
    assert.equal(spec.args, '/d /s /c ""' + path.join('C:\\Users\\a\\AppData\\Local\\PiRaiders Courier', 'Start.cmd') + '""');
  }
});

// cmd.exe with /s: the whole command line in one pair of quotes.
function runCmd(file, env) {
  return new Promise(resolve => {
    const child = cp.spawn('cmd.exe', ['/d', '/s', '/c', '""' + file + '""'], { env, windowsVerbatimArguments: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', x => { out += x; });
    child.stderr.on('data', x => { out += x; });
    child.on('exit', code => setTimeout(() => resolve({ code, out }), 500));
  });
}

test('Windows: the Startup shortcut runs Start.cmd, which puts program.old back when an update was cut off, then starts the courier', { skip: !WIN && 'Windows only (the Windows runner runs it)', timeout: 240000 }, async () => {
  const { base, env, dir } = profile('courier start ü! ');
  const a = pkg(base, '0.1.0-build.1', 'a');
  assert.deepEqual(await installer.install({ program: a, env, start: false }), { ok: true, code: 'INSTALLED' });
  const link = require('../packaging/shortcut.js').read(path.join(require('../packaging/shortcut.js').startupDir(env), 'PiRaiders Courier.lnk'));
  assert.equal(path.basename(link.target).toLowerCase(), 'cmd.exe');
  assert.equal(link.args, '/d /s /c ""' + path.join(dir, 'Start.cmd') + '""');
  fs.renameSync(path.join(dir, 'program'), path.join(dir, 'program.old'));
  const r = await runCmd(path.join(dir, 'Start.cmd'), env);
  assert.equal(r.code, 0, r.out);
  assert.equal(updater.versionOf(path.join(dir, 'program')), '0.1.0-build.1');
  assert.ok(!fs.existsSync(path.join(dir, 'program.old')));
  assert.ok(await waitFor(async () => { const s = await instance.ask(dir, 'status'); return s && s.workerPid; }), 'the courier runs');
  assert.deepEqual(await uninstall({ dir, env, remove: true }), { ok: true, code: 'STOPPED' });
});

test('update: install.js takes --update alone, and a hand install still removes program.old', () => {
  const src = fs.readFileSync(path.join(ROOT, 'packaging', 'install.js'), 'utf8');
  assert.match(src, /args\.length === 1 && args\[0\] === '--update'/);
  assert.match(src, /if \(!keepOld\) \{ try \{ ops\.rm\(old\); \}/);
});
