'use strict';
// The delivery pass's decisions (row C-022): for each entry of each applied board list, what the pass does with it.
// Pure: no file system, no clock (nowMs is passed in). The file work is src/machine/pass.js.
//
// The order (hard rules 1-3 in every path):
//   1. refused by L10 (in its list, or across the boards this machine serves): SEVERAL_FILES, job null, never copied;
//   2. no job on this machine takes it: NOT_TAKEN, job null;
//   3. its job has no folder: waits on the job problem (the heartbeat says NO_FOLDER); a folder missing or not
//      writable: that code (nothing is written into a folder the job check refused, a network folder included);
//   4. he restored an older version and the list still carries the same version (src/core/restore.js
//      restoreHolds): the restored file stays, and the pass reports what is really there;
//   5. its file in Drive for desktop: waiting while it syncs, failed (FOLDER_MISSING, SYNC_TIMEOUT) as C-003 says;
//   6. held for a game (src/core/hold.js) unless Send now lifted it: waits;
//   7. otherwise delivered by the safe copy (src/machine/copy.js deliver, never over an open file).
const { holdState } = require('./hold.js');
const { restoreHolds } = require('./restore.js');
const { JOB_IDS } = require('./jobs.js');

const MAX_WAITING = 2000;   // report-2's waitingCount maximum

// Steps 1-4, before the entry's file is looked at. ctx: { refused, job, jobState, restored } (restored: the record
// for this job and saved name, or null). Returns { action: 'fail', code, job } | { action: 'wait' } |
// { action: 'keep_restored' } | { action: 'read' }.
function beforeRead(ctx, entry) {
  if (ctx.refused) return { action: 'fail', code: 'SEVERAL_FILES', job: null };
  if (!ctx.job) return { action: 'fail', code: 'NOT_TAKEN', job: null };
  if (ctx.jobState === 'NO_FOLDER') return { action: 'wait' };
  if (ctx.jobState === 'FOLDER_MISSING' || ctx.jobState === 'FOLDER_NOT_WRITABLE') return { action: 'fail', code: ctx.jobState, job: ctx.job };
  if (ctx.jobState !== 'ok') return { action: 'wait' };
  if (ctx.restored && restoreHolds(ctx.restored, entry)) return { action: 'keep_restored' };
  return { action: 'read' };
}

// Steps 5-7. read: checkEntries' { status, code, send } for the entry; list: its applied board list.
// Returns { action: 'fail', code, send } | { action: 'wait', held } | { action: 'deliver', sendNow }.
function afterRead(read, list, entry, nowMs) {
  if (!read || read.status === 'waiting') return { action: 'wait', held: false };
  if (read.status === 'failed') return { action: 'fail', code: read.code, send: read.send === true };
  const h = holdState(list, entry, nowMs);
  if (h.held) return { action: 'wait', held: true };
  return { action: 'deliver', sendNow: h.sendNow };
}

// The order files are looked at and copied in: his Send now, then the soonest game that uses the file, then files no
// game here uses; a file a game holds now comes last (it can only be got ready). Smaller first among equals.
function orderOf(list, entry, nowMs) {
  const h = holdState(list, entry, nowMs);
  return [h.sendNow ? 0 : h.held ? 2 : 1, nextUseMs(list, entry, nowMs), entry.size];
}
const byOrder = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; return 0; };

// The start of the first game on the list that uses the file and isn't over (one on now: its start), or Infinity.
function nextUseMs(list, entry, nowMs) {
  const starts = list.windows.filter(w => entry.eventKeys.includes(w.eventKey) && Date.parse(w.end) > nowMs).map(w => Date.parse(w.start));
  return starts.length ? Math.min(...starts) : Infinity;
}

// The whole season (docs/contract/season-list.md): a game's file that no listed game needs in the next WEEK_MS. A list names
// 50 games at most, so on a full list a game's own file (EF…) with none is for a game later still. uses: every use of the one saved file.
// Such a file never goes in while a game is on, and only while the drive keeps KEEP_FREE_BYTES free after it, so a
// season's media never fills the drive the machine records to, nor takes the room the next games need.
const WEEK_MS = 7 * 24 * 60 * 60 * 1000, KEEP_FREE_BYTES = 20 * 1000 * 1000 * 1000, MAX_GAMES = 50;
function forLater(uses, nowMs) {
  return uses.every(u => {
    if (u.entry.sendNow) return false;
    const next = nextUseMs(u.list, u.entry, nowMs);
    return next === Infinity ? u.list.windows.length >= MAX_GAMES && /^EF/.test(u.entry.fileKey) && u.entry.eventKeys.length === 0 : next > nowMs + WEEK_MS;
  });
}

// Quiet during games: while a game is on at any playback system this machine serves, a big file (over BIG_BYTES) that no
// game needs in the next NEED_SOON_MS waits, unread, so nothing heavy runs beside the show; so does every file for
// later in the season, whatever its size. His Send now goes ahead.
// lists: every applied list; uses: [{ list, entry }], every use of the one saved file.
// Returns when to look again (the first of the games on now to end), or null when it needn't wait.
const BIG_BYTES = 50 * 1000 * 1000, NEED_SOON_MS = 12 * 60 * 60 * 1000;
function quietUntil(lists, uses, nowMs) {
  if (!uses.some(u => u.entry.size > BIG_BYTES) && !forLater(uses, nowMs)) return null;
  const ends = lists.flatMap(l => l.windows).filter(w => Date.parse(w.start) <= nowMs && nowMs < Date.parse(w.end)).map(w => Date.parse(w.end));
  if (!ends.length) return null;
  for (const u of uses) {
    if (nextUseMs(u.list, u.entry, nowMs) <= nowMs + NEED_SOON_MS) return null;
    const pressed = u.entry.sendNow ? Date.parse(u.entry.sendNow) : NaN;
    if (pressed > nowMs - NEED_SOON_MS) return null;
  }
  return Math.min(...ends);
}

// D4: per job, everything that waits for room (each file's neededBytes from the copy), and the free space the copy
// last saw. outcomes: [{ job, neededBytes, freeBytes }]. Returns { [job]: { neededBytes, freeBytes } }.
function noSpaceTotals(outcomes) {
  const out = {};
  for (const o of outcomes) {
    const t = out[o.job] || { neededBytes: 0, freeBytes: o.freeBytes };
    out[o.job] = { neededBytes: t.neededBytes + o.neededBytes, freeBytes: o.freeBytes };
  }
  return out;
}

// The courier_heartbeat state (D6): each served board with the listSequence applied (null before its first list), and
// every job with its state, the entries waiting for it and its folder's free space (null when not known).
function heartbeat({ boards, applied, states, waiting, free, paused = false }) {
  return {
    paused,
    boards: boards.map(b => ({ boardKey: b, listSequence: applied[b] ? applied[b].doc.listSequence : null })),
    jobs: JOB_IDS.map(job => {
      const s = states.find(x => x.job === job);
      const f = free[job];
      return { job, state: s ? s.state : 'off', waitingCount: Math.min(waiting[job] || 0, MAX_WAITING),
        folderFreeBytes: Number.isSafeInteger(f) && f >= 0 ? f : null };
    }),
  };
}

// What keeps files from arriving, for the tray's dot. A job's own folder is the job check's (tray.js); this is the rest:
//   driveGone  Google Drive's PiRaiders folder isn't there: DRIVE_GONE, alone (everything else follows from it)
//   badLists   [boardKey] whose list could not be read: LIST_UNREAD once it has lasted TROUBLE_AFTER_MS
//   fails      [{ job, fileKey, version, code }] this pass; an open file (FILE_IN_USE) is ordinary for a while, so it counts
//              only once it has lasted TROUBLE_AFTER_MS, every other code at once
//   since      what the last pass returned: { [key]: first seen }. A thing that is no longer wrong drops out.
// Returns { trouble: { code, job, count } or null, since }: the first thing wrong and how many there are.
const TROUBLE_AFTER_MS = 15 * 60 * 1000;
const JOB_FOLDER_CODES = ['FOLDER_MISSING', 'FOLDER_NOT_WRITABLE'];
function troubleNow({ driveGone = false, badLists = [], fails = [], since = {}, nowMs }) {
  if (driveGone) return { trouble: { code: 'DRIVE_GONE', job: null, count: 1 }, since };
  const next = {}, found = [];
  const seen = (key, slow, item) => {
    next[key] = Object.prototype.hasOwnProperty.call(since, key) ? since[key] : nowMs;
    if (!slow || nowMs - next[key] >= TROUBLE_AFTER_MS) found.push(item);
  };
  for (const b of badLists) seen('list/' + b, true, { code: 'LIST_UNREAD', job: null });
  for (const f of fails) {
    if (!JOB_FOLDER_CODES.includes(f.code)) seen([f.job, f.fileKey, f.version, f.code].join('/'), f.code === 'FILE_IN_USE', { code: f.code, job: f.job });
  }
  return { trouble: found.length ? { ...found[0], count: found.length } : null, since: next };
}

// A list that was not applied, as a log code (hard rule 3: codes and counts only).
function listLogCode(result) {
  return result.startsWith('LIST_') || result === 'NO_LIST' || result === 'DRIVE_FOLDER_INVALID' ? result : 'LIST_' + result;
}

module.exports = { beforeRead, afterRead, noSpaceTotals, heartbeat, listLogCode, troubleNow, orderOf, byOrder, quietUntil, forLater, BIG_BYTES, KEEP_FREE_BYTES, TROUBLE_AFTER_MS, MAX_WAITING };
