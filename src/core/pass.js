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

module.exports = { beforeRead, afterRead, noSpaceTotals, heartbeat, listLogCode, troubleNow, TROUBLE_AFTER_MS, MAX_WAITING };
