'use strict';
// The delivery pass's lists (src/machine/pass.js): the last list applied for each served board, when each was read from
// Drive, and whether one changed since the last look.
const fs = require('fs'), path = require('path');
const core = require('../core/boardlist.js');
const decide = require('../core/pass.js');
const machine = require('./boardlist.js');
const setupStore = require('./setup.js');
const updateStore = require('./update.js');

function createLists({ dir, log, now, valid, read, getSetup }) {
  const applied = {};         // boardKey -> { boardKey, doc, entries, bytes }: the last list applied for each board
  const trackers = {};        // boardKey -> checkEntries' tracker (a restart starts the 15 minutes again)
  const readAt = {};          // boardKey -> when its list was last read from Drive (applied or the same bytes), C-039
  const unsaved = new Set();  // boards whose applied list couldn't be saved here yet
  let seen = {};              // L4: broken list bytes first seen, per board
  let readsWritten = null;    // what reads.json holds (this worker's last write)
  let isValid = valid || null;
  // Made at the first pass: a failure there is a logged PASS_FAILED, not a dead worker.
  const validator = () => { if (!isValid) isValid = machine.makeListValidator(); return isValid; };

  // The lists applied before a restart, from the courier's folder (a pass reads Drive's after).
  async function loadSaved(setup) {
    for (const b of setup.boards) {
      if (applied[b]) continue;
      const saved = await machine.loadApplied(dir, b);
      const r = saved ? core.readList(saved.bytes, b, null, validator()) : null;
      if (r && r.result === 'applied') applied[b] = { boardKey: b, doc: r.doc, entries: r.entries, bytes: saved.bytes };
    }
  }

  // Kept for a restart and for the installer. A full disk must not stop deliveries: the list is obeyed all the same, but
  // it doesn't count as read (readAt) until it is saved, so no update or clear-out ever trusts an older one.
  async function keepApplied(b, i) {
    try {
      await machine.saveApplied(dir, b, applied[b].bytes);
      unsaved.delete(b);
      readAt[b] = now();
    } catch {
      if (!unsaved.has(b)) log('LIST_SAVE_FAILED', i);
      unsaved.add(b);
      delete readAt[b];
    }
  }

  async function readLists(setup, nowMs) {
    const badLists = [];
    for (const b of Object.keys(applied)) if (!setup.boards.includes(b)) { delete applied[b]; delete trackers[b]; }
    for (const b of Object.keys(readAt)) if (!setup.boards.includes(b)) delete readAt[b];
    await loadSaved(setup);
    for (const [i, b] of setup.boards.entries()) {
      const cur = applied[b];
      const prior = cur ? { bytes: cur.bytes, listSequence: cur.doc.listSequence, schoolYear: cur.doc.schoolYear } : null;
      const r = await read({ root: setup.root, boardKey: b, prior, valid: validator() });
      if (r.result === 'applied') {
        applied[b] = { boardKey: b, doc: r.doc, entries: r.entries, bytes: r.bytes };
        seen = core.listProblemClear(seen, b);
        await keepApplied(b, i);
        log('LIST_APPLIED', i);
      } else if (r.result === 'ignored') {
        seen = core.listProblemClear(seen, b);
        if (unsaved.has(b)) await keepApplied(b, i); else readAt[b] = now();
      } else {
        badLists.push(b);
        const x = core.listProblemLog(seen, b, r.sha256 || r.result, nowMs);
        seen = x.seen;
        if (x.log) log(decide.listLogCode(r.result), i);
      }
    }
    if (updateStore.readsDue(readsWritten, readAt)) {
      try { updateStore.saveReads(dir, readAt); readsWritten = Object.assign({}, readAt); } catch { log('READS_SAVE_FAILED'); }
    }
    return { boards: setup.boards.filter(b => applied[b]).map(b => applied[b]), badLists };
  }

  // The update check's view (C-039, updates.md I2): the boards this machine serves, the newest list applied for each
  // and when each was last read from Drive.
  function forUpdate() {
    const { setup } = getSetup();
    const boards = setup ? setup.boards.slice() : [];
    const docs = {};
    for (const b of boards) if (applied[b]) docs[b] = applied[b].doc;
    return { boards, applied: docs, readAtMs: Object.assign({}, readAt) };
  }

  // A served board's list changed (size or time, as Drive for desktop shows it): a pass now, not in 10 minutes.
  let lastSig = null, looking = false;
  async function listsChanged() {
    if (looking) return false;   // the last look still waits for Drive: never one more waiting behind it
    looking = true;
    try { return await lookAtLists(); } finally { looking = false; }
  }
  async function lookAtLists() {
    const { setup } = getSetup();
    if (!setup) return false;
    const parts = [], place = setupStore.exchangeOf(setup.root);
    for (const b of setup.boards) {
      try { const st = await fs.promises.stat(path.join(setup.root, ...core.listRelative(b, place).split('/'))); parts.push(b + ':' + st.size + ':' + st.mtimeMs); } catch { parts.push(b + ':-'); }
    }
    const sig = parts.join('|');
    const changed = lastSig !== null && sig !== lastSig;
    lastSig = sig;
    return changed;
  }

  return { applied, trackers, readAt, validator, loadSaved, readLists, forUpdate, listsChanged };
}

module.exports = { createLists };
