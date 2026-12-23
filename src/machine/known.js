'use strict';
// What the courier already knows about the files it has read whole: their sizes and checksums, kept while each file's
// identity, size and times stay the same (src/machine/boardlist.js for Drive's files, src/machine/copy.js for this
// machine's). known.json in the courier's folder carries it over a restart, so signing in or an update never rereads
// every video. It is only a memory: a missing or damaged one means the files are read again, and every copy is still
// checked whole before it takes a file's place. It also names the next versions got ready beside their files
// (src/machine/pass.js getReady), so one that leaves every list can be cleared: { job, folder, savedName }.
const fs = require('fs'), fsp = fs.promises, path = require('path');
const store = require('./store.js');
const { hashCache: drive } = require('./boardlist.js');
const { hashCache: here } = require('./copy.js');

const FILE = 'known.json';
const MAX_BYTES = 8 * 1024 * 1024;
const isHex = (v, n) => typeof v === 'string' && v.length === n && /^[0-9a-f]+$/.test(v);
const good = r => Array.isArray(r) && r.length === 4 && typeof r[0] === 'string' && Number.isSafeInteger(r[1]) && r[1] >= 0 && isHex(r[2], 32) && isHex(r[3], 64);
const rows = cache => [...cache].map(([k, h]) => [k, h.size, h.md5, h.sha256]);

// Fills the two memories from known.json; what this process already read itself stays. Returns the staged records.
const goodStaged = r => !!r && typeof r === 'object' && ['job', 'folder', 'savedName'].every(k => typeof r[k] === 'string' && r[k]);
async function loadKnown(courierDir) {
  let v;
  try {
    const file = path.join(courierDir, FILE);
    if ((await fsp.stat(file)).size > MAX_BYTES) return [];
    v = JSON.parse(await store.read(file));
  } catch { return []; }
  if (!v || v.knownVersion !== 1 || !Array.isArray(v.drive) || !Array.isArray(v.here)) return [];
  for (const [cache, list] of [[drive, v.drive], [here, v.here]]) {
    for (const r of list) if (good(r) && !cache.has(r[0])) cache.set(r[0], { size: r[1], md5: r[2], sha256: r[3] });
  }
  return (Array.isArray(v.staged) ? v.staged : []).filter(goodStaged);
}

async function saveKnown(courierDir, staged = []) {
  // Not flushed: written after every file, and a lost one only means reading again.
  await store.write(path.join(courierDir, FILE), JSON.stringify({ knownVersion: 1, drive: rows(drive), here: rows(here), staged }) + '\n', { flush: false });
}

// Changes whenever something was learned (saved only then).
const knownMark = () => [drive, here].map(c => c.size + ':' + [...c.keys()].pop()).join('|');

module.exports = { loadKnown, saveKnown, knownMark, FILE };
