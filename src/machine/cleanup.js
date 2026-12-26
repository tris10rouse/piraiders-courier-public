'use strict';
// Clear out old files…: the files this courier put in a job's folder that no list here names any more, and the kept
// versions a newer file replaced, shown to him with their sizes, and deleted only when he ticks them and confirms.
// Nothing here runs by itself: a file stays all season, also when its game is over, and those from before the last
// rollover are shown first (season.js).
//
// A file is offered only when every one of these holds, and all are looked at again just before it is deleted:
//   - the courier's own record says a delivery put it there (ondisk.json; never a restore), and it is still exactly
//     that file (its md5): a file he added or changed is never offered;
//   - every playback system this machine serves has a list, read from Drive within FRESH_MS, and none of them names it;
//   - no button on this machine points at it, his own button edits included, and no restore record names it;
//   - he has not marked it in the Scheduler to stay (stay.js), and those marks are known;
//   - no game is on at any of those playback systems;
//   - when it is deleted: nothing has it open.
// A kept version is in the courier's own Previous folder, so only the lists, the marks, the game and the open file
// count for it.
// Results carry codes and counts for the log; names go only to his window (hard rule 3).
const fsp = require('fs').promises, crypto = require('crypto');
const jobs = require('../core/jobs.js');
const restoreRule = require('../core/restore.js');
const copy = require('./copy.js');
const ondisk = require('./ondisk.js');
const plan = require('../core/copy.js');
const seasons = require('./season.js');

const FRESH_MS = 24 * 60 * 60 * 1000;
const MAX_FILES = 500;                       // shown at once; the rest come once these are gone
const low = s => String(s).toLowerCase();    // Windows: names compare without case

const NO_SEASON = { schoolYear: null, sinceMs: 0, told: false };
const idOf = f => crypto.createHash('sha256').update([f.job, f.folder, low(f.savedName), f.md5, f.size, f.mtimeMs].join('\n')).digest('hex').slice(0, 24);

// Why nothing can be offered now, or null. served: the board keys; docs: their applied lists; readAtMs: boardKey -> when read.
function blocked({ settingsProblem, served, docs, readAtMs, stay, nowMs }) {
  if (settingsProblem) return 'SETTINGS';
  if (!served.length || served.some(b => !docs.some(d => d.boardKey === b) || !(nowMs - readAtMs[b] < FRESH_MS))) return 'LISTS_OLD';
  if (!stay) return 'NOT_KNOWN';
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

// state() -> { settings, settingsProblem, states, served, docs, readAtMs, stay (marked md5s, or null: not known), nowMs }, read afresh each time it is asked.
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
      return { id: idOf(got), file, ...got, replacedAtMs: null, last: plan.fromLastSeason(s.season, rec.year) };
    } catch { return null; }
  }
  const keptOffer = (rec, s) => ({ id: idOf({ job: rec.job, folder: rec.rel, savedName: rec.savedName, md5: rec.md5, size: rec.size, mtimeMs: rec.keptAtMs }),
    file: rec.file, job: rec.job, savedName: rec.savedName, size: rec.size, mtimeMs: rec.keptAtMs, replacedAtMs: rec.keptAtMs, last: plan.keptLastSeason(s.season, rec.keptAtMs) });
  async function facts() {
    const s = state(), code = blocked(s);
    if (code) return { code };
    try { s.season = await seasons.loadSeason(dir) || NO_SEASON; } catch { return { code: 'NOT_KNOWN' }; }
    const b = await buttons(), restored = await copy.loadRestoredAll(dir);
    if (b.problem || !restored.file || restored.pending.length) return { code: 'NOT_KNOWN' };
    return { code: null, s, boards: b.boards, restored: restored.file };
  }

  // stay: how many he marked to stay, which are not in files.
  // { code, files: [{ id, job, savedName, size, mtimeMs, replacedAtMs, last }], more, stay, lastSeason }: last season's first, then the
  // biggest. replacedAtMs: when a newer file took its place, or null; lastSeason: { files, bytes } of every one with last.
  async function list() {
    const f = await facts();
    if (f.code) return { code: f.code, files: [], more: 0, stay: 0, lastSeason: null };
    const used = namesInUse(f.s.docs, f.boards), files = [];
    let stay = 0;
    for (const rec of (await ondisk.loadOnDisk(dir)).records) {
      const o = await offer(rec, f.s, used, f.restored);
      if (o && f.s.stay.has(rec.md5)) stay++; else if (o) files.push(o);
    }
    for (const rec of await copy.keptVersions(dir)) { if (f.s.stay.has(rec.md5)) stay++; else files.push(keptOffer(rec, f.s)); }
    files.sort((a, b) => b.last - a.last || b.size - a.size || (a.savedName < b.savedName ? -1 : 1));
    const old = files.filter(o => o.last), shown = files.slice(0, MAX_FILES).map(({ id, job, savedName, size, mtimeMs, replacedAtMs, last }) => ({ id, job, savedName, size, mtimeMs, replacedAtMs, last }));
    return { code: null, files: shown, more: files.length - shown.length, stay, lastSeason: { files: old.length, bytes: old.reduce((n, o) => n + o.size, 0) } };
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
      if (blocked(s) || s.stay.has(rec.md5) || namesInUse(s.docs, f.boards).has(low(o.savedName))) { out.kept++; continue; }
      if (inUse(o.file)) { out.open++; continue; }
      try { await fsp.unlink(o.file); } catch { out.open++; continue; }
      out.removed++; out.bytes += o.size;
      try { await ondisk.forgetOnDisk(dir, o.job, o.savedName); } catch { /* the file is gone: never offered again */ }
    }
    for (const rec of await copy.keptVersions(dir)) {
      const o = keptOffer(rec, f.s);
      if (!want.delete(o.id)) continue;
      const s = state();
      if (blocked(s) || s.stay.has(rec.md5)) { out.kept++; continue; }
      if (inUse(o.file) || !(await copy.dropKept(dir, rec))) { out.open++; continue; }
      out.removed++; out.bytes += o.size;
    }
    out.kept += want.size;
    return out;
  }
  return { list, remove };
}

module.exports = { cleanup, blocked, FRESH_MS, MAX_FILES };
