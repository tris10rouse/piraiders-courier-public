'use strict';
// What the courier last put in each job's folder (row C-022): `ondisk.json` in the courier's folder, one record per
// job and saved name: { job, savedName, fileKey, version, md5, source }. source (C-023): 'delivery' or 'restore', what
// put the file there; a record without one (older couriers) counts as a delivery. The delivery pass writes it after each delivery and a
// restore after each restore (src/machine/copy.js). It answers two questions, both checked against the file's real
// md5 so a stale record never answers:
//   - which list version a delivery replaces (deliver's `replacedVersion`, kept with the old file in Previous, so a
//     restore knows its version and src/core/restore.js restoreHolds can hold it);
//   - which version is really on the machine after a restore (the pass reports that one, not the list's).
// It is only ever a hint: a missing or damaged file answers "not known" (null) and is started again on the next write.
const fs = require('fs'), fsp = fs.promises, path = require('path');
const { JOB_IDS } = require('../core/jobs.js');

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

async function loadOnDisk(courierDir) {
  try { return check(JSON.parse(await fsp.readFile(path.join(courierDir, FILE), 'utf8'))) || empty(); } catch { return empty(); }
}

// The record for this job and saved name when its md5 is the file's real md5, else null.
function onDiskFor(file, job, savedName, md5) {
  const r = file.records.find(x => key(x.job, x.savedName) === key(job, savedName));
  return r && r.md5 === md5 ? r : null;
}

async function save(courierDir, records) {
  const next = { ondiskVersion: ONDISK_VERSION, records: records.slice(-MAX_RECORDS) };
  if (!check(next)) throw new Error('ONDISK_INVALID');
  await fsp.mkdir(courierDir, { recursive: true });
  const tmp = path.join(courierDir, FILE + '.tmp');
  await fsp.writeFile(tmp, JSON.stringify(next, null, 2) + '\n');
  await fsp.rename(tmp, path.join(courierDir, FILE));
}

// He cleared the file out (src/machine/cleanup.js).
async function forgetOnDisk(courierDir, job, savedName) {
  const file = await loadOnDisk(courierDir);
  await save(courierDir, file.records.filter(x => key(x.job, x.savedName) !== key(job, savedName)));
}

async function recordOnDisk(courierDir, rec) {
  const file = await loadOnDisk(courierDir);
  const k = key(rec.job, rec.savedName);
  const records = file.records.filter(x => key(x.job, x.savedName) !== k);
  records.push({ job: rec.job, savedName: rec.savedName, fileKey: rec.fileKey === undefined ? null : rec.fileKey,
    version: rec.version === undefined ? null : rec.version, md5: rec.md5, source: sourceOf(rec) });
  await save(courierDir, records);
}

module.exports = { loadOnDisk, onDiskFor, recordOnDisk, forgetOnDisk, sourceOf, FILE };
