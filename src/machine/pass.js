'use strict';
// The delivery pass (row C-022): every 10 minutes and when a served board's list changes, read each board's list
// (C-003), decide each entry (src/core/pass.js: L10 refusals, jobs, restores, Drive sync, game holds), deliver what is
// ready by the safe copy (C-005/C-017), and write the reports (C-007). One pass at a time; a pass that fails is
// logged with a code and the next one runs. Logs carry fixed codes and counts only (hard rule 3).
//
// Restores (C-018): a file he restored stays while the list carries the same version (restoreHolds); the pass then
// reports the version really on the machine (src/machine/ondisk.js), and once a newer version is delivered the
// restored record goes. The restored record is read again inside the copy lock just before each delivery, so a
// restore made in the window during a pass is never undone by that pass.
//
// Paused (C-023): while restored.json does not read, or a restore record is not saved yet (restored.pending.json),
// nothing is replaced in any job folder; the tray is red with the reason, and the window's "Keep the files as they
// are now and carry on" (resetRestored) is the way out.
//
// Pause until tomorrow and Recent deliveries (C-021): while he has paused this machine (src/machine/pause.js) nothing
// is copied and Previous is not tidied; lists are still read and reports still sent, the heartbeat saying paused.
// Each pass's real copies and failures go to recent.json (src/core/recent.js) and, as `news`, to onDone for the
// pop-ups: names only there, never in a log.
//
// Buttons (C-008): after the copies, each pass confirms his button edits against the lists, sends a board's button_map
// when he changed it, and checks every pointer (each button's file, and each new button's suggested file, in its
// job's folder) for his window. Names never reach a log: counts only.
//
// Button checks (C-025, report-3.md): after the pointer checks, each served board's button_check goes to the writer,
// which writes it only when it changed or the last one is a day old (B3); boards are those with a list applied.
//
// Order (src/core/pass.js orderOf, quietUntil): each file is looked at in Drive just before its own copy, the most urgent
// first; what was read is remembered over a restart (src/machine/known.js); when a list changes meanwhile, the pass stops
// after the file in hand and starts again. While a game is on, big files no game needs soon wait for its end, and a held
// file's next version is got ready beside it, to go in within a minute of the end.
//
// Updates (C-039, src/machine/update.js): each list read from Drive (applied, or the same bytes seen again) is timed
// (updates.md I2's 24 hours) and kept in Updates/reads.json for the installer (written when a time moves 15 minutes or
// the boards change); every copy under the copy lock is marked in Updates/copying.json, so the installer never stops a
// courier mid-copy (I1); forUpdate() gives the update check the served boards, their lists and those times;
// forInstall(fn) runs fn with no pass and no copy under way.
const fs = require('fs'), path = require('path');
const core = require('../core/boardlist.js');
const decide = require('../core/pass.js');
const jobs = require('../core/jobs.js');
const restoreRule = require('../core/restore.js');
const { holdState } = require('../core/hold.js');
const machine = require('./boardlist.js');
const copy = require('./copy.js');
const ondisk = require('./ondisk.js');
const settingsStore = require('./settings.js');
const setupStore = require('./setup.js');
const pauseStore = require('./pause.js');
const recentStore = require('./recent.js');
const recentRule = require('../core/recent.js');
const { neededBytes, hasRoom, tempName } = require('../core/copy.js');
const buttonRule = require('../core/buttons.js');
const buttonStore = require('./buttons.js');
const updateStore = require('./update.js');
const knownStore = require('./known.js');
const { cleanup } = require('./cleanup.js');
const { logFault, logCause } = require('../core/fault.js');

const PASS_MS = 10 * 60 * 1000;
const LIST_CHECK_MS = 60 * 1000;
const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const jobIndex = job => jobs.JOB_IDS.indexOf(job);

// One copy at a time across the pass and the window's Restore (they would share "<name>.courier-new").
function createLock() {
  let chain = Promise.resolve();
  return fn => { const run = chain.then(() => fn()); chain = run.then(() => {}, () => {}); return run; };
}

// dir: the courier's folder. makeReports(leaf) -> the report writer (src/machine/reports.js) for that leaf.
// hooks (tests): { copy: deliver's hooks, observe: observeFile's hooks, freeBytes(folder) }.
function createPass({ dir, log = () => {}, now = () => Date.now(), loadSetup, loadSettings, checkJobs, makeReports,
  valid, read = machine.readBoardList, hooks = {}, exclusive: lock = createLock(), onDone = () => {},
  pausedByHim, setTimer = setInterval, clearTimer = clearInterval }) {
  const getSetup = loadSetup || (() => setupStore.loadSetup(dir));
  const getSettings = loadSettings || (() => settingsStore.loadSettings(dir));
  const check = checkJobs || (s => settingsStore.checkJobs(s));
  const newReports = makeReports || (leaf => require('./reports.js').createReports({ leaf, dir }));
  let isValid = valid || null;   // made at the first pass: a failure there is a logged PASS_FAILED, not a dead worker
  const freeOf = hooks.freeBytes || copy.freeBytes;
  // His Pause until tomorrow: true while it holds. A pause file that doesn't read is logged once and not obeyed.
  let pauseProblem = null;
  const himPausedAt = pausedByHim || (nowMs => {
    const p = pauseStore.loadPause(dir, nowMs);
    if (p.problem && p.problem !== pauseProblem) log(p.problem);
    pauseProblem = p.problem;
    return p.untilMs !== null;
  });

  let applied = {};          // boardKey -> { boardKey, doc, entries, bytes }: the last list applied for each board
  let trackers = {};         // boardKey -> checkEntries' tracker (a restart starts the 15 minutes again)
  let seen = {};             // L4: broken list bytes first seen, per board
  let readAt = {};           // boardKey -> when its list was last read from Drive (applied or the same bytes), C-039
  const unsaved = new Set();  // boards whose applied list couldn't be saved here yet
  let readsWritten = null;   // what reads.json holds (this worker's last write)
  // The copy lock, each holder marked on disk while it runs (C-039, I1 across processes; the window's Restore uses it
  // too). A marker that can't be written is logged; the installer then also finds the lock's own process running.
  let held = 0;
  const exclusive = fn => lock(async () => {
    if (held++ === 0) { try { updateStore.markCopy(dir, now()); } catch { log('COPY_MARK_FAILED'); } }
    try { return await fn(); } finally { if (--held === 0) { try { updateStore.clearCopy(dir); } catch { log('COPY_MARK_FAILED'); } } }
  });
  let lastProblem = null;
  const noSpaceJobs = new Set();
  // What keeps files from arriving now (src/core/pass.js troubleNow), and when a pass last looked at everything.
  let trouble = null, troubleSince = {}, checkedAtMs = null, driveGoneMs = null, driveTold = false;
  let wakeAtMs = null;                    // when a file that waits for a game may go (start's one-minute timer looks)
  let quietFiles = 0, quietOffMs = 0;     // big files waiting for a game to end, and his "Copy now" until then
  let seasonShort = null;                 // { files, bytes }: files for later games that wait for room
  const notStaged = new Set();            // next versions that couldn't be got ready: not tried again until they can go
  let known = null;                       // known.json, read once
  let staged = [];                        // the next versions got ready: { job, folder, savedName }
  // Why deliveries are paused (row C-023), for the tray and the window: RESTORED_DAMAGED while restored.json does not
  // read (his restores may be in it), RESTORE_PENDING while a restore record is not saved yet
  // (restored.pending.json, src/machine/copy.js), else null. Checked after each pass and each change to those files.
  let pause = null;
  const pauseOf = v => (v.problem === 'RESTORED_UNREADABLE' || v.problem === 'RESTORED_INVALID') ? 'RESTORED_DAMAGED'
    : (v.problem || v.pending.length) ? 'RESTORE_PENDING' : null;
  async function checkPause() {
    try { pause = pauseOf(await copy.loadRestoredAll(dir)); } catch { pause = 'RESTORED_DAMAGED'; }
    return pause;
  }
  const restoredFor = (file, job, savedName) => (file ? restoreRule.findRestored(file, job, savedName) : null);

  // The window's Restore (src/app/window.js, inside the copy lock): notePending before the swap, so a worker that
  // stops before the record is saved never loses it; recordRestored after it (saved, then out of the pending file);
  // dropPending when the restore didn't happen. A failure is passed on (the window logs RESTORE_RECORD_FAILED).
  async function notePending(rec) { await copy.notePending(dir, rec); await checkPause(); }
  async function recordRestored(rec) {
    try { await copy.recordRestored(dir, rec); await copy.clearPending(dir, rec.job, rec.savedName); } finally { await checkPause(); }
  }
  async function dropPending(rec) {
    try { await copy.clearPending(dir, rec.job, rec.savedName); } finally { await checkPause(); }
  }
  // At each pass: pending records are saved now (not while restored.json is damaged: that waits for his press).
  async function retryPending() {
    const v = await copy.loadRestoredAll(dir);
    if (v.problem) return;
    for (const rec of v.pending) {
      try { await copy.recordRestored(dir, rec); await copy.clearPending(dir, rec.job, rec.savedName); } catch { log('RESTORE_RECORD_FAILED', jobIndex(rec.job)); }
    }
  }
  // Buttons (C-008): one change to buttons.json at a time (the pass and his window); the last views for the window.
  const buttonLock = createLock();
  let buttonViews = [], lastMissing = 0, buttonsProblem = null;
  // buttons.json as it loads: a damaged one is set aside (src/machine/buttons.js), logged, and kept as his window's
  // reason until an edit is saved again.
  async function loadButtonState(nowMs) {
    const got = await buttonStore.loadButtons(dir, nowMs);
    if (got.problem) { buttonsProblem = got.problem; log(got.problem); }
    return got.state;
  }
  async function filesByJob(settings, states) {
    const out = {};
    for (const job of buttonRule.BUTTON_JOBS) {
      const st = states.find(x => x.job === job);
      out[job] = st && st.state === 'ok' ? await buttonStore.realFiles(settings.jobs[job].folder) : null;
    }
    return out;
  }
  async function buttonsStep(boards, settings, states, w, say, nowMs) {
    return buttonLock(async () => {
      const jobOf = e => jobs.jobFor(e, settings);
      const lists = {};
      for (const b of boards) lists[b.boardKey] = b.doc;
      const r = buttonRule.reconcile(await loadButtonState(nowMs), lists, nowMs);
      let state = r.state, dirty = r.changed;
      if (r.confirmed) log('BUTTON_EDITS_CONFIRMED', r.confirmed);
      if (r.dropped) log('BUTTON_EDITS_DROPPED', r.dropped);
      if (w) {
        for (const b of boards) {
          const bs = state.boards[b.boardKey];
          if (!bs || !bs.unsent) continue;
          const map = buttonRule.buttonMap(b.boardKey, b.doc, bs, jobOf);
          const a = await say(w.buttonMap(map));
          if (a && a.ok) { state = buttonRule.markSent(state, b.boardKey); dirty = true; log('BUTTON_MAP_SENT', map.buttons.length); }
        }
      }
      if (dirty) { try { await buttonStore.saveButtons(dir, state); } catch { log('BUTTONS_SAVE_FAILED'); } }
      const files = await filesByJob(settings, states);
      buttonViews = boards.map(b => buttonRule.boardView(b.boardKey, b.doc, state, jobOf, files));
      const missing = buttonViews.reduce((n, v) => n + buttonRule.missingCount(v), 0);
      if (missing !== lastMissing) log('BUTTON_POINTERS_MISSING', missing);
      lastMissing = missing;
      if (w) {
        let sent = 0;
        for (const v of buttonViews) {
          const a = await say(w.buttonCheck(buttonRule.buttonCheck(v)));
          if (a && a.ok && !a.unchanged) sent++;
        }
        if (sent) log('BUTTON_CHECK_SENT', sent);
      }
    });
  }

  // His edit in the window (C-020 draws it): a button's name, the file it plays (one of the job folder's real files),
  // or a button he made. Saved, then a pass sends the board's button_map. Answers { ok, ref } or { ok: false, code }.
  async function editButton(boardKey, change) {
    const { settings, problem } = getSettings();
    if (problem) return { ok: false, code: problem };
    const a = applied[boardKey];
    if (!a) return { ok: false, code: 'BUTTON_NO_LIST' };
    const states = check(settings);
    const r = await buttonLock(async () => {
      const files = await filesByJob(settings, states);
      const t = now();
      const got = buttonRule.edit(await loadButtonState(t), boardKey, a.doc, change, e => jobs.jobFor(e, settings), files, t);
      if (!got.ok) return got;
      await buttonStore.saveButtons(dir, got.state);
      buttonsProblem = null;
      return { ok: true, ref: got.ref };
    }).catch(() => ({ ok: false, code: 'BUTTONS_SAVE_FAILED' }));
    log(r.ok ? 'BUTTON_EDITED' : 'BUTTON_EDIT_REFUSED');
    if (r.ok) trigger();
    return r;
  }

  // His Buttons screen (row C-020): each served board's buttons as they are now, with his edits (those a list already
  // carries dropped, as the next pass will), every pointer checked against the folder now, and the real files in each
  // button job's folder (a button's file is picked from these). Nothing is saved or sent here; a damaged buttons.json
  // is set aside as the pass would.
  async function buttonsLive() {
    const { settings, problem } = getSettings();
    if (problem) return { problem, boards: [], files: {} };
    const states = check(settings);
    return buttonLock(async () => {
      const t = now();
      const files = await filesByJob(settings, states);
      const jobOf = e => jobs.jobFor(e, settings);
      const boards = Object.values(applied);
      const lists = {};
      for (const b of boards) lists[b.boardKey] = b.doc;
      const state = buttonRule.reconcile(await loadButtonState(t), lists, t).state;
      return { problem: null, files, boards: boards.map(b => ({ boardName: b.doc.boardName, ...buttonRule.boardView(b.boardKey, b.doc, state, jobOf, files) })) };
    });
  }

  let writer = null, writerLeaf = null;
  let recentState = null;   // the last recent.json this worker wrote or read (the tray's "last delivery")

  function writerFor(leaf) {
    if (leaf === writerLeaf) return writer;
    if (writer) writer.close();
    writer = null; writerLeaf = leaf;
    if (leaf) { try { writer = newReports(leaf); } catch { log('REPORTS_UNAVAILABLE'); } }
    return writer;
  }

  // A new pairing (row C-019): the writer is made again at the next pass, so it reads the new key (the old writer's
  // key store kept the old one in memory).
  function forgetWriter() {
    const w = writer;
    writer = null; writerLeaf = undefined;
    if (w) Promise.resolve().then(() => w.close()).catch(() => {});
  }

  // His pairing's claim (row C-019, src/app/guide.js): fn runs with no pass and no report writer of the pass's: a pass
  // under way finishes first, the writer is closed (its writes awaited), fn runs inside the copy lock, and no pass
  // starts until fn has ended. So two writers never take numbers from one counter.json.
  let quiet = null;
  const withoutWriter = fn => quietly(fn, exclusive);
  async function quietly(fn, under) {
    while (quiet || running) { if (quiet) await quiet.catch(() => {}); else await running.catch(() => {}); }
    const run = (async () => {
      const w = writer;
      writer = null; writerLeaf = undefined;
      if (w) { try { await w.close(); } catch { /* closed */ } }
      return under(fn);
    })();
    quiet = run;
    try { return await run; } finally { if (quiet === run) quiet = null; }
  }

  function problemOnce(code) { if (code !== lastProblem && code) log(code); lastProblem = code; }

  // The lists applied before a restart, from the courier's folder (a pass reads Drive's after).
  async function loadSaved(setup) {
    for (const b of setup.boards) {
      if (applied[b]) continue;
      const saved = await machine.loadApplied(dir, b);
      const r = saved ? core.readList(saved.bytes, b, null, isValid) : null;
      if (r && r.result === 'applied') applied[b] = { boardKey: b, doc: r.doc, entries: r.entries, bytes: saved.bytes };
    }
  }

  // Kept for a restart and for the installer. A full disk must not stop deliveries: the list is obeyed all the same, but
  // it doesn't count as read (readAt) until it is saved, so no update or clear-out ever trusts an older one.
  async function keepApplied(b, i) {
    try {
      await machine.saveApplied(dir, b, applied[b].bytes);
      unsaved.delete(b);
      readAt[b] = now();
    } catch {
      if (!unsaved.has(b)) log('LIST_SAVE_FAILED', i);
      unsaved.add(b);
      delete readAt[b];
    }
  }

  async function readLists(setup, nowMs) {
    const badLists = [];
    for (const b of Object.keys(applied)) if (!setup.boards.includes(b)) { delete applied[b]; delete trackers[b]; }
    for (const b of Object.keys(readAt)) if (!setup.boards.includes(b)) delete readAt[b];
    await loadSaved(setup);
    for (const [i, b] of setup.boards.entries()) {
      const cur = applied[b];
      const prior = cur ? { bytes: cur.bytes, listSequence: cur.doc.listSequence, schoolYear: cur.doc.schoolYear } : null;
      const r = await read({ root: setup.root, boardKey: b, prior, valid: isValid });
      if (r.result === 'applied') {
        applied[b] = { boardKey: b, doc: r.doc, entries: r.entries, bytes: r.bytes };
        seen = core.listProblemClear(seen, b);
        await keepApplied(b, i);
        log('LIST_APPLIED', i);
      } else if (r.result === 'ignored') {
        seen = core.listProblemClear(seen, b);
        if (unsaved.has(b)) await keepApplied(b, i); else readAt[b] = now();
      } else {
        badLists.push(b);
        const x = core.listProblemLog(seen, b, r.sha256 || r.result, nowMs);
        seen = x.seen;
        if (x.log) log(decide.listLogCode(r.result), i);
      }
    }
    if (updateStore.readsDue(readsWritten, readAt)) {
      try { updateStore.saveReads(dir, readAt); readsWritten = Object.assign({}, readAt); } catch { log('READS_SAVE_FAILED'); }
    }
    return { boards: setup.boards.filter(b => applied[b]).map(b => applied[b]), badLists };
  }

  // The update check's view (C-039, updates.md I2): the boards this machine serves, the newest list applied for each
  // and when each was last read from Drive.
  function forUpdate() {
    const { setup } = getSetup();
    const boards = setup ? setup.boards.slice() : [];
    const docs = {};
    for (const b of boards) if (applied[b]) docs[b] = applied[b].doc;
    return { boards, applied: docs, readAtMs: Object.assign({}, readAt) };
  }

  // What is really in the job's folder after a restore: reported as delivered with its own version, when the
  // on-disk record (checked against the file's md5) knows it. Nothing is reported when it can't tell.
  async function restoredDelivery(folder, p, delivery) {
    try {
      const real = copy.inFolder(folder, p.savedAs);
      if (!real || !fs.existsSync(real)) return null;
      const h = await copy.hashes(real);
      const od = ondisk.onDiskFor(await ondisk.loadOnDisk(dir), p.job, p.savedAs, h.md5);
      if (!od || od.fileKey !== p.e.fileKey || od.version === null || h.size < 1) return null;
      return { ...delivery, version: od.version, size: h.size, md5: h.md5 };
    } catch { return null; }
  }

  // Hard rule 1 by the clock now, not the pass's start: any entry on any board that saves this file under this job
  // and whose game is on holds it.
  const heldNow = p => { const t = now(); return p.group.some(q => holdState(q.b.doc, q.e, t).held); };

  // The list's version is already in the job's folder (size and checksums): nothing to copy, so a game holding the
  // file doesn't stop its delivered report (row C-023 (c)).
  // onlyKnown: never a read (a big file while a game is on).
  async function alreadyThere(folder, p, onlyKnown = false) {
    try {
      const real = copy.inFolder(folder, p.savedAs);
      if (!real) return false;
      const st = await fs.promises.stat(real);
      if (st.size !== p.e.size) return false;
      const h = onlyKnown ? await copy.knownHashes(real) : await copy.hashes(real);
      return !!h && h.md5 === p.e.md5 && (!p.e.sha256 || h.sha256 === p.e.sha256);
    } catch { return false; }
  }

  async function deliverOne(setup, settings, p, done, nowMs) {
    return exclusive(async () => {
      const fresh = await copy.loadRestoredAll(dir);
      // A restored record that can't be read, or one not saved yet, could be his restore: nothing is replaced until
      // it reads and is saved (or he presses "Keep the files as they are now", resetRestored).
      if (fresh.problem || fresh.pending.length) return { code: 'RESTORED_UNKNOWN' };
      const rec = restoredFor(fresh.file, p.job, p.savedAs);
      if (rec && restoreRule.restoreHolds(rec, p.e)) return { kept: true };
      const k = [p.job, p.savedAs.toLowerCase(), p.e.size, p.e.md5].join('/');
      if (done.has(k)) return done.get(k);
      const folder = settings.jobs[p.job].folder;
      if (heldNow(p)) return (await alreadyThere(folder, p)) ? { ok: true, code: 'ALREADY_THERE' } : { code: 'HELD' };
      const r = await copy.deliver({
        job: p.job, folder, savedName: p.savedAs, source: path.join(setup.root, ...p.e.drivePath.split('/')),
        expect: { size: p.e.size, md5: p.e.md5, sha256: p.e.sha256 }, courierDir: dir, nowMs,
        fileKey: p.e.fileKey, version: p.e.version, replacedVersion: await copy.replacedVersionOf(dir, p.job, folder, p.savedAs),
        hooks: hooks.copy, stillGo: () => !heldNow(p), keepNew: true,
      });
      if (r.code === 'HELD' || r.ready) await noteStaged(p.job, folder, p.savedAs);   // its checked copy waits beside it
      if (r.ok) {
        try { await ondisk.recordOnDisk(dir, { job: p.job, savedName: p.savedAs, fileKey: p.e.fileKey, version: p.e.version, md5: p.e.md5, source: 'delivery' }); } catch { log('ONDISK_FAILED', jobIndex(p.job)); }
        if (rec) {
          try { if (await copy.forgetRestored(dir, p.job, p.savedAs)) log('RESTORE_ENDED', jobIndex(p.job)); } catch { log('RESTORE_RECORD_FAILED', jobIndex(p.job)); }
        }
        if (r.previousProblem) log('PREVIOUS_PROBLEM', jobIndex(p.job));
      }
      done.set(k, r);
      return r;
    });
  }

  // Its game is on: the next version is copied and checked beside the file (never touching it), so it goes in the moment
  // the game ends. A copy that can't be made waits for the ordinary delivery, which says why.
  async function getReady(setup, settings, p, nowMs) {
    const k = [p.job, p.savedAs.toLowerCase(), p.e.size, p.e.md5].join('/');
    if (notStaged.has(k)) return;
    const folder = settings.jobs[p.job].folder;
    await noteStaged(p.job, folder, p.savedAs);          // named before it is made, so a stop part way leaves nothing behind
    const r = await exclusive(() => copy.deliver({ stage: true, job: p.job, folder, savedName: p.savedAs,
      source: path.join(setup.root, ...p.e.drivePath.split('/')), expect: { size: p.e.size, md5: p.e.md5, sha256: p.e.sha256 },
      courierDir: dir, nowMs, fileKey: p.e.fileKey, version: p.e.version, hooks: hooks.copy }));
    if (!r.ok) { notStaged.add(k); log('NEXT_NOT_READY', jobIndex(p.job)); }
  }

  async function noteStaged(job, folder, savedName) {
    if (staged.some(s => s.job === job && s.folder === folder && s.savedName === savedName)) return;
    staged.push({ job, folder, savedName });
    try { await knownStore.saveKnown(dir, staged); } catch { log('KNOWN_SAVE_FAILED'); }
  }

  // Its next version waits beside it already (deliver checks its bytes): its room is taken, only the swap is left.
  async function isStaged(p, folder) {
    if (!staged.some(s => s.job === p.job && s.folder === folder && s.savedName === p.savedAs)) return false;
    try { return (await fs.promises.stat(path.join(folder, tempName(p.savedAs)))).size === p.e.size; } catch { return false; }
  }

  // The copies got ready for files no list here names any more (keep: "<job>/<saved name>" of every listed one).
  async function clearStaged(keep) {
    const left = [];
    let gone = 0;
    for (const s of staged) {
      if (keep.has(s.job + '/' + s.savedName.toLowerCase())) left.push(s);
      else if (await exclusive(() => copy.dropStaged(s.folder, s.savedName))) gone++;
      else left.push(s);
    }
    staged = left;
    if (gone) { log('NEXT_CLEARED', gone); try { await knownStore.saveKnown(dir, staged); } catch { log('KNOWN_SAVE_FAILED'); } }
  }

  async function rememberKnown(mark) {
    const m = knownStore.knownMark();
    if (m !== mark) { try { await knownStore.saveKnown(dir, staged); } catch { log('KNOWN_SAVE_FAILED'); } }
    return m;
  }

  async function runOnce() {
    const nowMs = now();
    const { setup, problem: setupProblem } = getSetup();
    problemOnce(setupProblem);
    if (!setup) return { ran: false };
    if (!isValid) isValid = machine.makeListValidator();
    if (!known) known = knownStore.loadKnown(dir).then(v => { staged = v; });
    await known;
    let mark = knownStore.knownMark();
    const w = writerFor(setupStore.leafOf(setup));
    const answers = [];
    const say = async promise => { const a = await promise; answers.push(a); return a; };

    const himPaused = himPausedAt(nowMs);
    // Drive for desktop not running or not signed in: its letter, or the folder on it, isn't there.
    const driveGone = !isDir(path.join(setupStore.exchangeDir(setup.root), 'To Boards'));
    driveGoneMs = driveGone ? (driveGoneMs === null ? nowMs : driveGoneMs) : null;
    if (!driveGone) driveTold = false;
    const { boards, badLists } = await readLists(setup, nowMs);
    if (boards.length && w) await say(w.boardListReceived());
    // Previous's index is shared with the window's Restore: changed only inside the copy lock.
    await exclusive(async () => {
      await retryPending();
      await checkPause();
      if (!himPaused) for (const b of boards) { try { await copy.tidyPrevious(dir, b.doc, nowMs); } catch { log('PREVIOUS_TIDY_FAILED'); } }
      if (!himPaused && boards.length === setup.boards.length) { try { await copy.tidyUnlisted(dir, boards.map(b => b.doc), nowMs); } catch { log('PREVIOUS_TIDY_FAILED'); } }
    });

    const { settings, problem } = getSettings();
    const states = check(settings);
    const waiting = {}, free = {};
    const counts = { delivered: 0, failed: 0, waiting: 0 };
    const outcomes = [], keep = new Set(), fails = [];
    let cut = false, wake = null, quietNow = 0;
    const wakeBy = t => { if (Number.isSafeInteger(t) && t > nowMs && (wake === null || t < wake)) wake = t; };
    if (problem) {
      // A settings file that doesn't read: nothing is copied or reported as untaken (it would say every job is off).
      log('PASS_NO_SETTINGS');
    } else {
      const jobOf = e => jobs.jobFor(e, settings);
      const cross = core.crossBoardSeveral(boards, jobOf);
      const restored = await copy.loadRestoredAll(dir);
      if (restored.problem) log(restored.problem);
      if (restored.pending.length) log('RESTORE_PENDING', restored.pending.length);
      pause = pauseOf(restored);
      const plans = [];
      for (const b of boards) {
        for (const e of b.doc.files) {
          const got = b.entries[e.fileKey];
          const refused = !got || !!got.refused || cross.has(b.boardKey + '/' + e.fileKey);
          const job = refused ? null : jobOf(e);
          const st = job ? (states.find(x => x.job === job) || {}).state : null;
          const rec = job ? restoredFor(restored.file, job, got.savedAs) : null;
          plans.push({ b, e, job, savedAs: got && got.savedAs, step: decide.beforeRead({ refused, job, jobState: st, restored: rec }, e) });
        }
      }
      const nameKey = p => p.job + '/' + String(p.savedAs).toLowerCase();
      const groups = new Map();
      for (const p of plans) if (p.job) { const g = groups.get(nameKey(p)) || []; g.push(p); groups.set(nameKey(p), g); p.group = g; }
      for (const b of boards) trackers[b.boardKey] = core.pruneTracker(trackers[b.boardKey] || {}, [b.doc]);
      const docs = boards.map(b => b.doc);

      // One file's look at Drive, just before its own copy: only the files this machine will copy (a video another job
      // takes is never read), and not one whose folder already holds the right file.
      const look = async p => {
        if (driveGone) return { status: 'waiting' };
        const tracker = trackers[p.b.boardKey];
        const t = now();
        if (await alreadyThere(settings.jobs[p.job].folder, p)) {
          const r = core.syncStep(tracker, p.e, { kind: 'read', size: p.e.size, md5: p.e.md5, sha256: p.e.sha256 }, t);
          trackers[p.b.boardKey] = r.tracker;
          return r;
        }
        const r = await machine.checkEntries({ root: setup.root, applied: { doc: { files: [p.e] }, entries: { [p.e.fileKey]: p.b.entries[p.e.fileKey] } }, tracker, nowMs: t, hooks: hooks.observe });
        trackers[p.b.boardKey] = r.tracker;
        return r.results[p.e.fileKey];
      };
      // Hard rule 1 across boards: one saved file in one job's folder that a game holds on any board is held for all.
      const stepOf = p => {
        const s = decide.afterRead(p.read, p.b.doc, p.e, now());
        return s.action === 'deliver' && heldNow(p) ? { action: 'wait', held: true } : s;
      };
      const quietOf = p => (nowMs < quietOffMs ? null : decide.quietUntil(docs, p.group.map(q => ({ list: q.b.doc, entry: q.e })), now()));
      for (const p of plans) p.order = decide.orderOf(p.b.doc, p.e, nowMs);
      plans.sort((a, b) => decide.byOrder(a.order, b.order));

      for (const p of plans) if (p.job && p.savedAs) keep.add(p.job + '/' + String(p.savedAs).toLowerCase());
      const done = new Map(), short = [], later = { files: 0, bytes: 0 }, causes = new Map();
      let worked = false;
      const wait = job => { counts.waiting++; if (job) waiting[job] = (waiting[job] || 0) + 1; };
      for (const p of plans) {
        const delivery = { boardKey: p.b.boardKey, listSequence: p.b.doc.listSequence, fileKey: p.e.fileKey, version: p.e.version, job: p.job };
        const told = { job: p.job, savedName: p.savedAs, buttonName: p.e.button ? p.e.button.buttonName : null, fileKey: p.e.fileKey, version: p.e.version };
        const fail = async (code, sendIt = true) => {
          counts.failed++;
          const here = p.read && p.read.code === code && code === 'FOLDER_MISSING' ? 'DRIVE_FOLDER_MISSING' : code;
          if (p.job) { outcomes.push({ ...told, ok: false, code: here }); fails.push({ job: p.job, fileKey: p.e.fileKey, version: p.e.version, code: here }); }
          else if (code === 'SEVERAL_FILES' && jobOf(p.e)) fails.push({ job: jobOf(p.e), fileKey: p.e.fileKey, version: p.e.version, code });
          if (sendIt && w) await say(w.deliveryFailed(delivery, code));
        };
        // Something newer asked for a look while this pass worked (a list changed, Check now): the rest waits for that
        // pass, which starts at once with the most urgent file first. What is done is known, so nothing is redone.
        if (again && worked) { cut = true; wait(p.job); continue; }
        if (p.step.action === 'read') {
          const until = quietOf(p);
          if (until !== null && !(await alreadyThere(settings.jobs[p.job].folder, p, true))) { quietNow++; wakeBy(until); wait(p.job); continue; }
          // The whole season: a file for a later game goes in only while the drive keeps room for the next games and for recording.
          if (decide.forLater(p.group.map(q => ({ list: q.b.doc, entry: q.e })), now()) && !(await alreadyThere(settings.jobs[p.job].folder, p)) && !(await isStaged(p, settings.jobs[p.job].folder))) {
            let room = true;
            try { room = hasRoom(neededBytes(p.e.size, 0) + decide.KEEP_FREE_BYTES, freeOf(settings.jobs[p.job].folder)); } catch { /* not known: the copy looks too */ }
            if (!room) { later.files++; later.bytes += p.e.size; wait(p.job); continue; }
          }
          worked = true;
          p.read = await look(p);
          p.step = stepOf(p);
          mark = await rememberKnown(mark);
        }
        const step = p.step;
        if (step.action === 'fail') { await fail(step.code, step.send !== false); if (p.job) wait(p.job); continue; }
        if (step.action === 'wait') {
          if (step.held && p.job && await alreadyThere(settings.jobs[p.job].folder, p)) {
            if (w) await say(w.delivered({ ...delivery, size: p.e.size, md5: p.e.md5 }));
            continue;
          }
          if (step.held && p.job) {
            for (const q of p.group) wakeBy(holdState(q.b.doc, q.e, now()).untilMs);
            if (!himPaused && !himPausedAt(now()) && !restored.problem && !restored.pending.length) { await getReady(setup, settings, p, nowMs); mark = await rememberKnown(mark); }
          }
          wait(p.job);
          continue;
        }
        // His pause: nothing is copied (what is already right on disk is still reported as it is).
        if (step.action === 'deliver' && (himPaused || himPausedAt(now()))) {
          if (await alreadyThere(settings.jobs[p.job].folder, p)) { if (w) await say(w.delivered({ ...delivery, size: p.e.size, md5: p.e.md5 })); continue; }
          wait(p.job);
          continue;
        }
        const r = step.action === 'keep_restored' ? { kept: true } : await deliverOne(setup, settings, p, done, nowMs);
        mark = await rememberKnown(mark);
        if (r.code === 'HELD') for (const q of p.group) wakeBy(holdState(q.b.doc, q.e, now()).untilMs);
        if (r.kept) {
          const d = await restoredDelivery(settings.jobs[p.job].folder, p, delivery);
          if (d && w) await say(w.delivered(d));
          continue;
        }
        if (r.code === 'HELD' || r.code === 'RESTORED_UNKNOWN') { wait(p.job); continue; }
        if (r.ok) {
          if (r.code === 'DELIVERED') { counts.delivered++; outcomes.push({ ...told, ok: true, code: r.code, size: p.e.size }); }
          if (w) await say(w.delivered({ ...delivery, size: p.e.size, md5: p.e.md5 }));
          continue;
        }
        if (r.cause) causes.set(JSON.stringify(r.cause), r.cause);
        if (r.code === 'NO_SPACE') short.push({ job: p.job, neededBytes: r.neededBytes, freeBytes: r.freeBytes });
        await fail(r.code);
        wait(p.job);
      }
      if (causes.size) { log('DELIVERY_ERROR', causes.size); for (const c of causes.values()) logCause(log, c); }
      const totals = decide.noSpaceTotals(short);
      for (const job of jobs.JOB_IDS) {
        if (totals[job]) { noSpaceJobs.add(job); if (w) await say(w.noSpace({ job, ...totals[job] })); }
        else if (!cut && noSpaceJobs.has(job)) { noSpaceJobs.delete(job); if (w) await say(w.noSpaceCleared(job)); }
      }
      for (const s of states) {
        if (s.state !== 'ok') continue;
        try { free[s.job] = freeOf(settings.jobs[s.job].folder); } catch { /* not known */ }
      }
      if (!cut) {
        if (staged.length && boards.length === setup.boards.length) await clearStaged(keep);
        quietFiles = quietNow;
        if (!!later.files !== !!seasonShort) log(later.files ? 'SEASON_NO_ROOM' : 'SEASON_ROOM', later.files);
        seasonShort = later.files ? later : null;
      }
      wakeAtMs = wake;
      try { await buttonsStep(boards, settings, states, w, say, nowMs); } catch (e) { logFault(log, 'BUTTONS_FAILED', e); }
    }
    if (w) await say(w.courierHeartbeat(decide.heartbeat({ boards: setup.boards, applied, states, waiting, free, paused: himPaused })));
    // Recent deliveries (C-021): kept even when its file can't be written (the pop-ups still come).
    let news = [];
    try {
      const got = recentRule.addOutcomes(await recentStore.loadRecent(dir), outcomes, nowMs, problem ? null : keep);
      news = got.news;
      recentState = got.state;
      if (news.length) await recentStore.saveRecent(dir, got.state);
    } catch { log('RECENT_FAILED'); }
    if (!cut) {
      const t = decide.troubleNow({ driveGone, badLists, fails, since: troubleSince, nowMs });
      if ((t.trouble && t.trouble.code) !== (trouble && trouble.code)) log(t.trouble ? 'TROUBLE_' + t.trouble.code.replace('DRIVE', 'SOURCE') : 'TROUBLE_OVER', t.trouble ? t.trouble.count : 0);
      trouble = t.trouble;
      troubleSince = t.since;
      if (!driveGone) checkedAtMs = now();
    }
    // Said once in a pop-up when Drive stays away (at sign-in it often starts a little after the courier).
    const alert = driveGone && !driveTold && nowMs - driveGoneMs >= PASS_MS - LIST_CHECK_MS ? 'DRIVE_GONE' : null;
    if (alert) driveTold = true;
    const failedReports = answers.filter(a => !a || a.ok === false).length;
    if (failedReports) log('REPORT_FAILED', failedReports);
    log('PASS_DONE', counts.delivered, counts.failed, counts.waiting);
    return { ran: true, ...counts, reportsFailed: failedReports, paused: himPaused, news, ...(alert ? { alert } : {}) };
  }

  // One pass at a time: asked again while one runs, one more pass follows it.
  let running = null, again = false;
  function trigger() {
    if (running) { again = true; return running; }
    running = (async () => {
      let last;
      do {
        again = false;
        while (quiet) await quiet.catch(() => {});
        try { last = await runOnce(); } catch (e) { logFault(log, 'PASS_FAILED', e); trouble = { code: 'PASS_FAILED', job: null, count: 1 }; last = { ran: false, failed: true }; }
        try { onDone(last); } catch { /* the tray redraws on its own timer too */ }
      } while (again);
      running = null;
      return last;
    })();
    return running;
  }

  // A served board's list changed (size or time, as Drive for desktop shows it): a pass now, not in 10 minutes.
  let lastSig = null, looking = false;
  async function listsChanged() {
    if (looking) return false;   // the last look still waits for Drive: never one more waiting behind it
    looking = true;
    try { return await lookAtLists(); } finally { looking = false; }
  }
  async function lookAtLists() {
    const { setup } = getSetup();
    if (!setup) return false;
    const parts = [], place = setupStore.exchangeOf(setup.root);
    for (const b of setup.boards) {
      try { const st = await fs.promises.stat(path.join(setup.root, ...core.listRelative(b, place).split('/'))); parts.push(b + ':' + st.size + ':' + st.mtimeMs); } catch { parts.push(b + ':-'); }
    }
    const sig = parts.join('|');
    const changed = lastSig !== null && sig !== lastSig;
    lastSig = sig;
    return changed;
  }

  const timers = [];
  function start() {
    recentStore.loadRecent(dir).then(v => { if (!recentState) recentState = v; }, () => {});
    const first = trigger();
    timers.push(setTimer(() => { trigger(); }, PASS_MS));
    timers.push(setTimer(() => { listsChanged().then(c => { if (c) trigger(); }, () => {}); }, LIST_CHECK_MS));
    // A game that kept files waiting has ended: they go within a minute, not at the next ordinary pass.
    timers.push(setTimer(() => { if (wakeAtMs !== null && now() >= wakeAtMs) { wakeAtMs = null; trigger(); } }, LIST_CHECK_MS));
    for (const t of timers) if (t && t.unref) t.unref();
    listsChanged().catch(() => {});
    return first;
  }
  async function stop() {
    while (timers.length) clearTimer(timers.pop());
    if (running) await running.catch(() => {});
    if (writer) await writer.close();
  }

  // His "Keep the files as they are now and carry on" (row C-023, the window): inside the copy lock, the damaged
  // restored.json (and a damaged pending file) set aside and a fresh one written in which every file a restore put on
  // the machine (ondisk.json's source, checked against the real checksum when its folder reads) that is not the list's current version has
  // a restore record, so no restore is undone. Files that were only waiting (a game, a Drive sync, not copied yet)
  // carry on as usual. Then a pass runs. Answers { ok, code }.
  async function resetRestored() {
    const r = await exclusive(async () => {
      const nowMs = now();
      const { settings, problem } = getSettings();
      if (problem) return { ok: false, code: problem };
      const { setup } = getSetup();
      if (setup) { if (!isValid) isValid = machine.makeListValidator(); await loadSaved(setup); }
      const lists = setup ? setup.boards.filter(b => applied[b]).map(b => applied[b].doc) : [];
      // Every file a restore put on the machine (its on-disk record says so), whatever its job's state now: a folder
      // gone, not writable or switched off today is back tomorrow, and the restore must still stand then. When the
      // folder can be read, the file's real checksum must still match the record (a file gone is nothing to keep);
      // when it can't, the record alone is trusted.
      const od = await ondisk.loadOnDisk(dir);
      const onDisk = [];
      for (const rec of od.records) {
        if (ondisk.sourceOf(rec) !== 'restore') continue;
        const cfg = settings.jobs && settings.jobs[rec.job];
        const folder = cfg && typeof cfg.folder === 'string' && jobs.localFolder(cfg.folder, process.platform) ? cfg.folder : null;
        let readable = false;
        try { readable = !!folder && fs.statSync(folder).isDirectory(); } catch { readable = false; }
        if (readable) {
          const real = copy.inFolder(folder, rec.savedName);
          let h = null;
          try { h = real ? await copy.hashes(real) : null; } catch { h = null; }
          if (!h || h.md5 !== rec.md5) continue;
        }
        onDisk.push({ job: rec.job, savedName: rec.savedName, md5: rec.md5, fileKey: rec.fileKey, version: rec.version });
      }
      const rebuilt = restoreRule.rebuildRestored({ lists, settings, onDisk, nowMs });
      const got = await copy.resetRestored(dir, rebuilt, nowMs);
      log('RESTORED_RESET', got.rebuilt, got.setAside);
      return { ok: true, code: 'RESET' };
    }).catch(() => { log('RESTORED_RESET_FAILED'); return { ok: false, code: 'INTERNAL_ERROR' }; });
    await checkPause();
    if (r.ok) trigger();
    return r;
  }

  // The install's moment (C-039, updates.md I1): as withoutWriter, a pass under way finishes first, fn runs inside the
  // copy lock (no Restore copies) and no pass starts until fn has ended. No copy marker: nothing copies while it runs.
  const forInstall = fn => quietly(fn, lock);
  const busy = () => !!running;
  // Clear out old files… (src/machine/cleanup.js): what may go, and his ticked files deleted inside the copy lock.
  const clean = cleanup({ dir, buttons: buttonsLive, hooks: hooks.copy, state: () => {
    const { setup } = getSetup(), { settings, problem } = getSettings();
    return { settings, settingsProblem: problem, states: problem ? [] : check(settings), served: setup ? setup.boards : [],
      docs: Object.values(applied).map(a => a.doc), readAtMs: readAt, nowMs: now() };
  } });
  async function clearOut(ids) {
    const r = await exclusive(() => clean.remove(ids));
    log('CLEARED_OUT', r.removed, r.open, r.kept);
    return r;
  }
  // His "Copy now": big files stop waiting for the games on now (never over an open file, never one a game holds).
  function quietOff() {
    quietOffMs = Math.max(0, ...Object.values(applied).flatMap(a => a.doc.windows).filter(w => Date.parse(w.start) <= now()).map(w => Date.parse(w.end)).filter(e => e > now()));
    quietFiles = 0;
    log('QUIET_OFF');
    return trigger();
  }

  return { start, stop, trigger, runOnce, listsChanged, forgetWriter, withoutWriter, forInstall, forUpdate, busy, oldFiles: clean.list, clearOut, quietOff, quietFiles: () => quietFiles, seasonShort: () => seasonShort, exclusive, notePending, recordRestored, dropPending, resetRestored,
    paused: () => pause, trouble: () => trouble, checkedAtMs: () => checkedAtMs, checkPause, buttons: () => buttonViews, buttonsLive, buttonsProblem: () => buttonsProblem, editButton, lists: () => Object.values(applied).map(a => a.doc),
    recent: async () => (recentState = await recentStore.loadRecent(dir)),
    lastDeliveryMs: () => (recentState ? recentRule.lastDeliveryMs(recentState) : null) };
}

module.exports = { createPass, createLock, PASS_MS, LIST_CHECK_MS };
