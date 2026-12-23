'use strict';
// C-008: Daktronics buttons. Names and the files they play, the pointer checks, his edits sent back as a button_map
// and confirmed by the next list, and new buttons' files copied in first (decisions M and N). Everything here is made up.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const rule = require('../src/core/buttons.js');
const jobs = require('../src/core/jobs.js');
const store = require('../src/machine/buttons.js');
const settingsStore = require('../src/machine/settings.js');
const machine = require('../src/machine/boardlist.js');
const { createPass } = require('../src/machine/pass.js');
const logfmt = require('../src/app/log.js');

const NOW = Date.parse('2026-12-04T15:00:00-06:00');
const HOUR = 3600e3;
const LEAF = '6a1f0b2c-7d3e-4f5a-9b6c-1d2e3f4a5b6c';
const md5 = b => crypto.createHash('md5').update(b).digest('hex');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'courier-buttons-'));

function entry({ fileKey, text, button = null, suggested = null, kind = 'video', tags = ['hype'] }) {
  const bytes = Buffer.from(text);
  return { fileKey, version: 1, kind, tags, button, suggestedFileName: suggested, teamCode: null,
    drivePath: 'Hype Videos/' + fileKey + '.mp4', size: bytes.length, md5: md5(bytes), sha256: sha(bytes), eventKeys: [], sendNow: null, text };
}
const OPENING = { buttonKey: 'BB0003', buttonName: 'Opening hype', fileName: 'hype-opening.mp4' };
const ROWLETT = { buttonKey: 'BB0004', buttonName: 'Rowlett 10/15 hype', fileName: 'rowlett.mp4' };
const docOf = (files, listSequence = 12) => ({ contractVersion: 'piraiders-board-list/1', boardKey: 'BD0001', boardName: 'East gym',
  schoolYear: '2026-2027', listSequence, publishedAt: '2026-12-04T15:00:00-06:00', windows: [], files: files.map(({ text, ...e }) => e) });
const hypeOnly = e => (e.kind === 'video' ? 'hype_videos' : e.kind === 'picture' ? 'game_night_stills' : null);

// ---------- the core ----------

test('buttons: the list\'s buttons, one per button key, and the new buttons to make (decision N); pointer checks without case', () => {
  const doc = docOf([
    entry({ fileKey: 'BB0003', text: 'a', button: OPENING }),
    entry({ fileKey: 'EF0012', text: 'a', button: OPENING }),                  // the same file on two events: one button
    entry({ fileKey: 'BB0004', text: 'b', button: ROWLETT }),
    entry({ fileKey: 'EF0013', text: 'c', suggested: 'Senior night.jpg', kind: 'picture', tags: [] }),
    { ...entry({ fileKey: 'BD0001-COLOURS', text: '{}', suggested: 'colours.json', kind: 'data', tags: ['colours'] }) },
  ]);
  assert.deepEqual(rule.listButtons(doc, hypeOnly).map(b => [b.buttonKey, b.buttonName, b.fileName, b.job]),
    [['BB0003', 'Opening hype', 'hype-opening.mp4', 'hype_videos'], ['BB0004', 'Rowlett 10/15 hype', 'rowlett.mp4', 'hype_videos']]);
  assert.deepEqual(rule.toMake(doc, hypeOnly), [{ fileName: 'Senior night.jpg', job: 'game_night_stills' }], 'a data file is never a button');
  const files = { hype_videos: ['HYPE-OPENING.MP4'], game_night_stills: null };
  const v = rule.boardView('BD0001', doc, rule.empty(), hypeOnly, files);
  assert.deepEqual(v.buttons.map(b => [b.ref, b.pointer, b.edited]), [['BB0003', 'there', false], ['BB0004', 'missing', false]]);
  assert.deepEqual(v.toMake.map(m => m.pointer), ['unknown'], 'a folder that can\'t be read is not "missing"');
  assert.equal(v.synced, true);
  assert.equal(rule.missingCount(v), 1);
  // A button no job on this machine takes can't be checked.
  assert.equal(rule.pointer('a.mp4', null, files), 'unknown');
});

test('buttons: names are labels as typed (/ : \\ allowed, 1 to 64 code points); file names as the contract allows, measured the schema\'s way', () => {
  const validList = machine.makeListValidator();
  const listWith = (buttonName, fileName) => validList(docOf([entry({ fileKey: 'BB0003', text: 'a', button: { buttonKey: 'BB0003', buttonName, fileName } })]));
  const names = ['Rowlett 10/15 hype', 'a\\b:c', 'x', '🏈'.repeat(64), '🏈'.repeat(65), ' lead', 'trail ', 'tab\there', '', 'del\u007f', 'a\ud800'];
  for (const n of names) assert.equal(rule.goodName(n), n !== 'a\ud800' && listWith(n, 'a.mp4'), JSON.stringify(n));
  const files = ['a.mp4', 'CON', 'con.mp4', 'com1.txt', 'a/b.mp4', 'a\\b.mp4', 'a:b.mp4', 'trail.', 'trail ', ' lead.mp4', 'q?.mp4', '🏈'.repeat(120), '🏈'.repeat(121), 'Senior night.jpg', 'console.mp4'];
  for (const f of files) assert.equal(rule.goodFile(f), listWith('a', f), JSON.stringify(f));
});

test('buttons: his edits - a name, the file it plays (only a real file in its folder), a new button; each refused change says why', () => {
  const doc = docOf([entry({ fileKey: 'BB0003', text: 'a', button: OPENING })]);
  const files = { hype_videos: ['hype-opening.mp4', 'Hype Two.mp4'], game_night_stills: ['still.jpg'] };
  let s = rule.empty();
  const ed = (change) => rule.edit(s, 'BD0001', doc, change, hypeOnly, files, NOW);
  let r = ed({ op: 'rename', ref: 'BB0003', buttonName: 'Rowlett 10/15 hype' });
  assert.equal(r.ok, true); s = r.state;
  r = ed({ op: 'point', ref: 'BB0003', fileName: 'hype two.MP4' });
  assert.equal(r.ok, true); s = r.state;
  r = ed({ op: 'add', buttonName: 'Senior night', fileName: 'still.jpg', job: 'game_night_stills' });
  assert.deepEqual([r.ok, r.ref], [true, 'new-1']); s = r.state;
  const map = rule.buttonMap('BD0001', doc, s.boards.BD0001, hypeOnly);
  assert.deepEqual(map, { boardKey: 'BD0001', buttons: [
    { buttonKey: 'BB0003', buttonName: 'Rowlett 10/15 hype', fileName: 'Hype Two.mp4' },   // spelled as on disk
    { buttonKey: null, buttonName: 'Senior night', fileName: 'still.jpg' }] });
  assert.equal(s.boards.BD0001.unsent, true);
  const v = rule.boardView('BD0001', doc, s, hypeOnly, files);
  assert.deepEqual(v.buttons.map(b => [b.ref, b.pointer, b.edited]), [['BB0003', 'there', true], ['new-1', 'there', true]]);
  assert.equal(v.synced, false);
  // Refused, each with its code; the state is never changed by a refusal.
  assert.equal(ed({ op: 'point', ref: 'BB0003', fileName: 'not-here.mp4' }).code, 'BUTTON_FILE_NOT_THERE');
  assert.equal(ed({ op: 'point', ref: 'BB0003', fileName: '..\\hype-opening.mp4' }).code, 'BUTTON_FILE_NOT_THERE');
  assert.equal(ed({ op: 'point', ref: 'BB0003', fileName: 'C:\\clips\\hype-opening.mp4' }).code, 'BUTTON_FILE_NOT_THERE');
  assert.equal(ed({ op: 'add', buttonName: 'x', fileName: 'hype-opening.mp4', job: 'game_night_stills' }).code, 'BUTTON_FILE_NOT_THERE', 'another job\'s folder');
  assert.equal(ed({ op: 'add', buttonName: 'x', fileName: 'still.jpg', job: 'logos' }).code, 'BUTTON_NO_JOB');
  assert.equal(ed({ op: 'rename', ref: 'BB0003', buttonName: 'two\nlines' }).code, 'BUTTON_BAD_NAME');
  assert.equal(ed({ op: 'rename', ref: 'BB0099', buttonName: 'x' }).code, 'BUTTON_NOT_FOUND');
  assert.equal(ed({ op: 'delete', ref: 'BB0003' }).code, 'BUTTON_BAD_CHANGE');
  assert.equal(rule.edit(s, 'BD0002', doc, { op: 'rename', ref: 'BB0003', buttonName: 'x' }, hypeOnly, files, NOW).code, 'BUTTON_BAD_CHANGE');
  const unreadable = rule.edit(s, 'BD0001', doc, { op: 'point', ref: 'BB0003', fileName: 'hype-opening.mp4' }, hypeOnly, { hype_videos: null }, NOW);
  assert.equal(unreadable.code, 'BUTTON_FILE_NOT_THERE');
  // At most 100 buttons on a board (report-2 D5).
  let many = rule.empty();
  const lots = { game_night_stills: ['still.jpg'] };
  for (let i = 0; i < 99; i++) many = rule.edit(many, 'BD0001', doc, { op: 'add', buttonName: 'b' + i, fileName: 'still.jpg', job: 'game_night_stills' }, hypeOnly, lots, NOW).state;
  assert.equal(rule.edit(many, 'BD0001', doc, { op: 'add', buttonName: 'one more', fileName: 'still.jpg', job: 'game_night_stills' }, hypeOnly, lots, NOW).code, 'BUTTON_TOO_MANY');
  assert.ok(rule.check(many));
});

test('buttons: the next list confirms an edit and it is dropped; one never confirmed gives way to the list after 24 hours', () => {
  const doc = docOf([entry({ fileKey: 'BB0003', text: 'a', button: OPENING })]);
  const files = { hype_videos: ['hype-opening.mp4'], game_night_stills: ['still.jpg'] };
  let s = rule.edit(rule.empty(), 'BD0001', doc, { op: 'rename', ref: 'BB0003', buttonName: 'Rowlett 10/15 hype' }, hypeOnly, files, NOW).state;
  s = rule.edit(s, 'BD0001', doc, { op: 'add', buttonName: 'Senior night', fileName: 'still.jpg', job: 'game_night_stills' }, hypeOnly, files, NOW).state;
  s = rule.markSent(s, 'BD0001');
  // A list that doesn't carry them yet: kept.
  let r = rule.reconcile(s, { BD0001: doc }, NOW + HOUR);
  assert.deepEqual([r.confirmed, r.dropped, r.state.boards.BD0001.edits.length], [0, 0, 2]);
  // The Scheduler took the rename (newest wins) and added the new button with its own key.
  const next = docOf([entry({ fileKey: 'BB0003', text: 'a', button: { ...OPENING, buttonName: 'Rowlett 10/15 hype' } }),
    entry({ fileKey: 'BB0009', text: 's', kind: 'picture', tags: [], button: { buttonKey: 'BB0009', buttonName: 'Senior night', fileName: 'STILL.jpg' } })], 13);
  r = rule.reconcile(s, { BD0001: next }, NOW + HOUR);
  assert.deepEqual([r.confirmed, r.dropped, r.changed], [2, 0, true]);
  assert.equal(rule.boardView('BD0001', next, r.state, hypeOnly, files).synced, true);
  // Never confirmed: the list wins after 24 hours.
  r = rule.reconcile(s, { BD0001: doc }, NOW + 24 * HOUR);
  assert.deepEqual([r.confirmed, r.dropped, r.state.boards.BD0001.edits.length], [0, 2, 0]);
  // A board this machine no longer serves: its edits go.
  r = rule.reconcile(s, {}, NOW);
  assert.deepEqual([r.dropped, Object.keys(r.state.boards)], [2, []]);
  // He put a button back as the list has it after a map was sent: no edit left, but the map still goes once more.
  let back = rule.markSent(rule.edit(rule.empty(), 'BD0001', doc, { op: 'rename', ref: 'BB0003', buttonName: 'Other' }, hypeOnly, files, NOW).state, 'BD0001');
  back = rule.edit(back, 'BD0001', doc, { op: 'rename', ref: 'BB0003', buttonName: 'Opening hype' }, hypeOnly, files, NOW).state;
  assert.deepEqual(back.boards.BD0001.edits, []);
  r = rule.reconcile(back, { BD0001: doc }, NOW);
  assert.equal(r.state.boards.BD0001.unsent, true);
  assert.deepEqual(rule.buttonMap('BD0001', doc, r.state.boards.BD0001, hypeOnly).buttons, [{ buttonKey: 'BB0003', buttonName: 'Opening hype', fileName: 'hype-opening.mp4' }]);
});

const GOOD_EDIT = { ref: 'BB0003', buttonName: 'Opening hype 2', fileName: 'hype-opening.mp4', job: 'hype_videos', atMs: NOW, known: [] };
const NEW_EDIT = { ref: 'new-1', buttonName: 'Pep rally', fileName: 'Pep rally.jpg', job: 'game_night_stills', atMs: NOW, known: ['BB0003'] };
const stateWith = (board) => ({ stateVersion: 1, boards: { BD0001: { edits: [GOOD_EDIT, NEW_EDIT], unsent: true, nextNew: 2, ...board } } });

test('buttons: buttons.json\'s shape is checked whole; any malformed record refuses the file', () => {
  assert.ok(rule.check(stateWith({})));
  const bad = {
    'an extra key in an edit': stateWith({ edits: [{ ...GOOD_EDIT, extra: 1 }] }),
    'an edit without known': stateWith({ edits: [(({ known, ...e }) => e)(GOOD_EDIT)] }),
    'a path as a ref': stateWith({ edits: [{ ...GOOD_EDIT, ref: '../x' }] }),
    'a path as a file name': stateWith({ edits: [{ ...GOOD_EDIT, fileName: 'C:\\clips\\a.mp4' }] }),
    'a control character in a name': stateWith({ edits: [{ ...GOOD_EDIT, buttonName: 'a\nb' }] }),
    'a made button with no job': stateWith({ edits: [{ ...NEW_EDIT, job: null }] }),
    'a made button numbered past nextNew': stateWith({ nextNew: 1 }),
    'nextNew 0': stateWith({ edits: [GOOD_EDIT], nextNew: 0 }),
    'a listed button\'s edit with known keys': stateWith({ edits: [{ ...GOOD_EDIT, known: ['BB0004'] }] }),
    'a known key twice': stateWith({ edits: [{ ...NEW_EDIT, known: ['BB0003', 'BB0003'] }] }),
    'a known key that is not one': stateWith({ edits: [{ ...NEW_EDIT, known: ['../x'] }] }),
    'one ref twice': stateWith({ edits: [GOOD_EDIT, GOOD_EDIT] }),
    'a time that is not one': stateWith({ edits: [{ ...GOOD_EDIT, atMs: -1 }] }),
    'unsent not a boolean': stateWith({ unsent: 1 }),
    'a board key that is not one': { stateVersion: 1, boards: { 'x/y': { edits: [], unsent: false, nextNew: 1 } } },
    'nine boards': { stateVersion: 1, boards: Object.fromEntries(Array.from({ length: 9 }, (_, i) => ['BD000' + i, { edits: [], unsent: false, nextNew: 1 }])) },
    'another version': { stateVersion: 2, boards: {} },
    'an array': [],
  };
  for (const [why, v] of Object.entries(bad)) assert.equal(rule.check(v), null, why);
});

test('buttons: a damaged or invalid buttons.json is set aside (never deleted) with its code, never taken as empty silently', async () => {
  const dir = tmp();
  assert.deepEqual(await store.loadButtons(dir, NOW), { state: rule.empty(), problem: null, setAside: null }, 'no file: no edit, no problem');
  for (const [text, code] of [['{"stateVersion":1,"boa', 'BUTTONS_UNREADABLE'], [JSON.stringify(stateWith({ nextNew: 0 })), 'BUTTONS_INVALID']]) {
    fs.writeFileSync(path.join(dir, store.FILE), text);
    const got = await store.loadButtons(dir, NOW);
    assert.deepEqual([got.problem, got.setAside, got.state], [code, store.FILE + '.damaged-' + NOW, rule.empty()]);
    assert.equal(fs.readFileSync(path.join(dir, got.setAside), 'utf8'), text, 'kept as it was');
    assert.ok(!fs.existsSync(path.join(dir, store.FILE)));
    fs.unlinkSync(path.join(dir, got.setAside));
  }
  await assert.rejects(store.saveButtons(dir, { stateVersion: 2, boards: {} }), /BUTTONS_INVALID/);
});

test('buttons: buttons.json is written to a temp file, flushed and renamed: a stop before the rename leaves the old file whole', async () => {
  const dir = tmp();
  const before = stateWith({});
  await store.saveButtons(dir, before);
  const after = stateWith({ edits: [GOOD_EDIT], unsent: false });
  let seen = null;
  await assert.rejects(store.saveButtons(dir, after, { beforeRename: tmpFile => {
    seen = JSON.parse(fs.readFileSync(tmpFile, 'utf8'));
    throw new Error('stopped');
  } }), /stopped/);
  assert.deepEqual(seen, after, 'the new state was whole in the temp file');
  assert.deepEqual(await store.loadButtons(dir, NOW), { state: before, problem: null, setAside: null }, 'the old file still reads');
  await store.saveButtons(dir, after);
  assert.deepEqual((await store.loadButtons(dir, NOW)).state, after);
});

test('buttons: realFiles lists only files a button could play', async () => {
  const dir = tmp();
  const folder = path.join(dir, 'folder');
  fs.mkdirSync(path.join(folder, 'sub'), { recursive: true });
  for (const n of ['b.mp4', 'a.jpg', 'a.mp4.courier-new', 'x.courier-old']) fs.writeFileSync(path.join(folder, n), 'x');
  assert.deepEqual(await store.realFiles(folder), ['a.jpg', 'b.mp4']);
  assert.equal(await store.realFiles(path.join(dir, 'gone')), null);
});

test('buttons: a button he made is confirmed only by a button the Scheduler added, not one the list already had', () => {
  const pep = { buttonKey: 'BB0005', buttonName: 'Pep rally', fileName: 'Pep rally.jpg' };
  const doc = docOf([entry({ fileKey: 'BB0003', text: 'a', button: OPENING }), entry({ fileKey: 'BB0005', text: 'p', kind: 'picture', tags: [], button: pep })]);
  const files = { game_night_stills: ['Pep rally.jpg'] };
  const s = rule.edit(rule.empty(), 'BD0001', doc, { op: 'add', buttonName: 'Pep rally', fileName: 'Pep rally.jpg', job: 'game_night_stills' }, hypeOnly, files, NOW).state;
  assert.deepEqual(s.boards.BD0001.edits[0].known, ['BB0003', 'BB0005']);
  // The next list still has only the old button with that name and file: not confirmed.
  let r = rule.reconcile(s, { BD0001: docOf(doc.files.map(f => ({ ...f, text: 'x' })), 13) }, NOW + HOUR);
  assert.deepEqual([r.confirmed, r.state.boards.BD0001.edits.length], [0, 1]);
  // The Scheduler adds it with a new key: confirmed.
  const added = docOf([...doc.files.map(f => ({ ...f, text: 'x' })), entry({ fileKey: 'BB0011', text: 'p', kind: 'picture', tags: [], button: { ...pep, buttonKey: 'BB0011' } })], 14);
  r = rule.reconcile(s, { BD0001: added }, NOW + HOUR);
  assert.deepEqual([r.confirmed, r.state.boards.BD0001.edits.length], [1, 0]);
});

// ---------- the pass ----------

function fakeWriter() {
  const calls = [];
  const rec = name => (...args) => { calls.push([name, ...JSON.parse(JSON.stringify(args))]); return Promise.resolve({ ok: true }); };
  return { calls, kinds: n => calls.filter(c => c[0] === n),
    boardListReceived: rec('boardListReceived'), delivered: rec('delivered'), deliveryFailed: rec('deliveryFailed'), buttonMap: rec('buttonMap'), buttonCheck: rec('buttonCheck'),
    noSpace: rec('noSpace'), noSpaceCleared: rec('noSpaceCleared'), courierHeartbeat: rec('courierHeartbeat'), close: () => Promise.resolve() };
}
function world() {
  const base = tmp();
  const root = path.join(base, 'drive'), dir = path.join(base, 'courier'), hype = path.join(base, 'Hype Folder Marker'), stills = path.join(base, 'Still Folder Marker');
  for (const d of [root, dir, hype, stills]) fs.mkdirSync(d, { recursive: true });
  const s = jobs.defaultSettings('arena_laptop');
  s.jobs.hype_videos.folder = hype;
  s.jobs.game_night_stills.folder = stills;
  settingsStore.saveSettings(dir, s);
  const lines = [];
  const log = (code, ...counts) => { lines.push(logfmt.format(NOW, code, counts)); };
  const writer = fakeWriter();
  const w = { base, root, dir, hype, stills, writer, lines, now: NOW, codes: () => lines.map(l => l.split(' ')[1]) };
  w.list = (listSequence, files) => {
    for (const f of files) {
      const p = path.join(root, ...f.drivePath.split('/'));
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, f.text);
    }
    const p = path.join(root, 'PiRaiders Broadcast Exchange', 'To Boards', 'BD0001', 'list.json');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(docOf(files, listSequence)));
  };
  w.restart = () => createPass({ dir, log, now: () => w.now, loadSetup: () => ({ setup: { setupVersion: 1, root, boards: ['BD0001'], installationId: LEAF }, problem: null }),
    makeReports: () => writer, hooks: { copy: { freeBytes: () => 1e12, fileInUse: () => false }, freeBytes: () => 5e9 } });
  w.pass = w.restart();
  return w;
}
// Hard rule 3: no log line names a button, a file or a folder.
function cleanLogs(w) {
  for (const l of w.lines) { assert.match(l, logfmt.LINE); assert.ok(!/Marker|hype|Rowlett|Senior|still|BD0/i.test(l), l); }
}

test('pass: each button\'s file is saved under the exact name it plays, a new button\'s file is copied in first, and every pointer is checked', async () => {
  const w = world();
  w.list(12, [entry({ fileKey: 'BB0003', text: 'opening', button: OPENING }),
    entry({ fileKey: 'EF0013', text: 'senior', suggested: 'Senior night.jpg', kind: 'picture', tags: [] })]);
  await w.pass.runOnce();
  assert.equal(fs.readFileSync(path.join(w.hype, 'hype-opening.mp4'), 'utf8'), 'opening');
  assert.equal(fs.readFileSync(path.join(w.stills, 'Senior night.jpg'), 'utf8'), 'senior', 'there before he makes the button (decision N)');
  const [v] = w.pass.buttons();
  assert.deepEqual(v.buttons.map(b => [b.buttonName, b.fileName, b.pointer]), [['Opening hype', 'hype-opening.mp4', 'there']]);
  assert.deepEqual(v.toMake.map(m => [m.fileName, m.pointer]), [['Senior night.jpg', 'there']]);
  assert.equal(w.writer.kinds('buttonMap').length, 0, 'no edit, no button_map');
  assert.ok(!w.codes().includes('BUTTON_POINTERS_MISSING'));
  // A button he points at a file that is later deleted on the machine: missing, counted in the log (count only).
  fs.writeFileSync(path.join(w.hype, 'Other clip.mp4'), 'x');
  assert.deepEqual(await w.pass.editButton('BD0001', { op: 'point', ref: 'BB0003', fileName: 'other clip.mp4' }), { ok: true, ref: 'BB0003' });
  await w.pass.trigger();
  fs.unlinkSync(path.join(w.hype, 'Other clip.mp4'));
  await w.pass.runOnce();
  assert.deepEqual(w.pass.buttons()[0].buttons.map(b => [b.fileName, b.pointer]), [['Other clip.mp4', 'missing']]);
  assert.ok(w.lines.some(l => / BUTTON_POINTERS_MISSING 1$/.test(l)));
  cleanLogs(w);
});

test('pass: his edits go back once as one button_map (the whole board), survive a restart, and are dropped when the next list confirms them', async () => {
  const w = world();
  w.list(12, [entry({ fileKey: 'BB0003', text: 'opening', button: OPENING }), entry({ fileKey: 'BB0004', text: 'rowlett', button: ROWLETT })]);
  assert.equal((await w.pass.editButton('BD0001', { op: 'rename', ref: 'BB0003', buttonName: 'x' })).code, 'BUTTON_NO_LIST', 'no list applied yet');
  await w.pass.runOnce();
  fs.writeFileSync(path.join(w.stills, 'Pep rally.jpg'), 'x');
  // The map can't be written before the worker stops (the leaf is away), so it is still waiting at the restart.
  const real = w.writer.buttonMap;
  w.writer.buttonMap = () => Promise.resolve({ ok: false, code: 'REPORT_WRITE_FAILED' });
  assert.equal((await w.pass.editButton('BD0001', { op: 'rename', ref: 'BB0003', buttonName: 'Opening hype 2' })).ok, true);
  assert.equal((await w.pass.editButton('BD0001', { op: 'add', buttonName: 'Pep rally', fileName: 'Pep rally.jpg', job: 'game_night_stills' })).ok, true);
  assert.equal((await w.pass.editButton('BD0001', { op: 'add', buttonName: 'Nope', fileName: 'Not there.jpg', job: 'game_night_stills' })).code, 'BUTTON_FILE_NOT_THERE');
  await w.pass.trigger();
  await w.pass.stop();
  w.writer.buttonMap = real;
  // A new worker on the same machine before the map went: the edits are in buttons.json, and the map goes from there.
  w.pass = w.restart();
  await w.pass.runOnce();
  await w.pass.runOnce();
  const maps = w.writer.kinds('buttonMap');
  assert.equal(maps.length, 1, 'sent once, not on every pass');
  assert.deepEqual(maps[0][1], { boardKey: 'BD0001', buttons: [
    { buttonKey: 'BB0003', buttonName: 'Opening hype 2', fileName: 'hype-opening.mp4' },
    { buttonKey: 'BB0004', buttonName: 'Rowlett 10/15 hype', fileName: 'rowlett.mp4' },
    { buttonKey: null, buttonName: 'Pep rally', fileName: 'Pep rally.jpg' }] });
  assert.equal(w.pass.buttons()[0].synced, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(w.dir, store.FILE), 'utf8')).boards.BD0001.edits.length, 2);
  // The Scheduler's next list carries both: synced, and buttons.json holds no edit.
  w.list(13, [entry({ fileKey: 'BB0003', text: 'opening', button: { ...OPENING, buttonName: 'Opening hype 2' } }),
    entry({ fileKey: 'BB0004', text: 'rowlett', button: ROWLETT }),
    entry({ fileKey: 'BB0010', text: 'x', kind: 'picture', tags: [], button: { buttonKey: 'BB0010', buttonName: 'Pep rally', fileName: 'Pep rally.jpg' } })]);
  await w.pass.runOnce();
  const v = w.pass.buttons()[0];
  assert.equal(v.synced, true);
  assert.deepEqual(v.buttons.map(b => [b.buttonKey, b.edited, b.pointer]), [['BB0003', false, 'there'], ['BB0004', false, 'there'], ['BB0010', false, 'there']]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.dir, store.FILE), 'utf8')).boards.BD0001.edits, []);
  assert.equal(w.writer.kinds('buttonMap').length, 1);
  assert.ok(w.lines.some(l => / BUTTON_EDITS_CONFIRMED 2$/.test(l)));
  assert.ok(w.lines.some(l => / BUTTON_MAP_SENT 3$/.test(l)));
  cleanLogs(w);
});

test('pass: a button_map that could not be written goes at the next pass', async () => {
  const w = world();
  w.list(12, [entry({ fileKey: 'BB0003', text: 'opening', button: OPENING })]);
  await w.pass.runOnce();
  let fail = true;
  const real = w.writer.buttonMap;
  w.writer.buttonMap = (...a) => (fail ? Promise.resolve({ ok: false, code: 'REPORT_WRITE_FAILED' }) : real(...a));
  await w.pass.editButton('BD0001', { op: 'rename', ref: 'BB0003', buttonName: 'Opening hype 2' });
  await w.pass.trigger();
  assert.equal(JSON.parse(fs.readFileSync(path.join(w.dir, store.FILE), 'utf8')).boards.BD0001.unsent, true);
  fail = false;
  await w.pass.runOnce();
  assert.equal(w.writer.kinds('buttonMap').length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(w.dir, store.FILE), 'utf8')).boards.BD0001.unsent, false);
  cleanLogs(w);
});

test('pass: a damaged buttons.json is set aside, logged with its code and kept as the window\'s reason until an edit saves', async () => {
  const w = world();
  w.list(12, [entry({ fileKey: 'BB0003', text: 'opening', button: OPENING })]);
  fs.writeFileSync(path.join(w.dir, store.FILE), '{"stateVersion":1,"boa');
  await w.pass.runOnce();
  assert.ok(w.codes().includes('BUTTONS_UNREADABLE'));
  assert.equal(w.pass.buttonsProblem(), 'BUTTONS_UNREADABLE');
  assert.ok(fs.existsSync(path.join(w.dir, store.FILE + '.damaged-' + NOW)));
  assert.deepEqual(w.pass.buttons()[0].buttons.map(b => b.buttonName), ['Opening hype'], 'the list is what the machine has');
  assert.equal((await w.pass.editButton('BD0001', { op: 'rename', ref: 'BB0003', buttonName: 'Opening hype 2' })).ok, true);
  await w.pass.trigger();
  assert.equal(w.pass.buttonsProblem(), null);
  cleanLogs(w);
});

// ---------- C-020: the Buttons screen in his window ----------

const tray = require('../src/core/tray.js');
const http = require('http');
const { windowServer } = require('../src/app/window.js');

function req(port, method, p, { origin, type, body } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Host: `127.0.0.1:${port}` };
    if (origin) headers.Origin = origin;
    if (type) headers['Content-Type'] = type;
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers }, res => {
      let t = '';
      res.setEncoding('utf8');
      res.on('data', d => { t += d; });
      res.on('end', () => { let j = null; try { j = JSON.parse(t); } catch { /* html */ } resolve({ status: res.statusCode, text: t, json: j }); });
    });
    r.on('error', reject);
    r.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
const okStates = s => jobs.JOB_IDS.map(id => ({ job: id, state: s.jobs[id].on ? (s.jobs[id].folder ? 'ok' : 'NO_FOLDER') : 'off' }));

// C-035: with the real jobs, a video with no hype tag and no button is copied in and listed as waiting for a button,
// named as the Scheduler suggests, under Videos, exactly as a new still is (decision N; his Dec 3 words).
test('buttons: a video that is not a hype video, with no button yet, is waiting for a Daktronics button under Videos', () => {
  const s = jobs.defaultSettings('arena_laptop');
  s.jobs.hype_videos.folder = 'D:\\Videos';
  const jobOf = e => jobs.jobFor(e, s);
  const doc = docOf([entry({ fileKey: 'EF9805', text: 'band', suggested: 'Band intro walk-on.mov', tags: [] }),
    entry({ fileKey: 'EF0013', text: 'c', suggested: 'Senior night.jpg', kind: 'picture', tags: [] })]);
  assert.deepEqual(rule.toMake(doc, jobOf), [{ fileName: 'Band intro walk-on.mov', job: 'hype_videos' }, { fileName: 'Senior night.jpg', job: 'game_night_stills' }]);
  const files = { hype_videos: ['Band intro walk-on.mov'], game_night_stills: null };
  const live = { problem: null, files, boards: [{ boardName: 'East gym', ...rule.boardView('BD0001', doc, rule.empty(), jobOf, files) }] };
  const sc = tray.buttonsScreen(s, null, okStates(s), live, null);
  assert.deepEqual(sc.boards[0].toMake.map(m => [m.fileName, m.jobName, m.checkWords]),
    [['Band intro walk-on.mov', 'Videos', '✓ already there'], ['Senior night.jpg', 'Game-night stills', '? can’t check']]);
});

test('buttons screen: each board\'s buttons, the file each plays and its check, the files waiting for a button, synced words; never a spare button', () => {
  const s = jobs.defaultSettings('arena_laptop');
  s.jobs.hype_videos.folder = 'D:\\Hype';
  const doc = docOf([entry({ fileKey: 'BB0003', text: 'a', button: OPENING }), entry({ fileKey: 'BB0004', text: 'b', button: ROWLETT }),
    entry({ fileKey: 'EF0013', text: 'c', suggested: 'Senior night.jpg', kind: 'picture', tags: [] })]);
  const files = { hype_videos: ['hype-opening.mp4', 'Other.mp4'], game_night_stills: null };
  const live = { problem: null, files, boards: [{ boardName: 'East gym', ...rule.boardView('BD0001', doc, rule.empty(), hypeOnly, files) }] };
  const sc = tray.buttonsScreen(s, null, okStates(s), live, null);
  assert.equal(sc.machine, 'Arena laptop');
  assert.deepEqual(sc.picks.map(p => [p.name, p.files, p.why]), [['Videos', ['hype-opening.mp4', 'Other.mp4'], null], ['Game-night stills', null, 'no folder chosen yet']]);
  const [b] = sc.boards;
  assert.deepEqual([b.boardName, b.sync, b.syncWords], ['East gym', 'synced', 'Synced with the Scheduler ✓']);
  assert.deepEqual(b.buttons.map(x => [x.buttonName, x.fileName, x.checkWords, x.canPoint, x.edited]),
    [['Opening hype', 'hype-opening.mp4', '✓ there', true, false], ['Rowlett 10/15 hype', 'rowlett.mp4', '✗ not there', true, false]]);
  assert.deepEqual(b.toMake.map(m => [m.fileName, m.jobName, m.checkWords]), [['Senior night.jpg', 'Game-night stills', '? can’t check']]);
  assert.ok(!JSON.stringify(sc).match(/free|spare|extra/i), 'decision N: no spare buttons');
  // His edit not sent yet, then sent and waiting for the list.
  let st = rule.edit(rule.empty(), 'BD0001', doc, { op: 'rename', ref: 'BB0003', buttonName: 'Opening 2' }, hypeOnly, files, NOW).state;
  const one = state => tray.buttonsScreen(s, null, okStates(s), { problem: null, files, boards: [{ boardName: 'East gym', ...rule.boardView('BD0001', doc, state, hypeOnly, files) }] }).boards[0];
  assert.deepEqual([one(st).sync, one(st).buttons[0].edited], ['unsent', true]);
  st = rule.markSent(st, 'BD0001');
  assert.deepEqual([one(st).sync, one(st).syncWords], ['waiting', 'Sent to the Scheduler: waiting for its next list to confirm']);
  // A job switched off: its button can't be pointed and offers no files; a damaged buttons.json and settings say so.
  s.jobs.hype_videos.on = false;
  const off = tray.buttonsScreen(s, null, okStates(s), live, 'BUTTONS_INVALID');
  assert.deepEqual([off.boards[0].buttons[0].canPoint, off.picks[0].files, off.picks[0].why], [false, null, 'switched off on this machine']);
  assert.match(off.buttonsProblem, /couldn’t be read/);
  assert.equal(tray.buttonsScreen(null, 'SETTINGS_UNREADABLE', [], null).problem, "The settings can't be read");
  for (const code of Object.keys(tray.BUTTON_WORDS)) assert.equal(tray.buttonWords(code), tray.BUTTON_WORDS[code]);
  assert.equal(tray.buttonWords('SOMETHING_NEW'), tray.BUTTON_WORDS.INTERNAL_ERROR);
});

test('window: the Buttons screen reads the pass\'s live look; an edit is a JSON post from the page, checked, and answered in his words', async () => {
  const s = jobs.defaultSettings('arena_laptop');
  s.jobs.hype_videos.folder = 'D:\\Hype';
  const doc = docOf([entry({ fileKey: 'BB0003', text: 'a', button: OPENING })]);
  const files = { hype_videos: ['hype-opening.mp4'], game_night_stills: null };
  const edits = [];
  const st = {
    load: () => ({ settings: JSON.parse(JSON.stringify(s)), problem: null }),
    check: okStates,
    buttons: async () => ({ problem: null, files, boards: [{ boardName: 'East gym', ...rule.boardView('BD0001', doc, rule.empty(), hypeOnly, files) }] }),
    buttonsProblem: () => null,
    editButton: async (boardKey, change) => { edits.push([boardKey, change]); return change.buttonName === 'bad' ? { ok: false, code: 'BUTTON_BAD_NAME' } : { ok: true, ref: 'BB0003' }; },
  };
  const w = windowServer({ store: st, pickFolder: async () => ({ ok: false, code: 'CANCELLED' }) });
  const port = await w.listen();
  const key = w.url('buttons').split('/')[3];
  assert.match(w.url('buttons'), /#buttons$/);
  const own = `http://127.0.0.1:${port}`;
  const post = (p, body, o = {}) => req(port, 'POST', `/${key}/api/${p}`, { origin: own, type: 'application/json', body, ...o });
  try {
    const got = await req(port, 'GET', `/${key}/api/buttons`);
    assert.equal(got.json.screen.boards[0].buttons[0].buttonName, 'Opening hype');
    let r = await post('buttons/BD0001', { op: 'rename', ref: 'BB0003', buttonName: 'Opening 2', extra: 'dropped' });
    assert.deepEqual([r.json.ok, r.json.code, r.json.words], [true, 'BUTTON_EDITED', 'Saved. It goes to the Scheduler with the next report.']);
    assert.ok(r.json.screen.boards.length === 1);
    r = await post('buttons/BD0001', { op: 'rename', ref: 'BB0003', buttonName: 'bad' });
    assert.deepEqual([r.json.ok, r.json.code], [false, 'BUTTON_BAD_NAME']);
    assert.match(r.json.words, /1 to 64 characters/);
    await post('buttons/BD0001', { op: 'point', ref: 'BB0003', fileName: 'hype-opening.mp4' });
    await post('buttons/BD0001', { op: 'add', buttonName: 'Pep', fileName: 'p.jpg', job: 'game_night_stills' });
    // Refused before the pass sees it: not from the page, a malformed change, another board key's shape.
    assert.equal((await post('buttons/BD0001', { op: 'rename', ref: 'BB0003', buttonName: 'x' }, { origin: 'http://evil.example' })).status, 403);
    assert.equal((await post('buttons/BD0001', { op: 'rename', ref: 'BB0003', buttonName: 'x' }, { type: 'text/plain' })).status, 403);
    for (const bad of [{ op: 'delete', ref: 'BB0003' }, { op: 'rename', ref: 'BB0003' }, { op: 'rename', ref: 'BB0003', buttonName: 5 },
      { op: 'point', ref: 'BB0003', fileName: '' }, { op: 'add', buttonName: 'x', fileName: 'y' }, { op: 'rename', ref: 'x'.repeat(17), buttonName: 'x' }, []]) {
      assert.equal((await post('buttons/BD0001', bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await post('buttons/../jobs', { op: 'rename', ref: 'BB0003', buttonName: 'x' })).status, 404);
    assert.equal((await post('buttons/XX0001', { op: 'rename', ref: 'BB0003', buttonName: 'x' })).status, 404);
    assert.deepEqual(edits, [
      ['BD0001', { op: 'rename', ref: 'BB0003', buttonName: 'Opening 2' }],
      ['BD0001', { op: 'rename', ref: 'BB0003', buttonName: 'bad' }],
      ['BD0001', { op: 'point', ref: 'BB0003', fileName: 'hype-opening.mp4' }],
      ['BD0001', { op: 'add', buttonName: 'Pep', fileName: 'p.jpg', job: 'game_night_stills' }]]);
    // The page draws it (its words, the column heads, + Add a button), and the tray's Buttons… item opens it.
    const page = await req(port, 'GET', `/${key}/`);
    for (const words of ['Daktronics button', 'File it plays', '+ Add a button', 'The file name is picked from what’s really in the folder.']) assert.ok(page.text.includes(words), words);
    assert.ok(tray.READY.includes('buttons'));
  } finally { await w.close(); }
});

test('window and pass: his edit shows at once; a file not in the folder is refused; the next list that carries it says synced', async () => {
  const w = world();
  w.list(12, [entry({ fileKey: 'BB0003', text: 'opening', button: OPENING }),
    entry({ fileKey: 'EF0013', text: 'senior', suggested: 'Senior night.jpg', kind: 'picture', tags: [] })]);
  const settings = settingsStore.loadSettings(w.dir).settings;
  const st = { load: () => settingsStore.loadSettings(w.dir), check: x => settingsStore.checkJobs(x),
    buttons: w.pass.buttonsLive, buttonsProblem: w.pass.buttonsProblem, editButton: w.pass.editButton };
  const win = windowServer({ store: st, pickFolder: async () => ({ ok: false, code: 'CANCELLED' }) });
  const port = await win.listen();
  const key = win.url('buttons').split('/')[3];
  const post = body => req(port, 'POST', `/${key}/api/buttons/BD0001`, { origin: `http://127.0.0.1:${port}`, type: 'application/json', body });
  try {
    let sc = (await req(port, 'GET', `/${key}/api/buttons`)).json.screen;
    assert.deepEqual(sc.boards, [], 'no list read yet');
    assert.equal((await post({ op: 'rename', ref: 'BB0003', buttonName: 'x' })).json.words, tray.BUTTON_WORDS.BUTTON_NO_LIST);
    await w.pass.runOnce();
    sc = (await req(port, 'GET', `/${key}/api/buttons`)).json.screen;
    assert.deepEqual(sc.boards[0].buttons.map(b => [b.buttonName, b.fileName, b.checkWords]), [['Opening hype', 'hype-opening.mp4', '✓ there']]);
    assert.deepEqual(sc.boards[0].toMake.map(m => [m.fileName, m.checkWords]), [['Senior night.jpg', '✓ already there']]);
    assert.deepEqual(sc.picks.map(p => p.files), [['hype-opening.mp4'], ['Senior night.jpg']], 'what is really in each folder');
    assert.equal(sc.boards[0].syncWords, 'Synced with the Scheduler ✓');
    // A file that isn't in the folder is refused; a real one is taken, spelled as on disk, and shows at once.
    let r = await post({ op: 'add', buttonName: 'Senior Night Volleyball', fileName: 'Not there.jpg', job: 'game_night_stills' });
    assert.deepEqual([r.json.ok, r.json.code], [false, 'BUTTON_FILE_NOT_THERE']);
    r = await post({ op: 'add', buttonName: 'Senior Night Volleyball', fileName: 'SENIOR NIGHT.JPG', job: 'game_night_stills' });
    assert.equal(r.json.ok, true);
    const b = r.json.screen.boards[0];
    assert.deepEqual(b.buttons.map(x => [x.buttonName, x.fileName, x.checkWords, x.edited]),
      [['Opening hype', 'hype-opening.mp4', '✓ there', false], ['Senior Night Volleyball', 'Senior night.jpg', '✓ there', true]]);
    assert.equal(b.sync, 'unsent');
    await w.pass.trigger();
    assert.equal(w.writer.kinds('buttonMap').length, 1, 'the edit went back as a button_map');
    assert.equal((await req(port, 'GET', `/${key}/api/buttons`)).json.screen.boards[0].sync, 'waiting');
    // The Scheduler's next list carries it with its own key: synced, as soon as the window looks (before the next pass).
    w.list(13, [entry({ fileKey: 'BB0003', text: 'opening', button: OPENING }),
      entry({ fileKey: 'BB0012', text: 'senior', kind: 'picture', tags: [], button: { buttonKey: 'BB0012', buttonName: 'Senior Night Volleyball', fileName: 'Senior night.jpg' } })]);
    await w.pass.runOnce();
    sc = (await req(port, 'GET', `/${key}/api/buttons`)).json.screen;
    assert.deepEqual([sc.boards[0].sync, sc.boards[0].toMake.length, sc.boards[0].buttons.map(x => x.edited)], ['synced', 0, [false, false]]);
    assert.ok(settings.jobs.game_night_stills.on);
    cleanLogs(w);
  } finally { await win.close(); await w.pass.stop(); }
});

// The page itself, run against a small stand-in for the browser: the Buttons screen draws every row, Rename and
// + Add a button post the change the window expects, and a file is chosen from the folder's real files only.
function fakePage(screen, answers) {
  const vm = require('vm');
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'ui', 'window.html'), 'utf8');
  const script = /<script>([\s\S]*)<\/script>/.exec(html)[1];
  const byId = {};
  function node(tag) {
    const n = { tagName: tag.toUpperCase(), children: [], listeners: {}, attrs: {}, className: '', value: '', disabled: false, style: {},
      _text: '', get textContent() { return this._text + this.children.map(c => c.textContent).join(''); },
      set textContent(t) { this._text = String(t); this.children = []; },
      append(...c) { this.children.push(...c); }, prepend(...c) { this.children.unshift(...c); },
      replaceChildren(...c) { this.children = c; }, addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
      setAttribute(k, v) { this.attrs[k] = v; }, focus() {}, select() {},
      classList: { add() {}, remove() {} },
      fire(t, e = {}) { for (const f of this.listeners[t] || []) f(e); },
      all() { return [this, ...this.children.flatMap(c => c.all())]; },
      find(fn) { return this.all().find(fn); } };
    return n;
  }
  byId.title = node('h1'); byId.main = node('main'); byId.saved = node('span');
  const posts = [];
  const ctx = {
    location: { pathname: '/k/', hash: '#buttons' },
    document: { createElement: node, getElementById: id => byId[id], querySelector: () => null },
    window: { addEventListener() {} },
    fetch: async (url, opts) => {
      if (opts && opts.method === 'POST') { posts.push([url, JSON.parse(opts.body)]); return { json: async () => answers(url, JSON.parse(opts.body)) }; }
      return { json: async () => ({ ok: true, screen }) };
    },
    setTimeout: () => 0, setInterval: () => 0, confirm: () => true, console,
  };
  vm.createContext(ctx);
  vm.runInContext(script, ctx);
  return { main: byId.main, title: byId.title, posts };
}
const settle = () => new Promise(r => setImmediate(r));

test('page: the Buttons screen draws each button, renames, points and adds through the window', async () => {
  const s = jobs.defaultSettings('arena_laptop');
  s.jobs.hype_videos.folder = 'D:\\Hype';
  s.jobs.game_night_stills.folder = 'D:\\Stills';
  const doc = docOf([entry({ fileKey: 'BB0003', text: 'a', button: OPENING }), entry({ fileKey: 'BB0004', text: 'b', button: ROWLETT }),
    entry({ fileKey: 'EF0013', text: 'c', suggested: 'Senior night.jpg', kind: 'picture', tags: [] })]);
  const files = { hype_videos: ['hype-opening.mp4', 'Other.mp4'], game_night_stills: ['Senior night.jpg'] };
  const sc = tray.buttonsScreen(s, null, okStates(s), { problem: null, files, boards: [{ boardName: 'East gym', ...rule.boardView('BD0001', doc, rule.empty(), hypeOnly, files) }] });
  const p = fakePage(sc, () => ({ ok: true, code: 'BUTTON_EDITED', words: tray.buttonWords('BUTTON_EDITED'), screen: sc }));
  await settle(); await settle();
  assert.equal(p.title.textContent, 'PiRaiders Courier · Arena laptop · Buttons');
  const text = p.main.textContent;
  for (const w of ['East gym', 'Synced with the Scheduler ✓', 'Opening hype', 'Rowlett 10/15 hype', '✓ there', '✗ not there', '+ Add a button', 'Senior night.jpg', '✓ already there']) assert.ok(text.includes(w), w);
  // The file a button plays: a choice of the folder's real files; rowlett.mp4 is shown as not in the folder.
  const selects = p.main.all().filter(n => n.tagName === 'SELECT');
  assert.deepEqual(selects[1].children.map(o => [o.textContent, o.value]), [['rowlett.mp4 (not in the folder)', ''], ['hype-opening.mp4', 'hype-opening.mp4'], ['Other.mp4', 'Other.mp4']]);
  selects[1].value = 'Other.mp4'; selects[1].fire('change');
  await settle();
  // Rename…
  p.main.find(n => n.tagName === 'BUTTON' && n.textContent === 'Rename…').fire('click');
  const inp = p.main.find(n => n.tagName === 'INPUT');
  inp.value = 'Opening 2';
  p.main.find(n => n.tagName === 'BUTTON' && n.textContent === 'Save').fire('click');
  await settle();
  // + Add a button: a name and a file from a job's folder.
  p.main.find(n => n.tagName === 'BUTTON' && n.textContent === '+ Add a button').fire('click');
  const name = p.main.find(n => n.tagName === 'INPUT' && n.attrs['aria-label'] === 'New button name');
  const pick = p.main.find(n => n.tagName === 'SELECT' && n.attrs['aria-label'] === 'File the new button plays');
  assert.deepEqual(pick.children.slice(1).map(g => [g.label, g.children.map(o => o.value)]),
    [['Videos', ['hype_videos/hype-opening.mp4', 'hype_videos/Other.mp4']], ['Game-night stills', ['game_night_stills/Senior night.jpg']]]);
  name.value = 'Senior Night Volleyball'; pick.value = 'game_night_stills/Senior night.jpg';
  p.main.find(n => n.tagName === 'BUTTON' && n.textContent === 'Add').fire('click');
  await settle();
  assert.deepEqual(p.posts, [
    ['/k/api/buttons/BD0001', { op: 'point', ref: 'BB0004', fileName: 'Other.mp4' }],
    ['/k/api/buttons/BD0001', { op: 'rename', ref: 'BB0003', buttonName: 'Opening 2' }],
    ['/k/api/buttons/BD0001', { op: 'add', buttonName: 'Senior Night Volleyball', job: 'game_night_stills', fileName: 'Senior night.jpg' }]]);
  assert.ok(p.main.textContent.includes('Saved. It goes to the Scheduler with the next report.'));
});

test('page: a TriCaster has no buttons: its media is listed, with nothing to add and no to-do', async () => {
  const s = jobs.defaultSettings('tricaster');
  s.jobs.hype_videos.folder = 'D:\\Clips';
  const files = { hype_videos: ['Intro.mp4'], game_night_stills: null };
  const page = async entries => {
    const p = fakePage(tray.buttonsScreen(s, null, okStates(s), { problem: null, files, boards: [{ boardName: 'TriCaster', ...rule.boardView('BD0012', docOf(entries), rule.empty(), hypeOnly, files) }] }), () => ({}));
    await settle(); await settle();
    return p.main.textContent;
  };
  const text = await page([entry({ fileKey: 'EF0100', text: 'a', suggested: 'Intro.mp4' })]);
  for (const w of ['Media the Scheduler sends to this machine’s folders:', 'Intro.mp4', '✓ already there', 'This machine has no Daktronics buttons.']) assert.ok(text.includes(w), w);
  for (const w of ['Add a button', 'to-do', 'No buttons on']) assert.ok(!text.includes(w), w);
  assert.ok((await page([])).includes('No media for this machine yet.'));
  assert.ok(!tray.jobsScreen(s, null, okStates(s)).jobs.slice(0, 2).some(j => /button/.test(j.hint)));
});

test('page: hostile button and file names render as text only and round-trip unchanged through Rename', async () => {
  const s = jobs.defaultSettings('arena_laptop');
  s.jobs.hype_videos.folder = 'D:\\Hype';
  const HOSTILE = '<script>alert("x")</script> \' & <img src=x onerror=1>';
  const LONG = '🏈'.repeat(64);
  const FILE = 'Tom\'s & Co 🏈 <b>.mp4'.replace(/[<>]/g, '');   // the contract allows ' & and astral characters in a file name
  assert.ok(rule.goodName(HOSTILE) && rule.goodName(LONG) && rule.goodFile(FILE));
  const doc = docOf([entry({ fileKey: 'BB0003', text: 'a', button: { buttonKey: 'BB0003', buttonName: HOSTILE, fileName: FILE } }),
    entry({ fileKey: 'BB0004', text: 'b', button: { buttonKey: 'BB0004', buttonName: LONG, fileName: 'rowlett.mp4' } })]);
  const files = { hype_videos: [FILE, 'rowlett.mp4'], game_night_stills: null };
  const sc = tray.buttonsScreen(s, null, okStates(s), { problem: null, files, boards: [{ boardName: '<i>East</i> & "gym"', ...rule.boardView('BD0001', doc, rule.empty(), hypeOnly, files) }] });
  const p = fakePage(sc, () => ({ ok: true, code: 'BUTTON_EDITED', words: tray.buttonWords('BUTTON_EDITED'), screen: sc }));
  await settle(); await settle();
  const tags = new Set(p.main.all().map(n => n.tagName));
  for (const t of ['SCRIPT', 'IMG', 'I', 'B']) assert.ok(!tags.has(t), 'no element made from a name: ' + t);
  // Each name is one text node's whole text, exactly as given.
  const texts = p.main.all().map(n => n._text);
  for (const w of [HOSTILE, LONG, '<i>East</i> & "gym"']) assert.ok(texts.includes(w), w);
  const opts = p.main.all().filter(n => n.tagName === 'OPTION').map(o => [o._text, o.value]);
  assert.ok(opts.some(([t, v]) => t === FILE && v === FILE), 'a file name is an option\'s text and value, unchanged');
  // Rename: the box starts with the name exactly, and what is posted is exactly what is in it.
  for (const [i, name] of [[0, HOSTILE], [1, LONG]]) {
    p.main.all().filter(n => n.tagName === 'BUTTON' && n.textContent === 'Rename…')[i].fire('click');   // drawn afresh after each save
    const inp = p.main.find(n => n.tagName === 'INPUT' && n.attrs['aria-label'] === 'Button name');
    assert.equal(inp.value, name);
    p.main.find(n => n.tagName === 'BUTTON' && n.textContent === 'Save').fire('click');
    await settle(); await settle();
  }
  assert.deepEqual(p.posts.map(x => x[1]), [{ op: 'rename', ref: 'BB0003', buttonName: HOSTILE }, { op: 'rename', ref: 'BB0004', buttonName: LONG }]);
  // The window passes them on unchanged (UTF-8 both ways) and answers the screen with them as plain JSON strings.
  const got = [];
  const st = { load: () => ({ settings: s, problem: null }), check: okStates, buttons: async () => ({ problem: null, files, boards: [] }),
    editButton: async (k, c) => { got.push(c); return { ok: true, ref: c.ref }; } };
  const w = windowServer({ store: st, pickFolder: async () => ({ ok: false, code: 'CANCELLED' }) });
  const port = await w.listen();
  try {
    const key = w.url('buttons').split('/')[3];
    for (const name of [HOSTILE, LONG]) {
      const a = await req(port, 'POST', `/${key}/api/buttons/BD0001`, { origin: `http://127.0.0.1:${port}`, type: 'application/json', body: { op: 'rename', ref: 'BB0003', buttonName: name } });
      assert.equal(a.json.ok, true);
    }
    assert.deepEqual(got.map(c => c.buttonName), [HOSTILE, LONG]);
  } finally { await w.close(); }
  // And the rule takes them unchanged.
  const r = rule.edit(rule.empty(), 'BD0001', doc, { op: 'rename', ref: 'BB0004', buttonName: HOSTILE }, hypeOnly, files, NOW);
  assert.equal(rule.buttonMap('BD0001', doc, r.state.boards.BD0001, hypeOnly).buttons[1].buttonName, HOSTILE);
});

// ---------- C-025: the button check (report-3.md, contract 1.1, his decision J) ----------

test('button check: exactly the buttons a button_map carries, missing and unchecked counted, keys sorted, never a to-make file or a name', () => {
  const PEP = { buttonKey: 'BB0010', buttonName: 'Pep rally', fileName: 'Pep rally.jpg' };
  const doc = docOf([
    entry({ fileKey: 'BB0004', text: 'b', button: ROWLETT }),                                   // missing
    entry({ fileKey: 'BB0003', text: 'a', button: OPENING }),                                   // there
    entry({ fileKey: 'BB0010', text: 'p', kind: 'picture', tags: [], button: PEP }),            // stills folder can't be read
    entry({ fileKey: 'EF0013', text: 'c', suggested: 'Senior night.mp4' }),                     // to make: not a button yet (N)
  ]);
  const state = { stateVersion: 1, boards: { BD0001: { unsent: false, nextNew: 3, edits: [
    { ref: 'new-1', buttonName: 'Made here', fileName: 'gone.mp4', job: 'hype_videos', atMs: NOW, known: ['BB0003', 'BB0004', 'BB0010'] },
    { ref: 'new-2', buttonName: 'Made too', fileName: 'hype-opening.mp4', job: 'hype_videos', atMs: NOW, known: ['BB0003', 'BB0004', 'BB0010'] }] } } };
  assert.ok(rule.check(state));
  const files = { hype_videos: ['hype-opening.mp4'], game_night_stills: null };
  const view = rule.boardView('BD0001', doc, state, hypeOnly, files);
  const c = rule.buttonCheck(view);
  assert.deepEqual(c, { boardKey: 'BD0001', buttonCount: 5, missingCount: 2, uncheckedCount: 1, missing: ['BB0004'] },
    'the made button with no key is in missingCount only (B2); the to-make file is in neither');
  assert.equal(c.buttonCount, rule.buttonMap('BD0001', doc, state.boards.BD0001, hypeOnly).buttons.length);
  assert.equal(rule.missingCount(view), 3, 'the log count still includes the to-make file (C-008)');
  // Sorted, each once, whatever order the list has.
  const two = rule.buttonCheck(rule.boardView('BD0001', doc, rule.empty(), hypeOnly, { hype_videos: [], game_night_stills: [] }));
  assert.deepEqual(two, { boardKey: 'BD0001', buttonCount: 3, missingCount: 3, uncheckedCount: 0, missing: ['BB0003', 'BB0004', 'BB0010'] });
  // Every folder unreadable: nothing is missing, everything unchecked.
  assert.deepEqual(rule.buttonCheck(rule.boardView('BD0001', doc, rule.empty(), hypeOnly, { hype_videos: null, game_night_stills: null })),
    { boardKey: 'BD0001', buttonCount: 3, missingCount: 0, uncheckedCount: 3, missing: [] });
  // At most 100, as the button_map (D5).
  const many = docOf(Array.from({ length: 105 }, (_, k) => entry({ fileKey: 'EF' + (1000 + k), text: 't' + k,
    button: { buttonKey: 'BB' + (1000 + k), buttonName: 'b' + k, fileName: 'f' + k + '.mp4' } })));
  const big = rule.buttonCheck(rule.boardView('BD0001', many, rule.empty(), hypeOnly, { hype_videos: [], game_night_stills: [] }));
  assert.deepEqual([big.buttonCount, big.missingCount, big.missing.length], [100, 100, 100]);
  // Keys and counts only.
  assert.ok(!/Opening|Rowlett|Pep|Made|\.mp4|\.jpg/.test(JSON.stringify(c)));
});

test('pass: a button check per served board only once its list is applied, from the pointer checks, keys only; logged as a count', async () => {
  const w = world();
  await w.pass.runOnce();
  assert.equal(w.writer.kinds('buttonCheck').length, 0, 'nothing before a list');
  w.list(12, [entry({ fileKey: 'BB0004', text: 'rowlett', button: ROWLETT }), entry({ fileKey: 'BB0003', text: 'opening', button: OPENING }),
    entry({ fileKey: 'EF0013', text: 'senior', suggested: 'Senior night.jpg', kind: 'picture', tags: [] })]);
  await w.pass.runOnce();
  let checks = w.writer.kinds('buttonCheck');
  assert.deepEqual(checks.map(c => c[1]), [{ boardKey: 'BD0001', buttonCount: 2, missingCount: 0, uncheckedCount: 0, missing: [] }]);
  // A button's file deleted on the machine: the next pass's check says so (the writer decides whether it is new).
  w.writer.buttonCheck = (...a) => { w.writer.calls.push(['buttonCheck', ...JSON.parse(JSON.stringify(a))]); return Promise.resolve({ ok: true, unchanged: false }); };
  fs.writeFileSync(path.join(w.hype, 'Other clip.mp4'), 'x');
  await w.pass.editButton('BD0001', { op: 'point', ref: 'BB0004', fileName: 'Other clip.mp4' });
  await w.pass.trigger();
  fs.unlinkSync(path.join(w.hype, 'Other clip.mp4'));
  await w.pass.runOnce();
  checks = w.writer.kinds('buttonCheck');
  assert.deepEqual(checks[checks.length - 1][1], { boardKey: 'BD0001', buttonCount: 2, missingCount: 1, uncheckedCount: 0, missing: ['BB0004'] });
  assert.ok(w.lines.some(l => / BUTTON_CHECK_SENT 1$/.test(l)));
  for (const c of checks) assert.ok(!/Opening|Rowlett|Other|Senior|\.mp4|\.jpg/i.test(JSON.stringify(c)), 'keys and counts only');
  // The writer says unchanged: nothing logged as sent.
  const before = w.lines.filter(l => / BUTTON_CHECK_SENT /.test(l)).length;
  w.writer.buttonCheck = () => Promise.resolve({ ok: true, unchanged: true });
  await w.pass.runOnce();
  assert.equal(w.lines.filter(l => / BUTTON_CHECK_SENT /.test(l)).length, before);
  cleanLogs(w);
});
