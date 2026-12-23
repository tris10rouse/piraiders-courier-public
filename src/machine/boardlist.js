'use strict';
// Reading a board list through Drive for desktop, and finding each entry's file (row C-003; docs/contract/
// board-list.md L1-L12). The PiRaiders folder (Drive for desktop's own drive letter on Windows, e.g.
// "G:\My Drive\PiRaiders") is the root of everything read here: the list is
// "PiRaiders Broadcast Exchange/To Boards/<boardKey>/list.json" under it, each entry's file is its drivePath under it.
// The list is read with the Engine's safe read (vendor/engine/exchange-safe-read.cjs: no link, inside the root, gives
// up on a file that changed while read); a video is too big for that read, so its file is found with the same checks
// here and hashed in chunks with the same "same file before, during and after" rule. The decisions are
// src/core/boardlist.js. Results carry closed codes and numbers only: never a path or a name (hard rule 3).
const fs = require('fs'), fsp = fs.promises, path = require('path'), crypto = require('crypto');
const core = require('../core/boardlist.js');
const { safeReadFile } = require('../../vendor/engine/exchange-safe-read.cjs');
const { exchangeOf } = require('./setup.js');
const store = require('./store.js');

const NM = path.join(__dirname, '..', '..', 'vendor', 'node_modules');
const SCHEMA = path.join(__dirname, '..', 'core', 'contract', 'board-list.schema.json');
const LISTS = 'Lists';
const CHUNK = 1 << 20;

// board-list.schema.json through Ajv 2020 + formats, set up exactly as the Engine's schema gate sets it
// (vendor/engine/exchange-schema-gate.cjs) and as tests/contract.test.js checks the fixtures.
function makeListValidator() { return makeValidator(SCHEMA); }

// Any of the courier's contract schemas (src/core/contract/), compiled the same way (row C-039: the update manifest
// and note).
function makeValidator(schemaFile) {
  const Ajv2020 = require(path.join(NM, 'ajv', 'dist', '2020')), addFormats = require(path.join(NM, 'ajv-formats'));
  if (require(path.join(NM, 'ajv', 'package.json')).version !== '8.20.0' ||
      require(path.join(NM, 'ajv-formats', 'package.json')).version !== '3.0.1') throw new Error('SCHEMA_BACKEND_VERSION');
  const ajv = new Ajv2020({ strictSchema: true, strictTypes: false, strictTuples: false, allErrors: false, ownProperties: true,
    coerceTypes: false, useDefaults: false, removeAdditional: false, validateFormats: true });
  ajv.addKeyword({ keyword: 'x-contract', schemaType: 'string', valid: true });
  addFormats(ajv, { mode: 'full', formats: ['date-time'] });
  const validate = ajv.compile(JSON.parse(fs.readFileSync(schemaFile, 'utf8')));
  return doc => validate(doc) === true;
}

// The safe read's codes, as list-level results of the courier's own (logged as codes, never sent).
const READ_CODES = {
  INPUT_UNAVAILABLE: 'NO_LIST',          // not there (yet), or the PiRaiders folder isn't
  LIMIT_EXCEEDED: 'UNREADABLE',          // over 1,048,576 bytes (L1)
  INPUT_CHANGED: 'LIST_CHANGING',        // Drive for desktop was writing it: read again next pass
  CAPTURE_TIMEOUT: 'LIST_CHANGING',
  UNSAFE_INPUT: 'LIST_UNSAFE',           // a link or shortcut on the way, or not a file
  METADATA_INVALID: 'DRIVE_FOLDER_INVALID',
};

// One board's list. prior: the last list applied for it ({ bytes, listSequence, schoolYear } or null).
// Returns { result, sha256 } plus, for 'applied', { bytes, doc, entries, clearsPrevious } (src/core/boardlist.js).
async function readBoardList({ root, boardKey, prior = null, valid, timeoutMs = 5000, read = safeReadFile }) {
  const relative = core.listRelative(boardKey, exchangeOf(root));
  let got;
  try { got = await read({ root, relative, limit: core.MAX_LIST_BYTES, timeoutMs }); } catch (e) {
    return { result: READ_CODES[e && e.message] || 'NO_LIST', sha256: null };
  }
  const r = core.readList(got.bytes, boardKey, prior, valid);
  return r.result === 'applied' ? { ...r, bytes: got.bytes, sha256: got.sha256 } : { result: r.result, sha256: got.sha256 };
}

// ---- one entry's file ----

const signature = st => [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':');
const canonical = v => process.platform === 'win32' ? v.toLowerCase() : v;
function within(root, file) {
  const rel = path.relative(canonical(root), canonical(file));
  return rel !== '' && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}
async function lstatOrNull(p) {
  try { return await fsp.lstat(p, { bigint: true }); } catch (e) { if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return null; throw e; }
}

// A Drive for desktop placeholder: a file whose listing is there but whose bytes are not downloaded. Where the file
// system says how many blocks a file holds, a non-empty file holding none is one. On Windows Node can't see the
// file's attributes, so there the full read's checksums are the only proof (a placeholder's bytes never match).
// How Drive for desktop's streaming mode looks on the arena laptop is a question for C-011.
const isPlaceholder = st => process.platform !== 'win32' && st.size > 0n && st.blocks === 0n;

// Hashes of a file already read, while its signature stays the same (a big video is read once, not every pass:
// hard rule 4).
const hashCache = new Map();
const CACHE_MAX = 5000;

// Google Drive can leave a read waiting for ever (offline, or its app stuck), and Node can't call it back. A file that
// gives nothing for STALL_MS is let go as 'changed', so the rest of the pass goes on; it is not opened again while that
// read still hangs. Each hanging read keeps one of Node's few file threads (src/app/watcher.js gives the worker more),
// so with MAX_STUCK of them nothing more is read from Drive until one ends.
const STALL_MS = 3 * 60 * 1000, MAX_STUCK = 4;
const stuck = new Set();
async function observeFile(root, drivePath, size, hooks = {}) {
  const id = root + '|' + drivePath;
  if (stuck.has(id) || stuck.size >= MAX_STUCK) return { kind: 'changed' };
  const run = { gone: false };
  let timer = null, giveUp;
  const stalled = new Promise(resolve => { giveUp = () => { run.gone = true; stuck.add(id); resolve({ kind: 'changed' }); }; });
  const step = () => {
    if (run.gone) throw new Error('STALLED');
    clearTimeout(timer);
    timer = setTimeout(giveUp, hooks.stallMs || STALL_MS);
  };
  step();
  const work = observe(root, drivePath, size, hooks, step).finally(() => { clearTimeout(timer); stuck.delete(id); });
  return Promise.race([work, stalled]);
}

// Finds drivePath under root and says what is there (the observation src/core/boardlist.js syncStep takes). size is
// the list's size: a file of another size is not read. hooks (tests): { isPlaceholder, onChunk(bytesSoFar), chunk, open, stallMs }.
async function observe(root, drivePath, size, hooks, step) {
  const h = { isPlaceholder, onChunk: () => {}, chunk: CHUNK, open: fsp.open, ...hooks };
  try {
    if (typeof root !== 'string' || !path.isAbsolute(root) || typeof drivePath !== 'string') return { kind: 'unsafe' };
    const segs = drivePath.split('/');
    if (segs.some(s => !s || s === '.' || s === '..' || /[\\:\u0000-\u001f]/.test(s))) return { kind: 'unsafe' };
    if (!core.ownPlace(drivePath)) return { kind: 'unsafe' };   // the Engine's part of the exchange: never touched (C-034)
    const top = path.resolve(root);
    const rootStat = await lstatOrNull(top);
    if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) return { kind: 'unsafe' };
    let cursor = top;
    for (const s of segs.slice(0, -1)) {                    // its place in Drive: every folder on the way
      cursor = path.join(cursor, s);
      const st = await lstatOrNull(cursor);
      if (!st || st.isSymbolicLink() || !st.isDirectory()) return { kind: 'unsafe' };
    }
    const file = path.join(cursor, segs[segs.length - 1]);
    if (!within(top, file)) return { kind: 'unsafe' };
    const before = await lstatOrNull(file);
    if (!before) return { kind: 'missing' };
    if (before.isSymbolicLink() || !before.isFile()) return { kind: 'unsafe' };
    const rootReal = await fsp.realpath(top);
    if (!within(rootReal, await fsp.realpath(file))) return { kind: 'unsafe' };
    if (h.isPlaceholder(before)) return { kind: 'placeholder' };
    if (before.size !== BigInt(size)) return { kind: 'stat', size: Number(before.size) };
    const key = file + '|' + signature(before);
    const hit = hashCache.get(key);
    if (hit) return { kind: 'read', ...hit };
    const got = await readSteady(file, before, h, step);
    if (got.kind === 'read' && hashCache.size >= CACHE_MAX) hashCache.delete(hashCache.keys().next().value);
    if (got.kind === 'read') hashCache.set(key, { size: got.size, md5: got.md5, sha256: got.sha256 });
    return got;
  } catch (e) {
    if (e && e.code === 'ELOOP') return { kind: 'unsafe' };
    return { kind: 'changed' };                             // anything else: look again next pass
  }
}

// Reads the whole file, hashing as it goes; the same file (identity, size, times) before, during and after, else
// 'changed' (Drive still writing it).
async function readSteady(file, before, h, step) {
  const fh = await h.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    if (signature(await fh.stat({ bigint: true })) !== signature(before)) return { kind: 'changed' };
    const md5 = crypto.createHash('md5'), sha = crypto.createHash('sha256');
    const buf = Buffer.allocUnsafe(h.chunk);
    let n = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      step();
      n += bytesRead;
      md5.update(buf.subarray(0, bytesRead)); sha.update(buf.subarray(0, bytesRead));
      await h.onChunk(n);
    }
    const after = await lstatOrNull(file);
    if (!after || signature(after) !== signature(before) || signature(await fh.stat({ bigint: true })) !== signature(before) ||
        BigInt(n) !== before.size) return { kind: 'changed' };
    return { kind: 'read', size: n, md5: md5.digest('hex'), sha256: sha.digest('hex') };
  } finally { await fh.close(); }
}

// Every entry of an applied list that is not refused: { tracker, results: { [fileKey]: { status, code, send } } }.
// One file at a time (light on a show machine).
async function checkEntries({ root, applied, tracker, nowMs, hooks }) {
  let t = tracker;
  const results = {};
  for (const e of applied.doc.files) {
    if (!applied.entries[e.fileKey] || applied.entries[e.fileKey].refused) continue;
    const obs = await observeFile(root, e.drivePath, e.size, hooks);
    const r = core.syncStep(t, e, obs, nowMs);
    t = r.tracker;
    results[e.fileKey] = { status: r.status, code: r.code, send: r.send };
  }
  return { tracker: t, results };
}

// ---- the last list applied for each board (L6), kept in the courier's own folder ----

const appliedPath = (courierDir, boardKey) => { core.listRelative(boardKey); return path.join(courierDir, LISTS, boardKey + '.json'); };

// { bytes, listSequence, schoolYear } or null (none yet, or not a list that reads: then the next list is taken as
// the first).
async function loadApplied(courierDir, boardKey) {
  let bytes;
  try { bytes = await fsp.readFile(appliedPath(courierDir, boardKey)); } catch { return null; }
  const doc = core.parseList(bytes);
  if (!doc || doc.boardKey !== boardKey || !Number.isSafeInteger(doc.listSequence) || typeof doc.schoolYear !== 'string') return null;
  return { bytes, listSequence: doc.listSequence, schoolYear: doc.schoolYear };
}

async function saveApplied(courierDir, boardKey, bytes) {
  await store.write(appliedPath(courierDir, boardKey), bytes);
}

module.exports = { makeListValidator, makeValidator, readBoardList, observeFile, checkEntries, loadApplied, saveApplied, isPlaceholder, hashCache };
