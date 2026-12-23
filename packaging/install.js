'use strict';
// The installer (docs/PLAN.md decision F, row C-010), run by Install.cmd with the package's own Node:
//   node install.js            install or update for the signed-in user, then start the courier
//   node install.js --no-start install or update only
//   node install.js --update   the courier's own update (row C-039, docs/contract/updates.md I6; see update() below)
// Per user, no administrator: everything goes in %LOCALAPPDATA%\PiRaiders Courier (the courier's folder, which also
// holds its settings, Previous and logs) plus one shortcut in the user's Startup folder. Nothing on PATH, no service,
// no registry. An update stops the running courier, swaps the `program` folder and keeps everything else.
// Prints fixed codes only (hard rule 3): never a path.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const shortcut = require('./shortcut.js');
const instance = require('../src/app/instance.js');
const { settingsDir: courierDir } = require('../src/machine/settings.js');
const { copyTree, restoreProgram } = require('../src/machine/tree.js');
const store = require('../src/machine/store.js');
const updater = require('../src/machine/update.js');
const updateRule = require('../src/core/update.js');
const { logger } = require('../src/app/log.js');

const MARKER = '.piraiders-courier';
const MARKER_TEXT = 'This folder belongs to PiRaiders Courier. Uninstall.cmd removes it whole.\n';

const appRoot = program => path.join(program, 'app');
const nodeExe = (program, platform) => path.join(program, 'node', platform === 'win32' ? 'node.exe' : 'node');
const watcherOf = program => path.join(appRoot(program), 'src', 'app', 'watcher.js');

// The Startup shortcut. On Windows it runs Start.cmd in the courier's folder (outside `program`), which puts the
// version before back if an update was cut off between its two renames, then starts the watcher (C-039). Elsewhere
// (tests, development) the watcher itself.
function startupSpec(dir, target, env, platform) {
  if (platform !== 'win32') return { target: nodeExe(target, platform), args: '"' + watcherOf(target) + '" --detach', workdir: dir };
  // A copy of process.env loses Windows' case-blind names (SYSTEMROOT, SystemRoot): look the name up either way.
  const get = name => { const k = Object.keys(env).find(n => n.toLowerCase() === name); return k ? env[k] : ''; };
  const root = get('systemroot') || get('windir') || 'C:\\Windows';
  return { target: path.join(root, 'System32', 'cmd.exe'), args: '/d /s /c ""' + path.join(dir, 'Start.cmd') + '""', workdir: dir };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Asks a running courier to quit and waits until nobody answers. true when none is running any more.
// Waits for its processes to be gone too: Windows will not move or delete a running node.exe.
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; } };
async function stopRunning(dir, instance, waitMs = 15000) {
  const status = await instance.ask(dir, 'status', 2000);
  if (!status) return true;
  const pids = [status.watcherPid, status.workerPid].filter(p => Number.isSafeInteger(p) && p > 0);
  await instance.ask(dir, 'quit', 2000);
  for (let waited = 0; waited < waitMs; waited += 250) {
    await sleep(250);
    if (!(await instance.ask(dir, 'status', 1000)) && !pids.some(alive)) return true;
  }
  return false;
}

async function waitRunning(dir, instance, waitMs = 15000) {
  for (let waited = 0; waited < waitMs; waited += 250) {
    if (await instance.ask(dir, 'status', 1000)) return true;
    await sleep(250);
  }
  return false;
}

// program: the package's `program` folder (node + app). Returns { ok, code }.
// ops: the file steps, replaceable in tests to make one fail.
// prepared (C-039): `program.new` is already there (the courier copied it while it ran), so nothing long happens
// between the last check and the stop. keepOld (C-039): the version before stays as `program.old`.
// Windows keeps a program folder locked for a moment after the last process in it ended (and while a virus scanner looks
// through it), so its renames and deletes are tried again for up to about 15 seconds. Giving up at once here can leave
// a courier that is stopped with nothing to start.
const FOLDER_WAITS_MS = [50, 100, 250, 500, 1000, 2000, 3000, 4000, 4000];
const OPS = Object.freeze({
  copy: (a, b) => copyTree(a, b),
  rename: (a, b) => store.retrySync(() => fs.renameSync(a, b), FOLDER_WAITS_MS),
  rm: p => fs.rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }),
  shortcut: (lnk, spec, platform) => shortcut.write(lnk, spec, platform),
});
async function install({ program, env = process.env, platform = process.platform, start = true, ops = OPS, keepOld = false, prepared = false }) {
  const dir = courierDir(env), startup = shortcut.startupDir(env);
  if (!dir || !startup) return { ok: false, code: 'NO_PROFILE_FOLDER' };
  const node = nodeExe(program, platform);
  if (!fs.existsSync(node) || !fs.existsSync(watcherOf(program))) return { ok: false, code: 'PACKAGE_INCOMPLETE' };
  const target = path.join(dir, 'program');
  if (path.resolve(program).toLowerCase() === path.resolve(target).toLowerCase()) return { ok: false, code: 'RUN_FROM_PACKAGE' };
  if (fs.existsSync(dir) && fs.readdirSync(dir).length && !fs.existsSync(path.join(dir, MARKER)) && !fs.existsSync(path.join(dir, 'settings.json')))
    return { ok: false, code: 'FOLDER_NOT_OURS' };

  fs.mkdirSync(dir, { recursive: true });
  const fresh = target + '.new', old = target + '.old';
  // An update cut off between its renames left no `program`: the version before comes back before anything else.
  try { restoreProgram(dir, ops.rename); } catch { return { ok: false, code: 'COPY_FAILED' }; }
  const startFrom = prog => {
    cp.spawn(nodeExe(prog, platform), [watcherOf(prog)], { cwd: dir, env, detached: true, windowsHide: true, stdio: 'ignore' }).unref();
    return waitRunning(dir, instance);
  };

  // 1. The new program beside the old one, while the courier keeps running: a full disk or a locked file fails here
  //    with nothing stopped.
  if (prepared) {
    if (!fs.existsSync(nodeExe(fresh, platform)) || !fs.existsSync(watcherOf(fresh))) return { ok: false, code: 'NOT_PREPARED' };
    if (fs.existsSync(old)) { try { ops.rm(old); } catch { return { ok: false, code: 'COPY_FAILED' }; } }
  } else {
    try {
      ops.rm(fresh);
      ops.rm(old);
      ops.copy(program, fresh);
    } catch {
      try { ops.rm(fresh); } catch { /* the next install clears it */ }
      return { ok: false, code: 'COPY_FAILED' };
    }
  }

  // 2. Stopped only for the swap. Any failure from here puts the old program back and starts it again if it ran.
  const wasRunning = !!(await instance.ask(dir, 'status', 2000));
  if (!(await stopRunning(dir, instance))) { if (!prepared) { try { ops.rm(fresh); } catch { /* cleared next time */ } } return { ok: false, code: 'STILL_RUNNING' }; }
  const hadOld = fs.existsSync(target);
  try {
    if (hadOld) ops.rename(target, old);
    ops.rename(fresh, target);
    fs.copyFileSync(path.join(appRoot(target), 'packaging', 'Uninstall.cmd'), path.join(dir, 'Uninstall.cmd'));
    fs.copyFileSync(path.join(appRoot(target), 'packaging', 'Start.cmd'), path.join(dir, 'Start.cmd'));
    fs.writeFileSync(path.join(dir, MARKER), MARKER_TEXT);
    ops.shortcut(path.join(startup, shortcut.NAME), startupSpec(dir, target, env, platform), platform);
  } catch {
    if (hadOld) {
      try {
        if (fs.existsSync(old)) { ops.rm(fresh); if (fs.existsSync(target)) ops.rename(target, fresh); ops.rename(old, target); }
      } catch { /* left as it is: the old program is in program.old (restoreProgram, Start.cmd) */ }
    }
    try { ops.rm(fresh); } catch { /* cleared next time */ }
    if (hadOld && wasRunning) await startFrom(target);
    return { ok: false, code: hadOld ? 'UPDATE_FAILED_OLD_KEPT' : 'INSTALL_FAILED' };
  }
  // The courier's own update keeps the version before (I6); a hand install does not need it.
  if (!keepOld) { try { ops.rm(old); } catch { /* the next install clears it */ } }

  if (!start) return { ok: true, code: 'INSTALLED' };
  return (await startFrom(target)) ? { ok: true, code: 'INSTALLED_AND_STARTED' } : { ok: false, code: 'INSTALLED_NOT_STARTED' };
}

// Results of install() after which the new program is in place (it may not have answered yet).
const SWAPPED = new Set(['INSTALLED_AND_STARTED', 'INSTALLED_NOT_STARTED']);
// A release that is itself bad: never tried again. Anything else that did not swap is tried again, a few times.
const BAD_RELEASE = new Set(['PACKAGE_INCOMPLETE']);

// I6: back to the version before. While a courier answers (the new one started, then failed), it waits until no copy
// runs (the copy marker), I2 and I3 allow (read from disk), every pollMs; when none answers, at once. Then `program`
// goes to `program.failed` (removed after), `program.old` comes back, and it is started.
async function goBack({ dir, env, platform, version, log, now, pollMs, ops, fileInUse }) {
  let last = null;
  for (;;) {
    const running = await instance.ask(dir, 'status', 2000);
    const w = running ? await updater.waitFromDisk({ dir, nowMs: now(), fileInUse }) : null;
    if (!w && (await stopRunning(dir, instance))) break;
    const why = w || 'STILL_RUNNING';
    if (why !== last) { log(why); last = why; }
    await sleep(pollMs);
  }
  const target = path.join(dir, 'program'), old = target + '.old', failed = target + '.failed';
  if (!fs.existsSync(old)) {
    updater.markFailed(dir, version);
    log('UPDATE_NO_PREVIOUS');
    return { ok: false, code: 'UPDATE_NO_PREVIOUS' };
  }
  try {
    ops.rm(failed);
    if (fs.existsSync(target)) ops.rename(target, failed);
    ops.rename(old, target);
  } catch {
    try { if (!fs.existsSync(target) && fs.existsSync(failed)) ops.rename(failed, target); } catch { /* restoreProgram, Start.cmd */ }
    updater.markFailed(dir, version);
    log('UPDATE_GO_BACK_FAILED');
    return { ok: false, code: 'UPDATE_GO_BACK_FAILED' };
  }
  try { ops.rm(failed); } catch { /* the next update clears it */ }
  updater.markFailed(dir, version);
  cp.spawn(nodeExe(target, platform), [watcherOf(target)], { cwd: dir, env, detached: true, windowsHide: true, stdio: 'ignore' }).unref();
  const back = await waitRunning(dir, instance);
  log('UPDATE_WENT_BACK');
  return { ok: back, code: back ? 'UPDATE_WENT_BACK' : 'UPDATE_WENT_BACK_NOT_STARTED' };
}

// I6's "started": the new version's worker beats (heartbeat.json, its version, after the swap), then stays up for
// healthyMs: the same worker answering the watcher the whole time (no restart) and a later beat from it.
async function startedAndStays({ dir, version, t0, now, startWaitMs, healthyMs }) {
  let first = null;
  for (let waited = 0; ; waited += 500) {
    const h = updater.readHeartbeat(dir);
    if (h && h.version === version && h.atMs >= t0 && h.pid) { first = h; break; }
    if (waited >= startWaitMs) return false;
    await sleep(500);
  }
  const from = now();
  while (now() - from < healthyMs) {
    const s = await instance.ask(dir, 'status', 1000);
    if (!s || s.workerPid !== first.pid) return false;
    const h = updater.readHeartbeat(dir);
    if (!h || h.pid !== first.pid || h.version !== version) return false;
    await sleep(500);
  }
  const h = updater.readHeartbeat(dir), s = await instance.ask(dir, 'status', 1000);
  return !!(h && s && s.workerPid === first.pid && h.pid === first.pid && h.version === version && h.atMs > first.atMs);
}

const inSafeWindow = ms => { const h = new Date(ms).getHours(); return h >= updateRule.SAFE_FROM_HOUR && h < updateRule.SAFE_UNTIL_HOUR; };

// The courier's own update (row C-039), run detached by the courier from the new release's stage, with its Node:
//   1. only the install the courier marked as under way (state.json pending: this version), and only within GO_MS of
//      the courier's last check (else it is too late: nothing is done, the courier tries again later);
//   2. `program.new` already copied by the courier (nothing long from here to the stop);
//   3. the checks once more, from disk: no copy running (the copy marker), I2 and I3, and a Safe install still between
//      1:00 and 5:00 am;
//   4. stop, swap (the version before kept as `program.old`), start;
//   5. the new version must start and stay up (startedAndStays); else back to the version before (goBack).
// A version is failed for good only when it went back or its package is bad; anything else that stops an install is
// tried again later (at most updater.MAX_TRIES times). Returns { ok, code }. The options after env are for tests.
async function update({ program, env = process.env, platform = process.platform, now = () => Date.now(),
  startWaitMs = updateRule.START_WAIT_MS, healthyMs = updater.HEALTHY_MS, pollMs = 60 * 1000, ops = OPS, fileInUse }) {
  const dir = courierDir(env);
  if (!dir) return { ok: false, code: 'NO_PROFILE_FOLDER' };
  const log = logger(dir, now);
  try { restoreProgram(dir, ops.rename); } catch { /* tried again by install() and Start.cmd */ }
  const version = updater.versionOf(program);
  if (!updateRule.VERSION_RE.test(version || '')) { log('UPDATE_PACKAGE_INVALID'); return { ok: false, code: 'UPDATE_PACKAGE_INVALID' }; }
  const beat = () => { try { updater.writeInstallerBeat(dir, now()); } catch { /* the courier waits 3 minutes */ } };
  beat();
  const timer = setInterval(beat, updater.INSTALLER_BEAT_MS);
  const later = code => { updater.noteTry(dir, version, now()); log(code); return { ok: false, code }; };
  const waitNow = code => { updater.waitAgain(dir, version, now()); log(code); return { ok: false, code }; };
  try {
    const pending = updater.loadState(dir).pending;
    if (!pending || pending.version !== version) { log('UPDATE_NOT_PENDING'); return { ok: false, code: 'UPDATE_NOT_PENDING' }; }
    const t = now();
    if (t < pending.atMs || t - pending.atMs > updater.GO_MS) return later('UPDATE_TOO_LATE');
    if (!updater.preparedOk(dir, version, platform)) return later('UPDATE_NOT_PREPARED');
    const w = await updater.waitFromDisk({ dir, nowMs: now(), fileInUse });
    if (w) return waitNow(w);
    if (pending.safe && !inSafeWindow(now())) return waitNow('UPDATE_WAIT_NIGHT');
    if (now() - pending.atMs > updater.GO_MS) return later('UPDATE_TOO_LATE');
    log('UPDATE_INSTALLING');
    const t0 = now();
    const r = await install({ program, env, platform, start: true, ops, keepOld: true, prepared: true });
    if (!SWAPPED.has(r.code)) {
      if (BAD_RELEASE.has(r.code)) { updater.markFailed(dir, version); log('UPDATE_FAILED'); return { ok: false, code: r.code }; }
      return later(r.code === 'NOT_PREPARED' ? 'UPDATE_NOT_PREPARED' : 'UPDATE_NOT_SWAPPED');
    }
    updater.swapped(dir, version, pending.safe ? now() : null);
    if (await startedAndStays({ dir, version, t0, now, startWaitMs, healthyMs })) {
      updater.installed(dir, version);
      log('UPDATE_INSTALLED');
      return { ok: true, code: 'UPDATE_INSTALLED' };
    }
    log('UPDATE_NOT_STARTED');
    return await goBack({ dir, env, platform, version, log, now, pollMs, ops, fileInUse });
  } finally {
    clearInterval(timer);
    updater.clearInstallerBeat(dir);
  }
}

module.exports = { OPS, install, update, goBack, stopRunning, courierDir, copyTree, startupSpec, MARKER };

if (require.main === module) {
  const args = process.argv.slice(2);
  const program = path.resolve(__dirname, '..', '..');
  if (args.length === 1 && args[0] === '--update') {
    update({ program })
      .then(r => { console.log(r.code); process.exit(r.ok ? 0 : 1); })
      .catch(() => { console.log('UPDATE_FAILED'); process.exit(1); });
  } else {
    if (args.some(a => a !== '--no-start')) { console.log('BAD_ARGUMENT'); process.exit(1); }
    install({ program, start: !args.includes('--no-start') })
      .then(r => { console.log(r.code); process.exit(r.ok ? 0 : 1); })
      .catch(() => { console.log('INSTALL_FAILED'); process.exit(1); });
  }
}
