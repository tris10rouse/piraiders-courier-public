'use strict';
// C-039: the installer's update mode with real processes: the version before kept, going back by itself, and an update cut
// off part way. Apart from self_update.test.js because each test installs and starts a courier in its own made-up
// profile; they wait far more than they work, so they run at the same time (two at once on Windows, where each copies a
// whole Node and more would starve the couriers they time). Everything here is made up.
const { test, describe } = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), cp = require('child_process');
const updater = require('../src/machine/update.js');
const setupStore = require('../src/machine/setup.js');
const instance = require('../src/app/instance.js');
const logfmt = require('../src/app/log.js');
const { build } = require('../packaging/build.js');
const installer = require('../packaging/install.js');
const { uninstall } = require('../packaging/uninstall.js');

const ROOT = path.join(__dirname, '..');
const WIN = process.platform === 'win32';
const MIN = 60e3, HOUR = 60 * MIN;
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tmp = name => fs.mkdtempSync(path.join(os.tmpdir(), name));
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

describe('installer', { concurrency: WIN ? 2 : true }, () => {

test('update: the new version starts and stays up, the version before is kept; one that never starts goes back by itself', { timeout: 300000 }, async () => {
  const { base, env, dir } = profile('cup-');
  const a = pkg(base, '0.1.0-build.1', 'a'), b = pkg(base, '0.1.0-build.2', 'b'), c = broken(pkg(base, '0.1.0-build.3', 'c'));
  assert.deepEqual(await installer.install({ program: a, env }), { ok: true, code: 'INSTALLED_AND_STARTED' });
  assert.ok(await waitFor(() => { const h = updater.readHeartbeat(dir); return h && h.version === '0.1.0-build.1'; }), 'the first worker beats');
  const s1 = await waitFor(() => instance.ask(dir, 'status'));   // a busy machine can miss one ask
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
  const codes = logCodes(dir);
  for (const c2 of ['UPDATE_INSTALLING', 'UPDATE_INSTALLED', 'UPDATE_NOT_STARTED', 'UPDATE_WENT_BACK']) assert.ok(codes.includes(c2), c2);
  for (const l of fs.readFileSync(path.join(dir, 'logs', 'courier.log'), 'utf8').trim().split('\n')) assert.match(l, logfmt.LINE);
  assert.deepEqual(await uninstall({ dir, env, remove: true }), { ok: true, code: 'STOPPED' });
});

test('update: a new version that beats once and keeps dying goes back by itself', { timeout: 300000 }, async () => {
  const { base, env, dir } = profile('cud-');
  const b = pkg(base, '0.1.0-build.2', 'b'), d = shortLived(pkg(base, '0.1.0-build.4', 'd'));
  assert.deepEqual(await installer.install({ program: b, env }), { ok: true, code: 'INSTALLED_AND_STARTED' });
  // D beats once and dies (restarted by its watcher): it does not stay up, so it goes back too.
  await ready(dir, d);
  assert.deepEqual(await installer.update({ program: d, env, startWaitMs: 20000, healthyMs: 3000, pollMs: 200 }), { ok: true, code: 'UPDATE_WENT_BACK' });
  assert.equal(updater.versionOf(path.join(dir, 'program')), '0.1.0-build.2');
  assert.deepEqual(updater.loadState(dir).failed, ['0.1.0-build.4']);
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
  assert.ok(await waitFor(() => instance.ask(dir, 'status')), 'the new courier (its watcher) is still running');   // a busy machine can miss one ask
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

});

test('installer: a program folder Windows still holds for a moment is moved all the same', t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'courier-ops-')), a = path.join(base, 'program'), b = path.join(base, 'program.old');
  fs.mkdirSync(a);
  const real = fs.renameSync;
  let refused = 0;
  t.mock.method(fs, 'renameSync', (x, y) => { if (refused < 3) { refused++; throw Object.assign(new Error('held'), { code: 'EPERM' }); } return real(x, y); });
  require('../packaging/install.js').OPS.rename(a, b);
  assert.equal(refused, 3);
  assert.ok(fs.existsSync(b) && !fs.existsSync(a));
});
