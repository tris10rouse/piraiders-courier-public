'use strict';
// The guided setup and the practice run (row C-019, the deck's slide 8). Four steps, shown together in one window:
//   1 Which machine?   the machine type (its default jobs switched on, jobs.defaultSettings), the PiRaiders folder as
//                      Drive for desktop shows it, and the boards this machine serves (ticked from each list's name)
//   2 Pair it          the code the Scheduler shows once (kept only by DPAPI, src/machine/keystore.js)
//   3 Point the folders  the folder picker for each job that is on (as the Jobs screen does)
//   4 Practice run     what a pass would copy (files, size, space after) and skip, nothing copied; then Start delivering
// Until Start delivering, what steps 1 and 2 chose waits in `setup.draft.json` (src/machine/guided.js); the press
// writes `setup.json` (src/machine/setup.js), and only then does the delivery pass do anything.
// Pure: no file system, no clock. Everything here is shown in his own window only; logs get codes and counts.
const jobs = require('./jobs.js');
const tray = require('./tray.js');
const { BOARD_KEY_RE } = require('./boardlist.js');

const DRAFT_VERSION = 1;
const MAX_BOARDS = 8;          // setup.json's limit
const MAX_FOUND = 50;          // boards looked at under To Boards
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const KEY_ID = /^k[0-9]{1,4}$/;

// Step 1's choices, in the deck's order.
const MACHINES = Object.freeze([
  { id: 'arena_laptop', label: 'Arena laptop' },
  { id: 'stadium_daktronics_pc', label: 'Stadium Daktronics PC' },
  { id: 'tricaster', label: 'TriCaster' },
  { id: 'replay', label: '3Play' },
]);

// The draft: { draftVersion: 1, root, boards, installationId }, each of the last three possibly empty.
function emptyDraft() { return { draftVersion: DRAFT_VERSION, root: null, boards: [], installationId: null }; }
function checkDraft(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  if (Object.keys(v).sort().join() !== 'boards,draftVersion,installationId,root' || v.draftVersion !== DRAFT_VERSION) return null;
  if (!(v.root === null || (typeof v.root === 'string' && v.root.length >= 1 && v.root.length <= 400 && !/[\u0000-\u001f\u007f]/.test(v.root)))) return null;
  if (!Array.isArray(v.boards) || v.boards.length > MAX_BOARDS || new Set(v.boards).size !== v.boards.length ||
    !v.boards.every(b => typeof b === 'string' && BOARD_KEY_RE.test(b))) return null;
  if (!(v.installationId === null || (typeof v.installationId === 'string' && UUID_V4.test(v.installationId)))) return null;
  return { draftVersion: DRAFT_VERSION, root: v.root, boards: v.boards.slice(), installationId: v.installationId };
}

// The boards he ticked, checked: each one found under To Boards, no repeats, at most 8. null when not acceptable.
function pickBoards(wanted, found) {
  if (!Array.isArray(wanted) || wanted.length > MAX_BOARDS) return null;
  const keys = new Set((found || []).map(f => f.boardKey));
  if (!wanted.every(b => typeof b === 'string' && BOARD_KEY_RE.test(b) && keys.has(b))) return null;
  if (new Set(wanted).size !== wanted.length) return null;
  return (found || []).map(f => f.boardKey).filter(k => wanted.includes(k));
}

// Which folder in `From Engine` is this machine's (its name is the installation id, report-2 E7). The Scheduler
// makes one per machine when he presses Pair… on its row. Already paired: the same folder while it is there. Else a
// fresh folder: one no installation has written a report into yet (a courier claims its folder at once by writing its
// first courier_heartbeat there, src/machine/guided.js, so a machine paired but not delivering yet is never fresh).
// One fresh folder: that one. Several (two machines set up the same day): he chooses (chosen), each shown with when
// it was made, as the Scheduler's Pair… window shows it; never a guess. leaves: [{ name, used, madeMs }].
function pickLeaf(leaves, current, chosen = null) {
  const ids = (leaves || []).filter(l => l && typeof l.name === 'string' && UUID_V4.test(l.name));
  if (current && ids.some(l => l.name === current)) return { ok: true, installationId: current };
  const fresh = ids.filter(l => !l.used);
  if (chosen) return fresh.some(l => l.name === chosen) ? { ok: true, installationId: chosen } : { ok: false, code: 'CHOICE_GONE' };
  if (fresh.length === 1) return { ok: true, installationId: fresh[0].name };
  return { ok: false, code: fresh.length ? 'SEVERAL_LEAVES' : 'NO_LEAF' };
}

// The fresh folders he chooses between when there are several, newest first: { id, made: "Made today 3:02 pm" }.
function leafChoices(leaves, current, nowMs) {
  const ids = (leaves || []).filter(l => l && typeof l.name === 'string' && UUID_V4.test(l.name));
  if (current && ids.some(l => l.name === current)) return [];
  const fresh = ids.filter(l => !l.used);
  if (fresh.length < 2) return [];
  return fresh.slice().sort((a, b) => (b.madeMs || 0) - (a.madeMs || 0) || (a.name < b.name ? -1 : 1)).map(l => {
    const w = Number.isSafeInteger(l.madeMs) && Number.isSafeInteger(nowMs) ? tray.clockWords(l.madeMs, nowMs) : null;
    return { id: l.name, made: w === null ? 'Made at an unknown time' : 'Made ' + (/^\d/.test(w) ? 'today ' : '') + w };
  });
}

const PAIR_WORDS = Object.freeze({
  PAIRED: 'The code is kept safe on this machine and isn’t shown again.',
  BAD_KEY_NUMBER: 'Type the key number the Scheduler shows with the code, like k1.',
  REPORT_PAIRING_CODE_INVALID: 'That code isn’t right. Check it against the Scheduler’s Pair… window and enter it again.',
  NO_ROOT: 'Choose the PiRaiders folder first (step 1).',
  REPORT_PAIRING_KEY_NEEDED: 'This code is from an older Scheduler. Type the key number shown with it too, like k1.',
  NO_LEAF: 'The Scheduler’s folder for this machine isn’t here yet. Press Pair… on this machine’s row in the Scheduler, wait a minute for Google Drive, then try again.',
  CODE_OTHER: 'That code is for another machine. Use the one the Scheduler’s Pair… window shows for this machine’s own row.',
  SEVERAL_LEAVES: 'More than one machine is waiting to be paired. Choose the one made when you pressed Pair… for this machine (the Scheduler’s Pair… window shows the same time), then try again.',
  CHOICE_GONE: 'That one has just been paired by another machine. Look at the list again and choose.',
  CLAIM_FAILED: 'The courier couldn’t write to this machine’s folder in Google Drive, so it isn’t paired. Check that Google Drive is running, then try again.',
  KEY_STORE_FAILED: 'Windows couldn’t keep the code safe on this machine, so it isn’t paired. Try again in a moment.',
  KEY_STORE_UNAVAILABLE: 'This computer can’t keep the code safe, so it isn’t paired.',
  BUSY: 'Already pairing. Try again in a moment.',
  INTERNAL_ERROR: 'That didn’t work, so it isn’t paired. Try again in a moment.',
});
const pairWords = code => PAIR_WORDS[code] || PAIR_WORDS.INTERNAL_ERROR;

const ROOT_WORDS = Object.freeze({
  NOT_PIRAIDERS: 'That isn’t the PiRaiders folder: it has no “PiRaiders Broadcast Exchange › To Boards” inside. Choose the PiRaiders folder in Google Drive (for example G:\\My Drive\\PiRaiders).',
  FOLDER_REFUSED: 'Choose the PiRaiders folder through Google Drive on this computer.',
  CANCELLED: null,
});

const START_WORDS = Object.freeze({
  STARTED: 'Delivering. The courier now keeps this machine’s media up to date by itself.',
  NO_MACHINE: 'Choose which machine this is first (step 1).',
  NO_ROOT: 'Choose the PiRaiders folder first (step 1).',
  NO_BOARDS: 'Tick at least one playback system this machine serves (step 1).',
  NO_JOBS: 'This machine has no jobs switched on. Press its name in step 1 to switch them on.',
  JOB_FOLDERS: 'Choose a folder for every job that is on first (step 3).',
  SETTINGS_UNREADABLE: 'The courier’s settings need attention first: choose the machine again in step 1.',
  SETTINGS_INVALID: 'The courier’s settings need attention first: choose the machine again in step 1.',
  INTERNAL_ERROR: 'That didn’t work, so nothing has started. Try again in a moment.',
});
const startWords = code => START_WORDS[code] || START_WORDS.INTERNAL_ERROR;

// What still stops Start delivering, as a code, or null. states: checkJobs' answer.
function startBlock({ settings, settingsProblem, draft, states }) {
  if (settingsProblem) return settingsProblem;
  if (!settings || !settings.machineType) return 'NO_MACHINE';
  if (!draft || !draft.root) return 'NO_ROOT';
  if (!draft.boards.length) return 'NO_BOARDS';
  if (jobs.ownList(settings.machineType) && !jobs.JOB_IDS.some(id => settings.jobs[id].on)) return 'NO_JOBS';
  if (jobs.problems(states || []).length) return 'JOB_FOLDERS';
  return null;
}

// The guided setup screen. draft: the draft, or setup.json's values once set up (done true). found: the boards under
// To Boards ([{ boardKey, boardName|null }]), rootOk: the PiRaiders folder checks out, paired: { keyId } or null.
function setupScreen({ settings, settingsProblem, states, draft, done, found, rootOk, paired, leaves = [], nowMs = null, setupProblem = null, platform = null }) {
  const d = draft || emptyDraft();
  const machineType = settingsProblem ? null : (settings && settings.machineType) || null;
  const jobsSc = tray.jobsScreen(settings, settingsProblem, states);
  const step1 = !!machineType && !!d.root && rootOk === true && d.boards.length > 0;
  const step2 = !!d.installationId && !!paired;
  const block = startBlock({ settings, settingsProblem, draft: d, states });
  return {
    done: !!done,
    machine: tray.machineName(machineType),
    settingsProblem: settingsProblem ? 'The courier’s settings couldn’t be read. Choose the machine again to start them afresh (the old file is kept aside).' : null,
    machines: MACHINES.map(m => ({ id: m.id, label: m.label, chosen: m.id === machineType })),
    root: d.root,
    rootProblem: d.root && rootOk !== true ? ROOT_WORDS.NOT_PIRAIDERS : null,
    driveHint: tray.DRIVE_WORDS.stream,
    driveNote: tray.driveNote(d.root, platform),
    boards: (found || []).map(f => ({ boardKey: f.boardKey, name: f.boardName || 'Playback system ' + f.boardKey + ' (its list can’t be read yet)', ticked: d.boards.includes(f.boardKey) })),
    boardsHint: jobs.ownList(machineType)
      ? 'Tick only this machine’s own name. If it isn’t here, press Pair… on its row in the Scheduler first (step 2 says where), then wait a minute for Google Drive:'
      : 'Tick the playback systems this machine serves (as its row in the Scheduler says):',
    missingBoards: d.boards.filter(b => !(found || []).some(f => f.boardKey === b)).length,
    paired: step2 ? { keyId: paired.keyId } : null,
    leaves: leafChoices(leaves, d.installationId, nowMs),
    setupProblem: setupProblem ? 'The courier’s record of this setup couldn’t be read. Go through the steps again; Start delivering keeps the old one aside.' : null,
    jobs: jobsSc.jobs.filter(j => j.on),
    steps: { 1: step1, 2: step2, 3: !!machineType && !jobs.problems(states || []).length },
    canStart: !done && !block,
    startProblem: done ? null : (block ? startWords(block) : null),
  };
}

// ---- the practice run ----

// "2.4 GB", "350 MB", "12 KB" (powers of 1024, as Windows shows sizes).
function sizeWords(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  if (i === 0) return v + (v === 1 ? ' byte' : ' bytes');
  return (v >= 100 ? Math.round(v) : Math.round(v * 10) / 10) + ' ' + units[i];
}
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

// items: one per entry of every list found, in list order:
//   { served, job, savedAs, size, state }  state: 'copy' | 'there' | 'restored' | 'game' | 'drive' | 'job_problem' |
//   'refused' | 'not_taken' | 'other_board' | 'outside' (in the Engine's part of the exchange, C-034)
// drives: [{ jobs: [job ids sharing one drive], freeBytes|null }]. folders: { job: folder } (his window only).
function practiceScreen({ settings, items, drives, folders, nowMs }) {
  const list = items || [];
  const by = st => list.filter(i => i.state === st);
  const copies = by('copy');
  const perJob = jobs.JOBS.map(j => {
    const mine = copies.filter(i => i.job === j.id);
    if (!mine.length) return null;
    const bytes = mine.reduce((a, i) => a + i.size, 0);
    const drive = (drives || []).find(d => d.jobs.includes(j.id));
    const driveBytes = drive ? copies.filter(i => drive.jobs.includes(i.job)).reduce((a, i) => a + i.size, 0) : bytes;
    const free = drive && Number.isSafeInteger(drive.freeBytes) ? drive.freeBytes : null;
    const after = free === null ? null : free - driveBytes;
    return {
      id: j.id, name: j.name, folder: (folders && folders[j.id]) || null,
      words: 'Would copy ' + plural(mine.length, 'file', 'files') + ', ' + sizeWords(bytes) + '.' +
        (after === null ? '' : after >= 0 ? ' Space after: ' + sizeWords(after) + '.' : ' Not enough space for all of it: ' + sizeWords(-after) + ' more is needed. The nearest games come first.'),
      short: after !== null && after < 0,
      files: mine.map(i => ({ name: i.savedAs, size: sizeWords(i.size) })),
    };
  }).filter(Boolean);
  const total = copies.reduce((a, i) => a + i.size, 0);
  const lines = [];
  lines.push(copies.length ? 'Would copy ' + plural(copies.length, 'file', 'files') + ', ' + sizeWords(total) + '.' : 'Nothing to copy right now.');
  const n = st => by(st).length;
  if (n('there')) lines.push('Already here: ' + plural(n('there'), 'file', 'files') + '.');
  if (n('restored')) lines.push('Kept as you restored: ' + plural(n('restored'), 'file', 'files') + '.');
  if (n('game')) lines.push('Waiting for a game to end: ' + plural(n('game'), 'file', 'files') + '.');
  if (n('drive')) lines.push('Waiting for Google Drive to finish bringing ' + plural(n('drive'), 'file', 'files') + ' to this computer.');
  if (n('job_problem')) lines.push('Waiting for a job’s folder: ' + plural(n('job_problem'), 'file', 'files') + '.');
  const skips = [];
  if (n('other_board')) skips.push(n('other_board') + ' (other playback systems)');
  if (n('not_taken')) skips.push(n('not_taken') + ' (no job on this machine takes them)');
  if (n('refused')) skips.push(n('refused') + (jobs.ownList(settings && settings.machineType) ? ' (two files with one name)' : ' (two files for one button)'));
  if (n('outside')) skips.push(n('outside') + ' (in a Drive folder the courier never opens)');
  if (skips.length) lines.push('Would skip ' + skips.join(', ') + '.');
  return {
    machine: tray.machineName(settings && settings.machineType),
    atMs: Number.isSafeInteger(nowMs) ? nowMs : null,
    lines,
    jobs: perJob,
    short: perJob.some(j => j.short),
    counts: { copy: copies.length, skip: n('other_board') + n('not_taken') + n('refused') + n('outside') },
    note: 'A practice run only looks: nothing was copied.',
  };
}

module.exports = {
  MACHINES, DRAFT_VERSION, MAX_BOARDS, MAX_FOUND, KEY_ID, UUID_V4,
  emptyDraft, checkDraft, pickBoards, pickLeaf, leafChoices, startBlock, setupScreen, practiceScreen, sizeWords,
  PAIR_WORDS, pairWords, ROOT_WORDS, START_WORDS, startWords,
};
