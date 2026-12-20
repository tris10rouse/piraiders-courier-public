'use strict';
// Reading a board list (docs/contract/board-list.md, 1.0 frozen; row C-003): the reading rules L1-L8 and L10 on the
// list's bytes, and the sync decisions of L9/L11 for each entry (waiting while Drive for desktop syncs, ready, or
// failed). Pure: no file system, no clock (nowMs is passed in). The schema check is passed in as `valid(doc)` (the
// machine side compiles board-list.schema.json with the vendored Ajv); the file work is src/machine/boardlist.js.

const { savedName } = require('./jobs.js');

const CONTRACT = 'piraiders-board-list/1';
const MAX_LIST_BYTES = 1048576;
const MAX_DEPTH = 32;
const SYNC_TIMEOUT_MS = 15 * 60e3;    // L11: 15 minutes from first sight
const LOG_AFTER_MS = 10 * 60e3;       // L4: a broken list is logged only 10 minutes after its bytes were first seen
const BOARD_KEY_RE = /^BD[0-9]{4,8}$/;

// ---------- L1: the bytes ----------
// UTF-8 without BOM, at most 1,048,576 bytes, no duplicate key, integers only and only safe ones, no lone surrogate,
// depth at most 32 (the top value 0, each value inside an object or array one more, as the Engine's bounded JSON
// counts it). Returns the value (which may be null), or undefined for UNREADABLE. Written to the contract's L1 rather than reusing the Engine's
// exchange-json.cjs, which also refuses negative integers and accepts "1.0": those must be SCHEMA_INVALID and
// UNREADABLE here.
function parseList(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_LIST_BYTES) return undefined;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return undefined;
  let s;
  try { s = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return undefined; }
  let i = 0;
  const bad = () => { throw new Error('UNREADABLE'); };
  const ws = () => { while (i < s.length && (s[i] === ' ' || s[i] === '\t' || s[i] === '\n' || s[i] === '\r')) i++; };
  const STR = /"(?:[^"\\\u0000-\u001f]|\\["\\/bfnrt]|\\u[0-9a-fA-F]{4})*"/y;
  const NUM = /-?(?:0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/y;
  const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
  function str() {
    STR.lastIndex = i;
    const m = STR.exec(s);
    if (!m) bad();
    i = STR.lastIndex;
    const out = JSON.parse(m[0]);
    if (LONE.test(out)) bad();
    return out;
  }
  function value(depth) {
    if (depth > MAX_DEPTH) bad();
    ws();
    const c = s[i];
    if (c === '{') {
      i++; ws();
      const o = {}, seen = new Set();
      if (s[i] === '}') { i++; return o; }
      for (;;) {
        ws(); if (s[i] !== '"') bad();
        const k = str(); if (seen.has(k)) bad(); seen.add(k);
        ws(); if (s[i++] !== ':') bad();
        Object.defineProperty(o, k, { value: value(depth + 1), enumerable: true, writable: true, configurable: true });
        ws();
        if (s[i] === ',') { i++; continue; }
        if (s[i] === '}') { i++; return o; }
        bad();
      }
    }
    if (c === '[') {
      i++; ws();
      const a = [];
      if (s[i] === ']') { i++; return a; }
      for (;;) {
        a.push(value(depth + 1)); ws();
        if (s[i] === ',') { i++; continue; }
        if (s[i] === ']') { i++; return a; }
        bad();
      }
    }
    if (c === '"') return str();
    NUM.lastIndex = i;
    const m = NUM.exec(s);
    if (m) {
      if (m[1] || m[2]) bad();                       // a non-integer number
      const n = Number(m[0]);
      if (!Number.isSafeInteger(n)) bad();
      i = NUM.lastIndex;
      return n;
    }
    for (const [w, v] of [['true', true], ['false', false], ['null', null]]) if (s.startsWith(w, i)) { i += w.length; return v; }
    return bad();
  }
  try {
    const v = value(0); ws();
    return i === s.length ? v : undefined;
  } catch { return undefined; }
}

// ---------- L2-L8, L10: the list ----------
const ms = iso => Date.parse(iso);

// prior: the last list applied for this board, { bytes, listSequence, schoolYear }, or null.
// Returns { result } for a refused or ignored list (the courier keeps the last applied one), or { result: 'applied',
// doc, clearsPrevious, entries } where entries maps each fileKey to { savedAs } or { refused: 'SEVERAL_FILES' }.
function readList(bytes, folder, prior, valid) {
  const doc = parseList(bytes);
  if (doc === undefined) return { result: 'UNREADABLE' };                                                         // L1
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || doc.contractVersion !== CONTRACT) return { result: 'UNKNOWN_VERSION' }; // L2
  if (!valid(doc)) return { result: 'SCHEMA_INVALID' };                                                      // L3
  if (doc.boardKey !== folder) return { result: 'NAME_MISMATCH' };                                           // L5
  if (prior) {                                                                                               // L6
    if (Buffer.isBuffer(prior.bytes) && prior.bytes.equals(bytes)) return { result: 'ignored' };
    if (doc.listSequence < prior.listSequence) return { result: 'STALE' };
    if (doc.listSequence === prior.listSequence) return { result: 'LIST_CONFLICT' };
  }
  if (new Set(doc.files.map(f => f.fileKey)).size !== doc.files.length) return { result: 'DUPLICATE_FILE_KEY' }; // L7
  for (let k = 0; k < doc.windows.length; k++) {                                                             // L8
    const w = doc.windows[k];
    if (!(ms(w.end) > ms(w.start))) return { result: 'WINDOW_INVALID' };
    if (k > 0 && ms(w.start) < ms(doc.windows[k - 1].start)) return { result: 'WINDOW_INVALID' };
  }
  const events = new Set(doc.windows.map(w => w.eventKey));
  if (doc.files.some(f => f.eventKeys.some(e => !events.has(e)))) return { result: 'WINDOW_INVALID' };
  const refused = severalFiles(doc.files);                                                                   // L10
  const entries = {};
  for (const e of doc.files) entries[e.fileKey] = refused.has(e.fileKey) ? { refused: 'SEVERAL_FILES' } : { savedAs: savedName(e) };
  return { result: 'applied', doc, clearsPrevious: !!prior && prior.schoolYear !== doc.schoolYear, entries };
}

// L10: entries sharing a button, or a saved name (case-insensitive) for the same kind of file, are one file only when
// they have the same saved name, kind, size, md5 and sha256 (a null sha256 matches any); otherwise each is refused.
const sameFile = (a, b) => savedName(a) === savedName(b) && a.kind === b.kind && a.size === b.size && a.md5 === b.md5 &&
  (a.sha256 === null || b.sha256 === null || a.sha256 === b.sha256);
function severalFiles(files) {
  const groups = new Map();
  const add = (k, e) => { if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); };
  for (const e of files) {
    if (e.button) add('b/' + e.button.buttonKey, e);
    add('n/' + e.kind + '/' + savedName(e).toLowerCase(), e);
  }
  const refused = new Set();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // A missing digest can agree with either of two different known values.
    // Compare against a known value whenever one exists, regardless of list order.
    const reference = group.find(e => e.sha256 !== null) || group[0];
    if (group.some(e => !sameFile(e, reference))) {
      for (const entry of group) refused.add(entry.fileKey);
    }
  }
  return refused;
}

// L10's last sentence: across the boards one machine serves, the same saved name in one job's folder with different
// bytes (md5) refuses each entry concerned. boards: [{ boardKey, doc, entries }] (applied lists); jobOf(entry): the
// job that takes it, or null. Returns a Set of "<boardKey>/<fileKey>".
function crossBoardSeveral(boards, jobOf) {
  const byName = new Map();
  for (const b of boards) for (const e of b.doc.files) {
    const got = b.entries[e.fileKey];
    if (!got || !got.savedAs) continue;
    const job = jobOf(e);
    if (!job) continue;
    const k = job + '/' + got.savedAs.toLowerCase();
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push({ id: b.boardKey + '/' + e.fileKey, md5: e.md5 });
  }
  const out = new Set();
  for (const g of byName.values()) if (g.some(x => x.md5 !== g[0].md5)) g.forEach(x => out.add(x.id));
  return out;
}

// ---------- L4: when a broken list is logged ----------
// seen: { [boardKey]: { sha256, firstSeenMs, logged } } (kept by the caller between passes). UNREADABLE and
// SCHEMA_INVALID are retried every pass and logged once, 10 minutes after those bytes were first seen. Returns
// { seen, log }.
function listProblemLog(seen, boardKey, sha256, nowMs) {
  const was = seen[boardKey];
  const cur = was && was.sha256 === sha256 ? was : { sha256, firstSeenMs: nowMs, logged: false };
  const log = !cur.logged && nowMs - cur.firstSeenMs >= LOG_AFTER_MS;
  return { seen: { ...seen, [boardKey]: { ...cur, logged: cur.logged || log } }, log };
}
// Forget a board's broken bytes once a list from it reads (or is ignored) again.
function listProblemClear(seen, boardKey) { const out = { ...seen }; delete out[boardKey]; return out; }

// ---------- L9, L11: one entry's file in Drive for desktop ----------
// observation (src/machine/boardlist.js observeFile):
//   { kind: 'unsafe' }      its place in Drive (a folder on drivePath) is missing, or the file can't be reached
//                           without leaving the PiRaiders folder (a link or shortcut on the way, not a regular
//                           file): L9 and report-2's FOLDER_MISSING ("the entry's place in Drive"), never read
//   { kind: 'missing' }     its folder is there but the file is not yet: waiting (Drive still syncing, row C-003)
//   { kind: 'placeholder' } a Drive for desktop placeholder (not yet downloaded): never the file
//   { kind: 'changed' }     the file changed while it was read (Drive still writing it)
//   { kind: 'stat', size }  its size is not the list's yet (not read)
//   { kind: 'read', size, md5, sha256 } read whole and steady
// tracker: { ["<fileKey>@<version>"]: { firstSeenMs, sent: [codes] } }, kept by the caller between passes.
// Returns { tracker, status: 'ready' | 'waiting' | 'failed', code, send }: code is FOLDER_MISSING or SYNC_TIMEOUT
// when failed (both willRetry: the next pass looks again); send is true the first time a code is given for that
// (fileKey, version), so a delivery_failed is sent once per (fileKey, version) and code (L11).
const trackKey = e => e.fileKey + '@' + e.version;
function matchesEntry(obs, e) {
  return obs.kind === 'read' && obs.size === e.size && obs.md5 === e.md5 && (e.sha256 === null || obs.sha256 === e.sha256);
}
function syncStep(tracker, entry, obs, nowMs) {
  if (!Number.isSafeInteger(nowMs)) throw new Error('bad time');
  const key = trackKey(entry);
  if (matchesEntry(obs, entry)) {
    const out = { ...tracker }; delete out[key];
    return { tracker: out, status: 'ready', code: null, send: false };
  }
  const was = tracker[key] || { firstSeenMs: nowMs, sent: [] };
  let code = null;
  if (obs.kind === 'unsafe') code = 'FOLDER_MISSING';
  else if (nowMs - was.firstSeenMs >= SYNC_TIMEOUT_MS) code = 'SYNC_TIMEOUT';
  const send = code !== null && !was.sent.includes(code);
  const cur = { firstSeenMs: was.firstSeenMs, sent: send ? [...was.sent, code] : was.sent };
  return { tracker: { ...tracker, [key]: cur }, status: code ? 'failed' : 'waiting', code, send };
}
// Drop what the tracker holds for entries no longer in any applied list (a new version starts its own 15 minutes).
function pruneTracker(tracker, docs) {
  const live = new Set();
  for (const d of docs) for (const e of d.files) live.add(trackKey(e));
  const out = {};
  for (const [k, v] of Object.entries(tracker)) if (live.has(k)) out[k] = v;
  return out;
}

// C-034: the courier's own part of the exchange is To Boards (its lists and the colours file beside them); To Engine,
// From Engine, Engine updates and anything else in PiRaiders Broadcast Exchange belong to the Engine. An entry whose
// drivePath goes there is never opened (with Drive's Stream files, opening a file is what downloads it): the machine
// side treats it as a place it can't reach, FOLDER_MISSING (L9), so no contract changes. Compared without case, as
// Windows names are. Media anywhere else under the PiRaiders folder is the list's own.
const EXCHANGE_DIR = 'PiRaiders Broadcast Exchange';
// ADR: docs/adr/exchange-place.md
const APPDATA_DIR = 'AppData';
const EXCHANGE_PLACES = Object.freeze([APPDATA_DIR + '/' + EXCHANGE_DIR, EXCHANGE_DIR]);
const TO_BOARDS = 'To Boards';
function ownPlace(drivePath) {
  if (typeof drivePath !== 'string') return false;
  const segs = drivePath.split('/').map(s => s.toLowerCase());
  if (segs[0] === APPDATA_DIR.toLowerCase()) return segs.length > 3 && segs[1] === EXCHANGE_DIR.toLowerCase() && segs[2] === TO_BOARDS.toLowerCase();
  if (segs[0] !== EXCHANGE_DIR.toLowerCase()) return true;
  return segs.length > 2 && segs[1] === TO_BOARDS.toLowerCase();
}
function exchangePlace(found) {
  for (const place of EXCHANGE_PLACES) if (found(place + '/' + TO_BOARDS) === true) return place;
  for (const place of EXCHANGE_PLACES) if (found(place) === true) return place;
  return EXCHANGE_DIR;
}

// The list's place under the PiRaiders folder, '/'-separated. Only a board key the contract allows ever makes a path.
function listRelative(boardKey, place = EXCHANGE_DIR) {
  if (typeof boardKey !== 'string' || !BOARD_KEY_RE.test(boardKey)) throw new Error('bad board key');
  if (!EXCHANGE_PLACES.includes(place)) throw new Error('bad exchange place');
  return place + '/' + TO_BOARDS + '/' + boardKey + '/list.json';
}

module.exports = {
  CONTRACT, MAX_LIST_BYTES, SYNC_TIMEOUT_MS, LOG_AFTER_MS, BOARD_KEY_RE,
  parseList, readList, crossBoardSeveral, listProblemLog, listProblemClear, syncStep, pruneTracker, listRelative, ownPlace, exchangePlace, EXCHANGE_DIR, EXCHANGE_PLACES,
};
