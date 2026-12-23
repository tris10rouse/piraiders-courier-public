'use strict';
// The courier installs a new version itself (row C-039; docs/contract/updates.md § 4-5, format 1). This file is the
// machine side: it looks in `PiRaiders Broadcast Exchange/Courier updates/` through Drive for desktop (only its own
// note and the manifest beside it, in version folders newer than the one running), copies the parts into the
// courier's own folder (each part's size and SHA-256, then the joined build's), unpacks the build there, copies it
// beside the running program as `program.new` (all while the courier keeps running), and, when
// src/core/update.js says the moment is right (I1-I5, checked again inside the pass's install lock), starts the new
// release's own installer (packaging/install.js --update), which checks once more, stops the courier, swaps `program`
// (keeping the version before as `program.old`) and goes back by itself when the new one does not start and stay up
// (I6).
//
// What it keeps, in the courier's own folder `Updates/` (never in Drive, never the program folder):
//   state.json      { stateVersion, failed, lastSafeDay, pending, tries, retryAt }: versions that went back or are bad
//                   (never tried again), the night of the last Safe install, the install under way ({ version, atMs,
//                   safe }), installs tried that never swapped, and when each version may be tried again
//   reads.json      when each served board's list was last read from Drive (I2's 24 hours, for the installer too)
//   heartbeat.json  the running worker's version, pid and time, every 30 seconds (I6: "a worker heartbeat")
//   copying.json    a copy is running now ({ pid, atMs }): the pass writes it around every copy, the installer waits
//   installer.json  the installer's own time, every 30 seconds while it runs
//   prepared.json   the version copied beside the running program as `program.new`
//   stage/<version>/ the parts joined (build.zip) and the unpacked package (program/)
// Logs carry fixed codes and counts only (I7, hard rule 3): never a path, a name or a version.
const fs = require('fs'), fsp = fs.promises, path = require('path'), crypto = require('crypto'), zlib = require('zlib'), cp = require('child_process');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');
const up = require('../core/update.js');
const core = require('../core/boardlist.js');
const machine = require('./boardlist.js');
const copy = require('./copy.js');
const ondisk = require('./ondisk.js');
const settingsStore = require('./settings.js');
const setupStore = require('./setup.js');
const store = require('./store.js');
const { logFault } = require('../core/fault.js');
const { copyTreeSafe } = require('./tree.js');
const { safeReadFile } = require('../../vendor/engine/exchange-safe-read.cjs');

const updatesRel = root => setupStore.exchangeOf(root) + '/Courier updates';
const OWN = 'Updates';
const STATE = 'state.json', READS = 'reads.json', HEARTBEAT = 'heartbeat.json', INSTALLER = 'installer.json';
const COPYING = 'copying.json', PREPARED = 'prepared.json';
const STAGE = 'stage', BUILD = 'build.zip', READY = 'ready.json';
const PACKAGE_TOP = 'PiRaiders Courier/';
const HEARTBEAT_MS = 30 * 1000, INSTALLER_BEAT_MS = 30 * 1000;
const HEALTHY_MS = 150 * 1000;               // I6: the new worker must stay up this long after its first beat
const INSTALLER_GONE_MS = 3 * 60 * 1000;     // an installer silent this long has ended (or died)
const PENDING_STALE_MS = 3 * 60 * 1000;      // an install started with no installer heard since: it never ran
// The installer stops the courier only within GO_MS of the courier's last check (else it does nothing: too late), so
// once GO_MS and a margin have passed the courier may let go of its install lock: nothing can stop it any more.
const GO_MS = 90 * 1000, LOCK_MARGIN_MS = 60 * 1000;
const RETRY_AFTER_PART_MS = 60 * 60 * 1000;  // a version whose parts or build could not be fetched: again after this
const RETRY_AFTER_TRY_MS = 10 * 60 * 1000;   // an install that did not swap (busy, too late): again after this
const MAX_TRIES = 3;                         // installs that never swapped before the version counts as failed
const COPY_STALE_MS = 2 * 60 * 60 * 1000;    // a copy marker older than this, or of a process gone, is left over
const READS_STEP_MS = 15 * 60 * 1000;        // reads.json is written when a read time moves this much (or boards change)
const STAGE_KEEP_MS = 24 * 60 * 60 * 1000;   // a checked stage no note asks for any more is kept a day
const MAX_FAILED = 50;
const SCHEMAS = path.join(__dirname, '..', 'core', 'contract');

const ownDir = dir => path.join(dir, OWN);
const fault = code => Object.assign(new Error(code), { code });

// ---- small JSON files of its own: written whole (temp, then rename), read with a check; damaged reads as empty ----

function readJson(file) { try { return JSON.parse(store.readSync(file)); } catch { return null; } }
// The courier and the installer both write here, so each has its own temp name. flush: false for a sign of life.
function writeJson(file, value, flush = true) { store.writeSync(file, JSON.stringify(value) + '\n', { flush, tmp: file + '.' + process.pid + '.tmp' }); }
const isVersion = v => typeof v === 'string' && up.VERSION_RE.test(v);
const isDay = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v);
const isTime = v => Number.isSafeInteger(v) && v >= 0;

function emptyState() { return { stateVersion: 1, failed: [], lastSafeDay: null, pending: null, tries: {}, retryAt: {} }; }
const versionMap = (v, ok) => {
  const out = {};
  if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, n] of Object.entries(v)) if (isVersion(k) && ok(n)) out[k] = n;
  return out;
};
function loadState(dir) {
  const v = readJson(path.join(ownDir(dir), STATE));
  if (!v || v.stateVersion !== 1 || !Array.isArray(v.failed) || !v.failed.every(isVersion) ||
    !(v.lastSafeDay === null || isDay(v.lastSafeDay)) ||
    !(v.pending === null || (v.pending && isVersion(v.pending.version) && isTime(v.pending.atMs) && typeof v.pending.safe === 'boolean'))) return emptyState();
  return { stateVersion: 1, failed: v.failed.slice(-MAX_FAILED), lastSafeDay: v.lastSafeDay, pending: v.pending,
    tries: versionMap(v.tries, n => Number.isSafeInteger(n) && n > 0), retryAt: versionMap(v.retryAt, isTime) };
}
function saveState(dir, st) { writeJson(path.join(ownDir(dir), STATE), st); }
function change(dir, fn) { const st = loadState(dir); fn(st); saveState(dir, st); return st; }
const localDay = ms => { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
// A version that went back, or whose package is bad, is never tried again (I6).
function markFailed(dir, version) {
  change(dir, st => {
    if (!st.failed.includes(version)) st.failed = st.failed.concat([version]).slice(-MAX_FAILED);
    if (st.pending && st.pending.version === version) st.pending = null;
    delete st.tries[version]; delete st.retryAt[version];
  });
}
// An install that did not swap (the courier busy or slow, an installer that never ran): tried again after a while, at
// most MAX_TRIES times, then failed. Its night (Safe) is not used up.
function noteTry(dir, version, nowMs) {
  const st = change(dir, s => {
    s.tries[version] = (s.tries[version] || 0) + 1;
    s.retryAt[version] = nowMs + RETRY_AFTER_TRY_MS;
    if (s.pending && s.pending.version === version) s.pending = null;
  });
  if (st.tries[version] >= MAX_TRIES) { markFailed(dir, version); return true; }
  return false;
}
// The last check said wait (a game near, a file open, a copy running, past 5:00 am): no try used, the next look decides.
function waitAgain(dir, version) { change(dir, s => { if (s.pending && s.pending.version === version) s.pending = null; }); }
function retryLater(dir, version, atMs) { change(dir, s => { s.retryAt[version] = atMs; }); }
// The swap happened: a Safe install uses up its night (at most one a night), whatever follows.
function swapped(dir, version, safeAtMs) { change(dir, s => { if (safeAtMs !== null && safeAtMs !== undefined) s.lastSafeDay = localDay(safeAtMs); }); }
function installed(dir, version) {
  change(dir, s => { if (s.pending && s.pending.version === version) s.pending = null; delete s.tries[version]; delete s.retryAt[version]; });
}
function clearPending(dir) { change(dir, s => { s.pending = null; }); }

function loadReads(dir) {
  const v = readJson(path.join(ownDir(dir), READS));
  const out = {};
  if (v && v.readsVersion === 1 && v.at && typeof v.at === 'object') {
    for (const [b, t] of Object.entries(v.at)) if (core.BOARD_KEY_RE.test(b) && isTime(t)) out[b] = t;
  }
  return out;
}
function saveReads(dir, at) { writeJson(path.join(ownDir(dir), READS), { readsVersion: 1, at }); }
// Is a write due? When the boards differ, or a read time moved READS_STEP_MS or more since the one written. The times
// on disk are then at most that much older than the truth, which only makes the installer's 24 hours end sooner.
function readsDue(written, now) {
  const a = Object.keys(written || {}).sort(), b = Object.keys(now).sort();
  if (a.join() !== b.join()) return true;
  return b.some(k => Math.abs(now[k] - written[k]) >= READS_STEP_MS);
}

// The worker's heartbeat interval; COURIER_HEARTBEAT_MS (100 to 60,000) only in tests.
function heartbeatMs(env) {
  const n = Number(env && env.COURIER_HEARTBEAT_MS);
  return Number.isSafeInteger(n) && n >= 100 && n <= 60000 ? n : HEARTBEAT_MS;
}
function writeHeartbeat(dir, version, atMs, pid = process.pid) { writeJson(path.join(ownDir(dir), HEARTBEAT), { version, atMs, pid }, false); }
function readHeartbeat(dir) {
  const v = readJson(path.join(ownDir(dir), HEARTBEAT));
  return v && typeof v.version === 'string' && isTime(v.atMs) && Number.isSafeInteger(v.pid) ? { version: v.version, atMs: v.atMs, pid: v.pid } : null;
}

// I1 across processes: the pass marks every copy (its copy lock) so the installer never stops a courier mid-copy.
const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; } };
function markCopy(dir, atMs, pid = process.pid) { writeJson(path.join(ownDir(dir), COPYING), { pid, atMs }, false); }
function clearCopy(dir) { fs.rmSync(path.join(ownDir(dir), COPYING), { force: true }); }
function copyRunning(dir, nowMs, alive = pidAlive) {
  const v = readJson(path.join(ownDir(dir), COPYING));
  if (!v) return fs.existsSync(path.join(ownDir(dir), COPYING));   // there but unreadable (being written): running
  if (!Number.isSafeInteger(v.pid) || !isTime(v.atMs)) return false;
  return alive(v.pid) && nowMs - v.atMs < COPY_STALE_MS && v.atMs <= nowMs + COPY_STALE_MS;
}
function writeInstallerBeat(dir, atMs) { writeJson(path.join(ownDir(dir), INSTALLER), { atMs }, false); }
function clearInstallerBeat(dir) { try { fs.rmSync(path.join(ownDir(dir), INSTALLER), { force: true }); } catch { /* next time */ } }
function installerAlive(dir, nowMs) {
  const v = readJson(path.join(ownDir(dir), INSTALLER));
  return !!(v && isTime(v.atMs) && v.atMs <= nowMs + INSTALLER_GONE_MS && nowMs - v.atMs < INSTALLER_GONE_MS);
}

// ---- Courier updates/ in Drive ----

// The version folders there, by name (only format 1 versions; anything else is never opened). No link on the way.
async function listVersions(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) return [];
  let cursor = path.resolve(root);
  try {
    for (const s of [''].concat(updatesRel(root).split('/'))) {
      cursor = s ? path.join(cursor, s) : cursor;
      const st = await fsp.lstat(cursor);
      if (st.isSymbolicLink() || !st.isDirectory()) return [];
    }
    return (await fsp.readdir(cursor, { withFileTypes: true })).filter(e => e.isDirectory() && isVersion(e.name)).map(e => e.name);
  } catch { return []; }
}

// One small file in a version folder through the Engine's safe read: bytes, null when it is not there, or a code.
async function readSmall(root, version, name, limit, read) {
  try { return { bytes: (await read({ root, relative: updatesRel(root) + '/' + version + '/' + name, limit, timeoutMs: 30000 })).bytes }; }
  catch (e) {
    const code = e && e.message;
    if (code === 'INPUT_UNAVAILABLE') return { bytes: null };
    if (code === 'INPUT_CHANGED' || code === 'CAPTURE_TIMEOUT') return { later: true };   // Drive still writing it
    return { bytes: null, code };                                                        // too big, a link, not a file
  }
}

// Looks once: the newest version folder (newer than the one running, not failed here) whose note for this machine is
// ready (N1-N8). own: { installationId }; readKey(): the pairing key now ({ keyId, secret }) or null, asked only when a
// note is there to check. -> { note: <ready note + manifest> | null, codes: [[version, code]] }.
// Opens only `complete-<installationId>.json` and `release-manifest.json`, newest folder first, and stops at the first
// ready one (I5 takes the newest).
async function scan({ root, installationId, running, failed, readKey, validators, read = safeReadFile }) {
  const codes = [];
  const versions = (await listVersions(root)).filter(v => up.isNewer(v, running) && !(failed || []).includes(v))
    .sort((a, b) => up.versionCompare(b, a));
  let key;
  for (const version of versions) {
    const note = await readSmall(root, version, up.noteName(installationId), up.MAX_NOTE_BYTES, read);
    if (note.later) return { note: null, codes };                              // Drive still writing it: the next look
    if (note.bytes === null && !note.code) continue;                           // no note yet: not complete for this machine
    if (note.code) { codes.push([version, up.CODES.UNREADABLE]); continue; }   // N1: over 4,096 bytes, or not a plain file
    if (key === undefined) {
      try { key = await readKey(); } catch { key = null; }
      if (!key) return { note: null, codes: codes.concat([[version, 'UPDATE_NOT_PAIRED']]) };
    }
    const man = await readSmall(root, version, up.MANIFEST_NAME, up.MAX_MANIFEST_BYTES, read);
    if (man.later) return { note: null, codes };
    const r = up.readNote({ folder: version, noteBytes: note.bytes, manifestBytes: man.bytes || undefined },
      { installationId, keyId: key.keyId, secretHex: key.secret.toString('hex') }, validators);
    if (r.result !== 'ready') { codes.push([version, r.result]); continue; }
    return { note: { ...r, manifest: up.readManifest(man.bytes, validators.validManifest).manifest }, codes };
  }
  return { note: null, codes };
}

// The update schemas, compiled as the board list's is.
function makeUpdateValidators() {
  const m = machine.makeValidator(path.join(SCHEMAS, 'release-manifest.schema.json'));
  const n = machine.makeValidator(path.join(SCHEMAS, 'update-note.schema.json'));
  return { validManifest: m, validNote: n };
}

// ---- the parts, joined into the courier's own folder ----

const signature = st => [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':');
// A part's place in Drive: no link on the way, a plain file, inside the PiRaiders folder also after resolving.
async function partPath(root, version, name) {
  const top = path.resolve(root);
  let cursor = top;
  for (const s of updatesRel(root).split('/').concat([version])) {
    cursor = path.join(cursor, s);
    const st = await fsp.lstat(cursor);
    if (st.isSymbolicLink() || !st.isDirectory()) throw fault('UNSAFE');
  }
  const file = path.join(cursor, name);
  if (path.dirname(file) !== cursor) throw fault('UNSAFE');
  const st = await fsp.lstat(file);
  if (st.isSymbolicLink() || !st.isFile()) throw fault('UNSAFE');
  const rel = path.relative(await fsp.realpath(top), await fsp.realpath(file));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw fault('UNSAFE');
  return { file, st };
}

// Every part (size, then SHA-256, M3), joined in the listed order into `out`; the build's SHA-256 checked. -> code or
// null. RELEASE_PART_MISSING: a part not there; RELEASE_PART_MISMATCH: another size, another SHA-256, or it changed
// while read; RELEASE_BUILD_MISMATCH: the joined build is not the manifest's. A file-system error (a full disk, a
// Drive file that won't open) throws; the temporary file never stays behind either way.
async function fetchBuild({ root, version, manifest, out }) {
  await fsp.mkdir(path.dirname(out), { recursive: true });
  const tmp = out + '.tmp';
  let code = null, done = false;
  try {
    const sink = await fsp.open(tmp, 'w');
    const whole = crypto.createHash('sha256');
    let total = 0;
    try {
      for (const p of manifest.parts) {
        let found;
        try { found = await partPath(root, version, p.name); } catch (e) { code = e && e.code === 'ENOENT' ? 'RELEASE_PART_MISSING' : 'RELEASE_PART_MISMATCH'; break; }
        if (found.st.size !== p.bytes) { code = 'RELEASE_PART_MISMATCH'; break; }
        const h = crypto.createHash('sha256');
        const fh = await fsp.open(found.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
        let n = 0;
        try {
          if (signature(await fh.stat()) !== signature(found.st)) { code = 'RELEASE_PART_MISMATCH'; break; }
          const buf = Buffer.allocUnsafe(1 << 20);
          for (;;) {
            const { bytesRead } = await fh.read(buf, 0, buf.length, null);
            if (!bytesRead) break;
            n += bytesRead;
            if (n > p.bytes) break;
            const chunk = buf.subarray(0, bytesRead);
            h.update(chunk); whole.update(chunk);
            await sink.write(chunk, 0, chunk.length, total + n - bytesRead);
          }
          if (signature(await fh.stat()) !== signature(found.st)) { code = 'RELEASE_PART_MISMATCH'; break; }
        } finally { await fh.close(); }
        if (n !== p.bytes || h.digest('hex') !== p.sha256) { code = 'RELEASE_PART_MISMATCH'; break; }
        total += n;
      }
    } finally { await sink.close(); }
    if (!code && (total !== manifest.build.bytes || whole.digest('hex') !== manifest.build.sha256)) code = 'RELEASE_BUILD_MISMATCH';
    if (!code) { await fsp.rename(tmp, out); done = true; }
    return code;
  } finally {
    if (!done) await fsp.rm(tmp, { force: true }).catch(() => {});
  }
}

// ---- the build's zip (what CI's Compress-Archive makes): a small reader, nothing outside Node ----

const ZIP_LIMITS = Object.freeze({ entries: 20000, bytes: 1024 * 1024 * 1024 });
// Windows reserved names, with or without an extension; a name ending in a dot or a space (Windows drops them).
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const S_IFMT = 0o170000, S_IFREG = 0o100000, S_IFDIR = 0o040000;

// The zip's files as { name, dir, method, crc, csize, usize, data }; throws UPDATE_PACKAGE_INVALID on anything it does
// not read plainly: the end record not at the very end (after its comment), several disks, Zip64, encryption, a data
// descriptor, a method other than stored or deflate, a stored entry whose sizes differ, a link or other special entry,
// a name with a drive, an absolute path, `.` or `..`, a control or reserved character, a Windows reserved name, a
// segment ending in a dot or a space, the same name twice ignoring case, entries that overlap, bytes between the
// entries' end and the directory or after the directory, or over the limits.
async function zipEntries(fh, size, limits = ZIP_LIMITS) {
  const bad = () => { throw fault('UPDATE_PACKAGE_INVALID'); };
  const tailLen = Math.min(size, 22 + 65535);
  if (tailLen < 22) bad();
  const tail = Buffer.alloc(tailLen);
  await fh.read(tail, 0, tailLen, size - tailLen);
  let e = -1;
  for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) bad();
  const endAt = size - tailLen + e;
  if (endAt + 22 + tail.readUInt16LE(e + 20) !== size) bad();                       // nothing after the end record
  const n = tail.readUInt16LE(e + 10), cdSize = tail.readUInt32LE(e + 12), cdOff = tail.readUInt32LE(e + 16);
  if (tail.readUInt16LE(e + 4) || tail.readUInt16LE(e + 6) || tail.readUInt16LE(e + 8) !== n || n === 0xffff ||
    cdOff === 0xffffffff || cdSize === 0xffffffff || n > limits.entries || cdOff + cdSize !== endAt) bad();
  const cd = Buffer.alloc(cdSize);
  await fh.read(cd, 0, cdSize, cdOff);
  const out = [], seen = new Set();
  let p = 0, total = 0;
  for (let i = 0; i < n; i++) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) bad();
    const madeBy = cd.readUInt8(p + 5), flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10), crc = cd.readUInt32LE(p + 16);
    const csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24);
    const nlen = cd.readUInt16LE(p + 28), xlen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32);
    const attrs = cd.readUInt32LE(p + 38), offset = cd.readUInt32LE(p + 42);
    if (p + 46 + nlen + xlen + clen > cd.length) bad();
    const name = cd.subarray(p + 46, p + 46 + nlen).toString('utf8').replace(/\\/g, '/');
    p += 46 + nlen + xlen + clen;
    if ((flags & 1) || (flags & 8) || (method !== 0 && method !== 8) || csize === 0xffffffff || usize === 0xffffffff || offset === 0xffffffff) bad();
    if (method === 0 && csize !== usize) bad();
    const dir = name.endsWith('/');
    // Made on Unix (3): the mode's type must be a plain file or a folder (never a link or a device).
    const mode = attrs >>> 16;
    if (madeBy === 3 && mode && (mode & S_IFMT) !== (dir ? S_IFDIR : S_IFREG)) bad();
    const segs = (dir ? name.slice(0, -1) : name).split('/');
    if (!name || name.startsWith('/') || segs.some(s => !s || s === '.' || s === '..' || /[\u0000-\u001f\u007f:*?"<>|]/.test(s) ||
      RESERVED.test(s) || /[. ]$/.test(s))) bad();
    const k = segs.join('/').toLowerCase();
    if (seen.has(k)) bad();
    seen.add(k);
    total += usize;
    if (total > limits.bytes) bad();
    out.push({ name: segs.join('/'), dir, method, crc, csize, usize, offset });
  }
  if (p !== cd.length) bad();
  // Each entry's local header and data, in place: inside the file before the directory, none overlapping another.
  const spans = [];
  for (const en of out) {
    const lh = Buffer.alloc(30);
    if (en.offset + 30 > cdOff) bad();
    await fh.read(lh, 0, 30, en.offset);
    if (lh.readUInt32LE(0) !== 0x04034b50 || (lh.readUInt16LE(6) & 9)) bad();
    en.data = en.offset + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
    if (en.data + en.csize > cdOff) bad();
    spans.push([en.offset, en.data + en.csize]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < spans.length; i++) if (spans[i][0] < spans[i - 1][1]) bad();
  if (spans.length && spans[spans.length - 1][1] !== cdOff) bad();                  // nothing between the data and the directory
  return out;
}

// Unpacks the files under `top` (e.g. "PiRaiders Courier/") into outDir, the top folder dropped; a file anywhere else
// makes the zip invalid. Each file's size and CRC-32 are checked. -> the unpacked bytes. Throws UPDATE_PACKAGE_INVALID,
// or the file system's own error (a full disk).
async function unzip(zipFile, outDir, { top = PACKAGE_TOP, limits = ZIP_LIMITS } = {}) {
  const bad = () => { throw fault('UPDATE_PACKAGE_INVALID'); };
  const fh = await fsp.open(zipFile, 'r');
  let entries;
  try {
    entries = await zipEntries(fh, (await fh.stat()).size, limits);
    for (const en of entries) if (!(en.name + (en.dir ? '/' : '')).startsWith(top) && en.name + '/' !== top) bad();
  } finally { await fh.close(); }
  await fsp.mkdir(outDir, { recursive: true });
  let written = 0;
  for (const en of entries) {
    const rel = en.name.slice(top.length);
    if (!rel) continue;
    const dest = path.join(outDir, ...rel.split('/'));
    if (en.dir) { await fsp.mkdir(dest, { recursive: true }); continue; }
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    let crc = 0, n = 0;
    const count = new Transform({ transform(chunk, _enc, cb) {
      n += chunk.length;
      if (n > en.usize) return cb(fault('UPDATE_PACKAGE_INVALID'));
      crc = zlib.crc32(chunk, crc);
      cb(null, chunk);
    } });
    const steps = [];
    if (en.csize > 0) steps.push(fs.createReadStream(zipFile, { start: en.data, end: en.data + en.csize - 1 }));
    else steps.push(require('stream').Readable.from([]));
    if (en.method === 8) steps.push(zlib.createInflateRaw());
    steps.push(count, fs.createWriteStream(dest, { flags: 'wx', flush: true }));
    try { await pipeline(...steps); } catch (e) { if (e && e.code === 'ENOSPC') throw e; bad(); }
    if (n !== en.usize || (crc >>> 0) !== en.crc) bad();
    written += n;
  }
  return written;
}

// The zip's unpacked size, read from its directory only.
async function unpackedBytes(zipFile) {
  const fh = await fsp.open(zipFile, 'r');
  try { return (await zipEntries(fh, (await fh.stat()).size)).reduce((n, e) => n + e.usize, 0); } finally { await fh.close(); }
}

const nodeOf = (program, platform = process.platform) => path.join(program, 'node', platform === 'win32' ? 'node.exe' : 'node');
const installerOf = program => path.join(program, 'app', 'packaging', 'install.js');
const watcherIn = program => path.join(program, 'app', 'src', 'app', 'watcher.js');
const versionOf = program => { const v = readJson(path.join(program, 'app', 'package.json')); return v && typeof v.version === 'string' ? v.version : null; };
// Free space, failing closed: a drive whose free space can't be read has none (as src/machine/copy.js).
const spaceOf = (freeBytes, at) => { try { const n = freeBytes(at); return Number.isFinite(n) ? n : -1; } catch { return -1; } };

// The note's build in the courier's own folder, ready to install: `Updates/stage/<version>/program`. Free space first
// (the build, then twice its unpacked size: unpacked here and copied beside the running program), each part and the
// build checked, unpacked, and the package's own version must be the note's. -> { ok: true, program } or
// { ok: false, code }: UPDATE_NO_SPACE (a full disk, also mid-way), UPDATE_SPACE_UNKNOWN, the parts' codes,
// UPDATE_PACKAGE_INVALID, UPDATE_FETCH_FAILED (any other file-system error). Nothing half made stays.
async function stage({ dir, root, note, freeBytes = copy.freeBytes, platform = process.platform, nowMs = 0 }) {
  const at = path.join(ownDir(dir), STAGE, note.version), program = path.join(at, 'program');
  const ready = readJson(path.join(at, READY));
  if (ready && ready.buildSha256 === note.buildSha256 && versionOf(program) === note.version) return { ok: true, program };
  const fail = async code => { await fsp.rm(at, { recursive: true, force: true }).catch(() => {}); return { ok: false, code }; };
  try {
    await fsp.rm(at, { recursive: true, force: true });
    await fsp.mkdir(at, { recursive: true });
    let free = spaceOf(freeBytes, at);
    if (free < 0) return fail('UPDATE_SPACE_UNKNOWN');
    if (free < Math.ceil(note.manifest.build.bytes * 1.1)) return fail('UPDATE_NO_SPACE');
    const zip = path.join(at, BUILD);
    const code = await fetchBuild({ root, version: note.version, manifest: note.manifest, out: zip });
    if (code) return fail(code);
    free = spaceOf(freeBytes, at);
    if (free < 0) return fail('UPDATE_SPACE_UNKNOWN');
    if (free < Math.ceil((await unpackedBytes(zip)) * 2.2)) return fail('UPDATE_NO_SPACE');
    await unzip(zip, at);
    await fsp.rm(zip, { force: true });
  } catch (e) {
    return fail(e && e.code === 'UPDATE_PACKAGE_INVALID' ? e.code : e && e.code === 'ENOSPC' ? 'UPDATE_NO_SPACE' : 'UPDATE_FETCH_FAILED');
  }
  if (versionOf(program) !== note.version || !fs.existsSync(nodeOf(program, platform)) || !fs.existsSync(installerOf(program)) || !fs.existsSync(watcherIn(program)))
    return fail('UPDATE_PACKAGE_INVALID');
  writeJson(path.join(at, READY), { buildSha256: note.buildSha256, atMs: nowMs });
  return { ok: true, program };
}

// The staged release copied beside the running program as `program.new` (and an older `program.old`, two versions
// back, removed), while the courier keeps running: the installer then has nothing long to do between its last check
// and the stop. -> null or a code (UPDATE_NO_SPACE, UPDATE_PREPARE_FAILED).
async function prepare({ dir, program, version, buildSha256 }) {
  const fresh = path.join(dir, 'program.new'), old = path.join(dir, 'program.old'), mark = path.join(ownDir(dir), PREPARED);
  const was = readJson(mark);
  if (was && was.version === version && was.buildSha256 === buildSha256 && preparedOk(dir, version)) return null;
  try {
    fs.rmSync(mark, { force: true });
    fs.rmSync(fresh, { recursive: true, force: true });
    if (fs.existsSync(path.join(dir, 'program'))) fs.rmSync(old, { recursive: true, force: true });
    await copyTreeSafe(program, fresh);
    writeJson(mark, { version, buildSha256 });
    return null;
  } catch (e) {
    try { fs.rmSync(fresh, { recursive: true, force: true }); } catch { /* the next look */ }
    return e && e.code === 'ENOSPC' ? 'UPDATE_NO_SPACE' : 'UPDATE_PREPARE_FAILED';
  }
}
function preparedOk(dir, version, platform = process.platform) {
  const was = readJson(path.join(ownDir(dir), PREPARED)), fresh = path.join(dir, 'program.new');
  return !!(was && was.version === version && versionOf(fresh) === version && fs.existsSync(nodeOf(fresh, platform)) && fs.existsSync(watcherIn(fresh)));
}

// Staged builds no install needs any more (never while an installer runs from one: the caller checks). keep: the
// version a ready note names now. A stage for a version not newer than the one running, older than keep, or
// unfinished goes; a checked stage no note names now stays a day (a look that missed the note is no reason to fetch
// it all again).
async function tidyStage(dir, keep, running, nowMs) {
  let names = [];
  try { names = await fsp.readdir(path.join(ownDir(dir), STAGE)); } catch { return; }
  for (const n of names) {
    if (n === keep) continue;
    const ready = readJson(path.join(ownDir(dir), STAGE, n, READY));
    const go = !isVersion(n) || !up.isNewer(n, running) || !ready || !isTime(ready.atMs) ||
      (keep && up.versionCompare(n, keep) < 0) || nowMs - ready.atMs >= STAGE_KEEP_MS || ready.atMs > nowMs;
    if (go) { try { await fsp.rm(path.join(ownDir(dir), STAGE, n), { recursive: true, force: true }); } catch { /* next time */ } }
  }
}

// ---- I3 and I2 from what the courier keeps on disk ----

// How many of the files the courier has put in this machine's play folders (ondisk.json: its deliveries and his
// restores) are open or playing now: the copy's own open-file test (hard rule 1).
async function openCount({ dir, settings, fileInUse = copy.fileInUse }) {
  const od = await ondisk.loadOnDisk(dir);
  let n = 0;
  for (const r of od.records) {
    const cfg = settings && settings.jobs && settings.jobs[r.job];
    if (!cfg || typeof cfg.folder !== 'string') continue;
    const real = copy.inFolder(cfg.folder, r.savedName);
    try { if (real && fileInUse(real)) n++; } catch { n++; }
  }
  return n;
}

// I1-I3 for the installer, which has no pass of its own: a copy running (the pass's copy marker), the lists applied
// (the courier's Lists folder), when each was last read (reads.json), and the open-file test. -> null or one of up.WAIT.
async function waitFromDisk({ dir, nowMs, fileInUse, alive }) {
  const { setup } = setupStore.loadSetup(dir);
  const boards = setup ? setup.boards : [];
  const applied = {};
  for (const b of boards) {
    const a = await machine.loadApplied(dir, b);
    if (a) applied[b] = core.parseList(a.bytes);
  }
  const { settings } = settingsStore.loadSettings(dir);
  let open = 0;
  const w = up.installWait({ boards, applied, readAtMs: loadReads(dir), nowMs, copying: copyRunning(dir, nowMs, alive), openFiles: () => open });
  if (w) return w;
  open = await openCount({ dir, settings, fileInUse });
  return open > 0 ? up.WAIT.FILE_OPEN : null;
}

// ---- the worker's side: look every 5 minutes, install when allowed ----

// dir: the courier's folder; pass: the delivery pass (src/machine/pass.js: forUpdate(), busy(), forInstall(fn));
// running: this courier's version; readKey(): the pairing key. hooks (tests): now, spawn, freeBytes, fileInUse, read,
// platform, validators, goMs.
function createUpdater({ dir, log, pass, running, readKey, env = process.env, hooks = {} }) {
  const now = hooks.now || (() => Date.now());
  const platform = hooks.platform || process.platform;
  const spawn = hooks.spawn || ((exe, args, opts) => cp.spawn(exe, args, opts));
  const holdMs = (hooks.goMs || GO_MS) + (hooks.goMs ? 0 : LOCK_MARGIN_MS);
  let validators = hooks.validators || null;
  const logged = new Set();          // a code for a version is logged once
  let lastWait = null, busy = false;
  const once = (code, version) => { const k = version + ' ' + code; if (!logged.has(k)) { logged.add(k); log(code); } };
  const waitLog = w => { if (w !== lastWait) { lastWait = w; if (w) log(w); } };
  const dueAt = (note, st, t) => { const d = new Date(t); return up.installDue({ mode: note.mode, now: note.now, localHour: d.getHours(), localDay: localDay(t), lastSafeDay: st.lastSafeDay }); };

  async function gate(inLock) {
    const v = pass.forUpdate();
    let open = 0;
    const w = up.installWait({ boards: v.boards, applied: v.applied, readAtMs: v.readAtMs, nowMs: now(), copying: !inLock && pass.busy(), openFiles: () => open });
    if (w) return w;
    const { settings } = settingsStore.loadSettings(dir);
    open = await openCount({ dir, settings, fileInUse: hooks.fileInUse });
    return open > 0 ? up.WAIT.FILE_OPEN : null;
  }

  // One look. -> what happened, as a code (for tests and the log), or null when there is nothing to do.
  async function look() {
    if (busy) return null;
    busy = true;
    try { return await lookOnce(); } catch (e) { logFault(log, 'UPDATE_LOOK_FAILED', e); return 'UPDATE_LOOK_FAILED'; } finally { busy = false; }
  }

  async function lookOnce() {
    const t = now();
    if (installerAlive(dir, t)) return 'UPDATE_INSTALLER_RUNNING';
    const st = loadState(dir);
    if (st.pending) {
      // Started, and no installer heard from since: it never ran (or died before the swap). Tried again later.
      if (t - st.pending.atMs < PENDING_STALE_MS && st.pending.atMs <= t) return 'UPDATE_INSTALLER_RUNNING';
      noteTry(dir, st.pending.version, t);
      log('UPDATE_NOT_STARTED');
      return 'UPDATE_NOT_STARTED';
    }
    const { setup } = setupStore.loadSetup(dir);
    if (!setup || !setup.installationId) { await tidyStage(dir, null, running, t); return null; }   // not paired: no note is ours
    if (!validators) validators = makeUpdateValidators();
    const r = await scan({ root: setup.root, installationId: setup.installationId, running, failed: st.failed, readKey, validators, read: hooks.read });
    for (const [v, code] of r.codes) once(code, v);
    const note = r.note;
    await tidyStage(dir, note ? note.version : null, running, t);
    if (!note) { waitLog(null); return null; }
    once('UPDATE_READY', note.version);
    if (st.retryAt[note.version] && t < st.retryAt[note.version] && st.retryAt[note.version] - t <= RETRY_AFTER_PART_MS) return 'UPDATE_RETRY_LATER';
    if (!dueAt(note, st, t)) { waitLog('UPDATE_WAIT_NIGHT'); return 'UPDATE_WAIT_NIGHT'; }
    // A first look at I1-I3 before anything is fetched (nothing is downloaded during a hold).
    let w = await gate(false);
    if (w) { waitLog(w); return w; }
    const s = await stage({ dir, root: setup.root, note, freeBytes: hooks.freeBytes, platform, nowMs: t });
    if (!s.ok) { retryLater(dir, note.version, t + RETRY_AFTER_PART_MS); once(s.code, note.version); return s.code; }
    const pc = await prepare({ dir, program: s.program, version: note.version, buildSha256: note.buildSha256 });
    if (pc) { retryLater(dir, note.version, t + RETRY_AFTER_PART_MS); once(pc, note.version); return pc; }
    // I1: no pass runs and none starts, and no Restore copies, from the last check until the courier is stopped.
    return pass.forInstall(async () => {
      const t2 = now();
      // Everything once more, as it is now: the fetch and the copy took a while (I2, I3, the Safe hours, the lists' 24 hours).
      if (!dueAt(note, loadState(dir), t2)) { waitLog('UPDATE_WAIT_NIGHT'); return 'UPDATE_WAIT_NIGHT'; }
      w = await gate(true);
      if (w) { waitLog(w); return w; }
      if (!preparedOk(dir, note.version, platform)) { once('UPDATE_PREPARE_FAILED', note.version); return 'UPDATE_PREPARE_FAILED'; }
      change(dir, x => { x.pending = { version: note.version, atMs: now(), safe: !note.now && note.mode !== 'fast' }; });
      let child;
      try {
        child = spawn(nodeOf(s.program, platform), [installerOf(s.program), '--update'], { cwd: dir, env, detached: true, windowsHide: true, stdio: 'ignore' });
      } catch { child = null; }
      if (!child) { noteTry(dir, note.version, now()); log('UPDATE_NOT_STARTED'); return 'UPDATE_NOT_STARTED'; }
      log('UPDATE_STARTING');
      waitLog(null);
      // The installer now checks once more and stops this courier. The lock is held until it has ended, or until it can
      // no longer stop the courier (it refuses once GO_MS has passed since the pending mark): nothing copies before.
      await new Promise(resolve => {
        const timer = setTimeout(resolve, holdMs);
        if (typeof child.on === 'function') { child.on('exit', () => { clearTimeout(timer); resolve(); }); child.on('error', () => { clearTimeout(timer); resolve(); }); }
        if (typeof child.unref === 'function') child.unref();
      });
      return 'UPDATE_STARTING';
    });
  }

  return { look };
}

module.exports = {
  OWN, HEARTBEAT_MS, HEALTHY_MS, INSTALLER_BEAT_MS, PENDING_STALE_MS, INSTALLER_GONE_MS, GO_MS, LOCK_MARGIN_MS,
  MAX_TRIES, RETRY_AFTER_TRY_MS, RETRY_AFTER_PART_MS, COPY_STALE_MS, READS_STEP_MS, STAGE_KEEP_MS, ZIP_LIMITS,
  loadState, saveState, markFailed, noteTry, waitAgain, retryLater, swapped, installed, clearPending,
  loadReads, saveReads, readsDue, heartbeatMs, writeHeartbeat, readHeartbeat, markCopy, clearCopy, copyRunning,
  writeInstallerBeat, clearInstallerBeat, installerAlive, listVersions, scan, makeUpdateValidators, fetchBuild,
  zipEntries, unzip, unpackedBytes, stage, prepare, preparedOk, tidyStage, openCount, waitFromDisk, createUpdater,
  nodeOf, installerOf, versionOf, localDay,
};
