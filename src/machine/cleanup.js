'use strict';
// Clear out old files…: the files this courier put in a job's folder that no list here names any more, shown to him with
// their sizes, and deleted only when he ticks them and confirms. Nothing here runs by itself.
//
// A file is offered only when every one of these holds, and all are looked at again just before it is deleted:
//   - the courier's own record says a delivery put it there (ondisk.json; never a restore), and it is still exactly
//     that file (its md5): a file he added or changed is never offered;
//   - every playback system this machine serves has a list, read from Drive within FRESH_MS, and none of them names it;
//   - no button on this machine points at it, his own button edits included, and no restore record names it;
//   - no game is on at any of those playback systems;
//   - when it is deleted: nothing has it open.
// Results carry codes and counts for the log; names go only to his window (hard rule 3).
const fsp = require('fs').promises, crypto = require('crypto');
const jobs = require('../core/jobs.js');
const restoreRule = require('../core/restore.js');
const copy = require('./copy.js');
const ondisk = require('./ondisk.js');

const FRESH_MS = 24 * 60 * 60 * 1000;
const MAX_FILES = 500;                       // shown at once; the rest come once these are gone
const low = s => String(s).toLowerCase();    // Windows: names compare without case

const idOf = f => crypto.createHash('sha256').update([f.job, f.folder, low(f.savedName), f.md5, f.size, f.mtimeMs].join('\n')).digest('hex').slice(0, 24);

// Why nothing can be offered now, or null. served: the board keys; docs: their applied lists; readAtMs: boardKey -> when read.
function blocked({ settingsProblem, served, docs, readAtMs, nowMs }) {
  if (settingsProblem) return 'SETTINGS';
  if (!served.length || served.some(b => !docs.some(d => d.boardKey === b) || !(nowMs - readAtMs[b] < FRESH_MS))) return 'LISTS_OLD';
  if (restoreRule.gameOn(docs, null, nowMs)) return 'GAME_ON';
  return null;
}
// Every name any list here uses, whichever job takes it, and every file a button points at.
function namesInUse(docs, buttons) {
  const out = new Set();
  for (const d of docs) for (const e of d.files) { const n = jobs.savedName(e); if (n) out.add(low(n)); }
  for (const b of buttons) for (const x of [...(b.buttons || []), ...(b.toMake || [])]) if (x.fileName) out.add(low(x.fileName));
  return out;
}

// state() -> { settings, settingsProblem, states, served, docs, readAtMs, nowMs }, read afresh each time it is asked.
// buttons() -> Promise<{ problem, boards }> (the pass's buttonsLive).
function cleanup({ dir, state, buttons, hooks = {} }) {
  const inUse = hooks.fileInUse || copy.fileInUse;

  // One recorded delivery as it is on disk now, or null when it isn't offered.
  async function offer(rec, s, used, restored) {
    if (ondisk.sourceOf(rec) !== 'delivery' || used.has(low(rec.savedName)) || restoreRule.findRestored(restored, rec.job, rec.savedName)) return null;
    const st = s.states.find(x => x.job === rec.job);
    if (!st || st.state !== 'ok') return null;
    const folder = s.settings.jobs[rec.job].folder, file = copy.inFolder(folder, rec.savedName);
    if (!file) return null;
    try {
      const f = await fsp.lstat(file);
      if (!f.isFile()) return null;
      if ((await copy.hashes(file)).md5 !== rec.md5) return null;
      const got = { job: rec.job, folder, savedName: rec.savedName, md5: rec.md5, size: f.size, mtimeMs: f.mtimeMs };
      return { id: idOf(got), file, ...got };
    } catch { return null; }
  }
  async function facts() {
    const s = state(), code = blocked(s);
    if (code) return { code };
    const b = await buttons(), restored = await copy.loadRestoredAll(dir);
    if (b.problem || !restored.file || restored.pending.length) return { code: 'NOT_KNOWN' };
    return { code: null, s, boards: b.boards, restored: restored.file };
  }

  // { code, files: [{ id, job, savedName, size, mtimeMs }], more }: biggest first.
  async function list() {
    const f = await facts();
    if (f.code) return { code: f.code, files: [], more: 0 };
    const used = namesInUse(f.s.docs, f.boards), files = [];
    for (const rec of (await ondisk.loadOnDisk(dir)).records) {
      const o = await offer(rec, f.s, used, f.restored);
      if (o) files.push({ id: o.id, job: o.job, savedName: o.savedName, size: o.size, mtimeMs: o.mtimeMs });
    }
    files.sort((a, b) => b.size - a.size || (a.savedName < b.savedName ? -1 : 1));
    return { code: null, files: files.slice(0, MAX_FILES), more: Math.max(0, files.length - MAX_FILES) };
  }

  // Deletes exactly the ids he approved, each only while it is still offered. Called inside the copy lock.
  async function remove(ids) {
    const want = new Set(ids), out = { code: null, removed: 0, bytes: 0, open: 0, kept: 0 };
    const f = await facts();
    if (f.code) return { ...out, code: f.code, kept: want.size };
    for (const rec of (await ondisk.loadOnDisk(dir)).records) {
      const o = await offer(rec, f.s, namesInUse(f.s.docs, f.boards), f.restored);
      if (!o || !want.has(o.id)) continue;
      want.delete(o.id);
      // The lists may have changed, or a game started, since he pressed.
      const s = state();
      if (blocked(s) || namesInUse(s.docs, f.boards).has(low(o.savedName))) { out.kept++; continue; }
      if (inUse(o.file)) { out.open++; continue; }
      try { await fsp.unlink(o.file); } catch { out.open++; continue; }
      out.removed++; out.bytes += o.size;
      try { await ondisk.forgetOnDisk(dir, o.job, o.savedName); } catch { /* the file is gone: never offered again */ }
    }
    out.kept += want.size;
    return out;
  }
  return { list, remove };
}

module.exports = { cleanup, blocked, FRESH_MS, MAX_FILES };
