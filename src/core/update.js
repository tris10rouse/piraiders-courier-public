'use strict';
// Reading a courier update (docs/contract/updates.md, format 1, agreed Dec 4; row C-037): the release manifest
// (`piraiders-courier-release`, M1-M6) and the signed note the Scheduler writes for this machine
// (`piraiders-courier-update`, N1-N8). Pure: no file system, no clock. The schema checks are passed in
// (`validManifest(doc)`, `validNote(doc)`: the machine side compiles release-manifest.schema.json and
// update-note.schema.json with the vendored Ajv, as it does the board list's). Hashing and the HMAC are node:crypto,
// which reads nothing and is the same on every run. When to install (updates.md I1-I5, row C-039) is decided here too, from
// what the machine side passes in (its lists, when each was last read, its clock and whether a copy runs).

const crypto = require('crypto');
const { parseList } = require('./boardlist.js');

const RELEASE_FORMAT = 'piraiders-courier-release';
const NOTE_FORMAT = 'piraiders-courier-update';
const MANIFEST_NAME = 'release-manifest.json';
const NOTE_PREFIX = 'complete-';
const MAX_MANIFEST_BYTES = 65536;
const MAX_NOTE_BYTES = 4096;
const PART_BYTES_MAX = 40000000;

const CODES = Object.freeze({
  MANIFEST_INVALID: 'RELEASE_MANIFEST_INVALID',
  UNREADABLE: 'UPDATE_UNREADABLE', UNKNOWN_FORMAT: 'UPDATE_UNKNOWN_FORMAT', SCHEMA_INVALID: 'UPDATE_SCHEMA_INVALID',
  NOT_MINE: 'UPDATE_NOT_MINE', NAME_MISMATCH: 'UPDATE_NAME_MISMATCH', NOT_AUTHORIZED: 'UPDATE_NOT_AUTHORIZED',
  MANIFEST_MISMATCH: 'UPDATE_MANIFEST_MISMATCH', KIND_UNSUPPORTED: 'UPDATE_KIND_UNSUPPORTED',
});

const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// RFC 8785 (JCS) for what a note holds: objects, strings, booleans, null and safe integers (M1/N1's strict reading
// has already refused anything else, and every lone surrogate).
function jcs(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(jcs).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + jcs(v[k])).join(',') + '}';
}

// M1: at most 65,536 bytes (refused unread above), then the board list's strict JSON (L1: UTF-8, no BOM, no
// duplicate key, safe integers only, no lone surrogate, depth 32).
function strict(bytes, max) {
  if (!Buffer.isBuffer(bytes) || bytes.length > max) return undefined;
  return parseList(bytes);
}

// The manifest's bytes → { ok: true, manifest } or { ok: false, code: 'RELEASE_MANIFEST_INVALID' }.
// M2 is the schema (format, keys, names, version, counts, hashes); M3-M5 are the rules a schema cannot say.
function readManifest(bytes, validManifest) {
  const bad = { ok: false, code: CODES.MANIFEST_INVALID };
  const m = strict(bytes, MAX_MANIFEST_BYTES);
  if (!isObj(m) || m.format !== RELEASE_FORMAT || m.formatVersion !== 1 || !validManifest(m)) return bad;
  // M3: every part 1 byte to partBytesMax, their bytes add up to the build's.
  let sum = 0;
  for (const p of m.parts) { if (p.bytes > m.partBytesMax) return bad; sum += p.bytes; }
  if (sum !== m.build.bytes) return bad;
  // M4: the build's name, the parts' and the pack's, unique ignoring case.
  const names = [m.build.name].concat(m.parts.map(p => p.name), m.pack ? [m.pack.name] : []).map(s => s.toLowerCase());
  if (new Set(names).size !== names.length) return bad;
  // M5: a pack never applies to its own version.
  if (m.pack && m.pack.appliesTo === m.version) return bad;
  return { ok: true, manifest: m };
}

// One version folder of `Courier updates/` as this machine sees it: its name, the bytes of its manifest and of this
// machine's note (`complete-<installationId>.json`, the only note it opens). own: { installationId, keyId, secretHex }
// (the pairing key it holds now; a retired key never verifies). → { result: 'ready', version, commit, buildSha256, kind,
// mode ('fast' | 'safe'), now } or { result: <one of CODES> }. Checked in this order (N1-N8).
function readNote({ folder, noteBytes, manifestBytes }, own, { validNote, validManifest }) {
  const n = strict(noteBytes, MAX_NOTE_BYTES);
  if (n === undefined) return { result: CODES.UNREADABLE };                                            // N1
  if (!isObj(n) || n.format !== NOTE_FORMAT || n.formatVersion !== 1) return { result: CODES.UNKNOWN_FORMAT };   // N2
  if (!validNote(n)) return { result: CODES.SCHEMA_INVALID };                                         // N3
  if (n.installationId !== own.installationId) return { result: CODES.NOT_MINE };                     // N4
  if (folder !== n.version) return { result: CODES.NAME_MISMATCH };                                    // N5
  const body = Object.assign({}, n); delete body.auth;                                                 // N6
  const want = crypto.createHmac('sha256', Buffer.from(own.secretHex, 'hex')).update(Buffer.from(jcs(body), 'utf8')).digest('hex');
  // Constant time (the schema made mac 64 lowercase hex, as want is).
  const got = Buffer.from(String(n.auth.mac), 'latin1'), exp = Buffer.from(want, 'latin1');
  if (n.auth.keyId !== own.keyId || got.length !== exp.length || !crypto.timingSafeEqual(got, exp)) return { result: CODES.NOT_AUTHORIZED };
  const r = Buffer.isBuffer(manifestBytes) ? readManifest(manifestBytes, validManifest) : { ok: false };   // N7
  if (!r.ok || sha256(manifestBytes) !== n.manifestSha256 || r.manifest.version !== n.version ||
      r.manifest.commit !== n.commit || r.manifest.build.sha256 !== n.buildSha256) return { result: CODES.MANIFEST_MISMATCH };
  if (n.kind !== 'full') return { result: CODES.KIND_UNSUPPORTED };                                    // N8
  return { result: 'ready', version: n.version, commit: n.commit, buildSha256: n.buildSha256, kind: n.kind,
    mode: n.mode === 'fast' ? 'fast' : 'safe', now: n.now };
}

// The note's name in its version folder (N4: the courier opens only its own).
function noteName(installationId) { return NOTE_PREFIX + installationId + '.json'; }

// I5: the order of two format 1 versions (X.Y.Z-build.N, M2), as numbers: X, then Y, then Z, then N. → -1, 0 or 1.
// Anything else is not a format 1 version and throws (a caller never orders a version it has not checked).
const VERSION_RE = /^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})-build\.([1-9][0-9]{0,8})$/;
function versionCompare(a, b) {
  const x = VERSION_RE.exec(a), y = VERSION_RE.exec(b);
  if (!x || !y) throw new Error('VERSION_INVALID');
  for (let i = 1; i <= 4; i++) if (+x[i] !== +y[i]) return +x[i] < +y[i] ? -1 : 1;
  return 0;
}

// ---- when to install (updates.md § 5, row C-039) ----

const HOLD_BEFORE_MS = 2 * 60 * 60 * 1000;     // I2: from 2 hours before a window's start (the Engine's Q-079 § 3)
const HOLD_AFTER_MS = 60 * 60 * 1000;          // I2: until 60 minutes after its end (games run long)
const FRESH_MS = 24 * 60 * 60 * 1000;          // I2: every served board's list read within the last 24 hours
const LOOK_MS = 5 * 60 * 1000;                 // I4: Courier updates/ is looked at least every 5 minutes
const START_WAIT_MS = 5 * 60 * 1000;           // I6: no worker heartbeat within 5 minutes: back to the version before
const SAFE_FROM_HOUR = 1, SAFE_UNTIL_HOUR = 5; // I4: Safe installs between 1:00 and 5:00 am on the machine's clock

// Why an install can't start now (one fixed code each, I7), checked in this order; null means it may.
const WAIT = Object.freeze({
  COPY: 'UPDATE_WAIT_COPY', NO_LIST: 'UPDATE_WAIT_NO_LIST', LIST_STALE: 'UPDATE_WAIT_LIST_STALE',
  HOLD: 'UPDATE_WAIT_HOLD', FILE_OPEN: 'UPDATE_WAIT_FILE_OPEN',
});

// I2's hold: true while nowMs is from 2 hours before the start of any window in these lists until 60 minutes after its
// end. Send now plays no part (it is for one file, never the courier itself). A window whose times don't read holds.
function inHold(lists, nowMs) {
  for (const l of lists) {
    for (const w of (l && Array.isArray(l.windows) ? l.windows : [])) {
      const start = Date.parse(w && w.start), end = Date.parse(w && w.end);
      if (!Number.isFinite(start) || !Number.isFinite(end)) return true;
      if (nowMs >= start - HOLD_BEFORE_MS && nowMs < end + HOLD_AFTER_MS) return true;
    }
  }
  return false;
}

// I1-I3. boards: the board keys this machine serves; applied: boardKey -> the newest applied list; readAtMs: boardKey
// -> when its list.json was last read from Drive (applied, or the same bytes seen again); copying: a copy runs now;
// openFiles(): how many of the files the courier put in the play folders are open or playing (asked last, only when
// everything else allows). -> null (may install) or one of WAIT.
function installWait({ boards, applied, readAtMs, nowMs, copying, openFiles }) {
  if (!Number.isSafeInteger(nowMs)) throw new Error('bad time');
  if (copying) return WAIT.COPY;                                                     // I1
  const served = Array.isArray(boards) ? boards : [];
  // A machine that serves no board at all (not set up yet) has nothing to protect.
  for (const b of served) if (!applied || !applied[b]) return WAIT.NO_LIST;          // I2: no list yet
  for (const b of served) {                                                          // I2: lists it can trust
    const at = readAtMs ? readAtMs[b] : undefined;
    if (!Number.isSafeInteger(at) || at > nowMs || nowMs - at >= FRESH_MS) return WAIT.LIST_STALE;
  }
  if (inHold(served.map(b => applied[b]), nowMs)) return WAIT.HOLD;                  // I2: the hold
  if (typeof openFiles === 'function' && openFiles() > 0) return WAIT.FILE_OPEN;     // I3
  return null;
}

// I4: is a ready note due now? mode 'fast' or Update now (now true): at the first moment I1-I3 allow. Safe: between
// 1:00 and 5:00 am on the machine's clock (localHour 0-23), at most one a night (localDay 'YYYY-MM-DD' against the
// night of the last Safe install, lastSafeDay).
function installDue({ mode, now, localHour, localDay, lastSafeDay }) {
  if (now === true || mode === 'fast') return true;
  return localHour >= SAFE_FROM_HOUR && localHour < SAFE_UNTIL_HOUR && localDay !== lastSafeDay;
}

// I5: is this version newer than the one running? A running version that is not format 1 (a package built by hand,
// without a release's number) is older than every release.
function isNewer(version, running) {
  if (!VERSION_RE.test(version)) return false;
  return !VERSION_RE.test(running) || versionCompare(version, running) > 0;
}

// I5 and I6: of the ready notes, the newest that is newer than the running version and never failed here (a version
// that went back is never tried again). -> one of the notes, or null.
function pickNote(ready, running, failed) {
  const gone = new Set(Array.isArray(failed) ? failed : []);
  const ok = (ready || []).filter(n => n && n.result === 'ready' && isNewer(n.version, running) && !gone.has(n.version));
  ok.sort((a, b) => versionCompare(b.version, a.version));
  return ok[0] || null;
}

module.exports = {
  HOLD_BEFORE_MS, HOLD_AFTER_MS, FRESH_MS, LOOK_MS, START_WAIT_MS, SAFE_FROM_HOUR, SAFE_UNTIL_HOUR, WAIT,
  inHold, installWait, installDue, isNewer, pickNote,
  RELEASE_FORMAT, NOTE_FORMAT, MANIFEST_NAME, NOTE_PREFIX, MAX_MANIFEST_BYTES, MAX_NOTE_BYTES, PART_BYTES_MAX, CODES,
  jcs, readManifest, readNote, noteName, versionCompare, VERSION_RE,
};
