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
// The parts: src/machine/pass_lists.js (the lists), pass_restores.js (his restores and the pause they can cause),
// pass_deliver.js (one file) and pass_buttons.js (the Buttons screen). Here: the pass itself, when it runs, and the
// report writer.
const fs = require('fs'), path = require('path');
const core = require('../core/boardlist.js');
const decide = require('../core/pass.js');
const jobs = require('../core/jobs.js');
const restoreRule = require('../core/restore.js');
const recentRule = require('../core/recent.js');
const { holdState } = require('../core/hold.js');
const { neededBytes, hasRoom } = require('../core/copy.js');
const { logFault, logCause } = require('../core/fault.js');
const machine = require('./boardlist.js');
const copy = require('./copy.js');
const settingsStore = require('./settings.js');
const setupStore = require('./setup.js');
const pauseStore = require('./pause.js');
const recentStore = require('./recent.js');
const updateStore = require('./update.js');
const { cleanup } = require('./cleanup.js');
const seasons = require('./season.js');
const { createLock } = require('./lock.js');
const { createLists } = require('./pass_lists.js');
const { createStays } = require('./stay.js');
const { createRestores } = require('./pass_restores.js');
const { createDeliverer } = require('./pass_deliver.js');
const { createButtons } = require('./pass_buttons.js');

const PASS_MS = 10 * 60 * 1000;
const LIST_CHECK_MS = 60 * 1000;
const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

// dir: the courier's folder. makeReports(leaf) -> the report writer (src/machine/reports.js) for that leaf.
// exclusive: one copy at a time across the pass and the window's Restore (they would share "<name>.courier-new").
// hooks (tests): { copy: deliver's hooks, observe: observeFile's hooks, freeBytes(folder) }.
function createPass({ dir, log = () => {}, now = () => Date.now(), loadSetup, loadSettings, checkJobs, makeReports,
  valid, read = machine.readBoardList, hooks = {}, exclusive: lock = createLock(), onDone = () => {},
  pausedByHim, setTimer = setInterval, clearTimer = clearInterval }) {
  const getSetup = loadSetup || (() => setupStore.loadSetup(dir));
  const getSettings = loadSettings || (() => settingsStore.loadSettings(dir));
  const check = checkJobs || (s => settingsStore.checkJobs(s));
  const newReports = makeReports || (leaf => require('./reports.js').createReports({ leaf, dir }));
  const freeOf = hooks.freeBytes || copy.freeBytes;
  // His Pause until tomorrow: true while it holds. A pause file that doesn't read is logged once and not obeyed.
  let pauseProblem = null;
  const himPausedAt = pausedByHim || (nowMs => {
    const p = pauseStore.loadPause(dir, nowMs);
    if (p.problem && p.problem !== pauseProblem) log(p.problem);
    pauseProblem = p.problem;
    return p.untilMs !== null;
  });

  // The copy lock, each holder marked on disk while it runs (C-039, I1 across processes; the window's Restore uses it
  // too). A marker that can't be written is logged; the installer then also finds the lock's own process running.
  let held = 0;
  const exclusive = fn => lock(async () => {
    if (held++ === 0) { try { updateStore.markCopy(dir, now()); } catch { log('COPY_MARK_FAILED'); } }
    try { return await fn(); } finally { if (--held === 0) { try { updateStore.clearCopy(dir); } catch { log('COPY_MARK_FAILED'); } } }
  });
  const lists = createLists({ dir, log, now, valid, read, getSetup });
  const stays = createStays({ dir, log });
  const restores = createRestores({ dir, log, now, lists, exclusive, getSetup, getSettings });
  const files = createDeliverer({ dir, log, now, exclusive, hooks: hooks.copy });
  const buttons = createButtons({ dir, log, now, applied: lists.applied, getSettings, check, edited: () => { trigger(); } });

  let lastProblem = null;
  const noSpaceJobs = new Set();
  // What keeps files from arriving now (src/core/pass.js troubleNow), and when a pass last looked at everything.
  let trouble = null, troubleSince = {}, checkedAtMs = null, driveGoneMs = null, driveTold = false;
  let wakeAtMs = null;                    // when a file that waits for a game may go (start's one-minute timer looks)
  let quietFiles = 0, quietOffMs = 0;     // big files waiting for a game to end, and his "Copy now" until then
  let seasonShort = null;                 // { files, bytes }: files for later games that wait for room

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

  let season = null, lastSeason = null;   // season.json; { files, bytes } of last season he can clear out
  // Previous's index is shared with the window's Restore: changed only inside the copy lock.
  const settle = (setup, boards, himPaused, nowMs) => exclusive(async () => {
    await restores.retryPending();
    await restores.checkPause();
    if (himPaused) return;
    try { season = await seasons.noteSeason(dir, boards.map(b => b.doc), nowMs); } catch { log('SEASON_NOT_KNOWN'); }
  });

  // Every entry of every list with its job, its saved name and its first step (src/core/pass.js beforeRead), the most
  // urgent first. group: every plan that saves the same name under the same job.
  const nameKey = p => p.job + '/' + String(p.savedAs).toLowerCase();
  function planFiles({ boards, settings, states, nowMs }, restored) {
    const jobOf = e => jobs.jobFor(e, settings), cross = core.crossBoardSeveral(boards, jobOf);
    const plans = [], groups = new Map();
    for (const b of boards) {
      for (const e of b.doc.files) {
        const got = b.entries[e.fileKey];
        const refused = !got || !!got.refused || cross.has(b.boardKey + '/' + e.fileKey);
        const job = refused ? null : jobOf(e);
        const st = job ? (states.find(x => x.job === job) || {}).state : null;
        const rec = job && restored.file ? restoreRule.findRestored(restored.file, job, got.savedAs) : null;
        const p = { b, e, job, savedAs: got && got.savedAs, folder: job ? settings.jobs[job].folder : null, group: null,
          read: null, step: decide.beforeRead({ refused, job, jobState: st, restored: rec }, e), order: decide.orderOf(b.doc, e, nowMs) };
        plans.push(p);
        if (!job) continue;
        const g = groups.get(nameKey(p)) || [];
        g.push(p); groups.set(nameKey(p), g); p.group = g;
      }
    }
    return plans.sort((a, b) => decide.byOrder(a.order, b.order));
  }

  // One file's look at Drive, just before its own copy: only the files this machine will copy (a video another job
  // takes is never read), and not one whose folder already holds the right file.
  async function look(run, p) {
    if (run.driveGone) return { status: 'waiting' };
    const { trackers } = lists, board = p.b.boardKey, tracker = trackers[board], t = now();
    if (await files.alreadyThere(p.folder, p)) {
      const r = core.syncStep(tracker, p.e, { kind: 'read', size: p.e.size, md5: p.e.md5, sha256: p.e.sha256 }, t);
      trackers[board] = r.tracker;
      return r;
    }
    const r = await machine.checkEntries({ root: run.setup.root, applied: { doc: { files: [p.e] }, entries: { [p.e.fileKey]: p.b.entries[p.e.fileKey] } }, tracker, nowMs: t, hooks: hooks.observe });
    trackers[board] = r.tracker;
    return r.results[p.e.fileKey];
  }

  const usesOf = p => p.group.map(q => ({ list: q.b.doc, entry: q.e }));
  // Does the file wait before it is even looked at: for the games on now to end, or for room (the whole season)?
  async function waitsUnread(run, p) {
    const until = run.nowMs < quietOffMs ? null : decide.quietUntil(run.boards.map(b => b.doc), usesOf(p), now());
    if (until !== null && !(await files.alreadyThere(p.folder, p, true))) { run.quiet++; run.wakeBy(until); return true; }
    // The whole season: a file for a later game goes in only while the drive keeps room for the next games and for recording.
    if (!decide.forLater(usesOf(p), now()) || await files.alreadyThere(p.folder, p) || await files.isStaged(p, p.folder)) return false;
    try { if (hasRoom(neededBytes(p.e.size, 0) + decide.KEEP_FREE_BYTES, freeOf(p.folder))) return false; } catch { return false; /* not known: the copy looks too */ }
    run.later.files++; run.later.bytes += p.e.size;
    return true;
  }

  // One planned file, all the way: looked at, then copied, left waiting or reported as failed.
  async function handle(run, p) {
    const { w, say, counts } = run;
    const delivery = { boardKey: p.b.boardKey, listSequence: p.b.doc.listSequence, fileKey: p.e.fileKey, version: p.e.version, job: p.job };
    const told = { job: p.job, savedName: p.savedAs, buttonName: p.e.button ? p.e.button.buttonName : null, fileKey: p.e.fileKey, version: p.e.version };
    const wait = () => { counts.waiting++; if (p.job) run.waiting[p.job] = (run.waiting[p.job] || 0) + 1; };
    const report = async what => { if (w) await say(w.delivered(what)); };
    const itself = { ...delivery, size: p.e.size, md5: p.e.md5 };
    const wakeAtEnd = () => { for (const q of p.group) run.wakeBy(holdState(q.b.doc, q.e, now()).untilMs); };
    const pausedNow = () => run.himPaused || himPausedAt(now());
    const fail = async (code, sendIt = true) => {
      counts.failed++;
      const here = p.read && p.read.code === code && code === 'FOLDER_MISSING' ? 'DRIVE_FOLDER_MISSING' : code;
      const job = p.job || (code === 'SEVERAL_FILES' ? jobs.jobFor(p.e, run.settings) : null);
      if (p.job) run.outcomes.push({ ...told, ok: false, code: here });
      if (job) run.fails.push({ job, fileKey: p.e.fileKey, version: p.e.version, code: here });
      if (sendIt && w) await say(w.deliveryFailed(delivery, code));
    };

    // Something newer asked for a look while this pass worked (a list changed, Check now): the rest waits for that
    // pass, which starts at once with the most urgent file first. What is done is known, so nothing is redone.
    if (again && run.worked) { run.cut = true; return wait(); }
    let step = p.step;
    if (step.action === 'read') {
      if (await waitsUnread(run, p)) return wait();
      run.worked = true;
      p.read = await look(run, p);
      step = decide.afterRead(p.read, p.b.doc, p.e, now());
      // Hard rule 1 across boards: one saved file in one job's folder that a game holds on any board is held for all.
      if (step.action === 'deliver' && files.heldNow(p)) step = { action: 'wait', held: true };
      await files.remember();
    }
    if (step.action === 'fail') { await fail(step.code, step.send !== false); if (p.job) wait(); return undefined; }
    if (step.action === 'wait') {
      if (step.held && await files.alreadyThere(p.folder, p)) return report(itself);
      if (step.held) {
        wakeAtEnd();
        if (!pausedNow() && run.restoresKnown) { await files.getReady(run.setup, run.settings, p, run.nowMs); await files.remember(); }
      }
      return wait();
    }
    // His pause: nothing is copied (what is already right on disk is still reported as it is).
    if (step.action === 'deliver' && pausedNow()) return (await files.alreadyThere(p.folder, p)) ? report(itself) : wait();

    const r = step.action === 'keep_restored' ? { kept: true } : await files.deliverOne(run.setup, run.settings, p, run.done, run.nowMs);
    await files.remember();
    if (r.kept) {
      const d = await files.restoredDelivery(p.folder, p, delivery);
      return d ? report(d) : undefined;
    }
    if (r.code === 'HELD') wakeAtEnd();
    if (r.code === 'HELD' || r.code === 'RESTORED_UNKNOWN') return wait();
    if (r.ok) {
      if (r.code === 'DELIVERED') { counts.delivered++; run.outcomes.push({ ...told, ok: true, code: r.code, size: p.e.size }); }
      return report(itself);
    }
    if (r.cause) run.causes.set(JSON.stringify(r.cause), r.cause);
    if (r.code === 'NO_SPACE') run.short.push({ job: p.job, neededBytes: r.neededBytes, freeBytes: r.freeBytes });
    await fail(r.code);
    return wait();
  }

  // Every file, then what the whole round says about room, waiting files and the buttons.
  async function deliverAll(run) {
    const { w, say, boards, settings, states } = run;
    const restored = await restores.load();
    if (restored.problem) log(restored.problem);
    if (restored.pending.length) log('RESTORE_PENDING', restored.pending.length);
    run.restoresKnown = !restored.problem && !restored.pending.length;
    for (const b of boards) lists.trackers[b.boardKey] = core.pruneTracker(lists.trackers[b.boardKey] || {}, [b.doc]);
    const plans = planFiles(run, restored);
    for (const p of plans) if (p.job && p.savedAs) run.keep.add(nameKey(p));
    for (const p of plans) await handle(run, p);

    if (run.causes.size) { log('DELIVERY_ERROR', run.causes.size); for (const c of run.causes.values()) logCause(log, c); }
    const totals = decide.noSpaceTotals(run.short);
    for (const job of jobs.JOB_IDS) {
      if (totals[job]) { noSpaceJobs.add(job); if (w) await say(w.noSpace({ job, ...totals[job] })); }
      else if (!run.cut && noSpaceJobs.has(job)) { noSpaceJobs.delete(job); if (w) await say(w.noSpaceCleared(job)); }
    }
    for (const s of states) {
      if (s.state !== 'ok') continue;
      try { run.free[s.job] = freeOf(settings.jobs[s.job].folder); } catch { /* not known */ }
    }
    if (!run.cut) {
      if (boards.length === run.setup.boards.length) await files.clearStaged(run.keep);
      quietFiles = run.quiet;
      if (!!run.later.files !== !!seasonShort) log(run.later.files ? 'SEASON_NO_ROOM' : 'SEASON_ROOM', run.later.files);
      seasonShort = run.later.files ? run.later : null;
    }
    wakeAtMs = run.wake;
    try { await buttons.step(boards, settings, states, w, say, run.nowMs); } catch (e) { logFault(log, 'BUTTONS_FAILED', e); }
  }

  // Recent deliveries (C-021): kept even when its file can't be written (the pop-ups still come). keep: null when the
  // settings don't read (then nothing is known to have left the lists).
  async function noteRecent(outcomes, nowMs, keep) {
    let news = [];
    try {
      const got = recentRule.addOutcomes(await recentStore.loadRecent(dir), outcomes, nowMs, keep);
      news = got.news;
      recentState = got.state;
      if (news.length) await recentStore.saveRecent(dir, got.state);
    } catch { log('RECENT_FAILED'); }
    return news;
  }

  function noteTrouble({ driveGone, fails, nowMs }, badLists) {
    const t = decide.troubleNow({ driveGone, badLists, fails, since: troubleSince, nowMs });
    if ((t.trouble && t.trouble.code) !== (trouble && trouble.code)) log(t.trouble ? 'TROUBLE_' + t.trouble.code.replace('DRIVE', 'SOURCE') : 'TROUBLE_OVER', t.trouble ? t.trouble.count : 0);
    trouble = t.trouble;
    troubleSince = t.since;
    if (!driveGone) checkedAtMs = now();
  }

  // After a rollover: what last season left on this machine, for him to clear out (never by itself).
  async function lookLastSeason(run) {
    if (!season || !season.sinceMs) { lastSeason = null; return; }
    if (run.cut || run.driveGone) return;
    try {
      const got = await clean.list();
      if (!got.code) lastSeason = got.lastSeason.files ? got.lastSeason : null;
    } catch { log('SEASON_NOT_KNOWN'); }
  }
  // Said in a pop-up once for each rollover.
  async function tellLastSeason() {
    if (!lastSeason || season.told) return null;
    try { await seasons.noteTold(dir); } catch { return null; }
    season = { ...season, told: true };
    log('SEASON_OVER', lastSeason.files);
    return 'SEASON_OVER';
  }

  async function runOnce() {
    const nowMs = now();
    const { setup, problem: setupProblem } = getSetup();
    problemOnce(setupProblem);
    if (!setup) return { ran: false };
    lists.validator();
    await files.load();
    const w = writerFor(setupStore.leafOf(setup));
    const answers = [];
    const say = async promise => { const a = await promise; answers.push(a); return a; };

    const himPaused = himPausedAt(nowMs);
    // Drive for desktop not running or not signed in: its letter, or the folder on it, isn't there.
    const driveGone = !isDir(path.join(setupStore.exchangeDir(setup.root), 'To Boards'));
    driveGoneMs = driveGone ? (driveGoneMs === null ? nowMs : driveGoneMs) : null;
    if (!driveGone) driveTold = false;
    const { boards, badLists } = await lists.readLists(setup, nowMs);
    await stays.look(setup);
    if (boards.length && w) await say(w.boardListReceived());
    await settle(setup, boards, himPaused, nowMs);

    const { settings, problem } = getSettings();
    // What this pass finds, filled in by deliverAll and handle.
    const run = { nowMs, setup, settings, states: check(settings), boards, driveGone, himPaused, w, say,
      counts: { delivered: 0, failed: 0, waiting: 0 }, waiting: {}, free: {}, outcomes: [], fails: [], keep: new Set(),
      done: new Map(), short: [], causes: new Map(), later: { files: 0, bytes: 0 }, quiet: 0, wake: null,
      restoresKnown: false, worked: false, cut: false };
    run.wakeBy = t => { if (Number.isSafeInteger(t) && t > nowMs && (run.wake === null || t < run.wake)) run.wake = t; };
    // A settings file that doesn't read: nothing is copied or reported as untaken (it would say every job is off).
    if (problem) log('PASS_NO_SETTINGS'); else await deliverAll(run);

    if (w) await say(w.courierHeartbeat(decide.heartbeat({ boards: setup.boards, applied: lists.applied, states: run.states, waiting: run.waiting, free: run.free, paused: himPaused })));
    const news = await noteRecent(run.outcomes, nowMs, problem ? null : run.keep);
    if (!run.cut) noteTrouble(run, badLists);
    await lookLastSeason(run);
    // Said once in a pop-up when Drive stays away (at sign-in it often starts a little after the courier).
    const alert = driveGone && !driveTold && nowMs - driveGoneMs >= PASS_MS - LIST_CHECK_MS ? 'DRIVE_GONE' : null;
    if (alert) driveTold = true;
    const over = alert ? null : await tellLastSeason();
    const failedReports = answers.filter(a => !a || a.ok === false).length;
    if (failedReports) log('REPORT_FAILED', failedReports);
    log('PASS_DONE', run.counts.delivered, run.counts.failed, run.counts.waiting);
    return { ran: true, ...run.counts, reportsFailed: failedReports, paused: himPaused, news, ...(alert || over ? { alert: alert || over } : {}) };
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

  const timers = [];
  function start() {
    recentStore.loadRecent(dir).then(v => { if (!recentState) recentState = v; }, () => {});
    const first = trigger();
    timers.push(setTimer(() => { trigger(); }, PASS_MS));
    timers.push(setTimer(() => { lists.listsChanged().then(c => { if (c) trigger(); }, () => {}); }, LIST_CHECK_MS));
    // A game that kept files waiting has ended: they go within a minute, not at the next ordinary pass.
    timers.push(setTimer(() => { if (wakeAtMs !== null && now() >= wakeAtMs) { wakeAtMs = null; trigger(); } }, LIST_CHECK_MS));
    for (const t of timers) if (t && t.unref) t.unref();
    lists.listsChanged().catch(() => {});
    return first;
  }
  async function stop() {
    while (timers.length) clearTimer(timers.pop());
    if (running) await running.catch(() => {});
    if (writer) await writer.close();
  }

  // His "Keep the files as they are now and carry on": then a pass runs.
  async function resetRestored() {
    const r = await restores.reset();
    if (r.ok) trigger();
    return r;
  }

  // The install's moment (C-039, updates.md I1): as withoutWriter, a pass under way finishes first, fn runs inside the
  // copy lock (no Restore copies) and no pass starts until fn has ended. No copy marker: nothing copies while it runs.
  const forInstall = fn => quietly(fn, lock);
  const busy = () => !!running;
  // Clear out old files… (src/machine/cleanup.js): what may go, and his ticked files deleted inside the copy lock.
  const clean = cleanup({ dir, buttons: buttons.live, hooks: hooks.copy, state: () => {
    const { setup } = getSetup(), { settings, problem } = getSettings();
    return { settings, settingsProblem: problem, states: problem ? [] : check(settings), served: setup ? setup.boards : [],
      docs: Object.values(lists.applied).map(a => a.doc), readAtMs: lists.readAt, stay: stays.marks(setup ? setup.boards : []), nowMs: now() };
  } });
  async function clearOut(ids) {
    const r = await exclusive(() => clean.remove(ids));
    if (lastSeason && r.removed) { try { const got = await clean.list(); if (!got.code) lastSeason = got.lastSeason.files ? got.lastSeason : null; } catch { /* the next pass */ } }
    log('CLEARED_OUT', r.removed, r.open, r.kept);
    return r;
  }
  // His "Copy now": big files stop waiting for the games on now (never over an open file, never one a game holds).
  function quietOff() {
    quietOffMs = Math.max(0, ...Object.values(lists.applied).flatMap(a => a.doc.windows).filter(w => Date.parse(w.start) <= now()).map(w => Date.parse(w.end)).filter(e => e > now()));
    quietFiles = 0;
    log('QUIET_OFF');
    return trigger();
  }

  return {
    start, stop, trigger, runOnce, busy, exclusive, forgetWriter, withoutWriter, forInstall,
    forUpdate: lists.forUpdate, listsChanged: lists.listsChanged, lists: () => Object.values(lists.applied).map(a => a.doc),
    notePending: restores.notePending, recordRestored: restores.recordRestored, dropPending: restores.dropPending,
    paused: restores.paused, checkPause: restores.checkPause, resetRestored,
    buttons: buttons.views, buttonsLive: buttons.live, buttonsProblem: buttons.problem, editButton: buttons.edit,
    oldFiles: clean.list, clearOut, quietOff, quietFiles: () => quietFiles, seasonShort: () => seasonShort, lastSeason: () => lastSeason,
    trouble: () => trouble, checkedAtMs: () => checkedAtMs,
    recent: async () => (recentState = await recentStore.loadRecent(dir)),
    lastDeliveryMs: () => (recentState ? recentRule.lastDeliveryMs(recentState) : null),
  };
}

module.exports = { createPass, createLock, PASS_MS, LIST_CHECK_MS };
