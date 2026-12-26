'use strict';
// The files he marked to stay (docs/contract/stay.md), read from Drive beside each board's list and kept in the
// courier's folder (Stay/<boardKey>.json). They only ever keep a file out of Clear out old files… (cleanup.js), so a
// file that is missing or can't be read never takes a mark away: the last good one holds.
const path = require('path'), fsp = require('fs').promises;
const core = require('../core/boardlist.js');
const rule = require('../core/stay.js');
const store = require('./store.js');
const { exchangeOf } = require('./setup.js');
const { safeReadFile } = require('../../vendor/engine/exchange-safe-read.cjs');

const FOLDER = 'Stay';
const place = (dir, boardKey) => { core.listRelative(boardKey); return path.join(dir, FOLDER, boardKey + '.json'); };

function createStays({ dir, log = () => {}, read = safeReadFile }) {
  const known = {};    // boardKey -> the last good one, or null: none yet
  const bad = new Set();   // boards with a file here that has never been read

  async function saved(b) {
    let bytes;
    try { bytes = await store.retry(() => fsp.readFile(place(dir, b))); } catch (e) { if (e && e.code === 'ENOENT') return null; throw e; }
    return rule.readStay(bytes, b);   // a damaged copy: Drive's is taken again
  }
  // Asked at every pass, after the lists.
  async function look({ root, boards }) {
    for (const b of Object.keys(known)) if (!boards.includes(b)) { delete known[b]; bad.delete(b); }
    for (const [i, b] of boards.entries()) {
      try {
        if (known[b] === undefined) known[b] = await saved(b);
        const relative = core.listRelative(b, exchangeOf(root)).replace(/list\.json$/, 'stay.json');
        let got;
        try { got = await read({ root, relative, limit: core.MAX_LIST_BYTES, timeoutMs: 5000 }); } catch (e) {
          if (e && e.message === 'INPUT_UNAVAILABLE') bad.delete(b); else if (!known[b]) bad.add(b);
          continue;
        }
        const next = rule.readStay(got.bytes, b);
        if (!next) { if (!known[b]) bad.add(b); log('STAY_UNREADABLE', i); continue; }
        bad.delete(b);
        if (known[b] && next.staySequence <= known[b].staySequence) continue;
        await store.write(place(dir, b), got.bytes);
        known[b] = next;
      } catch { if (!known[b]) bad.add(b); log('STAY_NOT_KEPT', i); }
    }
  }
  // Every mark of these boards, or null when one of them isn't known now.
  function marks(boards) {
    if (boards.some(b => known[b] === undefined || bad.has(b))) return null;
    return new Set(boards.flatMap(b => (known[b] ? [...known[b].md5s] : [])));
  }
  return { look, marks };
}

module.exports = { createStays, FOLDER };
