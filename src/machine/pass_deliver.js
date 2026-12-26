'use strict';
// One file of the delivery pass (src/machine/pass.js): is it there already, is it held, the safe copy inside the copy
// lock, and its next version got ready beside it. A planned file p is { b, e, job, savedAs, group }: its board's applied
// list, its entry, the job that takes it, its saved name, and every plan that saves the same name under that job.
const fs = require('fs'), path = require('path');
const jobs = require('../core/jobs.js');
const restoreRule = require('../core/restore.js');
const { holdState } = require('../core/hold.js');
const { tempName } = require('../core/copy.js');
const copy = require('./copy.js');
const ondisk = require('./ondisk.js');
const knownStore = require('./known.js');

const jobIndex = job => jobs.JOB_IDS.indexOf(job);

// exclusive: the pass's copy lock; hooks (tests): copy.deliver's.
function createDeliverer({ dir, log, now, exclusive, hooks }) {
  const notStaged = new Set();            // next versions that couldn't be got ready: not tried again until they can go
  let staged = [];                        // the next versions got ready: { job, folder, savedName }
  let known = null, mark = null;          // known.json, read once; what it held when last read or written

  // What an earlier worker knew about the files here and in Drive.
  function load() {
    if (!known) known = knownStore.loadKnown(dir).then(v => { staged = v; mark = knownStore.knownMark(); });
    return known;
  }
  // Written when something was learned since.
  async function remember() {
    const m = knownStore.knownMark();
    if (m === mark) return;
    mark = m;
    try { await knownStore.saveKnown(dir, staged); } catch { log('KNOWN_SAVE_FAILED'); }
  }

  // What is really in the job's folder after a restore: reported as delivered with its own version, when the
  // on-disk record (checked against the file's md5) knows it. Nothing is reported when it can't tell.
  async function restoredDelivery(folder, p, delivery) {
    try {
      const real = copy.inFolder(folder, p.savedAs);
      if (!real || !fs.existsSync(real)) return null;
      const h = await copy.hashes(real);
      const od = ondisk.onDiskFor(await ondisk.loadOnDisk(dir), p.job, p.savedAs, h.md5);
      if (!od || od.fileKey !== p.e.fileKey || od.version === null || h.size < 1) return null;
      return { ...delivery, version: od.version, size: h.size, md5: h.md5 };
    } catch { return null; }
  }

  // Hard rule 1 by the clock now, not the pass's start: any entry on any board that saves this file under this job
  // and whose game is on holds it.
  const heldNow = p => { const t = now(); return p.group.some(q => holdState(q.b.doc, q.e, t).held); };

  // The list's version is already in the job's folder (size and checksums): nothing to copy, so a game holding the
  // file doesn't stop its delivered report (row C-023 (c)).
  // onlyKnown: never a read (a big file while a game is on).
  async function alreadyThere(folder, p, onlyKnown = false) {
    try {
      const real = copy.inFolder(folder, p.savedAs);
      if (!real) return false;
      const st = await fs.promises.stat(real);
      if (st.size !== p.e.size) return false;
      const h = onlyKnown ? await copy.knownHashes(real) : await copy.hashes(real);
      return !!h && h.md5 === p.e.md5 && (!p.e.sha256 || h.sha256 === p.e.sha256);
    } catch { return false; }
  }

  async function deliverOne(setup, settings, p, done, nowMs) {
    return exclusive(async () => {
      const fresh = await copy.loadRestoredAll(dir);
      // A restored record that can't be read, or one not saved yet, could be his restore: nothing is replaced until
      // it reads and is saved (or he presses "Keep the files as they are now", resetRestored).
      if (fresh.problem || fresh.pending.length) return { code: 'RESTORED_UNKNOWN' };
      const rec = restoreRule.findRestored(fresh.file, p.job, p.savedAs);
      if (rec && restoreRule.restoreHolds(rec, p.e)) return { kept: true };
      const k = [p.job, p.savedAs.toLowerCase(), p.e.size, p.e.md5].join('/');
      if (done.has(k)) return done.get(k);
      const folder = settings.jobs[p.job].folder;
      if (heldNow(p)) return (await alreadyThere(folder, p)) ? { ok: true, code: 'ALREADY_THERE' } : { code: 'HELD' };
      const r = await copy.deliver({
        job: p.job, folder, savedName: p.savedAs, source: path.join(setup.root, ...p.e.drivePath.split('/')),
        expect: { size: p.e.size, md5: p.e.md5, sha256: p.e.sha256 }, courierDir: dir, nowMs,
        fileKey: p.e.fileKey, version: p.e.version, replacedVersion: await copy.replacedVersionOf(dir, p.job, folder, p.savedAs),
        hooks, stillGo: () => !heldNow(p), keepNew: true,
      });
      if (r.code === 'HELD' || r.ready) await noteStaged(p.job, folder, p.savedAs);   // its checked copy waits beside it
      if (r.ok) {
        try { await ondisk.recordOnDisk(dir, { job: p.job, savedName: p.savedAs, fileKey: p.e.fileKey, version: p.e.version, md5: p.e.md5, source: 'delivery', year: p.b.doc.schoolYear }); } catch { log('ONDISK_FAILED', jobIndex(p.job)); }
        if (rec) {
          try { if (await copy.forgetRestored(dir, p.job, p.savedAs)) log('RESTORE_ENDED', jobIndex(p.job)); } catch { log('RESTORE_RECORD_FAILED', jobIndex(p.job)); }
        }
        if (r.previousProblem) log('PREVIOUS_PROBLEM', jobIndex(p.job));
      }
      done.set(k, r);
      return r;
    });
  }

  // Its game is on: the next version is copied and checked beside the file (never touching it), so it goes in the moment
  // the game ends. A copy that can't be made waits for the ordinary delivery, which says why.
  async function getReady(setup, settings, p, nowMs) {
    const k = [p.job, p.savedAs.toLowerCase(), p.e.size, p.e.md5].join('/');
    if (notStaged.has(k)) return;
    const folder = settings.jobs[p.job].folder;
    await noteStaged(p.job, folder, p.savedAs);          // named before it is made, so a stop part way leaves nothing behind
    const r = await exclusive(() => copy.deliver({ stage: true, job: p.job, folder, savedName: p.savedAs,
      source: path.join(setup.root, ...p.e.drivePath.split('/')), expect: { size: p.e.size, md5: p.e.md5, sha256: p.e.sha256 },
      courierDir: dir, nowMs, fileKey: p.e.fileKey, version: p.e.version, hooks }));
    if (!r.ok) { notStaged.add(k); log('NEXT_NOT_READY', jobIndex(p.job)); }
  }

  async function noteStaged(job, folder, savedName) {
    if (staged.some(s => s.job === job && s.folder === folder && s.savedName === savedName)) return;
    staged.push({ job, folder, savedName });
    try { await knownStore.saveKnown(dir, staged); } catch { log('KNOWN_SAVE_FAILED'); }
  }

  // Its next version waits beside it already (deliver checks its bytes): its room is taken, only the swap is left.
  async function isStaged(p, folder) {
    if (!staged.some(s => s.job === p.job && s.folder === folder && s.savedName === p.savedAs)) return false;
    try { return (await fs.promises.stat(path.join(folder, tempName(p.savedAs)))).size === p.e.size; } catch { return false; }
  }

  // The copies got ready for files no list here names any more (keep: "<job>/<saved name>" of every listed one).
  async function clearStaged(keep) {
    if (!staged.length) return;
    const left = [];
    let gone = 0;
    for (const s of staged) {
      if (keep.has(s.job + '/' + s.savedName.toLowerCase())) left.push(s);
      else if (await exclusive(() => copy.dropStaged(s.folder, s.savedName))) gone++;
      else left.push(s);
    }
    staged = left;
    if (gone) { log('NEXT_CLEARED', gone); try { await knownStore.saveKnown(dir, staged); } catch { log('KNOWN_SAVE_FAILED'); } }
  }

  return { load, remember, heldNow, alreadyThere, restoredDelivery, deliverOne, getReady, isStaged, clearStaged };
}

module.exports = { createDeliverer };
