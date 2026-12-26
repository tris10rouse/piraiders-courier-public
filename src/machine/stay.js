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

const LOOK_MS = 5000;

function createStays({ dir, log = () => {}, read = safeReadFile, names = fsp.readdir }) {
  const known = {};    // boardKey -> the last good one, or null: none yet
  const sure = new Set();     // boards whose marks were settled by a look: a good file, or none there
  const damaged = new Set();  // boards whose copy here can't be read: there were marks
  const unsaved = new Set();  // boards whose copy here is still to be written

  async function saved(b) {
    let bytes;
    try { bytes = await store.retry(() => fsp.readFile(place(dir, b))); } catch (e) { if (e && e.code === 'ENOENT') return null; throw e; }
    const doc = rule.readStay(bytes, b);
    if (!doc) damaged.add(b);
    return doc;
  }
  // true: the board's folder can be read, has its list and no stay.json; false: it has one; null: the folder can't be read.
  // A read that failed says none of this by itself: a locked file and a missing one fail alike.
  async function absent(root, relative) {
    let timer;
    try {
      const late = new Promise((_, no) => { timer = setTimeout(() => no(Error('LATE')), LOOK_MS); });
      const got = (await Promise.race([names(path.dirname(path.join(root, relative))), late])).map(n => n.toLowerCase());
      return got.includes('list.json') ? !got.includes('stay.json') : null;
    } catch { return null; } finally { clearTimeout(timer); }
  }
  async function lookAt(root, b, i) {
    if (known[b] === undefined) known[b] = await saved(b);
    const relative = core.listRelative(b, exchangeOf(root)).replace(/list\.json$/, 'stay.json');
    let got = null;
    try { got = await read({ root, relative, limit: core.MAX_LIST_BYTES, timeoutMs: LOOK_MS }); } catch (e) {
      const none = e && e.message === 'INPUT_UNAVAILABLE' ? await absent(root, relative) : false;
      if (known[b] || (none && !damaged.has(b))) sure.add(b); else if (none !== null) sure.delete(b);
    }
    const next = got && rule.readStay(got.bytes, b);
    if (got && !next) { if (known[b]) sure.add(b); else sure.delete(b); log('STAY_UNREADABLE', i); }
    if (!next) return;
    if (!known[b] || next.staySequence > known[b].staySequence) { known[b] = next; unsaved.add(b); }
    sure.add(b);   // before it is saved: a full disk never holds a mark back
    if (!unsaved.has(b) || next.staySequence !== known[b].staySequence) return;
    await store.write(place(dir, b), got.bytes);
    unsaved.delete(b); damaged.delete(b);
  }
  // Asked at every pass, after the lists.
  async function look({ root, boards }) {
    for (const b of Object.keys(known)) if (!boards.includes(b)) { delete known[b]; for (const x of [sure, damaged, unsaved]) x.delete(b); }
    for (const [i, b] of boards.entries()) { try { await lookAt(root, b, i); } catch { log('STAY_NOT_KEPT', i); } }
  }
  // Every mark of these boards, or null when one of them isn't known now.
  function marks(boards) {
    if (boards.some(b => !sure.has(b))) return null;
    return new Set(boards.flatMap(b => (known[b] ? [...known[b].md5s] : [])));
  }
  return { look, marks };
}

module.exports = { createStays, FOLDER };
