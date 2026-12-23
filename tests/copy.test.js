'use strict';
// C-005: the safe copy (hard rule 2). Temp file in the same folder, size and checksum checked, swap, the old version
// kept in Previous, an open file never touched, free space first, a crash at any step leaves the real file whole,
// Restore a previous version…, and Previous cleared after the next event using the file or at the rollover.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const plan = require('../src/core/copy.js');
const copy = require('../src/machine/copy.js');

const NOW = Date.parse('2026-12-04T15:00:00-06:00');
const HOUR = 3600e3;
const md5 = b => crypto.createHash('md5').update(b).digest('hex');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const expectOf = (b, withSha = true) => ({ size: b.length, md5: md5(b), sha256: withSha ? sha(b) : null });
const ROOM = { freeBytes: () => 1e12, fileInUse: () => false };

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'courier-copy-'));
  const folder = path.join(root, 'Daktronics Media'), courierDir = path.join(root, 'courier'), drive = path.join(root, 'drive');
  for (const d of [folder, courierDir, drive]) fs.mkdirSync(d);
  const src = (name, bytes) => { const p = path.join(drive, name); fs.writeFileSync(p, bytes); return p; };
  return { root, folder, courierDir, drive, src };
}
const listing = d => fs.readdirSync(d).sort();
const opts = (t, name, source, bytes, extra = {}) => ({
  job: 'hype_videos', folder: t.folder, savedName: name, source, expect: expectOf(bytes), courierDir: t.courierDir,
  nowMs: NOW, fileKey: 'EF0012', version: 3, hooks: ROOM, ...extra,
});
const index = t => JSON.parse(fs.readFileSync(path.join(t.courierDir, 'Previous', 'index.json'), 'utf8'));

// Every result the copy can give, gathered by the tests below, is checked for paths and names at the end.
const results = [];
const run = async (fn, o) => { const r = await fn(o); results.push(r); return r; };

// ---- the pure part ----

test('copy plan: room needed is the size plus 10%, plus the old version when Previous is on the same drive', () => {
  assert.equal(plan.neededBytes(1000), 1100);
  assert.equal(plan.neededBytes(1001), 1102);
  assert.equal(plan.neededBytes(1000, 700), 1800);
  assert.equal(plan.jobNeededBytes([{ size: 1000 }, { size: 10, previousBytesOnSameDrive: 5 }]), 1100 + 16);
  assert.equal(plan.hasRoom(1100, 1100), true);
  assert.equal(plan.hasRoom(1100, 1099), false);
  assert.throws(() => plan.neededBytes(-1));
});

test('copy plan: names in the destination folder and in Previous', () => {
  assert.equal(plan.tempName('hype.mp4'), 'hype.mp4.courier-new');
  assert.equal(plan.oldName('hype.mp4'), 'hype.mp4.courier-old');
  assert.equal(plan.previousDay(NOW), '2026-12-04');
  assert.equal(plan.previousName('hype.mp4', []), 'hype.mp4');
  assert.equal(plan.previousName('hype.mp4', ['HYPE.mp4']), 'hype (2).mp4');
  assert.equal(plan.previousName('hype.mp4', ['hype.mp4', 'hype (2).mp4']), 'hype (3).mp4');
  assert.equal(plan.previousName('colours', ['colours']), 'colours (2)');
});

test('copy plan: a damaged index never points a delete outside Previous', () => {
  const rec = { id: 1, job: 'logos', rel: 'logos/2026-12-04/ROW.png', savedName: 'ROW.png', fileKey: 'SC0007', version: 1,
    size: 3, md5: 'a'.repeat(32), sha256: null, keptAtMs: NOW, clearAfterMs: null };
  const idx = r => ({ indexVersion: 1, schoolYear: '2026-2027', nextId: 2, records: [r] });
  assert.ok(plan.checkIndex(idx(rec)));
  for (const rel of ['logos/2026-12-04/..', 'logos/../../x', '../logos/2026-12-04/a', 'logos/2026-12-04/a/b', 'logos/x/ROW.png',
    'hype_videos/2026-12-04/ROW.png', 'logos/2026-12-04/C:x', 'logos\\2026-12-04\\ROW.png'])
    assert.equal(plan.checkIndex(idx({ ...rec, rel })), null, rel);
  assert.equal(plan.checkIndex(idx({ ...rec, extra: 1 })), null);
  assert.equal(plan.checkIndex({ ...idx(rec), nextId: 1 }), null);
});

test('copy plan: a kept version is dated by the first game using it that ends after it was kept', () => {
  const rec = id => ({ id, job: 'hype_videos', rel: `hype_videos/2026-12-04/f${id}.mp4`, savedName: 'f.mp4', fileKey: 'EF0012',
    version: null, size: 1, md5: 'a'.repeat(32), sha256: null, keptAtMs: NOW, clearAfterMs: null });
  const list = { schoolYear: '2026-2027', windows: [
    { eventKey: 'EV0100', start: '2026-12-04T13:00:00-06:00', end: '2026-12-04T14:00:00-06:00' },    // over before it was kept
    { eventKey: 'EV0101', start: '2026-12-04T15:00:00-06:00', end: '2026-12-04T17:00:00-06:00' },    // a game not using it
    { eventKey: 'EV0102', start: '2026-12-04T18:00:00-06:00', end: '2026-12-04T21:30:00-06:00' },
  ], files: [{ fileKey: 'EF0012', eventKeys: ['EV0100', 'EV0102'] }, { fileKey: 'EF0015', eventKeys: [] }] };
  let idx = { ...plan.emptyIndex(), schoolYear: '2026-2027', nextId: 4,
    records: [rec(1), { ...rec(2), fileKey: 'EF0015' }, { ...rec(3), fileKey: null }] };
  idx = plan.datePrevious(idx, list);
  const end = Date.parse('2026-12-04T21:30:00-06:00');
  assert.deepEqual(idx.records.map(r => r.clearAfterMs), [end, null, null]);
  assert.deepEqual(plan.previousToClear(idx, '2026-2027', end - 60e3).records, []);
  assert.deepEqual(plan.previousToClear(idx, '2026-2027', end).records.map(r => r.id), [1]);
  // Kept during the game (Send now): that game is the next event using it.
  const during = plan.datePrevious({ ...idx, records: [{ ...rec(1), keptAtMs: end - HOUR }] }, list);
  assert.equal(during.records[0].clearAfterMs, end);
  // Decision H: another school year clears them all; the first list only records its year.
  assert.equal(plan.previousToClear(idx, '2027-2028', NOW).all, true);
  assert.equal(plan.previousToClear(idx, '2027-2028', NOW).records.length, 3);
  assert.equal(plan.previousToClear({ ...idx, schoolYear: null }, '2027-2028', NOW).all, false);
});

// ---- the file work ----

test('copy: a new file is copied, checked and given its exact name; no temp file is left', async () => {
  const t = setup(), bytes = Buffer.from('opening hype v1');
  const r = await run(copy.deliver, opts(t, 'hype-opening.mp4', t.src('a.mp4', bytes), bytes));
  assert.deepEqual([r.ok, r.code, r.replaced, r.previousId], [true, 'DELIVERED', false, null]);
  assert.deepEqual(listing(t.folder), ['hype-opening.mp4']);
  assert.deepEqual(fs.readFileSync(path.join(t.folder, 'hype-opening.mp4')), bytes);
  const again = await run(copy.deliver, opts(t, 'hype-opening.mp4', t.src('a.mp4', bytes), bytes));
  assert.equal(again.code, 'ALREADY_THERE');
});

test('copy: a new version swaps in; the old one goes to Previous/<job>/<day>/ and is recorded', async () => {
  const t = setup(), v1 = Buffer.from('v1 bytes'), v2 = Buffer.from('v2 bytes, longer');
  fs.writeFileSync(path.join(t.folder, 'hype-opening.mp4'), v1);
  const r = await run(copy.deliver, opts(t, 'hype-opening.mp4', t.src('a.mp4', v2), v2, { replacedVersion: 2 }));
  assert.deepEqual([r.ok, r.code, r.replaced, r.previousId], [true, 'DELIVERED', true, 1]);
  assert.deepEqual(listing(t.folder), ['hype-opening.mp4']);
  assert.deepEqual(fs.readFileSync(path.join(t.folder, 'hype-opening.mp4')), v2);
  const kept = path.join(t.courierDir, 'Previous', 'hype_videos', '2026-12-04', 'hype-opening.mp4');
  assert.deepEqual(fs.readFileSync(kept), v1);
  const rec = index(t).records[0];
  assert.deepEqual([rec.rel, rec.fileKey, rec.version, rec.md5, rec.keptAtMs, rec.clearAfterMs],
    ['hype_videos/2026-12-04/hype-opening.mp4', 'EF0012', 2, md5(v1), NOW, null]);
  // A second swap the same day keeps both old versions.
  const v3 = Buffer.from('v3');
  await run(copy.deliver, opts(t, 'hype-opening.mp4', t.src('b.mp4', v3), v3));
  assert.deepEqual(listing(path.dirname(kept)), ['hype-opening (2).mp4', 'hype-opening.mp4']);
});

test('copy: a copy that does not match the list is deleted and the real file is untouched', async () => {
  const t = setup(), old = Buffer.from('old'), bytes = Buffer.from('new bytes');
  fs.writeFileSync(path.join(t.folder, 'w.png'), old);
  const src = t.src('w.png', bytes);
  for (const expect of [{ ...expectOf(bytes), md5: md5(Buffer.from('other')) }, { ...expectOf(bytes), size: bytes.length + 1 },
    { ...expectOf(bytes), sha256: sha(Buffer.from('other')) }]) {
    const r = await run(copy.deliver, { ...opts(t, 'w.png', src, bytes), job: 'game_night_stills', expect });
    assert.deepEqual([r.ok, r.code], [false, 'CHECKSUM_MISMATCH']);
    assert.deepEqual(listing(t.folder), ['w.png']);
    assert.deepEqual(fs.readFileSync(path.join(t.folder, 'w.png')), old);
  }
  // A big file has no SHA-256 in the list (null): size and MD5 decide.
  const r = await run(copy.deliver, { ...opts(t, 'w.png', src, bytes), job: 'game_night_stills', expect: expectOf(bytes, false) });
  assert.equal(r.code, 'DELIVERED');
});

test('copy: not enough free space is NO_SPACE and nothing is copied (a full disk simulated)', async () => {
  const t = setup(), old = Buffer.alloc(700, 1), bytes = Buffer.alloc(1000, 2);
  fs.writeFileSync(path.join(t.folder, 'h.mp4'), old);
  const src = t.src('h.mp4', bytes);
  const r = await run(copy.deliver, opts(t, 'h.mp4', src, bytes, { hooks: { ...ROOM, freeBytes: () => 1799 } }));
  assert.deepEqual([r.ok, r.code, r.neededBytes, r.freeBytes], [false, 'NO_SPACE', 1800, 1799]);
  assert.deepEqual(listing(t.folder), ['h.mp4']);
  assert.deepEqual(fs.readFileSync(path.join(t.folder, 'h.mp4')), old);
  const ok = await run(copy.deliver, opts(t, 'h.mp4', src, bytes, { hooks: { ...ROOM, freeBytes: () => 1800 } }));
  assert.equal(ok.code, 'DELIVERED');
  // A new file needs only its own room.
  const n = await run(copy.deliver, opts(t, 'n.mp4', src, bytes, { hooks: { ...ROOM, freeBytes: () => 1099 } }));
  assert.deepEqual([n.code, n.neededBytes], ['NO_SPACE', 1100]);
});

test('copy: the real free-space reading is a number of bytes', () => {
  const t = setup();
  const free = copy.freeBytes(t.folder);
  assert.ok(Number.isSafeInteger(free) && free > 0);
});

test('copy: an open file is never touched (FILE_IN_USE), before the copy and again just before the swap', async () => {
  const t = setup(), old = Buffer.from('playing'), bytes = Buffer.from('new');
  fs.writeFileSync(path.join(t.folder, 'h.mp4'), old);
  const src = t.src('h.mp4', bytes);
  const r = await run(copy.deliver, opts(t, 'h.mp4', src, bytes, { hooks: { ...ROOM, fileInUse: () => true } }));
  assert.deepEqual([r.ok, r.code], [false, 'FILE_IN_USE']);
  assert.deepEqual(listing(t.folder), ['h.mp4']);
  let calls = 0;
  const late = await run(copy.deliver, opts(t, 'h.mp4', src, bytes, { hooks: { ...ROOM, fileInUse: () => ++calls > 1 } }));
  assert.deepEqual([late.code, calls], ['FILE_IN_USE', 2]);
  assert.deepEqual(listing(t.folder), ['h.mp4']);
  assert.deepEqual(fs.readFileSync(path.join(t.folder, 'h.mp4')), old);
  assert.equal(fs.existsSync(path.join(t.courierDir, 'Previous', 'index.json')), false);
});

test('copy: a file held open on Windows is FILE_IN_USE, then delivered once closed', { skip: process.platform !== 'win32' && 'Windows sharing locks only (the Windows runner runs it)' }, async () => {
  const t = setup(), old = Buffer.from('playing'), bytes = Buffer.from('new');
  const real = path.join(t.folder, 'h.mp4');
  fs.writeFileSync(real, old);
  const src = t.src('h.mp4', bytes);
  const fd = fs.openSync(real, 'r');
  try {
    assert.equal(copy.fileInUse(real), true);
    const r = await run(copy.deliver, opts(t, 'h.mp4', src, bytes, { hooks: undefined }));
    assert.equal(r.code, 'FILE_IN_USE');
    assert.deepEqual(fs.readFileSync(real), old);
    assert.deepEqual(listing(t.folder), ['h.mp4']);
  } finally { fs.closeSync(fd); }
  assert.equal(copy.fileInUse(real), false);
  const r = await run(copy.deliver, opts(t, 'h.mp4', src, bytes, { hooks: undefined }));
  assert.equal(r.code, 'DELIVERED');
});

test('copy: a crash between copy and swap leaves the real file untouched; the next pass cleans up and delivers', async () => {
  const t = setup(), old = Buffer.from('old'), bytes = Buffer.from('new!');
  const real = path.join(t.folder, 'h.mp4');
  fs.writeFileSync(real, old);
  const src = t.src('h.mp4', bytes);
  const r = await run(copy.deliver, opts(t, 'h.mp4', src, bytes, { hooks: { ...ROOM, beforeSwap: () => { throw new Error('power cut'); } } }));
  assert.deepEqual([r.ok, r.code], [false, 'INTERNAL_ERROR']);
  assert.deepEqual(fs.readFileSync(real), old);
  assert.deepEqual(listing(t.folder), ['h.mp4', 'h.mp4.courier-new']);
  const next = await run(copy.deliver, opts(t, 'h.mp4', src, bytes));
  assert.equal(next.code, 'DELIVERED');
  assert.deepEqual(listing(t.folder), ['h.mp4']);
  assert.deepEqual(fs.readFileSync(real), bytes);
});

test('copy: a crash between the two renames of a swap puts the old file back on the next pass', async () => {
  const t = setup(), old = Buffer.from('old'), bytes = Buffer.from('new!');
  const real = path.join(t.folder, 'h.mp4');
  fs.writeFileSync(real, old);
  const src = t.src('h.mp4', bytes);
  await run(copy.deliver, opts(t, 'h.mp4', src, bytes, { hooks: { ...ROOM, betweenRenames: () => { throw new Error('power cut'); } } }));
  // What a real crash leaves: the old file under its swap name, the new copy not yet renamed.
  fs.writeFileSync(path.join(t.folder, 'h.mp4.courier-new'), bytes);
  if (fs.existsSync(real)) fs.renameSync(real, path.join(t.folder, 'h.mp4.courier-old'));
  assert.equal(await copy.recover(t.folder, 'h.mp4', { courierDir: t.courierDir, job: 'hype_videos', nowMs: NOW }), 'put_back');
  assert.deepEqual(listing(t.folder), ['h.mp4']);
  assert.deepEqual(fs.readFileSync(real), old);
  // The swap finished but the old version was not yet kept: the next pass keeps it in Previous.
  fs.writeFileSync(path.join(t.folder, 'h.mp4.courier-old'), old);
  assert.equal(await copy.recover(t.folder, 'h.mp4', { courierDir: t.courierDir, job: 'hype_videos', fileKey: 'EF0012', nowMs: NOW }), 'kept');
  assert.deepEqual(listing(t.folder), ['h.mp4']);
  assert.equal(index(t).records.length, 1);
});

test('copy: a missing folder is FOLDER_MISSING and nothing is made', async () => {
  const t = setup(), bytes = Buffer.from('x');
  const r = await run(copy.deliver, { ...opts(t, 'h.mp4', t.src('h.mp4', bytes), bytes), folder: path.join(t.root, 'gone') });
  assert.deepEqual([r.ok, r.code], [false, 'FOLDER_MISSING']);
  assert.equal(fs.existsSync(path.join(t.root, 'gone')), false);
});

test('copy: a folder that refuses writing is FOLDER_NOT_WRITABLE', { skip: (process.platform === 'win32' || process.getuid() === 0) && 'needs POSIX folder rights as a normal user' }, async () => {
  const t = setup(), bytes = Buffer.from('x');
  fs.chmodSync(t.folder, 0o555);
  try {
    const r = await run(copy.deliver, opts(t, 'h.mp4', t.src('h.mp4', bytes), bytes));
    assert.deepEqual([r.ok, r.code], [false, 'FOLDER_NOT_WRITABLE']);
  } finally { fs.chmodSync(t.folder, 0o755); }
  assert.deepEqual(listing(t.folder), []);
});

test('copy: Restore a previous version… puts it back by the same safe copy; the replaced one is kept in turn', async () => {
  const t = setup(), v1 = Buffer.from('v1'), v2 = Buffer.from('v2 newer');
  const real = path.join(t.folder, 'h.mp4');
  fs.writeFileSync(real, v1);
  await run(copy.deliver, opts(t, 'h.mp4', t.src('h.mp4', v2), v2));
  const { versions } = await copy.listPrevious(t.courierDir);
  assert.deepEqual(versions.map(v => [v.id, v.job, v.savedName]), [[1, 'hype_videos', 'h.mp4']]);
  const busy = await run(copy.restore, { courierDir: t.courierDir, id: 1, folder: t.folder, nowMs: NOW + 60e3, hooks: { ...ROOM, fileInUse: () => true } });
  assert.equal(busy.code, 'FILE_IN_USE');
  assert.deepEqual(fs.readFileSync(real), v2);
  const r = await run(copy.restore, { courierDir: t.courierDir, id: 1, folder: t.folder, nowMs: NOW + 60e3, hooks: ROOM });
  assert.deepEqual([r.ok, r.code], [true, 'RESTORED']);
  assert.deepEqual(fs.readFileSync(real), v1);
  const recs = index(t).records;
  assert.deepEqual(recs.map(x => [x.id, x.md5]), [[2, md5(v2)]]);
  assert.deepEqual(listing(path.join(t.courierDir, 'Previous', 'hype_videos', '2026-12-04')), ['h (2).mp4']);
  assert.equal((await run(copy.restore, { courierDir: t.courierDir, id: 1, folder: t.folder, nowMs: NOW, hooks: ROOM })).code, 'NOT_FOUND');
});

test('copy: Previous is cleared after the next game using the file, and wholly at the rollover', async () => {
  const t = setup(), v1 = Buffer.from('v1'), v2 = Buffer.from('v2!'), l1 = Buffer.from('logo1'), l2 = Buffer.from('logo2!');
  fs.writeFileSync(path.join(t.folder, 'h.mp4'), v1);
  fs.writeFileSync(path.join(t.folder, 'ROW.png'), l1);
  await run(copy.deliver, opts(t, 'h.mp4', t.src('h.mp4', v2), v2));
  await run(copy.deliver, { ...opts(t, 'ROW.png', t.src('ROW.png', l2), l2), job: 'logos', fileKey: 'SC0007' });
  const list = JSON.parse(fs.readFileSync(path.join(__dirname, '../docs/contract/fixtures/board-lists/01-valid/list.json'), 'utf8'));
  const end = Date.parse(list.windows[0].end);
  assert.deepEqual(await copy.tidyPrevious(t.courierDir, list, end - 1), { cleared: 0, problem: null });
  assert.deepEqual(index(t).records.map(r => [r.fileKey, r.clearAfterMs]), [['EF0012', end], ['SC0007', null]]);
  assert.deepEqual(await copy.tidyPrevious(t.courierDir, list, end), { cleared: 1, problem: null });
  assert.deepEqual(listing(path.join(t.courierDir, 'Previous', 'hype_videos')), []);
  assert.deepEqual(listing(path.join(t.courierDir, 'Previous', 'logos')), ['2026-12-04']);
  assert.deepEqual(await copy.tidyPrevious(t.courierDir, { ...list, schoolYear: '2027-2028' }, end), { cleared: 1, problem: null });
  assert.deepEqual(index(t).records, []);
  assert.equal(index(t).schoolYear, '2027-2028');
  assert.deepEqual(listing(path.join(t.courierDir, 'Previous', 'logos')), []);
});

test('copy: a damaged Previous index deletes nothing and is set aside on the next swap', async () => {
  const t = setup(), v1 = Buffer.from('v1'), v2 = Buffer.from('v2!');
  fs.mkdirSync(path.join(t.courierDir, 'Previous'));
  const outside = path.join(t.root, 'not-ours.txt');
  fs.writeFileSync(outside, 'keep');
  fs.writeFileSync(path.join(t.courierDir, 'Previous', 'index.json'), JSON.stringify({ indexVersion: 1, schoolYear: null, nextId: 2,
    records: [{ id: 1, job: 'logos', rel: '../../not-ours.txt', savedName: 'x', fileKey: null, version: null, size: 4,
      md5: 'a'.repeat(32), sha256: null, keptAtMs: 0, clearAfterMs: 0 }] }));
  assert.deepEqual(await copy.tidyPrevious(t.courierDir, { schoolYear: '2027-2028', windows: [], files: [] }, NOW), { cleared: 0, problem: 'PREVIOUS_INVALID' });
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
  fs.writeFileSync(path.join(t.folder, 'h.mp4'), v1);
  const r = await run(copy.deliver, opts(t, 'h.mp4', t.src('h.mp4', v2), v2));
  assert.deepEqual([r.code, r.previousId], ['DELIVERED', 1]);
  assert.deepEqual(listing(path.join(t.courierDir, 'Previous')), ['hype_videos', 'index.json', `index.json.damaged-${NOW}`]);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
});

// ---- C-017: the review of C-005 ----

test('copy plan (C-017): only a valid, later school year is the rollover', () => {
  const idx = { ...plan.emptyIndex(), schoolYear: '2026-2027' };
  for (const y of [undefined, null, '', '2027', '2027-28', ' 2027-2028', '2027-2028x', 2027, '2025-2026', '2026-2027'])
    assert.equal(plan.previousToClear(idx, y, NOW).all, false, String(y));
  assert.equal(plan.previousToClear(idx, '2027-2028', NOW).all, true);
  assert.equal(plan.nextSchoolYear('2026-2027', undefined), '2026-2027');
  assert.equal(plan.nextSchoolYear('2026-2027', '2025-2026'), '2026-2027');
  assert.equal(plan.nextSchoolYear('2026-2027', '2027-2028'), '2027-2028');
  assert.equal(plan.nextSchoolYear(null, '2026-2027'), '2026-2027');
  assert.equal(plan.nextSchoolYear(null, 'junk'), null);
});

test('copy (C-017): a list with a missing or bad school year never wipes Previous', async () => {
  const t = setup(), v1 = Buffer.from('v1'), v2 = Buffer.from('v2!'), v3 = Buffer.from('v3!!');
  fs.writeFileSync(path.join(t.folder, 'h.mp4'), v1);
  await run(copy.deliver, opts(t, 'h.mp4', t.src('h.mp4', v2), v2));
  await run(copy.deliver, opts(t, 'h.mp4', t.src('h3.mp4', v3), v3, { nowMs: NOW + 1 }));
  assert.deepEqual(await copy.tidyPrevious(t.courierDir, { schoolYear: '2026-2027', files: [], windows: [] }, NOW), { cleared: 0, problem: null });
  const day = path.join(t.courierDir, 'Previous', 'hype_videos', '2026-12-04');
  for (const bad of [{}, { schoolYear: null }, { schoolYear: 'nonsense' }, { schoolYear: '2025-2026' }]) {
    assert.deepEqual(await copy.tidyPrevious(t.courierDir, { ...bad, files: [], windows: [] }, NOW), { cleared: 0, problem: null }, JSON.stringify(bad));
    assert.deepEqual(listing(day), ['h (2).mp4', 'h.mp4']);
    assert.equal(index(t).records.length, 2);
    assert.equal(index(t).schoolYear, '2026-2027');
  }
  const r = await run(copy.restore, { courierDir: t.courierDir, id: 1, folder: t.folder, nowMs: NOW + 2, hooks: ROOM });
  assert.equal(r.code, 'RESTORED');
  assert.deepEqual(fs.readFileSync(path.join(t.folder, 'h.mp4')), v1);
});

test('copy (C-017): a kept file that cannot be deleted keeps its record for the next pass', async () => {
  const t = setup(), v1 = Buffer.from('v1'), v2 = Buffer.from('v2!');
  fs.writeFileSync(path.join(t.folder, 'h.mp4'), v1);
  await run(copy.deliver, opts(t, 'h.mp4', t.src('h.mp4', v2), v2));
  const kept = path.join(t.courierDir, 'Previous', 'hype_videos', '2026-12-04', 'h.mp4');
  const year = { schoolYear: '2026-2027', files: [], windows: [] };
  await copy.tidyPrevious(t.courierDir, year, NOW);
  // A folder in the kept file's place: unlink refuses it (EISDIR/EPERM), as Windows refuses a file in use.
  fs.unlinkSync(kept); fs.mkdirSync(kept);
  assert.deepEqual(await copy.tidyPrevious(t.courierDir, { ...year, schoolYear: '2027-2028' }, NOW), { cleared: 0, problem: null });
  assert.deepEqual(index(t).records.map(r => r.id), [1]);
  assert.equal(index(t).schoolYear, '2027-2028');
  fs.rmdirSync(kept); fs.writeFileSync(kept, v1);
  // The year has moved on, so the record is cleared by its own date once it has one; the rollover's leftovers go now.
  assert.deepEqual(await copy.tidyPrevious(t.courierDir, { ...year, schoolYear: '2027-2028' }, NOW), { cleared: 1, problem: null });
  assert.deepEqual(index(t).records, []);
  assert.equal(fs.existsSync(kept), false);
});

test('copy plan (C-017): a saved name is a bare Windows file name', () => {
  for (const n of ['hype-opening.mp4', 'ROW.png', 'Game Night 1.jpg', 'colours', 'a'.repeat(120), 'icon.png', 'console.mp4', 'COM10.png', 'é.png'])
    assert.equal(plan.safeName(n), true, n);
  for (const n of ['', '../esc.png', '..', '.', 'a/b.png', 'a\\b.png', 'C:x.png', 'C:', '\\\\srv\\share\\x.png', '/etc/x', 'x.png.',
    'x.png ', ' x.png', 'CON', 'con.mp4', 'con.txt.mp4', 'Nul.png', 'COM1.png', 'lpt9', 'PRN.txt', 'AUX', 'a'.repeat(121), 'a\u0000b', 'a\nb',
    'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b', null, undefined, 3])
    assert.equal(plan.safeName(n), false, JSON.stringify(n));
});

test('copy plan (C-028): a saved name ending in the courier\'s own temp or old suffix is refused, in any case', () => {
  for (const n of ['colours.json.courier-new', 'colours.json.courier-old', 'x.COURIER-NEW', 'x.Courier-Old', '.courier-new', 'a.png.courier-new'])
    assert.equal(plan.safeName(n), false, n);
  for (const n of ['colours.json', 'x.courier-news', 'x.courier-new.png', 'courier-new', 'x.courier-older'])
    assert.equal(plan.safeName(n), true, n);
});

test('copy: a kept version whose file left every list goes after 30 days; one still listed waits for its event', async () => {
  const rec = (id, fileKey) => ({ id, job: 'hype_videos', rel: `hype_videos/2026-12-04/${id}.mp4`, savedName: id + '.mp4', fileKey, version: 1, size: 1, md5: 'a'.repeat(32), sha256: null, keptAtMs: 1, clearAfterMs: null });
  const index = { ...plan.emptyIndex(), nextId: 4, records: [rec(1, 'EF0001'), rec(2, 'EF0002'), rec(3, null)] };
  const dated = plan.dateUnlisted(index, [{ files: [{ fileKey: 'EF0002' }] }, { files: [] }], 1000);
  assert.deepEqual(dated.records.map(r => r.clearAfterMs), [1000 + 30 * 24 * 3600e3, null, null]);
  assert.ok(plan.checkIndex(dated), 'an older courier still reads it');
  assert.deepEqual(plan.dateUnlisted(dated, [{ files: [] }], 5000).records[0].clearAfterMs, dated.records[0].clearAfterMs, 'dated once');
});

test('copy: a player that repeats a video lets go for a moment; it is not swapped in that gap', async () => {
  const t = setup(), real = path.join(t.folder, 'h.mp4'), source = path.join(t.root, 'next.mp4');
  fs.writeFileSync(real, 'playing');
  fs.writeFileSync(source, 'the next');
  const bytes = Buffer.from('the next'), h = a => crypto.createHash(a).update(bytes).digest('hex');
  let clock = 0, over = false, waited = 0;
  const go = () => copy.deliver({ job: 'hype_videos', folder: t.folder, savedName: 'h.mp4', source, expect: { size: bytes.length, md5: h('md5'), sha256: h('sha256') },
    courierDir: t.courierDir, nowMs: NOW, fileKey: 'EF0001', version: 2,
    hooks: { freeBytes: () => 1e12, wait: ms => { clock += ms; waited += ms; }, fileInUse: () => !over && clock >= 300 } });   // free for 0.3 s, then the next round
  assert.equal((await go()).code, 'FILE_IN_USE');
  assert.equal(fs.readFileSync(real, 'utf8'), 'playing');
  over = true; waited = 0;
  assert.equal((await go()).code, 'DELIVERED');
  assert.ok(waited >= 1000 && waited <= 2000, 'about a second');
});

test('copy (C-028): a saved name ending .courier-new or .courier-old is never delivered, and the file of that name is never touched', async () => {
  const t = setup(), bytes = Buffer.from('from the list');
  for (const name of ['colours.json.courier-new', 'colours.json.courier-old', 'colours.json.COURIER-New', 'Colours.json.Courier-OLD']) {
    const his = path.join(t.folder, name);
    fs.writeFileSync(his, 'his own');
    const r = await run(copy.deliver, opts(t, name, t.src('c.json', bytes), bytes));
    assert.deepEqual([r.ok, r.code], [false, 'BAD_NAME'], name);
    assert.equal(await copy.recover(t.folder, name, { courierDir: t.courierDir, job: 'hype_videos', nowMs: NOW }), 'bad_name', name);
    assert.equal(fs.readFileSync(his, 'utf8'), 'his own', name);
    assert.deepEqual(listing(t.folder), [name], name);
    fs.unlinkSync(his);
  }
  assert.equal(fs.existsSync(path.join(t.courierDir, 'Previous')), false, 'nothing kept in Previous');
});

test('copy (C-017): a name that would leave the job folder is refused; nothing is written or deleted', async () => {
  const t = setup(), bytes = Buffer.from('escape');
  const outside = path.join(t.root, 'esc.png'), outsideTmp = path.join(t.root, 'x.png.courier-new');
  fs.writeFileSync(outsideTmp, 'not ours');
  for (const name of ['../esc.png', '..\\esc.png', 'sub/esc.png', 'CON.png', 'x.png ', path.join(t.root, 'esc.png')]) {
    const r = await run(copy.deliver, opts(t, name, t.src('e.png', bytes), bytes));
    assert.deepEqual([r.ok, r.code], [false, 'BAD_NAME'], name);
  }
  assert.equal(fs.existsSync(outside), false);
  assert.deepEqual(listing(t.folder), []);
  assert.equal(await copy.recover(t.folder, '../x.png', { courierDir: t.courierDir, job: 'hype_videos', nowMs: NOW }), 'bad_name');
  assert.equal(fs.readFileSync(outsideTmp, 'utf8'), 'not ours');
  // An index naming a bad saved name restores nothing.
  const p = path.join(t.courierDir, 'Previous');
  fs.mkdirSync(path.join(p, 'logos', '2026-12-04'), { recursive: true });
  fs.writeFileSync(path.join(p, 'logos', '2026-12-04', 'x.png'), bytes);
  fs.writeFileSync(path.join(p, 'index.json'), JSON.stringify({ indexVersion: 1, schoolYear: null, nextId: 2, records: [{ id: 1,
    job: 'logos', rel: 'logos/2026-12-04/x.png', savedName: '..', fileKey: null, version: null, size: bytes.length,
    md5: md5(bytes), sha256: null, keptAtMs: NOW, clearAfterMs: null }] }));
  const r = await run(copy.restore, { courierDir: t.courierDir, id: 1, folder: t.folder, nowMs: NOW, hooks: ROOM });
  assert.deepEqual([r.ok, r.code], [false, 'BAD_NAME']);
  assert.deepEqual(listing(t.folder), []);
});

test('copy (C-017): Previous on another drive needs room for the old version there too', async () => {
  const t = setup(), v1 = Buffer.from('old version'), v2 = Buffer.from('v2');
  const real = path.join(t.folder, 'h.mp4');
  fs.writeFileSync(real, v1);
  const prev = path.join(t.courierDir, 'Previous');
  const hooks = { ...ROOM, sameDrive: () => false, freeBytes: p => (p.startsWith(prev) ? v1.length - 1 : 1e12) };
  const r = await run(copy.deliver, opts(t, 'h.mp4', t.src('h.mp4', v2), v2, { hooks }));
  assert.deepEqual([r.ok, r.code, r.neededBytes, r.freeBytes], [false, 'NO_SPACE', v1.length, v1.length - 1]);
  assert.deepEqual(fs.readFileSync(real), v1);
  assert.deepEqual(listing(t.folder), ['h.mp4']);
  const ok = await run(copy.deliver, opts(t, 'h.mp4', t.src('h.mp4', v2), v2, { hooks: { ...hooks, freeBytes: () => 1e12 } }));
  assert.equal(ok.code, 'DELIVERED');
});

test('copy (C-017): a failed move into Previous is reported; the new file stays and the old waits beside it', async () => {
  const t = setup(), v1 = Buffer.from('v1'), v2 = Buffer.from('v2!');
  fs.writeFileSync(path.join(t.folder, 'h.mp4'), v1);
  fs.mkdirSync(path.join(t.courierDir, 'Previous', 'hype_videos'), { recursive: true });
  fs.writeFileSync(path.join(t.courierDir, 'Previous', 'hype_videos', '2026-12-04'), 'a file where the day folder goes');
  const r = await run(copy.deliver, opts(t, 'h.mp4', t.src('h.mp4', v2), v2));
  assert.deepEqual([r.ok, r.code, r.previousId, r.previousProblem], [true, 'DELIVERED', null, 'INTERNAL_ERROR']);
  assert.deepEqual(fs.readFileSync(path.join(t.folder, 'h.mp4')), v2);
  assert.deepEqual(fs.readFileSync(path.join(t.folder, 'h.mp4.courier-old')), v1);
});

test('copy (C-017): a move across drives that fails part way leaves no partial file in Previous', async () => {
  const t = setup(), from = path.join(t.folder, 'a'), to = path.join(t.courierDir, 'b'), there = path.join(t.courierDir, 'c');
  fs.writeFileSync(from, 'whole'); fs.writeFileSync(there, 'someone else');
  const exdev = () => { const e = new Error('x'); e.code = 'EXDEV'; throw e; };
  const ops = { rename: async () => exdev(), unlink: fs.promises.unlink,
    copyFile: async (a, b) => { fs.writeFileSync(b, 'wh'); const e = new Error('full'); e.code = 'ENOSPC'; throw e; } };
  await assert.rejects(copy.moveFile(from, to, ops), { code: 'ENOSPC' });
  assert.equal(fs.existsSync(to), false);
  assert.equal(fs.readFileSync(from, 'utf8'), 'whole');
  await assert.rejects(copy.moveFile(from, there, { ...ops, copyFile: fs.promises.copyFile }), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(there, 'utf8'), 'someone else');
});

test('copy (C-017): a move across drives whose source cannot be deleted leaves no untracked copy in Previous', async () => {
  const t = setup(), from = path.join(t.folder, 'a.courier-old'), to = path.join(t.courierDir, 'b');
  fs.writeFileSync(from, 'whole');
  const ops = { rename: async () => { const e = new Error('x'); e.code = 'EXDEV'; throw e; }, copyFile: fs.promises.copyFile,
    unlink: async p => { if (p === from) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; } return fs.promises.unlink(p); } };
  await assert.rejects(copy.moveFile(from, to, ops), { code: 'EBUSY' });
  assert.equal(fs.existsSync(to), false);
  assert.equal(fs.readFileSync(from, 'utf8'), 'whole');
});

test('copy: no result carries a path or a file name (hard rule 3)', () => {
  assert.ok(results.length >= 20);
  const allowed = new Set(['ok', 'code', 'job', 'replaced', 'previousId', 'previousProblem', 'neededBytes', 'freeBytes', 'ready']);
  for (const r of results) {
    for (const [k, v] of Object.entries(r)) {
      if (k === 'cause') { assert.deepEqual(Object.keys(v), ['why', 'at', 'line']); assert.match(v.why + (v.at || ''), /^[A-Z0-9_]+$/); assert.ok(Number.isSafeInteger(v.line)); continue; }
      assert.ok(allowed.has(k), k);
      if (typeof v === 'string') assert.match(v, /^[A-Za-z_]+$/, k);
    }
  }
});

test('deliver: the new bytes are flushed to the disk before the swap, the checked copy got ready earlier too', async () => {
  const t = setup(), v1 = Buffer.from('first'), v2 = Buffer.from('second one');
  fs.writeFileSync(path.join(t.folder, 'hype.mp4'), v1);
  const order = [];
  const hooks = { ...ROOM, flush: async f => { order.push('flush ' + path.basename(f)); }, rename: async (a, b) => { order.push('swap'); await fs.promises.rename(a, b); } };
  const o = opts(t, 'hype.mp4', t.src('v2.mp4', v2), v2, { hooks });
  assert.equal((await copy.deliver({ ...o, stage: true })).code, 'STAGED');
  assert.deepEqual(order.splice(0), ['flush hype.mp4.courier-new']);
  assert.equal((await copy.deliver(o)).code, 'DELIVERED');
  assert.deepEqual(order, ['flush hype.mp4.courier-new', 'swap']);
});

test('deliver: a disk that cannot keep the new bytes leaves the real file as it was', async () => {
  const t = setup(), v1 = Buffer.from('first'), v2 = Buffer.from('second one');
  fs.writeFileSync(path.join(t.folder, 'hype.mp4'), v1);
  const r = await copy.deliver(opts(t, 'hype.mp4', t.src('v2.mp4', v2), v2, { hooks: { ...ROOM, flush: async () => { throw Object.assign(new Error('io'), { code: 'EIO' }); } } }));
  assert.equal(r.code, 'INTERNAL_ERROR');
  assert.deepEqual(listing(t.folder), ['hype.mp4']);
  assert.equal(fs.readFileSync(path.join(t.folder, 'hype.mp4'), 'utf8'), 'first');
});

test('deliver: a virus scanner holding the new file for a moment does not fail the swap; one that stays puts the old file back', async () => {
  const t = setup(), v1 = Buffer.from('first'), v2 = Buffer.from('second one');
  fs.writeFileSync(path.join(t.folder, 'hype.mp4'), v1);
  let refuse = 2;
  const rename = async (a, b) => { if (a.endsWith('.courier-new') && refuse-- > 0) throw Object.assign(new Error('x'), { code: 'EPERM' }); await fs.promises.rename(a, b); };
  const o = opts(t, 'hype.mp4', t.src('v2.mp4', v2), v2, { hooks: { ...ROOM, rename } });
  refuse = 99;
  assert.equal((await copy.deliver(o)).code, 'INTERNAL_ERROR');
  assert.deepEqual(listing(t.folder), ['hype.mp4']);
  assert.equal(fs.readFileSync(path.join(t.folder, 'hype.mp4'), 'utf8'), 'first');
  refuse = 2;
  assert.equal((await copy.deliver(o)).code, 'DELIVERED');
  assert.equal(fs.readFileSync(path.join(t.folder, 'hype.mp4'), 'utf8'), 'second one');
});

test('Previous: tidying writes its index only when something changed', async () => {
  const t = setup(), list = { schoolYear: '2026-2027', windows: [], files: [] };
  await copy.tidyPrevious(t.courierDir, list, NOW);
  const f = path.join(t.courierDir, 'Previous', 'index.json');
  fs.utimesSync(f, 1, 1);
  await copy.tidyPrevious(t.courierDir, list, NOW + HOUR);
  assert.equal(fs.statSync(f).mtimeMs, 1000);
});

test('hashes: a file that changes while it is read is not remembered', async t => {
  const s = setup(), f = s.src('a.mp4', Buffer.from('aaaa')), real = fs.promises.open;
  t.mock.method(fs.promises, 'open', async (...a) => { fs.writeFileSync(f, 'bbbb'); fs.utimesSync(f, 5, 5); return real(...a); });
  await copy.hashes(f);
  assert.equal(await copy.knownHashes(f), null);
});
