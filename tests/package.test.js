'use strict';
// C-010: the Windows package. The watcher's restart rule (pure), one courier per user, the watcher restarting a
// killed worker, the log's fixed codes, install/update/uninstall on made-up profile folders, and on the Windows
// runner the real thing: Install.cmd, the Startup shortcut, restart after a kill, a second start, Uninstall.cmd.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const watch = require('../src/core/watch.js');
const instance = require('../src/app/instance.js');
const log = require('../src/app/log.js');
const { build } = require('../packaging/build.js');
const { install } = require('../packaging/install.js');
const { uninstall } = require('../packaging/uninstall.js');
const shortcut = require('../packaging/shortcut.js');
const { supervisor } = require('../src/app/supervise.js');
const EventEmitter = require('events');

const ROOT = path.join(__dirname, '..');
const WATCHER = path.join(ROOT, 'src', 'app', 'watcher.js');
const WIN = process.platform === 'win32';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms = 15000) {
  for (let t = 0; t < ms; t += 100) { const v = await fn(); if (v) return v; await sleep(100); }
  return null;
}
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
// Short paths: a socket file's path has a length limit off Windows.
const profile = name => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), name));
  const env = Object.assign({}, process.env, { LOCALAPPDATA: path.join(base, 'L'), APPDATA: path.join(base, 'R'), COURIER_NO_BROWSER: '1' });
  fs.mkdirSync(env.LOCALAPPDATA, { recursive: true });
  fs.mkdirSync(env.APPDATA, { recursive: true });
  return { base, env, dir: path.join(env.LOCALAPPDATA, 'PiRaiders Courier') };
};
const logLines = dir => fs.readFileSync(path.join(dir, 'logs', 'courier.log'), 'utf8').trim().split('\n');

test('watch: the wait before a restart grows while the worker keeps dying, and starts small after a good run', () => {
  let s = watch.startState();
  const waits = [];
  for (let i = 0; i < 8; i++) { const r = watch.afterExit(s, 0, 500); s = r.state; waits.push(r.delayMs); }
  assert.deepEqual(waits, [1000, 2000, 5000, 10000, 30000, 60000, 60000, 60000]);
  assert.deepEqual(watch.afterExit(s, 0, 60000), { state: { quickExits: 0 }, delayMs: 1000 });
  assert.equal(watch.afterExit(s, 0, 59999).delayMs, 60000);
  assert.equal(watch.afterExit(watch.startState(), 0, NaN).delayMs, 1000);
});

test('log: fixed codes and whole numbers only; anything else is LOG_BAD_LINE', () => {
  assert.equal(log.format(Date.UTC(2026, 11, 2), 'WORKER_EXIT', [1, 2000]), '2026-12-02T00:00:00.000Z WORKER_EXIT 1 2000');
  assert.throws(() => log.format(0, 'C:\\Users\\x', []));
  assert.throws(() => log.format(0, 'OK', ['name']));
  assert.throws(() => log.format(0, 'OK', [-1]));
  const { dir } = profile('clog-');
  const write = log.logger(dir, () => 0);
  write('Not a code'); write('OK', 'x'); write('OK', 3);
  assert.deepEqual(logLines(dir), ['1970-01-01T00:00:00.000Z LOG_BAD_LINE', '1970-01-01T00:00:00.000Z LOG_BAD_LINE', '1970-01-01T00:00:00.000Z OK 3']);
});

test('watcher: one courier per user, a killed worker comes back, a second start only asks to show, quit ends both', { timeout: 60000 }, async () => {
  const { env, dir } = profile('cw-');
  const first = cp.spawn(process.execPath, [WATCHER], { env, stdio: 'ignore' });
  try {
    const s1 = await waitFor(async () => { const s = await instance.ask(dir, 'status'); return s && s.workerPid ? s : null; });
    assert.ok(s1, 'the watcher answers with a worker');
    assert.equal(s1.watcherPid, first.pid);
    assert.ok(await waitFor(() => { try { return logLines(dir).length >= 2; } catch { return false; } }), 'the worker has started');
    // C-019: the watcher's first worker opens the window on the guided setup (not set up yet); a restarted one doesn't.
    assert.ok(await waitFor(() => { try { return logLines(dir).some(l => l.split(' ')[1] === 'SETUP_OPENED'); } catch { return false; } }), 'the first worker opened the guided setup');
    process.kill(s1.workerPid, 'SIGKILL');
    const s2 = await waitFor(async () => { const s = await instance.ask(dir, 'status'); return s && s.workerPid && s.workerPid !== s1.workerPid ? s : null; });
    assert.ok(s2, 'a new worker after the kill');
    assert.equal(s2.restarts, 1);
    // The new worker has started (its log line), so it hears the show below (it loads more since C-009).
    const count = code => { try { return logLines(dir).filter(l => l.split(' ')[1] === code).length; } catch { return 0; } };
    assert.ok(await waitFor(() => count('WORKER_START') === 2), 'the new worker has started');

    const second = cp.spawnSync(process.execPath, [WATCHER], { env, encoding: 'utf8', timeout: 20000 });
    assert.equal(second.status, 0);
    assert.equal(second.stdout.trim(), 'ALREADY_RUNNING');
    const s3 = await instance.ask(dir, 'status');
    assert.equal(s3.shows, 1);
    assert.equal(s3.watcherPid, first.pid);
    assert.ok(await waitFor(() => count('WINDOW_NO_OPENER') === 2), 'the worker took the show (after the first worker\'s guided setup)');

    await instance.ask(dir, 'quit');
    assert.ok(await waitFor(() => !alive(first.pid) && !alive(s2.workerPid)), 'watcher and worker gone');
    assert.equal(await instance.ask(dir, 'status', 500), null);
    const lines = logLines(dir);
    for (const l of lines) assert.match(l, log.LINE);
    // The tray and the window (C-009) log their own codes in between; the watcher's story is unchanged.
    const codes = lines.map(l => l.split(' ')[1]);
    assert.deepEqual(codes.filter(c => !/^(TRAY|WINDOW)_/.test(c)), ['WATCHER_START', 'WORKER_START', 'SETUP_OPENED', 'WORKER_EXIT', 'WORKER_START', 'SHOW', 'SHOW_WINDOW', 'QUIT']);
    assert.ok(codes.includes('TRAY_RED'), 'not set up yet: the tray is red');
    assert.ok(codes.includes('WINDOW_NO_OPENER'), 'the window was asked for (no browser in tests)');
  } finally { try { first.kill('SIGKILL'); } catch { /* gone */ } }
});

test('watcher: a killed watcher takes its worker with it, and the next start works', { timeout: 60000 }, async () => {
  const { env, dir } = profile('ck-');
  const first = cp.spawn(process.execPath, [WATCHER], { env, stdio: 'ignore' });
  const s1 = await waitFor(async () => { const s = await instance.ask(dir, 'status'); return s && s.workerPid ? s : null; });
  first.kill('SIGKILL');
  assert.ok(await waitFor(() => !alive(s1.workerPid)), 'the worker ended with its watcher');
  const again = cp.spawn(process.execPath, [WATCHER], { env, stdio: 'ignore' });
  try {
    const s2 = await waitFor(() => instance.ask(dir, 'status'));
    assert.equal(s2 && s2.watcherPid, again.pid);
    await instance.ask(dir, 'quit');
    assert.ok(await waitFor(() => !alive(again.pid)));
  } finally { try { again.kill('SIGKILL'); } catch { /* gone */ } }
});

const HERE = { version: process.version, platform: process.platform, arch: process.arch };
const sha256Of = f => require('crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex');

// A package whose "node" is a tiny launcher for the Node running the tests (copying a 100 MB binary per test is slow).
function smallPackage(base) {
  const launcher = path.join(base, 'node-launcher');
  fs.writeFileSync(launcher, '#!/bin/sh\nexec "' + process.execPath + '" "$@"\n', { mode: 0o755 });
  return path.join(build({ out: path.join(base, 'out'), node: launcher, pin: Object.assign({ sha256: sha256Of(launcher) }, HERE) }), 'program');
}

test('install, update and uninstall on made-up profile folders', { skip: WIN && 'the Windows runner runs the real package below', timeout: 90000 }, async () => {
  const { base, env, dir } = profile('ci-');
  const program = smallPackage(base);
  const lnk = path.join(shortcut.startupDir(env), shortcut.NAME);

  assert.deepEqual(await install({ program, env }), { ok: true, code: 'INSTALLED_AND_STARTED' });
  for (const f of ['.piraiders-courier', 'Uninstall.cmd', 'program/node/node', 'program/app/src/app/watcher.js', 'program/app/vendor/engine/PIN.json'])
    assert.ok(fs.existsSync(path.join(dir, f)), f);
  assert.ok(!fs.existsSync(path.join(dir, 'program', 'app', 'tests')), 'no tests in the package');
  const link = shortcut.read(lnk);
  assert.equal(link.target, path.join(dir, 'program', 'node', 'node'));
  assert.equal(link.args, '"' + path.join(dir, 'program', 'app', 'src', 'app', 'watcher.js') + '" --detach');
  assert.equal(link.workdir, dir);
  const s1 = await instance.ask(dir, 'status');
  assert.ok(s1 && s1.workerPid);

  // The shortcut's own command, a second time: the running courier is asked to show its window.
  const again = cp.spawnSync(link.target, [link.args.split('"')[1], '--detach'], { env, timeout: 20000 });
  assert.equal(again.status, 0);
  assert.ok(await waitFor(async () => { const s = await instance.ask(dir, 'status'); return s && s.shows === 1 && s.watcherPid === s1.watcherPid; }));

  // An update while it runs: stopped, program swapped, his settings and kept files untouched, started again.
  fs.writeFileSync(path.join(dir, 'settings.json'), '{"made":"up"}');
  fs.mkdirSync(path.join(dir, 'Previous'));
  fs.writeFileSync(path.join(dir, 'Previous', 'index.json'), '{}');
  assert.deepEqual(await install({ program, env }), { ok: true, code: 'INSTALLED_AND_STARTED' });
  assert.ok(!alive(s1.watcherPid) && !alive(s1.workerPid), 'the old courier stopped');
  assert.equal(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'), '{"made":"up"}');
  assert.ok(fs.existsSync(path.join(dir, 'Previous', 'index.json')));
  assert.ok(!fs.existsSync(path.join(dir, 'program.old')) && !fs.existsSync(path.join(dir, 'program.new')));
  const s2 = await instance.ask(dir, 'status');

  // Uninstall: only from the courier's own folder in the expected place.
  assert.deepEqual(await uninstall({ dir: path.join(base, 'L'), env, remove: true }), { ok: false, code: 'FOLDER_NOT_OURS' });
  assert.ok(fs.existsSync(dir) && fs.existsSync(lnk));
  assert.deepEqual(await uninstall({ dir, env, remove: true }), { ok: true, code: 'STOPPED' });
  assert.ok(!alive(s2.watcherPid) && !alive(s2.workerPid));
  assert.ok(!fs.existsSync(dir), 'the folder is gone');
  assert.ok(!fs.existsSync(lnk), 'the shortcut is gone');
  assert.deepEqual(fs.readdirSync(env.LOCALAPPDATA), []);
});

test('install refuses a folder that is not the courier\'s, and a profile with no LOCALAPPDATA', { skip: WIN && 'same code on Windows; the real package runs below', timeout: 30000 }, async () => {
  const { base, env, dir } = profile('cr-');
  const program = smallPackage(base);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'someone-elses.txt'), 'x');
  assert.deepEqual(await install({ program, env, start: false }), { ok: false, code: 'FOLDER_NOT_OURS' });
  assert.deepEqual(fs.readdirSync(dir), ['someone-elses.txt']);
  assert.deepEqual(await install({ program, env: Object.assign({}, env, { LOCALAPPDATA: '' }), start: false }), { ok: false, code: 'NO_PROFILE_FOLDER' });
  assert.deepEqual(await uninstall({ dir, env, remove: true }), { ok: false, code: 'FOLDER_NOT_OURS' });
  assert.deepEqual(fs.readdirSync(dir), ['someone-elses.txt']);
});

// A fake worker process: pid set when it "started".
function fakeChild(pid) { const c = new EventEmitter(); c.pid = pid; c.send = () => {}; c.kill = () => {}; return c; }
function fakeSupervisor(children) {
  const logs = [], timers = [];
  let t = 0, forks = 0;
  const sup = supervisor({
    fork: () => { const c = children[forks++]; if (c instanceof Error) throw c; return c; },
    log: (...a) => logs.push(a.join(' ')),
    now: () => t,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {},
  });
  return { sup, logs, timers, forks: () => forks, tick: ms => { t += ms; } };
}

test('supervise: a worker that fails to start is retried with the back-off, once per failure', () => {
  const failed = fakeChild(undefined), alsoExits = fakeChild(undefined), good = fakeChild(42);
  const f = fakeSupervisor([failed, new Error('EMFILE'), alsoExits, good]);
  f.sup.start();
  failed.emit('error', Object.assign(new Error('spawn'), { code: 'ENOENT' }));
  assert.deepEqual(f.logs, ['WORKER_SPAWN_FAILED 0 1000']);
  assert.equal(f.timers.length, 1);
  f.timers[0].fn();                       // fork throws
  assert.deepEqual(f.logs.slice(1), ['WORKER_SPAWN_FAILED 0 2000']);
  f.timers[1].fn();                       // error, then exit: counted once
  alsoExits.emit('error', new Error('spawn'));
  alsoExits.emit('exit', -4058);
  assert.deepEqual(f.logs.slice(2), ['WORKER_SPAWN_FAILED 0 5000']);
  assert.equal(f.timers.length, 3);
  f.timers[2].fn();
  assert.equal(f.sup.status().workerPid, 42);
  good.emit('error', new Error('send failed'));   // a running worker's error is not a death
  assert.equal(f.timers.length, 3);
  assert.equal(f.sup.status().workerPid, 42);
  f.tick(60000);
  good.emit('exit', 1);
  assert.deepEqual(f.logs.slice(3), ['WORKER_EXIT 1 1000']);
  assert.equal(f.sup.status().restarts, 4);
});

test('supervise: stop ends the worker and nothing restarts after it', () => {
  const w = fakeChild(7);
  const f = fakeSupervisor([w]);
  f.sup.start();
  let done = 0;
  f.sup.stop(() => done++);
  w.emit('exit', 0);
  assert.equal(done, 1);
  assert.deepEqual(f.logs, []);
  assert.equal(f.forks(), 1);
});

test('build: only the pinned Node goes in the package, recorded with its SHA-256', { timeout: 60000 }, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-'));
  const pin = JSON.parse(fs.readFileSync(path.join(ROOT, 'packaging', 'node-pin.json'), 'utf8'));
  assert.equal(pin.platform + '-' + pin.arch, 'win32-x64');
  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'check.yml'), 'utf8');
  assert.deepEqual(ci.match(/node-version: (\S+)/g), ['node-version: ' + pin.version.slice(1)]);
  const same = process.version === pin.version && process.platform === pin.platform && process.arch === pin.arch;
  if (!same) assert.throws(() => build({ out: path.join(base, 'no') }), /NODE_NOT_PINNED/);
  assert.equal(pin.sha256Source, 'https://nodejs.org/dist/' + pin.version + '/SHASUMS256.txt (line win-x64/node.exe), read Dec 2, 2026');
  assert.match(pin.sha256, /^[0-9a-f]{64}$/);
  assert.throws(() => build({ out: path.join(base, 'no2'), pin: Object.assign({}, HERE, { version: 'v0.0.1', sha256: sha256Of(process.execPath) }) }), /NODE_NOT_PINNED/);
  assert.throws(() => build({ out: path.join(base, 'no3'), node: process.execPath, pin: HERE }), /NODE_NOT_PINNED/, 'a pin with no SHA-256');
  assert.ok(['no', 'no2', 'no3'].every(d => !fs.existsSync(path.join(base, d))));
  // Windows: the real node.exe with the real pin (CI's Node is the pinned one); elsewhere the small launcher.
  const program = WIN ? path.join(build({ out: path.join(base, 'out') }), 'program') : smallPackage(base);
  const rec = JSON.parse(fs.readFileSync(path.join(program, 'node', 'node.json'), 'utf8'));
  const exe = path.join(program, 'node', WIN ? 'node.exe' : 'node');
  assert.deepEqual(rec, Object.assign({}, HERE, { sha256: require('crypto').createHash('sha256').update(fs.readFileSync(exe)).digest('hex') }));
});

test('build: a Node that says the pinned version but has other bytes is refused', { timeout: 60000 }, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cbb-'));
  // A runnable Node whose bytes we can change and that still runs and reports the same version: on Windows a copy
  // of node.exe with one byte appended (Windows ignores bytes after the image), elsewhere the small launcher.
  const node = path.join(base, WIN ? 'node.exe' : 'node-launcher');
  if (WIN) fs.copyFileSync(process.execPath, node);
  else fs.writeFileSync(node, '#!/bin/sh\nexec "' + process.execPath + '" "$@"\n', { mode: 0o755 });
  const pin = Object.assign({ sha256: sha256Of(node) }, HERE);
  fs.appendFileSync(node, WIN ? Buffer.from([0]) : '# changed\n');
  assert.deepEqual(JSON.parse(cp.execFileSync(node, ['-p', 'JSON.stringify([process.version, process.platform, process.arch])'], { encoding: 'utf8' })), [HERE.version, HERE.platform, HERE.arch]);
  assert.throws(() => build({ out: path.join(base, 'out'), node, pin }), /NODE_NOT_PINNED: its SHA-256/);
  assert.ok(!fs.existsSync(path.join(base, 'out')));
});

test('install: a failed update never leaves the courier stopped', { skip: WIN && 'same code on Windows; the real package runs below', timeout: 90000 }, async () => {
  const { base, env, dir } = profile('cu-');
  const program = smallPackage(base);
  assert.deepEqual(await install({ program, env }), { ok: true, code: 'INSTALLED_AND_STARTED' });
  const s1 = await instance.ask(dir, 'status');
  const real = { copy: (a, b) => require('../packaging/install.js').copyTree(a, b), rename: fs.renameSync, rm: p => fs.rmSync(p, { recursive: true, force: true }) };
  const mark = path.join(dir, 'program', 'old-version-mark');
  fs.writeFileSync(mark, '1');

  // The copy fails (full disk, a locked file): the running courier is never stopped.
  const r1 = await install({ program, env, ops: Object.assign({}, real, { copy: () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }); } }) });
  assert.deepEqual(r1, { ok: false, code: 'COPY_FAILED' });
  const s2 = await instance.ask(dir, 'status');
  assert.equal(s2 && s2.watcherPid, s1.watcherPid, 'still the same courier');
  assert.ok(!fs.existsSync(path.join(dir, 'program.new')));

  // The swap fails half way: the old program goes back and the courier runs again.
  let n = 0;
  const r2 = await install({ program, env, ops: Object.assign({}, real, { rename: (a, b) => { if (++n === 2) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); fs.renameSync(a, b); } }) });
  assert.deepEqual(r2, { ok: false, code: 'UPDATE_FAILED_OLD_KEPT' });
  assert.ok(fs.existsSync(mark), 'the old program is back in place');
  assert.ok(!fs.existsSync(path.join(dir, 'program.new')) && !fs.existsSync(path.join(dir, 'program.old')));
  const s3 = await waitFor(() => instance.ask(dir, 'status'));
  assert.ok(s3 && s3.workerPid, 'running again');

  // A step after the swap fails (the Startup shortcut): the new program is taken out, the old one is back and runs.
  const r3 = await install({ program, env, ops: Object.assign({}, real, { shortcut: () => { throw new Error('SHORTCUT_FAILED'); } }) });
  assert.deepEqual(r3, { ok: false, code: 'UPDATE_FAILED_OLD_KEPT' });
  assert.ok(!alive(s3.watcherPid), 'the courier was stopped for the swap');
  assert.ok(fs.existsSync(mark), 'the old program is back in place');
  assert.ok(!fs.existsSync(path.join(dir, 'program.new')) && !fs.existsSync(path.join(dir, 'program.old')));
  const s4 = await waitFor(async () => { const s = await instance.ask(dir, 'status'); return s && s.workerPid ? s : null; });
  assert.ok(s4 && s4.watcherPid !== s3.watcherPid, 'started again from the old program');
  assert.deepEqual(await uninstall({ dir, env, remove: true }), { ok: true, code: 'STOPPED' });
});

// cmd.exe with /s: the whole command line in one pair of quotes, so spaces, Unicode and `!` in paths survive.
// Resolves on exit: the courier the installer starts is detached and must not keep this waiting.
function runCmd(file, env, cwd) {
  return new Promise(resolve => {
    const child = cp.spawn('cmd.exe', ['/d', '/s', '/c', '""' + file + '""'], { env, cwd, windowsVerbatimArguments: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    child.on('exit', code => setTimeout(() => resolve({ code, out }), 500));
  });
}

test('Windows: Install.cmd, the Startup shortcut, restart after a kill, a second start, Uninstall.cmd leaves nothing', { skip: !WIN && 'Windows only (the Windows runner runs it)', timeout: 240000 }, async () => {
  // The long form of the path (the runner's TEMP is an 8.3 short name; the shortcut stores the long one).
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'courier smoke ü! ')));
  const env = Object.assign({}, process.env, { LOCALAPPDATA: path.join(base, 'Local ü!'), APPDATA: path.join(base, 'Roaming ü!'), COURIER_NO_PAUSE: '1', COURIER_NO_BROWSER: '1' });
  fs.mkdirSync(env.LOCALAPPDATA, { recursive: true });
  fs.mkdirSync(env.APPDATA, { recursive: true });
  const dir = path.join(env.LOCALAPPDATA, 'PiRaiders Courier');
  const pkg = build({ out: path.join(base, 'package ü!') });
  const lnk = path.join(shortcut.startupDir(env), shortcut.NAME);

  const inst = await runCmd(path.join(pkg, 'Install.cmd'), env);
  assert.equal(inst.code, 0, inst.out);
  assert.match(inst.out, /INSTALLED_AND_STARTED/);
  const link = shortcut.read(lnk);
  // The shortcut runs Start.cmd beside program\ (it puts program.old back if an update stopped half way).
  assert.equal(link.target.toLowerCase(), path.join(process.env.SystemRoot, 'System32', 'cmd.exe').toLowerCase());
  assert.equal(link.args, '/d /s /c ""' + path.join(dir, 'Start.cmd') + '""');
  assert.ok(fs.existsSync(path.join(dir, 'Start.cmd')));

  const s1 = await waitFor(async () => { const s = await instance.ask(dir, 'status'); return s && s.workerPid ? s : null; });
  assert.ok(s1, 'running after install');
  process.kill(s1.workerPid);
  const s2 = await waitFor(async () => { const s = await instance.ask(dir, 'status'); return s && s.workerPid && s.workerPid !== s1.workerPid ? s : null; });
  assert.ok(s2, 'the worker came back after the kill');

  // What the Startup shortcut runs, once more: the first courier is asked to show its window, no second one starts.
  const again = await runCmd(path.join(dir, 'Start.cmd'), env);
  assert.equal(again.code, 0, again.out);
  assert.ok(await waitFor(async () => { const s = await instance.ask(dir, 'status'); return s && s.shows === 1 && s.watcherPid === s1.watcherPid; }), 'shown, not started twice');

  // A double-click starts it in its own folder, which Windows won't remove while the script stands in it.
  const un = await runCmd(path.join(dir, 'Uninstall.cmd'), env, dir);
  assert.match(un.out, /UNINSTALLED/);
  assert.ok(await waitFor(() => !fs.existsSync(dir), 20000), 'the courier folder is gone');
  assert.ok(!fs.existsSync(lnk), 'the shortcut is gone');
  assert.ok(!alive(s2.watcherPid) && !alive(s2.workerPid), 'nothing left running');
  // PowerShell itself (run to make the shortcut) keeps a cache in %LOCALAPPDATA%\Microsoft, there on every real profile.
  assert.deepEqual(fs.readdirSync(env.LOCALAPPDATA).filter(n => n !== 'Microsoft'), []);
});

test('Windows: Uninstall.cmd says NOT_ALL_REMOVED, not UNINSTALLED, when something in the folder is still open', { skip: !WIN && 'Windows only (the Windows runner runs it)', timeout: 240000 }, async () => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'courier left ')));
  const env = Object.assign({}, process.env, { LOCALAPPDATA: path.join(base, 'Local'), APPDATA: path.join(base, 'Roaming'), COURIER_NO_PAUSE: '1', COURIER_NO_BROWSER: '1' });
  fs.mkdirSync(env.LOCALAPPDATA, { recursive: true });
  fs.mkdirSync(env.APPDATA, { recursive: true });
  const dir = path.join(env.LOCALAPPDATA, 'PiRaiders Courier');
  const pkg = build({ out: path.join(base, 'package') });
  const inst = await runCmd(path.join(pkg, 'Install.cmd'), env);
  assert.equal(inst.code, 0, inst.out);
  fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
  // A process standing in that folder: Windows will not remove a folder that is some process's current folder.
  const holder = cp.spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { cwd: path.join(dir, 'logs'), stdio: 'ignore' });
  try {
    await sleep(500);
    const un = await runCmd(path.join(dir, 'Uninstall.cmd'), env);
    assert.match(un.out, /NOT_ALL_REMOVED/);
    assert.doesNotMatch(un.out, /UNINSTALLED/);
    assert.ok(fs.existsSync(path.join(dir, 'logs')));
  } finally { holder.kill(); }
  await waitFor(() => { try { fs.rmSync(dir, { recursive: true, force: true }); return true; } catch { return false; } });
});
