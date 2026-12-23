'use strict';
// The courier's own small files (settings, records, lists applied), written so that no stop leaves half of one: a temp
// file beside it, flushed to the disk, then renamed over it. Without the flush, a power cut just after the rename can
// leave a file of the right name and size holding zeros (Windows keeps the names safe, not the bytes).
//
// Windows also refuses a rename, an open or a delete for a moment while a virus scanner or the search indexer looks at
// a new file (EPERM, EACCES, EBUSY). Those are tried again for about a second. Never use retry for a file a player may
// have open: there the refusal is the answer (src/machine/copy.js FILE_IN_USE).
const fs = require('fs'), fsp = fs.promises, path = require('path');

const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const WAITS_MS = [20, 50, 100, 250, 500];
const passing = e => !!e && BUSY.has(e.code);
const sleepSync = ms => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

async function retry(fn, waits = WAITS_MS) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      if (!passing(e) || i >= waits.length) throw e;
      await new Promise(r => setTimeout(r, waits[i]));
    }
  }
}
function retrySync(fn, waits = WAITS_MS) {
  for (let i = 0; ; i++) {
    try { return fn(); } catch (e) {
      if (!passing(e) || i >= waits.length) throw e;
      sleepSync(waits[i]);
    }
  }
}

const read = file => retry(() => fsp.readFile(file, 'utf8'));
// Read for every file of a pass (pause.json), so one short wait only: a lasting refusal must not hold up the courier.
const readSync = file => retrySync(() => fs.readFileSync(file, 'utf8'), [20]);

// opts: mode (a new file's); flush: false for a file that is only a memory or a sign of life; tmp: the temp file's name,
// for a file two processes write; beforeRename(tmp): tests.
async function write(file, data, { mode = 0o666, flush = true, tmp = file + '.tmp', beforeRename = null } = {}) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  try {
    const h = await retry(() => fsp.open(tmp, 'w', mode));
    try { await h.writeFile(data); if (flush) await h.sync(); } finally { await h.close(); }
    if (beforeRename) await beforeRename(tmp);
    await retry(() => fsp.rename(tmp, file));
  } catch (e) { await fsp.unlink(tmp).catch(() => {}); throw e; }
}
function writeSync(file, data, { mode = 0o666, flush = true, tmp = file + '.tmp' } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    const fd = retrySync(() => fs.openSync(tmp, 'w', mode));
    try { fs.writeFileSync(fd, data); if (flush) fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    retrySync(() => fs.renameSync(tmp, file));
  } catch (e) { try { fs.unlinkSync(tmp); } catch { /* not made */ } throw e; }
}

// A file already written (a copied video) flushed to the disk. A copy of a read-only file is read-only too: it is made
// writable first, since Windows flushes only a file opened for writing.
async function flushFile(file) {
  let h;
  try { h = await fsp.open(file, 'r+'); } catch (e) {
    if (!passing(e)) throw e;
    await fsp.chmod(file, (await fsp.stat(file)).mode | 0o200);
    h = await retry(() => fsp.open(file, 'r+'));
  }
  try { await h.sync(); } finally { await h.close(); }
}

module.exports = { read, readSync, write, writeSync, flushFile, retry, retrySync, WAITS_MS };
