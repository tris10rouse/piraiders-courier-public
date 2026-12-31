'use strict';
// The guided setup and the practice run behind the window (row C-019; decisions in src/core/setup.js, files in
// src/machine/guided.js). Each change answers { ok, code, words, screen }: words in his terms, never the pairing code.
// Logs: fixed codes and counts only (SETUP_MACHINE <machine index>, SETUP_ROOT_SET, SETUP_ROOT_REFUSED, SETUP_BOARDS
// <count>, PAIRED, PAIR_REFUSED, SETUP_DONE, SETUP_REFUSED, PRACTICE <copies> <skips>, SETTINGS_SET_ASIDE).
const rule = require('../core/setup.js');
const jobs = require('../core/jobs.js');
const guided = require('../machine/guided.js');
const settingsStore = require('../machine/settings.js');
const machine = require('../machine/boardlist.js');

// dir: the courier's folder. store: the window's store (load, save, check). onPaired/onStarted: the delivery pass
// told (a new key, a new setup). valid, keyStore, read, hooks, rootOk: tests only.
function setupGuide({ dir, log = () => {}, store, now = () => Date.now(), platform = process.platform, onPaired = () => {},
  onStarted = () => {}, quiet = fn => fn(), valid, keyStore, read, hooks, rootOk, claim }) {
  let isValid = valid || null;
  const validator = () => { if (!isValid) isValid = machine.makeListValidator(); return isValid; };
  const checkRoot = rootOk || (r => guided.rootOk(r, platform));
  let pairing = false, choosing = false;   // choosing: the list didn't know his code, so the folder is his to choose

  async function screen() {
    const { settings, problem } = store.load();
    const states = store.check(settings);
    const { done, plan, problem: setupProblem } = guided.currentPlan(dir, platform);
    const ok = !!plan.root && checkRoot(plan.root);
    let found = [], leaves = [];
    if (ok) { try { found = await guided.findBoards(plan.root, { valid: validator(), read }); } catch { found = []; } }
    if (ok) { try { const systems = await guided.readPaired(plan.root); if (choosing || !systems) leaves = await guided.openLeaves(plan.root, plan.installationId, systems); } catch { leaves = []; } }
    return rule.setupScreen({ settings, settingsProblem: problem, states, draft: plan, done, found, rootOk: ok, paired: guided.pairedKey(dir),
      leaves, nowMs: now(), setupProblem: setupProblem || null, platform });
  }
  const answer = async (ok, code, words) => ({ ok, code, words: words || null, screen: await screen() });

  // Step 1: which machine. A new choice switches on that machine's default jobs (folders already chosen are kept);
  // a settings file that doesn't read is set aside first (his press repairs it, C-009's review).
  async function chooseMachine(type) {
    if (!rule.MACHINES.some(m => m.id === type)) return answer(false, 'BAD_REQUEST');
    const { settings, problem } = store.load();
    // A TriCaster or 3Play chosen in a build where those had no jobs yet: the press switches them on.
    const noJobsYet = jobs.ownList(type) && !problem && !jobs.JOB_IDS.some(id => settings.jobs[id].on);
    if (!problem && settings.machineType === type && !noJobsYet) return answer(true, 'SAVED');
    const next = jobs.defaultSettings(type);
    if (problem) {
      try { if (settingsStore.setAsideSettings(dir, now())) log('SETTINGS_SET_ASIDE'); } catch { return answer(false, 'INTERNAL_ERROR', rule.startWords('INTERNAL_ERROR')); }
    } else {
      for (const id of jobs.JOB_IDS) next.jobs[id].folder = settings.jobs[id].folder;
    }
    store.save(next);
    log('SETUP_MACHINE', rule.MACHINES.findIndex(m => m.id === type));
    return answer(true, 'SAVED');
  }

  // Step 1: the PiRaiders folder (the picker's answer).
  async function setRoot(folder) {
    if (!checkRoot(folder)) { log('SETUP_ROOT_REFUSED'); return answer(false, 'NOT_PIRAIDERS', rule.ROOT_WORDS.NOT_PIRAIDERS); }
    guided.changePlan(dir, p => { p.root = folder; }, platform);
    log('SETUP_ROOT_SET');
    return answer(true, 'SAVED');
  }

  // Step 1: the boards he ticked (each must be under To Boards; at most 8).
  async function setBoards(wanted) {
    const { plan } = guided.currentPlan(dir, platform);
    if (!plan.root || !checkRoot(plan.root)) return answer(false, 'NO_ROOT', rule.START_WORDS.NO_ROOT);
    const picked = rule.pickBoards(wanted, await guided.findBoards(plan.root, { valid: validator(), read }));
    if (!picked) return answer(false, 'BAD_REQUEST', 'Tick at most 8 playback systems from the list.');
    guided.changePlan(dir, p => { p.boards = picked; }, platform);
    log('SETUP_BOARDS', picked.length);
    return answer(true, 'SAVED');
  }

  // Step 2: pair. The typed code goes to the key store and nowhere else.
  async function pair(keyId, code, chosen = null) {
    if (pairing) return answer(false, 'BUSY', rule.pairWords('BUSY'));
    pairing = true;
    try {
      const { plan, done } = guided.currentPlan(dir, platform);
      let r;
      // One report writer at a time: the claim's heartbeat runs with no pass and the pass's writer closed (quiet:
      // the pass's withoutWriter), and the new installation id is saved before the next pass starts.
      const { settings } = store.load();
      try {
        r = await quiet(async () => {
          const got = await guided.pair({ dir, root: plan.root && checkRoot(plan.root) ? plan.root : null, current: plan.installationId, done, chosen, keyId, code, keyStore, states: store.check(settings), ...(claim ? { claim } : {}) });
          if (got.ok) guided.changePlan(dir, p => { p.installationId = got.installationId; if (got.boardKey && !p.boards.length) p.boards = [got.boardKey]; }, platform);
          return got;
        });
      } catch { r = { ok: false, code: 'INTERNAL_ERROR' }; }
      choosing = r.code === 'SEVERAL_LEAVES' || r.code === 'CHOICE_GONE';
      log(r.ok ? 'PAIRED' : 'PAIR_REFUSED');
      if (r.ok) { try { onPaired(); } catch { /* the next pass reads the new key */ } }
      return answer(r.ok, r.code, r.ok ? 'Paired. ' + rule.pairWords('PAIRED') : rule.pairWords(r.code));
    } finally { pairing = false; }
  }

  // Step 4: Start delivering.
  async function start() {
    const { settings, problem } = store.load();
    let code;
    try { code = guided.start(dir, { settings, settingsProblem: problem, states: store.check(settings) }, platform, now()); } catch { code = 'INTERNAL_ERROR'; }
    const ok = code === 'STARTED';
    log(ok ? 'SETUP_DONE' : 'SETUP_REFUSED');
    if (ok) { try { onStarted(); } catch { /* the pass's timer runs it */ } }
    return answer(ok, code, rule.startWords(code));
  }

  // The practice run: what a pass would do now; nothing copied.
  async function practice() {
    const { settings, problem } = store.load();
    const { plan } = guided.currentPlan(dir, platform);
    const nowMs = now();
    if (problem || !settings.machineType || !plan.root || !checkRoot(plan.root) || !plan.boards.length) {
      return { ...rule.practiceScreen({ settings: problem ? null : settings, items: [], drives: [], folders: {}, nowMs }),
        lines: ['Set up this machine first: choose which machine it is, the PiRaiders folder and its playback systems.'], needsSetup: true };
    }
    const got = await guided.practice({ dir, plan, settings, states: store.check(settings), valid: validator(), nowMs, read, hooks });
    const sc = rule.practiceScreen({ settings, items: got.items, drives: got.drives, folders: got.folders, nowMs });
    log('PRACTICE', sc.counts.copy, sc.counts.skip);
    return sc;
  }

  const isDone = () => guided.currentPlan(dir, platform).done;
  return { screen, chooseMachine, setRoot, setBoards, pair, start, practice, isDone };
}

module.exports = { setupGuide };
