'use strict';
// Daktronics buttons (row C-008; docs/PLAN.md decisions M and N; docs/contract/board-list.md P2/P3/P7 and report-2.md
// button_map, D5). Pure: no file system, no clock (nowMs is passed in). The file work is src/machine/buttons.js and the
// pass (src/machine/pass.js).
//
// - The list carries each button's name and the exact file name it plays; the courier saves under that name
//   (jobs.savedName). A new button the Scheduler adds arrives with a suggestedFileName and no button: the pass copies
//   the file in first, so it is there when he makes the Daktronics button from his to-do (decision N: no spare buttons).
// - Pointer checks: each button's file (and each new button's suggested file) is in its job's folder, or not.
// - His edits on the machine (a button's name, the file it plays picked from the folder's real files, a button he
//   made) are kept as an overlay on the list, sent back as one button_map (the whole list as this machine has it),
//   and dropped edit by edit once a list confirms them (or, after 24 hours unconfirmed, the list wins).
//
// Button names are labels as he typed them in Daktronics: never used as a path, never logged (hard rule 3). They live
// only in the courier's own folder (buttons.json), his window and the button_map report.

const STATE_VERSION = 1;
const MAX_BUTTONS = 100;                 // report-2's buttonMap.buttons maxItems (D5)
const MAX_EDITS = 100;
const CONFIRM_WAIT_MS = 24 * 3600e3;     // an edit no list has confirmed after this: the list wins
const BUTTON_JOBS = Object.freeze(['hype_videos', 'game_night_stills']);
const BOARD_KEY_RE = /^BD[0-9]{4,8}$/;
const BUTTON_KEY_RE = /^BB[0-9]{4,8}$/;
const NEW_REF_RE = /^new-[1-9][0-9]{0,5}$/;

// board-list.schema.json $defs/buttonName and $defs/fileName, lengths in code points (as Ajv counts them).
const NAME_RE = /^[^\x00-\x1f\x7f ](?:[^\x00-\x1f\x7f]*[^\x00-\x1f\x7f ])?$/u;
const FILE_RE = /^(?!(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$))[^\\/:*?"<>|\x00-\x1f\x7f ][^\\/:*?"<>|\x00-\x1f\x7f]*$/iu;
const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const cps = s => [...s].length;
const goodName = n => typeof n === 'string' && !LONE.test(n) && cps(n) >= 1 && cps(n) <= 64 && NAME_RE.test(n);
const goodFile = n => typeof n === 'string' && !LONE.test(n) && cps(n) >= 1 && cps(n) <= 120 && FILE_RE.test(n) && !/[. ]$/.test(n);
const sameFile = (a, b) => a.toLowerCase() === b.toLowerCase();   // Windows compares names without case (L10)

// The buttons a list carries, one per buttonKey in list order (L10 refuses two different files on one button; the
// same file on two events is one button). jobOf(entry): the job on this machine that takes it, or null.
function listButtons(doc, jobOf) {
  const out = [], seen = new Set();
  for (const e of doc.files) {
    if (!e.button || seen.has(e.button.buttonKey)) continue;
    seen.add(e.button.buttonKey);
    out.push({ buttonKey: e.button.buttonKey, buttonName: e.button.buttonName, fileName: e.button.fileName, job: jobOf(e) });
  }
  return out;
}

// Decision N: files for a button not made yet (a still or video with a suggested name). One per saved name.
function toMake(doc, jobOf) {
  const out = [], seen = new Set();
  for (const e of doc.files) {
    if (e.button || !e.suggestedFileName || (e.kind !== 'video' && e.kind !== 'picture')) continue;
    const k = e.suggestedFileName.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ fileName: e.suggestedFileName, job: jobOf(e) });
  }
  return out;
}

// ---------- the saved state (buttons.json) ----------
// { stateVersion: 1, boards: { [boardKey]: { edits: [edit], unsent: bool, nextNew: n } } }
// edit: { ref: 'BB0003' | 'new-1', buttonName, fileName, job, atMs, known }. A 'new-' ref is a button he made on the
// machine (buttonKey null in the report); its `known` is the button keys the list had when he made it, so only a key
// the Scheduler gave it afterwards confirms it (a listed button's edit has known []). The whole file is checked as it
// loads (check): one malformed record refuses the file, which the machine side sets aside.
const MAX_BOARDS = 8;                    // report-2's courier.boards maxItems
const MAX_KNOWN = 2000;                  // a list's entries
const empty = () => ({ stateVersion: STATE_VERSION, boards: {} });
const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const nat = v => Number.isSafeInteger(v) && v >= 0;
const newNumber = ref => (NEW_REF_RE.test(ref) ? Number(ref.slice(4)) : 0);
function goodEdit(x, nextNew) {
  if (!isPlain(x) || Object.keys(x).sort().join() !== 'atMs,buttonName,fileName,job,known,ref') return false;
  if (typeof x.ref !== 'string' || !goodName(x.buttonName) || !goodFile(x.fileName) || !nat(x.atMs)) return false;
  if (!Array.isArray(x.known) || x.known.length > MAX_KNOWN || !x.known.every(k => typeof k === 'string' && BUTTON_KEY_RE.test(k))) return false;
  if (new Set(x.known).size !== x.known.length) return false;
  if (BUTTON_KEY_RE.test(x.ref)) return (x.job === null || BUTTON_JOBS.includes(x.job)) && x.known.length === 0;
  // A button he made: always a button job, and a number below the board's next one.
  return NEW_REF_RE.test(x.ref) && BUTTON_JOBS.includes(x.job) && newNumber(x.ref) < nextNew;
}
// Returns the state, or null when it isn't one.
function check(s) {
  if (!isPlain(s) || Object.keys(s).sort().join() !== 'boards,stateVersion' || s.stateVersion !== STATE_VERSION || !isPlain(s.boards)) return null;
  if (Object.keys(s.boards).length > MAX_BOARDS) return null;
  for (const [k, b] of Object.entries(s.boards)) {
    if (!BOARD_KEY_RE.test(k) || !isPlain(b) || Object.keys(b).sort().join() !== 'edits,nextNew,unsent') return null;
    if (!Number.isSafeInteger(b.nextNew) || b.nextNew < 1 || b.nextNew > 999999 || typeof b.unsent !== 'boolean') return null;
    if (!Array.isArray(b.edits) || b.edits.length > MAX_EDITS || !b.edits.every(e => goodEdit(e, b.nextNew))) return null;
    if (new Set(b.edits.map(e => e.ref)).size !== b.edits.length) return null;
  }
  return s;
}
const boardOf = (state, boardKey) => state.boards[boardKey] || { edits: [], unsent: false, nextNew: 1 };

// ---------- what the machine has: the list with his edits over it ----------
function mapOf(doc, board, jobOf) {
  const listed = listButtons(doc, jobOf);
  const byRef = new Map(board.edits.map(e => [e.ref, e]));
  const out = listed.map(b => {
    const e = byRef.get(b.buttonKey);
    return e ? { ref: b.buttonKey, buttonKey: b.buttonKey, buttonName: e.buttonName, fileName: e.fileName, job: b.job, edited: true }
      : { ref: b.buttonKey, ...b, edited: false };
  });
  const keys = new Set(listed.map(b => b.buttonKey));
  for (const e of board.edits) {
    if (keys.has(e.ref)) continue;
    // A button made on the machine, or one the list no longer carries that he edited: shown as he has it.
    out.push({ ref: e.ref, buttonKey: NEW_REF_RE.test(e.ref) ? null : e.ref, buttonName: e.buttonName, fileName: e.fileName, job: e.job, edited: true });
  }
  return out;
}

// The report's buttonMap (report-2.md D5): the whole list of buttons for the board as this machine has it.
function buttonMap(boardKey, doc, board, jobOf) {
  return { boardKey, buttons: mapOf(doc, board, jobOf).slice(0, MAX_BUTTONS).map(b => ({ buttonKey: b.buttonKey, buttonName: b.buttonName, fileName: b.fileName })) };
}

// Pointer checks. files: { [job]: [real file names] | null } (null: the folder can't be read, or the job is off or has
// no folder). Returns 'there' | 'missing' | 'unknown'.
function pointer(fileName, job, files) {
  const real = job && files ? files[job] : null;
  if (!Array.isArray(real)) return 'unknown';
  return real.some(n => sameFile(n, fileName)) ? 'there' : 'missing';
}

// What his window shows for one board: each button with its pointer check, the new buttons to make with theirs, and
// whether every edit is confirmed by the list ("synced").
function boardView(boardKey, doc, state, jobOf, files) {
  const board = boardOf(state, boardKey);
  const buttons = mapOf(doc, board, jobOf).map(b => ({ ...b, pointer: pointer(b.fileName, b.job, files) }));
  const make = toMake(doc, jobOf).map(m => ({ ...m, pointer: pointer(m.fileName, m.job, files) }));
  return { boardKey, listSequence: doc.listSequence, buttons, toMake: make, synced: board.edits.length === 0, unsent: board.unsent };
}
// Counts for the log (hard rule 3: counts only).
function missingCount(view) {
  return view.buttons.filter(b => b.pointer === 'missing').length + view.toMake.filter(m => m.pointer === 'missing').length;
}

// The board's button check (row C-025; report-3.md, contract 1.1, his decision J): exactly the buttons a button_map
// would carry now (the list's with his edits, and those he made; never a to-make file, decision N), how many point at
// a file not in their job's folder, how many could not be checked, and the keys of the missing ones that have a key,
// sorted, each once (a button he made with no key yet is in missingCount only, B2). Keys and counts only.
function buttonCheck(view) {
  const buttons = view.buttons.slice(0, MAX_BUTTONS);
  const missing = buttons.filter(b => b.pointer === 'missing');
  const keys = [...new Set(missing.map(b => b.buttonKey).filter(k => typeof k === 'string' && BUTTON_KEY_RE.test(k)))]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { boardKey: view.boardKey, buttonCount: buttons.length, missingCount: missing.length,
    uncheckedCount: buttons.filter(b => b.pointer === 'unknown').length, missing: keys };
}

// ---------- his edits ----------
// change: { op: 'rename', ref, buttonName } | { op: 'point', ref, fileName } | { op: 'add', buttonName, fileName, job }.
// files: the real file names in each job's folder now (a file he points a button at must be one of them; the name is
// kept as it is spelled on disk). Returns { ok: true, state, ref } or { ok: false, code }.
function edit(state, boardKey, doc, change, jobOf, files, nowMs) {
  if (!nat(nowMs)) throw new Error('bad time');
  if (!isPlain(change) || !doc || doc.boardKey !== boardKey) return { ok: false, code: 'BUTTON_BAD_CHANGE' };
  const board = boardOf(state, boardKey);
  const current = mapOf(doc, board, jobOf);
  const realName = (job, fileName) => {
    if (!goodFile(fileName)) return null;
    const real = job && files ? files[job] : null;
    if (!Array.isArray(real)) return null;
    const hit = real.find(n => sameFile(n, fileName));
    return hit && goodFile(hit) ? hit : null;
  };
  let next;
  if (change.op === 'rename' || change.op === 'point') {
    const b = current.find(x => x.ref === change.ref);
    if (!b) return { ok: false, code: 'BUTTON_NOT_FOUND' };
    let buttonName = b.buttonName, fileName = b.fileName;
    if (change.op === 'rename') {
      if (!goodName(change.buttonName)) return { ok: false, code: 'BUTTON_BAD_NAME' };
      buttonName = change.buttonName;
    } else {
      if (!b.job || !BUTTON_JOBS.includes(b.job)) return { ok: false, code: 'BUTTON_NO_JOB' };
      fileName = realName(b.job, change.fileName);
      if (!fileName) return { ok: false, code: 'BUTTON_FILE_NOT_THERE' };
    }
    next = { ref: b.ref, buttonName, fileName, job: b.job, atMs: nowMs, known: [] };
  } else if (change.op === 'add') {
    if (!goodName(change.buttonName)) return { ok: false, code: 'BUTTON_BAD_NAME' };
    if (!BUTTON_JOBS.includes(change.job)) return { ok: false, code: 'BUTTON_NO_JOB' };
    if (current.length >= MAX_BUTTONS) return { ok: false, code: 'BUTTON_TOO_MANY' };
    const fileName = realName(change.job, change.fileName);
    if (!fileName) return { ok: false, code: 'BUTTON_FILE_NOT_THERE' };
    if (board.nextNew >= 999999) return { ok: false, code: 'BUTTON_TOO_MANY' };
    const known = [...new Set(doc.files.filter(e => e.button).map(e => e.button.buttonKey))].slice(0, MAX_KNOWN);
    next = { ref: 'new-' + board.nextNew, buttonName: change.buttonName, fileName, job: change.job, atMs: nowMs, known };
  } else return { ok: false, code: 'BUTTON_BAD_CHANGE' };
  const edits = board.edits.filter(e => e.ref !== next.ref);
  if (edits.length >= MAX_EDITS) return { ok: false, code: 'BUTTON_TOO_MANY' };
  // An edit that puts a listed button back exactly as the list has it is no edit at all.
  const listed = listButtons(doc, jobOf).find(x => x.buttonKey === next.ref);
  const same = listed && listed.buttonName === next.buttonName && listed.fileName === next.fileName;
  const nb = { edits: same ? edits : [...edits, next], unsent: true, nextNew: change.op === 'add' ? board.nextNew + 1 : board.nextNew };
  return { ok: true, ref: next.ref, state: { stateVersion: STATE_VERSION, boards: { ...state.boards, [boardKey]: nb } } };
}

// A list applied (or the pass's look at it): each edit the list now carries is confirmed and dropped; an edit no list
// has confirmed for 24 hours gives way to the list (newest wins in the Scheduler). Boards no longer served are dropped.
// lists: { [boardKey]: doc }. Returns { state, confirmed, dropped, changed }.
function reconcile(state, lists, nowMs) {
  if (!nat(nowMs)) throw new Error('bad time');
  let confirmed = 0, dropped = 0, changed = false;
  const boards = {};
  for (const [k, b] of Object.entries(state.boards)) {
    const doc = lists[k];
    if (!doc) { dropped += b.edits.length; changed = true; continue; }
    const listed = listButtons(doc, () => null);
    // A listed button's edit: that key with that name and file. A button he made: a new key (not one the list had when
    // he made it, nor one another edit is about) with that name and file.
    const edited = new Set(b.edits.map(e => e.ref));
    const keyFits = (e, key) => (NEW_REF_RE.test(e.ref) ? !e.known.includes(key) && !edited.has(key) : key === e.ref);
    const carries = e => listed.some(x => keyFits(e, x.buttonKey) && x.buttonName === e.buttonName && sameFile(x.fileName, e.fileName));
    const edits = [];
    for (const e of b.edits) {
      if (carries(e)) { confirmed++; changed = true; } else if (nowMs - e.atMs >= CONFIRM_WAIT_MS) { dropped++; changed = true; } else edits.push(e);
    }
    // unsent stays until the map goes, even with no edit left (he put a button back after an earlier map was sent).
    if (edits.length || b.unsent || b.nextNew > 1) boards[k] = { edits, unsent: b.unsent, nextNew: b.nextNew };
    else if (b.edits.length) changed = true;
  }
  return { state: { stateVersion: STATE_VERSION, boards }, confirmed, dropped, changed };
}

// The report went: the board's map is no longer waiting to be sent.
function markSent(state, boardKey) {
  const b = state.boards[boardKey];
  if (!b || !b.unsent) return state;
  return { stateVersion: STATE_VERSION, boards: { ...state.boards, [boardKey]: { ...b, unsent: false } } };
}

module.exports = {
  STATE_VERSION, MAX_BUTTONS, CONFIRM_WAIT_MS, BUTTON_JOBS,
  goodName, goodFile, listButtons, toMake, empty, check, buttonMap, pointer, boardView, missingCount, buttonCheck, edit, reconcile, markSent,
};
