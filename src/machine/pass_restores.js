'use strict';
// What the delivery pass (src/machine/pass.js) keeps about his restores (rows C-018, C-022, C-023): the record written
// around each one, why deliveries are paused while such a record is damaged or not saved, and his way out.
const fs = require('fs');
const jobs = require('../core/jobs.js');
const restoreRule = require('../core/restore.js');
const copy = require('./copy.js');
const ondisk = require('./ondisk.js');

const jobIndex = job => jobs.JOB_IDS.indexOf(job);

// lists: src/machine/pass_lists.js; exclusive: the pass's copy lock.
function createRestores({ dir, log, now, lists, exclusive, getSetup, getSettings }) {
  // Why deliveries are paused (row C-023), for the tray and the window: RESTORED_DAMAGED while restored.json does not
  // read (his restores may be in it), RESTORE_PENDING while a restore record is not saved yet
  // (restored.pending.json, src/machine/copy.js), else null. Checked after each pass and each change to those files.
  let pause = null;
  const pauseOf = v => (v.problem === 'RESTORED_UNREADABLE' || v.problem === 'RESTORED_INVALID') ? 'RESTORED_DAMAGED'
    : (v.problem || v.pending.length) ? 'RESTORE_PENDING' : null;
  async function checkPause() {
    try { pause = pauseOf(await copy.loadRestoredAll(dir)); } catch { pause = 'RESTORED_DAMAGED'; }
    return pause;
  }
  // Every restore record as the pass obeys it now.
  async function load() {
    const v = await copy.loadRestoredAll(dir);
    pause = pauseOf(v);
    return v;
  }

  // The window's Restore (src/app/window.js, inside the copy lock): notePending before the swap, so a worker that
  // stops before the record is saved never loses it; recordRestored after it (saved, then out of the pending file);
  // dropPending when the restore didn't happen. A failure is passed on (the window logs RESTORE_RECORD_FAILED).
  async function notePending(rec) { await copy.notePending(dir, rec); await checkPause(); }
  async function recordRestored(rec) {
    try { await copy.recordRestored(dir, rec); await copy.clearPending(dir, rec.job, rec.savedName); } finally { await checkPause(); }
  }
  async function dropPending(rec) {
    try { await copy.clearPending(dir, rec.job, rec.savedName); } finally { await checkPause(); }
  }
  // At each pass: pending records are saved now (not while restored.json is damaged: that waits for his press).
  async function retryPending() {
    const v = await copy.loadRestoredAll(dir);
    if (v.problem) return;
    for (const rec of v.pending) {
      try { await copy.recordRestored(dir, rec); await copy.clearPending(dir, rec.job, rec.savedName); } catch { log('RESTORE_RECORD_FAILED', jobIndex(rec.job)); }
    }
  }

  // His "Keep the files as they are now and carry on" (row C-023, the window): inside the copy lock, the damaged
  // restored.json (and a damaged pending file) set aside and a fresh one written in which every file a restore put on
  // the machine (ondisk.json's source, checked against the real checksum when its folder reads) that is not the list's current version has
  // a restore record, so no restore is undone. Files that were only waiting (a game, a Drive sync, not copied yet)
  // carry on as usual. Then a pass runs. Answers { ok, code }.
  async function reset() {
    const r = await exclusive(async () => {
      const nowMs = now();
      const { settings, problem } = getSettings();
      if (problem) return { ok: false, code: problem };
      const { setup } = getSetup();
      if (setup) await lists.loadSaved(setup);
      const docs = setup ? setup.boards.filter(b => lists.applied[b]).map(b => lists.applied[b].doc) : [];
      // Every file a restore put on the machine (its on-disk record says so), whatever its job's state now: a folder
      // gone, not writable or switched off today is back tomorrow, and the restore must still stand then. When the
      // folder can be read, the file's real checksum must still match the record (a file gone is nothing to keep);
      // when it can't, the record alone is trusted.
      const od = await ondisk.loadOnDisk(dir);
      const onDisk = [];
      for (const rec of od.records) {
        if (ondisk.sourceOf(rec) !== 'restore') continue;
        const cfg = settings.jobs && settings.jobs[rec.job];
        const folder = cfg && typeof cfg.folder === 'string' && jobs.localFolder(cfg.folder, process.platform) ? cfg.folder : null;
        let readable = false;
        try { readable = !!folder && fs.statSync(folder).isDirectory(); } catch { readable = false; }
        if (readable) {
          const real = copy.inFolder(folder, rec.savedName);
          let h = null;
          try { h = real ? await copy.hashes(real) : null; } catch { h = null; }
          if (!h || h.md5 !== rec.md5) continue;
        }
        onDisk.push({ job: rec.job, savedName: rec.savedName, md5: rec.md5, fileKey: rec.fileKey, version: rec.version });
      }
      const rebuilt = restoreRule.rebuildRestored({ lists: docs, settings, onDisk, nowMs });
      const got = await copy.resetRestored(dir, rebuilt, nowMs);
      log('RESTORED_RESET', got.rebuilt, got.setAside);
      return { ok: true, code: 'RESET' };
    }).catch(() => { log('RESTORED_RESET_FAILED'); return { ok: false, code: 'INTERNAL_ERROR' }; });
    await checkPause();
    return r;
  }

  return { paused: () => pause, load, checkPause, notePending, recordRestored, dropPending, retryPending, reset };
}

module.exports = { createRestores };
