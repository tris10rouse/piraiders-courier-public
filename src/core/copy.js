'use strict';
// The safe copy's decisions (hard rule 2, row C-005): how much room a copy needs, the names it uses in the
// destination folder, where an old version is kept in the courier's Previous folder, and when a kept version may go.
// Pure: no file system, no clock (nowMs is passed in). The file work is src/machine/copy.js.

const { JOB_IDS } = require('./jobs.js');

const TEMP_SUFFIX = '.courier-new';   // the new copy, beside the real file, until it is checked
const OLD_SUFFIX = '.courier-old';    // the old file, for the moment between the two renames of a swap
const INDEX_VERSION = 1;
const INDEX_MAX_RECORDS = 5000;

// board-list.md / report-2.md D4: each file plus 10%, plus the old version when Previous is on the same drive
// (the old file is kept, so the drive must hold both).
function neededBytes(size, previousBytesOnSameDrive = 0) {
  if (!Number.isSafeInteger(size) || size < 0) throw new Error('bad size');
  if (!Number.isSafeInteger(previousBytesOnSameDrive) || previousBytesOnSameDrive < 0) throw new Error('bad size');
  return size + Math.ceil(size / 10) + previousBytesOnSameDrive;
}

// D4: what a job's folder needs for everything waiting for it.
const jobNeededBytes = items => items.reduce((n, i) => n + neededBytes(i.size, i.previousBytesOnSameDrive || 0), 0);

const hasRoom = (needed, free) => Number.isSafeInteger(free) && free >= needed;

const tempName = saved => saved + TEMP_SUFFIX;
const oldName = saved => saved + OLD_SUFFIX;

// Previous/<job>/<YYYY-MM-DD>/: the day the old version was kept (UTC date of nowMs).
function previousDay(nowMs) {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new Error('bad time');
  return new Date(nowMs).toISOString().slice(0, 10);
}

// A free name in that day's folder: the saved name, else "<base> (2)<ext>", "(3)", ... (case-insensitive, Windows).
function previousName(saved, takenNames) {
  const taken = new Set([...takenNames].map(n => n.toLowerCase()));
  if (!taken.has(saved.toLowerCase())) return saved;
  const dot = saved.lastIndexOf('.');
  const base = dot > 0 ? saved.slice(0, dot) : saved, ext = dot > 0 ? saved.slice(dot) : '';
  for (let n = 2; ; n++) {
    const c = `${base} (${n})${ext}`;
    if (!taken.has(c.toLowerCase())) return c;
  }
}

const emptyIndex = () => ({ indexVersion: INDEX_VERSION, schoolYear: null, nextId: 1, records: [] });

// A kept version's place under Previous: "<job>/<YYYY-MM-DD>/<name>", nothing else (so a damaged index can never
// point a delete outside the courier's own folder).
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const BAD_NAME_RE = /[\\/:*?"<>|\u0000-\u001f\u007f]/;
function goodRel(rel) {
  if (typeof rel !== 'string') return false;
  const parts = rel.split('/');
  return parts.length === 3 && JOB_IDS.includes(parts[0]) && DAY_RE.test(parts[1]) &&
    parts[2].length >= 1 && parts[2].length <= 200 && !BAD_NAME_RE.test(parts[2]) && parts[2] !== '.' && parts[2] !== '..' &&
    !/[. ]$/.test(parts[2]) && !/^ /.test(parts[2]);
}

const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const nat = v => Number.isSafeInteger(v) && v >= 0;
const hex = (v, n) => typeof v === 'string' && new RegExp(`^[0-9a-f]{${n}}$`).test(v);
const RECORD_KEYS = 'clearAfterMs,fileKey,id,job,keptAtMs,md5,rel,savedName,sha256,size,version';

function checkRecord(r) {
  return isPlain(r) && Object.keys(r).sort().join() === RECORD_KEYS && nat(r.id) && JOB_IDS.includes(r.job) &&
    goodRel(r.rel) && r.rel.split('/')[0] === r.job && typeof r.savedName === 'string' && r.savedName.length >= 1 &&
    r.savedName.length <= 200 && !BAD_NAME_RE.test(r.savedName) &&
    (r.fileKey === null || (typeof r.fileKey === 'string' && /^[A-Z]{2}\d{4,8}(-[A-Z0-9]{1,8})?$/.test(r.fileKey))) &&
    (r.version === null || nat(r.version)) && nat(r.size) && hex(r.md5, 32) && (r.sha256 === null || hex(r.sha256, 64)) &&
    nat(r.keptAtMs) && (r.clearAfterMs === null || nat(r.clearAfterMs));
}

// The Previous index, checked whole; anything off is null (the caller then keeps the files and starts no deletes).
function checkIndex(v) {
  if (!isPlain(v) || Object.keys(v).sort().join() !== 'indexVersion,nextId,records,schoolYear') return null;
  if (v.indexVersion !== INDEX_VERSION || !nat(v.nextId) || !Array.isArray(v.records) || v.records.length > INDEX_MAX_RECORDS) return null;
  if (v.schoolYear !== null && !(typeof v.schoolYear === 'string' && /^\d{4}-\d{4}$/.test(v.schoolYear))) return null;
  const ids = new Set(), rels = new Set();
  for (const r of v.records) {
    if (!checkRecord(r) || ids.has(r.id) || rels.has(r.rel.toLowerCase()) || r.id >= v.nextId) return null;
    ids.add(r.id); rels.add(r.rel.toLowerCase());
  }
  return v;
}

const ms = iso => { const t = Date.parse(iso); return Number.isFinite(t) ? t : null; };

// "Previous files stay until the next event using that file has ended" (row C-005). A list names the events that use a
// file in its `eventKeys` (contract draft 0.3), each one of the list's windows. For each kept version not yet dated:
// the first of its file's windows that ends after it was kept is that next event, and its end is when the kept version
// may go. Returns a new index (records it can't date yet are unchanged).
function datePrevious(index, list) {
  const endOf = new Map((list.windows || []).map(w => [w.eventKey, ms(w.end)]));
  const ends = new Map((list.files || []).map(f => [f.fileKey,
    (Array.isArray(f.eventKeys) ? f.eventKeys : []).map(k => endOf.get(k)).filter(e => e !== null && e !== undefined).sort((x, y) => x - y)]));
  const records = index.records.map(r => {
    if (r.clearAfterMs !== null || r.fileKey === null || !ends.has(r.fileKey)) return r;
    const end = ends.get(r.fileKey).find(e => e > r.keptAtMs);
    return end === undefined ? r : { ...r, clearAfterMs: end };
  });
  return { ...index, records };
}

// A kept version whose file no list names any more has no next event to wait for: it stays UNLISTED_DAYS, then goes.
// docs: every list this machine serves (the caller has them all). Records already dated keep their date.
const UNLISTED_DAYS = 30;
function dateUnlisted(index, docs, nowMs) {
  const listed = new Set(docs.flatMap(d => (d.files || []).map(f => f.fileKey)));
  const records = index.records.map(r => (r.clearAfterMs !== null || r.fileKey === null || listed.has(r.fileKey) ? r
    : { ...r, clearAfterMs: nowMs + UNLISTED_DAYS * 24 * 60 * 60 * 1000 }));
  return { ...index, records };
}

// A school year as board-list.md writes it ("2026-2027"); anything else (missing, null, malformed) is no year at all.
const YEAR_RE = /^\d{4}-\d{4}$/;
const goodSchoolYear = y => typeof y === 'string' && YEAR_RE.test(y);
// Is `y` a school year after `than`? Same fixed shape, so the text order is the year order.
const laterYear = (y, than) => goodSchoolYear(y) && goodSchoolYear(than) && y > than;

// The year the index records after a list: the list's, when it is a good year and the first seen or a later one;
// otherwise the index keeps its own (a bad or older list never moves it, row C-017).
function nextSchoolYear(indexYear, listYear) {
  if (!goodSchoolYear(listYear)) return indexYear;
  if (indexYear === null || laterYear(listYear, indexYear)) return listYear;
  return indexYear;
}

// What to clear now. Decision H: a list with a later school year clears every kept version (the first list ever
// seen only records its year; a missing, malformed or earlier year clears nothing, row C-017). Otherwise the kept
// versions whose event has ended.
function previousToClear(index, schoolYear, nowMs) {
  if (index.schoolYear !== null && laterYear(schoolYear, index.schoolYear)) return { all: true, records: index.records.slice() };
  return { all: false, records: index.records.filter(r => r.clearAfterMs !== null && nowMs >= r.clearAfterMs) };
}

// A saved name the courier will write: a bare Windows file name (board-list.schema.json's fileName), never a path.
// No separators, no drive or UNC prefix (":" and "\" are refused), no "." or "..", no leading space, no trailing
// dot or space, no reserved device name (CON, PRN, AUX, NUL, COM1-9, LPT1-9, with or without an extension),
// 1 to 120 characters (row C-017). Never a name ending in the courier's own TEMP_SUFFIX or OLD_SUFFIX, in any case
// (Windows ignores case): recover() would take such a file for another file's unfinished copy and delete or move it,
// even while a game holds it (row C-028).
const NAME_MAX = 120;
const DEVICE_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const courierName = n => { const l = n.toLowerCase(); return l.endsWith(TEMP_SUFFIX) || l.endsWith(OLD_SUFFIX); };
function safeName(n) {
  return typeof n === 'string' && n.length >= 1 && n.length <= NAME_MAX && !BAD_NAME_RE.test(n) &&
    !/^ /.test(n) && !/[. ]$/.test(n) && !DEVICE_RE.test(n) && !courierName(n);
}

module.exports = {
  TEMP_SUFFIX, OLD_SUFFIX, INDEX_VERSION,
  neededBytes, jobNeededBytes, hasRoom, tempName, oldName, previousDay, previousName,
  emptyIndex, checkIndex, goodRel, datePrevious, dateUnlisted, UNLISTED_DAYS, previousToClear, goodSchoolYear, nextSchoolYear, safeName,
};
