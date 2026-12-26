'use strict';
// What the courier last put in each job's folder (row C-022): `ondisk.json` in the courier's folder, one record per
// job and saved name: { job, savedName, fileKey, version, md5, source, year }. year: the school year of the last list that
// named it (null: not known). source (C-023): 'delivery' or 'restore', what
// put the file there; a record without one (older couriers) counts as a delivery. The delivery pass writes it after each delivery and a
// restore after each restore (src/machine/copy.js). It answers two questions, both checked against the file's real
// md5 so a stale record never answers:
//   - which list version a delivery replaces (deliver's `replacedVersion`, kept with the old file in Previous, so a
//     restore knows its version and src/core/restore.js restoreHolds can hold it);
//   - which version is really on the machine after a restore (the pass reports that one, not the list's).
// It is only ever a hint: a missing or damaged file answers "not known" (null) and is started again on the next write.
const path = require('path');
const { JOB_IDS } = require('../core/jobs.js');
const store = require('./store.js');

const FILE = 'ondisk.json';
const ONDISK_VERSION = 1;
const MAX_RECORDS = 2000;
const key = (job, savedName) => job + '/' + String(savedName).toLowerCase();   // Windows: names compare without case

const SOURCES = ['delivery', 'restore'];
const sourceOf = r => (r && r.source === 'restore' ? 'restore' : 'delivery');
const nat = v => Number.isSafeInteger(v) && v >= 0;
function check(v) {
  if (!v || typeof v !== 'object' || v.ondiskVersion !== ONDISK_VERSION || !Array.isArray(v.records) || v.records.length > MAX_RECORDS) return null;
  for (const r of v.records) {
    if (!r || typeof r !== 'object' || !JOB_IDS.includes(r.job) || typeof r.savedName !== 'string' || !r.savedName || r.savedName.length > 120 ||
      !(r.fileKey === null || typeof r.fileKey === 'string') || !(r.version === null || nat(r.version)) ||
      typeof r.md5 !== 'string' || !/^[0-9a-f]{32}$/.test(r.md5) || !(r.source === undefined || SOURCES.includes(r.source))) return null;
  }
  return v;
}
const empty = () => ({ ondiskVersion: ONDISK_VERSION, records: [] });

// For a change: a missing or damaged file is started again, but one that can't be read right now throws, so the records
// in it (what his restores put there, what Clear out old files may offer) are never written over.
async function loadForChange(courierDir) {
  let text;
  try { text = await store.read(path.join(courierDir, FILE)); } catch (e) { if (e && e.code === 'ENOENT') return empty(); throw e; }
  try { return check(JSON.parse(text)) || empty(); } catch { return empty(); }
}
async function loadOnDisk(courierDir) {
  try { return await loadForChange(courierDir); } catch { return empty(); }
}

// The record for this job and saved name when its md5 is the file's real md5, else null.
function onDiskFor(file, job, savedName, md5) {
  const r = file.records.find(x => key(x.job, x.savedName) === key(job, savedName));
  return r && r.md5 === md5 ? r : null;
}

async function save(courierDir, records) {
  const next = { ondiskVersion: ONDISK_VERSION, records: records.slice(-MAX_RECORDS) };
  if (!check(next)) throw new Error('ONDISK_INVALID');
  await store.write(path.join(courierDir, FILE), JSON.stringify(next, null, 2) + '\n');
}

// He cleared the file out (src/machine/cleanup.js).
async function forgetOnDisk(courierDir, job, savedName) {
  const file = await loadForChange(courierDir);
  await save(courierDir, file.records.filter(x => key(x.job, x.savedName) !== key(job, savedName)));
}

async function recordOnDisk(courierDir, rec) {
  const file = await loadForChange(courierDir);
  const k = key(rec.job, rec.savedName);
  const next = { job: rec.job, savedName: rec.savedName, fileKey: rec.fileKey === undefined ? null : rec.fileKey,
    version: rec.version === undefined ? null : rec.version, md5: rec.md5, source: sourceOf(rec), year: rec.year === undefined ? null : rec.year };
  // A pass records every file it finds already in place: nothing is written while nothing changed.
  const was = file.records.find(x => key(x.job, x.savedName) === k);
  if (was && Object.keys(next).every(f => was[f] === next[f])) return;
  await save(courierDir, file.records.filter(x => key(x.job, x.savedName) !== k).concat([next]));
}

module.exports = { loadOnDisk, onDiskFor, recordOnDisk, forgetOnDisk, sourceOf, FILE };
