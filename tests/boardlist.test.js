'use strict';
// C-003: reading a board list through Drive for desktop (L1-L8, L10) and waiting for each entry's file to finish
// syncing (L9, L11). The courier's own reader must give every board-list fixture's expected result (docs/contract/
// README.md › Fixtures); the file side runs on made-up trees.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const core = require('../src/core/boardlist.js');
const machine = require('../src/machine/boardlist.js');

const CONTRACT = path.join(__dirname, '..', 'docs', 'contract');
const FIX = path.join(CONTRACT, 'fixtures', 'board-lists');
const valid = machine.makeListValidator();
const NOW = Date.parse('2026-12-04T15:00:00-06:00');
const MIN = 60e3;
const WIN = process.platform === 'win32';
const md5 = b => crypto.createHash('md5').update(b).digest('hex');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));

// Every result the machine side gives in these tests is checked for paths and names at the end.
const results = [];
const keep = r => { results.push(r); return r; };

// ---- the list: every contract fixture ----

test('board list: the shipped schema is the contract\'s board-list.schema.json', () => {
  assert.deepEqual(readJson(path.join(__dirname, '..', 'src', 'core', 'contract', 'board-list.schema.json')),
    readJson(path.join(CONTRACT, 'board-list.schema.json')));
});

for (const c of fs.readdirSync(FIX).filter(n => fs.statSync(path.join(FIX, n)).isDirectory()).sort()) {
  test('board list: the courier\'s reader gives fixture ' + c + ' its expected result', () => {
    const exp = readJson(path.join(FIX, c, 'expected.json'));
    const bytes = fs.readFileSync(path.join(FIX, c, 'list.json'));
    const prior = exp.prior ? { ...exp.prior, bytes: fs.readFileSync(path.join(CONTRACT, 'fixtures', exp.prior.bytes)) } : null;
    const got = core.readList(bytes, exp.folder, prior, valid);
    assert.equal(got.result, exp.result);
    if (exp.result === 'applied') {
      assert.equal(got.clearsPrevious, exp.clearsPrevious);
      assert.deepEqual(got.entries, exp.entries);
    }
  });
}

const base = () => core.parseList(fs.readFileSync(path.join(FIX, '01-valid', 'list.json')));
const bytesOf = doc => Buffer.from(JSON.stringify(doc));

test('board list L1: the bytes are read exactly as the contract says', () => {
  const ok = s => core.parseList(Buffer.from(s)) !== undefined;
  assert.ok(ok('{"a":[1,2,{"b":null}]}'));
  assert.ok(!ok('{"a":1,"a":2}'), 'duplicate key');
  assert.ok(!ok('{"a":1.0}'), 'a non-integer number, even 1.0');
  assert.ok(!ok('{"a":1e2}'), 'an exponent');
  assert.ok(!ok('{"a":9007199254740992}'), 'over 2^53-1');
  assert.ok(ok('{"a":9007199254740991}'));
  assert.ok(ok('{"a":-1}'), 'a negative integer reads; the schema refuses it (SCHEMA_INVALID, not UNREADABLE)');
  assert.ok(!ok('"\\ud800"'), 'lone surrogate');
  assert.ok(ok('"\\ud83c\\udfc8"'));
  assert.ok(!ok('{"a":"x\ny"}'), 'a raw control character');
  assert.ok(!ok('{"a":1} x'), 'trailing text');
  assert.ok(!core.parseList(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{}')])), 'BOM');
  assert.ok(!core.parseList(Buffer.from([0x7b, 0xff, 0x7d])), 'not UTF-8');
  const nest = n => '['.repeat(n) + ']'.repeat(n);   // n arrays: the innermost is at depth n-1
  assert.ok(ok(nest(33)), 'depth 32');
  assert.ok(!ok(nest(34)), 'depth 33');
  const big = Buffer.from('"' + 'a'.repeat(core.MAX_LIST_BYTES - 2) + '"');
  assert.ok(core.parseList(big) !== undefined, 'exactly 1,048,576 bytes');
  assert.equal(core.parseList(Buffer.concat([big, Buffer.from(' ')])), undefined, 'one byte over');
  assert.equal(core.parseList(Buffer.from('null')), null, 'null reads as null');
  assert.ok(!Object.prototype.hasOwnProperty.call(Object.prototype, 'x'));
  const proto = core.parseList(Buffer.from('{"__proto__":{"x":1}}'));
  assert.equal(Object.getPrototypeOf(proto), Object.prototype, 'a "__proto__" key is an ordinary key');
  assert.deepEqual(Object.keys(proto), ['__proto__']);
});

test('board list: a negative number is SCHEMA_INVALID and 12.0 is UNREADABLE', () => {
  const d = base(); d.files[0].size = -1;
  assert.equal(core.readList(bytesOf(d), 'BD0001', null, valid).result, 'SCHEMA_INVALID');
  const s = JSON.stringify(base()).replace('"listSequence":12', '"listSequence":12.0');
  assert.ok(s.includes('12.0'));
  assert.equal(core.readList(Buffer.from(s), 'BD0001', null, valid).result, 'UNREADABLE');
});

test('board list: the first list for a board applies and clears nothing; a top value that is not an object is UNKNOWN_VERSION', () => {
  const got = core.readList(bytesOf(base()), 'BD0001', null, valid);
  assert.equal(got.result, 'applied');
  assert.equal(got.clearsPrevious, false);
  assert.equal(got.doc.listSequence, 12);
  for (const s of ['[]', 'null', '7', '"piraiders-board-list/1"']) assert.equal(core.readList(Buffer.from(s), 'BD0001', null, valid).result, 'UNKNOWN_VERSION', s);
});

test('board list L10 across boards: one saved name in one job\'s folder with two different files refuses both', () => {
  const a = base(), b = base();
  b.boardKey = 'BD0002';
  b.files.forEach(f => { if (f.fileKey === 'EF0015') f.md5 = '0'.repeat(32); });
  const ra = core.readList(bytesOf(a), 'BD0001', null, valid), rb = core.readList(bytesOf(b), 'BD0002', null, valid);
  const jobOf = e => e.kind === 'video' ? 'hype_videos' : e.kind === 'picture' ? 'game_night_stills' : null;
  const out = core.crossBoardSeveral([{ boardKey: 'BD0001', ...ra }, { boardKey: 'BD0002', ...rb }], jobOf);
  assert.deepEqual([...out].sort(), ['BD0001/EF0015', 'BD0002/EF0015']);
  const same = core.crossBoardSeveral([{ boardKey: 'BD0001', ...ra }, { boardKey: 'BD0002', ...core.readList(bytesOf({ ...base(), boardKey: 'BD0002' }), 'BD0002', null, valid) }], jobOf);
  assert.equal(same.size, 0, 'the same bytes on two boards are one file');
  assert.equal(core.crossBoardSeveral([{ boardKey: 'BD0001', ...ra }, { boardKey: 'BD0002', ...rb }], () => null).size, 0, 'no job takes them');
});

test('board list L4: a broken list is logged once, 10 minutes after its bytes were first seen; new bytes start again', () => {
  let seen = {}, r;
  r = core.listProblemLog(seen, 'BD0001', 'aa', NOW); seen = r.seen; assert.equal(r.log, false);
  r = core.listProblemLog(seen, 'BD0001', 'aa', NOW + 10 * MIN - 1); seen = r.seen; assert.equal(r.log, false);
  r = core.listProblemLog(seen, 'BD0001', 'aa', NOW + 10 * MIN); seen = r.seen; assert.equal(r.log, true);
  r = core.listProblemLog(seen, 'BD0001', 'aa', NOW + 30 * MIN); seen = r.seen; assert.equal(r.log, false, 'once');
  r = core.listProblemLog(seen, 'BD0001', 'bb', NOW + 31 * MIN); seen = r.seen; assert.equal(r.log, false, 'new bytes');
  r = core.listProblemLog(seen, 'BD0001', 'bb', NOW + 41 * MIN); seen = r.seen; assert.equal(r.log, true);
  assert.deepEqual(core.listProblemClear(seen, 'BD0001'), {});
});

// ---- the sync decision (L9, L11) ----

const ENTRY = { fileKey: 'EF0012', version: 3, size: 5, md5: md5(Buffer.from('hello')), sha256: null };
const READ = { kind: 'read', size: 5, md5: md5(Buffer.from('hello')), sha256: sha(Buffer.from('hello')) };

test('sync: ready only when size and md5 match, and sha256 when the list gives one', () => {
  assert.equal(core.syncStep({}, ENTRY, READ, NOW).status, 'ready');
  assert.equal(core.syncStep({}, { ...ENTRY, sha256: READ.sha256 }, READ, NOW).status, 'ready');
  assert.equal(core.syncStep({}, { ...ENTRY, sha256: 'f'.repeat(64) }, READ, NOW).status, 'waiting');
  assert.equal(core.syncStep({}, { ...ENTRY, md5: 'f'.repeat(32) }, READ, NOW).status, 'waiting');
  assert.equal(core.syncStep({}, { ...ENTRY, size: 6 }, READ, NOW).status, 'waiting');
  for (const k of ['missing', 'placeholder', 'changed']) assert.equal(core.syncStep({}, ENTRY, { kind: k }, NOW).status, 'waiting', k);
  assert.equal(core.syncStep({}, ENTRY, { kind: 'stat', size: 5 }, NOW).status, 'waiting', 'a size alone is never the file');
});

test('sync: SYNC_TIMEOUT 15 minutes after first sight, sent once per (fileKey, version), still waiting for the file', () => {
  let t = {}, r;
  r = core.syncStep(t, ENTRY, { kind: 'missing' }, NOW); t = r.tracker;
  assert.deepEqual([r.status, r.code, r.send], ['waiting', null, false]);
  r = core.syncStep(t, ENTRY, { kind: 'placeholder' }, NOW + 15 * MIN - 1); t = r.tracker;
  assert.deepEqual([r.status, r.code, r.send], ['waiting', null, false], 'one millisecond before');
  r = core.syncStep(t, ENTRY, { kind: 'changed' }, NOW + 15 * MIN); t = r.tracker;
  assert.deepEqual([r.status, r.code, r.send], ['failed', 'SYNC_TIMEOUT', true], 'at 15 minutes');
  r = core.syncStep(t, ENTRY, { kind: 'missing' }, NOW + 25 * MIN); t = r.tracker;
  assert.deepEqual([r.status, r.code, r.send], ['failed', 'SYNC_TIMEOUT', false], 'sent once');
  r = core.syncStep(t, ENTRY, READ, NOW + 40 * MIN); t = r.tracker;
  assert.equal(r.status, 'ready', 'the courier kept waiting and the file came');
  assert.deepEqual(t, {});
  r = core.syncStep(t, { ...ENTRY, version: 4 }, { kind: 'missing' }, NOW + 41 * MIN);
  assert.equal(r.tracker['EF0012@4'].firstSeenMs, NOW + 41 * MIN, 'a new version has its own 15 minutes');
});

test('sync L9: a missing place in Drive, a link or a shortcut is FOLDER_MISSING at once, sent once', () => {
  let r = core.syncStep({}, ENTRY, { kind: 'unsafe' }, NOW);
  assert.deepEqual([r.status, r.code, r.send], ['failed', 'FOLDER_MISSING', true]);
  r = core.syncStep(r.tracker, ENTRY, { kind: 'unsafe' }, NOW + MIN);
  assert.deepEqual([r.status, r.code, r.send], ['failed', 'FOLDER_MISSING', false]);
  r = core.syncStep(r.tracker, ENTRY, { kind: 'unsafe' }, NOW + 15 * MIN);
  assert.deepEqual([r.status, r.code, r.send], ['failed', 'FOLDER_MISSING', false]);
  assert.throws(() => core.syncStep({}, ENTRY, READ, NaN));
});

test('sync: the tracker forgets entries no longer in any list', () => {
  const t = { 'EF0012@3': { firstSeenMs: NOW, sent: [] }, 'EF0099@1': { firstSeenMs: NOW, sent: [] } };
  assert.deepEqual(Object.keys(core.pruneTracker(t, [{ files: [ENTRY] }])), ['EF0012@3']);
});

// ---- the file side, on made-up trees ----

function tree() {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'courier-drive-'));
  const root = path.join(top, 'PiRaiders'), courierDir = path.join(top, 'courier');
  fs.mkdirSync(root); fs.mkdirSync(courierDir);
  const put = (rel, bytes) => { const p = path.join(root, ...rel.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, bytes); return p; };
  return { top, root, courierDir, put, done: () => fs.rmSync(top, { recursive: true, force: true }) };
}
const LIST = 'PiRaiders Broadcast Exchange/To Boards/BD0001/list.json';

// A list whose files are real made-up bytes under the tree.
function realList(t, opts = {}) {
  const doc = base();
  const bodies = {};
  doc.files = doc.files.filter(f => f.fileKey !== 'EF0021');   // one each of video, logo and data is plenty
  for (const f of doc.files) {
    const b = Buffer.from('made-up bytes of ' + f.fileKey + ' '.repeat(f.fileKey.length));
    bodies[f.fileKey] = b;
    f.size = b.length; f.md5 = md5(b); f.sha256 = opts.sha ? sha(b) : null;
    if (!opts.skip || !opts.skip.includes(f.fileKey)) t.put(f.drivePath, b);
  }
  t.put(LIST, bytesOf(doc));
  return { doc, bodies };
}

test('machine: a list read through the PiRaiders folder applies, and each file there is ready', async () => {
  const t = tree();
  try {
    realList(t, { sha: true });
    const got = keep(await machine.readBoardList({ root: t.root, boardKey: 'BD0001', valid }));
    assert.equal(got.result, 'applied');
    assert.match(got.sha256, /^[0-9a-f]{64}$/);
    const r = keep(await machine.checkEntries({ root: t.root, applied: got, tracker: {}, nowMs: NOW }));
    assert.deepEqual(Object.values(r.results).map(x => x.status), got.doc.files.map(() => 'ready'));
    assert.deepEqual(r.tracker, {});
  } finally { t.done(); }
});

test('machine: no list, a list over 1 MiB, a broken list and a list in another board\'s folder', async () => {
  const t = tree();
  try {
    assert.equal(keep(await machine.readBoardList({ root: t.root, boardKey: 'BD0001', valid })).result, 'NO_LIST');
    assert.equal(keep(await machine.readBoardList({ root: path.join(t.top, 'gone'), boardKey: 'BD0001', valid })).result, 'NO_LIST', 'Drive for desktop not running');
    t.put(LIST, Buffer.alloc(core.MAX_LIST_BYTES + 1, 0x20));
    assert.equal(keep(await machine.readBoardList({ root: t.root, boardKey: 'BD0001', valid })).result, 'UNREADABLE');
    t.put(LIST, Buffer.from('{"contractVersion":"piraiders-board-list/1",'));
    const half = keep(await machine.readBoardList({ root: t.root, boardKey: 'BD0001', valid }));
    assert.equal(half.result, 'UNREADABLE', 'half synced');
    assert.match(half.sha256, /^[0-9a-f]{64}$/, 'its bytes are known, for L4');
    const d = base(); d.boardKey = 'BD0002';
    t.put(LIST, bytesOf(d));
    assert.equal(keep(await machine.readBoardList({ root: t.root, boardKey: 'BD0001', valid })).result, 'NAME_MISMATCH');
    await assert.rejects(machine.readBoardList({ root: t.root, boardKey: '../BD0001', valid }), /bad board key/);
  } finally { t.done(); }
});

test('machine: a list that changes while it is read is LIST_CHANGING (the Engine\'s safe read gives up)', async () => {
  const t = tree();
  try {
    realList(t);
    const { safeReadFile } = require('../vendor/engine/exchange-safe-read.cjs');
    const file = path.join(t.root, ...LIST.split('/'));
    const read = o => safeReadFile({ ...o, active: () => { fs.appendFileSync(file, ' '); } });
    assert.equal(keep(await machine.readBoardList({ root: t.root, boardKey: 'BD0001', valid, read })).result, 'LIST_CHANGING');
  } finally { t.done(); }
});

test('machine: a list reached through a link is LIST_UNSAFE', { skip: WIN && 'links need Developer Mode on Windows' }, async () => {
  const t = tree();
  try {
    const elsewhere = path.join(t.top, 'elsewhere.json');
    fs.writeFileSync(elsewhere, bytesOf(base()));
    fs.mkdirSync(path.join(t.root, ...LIST.split('/').slice(0, -1)), { recursive: true });
    fs.symlinkSync(elsewhere, path.join(t.root, ...LIST.split('/')));
    assert.equal(keep(await machine.readBoardList({ root: t.root, boardKey: 'BD0001', valid })).result, 'LIST_UNSAFE');
  } finally { t.done(); }
});

test('machine L6: the applied list is kept in the courier\'s folder; the same bytes again are ignored, a higher list applies', async () => {
  const t = tree();
  try {
    const { doc } = realList(t);
    assert.equal(await machine.loadApplied(t.courierDir, 'BD0001'), null);
    const first = await machine.readBoardList({ root: t.root, boardKey: 'BD0001', valid });
    await machine.saveApplied(t.courierDir, 'BD0001', first.bytes);
    const prior = await machine.loadApplied(t.courierDir, 'BD0001');
    assert.deepEqual([prior.listSequence, prior.schoolYear], [12, '2026-2027']);
    assert.equal((await machine.readBoardList({ root: t.root, boardKey: 'BD0001', valid, prior })).result, 'ignored');
    t.put(LIST, bytesOf({ ...doc, listSequence: 11 }));
    assert.equal((await machine.readBoardList({ root: t.root, boardKey: 'BD0001', valid, prior })).result, 'STALE');
    t.put(LIST, bytesOf({ ...doc, listSequence: 13 }));
    assert.equal((await machine.readBoardList({ root: t.root, boardKey: 'BD0001', valid, prior })).result, 'applied');
    fs.writeFileSync(path.join(t.courierDir, 'Lists', 'BD0001.json'), 'not json');
    assert.equal(await machine.loadApplied(t.courierDir, 'BD0001'), null, 'a damaged record is no record');
    assert.deepEqual(fs.readdirSync(path.join(t.courierDir, 'Lists')), ['BD0001.json'], 'no temp file left');
  } finally { t.done(); }
});

test('machine: a missing file is waiting, a missing place in Drive is FOLDER_MISSING', async () => {
  const t = tree();
  try {
    const { doc } = realList(t, { skip: ['EF0015', 'SC0007'] });
    fs.rmSync(path.join(t.root, 'Logos'), { recursive: true, force: true });
    const logo = doc.files.find(f => f.fileKey === 'SC0007');
    assert.ok(!fs.existsSync(path.join(t.root, logo.drivePath.split('/')[0])), 'the logo\'s folder is gone');
    const applied = core.readList(bytesOf(doc), 'BD0001', null, valid);
    const r = keep(await machine.checkEntries({ root: t.root, applied, tracker: {}, nowMs: NOW }));
    assert.equal(r.results.EF0012.status, 'ready');
    assert.deepEqual(r.results.EF0015, { status: 'waiting', code: null, send: false }, 'its folder is there, the file not yet');
    assert.deepEqual(r.results.SC0007, { status: 'failed', code: 'FOLDER_MISSING', send: true });
  } finally { t.done(); }
});

test('machine: a Drive placeholder never counts as the file', async () => {
  const t = tree();
  try {
    const b = Buffer.from('the real hype video bytes');
    // A placeholder the file system shows as holding no blocks (sparse), where it can tell.
    const p = path.join(t.root, 'Hype Videos', 'stub.mp4');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const fd = fs.openSync(p, 'w'); fs.ftruncateSync(fd, b.length); fs.closeSync(fd);
    const st = fs.statSync(p, { bigint: true });
    if (!WIN && st.blocks === 0n) assert.equal((await machine.observeFile(t.root, 'Hype Videos/stub.mp4', b.length)).kind, 'placeholder');
    // Wherever the attributes can't be seen: the right size with the wrong bytes is read and is still not the file.
    const o = keep(await machine.observeFile(t.root, 'Hype Videos/stub.mp4', b.length, { isPlaceholder: () => false }));
    assert.equal(o.kind, 'read');
    assert.equal(core.syncStep({}, { fileKey: 'EF0012', version: 1, size: b.length, md5: md5(b), sha256: null }, o, NOW).status, 'waiting');
    // And the hook: a file reported as a placeholder is never read.
    let reads = 0;
    t.put('Hype Videos/real.mp4', b);
    const ph = await machine.observeFile(t.root, 'Hype Videos/real.mp4', b.length, { isPlaceholder: () => true, onChunk: () => { reads++; } });
    assert.deepEqual([ph.kind, reads], ['placeholder', 0]);
  } finally { t.done(); }
});

test('machine: a file that grows while it is read is waiting; once Drive has finished it is ready', async () => {
  const t = tree();
  try {
    const whole = Buffer.alloc(64 * 1024, 7);
    const half = whole.subarray(0, 32 * 1024);
    const p = t.put('Hype Videos/2026-2027/growing.mp4', half);
    const entry = { fileKey: 'EF0015', version: 1, size: half.length, md5: md5(half), sha256: null };
    let grown = false;
    const grow = () => { if (!grown) { grown = true; fs.appendFileSync(p, whole.subarray(half.length)); } };
    const o = keep(await machine.observeFile(t.root, 'Hype Videos/2026-2027/growing.mp4', half.length, { chunk: 4096, onChunk: grow }));
    assert.equal(o.kind, 'changed');
    let r = core.syncStep({}, entry, o, NOW);
    assert.equal(r.status, 'waiting');
    const full = { ...entry, size: whole.length, md5: md5(whole) };
    const again = keep(await machine.observeFile(t.root, 'Hype Videos/2026-2027/growing.mp4', whole.length, { chunk: 4096 }));
    assert.equal(core.syncStep(r.tracker, full, again, NOW + MIN).status, 'ready');
    // A file still the wrong size is not read at all.
    let reads = 0;
    const small = await machine.observeFile(t.root, 'Hype Videos/2026-2027/growing.mp4', whole.length + 1, { onChunk: () => { reads++; } });
    assert.deepEqual([small.kind, small.size, reads], ['stat', whole.length, 0]);
  } finally { t.done(); }
});

test('machine: a file rewritten at the same size while it is read is waiting (the same file before and after)', async () => {
  const t = tree();
  try {
    const a = Buffer.alloc(64 * 1024, 1), b = Buffer.alloc(64 * 1024, 2);
    const p = t.put('Hype Videos/2026-2027/rewritten.mp4', a);
    let done = false;
    const rewrite = () => {
      if (done) return;
      done = true;
      fs.writeFileSync(p, b);
      const later = new Date(Date.now() + 5000); fs.utimesSync(p, later, later);
    };
    const o = keep(await machine.observeFile(t.root, 'Hype Videos/2026-2027/rewritten.mp4', a.length, { chunk: 4096, onChunk: rewrite }));
    assert.equal(o.kind, 'changed');
  } finally { t.done(); }
});

test('machine: a file already checked is not read again while it stays the same; a changed one is', async () => {
  const t = tree();
  try {
    const b = Buffer.from('a still picture, made up');
    const p = t.put('Event Files/EV0101/still.png', b);
    let reads = 0;
    const hooks = { onChunk: () => { reads++; } };
    await machine.observeFile(t.root, 'Event Files/EV0101/still.png', b.length, hooks);
    await machine.observeFile(t.root, 'Event Files/EV0101/still.png', b.length, hooks);
    assert.equal(reads, 1);
    const c = Buffer.from(b); c[0] ^= 1;
    fs.writeFileSync(p, c);
    const future = new Date(Date.now() + 5000); fs.utimesSync(p, future, future);
    const o = await machine.observeFile(t.root, 'Event Files/EV0101/still.png', b.length, hooks);
    assert.equal(reads, 2);
    assert.equal(o.md5, md5(c));
  } finally { t.done(); }
});

test('machine L9: a link or a folder link out of the PiRaiders folder is FOLDER_MISSING, never read', { skip: WIN && 'links need Developer Mode on Windows' }, async () => {
  const t = tree();
  try {
    const b = Buffer.from('outside the PiRaiders folder');
    const outside = path.join(t.top, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'x.mp4'), b);
    fs.mkdirSync(path.join(t.root, 'Hype Videos'));
    fs.symlinkSync(path.join(outside, 'x.mp4'), path.join(t.root, 'Hype Videos', 'x.mp4'));
    fs.symlinkSync(outside, path.join(t.root, 'Linked'));
    let reads = 0;
    const hooks = { onChunk: () => { reads++; } };
    assert.equal(keep(await machine.observeFile(t.root, 'Hype Videos/x.mp4', b.length, hooks)).kind, 'unsafe');
    assert.equal(keep(await machine.observeFile(t.root, 'Linked/x.mp4', b.length, hooks)).kind, 'unsafe');
    assert.equal(reads, 0);
    fs.mkdirSync(path.join(t.root, 'Hype Videos', 'a folder.mp4'));
    assert.equal((await machine.observeFile(t.root, 'Hype Videos/a folder.mp4', 1)).kind, 'unsafe', 'not a file');
  } finally { t.done(); }
});

// Review of #22: each safety check has a test that only it catches. Links that the real file system can make come
// first; checks that a later one backs up are reached by swapping one fs.promises or path function for the call
// (src/machine/boardlist.js looks them up at call time), as C-015 does for the Engine's safe read.
async function patched(obj, name, wrap, fn) {
  const orig = obj[name];
  obj[name] = wrap(orig);
  try { return await fn(); } finally { obj[name] = orig; }
}
const fsp = fs.promises;
const bumpIno = st => Object.assign(Object.create(Object.getPrototypeOf(st)), st, { ino: st.ino + 1n });

test('machine L9: a folder on the way that is a link, even one pointing inside the PiRaiders folder, is FOLDER_MISSING', { skip: WIN && 'links need Developer Mode on Windows' }, async () => {
  const t = tree();
  try {
    const b = Buffer.from('a video inside the folder');
    t.put('Hype Videos/x.mp4', b);
    fs.symlinkSync(path.join(t.root, 'Hype Videos'), path.join(t.root, 'Alias'));
    let reads = 0;
    assert.equal(keep(await machine.observeFile(t.root, 'Alias/x.mp4', b.length, { onChunk: () => { reads++; } })).kind, 'unsafe');
    assert.equal(reads, 0);
  } finally { t.done(); }
});

test('machine L9: a PiRaiders folder that is itself a link is refused', { skip: WIN && 'links need Developer Mode on Windows' }, async () => {
  const t = tree();
  try {
    const b = Buffer.from('a video');
    t.put('Hype Videos/x.mp4', b);
    const link = path.join(t.top, 'PiRaiders link');
    fs.symlinkSync(t.root, link);
    assert.equal(keep(await machine.observeFile(link, 'Hype Videos/x.mp4', b.length)).kind, 'unsafe');
    assert.equal((await machine.observeFile(t.root, 'Hype Videos/x.mp4', b.length)).kind, 'read', 'the folder itself reads');
  } finally { t.done(); }
});

test('machine L9: a file whose real place is outside the PiRaiders folder is refused (the realpath check alone)', async () => {
  const t = tree();
  try {
    const b = Buffer.from('a video');
    const file = t.put('Hype Videos/x.mp4', b);
    const outside = path.join(t.top, 'outside.mp4');
    const o = await patched(fsp, 'realpath', orig => async p => (path.resolve(p) === path.resolve(file) ? outside : orig(p)),
      () => machine.observeFile(t.root, 'Hype Videos/x.mp4', b.length));
    assert.equal(keep(o).kind, 'unsafe');
  } finally { t.done(); }
});

test('machine L9: a joined path outside the PiRaiders folder is refused (the within check alone)', async () => {
  const t = tree();
  try {
    const b = Buffer.from('a video');
    const inside = t.put('Hype Videos/x.mp4', b);
    const outside = path.join(t.top, 'outside.mp4');
    fs.writeFileSync(outside, b);
    // The words of drivePath can't leave the folder, so the join is made to; realpath is made to agree, so only the
    // within check stands between them.
    const o = await patched(path, 'join', orig => (...a) => (a[a.length - 1] === 'x.mp4' ? outside : orig(...a)),
      () => patched(fsp, 'realpath', orig => async p => (path.resolve(p) === path.resolve(outside) ? inside : orig(p)),
        () => machine.observeFile(t.root, 'Hype Videos/x.mp4', b.length)));
    assert.equal(keep(o).kind, 'unsafe');
  } finally { t.done(); }
});

test('machine: a file that is another file when it is looked at again after the read is waiting (each after-check alone)', async () => {
  const t = tree();
  try {
    const b = Buffer.alloc(16 * 1024, 3);
    const file = t.put('Hype Videos/2026-2027/swapped.mp4', b);
    const look = () => machine.observeFile(t.root, 'Hype Videos/2026-2027/swapped.mp4', b.length, { chunk: 4096 });
    // The path, looked at after the read, names another file (swapped in between the read and the final look).
    let calls = 0;
    const byPath = await patched(fsp, 'lstat', orig => async (p, o) => {
      const st = await orig(p, o);
      return path.resolve(p) === path.resolve(file) && ++calls === 2 ? bumpIno(st) : st;
    }, look);
    assert.equal(keep(byPath).kind, 'changed', 'the path\'s file after the read');
    // The open handle's file, asked after the read, is not the one first seen.
    const handleWith = (statNo, readFn) => orig => async (...a) => {
      const fh = await orig(...a);
      let n = 0;
      const stat = fh.stat.bind(fh), read = fh.read.bind(fh);
      fh.stat = async o => { const st = await stat(o); return ++n === statNo ? bumpIno(st) : st; };
      if (readFn) fh.read = readFn(read);
      return fh;
    };
    assert.equal(keep(await patched(fsp, 'open', handleWith(2), look)).kind, 'changed', 'the handle after the read');
    assert.equal(keep(await patched(fsp, 'open', handleWith(1), look)).kind, 'changed', 'the handle when opened');
    // Fewer bytes came than the file's size, with every look the same (the size check alone).
    let reads = 0;
    const short = handleWith(0, read => async (...a) => (++reads > 1 ? { bytesRead: 0, buffer: a[0] } : read(...a)));
    assert.equal(keep(await patched(fsp, 'open', short, look)).kind, 'changed', 'a short read');
    assert.equal((await look()).kind, 'read', 'unpatched, the same file reads');
  } finally { t.done(); }
});

test('machine: a path that leaves the folder by its words is refused before any file is looked at', async () => {
  const t = tree();
  try {
    for (const p of ['../x.mp4', 'a/../../x.mp4', './x.mp4', 'a//x.mp4', 'a\\x.mp4', 'C:/x.mp4', '']) {
      assert.equal((await machine.observeFile(t.root, p, 1)).kind, 'unsafe', p);
    }
    assert.equal((await machine.observeFile('relative/root', 'x.mp4', 1)).kind, 'unsafe');
  } finally { t.done(); }
});

test('machine: no result carries a path, a file name or free text (hard rule 3)', () => {
  assert.ok(results.length >= (WIN ? 12 : 15), 'only ' + results.length + ' results gathered');   // the link tests skip on Windows
  const allowedKeys = new Set(['result', 'sha256', 'kind', 'size', 'md5', 'status', 'code', 'send', 'tracker', 'results', 'firstSeenMs', 'sent']);
  const walk = (v, key) => {
    if (Buffer.isBuffer(v)) return;
    if (Array.isArray(v)) return v.forEach(x => walk(x, key));
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (['bytes', 'doc', 'entries', 'clearsPrevious'].includes(k)) continue;   // the applied list itself, for the pass
        if (!/^[A-Z]{2}\d{4,8}(-[A-Z0-9]{1,8})?(@\d+)?$/.test(k)) assert.ok(allowedKeys.has(k), 'key ' + k);
        walk(x, k);
      }
      return;
    }
    if (typeof v === 'string') assert.match(v, /^(?:[A-Z_]+|[a-z]+|[0-9a-f]{32}|[0-9a-f]{64})$/, key + ': ' + v);
  };
  for (const r of results) walk(r);
});

test('L10 refuses conflicting known digests even when the first entry has none', () => {
  const a = 'a'.repeat(64), b = 'b'.repeat(64);
  for (const source of base().files.slice(0, 2)) {
    for (const pair of [[a,b], [b,a], [a,a], [null,a], [null,null]]) {
      for (let position = 0; position < 3; position++) {
        const digests = pair.slice();
        digests.splice(position, 0, null);
        const doc = base();
        const group = digests.map((sha256, i) => ({ ...source, sha256, fileKey: 'EF700' + i }));
        const unrelated = doc.files[2];
        doc.files = [...group, unrelated];
        const got = core.readList(bytesOf(doc), doc.boardKey, null, valid);
        assert.equal(got.result, 'applied');
        assert.ok(got.entries[unrelated.fileKey].savedAs);
        for (const { fileKey } of group) {
          if (pair[0] && pair[0] !== pair[1]) assert.equal(got.entries[fileKey].refused, 'SEVERAL_FILES');
          else assert.ok(got.entries[fileKey].savedAs);
        }
      }
    }
  }
});

test('machine: a read Google Drive never answers is let go, not opened again while it hangs, and read once it ends', async () => {
  const t = tree();
  try {
    const b = Buffer.from('hype'), at = n => 'Hype Videos/' + n + '.mp4';
    for (const n of ['a', 'b', 'c', 'd', 'e']) t.put(at(n), b);
    let opens = 0;
    const waiting = [];
    const open = (...a) => { opens++; return new Promise((resolve, reject) => waiting.push(() => fs.promises.open(...a).then(resolve, reject))); };
    const hooks = { open, stallMs: 30 };
    assert.equal((await machine.observeFile(t.root, at('a'), b.length, hooks)).kind, 'changed');
    assert.equal((await machine.observeFile(t.root, at('a'), b.length, hooks)).kind, 'changed');
    assert.equal(opens, 1, 'never a second open behind the one that hangs');
    assert.equal((await machine.observeFile(t.root, at('b'), b.length)).kind, 'read', 'other files go on');
    for (const n of ['c', 'd', 'e']) await machine.observeFile(t.root, at(n), b.length, hooks);
    assert.equal(opens, 4);
    assert.equal((await machine.observeFile(t.root, at('b'), b.length)).kind, 'changed', 'with four hanging, nothing more is asked of Drive');
    for (const go of waiting) go();
    await new Promise(r => setTimeout(r, 100));
    assert.equal((await machine.observeFile(t.root, at('a'), b.length)).kind, 'read');
  } finally { t.done(); }
});

test('machine: a slow file that keeps coming is not let go', async () => {
  const t = tree();
  try {
    const b = Buffer.alloc(8, 'x');
    t.put('Hype Videos/slow.mp4', b);
    const o = await machine.observeFile(t.root, 'Hype Videos/slow.mp4', b.length, { chunk: 1, stallMs: 200, onChunk: () => new Promise(r => setTimeout(r, 50)) });
    assert.equal(o.kind, 'read');
  } finally { t.done(); }
});
