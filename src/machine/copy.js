'use strict';
// The safe copy (hard rule 2, row C-005). One file into one job's folder:
// opts.replacedVersion: the list version of the file being replaced, when the caller knows it (else null).
// opts.stillGo(): asked just before the swap (after the copy, which can take minutes for a video); false means a game
//   now holds the file (row C-022): the temp file is deleted, the real file untouched, the result HELD.
// opts.stage: get the next version ready only: steps 4 and 5, the checked copy left beside the real file as
//   "<name>.courier-new", which is not looked at or touched (it may be playing). The result is STAGED. A later deliver
//   of the same bytes finds that copy, checks it, and only has to swap; any other deliver deletes it.
// opts.keepNew: with stillGo's HELD, or a file found open only once the copy was made, the checked copy stays beside
//   the real file too (ready: true), so a clip a player keeps repeating is not copied again at every pass.
// INTERNAL_ERROR carries its cause (src/core/fault.js: a code, a source file of the courier's and a line).
//   1. put right anything a crash left (recover);
//   2. the file already there with the right bytes: nothing to do;
//   3. the file to be replaced is open: FILE_IN_USE, nothing touched (hard rule 1);
//   4. free space first: the size plus 10%, plus the old version when Previous is on the same drive: NO_SPACE;
//   5. copy to "<name>.courier-new" in the same folder, flush it to the disk, check its size, MD5 and (when given) SHA-256: CHECKSUM_MISMATCH
//      deletes the temp file and leaves the real file untouched;
//   6. swap: the old file is renamed "<name>.courier-old" (Windows refuses this while a player holds the file: FILE_IN_USE,
//      the temp file deleted), the new one takes the exact name, the old one moves to the courier's Previous folder
//      (Previous/<job>/<YYYY-MM-DD>/) and is recorded in Previous/index.json.
// Results carry closed codes and numbers only: never a path or a file name (hard rule 3).
const fs = require('fs'), fsp = fs.promises, path = require('path'), crypto = require('crypto');
const plan = require('../core/copy.js');
const { JOB_IDS } = require('../core/jobs.js');
const ondisk = require('./ondisk.js');
const store = require('./store.js');
const { causeOf } = require('../core/fault.js');

const PREVIOUS = 'Previous';
const INDEX = 'index.json';
const CHUNK = 1 << 20;

// Windows: opening with no sharing at all fails while anyone else has the file open (a player, an editor).
// Elsewhere there is no such lock to ask for; the swap's rename is the second guard on Windows only.
// Node does not export libuv's UV_FS_O_EXLOCK on Windows, but passes the flag through: its value is libuv's
// (include/uv/win.h, 0x10000000), and the Windows test proves it still takes effect.
const UV_FS_O_EXLOCK = fs.constants.UV_FS_O_EXLOCK || 0x10000000;
function fileInUse(file) {
  const ex = UV_FS_O_EXLOCK;
  if (process.platform !== 'win32') return false;
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | ex); } catch (e) {
    if (e && e.code === 'ENOENT') return false;
    return true;   // EBUSY (sharing violation) or EPERM/EACCES: treat as in use, never touch it
  }
  fs.closeSync(fd);
  return false;
}

function freeBytes(folder) {
  const s = fs.statfsSync(folder);
  return Number(s.bavail) * Number(s.bsize);
}

async function sameDrive(a, b) { return (await fsp.stat(a)).dev === (await fsp.stat(b)).dev; }

// A player that repeats a video lets go of it for a moment between rounds, so one look can find it free. Before a swap it
// must be free at every one of FREE_LOOKS looks, FREE_GAP_MS apart.
const FREE_LOOKS = 4, FREE_GAP_MS = 400;
const wait = ms => new Promise(r => setTimeout(r, process.platform === 'win32' ? ms : 0));   // no lock to look for elsewhere
async function staysFree(file, hooks) {
  for (let i = 0; i < FREE_LOOKS; i++) {
    if (i) await hooks.wait(FREE_GAP_MS);
    if (hooks.fileInUse(file)) return false;
  }
  return true;
}

const DEFAULT_HOOKS = { fileInUse, freeBytes, sameDrive, wait, flush: store.flushFile, rename: fsp.rename, beforeSwap: () => {}, betweenRenames: () => {} };
const hooksOf = h => ({ ...DEFAULT_HOOKS, ...(h || {}) });
const IN_USE_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

// Hashes of a file, remembered while its size, change time and identity stay the same, so a pass does not reread a
// large video that is already right (the show machine stays light, hard rule 4).
const hashCache = new Map();
const CACHE_MAX = 5000;
const hashKey = (file, st) => [file, st.size, st.mtimeMs, st.ctimeMs, st.ino, st.dev].join('|');
function remember(key, h) {
  if (hashCache.size >= CACHE_MAX) hashCache.delete(hashCache.keys().next().value);
  hashCache.set(key, h);
}
// The hashes when they are already known, else null (never a read).
async function knownHashes(file) { return hashCache.get(hashKey(file, await fsp.stat(file))) || null; }
async function hashes(file) {
  const st = await fsp.stat(file);
  const key = hashKey(file, st);
  const hit = hashCache.get(key);
  if (hit) return hit;
  const h = await readHashes(file);
  if (hashKey(file, await fsp.stat(file)) === key) remember(key, h);   // never a file that changed while it was read
  return h;
}

async function readHashes(file) {
  const md5 = crypto.createHash('md5'), sha = crypto.createHash('sha256');
  let size = 0;
  const fh = await fsp.open(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(CHUNK);
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, CHUNK, null);
      if (bytesRead === 0) break;
      size += bytesRead;
      md5.update(buf.subarray(0, bytesRead)); sha.update(buf.subarray(0, bytesRead));
    }
  } finally { await fh.close(); }
  return { size, md5: md5.digest('hex'), sha256: sha.digest('hex') };
}

const matches = (h, expect) => h.size === expect.size && h.md5 === expect.md5 && (expect.sha256 === null || expect.sha256 === undefined || h.sha256 === expect.sha256);

async function statOrNull(p) {
  try { return await fsp.stat(p); } catch (e) { if (e && e.code === 'ENOENT') return null; throw e; }
}
async function unlinkQuiet(p) { try { await fsp.unlink(p); } catch { /* already gone */ } }

// ---- Previous: the index and the files kept in it ----

const previousRoot = courierDir => path.join(courierDir, PREVIOUS);

async function loadIndex(courierDir) {
  let text;
  try { text = await store.read(path.join(previousRoot(courierDir), INDEX)); } catch (e) {
    if (e && e.code === 'ENOENT') return { index: plan.emptyIndex(), problem: null };
    return { index: null, problem: 'PREVIOUS_UNREADABLE' };
  }
  let v;
  try { v = JSON.parse(text); } catch { return { index: null, problem: 'PREVIOUS_UNREADABLE' }; }
  const idx = plan.checkIndex(v);
  return idx ? { index: idx, problem: null } : { index: null, problem: 'PREVIOUS_INVALID' };
}

async function saveIndex(courierDir, index) {
  if (!plan.checkIndex(index)) throw new Error('PREVIOUS_INVALID');
  await store.write(path.join(previousRoot(courierDir), INDEX), JSON.stringify(index, null, 2) + '\n');
}

const relPath = (courierDir, rel) => path.join(previousRoot(courierDir), ...rel.split('/'));

// Rename, or copy then delete when Previous is on another drive. A copy that fails part way deletes what it wrote
// (never a file that was already there: the copy refuses to overwrite, EEXIST), and so does a copy whose source
// can't then be deleted. `ops` is for tests.
async function moveFile(from, to, ops = fsp) {
  try { await store.retry(() => ops.rename(from, to)); return; } catch (e) { if (!e || e.code !== 'EXDEV') throw e; }
  try { await ops.copyFile(from, to, fs.constants.COPYFILE_EXCL); await store.flushFile(to); } catch (e) {
    if (!e || e.code !== 'EEXIST') { try { await ops.unlink(to); } catch { /* nothing written */ } }
    throw e;
  }
  // The source can't go (in use): remove the copy just made, so Previous never holds a file the index doesn't list;
  // the source stays as "<name>.courier-old" and recover keeps it on a later pass.
  try { await ops.unlink(from); } catch (e) {
    try { await ops.unlink(to); } catch { /* left as is */ }
    throw e;
  }
}

// The path of `name` in `folder`, only when the name is a bare file name sitting directly in that folder (row C-017).
function inFolder(folder, name) {
  if (!plan.safeName(name)) return null;
  const dir = path.resolve(folder), p = path.resolve(dir, name);
  return path.dirname(p) === dir && path.basename(p) === name ? p : null;
}

// Keeps `oldFile` (the version just replaced, sitting as "<name>.courier-old") in Previous and records it.
async function keepPrevious(courierDir, oldFile, info, nowMs) {
  const loaded = await loadIndex(courierDir);
  let index = loaded.index;
  if (!index) {
    // A damaged index is set aside (never deleted) and a fresh one started, so deliveries go on.
    const root = previousRoot(courierDir);
    await fsp.rename(path.join(root, INDEX), path.join(root, `${INDEX}.damaged-${nowMs}`));
    index = plan.emptyIndex();
  }
  const day = plan.previousDay(nowMs);
  const dayDir = path.join(previousRoot(courierDir), info.job, day);
  await fsp.mkdir(dayDir, { recursive: true });
  const taken = new Set(await fsp.readdir(dayDir));
  for (const r of index.records) { const [j, d, n] = r.rel.split('/'); if (j === info.job && d === day) taken.add(n); }
  const name = plan.previousName(info.savedName, taken);
  const h = await hashes(oldFile);
  await moveFile(oldFile, path.join(dayDir, name));
  const rec = {
    id: index.nextId, job: info.job, rel: `${info.job}/${day}/${name}`, savedName: info.savedName,
    fileKey: info.fileKey === undefined ? null : info.fileKey, version: info.version === undefined ? null : info.version,
    size: h.size, md5: h.md5, sha256: h.sha256, keptAtMs: nowMs, clearAfterMs: null,
  };
  await saveIndex(courierDir, { ...index, nextId: index.nextId + 1, records: [...index.records, rec] });
  return rec.id;
}

// ---- recover: what a crash between two steps can leave in the destination folder ----

// "<name>.courier-new" alone: a copy never swapped in; deleted (the real file was never touched).
// "<name>.courier-old" without "<name>": a crash between the swap's renames; the old file goes back to its name.
// "<name>.courier-old" with "<name>": the swap finished; the old version goes to Previous.
// ctx.keepNew: the "<name>.courier-new" is left for the caller, who checks it.
async function recover(folder, savedName, ctx) {
  if (!inFolder(folder, savedName)) return 'bad_name';
  const real = path.join(folder, savedName), tmp = path.join(folder, plan.tempName(savedName)), old = path.join(folder, plan.oldName(savedName));
  if (!ctx.keepNew) await unlinkQuiet(tmp);
  if (!(await statOrNull(old))) return 'clean';
  if (!(await statOrNull(real))) { await store.retry(() => fsp.rename(old, real)); return 'put_back'; }
  await keepPrevious(ctx.courierDir, old, { job: ctx.job, savedName, fileKey: ctx.fileKey, version: null }, ctx.nowMs);
  return 'kept';
}

// ---- deliver: one file into one job's folder ----

// job: a job id; folder: the job's folder; savedName: board-list.md's saved name; source: the file to copy (Drive for
// desktop's copy, already matching the list, C-003); expect: { size, md5, sha256 } from the list.
async function deliver(opts) {
  const { job, folder, savedName, source, expect, courierDir, nowMs } = opts;
  const hooks = hooksOf(opts.hooks);
  const out = (ok, code, extra) => ({ ok, code, job, ...extra });
  if (!JOB_IDS.includes(job)) throw new Error('unknown job');
  if (!inFolder(folder, savedName)) return out(false, 'BAD_NAME');
  try {
    const st = await statOrNull(folder);
    if (!st || !st.isDirectory()) return out(false, 'FOLDER_MISSING');
    await recover(folder, savedName, { courierDir, job, savedName, fileKey: opts.fileKey, version: opts.version, nowMs, keepNew: true });

    const real = path.join(folder, savedName), tmp = path.join(folder, plan.tempName(savedName)), old = path.join(folder, plan.oldName(savedName));
    const cur = await statOrNull(real);
    // A copy left ready beside it (opts.stage), or by a stop part way: kept only when it is exactly what is wanted.
    const left = await statOrNull(tmp);
    const isReady = !!left && left.size === expect.size && matches(await hashes(tmp), expect);
    if (left && !isReady) await unlinkQuiet(tmp);
    if (!opts.stage) {
      if (cur && cur.size === expect.size && matches(await hashes(real), expect)) { await unlinkQuiet(tmp); return out(true, 'ALREADY_THERE'); }
      if (cur && hooks.fileInUse(real)) return out(false, 'FILE_IN_USE');
    } else if (isReady) return out(true, 'STAGED');

    const prevRoot = previousRoot(courierDir);
    await fsp.mkdir(prevRoot, { recursive: true });
    const oneDrive = cur ? await hooks.sameDrive(folder, prevRoot) : false;
    const needed = plan.neededBytes(expect.size, cur && oneDrive ? cur.size : 0);
    const free = hooks.freeBytes(folder);
    if (!isReady && !plan.hasRoom(needed, free)) return out(false, 'NO_SPACE', { neededBytes: needed, freeBytes: free });
    // Previous on another drive: that drive must hold the old version (row C-017).
    if (cur && !oneDrive) {
      const prevFree = hooks.freeBytes(prevRoot);
      if (!plan.hasRoom(cur.size, prevFree)) return out(false, 'NO_SPACE', { neededBytes: cur.size, freeBytes: prevFree });
    }

    if (!isReady) {
      try { await fsp.copyFile(source, tmp); } catch (e) {
        await unlinkQuiet(tmp);
        if (e && (e.code === 'EACCES' || e.code === 'EPERM' || e.code === 'EROFS')) return out(false, 'FOLDER_NOT_WRITABLE');
        if (e && e.code === 'ENOSPC') return out(false, 'NO_SPACE', { neededBytes: needed, freeBytes: free });
        throw e;
      }
    }
    // On the disk before it can take the real name: a power cut must never leave a video of the right size full of zeros,
    // which known.json would then vouch for.
    try { await hooks.flush(tmp); } catch (e) {
      await unlinkQuiet(tmp);
      if (e && e.code === 'ENOSPC') return out(false, 'NO_SPACE', { neededBytes: needed, freeBytes: free });
      throw e;
    }
    if (!isReady && !matches(await hashes(tmp), expect)) { await unlinkQuiet(tmp); return out(false, 'CHECKSUM_MISMATCH'); }
    if (opts.stage) return out(true, 'STAGED');
    const checked = await hashes(tmp), was = await fsp.stat(tmp);

    const inUse = async () => { if (!opts.keepNew) await unlinkQuiet(tmp); return out(false, 'FILE_IN_USE', opts.keepNew ? { ready: true } : {}); };

    await hooks.beforeSwap();
    if (cur && !(await staysFree(real, hooks))) return inUse();
    if (opts.stillGo && !(await opts.stillGo())) { if (!opts.keepNew) await unlinkQuiet(tmp); return out(false, 'HELD'); }
    if (cur) {
      if (hooks.fileInUse(real)) return inUse();
      try { await fsp.rename(real, old); } catch (e) {
        if (e && IN_USE_CODES.has(e.code)) return inUse();
        await unlinkQuiet(tmp);
        throw e;
      }
      await hooks.betweenRenames();
    }
    // A virus scanner looking at the new file refuses this for a moment: tried again, so the real name is not left empty.
    try { await store.retry(() => hooks.rename(tmp, real)); } catch (e) {
      if (cur) await store.retry(() => hooks.rename(old, real));
      await unlinkQuiet(tmp);
      throw e;
    }
    // The same file under its new name: known, so the next pass never rereads it.
    try { const st = await fsp.stat(real); if (st.ino === was.ino && st.size === was.size && st.mtimeMs === was.mtimeMs) remember(hashKey(real, st), checked); } catch { /* read again */ }
    // The new file is in place: a failure keeping the old one leaves it as "<name>.courier-old" for the next pass
    // (recover) and is reported as previousProblem, never swallowed (row C-017).
    let previousId = null;
    if (cur) {
      try { previousId = await keepPrevious(courierDir, old, { job, savedName, fileKey: opts.fileKey, version: opts.replacedVersion === undefined ? null : opts.replacedVersion }, nowMs); } catch (e) {
        return out(true, 'DELIVERED', { replaced: true, previousId: null, previousProblem: e && e.code === 'ENOSPC' ? 'NO_SPACE' : 'INTERNAL_ERROR' });
      }
    }
    return out(true, 'DELIVERED', { replaced: !!cur, previousId });
  } catch (e) {
    return out(false, 'INTERNAL_ERROR', { cause: causeOf(e) });
  }
}

// The list version of the file now in the job's folder under `savedName` (src/machine/ondisk.js: the record whose md5
// is the file's real md5), or null when not known. Given to deliver as `replacedVersion`, so the version kept in
// Previous carries its version (rows C-018, C-022).
async function replacedVersionOf(courierDir, job, folder, savedName) {
  const real = inFolder(folder, savedName);
  if (!real) return null;
  try {
    if (!(await statOrNull(real))) return null;
    const r = ondisk.onDiskFor(await ondisk.loadOnDisk(courierDir), job, savedName, (await hashes(real)).md5);
    return r ? r.version : null;
  } catch { return null; }
}

// Deletes the copy got ready beside `savedName` (opts.stage) when no list wants that file any more. The caller gives
// only what it got ready itself, so a file of his own with such a name is never touched. True when nothing is left.
async function dropStaged(folder, savedName) {
  if (!inFolder(folder, savedName)) return true;
  try { await fsp.unlink(path.join(folder, plan.tempName(savedName))); return true; } catch (e) { return !!e && e.code === 'ENOENT'; }
}

// ---- Restore a previous version… ----

// The kept versions he can pick from, newest first (shown in the tray window, C-009; never logged).
async function listPrevious(courierDir) {
  const { index, problem } = await loadIndex(courierDir);
  if (!index) return { problem, versions: [] };
  const versions = index.records.slice().sort((a, b) => b.keptAtMs - a.keptAtMs || b.id - a.id)
    .map(r => ({ id: r.id, job: r.job, savedName: r.savedName, fileKey: r.fileKey, version: r.version, keptAtMs: r.keptAtMs, md5: r.md5 }));
  return { problem: null, versions };
}

// Puts kept version `id` back into the job's folder by the same safe copy (the version it replaces goes to Previous
// in turn). Only the courier's own kept copy is removed afterwards.
async function restore(opts) {
  const { courierDir, id, folder, nowMs } = opts;
  const { index } = await loadIndex(courierDir);
  const rec = index && index.records.find(r => r.id === id);
  if (!rec) return { ok: false, code: 'NOT_FOUND', job: null };
  const kept = relPath(courierDir, rec.rel);
  const r = await deliver({
    job: rec.job, folder, savedName: rec.savedName, source: kept,
    expect: { size: rec.size, md5: rec.md5, sha256: rec.sha256 }, courierDir, nowMs,
    fileKey: rec.fileKey, replacedVersion: await replacedVersionOf(courierDir, rec.job, folder, rec.savedName), hooks: opts.hooks,
  });
  if (!r.ok) return r;
  // What is on the machine now: the restored version (the delivery pass reports it, row C-022). Only a hint: a
  // record that can't be written leaves the restore standing.
  try { await ondisk.recordOnDisk(courierDir, { job: rec.job, savedName: rec.savedName, fileKey: rec.fileKey, version: rec.version, md5: rec.md5, source: 'restore' }); } catch { /* not known */ }
  const now = (await loadIndex(courierDir)).index;
  if (now) {
    await saveIndex(courierDir, { ...now, records: now.records.filter(x => x.id !== id) });
    await unlinkQuiet(kept);
  }
  return { ...r, code: 'RESTORED' };
}

// ---- what he restored (row C-018): restored.json in the courier's folder, one record per job and saved name ----

const RESTORED = 'restored.json';
const restoredRule = require('../core/restore.js');

async function loadRestored(courierDir) {
  let text;
  try { text = await store.read(path.join(courierDir, RESTORED)); } catch (e) {
    if (e && e.code === 'ENOENT') return { file: restoredRule.emptyRestored(), problem: null };
    return { file: null, problem: 'RESTORED_UNREADABLE' };
  }
  let v;
  try { v = JSON.parse(text); } catch { return { file: null, problem: 'RESTORED_UNREADABLE' }; }
  const f = restoredRule.checkRestored(v);
  return f ? { file: f, problem: null } : { file: null, problem: 'RESTORED_INVALID' };
}

const writeJson = (courierDir, name, value) => store.write(path.join(courierDir, name), JSON.stringify(value, null, 2) + '\n');

// Keeps `rec` (restore.js restoredRecord) in place of any earlier one for that file. A damaged file is never set
// aside here (row C-023): its records could be his earlier restores, so the record waits in restored.pending.json,
// deliveries stay paused, and only his "Keep the files as they are now" press (resetRestored) sets it aside.
async function recordRestored(courierDir, rec) {
  const loaded = await loadRestored(courierDir);
  if (!loaded.file) throw new Error('RESTORED_DAMAGED');
  const next = restoredRule.withRestored(loaded.file, rec);
  if (!restoredRule.checkRestored(next)) throw new Error('RESTORED_INVALID');
  await writeJson(courierDir, RESTORED, next);
}

// ---- a restore not saved yet (row C-023): restored.pending.json, written before the restore swaps ----
// The window writes the record here first, then restores, then saves it in restored.json and takes it out of here. A
// worker that stops in between leaves it here: the delivery pass obeys it, pauses every delivery until it is saved,
// and saves it at its next pass. Same shape as restored.json.

const PENDING = 'restored.pending.json';

async function loadPending(courierDir) {
  let text;
  try { text = await store.read(path.join(courierDir, PENDING)); } catch (e) {
    if (e && e.code === 'ENOENT') return { file: restoredRule.emptyRestored(), problem: null };
    return { file: null, problem: 'RESTORE_PENDING_UNREADABLE' };
  }
  let v;
  try { v = JSON.parse(text); } catch { return { file: null, problem: 'RESTORE_PENDING_UNREADABLE' }; }
  const f = restoredRule.checkRestored(v);
  return f ? { file: f, problem: null } : { file: null, problem: 'RESTORE_PENDING_UNREADABLE' };
}

// Before the swap: a pending file that doesn't read is never overwritten (the restore is then refused).
async function notePending(courierDir, rec) {
  const { file } = await loadPending(courierDir);
  if (!file) throw new Error('RESTORE_PENDING_UNREADABLE');
  const next = restoredRule.withRestored(file, rec);
  if (!restoredRule.checkRestored(next)) throw new Error('RESTORED_INVALID');
  await writeJson(courierDir, PENDING, next);
}

// The record is saved in restored.json (or the restore didn't happen): out of the pending file, which goes when empty.
async function clearPending(courierDir, job, savedName) {
  const { file } = await loadPending(courierDir);
  if (!file) return false;
  const next = restoredRule.withoutRestored(file, job, savedName);
  if (next.records.length) await writeJson(courierDir, PENDING, next);
  else await unlinkQuiet(path.join(courierDir, PENDING));
  return true;
}

// Restored records as the pass obeys them: restored.json with any pending record on top. problem: the first file
// that doesn't read (RESTORED_UNREADABLE, RESTORED_INVALID, RESTORE_PENDING_UNREADABLE); pending: records not saved yet.
async function loadRestoredAll(courierDir) {
  const main = await loadRestored(courierDir), pend = await loadPending(courierDir);
  const problem = main.problem || pend.problem || null;
  let file = main.file;
  if (file && pend.file) for (const r of pend.file.records) file = restoredRule.withRestored(file, r);
  return { file: problem ? null : file, problem, pending: pend.file ? pend.file.records : [] };
}

// His "Keep the files as they are now and carry on" (row C-023): a damaged restored.json and a damaged pending file
// are set aside (`<name>.damaged-<ms>`, never deleted), and a fresh restored.json is written from what still reads,
// the records rebuilt from what is on the machine (restore.js rebuildRestored), and the pending records on top. The
// pending file goes only once the new restored.json is written.
async function resetRestored(courierDir, rebuilt, nowMs) {
  const main = await loadRestored(courierDir), pend = await loadPending(courierDir);
  let file = main.file || restoredRule.emptyRestored();
  for (const r of rebuilt) if (!restoredRule.findRestored(file, r.job, r.savedName)) file = restoredRule.withRestored(file, r);
  for (const r of (pend.file ? pend.file.records : [])) file = restoredRule.withRestored(file, r);
  if (!restoredRule.checkRestored(file)) throw new Error('RESTORED_INVALID');
  if (!main.file) await fsp.rename(path.join(courierDir, RESTORED), path.join(courierDir, `${RESTORED}.damaged-${nowMs}`));
  if (!pend.file) await fsp.rename(path.join(courierDir, PENDING), path.join(courierDir, `${PENDING}.damaged-${nowMs}`));
  await writeJson(courierDir, RESTORED, file);
  await unlinkQuiet(path.join(courierDir, PENDING));
  return { records: file.records.length, rebuilt: rebuilt.length, setAside: (main.file ? 0 : 1) + (pend.file ? 0 : 1) };
}

// A newer version was delivered over a restored file: its record goes (row C-022). A damaged or missing file has
// nothing to forget.
async function forgetRestored(courierDir, job, savedName) {
  const { file } = await loadRestored(courierDir);
  if (!file || !restoredRule.findRestored(file, job, savedName)) return false;
  await writeJson(courierDir, RESTORED, restoredRule.withoutRestored(file, job, savedName));
  return true;
}

// ---- clearing Previous: after the next event using the file, and at the school-year rollover (decision H) ----

// list: the board list just applied. Returns { cleared } (a count). A damaged index clears nothing.
// The new index is written first (without the versions about to go), then the files are deleted, so a failure to
// write it deletes nothing; a delete that fails puts its record back, due now, for the next pass (row C-017).
async function tidyPrevious(courierDir, list, nowMs) {
  const loaded = await loadIndex(courierDir);
  if (!loaded.index) return { cleared: 0, problem: loaded.problem };
  const dated = plan.datePrevious(loaded.index, list);
  const go = plan.previousToClear(dated, list.schoolYear, nowMs);
  const going = new Set(go.records.map(r => r.id));
  const index = { ...dated, schoolYear: plan.nextSchoolYear(dated.schoolYear, list.schoolYear), records: dated.records.filter(r => !going.has(r.id)) };
  if (JSON.stringify(index) !== JSON.stringify(loaded.index)) await saveIndex(courierDir, index);   // asked at every pass
  const stuck = [];
  for (const r of go.records) {
    try { await fsp.unlink(relPath(courierDir, r.rel)); } catch (e) {
      if (!e || e.code !== 'ENOENT') stuck.push({ ...r, clearAfterMs: r.clearAfterMs === null ? nowMs : Math.min(r.clearAfterMs, nowMs) });
    }
  }
  if (stuck.length) await saveIndex(courierDir, { ...index, records: [...index.records, ...stuck].sort((a, b) => a.id - b.id) });
  const gone = { size: go.records.length - stuck.length };
  // Empty day folders go too (only folders inside Previous/<job>/).
  for (const job of JOB_IDS) {
    const jd = path.join(previousRoot(courierDir), job);
    let days = [];
    try { days = await fsp.readdir(jd); } catch { continue; }
    for (const d of days) { try { await fsp.rmdir(path.join(jd, d)); } catch { /* not empty */ } }
  }
  return { cleared: gone.size, problem: null };
}

// Dates the kept versions of files that left every list (core dateUnlisted); tidyPrevious clears them when due.
// docs: the applied list of every board this machine serves. Returns how many were dated.
async function tidyUnlisted(courierDir, docs, nowMs) {
  const { index } = await loadIndex(courierDir);
  if (!index) return 0;
  const dated = plan.dateUnlisted(index, docs, nowMs);
  const n = dated.records.filter((r, i) => r !== index.records[i]).length;
  if (n) await saveIndex(courierDir, dated);
  return n;
}

module.exports = { hashCache, knownHashes, dropStaged, deliver, replacedVersionOf, inFolder, restore, listPrevious, loadRestored, recordRestored, forgetRestored, RESTORED, PENDING, loadPending, notePending, clearPending, loadRestoredAll, resetRestored, tidyPrevious, tidyUnlisted, recover, loadIndex, fileInUse, freeBytes, hashes, moveFile, PREVIOUS };
