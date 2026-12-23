'use strict';
// The courier's own small files: written whole and flushed, tried again while Windows refuses for a moment, and never
// written over because they couldn't be read. Everything here is made up.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const store = require('../src/machine/store.js');
const ondisk = require('../src/machine/ondisk.js');
const { copyTreeSafe } = require('../src/machine/tree.js');

const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'courier-store-'));
const refusal = code => Object.assign(new Error(code), { code });
// fn's first n calls fail with code.
const failing = (n, code, fn) => { let i = 0; const f = (...a) => { if (i++ < n) throw refusal(code); return fn(...a); }; f.calls = () => i; return f; };

test('store: a passing refusal is tried again, any other error is not, and a lasting one is passed on', async () => {
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    const f = failing(2, code, () => 'done');
    assert.equal(await store.retry(f, [1, 1]), 'done');
    assert.equal(store.retrySync(failing(2, code, () => 'done'), [1, 1]), 'done');
  }
  const full = failing(1, 'ENOSPC', () => 'done');
  await assert.rejects(store.retry(full, [1, 1]), { code: 'ENOSPC' });
  assert.equal(full.calls(), 1);
  const stuck = failing(9, 'EBUSY', () => 'done');
  await assert.rejects(store.retry(stuck, [1, 1]), { code: 'EBUSY' });
  assert.equal(stuck.calls(), 3);
  assert.throws(() => store.retrySync(failing(9, 'EBUSY', () => 1), [1]), { code: 'EBUSY' });
});

test('store: a file is written whole, and a write that fails leaves the old one and no temp file', async () => {
  const d = folder(), f = path.join(d, 'in', 'a.json');
  await store.write(f, 'one');
  store.writeSync(f, 'two', { flush: false });
  assert.equal(await store.read(f), 'two');
  await assert.rejects(store.write(f, 'three', { beforeRename: () => { throw refusal('ENOSPC'); } }), { code: 'ENOSPC' });
  assert.equal(store.readSync(f), 'two');
  assert.deepEqual(fs.readdirSync(path.dirname(f)), ['a.json']);
  await assert.rejects(store.read(path.join(d, 'none')), { code: 'ENOENT' });
});

test('store: a file is flushed to the disk before it takes its name, unless it is only a sign of life', async t => {
  const d = folder(), order = [];
  const sync = fs.fsyncSync, ren = fs.renameSync;
  t.mock.method(fs, 'fsyncSync', fd => { order.push('flush'); return sync(fd); });
  t.mock.method(fs, 'renameSync', (a, b) => { order.push('rename'); return ren(a, b); });
  store.writeSync(path.join(d, 'a'), 'x');
  store.writeSync(path.join(d, 'b'), 'x', { flush: false });
  assert.deepEqual(order, ['flush', 'rename', 'rename']);
});

test('store: a copy of a read-only file can be flushed', async t => {
  const f = path.join(folder(), 'a.mp4');
  fs.writeFileSync(f, 'video');
  fs.chmodSync(f, 0o444);
  // Windows refuses to open it for writing (Linux does too, except as root: refused here for both).
  const open = fs.promises.open;
  t.mock.method(fs.promises, 'open', async (p, ...a) => { if (!(fs.statSync(p).mode & 0o200)) throw refusal('EPERM'); return open(p, ...a); });
  await store.flushFile(f);
  assert.ok(fs.statSync(f).mode & 0o200);
  assert.equal(fs.readFileSync(f, 'utf8'), 'video');
});

test('store: a read that stays refused gives up quickly when the courier is waiting for it', t => {
  let n = 0;
  t.mock.method(fs, 'readFileSync', () => { n++; throw refusal('EACCES'); });
  assert.throws(() => store.readSync('x'), { code: 'EACCES' });
  assert.equal(n, 2);
});

test('ondisk: the same record again writes nothing', async t => {
  const d = folder(), rec = { job: 'logos', savedName: 'one.png', fileKey: 'SC0007', version: 1, md5: 'a'.repeat(32), source: 'delivery' };
  await ondisk.recordOnDisk(d, rec);
  const w = t.mock.method(store, 'write');
  await ondisk.recordOnDisk(d, rec);
  assert.equal(w.mock.callCount(), 0);
  await ondisk.recordOnDisk(d, { ...rec, version: 2 });
  assert.equal(w.mock.callCount(), 1);
});

test('ondisk: records that cannot be read right now are never written over; a damaged file starts again', async t => {
  const d = folder(), rec = n => ({ job: 'logos', savedName: n, fileKey: 'SC0007', version: 1, md5: 'a'.repeat(32), source: 'restore' });
  await ondisk.recordOnDisk(d, rec('one.png'));
  t.mock.method(store, 'read', () => Promise.reject(refusal('EBUSY')));
  await assert.rejects(ondisk.recordOnDisk(d, rec('two.png')), { code: 'EBUSY' });
  await assert.rejects(ondisk.forgetOnDisk(d, 'logos', 'one.png'), { code: 'EBUSY' });
  assert.deepEqual((await ondisk.loadOnDisk(d)).records, []);
  t.mock.restoreAll();
  assert.deepEqual((await ondisk.loadOnDisk(d)).records.map(r => r.savedName), ['one.png']);
  fs.writeFileSync(path.join(d, ondisk.FILE), '\0\0\0');
  await ondisk.recordOnDisk(d, rec('two.png'));
  assert.deepEqual((await ondisk.loadOnDisk(d)).records.map(r => r.savedName), ['two.png']);
});

test('tree: the new version is copied whole, each file flushed', async t => {
  const d = folder(), from = path.join(d, 'from'), to = path.join(d, 'to');
  fs.mkdirSync(path.join(from, 'app', 'é'), { recursive: true });
  fs.writeFileSync(path.join(from, 'a.js'), 'a');
  fs.writeFileSync(path.join(from, 'app', 'é', 'b.js'), 'b');
  const flushed = [], real = store.flushFile;
  t.mock.method(store, 'flushFile', f => { flushed.push(path.basename(f)); return real(f); });
  await copyTreeSafe(from, to);
  assert.equal(fs.readFileSync(path.join(to, 'app', 'é', 'b.js'), 'utf8'), 'b');
  assert.deepEqual(flushed.sort(), ['a.js', 'b.js']);
});
