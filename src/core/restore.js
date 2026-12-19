'use strict';
// After Restore a previous version… (row C-018; PLAN decision 6: "a Restore previous shortcut puts it back"): a restore
// sticks until the Scheduler publishes a newer version of that file. The courier keeps one "restored" record per job
// and saved name, saying which list version of the file was current when he restored. The delivery pass (C-022) asks
// `restoreHolds` before replacing that file and reports what is really on the machine (the restored version).
// Pure: the lists, the settings and nowMs are passed in.
const jobs = require('./jobs.js');

const RESTORED_VERSION = 1;
const MAX_RECORDS = 2000;
const key = (job, savedName) => job + '/' + String(savedName).toLowerCase();   // Windows: names compare without case

const ms = iso => { const t = Date.parse(iso); return Number.isFinite(t) ? t : null; };

// The entry of the last applied lists that this job saves under `savedName`: { fileKey, version, boards } with the
// highest version any of those lists carries, or null when no list carries it.
function listEntry(lists, settings, job, savedName) {
  let best = null;
  const want = String(savedName).toLowerCase();
  for (const l of lists || []) {
    for (const e of (l && l.files) || []) {
      const name = jobs.savedName(e);
      if (!name || name.toLowerCase() !== want || jobs.jobFor(e, settings) !== job) continue;
      if (!best || e.version > best.version) best = { fileKey: e.fileKey, version: e.version, boards: [] };
      if (e.version === best.version && !best.boards.includes(l.boardKey)) best.boards.push(l.boardKey);
    }
  }
  return best;
}

// Is a game on now at any of `boards` (null: any board this machine serves)? A window covers [start, end).
function gameOn(lists, boards, nowMs) {
  return (lists || []).some(l => l && (!boards || boards.includes(l.boardKey)) &&
    (l.windows || []).some(w => { const s = ms(w.start), e = ms(w.end); return s !== null && e !== null && s <= nowMs && nowMs < e; }));
}

// The record kept when a restore succeeds. version: the restored file's own list version (null when unknown);
// listVersion: the version the lists carried for that file at that moment (null: no list carried it).
function restoredRecord({ job, savedName, fileKey, version, entry, nowMs }) {
  return {
    job, savedName,
    fileKey: entry ? entry.fileKey : (fileKey === undefined ? null : fileKey),
    version: version === undefined ? null : version,
    listVersion: entry ? entry.version : null,
    restoredAtMs: nowMs,
  };
}

// Does the restore still stand against this list entry? Yes while the list carries the same version (or an older
// one) as when he restored; a newer version is delivered normally (and the record then goes). With no list version
// known at the time, only a version above the restored file's own counts as newer; with neither known, it can't
// tell, so the list wins.
function restoreHolds(rec, entry) {
  if (!rec) return false;
  if (!entry) return true;
  if (rec.listVersion !== null) return entry.version <= rec.listVersion;
  if (rec.version !== null) return entry.version <= rec.version;
  return false;
}

const emptyRestored = () => ({ restoredVersion: RESTORED_VERSION, records: [] });
const nat = v => Number.isSafeInteger(v) && v >= 0;
const natOrNull = v => v === null || nat(v);
function checkRestored(v) {
  if (!v || typeof v !== 'object' || v.restoredVersion !== RESTORED_VERSION || !Array.isArray(v.records) || v.records.length > MAX_RECORDS) return null;
  for (const r of v.records) {
    if (!r || typeof r !== 'object' || !jobs.JOB_IDS.includes(r.job) || typeof r.savedName !== 'string' || !r.savedName ||
      r.savedName.length > 120 || !(r.fileKey === null || typeof r.fileKey === 'string') || !natOrNull(r.version) ||
      !natOrNull(r.listVersion) || !nat(r.restoredAtMs)) return null;
  }
  return v;
}

// The file with `rec` in place of any earlier record for the same job and saved name.
function withRestored(file, rec) {
  const k = key(rec.job, rec.savedName);
  return { ...file, records: [...file.records.filter(r => key(r.job, r.savedName) !== k), rec] };
}
const findRestored = (file, job, savedName) => (file.records || []).find(r => key(r.job, r.savedName) === key(job, savedName)) || null;
// The file without the record for that job and saved name: a newer version was delivered, so the restore is over (C-022).
function withoutRestored(file, job, savedName) {
  const k = key(job, savedName);
  return { ...file, records: file.records.filter(r => key(r.job, r.savedName) !== k) };
}

// "Keep the files as they are now and carry on" (row C-023), pressed while restored.json is damaged: every restored
// file whose copy on the machine is not the list's current version gets a restore record, so no restore is undone; a
// newer version is then delivered as usual. onDisk: [{ job, savedName, md5, version }] for the files a restore put in
// the job folders (the caller picks them from ondisk.json's source, whatever the job's state; version: the record's,
// kept only when its fileKey is the list's). Entries are matched to every job that takes them, switched on or not. Returns the records (restoredRecord's shape, listVersion = the list's current version).
function rebuildRestored({ lists, settings, onDisk, nowMs }) {
  const best = new Map();
  for (const l of lists || []) {
    for (const e of (l && l.files) || []) {
      // Every job that takes the entry, switched on or not (his restore in a job switched off today still stands).
      const name = jobs.savedName(e);
      if (!name) continue;
      for (const j of jobs.JOBS) {
        if (!j.takes(e)) continue;
        const k = key(j.id, name), b = best.get(k);
        if (!b || e.version > b.e.version) best.set(k, { job: j.id, name, e });
      }
    }
  }
  const out = [];
  for (const { job, name, e } of best.values()) {
    const d = (onDisk || []).find(x => key(x.job, x.savedName) === key(job, name));
    if (!d || d.md5 === e.md5) continue;
    const version = natOrNull(d.version) && (d.fileKey === undefined || d.fileKey === null || d.fileKey === e.fileKey) ? d.version : null;
    out.push({ job, savedName: d.savedName, fileKey: e.fileKey, version, listVersion: e.version, restoredAtMs: nowMs });
  }
  return out;
}

module.exports = { listEntry, gameOn, restoredRecord, restoreHolds, emptyRestored, checkRestored, withRestored, withoutRestored, findRestored, rebuildRestored, RESTORED_VERSION };
