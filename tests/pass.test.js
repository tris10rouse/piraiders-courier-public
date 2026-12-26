'use strict';
// C-022: the delivery pass. Read each served board's list, decide each entry (L10, jobs, restores, Drive sync, game
// holds), deliver by the safe copy, write the reports, one pass at a time. Everything here is made up.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), http = require('http');
const jobs = require('../src/core/jobs.js');
const decide = require('../src/core/pass.js');
const tray = require('../src/core/tray.js');
const rule = require('../src/core/restore.js');
const copy = require('../src/machine/copy.js');
const ondisk = require('../src/machine/ondisk.js');
const store = require('../src/machine/settings.js');
const setupStore = require('../src/machine/setup.js');
const { createPass, createLock } = require('../src/machine/pass.js');
const { startUi } = require('../src/app/ui.js');
const logfmt = require('../src/app/log.js');

const NOW = Date.parse('2026-12-04T15:00:00-06:00');
const MIN = 60e3, HOUR = 60 * MIN;
const LEAF = '6a1f0b2c-7d3e-4f5a-9b6c-1d2e3f4a5b6c';
// Central time, as the lists carry it (December: -06:00).
const iso = ms => new Date(ms - 6 * 3600e3).toISOString().slice(0, 19) + '-06:00';
const md5 = b => crypto.createHash('md5').update(b).digest('hex');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const ROOM = { freeBytes: () => 1e12, fileInUse: () => false };

function memLog() {
  const lines = [];
  const log = (code, ...counts) => { lines.push(logfmt.format(NOW, code, counts)); };
  log.lines = lines;
  log.codes = () => lines.map(l => l.split(' ')[1]);
  return log;
}

// A report writer that keeps what it was asked (the real one is tested in reports.test.js and at the end here).
function fakeWriter() {
  const calls = [];
  const rec = name => (...args) => { calls.push([name, ...JSON.parse(JSON.stringify(args))]); return Promise.resolve({ ok: true }); };
  return { calls, kinds: n => calls.filter(c => c[0] === n),
    boardListReceived: rec('boardListReceived'), delivered: rec('delivered'), deliveryFailed: rec('deliveryFailed'), buttonCheck: rec('buttonCheck'),
    noSpace: rec('noSpace'), noSpaceCleared: rec('noSpaceCleared'), courierHeartbeat: rec('courierHeartbeat'), close: () => Promise.resolve() };
}

const entry = (o) => {
  const bytes = Buffer.from(o.text);
  return { fileKey: o.fileKey || 'EF0012', version: o.version || 1, kind: o.kind || 'video', tags: o.tags || ['hype'],
    button: o.kind === 'logo' ? null : { buttonKey: 'BB0003', buttonName: 'Opening hype', fileName: o.name || 'hype-opening.mp4' },
    suggestedFileName: null, teamCode: o.kind === 'logo' ? 'ROW' : null, drivePath: o.drivePath || 'Hype Videos/Opening hype v' + (o.version || 1) + '.mp4',
    size: bytes.length, md5: md5(bytes), sha256: sha(bytes), eventKeys: o.eventKeys || [], sendNow: o.sendNow || null, text: o.text };
};

// A made-up machine: the PiRaiders folder as Drive for desktop shows it, the courier's folder, two job folders.
function world({ boards = ['BD0001'], writer = fakeWriter(), hooks = {}, exclusive } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'courier-pass-'));
  const root = path.join(base, 'drive'), dir = path.join(base, 'courier'), hype = path.join(base, 'Hype Folder Marker'), logos = path.join(base, 'Logo Folder Marker');
  for (const d of [root, dir, hype, logos]) fs.mkdirSync(d, { recursive: true });
  const s = jobs.defaultSettings('arena_laptop');
  s.jobs.hype_videos.folder = hype;
  s.jobs.logos.folder = logos;
  store.saveSettings(dir, s);
  const w = { base, root, dir, hype, logos, writer, now: NOW, log: memLog(), setup: { setupVersion: 1, root, boards, installationId: LEAF } };
  w.list = (boardKey, listSequence, files, windows = [], more = {}) => {
    for (const f of files) {
      const p = path.join(root, ...f.drivePath.split('/'));
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, f.text);
    }
    const doc = { contractVersion: 'piraiders-board-list/1', boardKey, boardName: 'East gym', schoolYear: '2026-2027', listSequence,
      publishedAt: '2026-12-04T15:00:00-06:00', windows, files: files.map(({ text, ...e }) => e), ...more };
    const p = path.join(root, 'PiRaiders Broadcast Exchange', 'To Boards', boardKey, 'list.json');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(doc, null, 2));
    return doc;
  };
  // restart(): a new worker on the same machine (nothing kept in memory).
  w.restart = () => createPass({ dir, log: w.log, now: () => w.now, loadSetup: () => ({ setup: w.setup, problem: null }),
    makeReports: leaf => { w.leaf = leaf; return writer; }, hooks: { copy: ROOM, freeBytes: () => 5e9, ...hooks }, ...(exclusive ? { exclusive } : {}) });
  w.pass = w.restart();
  w.read = name => fs.readFileSync(path.join(hype, name), 'utf8');
  return w;
}
const game = (eventKey, start, end) => ({ eventKey, start: iso(start), end: iso(end) });

// Hard rule 3: every log line is a code and numbers; no line names a file, a folder or a board.
function cleanLogs(log) {
  for (const l of log.lines) { assert.match(l, logfmt.LINE); assert.ok(!/Marker|hype|ROW|drive|BD0/i.test(l), l); }
}

test('pass: a ready file is copied by the safe copy and reported delivered; the heartbeat carries the list applied', async () => {
  const w = world();
  const e = entry({ text: 'opening hype, version one' });
  w.list('BD0001', 12, [e]);
  const r = await w.pass.runOnce();
  const { news, ...counts } = r;
  assert.deepEqual(counts, { ran: true, delivered: 1, failed: 0, waiting: 0, reportsFailed: 0, paused: false });
  assert.deepEqual(news.map(n => [n.ok, n.code, n.job, n.savedName, n.buttonName, n.size]), [[true, 'DELIVERED', 'hype_videos', 'hype-opening.mp4', 'Opening hype', e.size]]);
  assert.equal(w.read('hype-opening.mp4'), e.text);
  assert.equal(w.leaf, path.join(w.root, 'PiRaiders Broadcast Exchange', 'From Engine', LEAF));
  assert.equal(w.writer.kinds('boardListReceived').length, 1);
  assert.deepEqual(w.writer.kinds('delivered').map(c => c[1]), [{ boardKey: 'BD0001', listSequence: 12, fileKey: 'EF0012', version: 1, job: 'hype_videos', size: e.size, md5: e.md5 }]);
  const hb = w.writer.kinds('courierHeartbeat')[0][1];
  assert.deepEqual(hb.boards, [{ boardKey: 'BD0001', listSequence: 12 }]);
  assert.deepEqual(hb.jobs.map(j => [j.job, j.state, j.waitingCount, j.folderFreeBytes]),
    [['hype_videos', 'ok', 0, 5e9], ['game_night_stills', 'NO_FOLDER', 0, null], ['logos', 'ok', 0, 5e9], ['school_colours', 'off', 0, null]]);
  assert.deepEqual(w.pass.lists().map(l => l.listSequence), [12], 'the lists the window sees');
  // The list applied is kept in the courier's own folder; a second pass (same bytes) copies nothing again.
  assert.ok(fs.existsSync(path.join(w.dir, 'Lists', 'BD0001.json')));
  const again = await w.pass.runOnce();
  assert.equal(again.delivered, 0);
  assert.ok(w.log.codes().includes('PASS_DONE'));
  cleanLogs(w.log);
});

test('pass: a TriCaster copies its own list (no buttons) once its folders are picked, holds it during the game, and says so for its own key', async () => {
  const w = world({ boards: ['BD0012'] });
  const s = jobs.defaultSettings('tricaster');
  store.saveSettings(w.dir, s);
  const own = (o, name) => ({ ...entry({ tags: [], eventKeys: ['EV0101'], drivePath: 'Event Files/EV0101/' + o.text + '.bin', ...o }), button: null, suggestedFileName: name });
  const files = [own({ fileKey: 'EF0100', text: 'intro' }, 'Intro.mp4'), own({ fileKey: 'EF0101', kind: 'picture', text: 'one' }, 'Seniors 1.png'), own({ fileKey: 'EF0102', kind: 'picture', text: 'two' }, 'Seniors 2.png')];
  const tonight = [game('EV0101', NOW + HOUR, NOW + 3 * HOUR)];
  w.list('BD0012', 1, files, tonight);
  let r = await w.pass.runOnce();
  assert.equal(r.delivered, 0, 'no folder picked: nothing is copied');
  assert.deepEqual([fs.readdirSync(w.hype), fs.readdirSync(w.logos)], [[], []]);
  s.jobs.hype_videos.folder = w.hype; s.jobs.game_night_stills.folder = w.hype;   // one folder for both
  store.saveSettings(w.dir, s);
  r = await w.pass.runOnce();
  assert.deepEqual([r.delivered, r.failed], [3, 0]);
  assert.deepEqual(fs.readdirSync(w.hype).filter(n => /\./.test(n)).sort(), ['Intro.mp4', 'Seniors 1.png', 'Seniors 2.png']);
  assert.deepEqual([...new Set(w.writer.kinds('delivered').map(c => c[1].boardKey))], ['BD0012']);
  w.now = NOW + 2 * HOUR;
  w.list('BD0012', 2, [own({ fileKey: 'EF0100', version: 2, text: 'intro again' }, 'Intro.mp4'), ...files.slice(1)], tonight);
  r = await w.pass.runOnce();
  assert.deepEqual([r.waiting, w.read('Intro.mp4')], [1, 'intro'], 'never replaced during its game');
  w.now = NOW + 4 * HOUR;
  await w.pass.runOnce();
  assert.equal(w.read('Intro.mp4'), 'intro again', 'after the game');
});

test('pass: a file used by tonight\'s game is held from its start until its end (hard rule 1); Send now in that game lifts it', async () => {
  const w = world();
  const old = entry({ text: 'old version', eventKeys: ['EV0101'] });
  w.list('BD0001', 12, [old], [game('EV0101', NOW - HOUR, NOW + HOUR)]);
  w.now = NOW - 2 * HOUR;
  await w.pass.runOnce();
  assert.equal(w.read('hype-opening.mp4'), 'old version', 'before the game: copied');
  const next = entry({ text: 'new version', version: 2, eventKeys: ['EV0101'] });
  w.list('BD0001', 13, [next], [game('EV0101', NOW - HOUR, NOW + HOUR)]);
  w.now = NOW;
  const held = await w.pass.runOnce();
  assert.equal(held.waiting, 1);
  assert.equal(w.read('hype-opening.mp4'), 'old version', 'during the game: held');
  assert.equal(w.writer.kinds('courierHeartbeat').at(-1)[1].jobs[0].waitingCount, 1);
  // Send now pressed before the game started never lifts it.
  w.list('BD0001', 14, [{ ...next, sendNow: iso(NOW - 2 * HOUR) }], [game('EV0101', NOW - HOUR, NOW + HOUR)]);
  await w.pass.runOnce();
  assert.equal(w.read('hype-opening.mp4'), 'old version');
  w.list('BD0001', 15, [{ ...next, sendNow: iso(NOW - MIN) }], [game('EV0101', NOW - HOUR, NOW + HOUR)]);
  await w.pass.runOnce();
  assert.equal(w.read('hype-opening.mp4'), 'new version', 'Send now in the game');
  // The version it replaced is kept in Previous with its own list version (deliver's replacedVersion).
  const kept = (await copy.listPrevious(w.dir)).versions;
  assert.deepEqual(kept.map(v => [v.savedName, v.version]), [['hype-opening.mp4', 1]]);
});

test('pass: an open or playing file is never touched, even with Send now', async () => {
  let inUse = false;
  const w = world({ hooks: { copy: { ...ROOM, fileInUse: () => inUse } } });
  w.list('BD0001', 12, [entry({ text: 'version one' })]);
  await w.pass.runOnce();
  inUse = true;
  w.list('BD0001', 13, [entry({ text: 'version two', version: 2, sendNow: iso(NOW - MIN) })]);
  const r = await w.pass.runOnce();
  assert.equal(w.read('hype-opening.mp4'), 'version one');
  assert.equal(r.waiting, 1);
  assert.deepEqual(w.writer.kinds('deliveryFailed').map(c => [c[1].version, c[1].job, c[2]]), [[2, 'hype_videos', 'FILE_IN_USE']]);
  inUse = false;
  await w.pass.runOnce();
  assert.equal(w.read('hype-opening.mp4'), 'version two', 'the next pass delivers it once it is closed');
});

// C-035, hard rule 1 for a video with no hype tag (the Videos job takes it now): held exactly as a still or a hype video.
test('pass (C-035): an untagged video tonight\'s game uses is held from its start until its end; Send now lifts it, never over an open file', async () => {
  let inUse = false;
  const w = world({ hooks: { copy: { ...ROOM, fileInUse: () => inUse } } });
  const band = o => entry({ tags: [], fileKey: 'EF9805', name: 'Band intro walk-on.mov', drivePath: 'Event Files/EV0101/Band intro v' + (o.version || 1) + '.mov', eventKeys: ['EV0101'], ...o });
  const night = [game('EV0101', NOW - HOUR, NOW + HOUR)];
  w.now = NOW - 2 * HOUR;
  w.list('BD0001', 12, [band({ text: 'band one' })], night);
  await w.pass.runOnce();
  assert.equal(w.read('Band intro walk-on.mov'), 'band one', 'before the game: copied');
  w.now = NOW - HOUR;
  w.list('BD0001', 13, [band({ text: 'band two', version: 2 })], night);
  assert.equal((await w.pass.runOnce()).waiting, 1);
  assert.equal(w.read('Band intro walk-on.mov'), 'band one', 'at the game\'s start: held');
  w.now = NOW + HOUR - MIN;
  await w.pass.runOnce();
  assert.equal(w.read('Band intro walk-on.mov'), 'band one', 'a minute before its end: still held');
  // Send now in the game, but the file is open or playing: never touched.
  inUse = true;
  w.list('BD0001', 14, [band({ text: 'band two', version: 2, sendNow: iso(NOW) })], night);
  await w.pass.runOnce();
  assert.equal(w.read('Band intro walk-on.mov'), 'band one', 'open: never touched, even with Send now');
  assert.deepEqual(w.writer.kinds('deliveryFailed').map(c => [c[1].fileKey, c[1].job, c[2]]), [['EF9805', 'hype_videos', 'FILE_IN_USE']]);
  inUse = false;
  await w.pass.runOnce();
  assert.equal(w.read('Band intro walk-on.mov'), 'band two', 'Send now in the game, once closed');
  // Without Send now, a newer version waits for the game's end and copies then.
  w.list('BD0001', 15, [band({ text: 'band three', version: 3 })], night);
  await w.pass.runOnce();
  assert.equal(w.read('Band intro walk-on.mov'), 'band two', 'held again without Send now');
  w.now = NOW + HOUR;
  await w.pass.runOnce();
  assert.equal(w.read('Band intro walk-on.mov'), 'band three', 'at the game\'s end: copied');
});

test('pass (C-035): an untagged video tonight doesn\'t use copies any time, during a game too', async () => {
  const w = world();
  const night = [game('EV0101', NOW - HOUR, NOW + HOUR)];
  const tonight = entry({ text: 'tonight, held', eventKeys: ['EV0101'] });
  // Each on its own button (one button plays one file, or the courier refuses it as SEVERAL_FILES).
  const own = (e, buttonKey) => ({ ...e, button: { ...e.button, buttonKey, buttonName: 'Button ' + buttonKey } });
  const other = own(entry({ tags: [], fileKey: 'EF9806', name: 'Walk-on other night.mov', drivePath: 'Event Files/EV0202/Walk-on.mov', text: 'not tonight' }), 'BB0006');
  const later = own(entry({ tags: [], fileKey: 'EF9807', name: 'Next week.mov', drivePath: 'Event Files/EV0303/Next.mov', text: 'next week', eventKeys: ['EV0303'] }), 'BB0007');
  w.list('BD0001', 12, [tonight, other, later], [...night, game('EV0303', NOW + 7 * 24 * HOUR, NOW + 7 * 24 * HOUR + 2 * HOUR)]);
  const r = await w.pass.runOnce();
  assert.equal(r.delivered, 2);
  assert.equal(r.waiting, 1, 'only the file tonight\'s game uses waits');
  assert.equal(w.read('Walk-on other night.mov'), 'not tonight');
  assert.equal(w.read('Next week.mov'), 'next week');
  assert.ok(!fs.existsSync(path.join(w.hype, 'hype-opening.mp4')), 'tonight\'s file is held');
  assert.deepEqual(w.writer.kinds('delivered').map(c => [c[1].fileKey, c[1].job]), [['EF9807', 'hype_videos'], ['EF9806', 'hype_videos']], 'the smaller first');
  cleanLogs(w.log);
});

test('pass: one saved file two boards share is held while a game at either board uses it', async () => {
  const w = world({ boards: ['BD0001', 'BD0002'] });
  const logo = o => entry({ kind: 'logo', tags: [], fileKey: 'SC0007', drivePath: 'Logos/ROW.png', ...o });
  w.list('BD0001', 12, [logo({ text: 'logo one' })]);
  w.list('BD0002', 4, [logo({ text: 'logo one' })]);
  await w.pass.runOnce();
  assert.equal(fs.readFileSync(path.join(w.logos, 'ROW.png'), 'utf8'), 'logo one');
  assert.deepEqual(w.writer.kinds('delivered').map(c => c[1].boardKey), ['BD0001', 'BD0002'], 'reported once per board (D3)');
  w.list('BD0001', 13, [logo({ text: 'logo two', version: 2 })]);
  w.list('BD0002', 5, [logo({ text: 'logo two', version: 2, eventKeys: ['EV0202'] })], [game('EV0202', NOW - HOUR, NOW + HOUR)]);
  await w.pass.runOnce();
  assert.equal(fs.readFileSync(path.join(w.logos, 'ROW.png'), 'utf8'), 'logo one', 'the game at the second board holds it for both');
  w.now = NOW + HOUR;
  await w.pass.runOnce();
  assert.equal(fs.readFileSync(path.join(w.logos, 'ROW.png'), 'utf8'), 'logo two', 'after the game');
});

test('pass: a restore sticks while the list carries the same version, is reported as it is, and ends with a newer version', async () => {
  const w = world();
  w.list('BD0001', 12, [entry({ text: 'version one' })]);
  await w.pass.runOnce();
  w.list('BD0001', 13, [entry({ text: 'version two', version: 2 })]);
  await w.pass.runOnce();
  assert.equal(w.read('hype-opening.mp4'), 'version two');
  // He restores version one in the window (the worker's wiring: the pass's lists and its copy lock).
  const opened = [], uiLog = memLog();
  const ui = startUi({ dir: w.dir, log: uiLog, trayCommand: null, opener: u => { opened.push(u); return true; }, now: () => w.now, lists: w.pass.lists, exclusive: w.pass.exclusive });
  await ui.start();
  try {
    ui.show('restore');
    const port = ui.window.port(), key = opened[0].split('/')[3];
    const sc = (await req(port, 'GET', `/${key}/api/restore`)).json.screen;
    const v = sc.jobs[0].versions[0];
    const r = await req(port, 'POST', `/${key}/api/restore/${v.id}`, { origin: `http://127.0.0.1:${port}`, type: 'application/json', body: { check: v.check } });
    assert.equal(r.json.code, 'RESTORED');
  } finally { await ui.stop(); }
  assert.equal(w.read('hype-opening.mp4'), 'version one');
  const rec = (await copy.loadRestored(w.dir)).file.records[0];
  assert.deepEqual([rec.version, rec.listVersion], [1, 2], 'the restored version and the list version then');
  // A pass with the same list version leaves the restored file, and reports what is really there: version one.
  w.writer.calls.length = 0;
  await w.pass.runOnce();
  assert.equal(w.read('hype-opening.mp4'), 'version one');
  assert.deepEqual(w.writer.kinds('delivered').map(c => [c[1].version, c[1].md5]), [[1, md5('version one')]]);
  // The same version under a new list sequence still holds.
  w.list('BD0001', 14, [entry({ text: 'version two', version: 2 })]);
  await w.pass.runOnce();
  assert.equal(w.read('hype-opening.mp4'), 'version one');
  // A newer version replaces it, and the restore is over.
  w.list('BD0001', 15, [entry({ text: 'version three', version: 3 })]);
  await w.pass.runOnce();
  assert.equal(w.read('hype-opening.mp4'), 'version three');
  assert.deepEqual((await copy.loadRestored(w.dir)).file.records, []);
  assert.ok(w.log.codes().includes('RESTORE_ENDED'));
  // The restore kept the version it replaced (two) with its version, as the pass kept version one.
  assert.ok((await copy.listPrevious(w.dir)).versions.some(x => x.version === 2));
  cleanLogs(w.log); cleanLogs(uiLog);
});

test('pass: a restore made while a pass runs is never undone by that pass (the record is read inside the copy lock)', async () => {
  // He restores while the pass reads the new file in Drive: after it planned (no restored record then), before its copy.
  let restoreNow = null, restoring = null;
  const w = world({ hooks: { observe: { onChunk: () => { if (restoreNow) { restoring = restoreNow(); restoreNow = null; return restoring; } } } } });
  w.list('BD0001', 12, [entry({ text: 'version one' })]);
  await w.pass.runOnce();
  w.list('BD0001', 13, [entry({ text: 'version two', version: 2 })]);
  await w.pass.runOnce();
  w.list('BD0001', 14, [entry({ text: 'version three', version: 3 })]);
  const v = (await copy.listPrevious(w.dir)).versions[0];
  assert.equal(v.version, 1);
  restoreNow = () => w.pass.exclusive(async () => {
    const r = await copy.restore({ courierDir: w.dir, id: v.id, folder: w.hype, nowMs: NOW, hooks: ROOM });
    await w.pass.recordRestored(rule.restoredRecord({ job: 'hype_videos', savedName: v.savedName, fileKey: v.fileKey, version: v.version, entry: { fileKey: 'EF0012', version: 3 }, nowMs: NOW }), NOW);
    return r;
  });
  await w.pass.runOnce();
  assert.ok(restoring, 'the restore ran during the pass');
  assert.equal((await restoring).code, 'RESTORED');
  assert.equal(w.read('hype-opening.mp4'), 'version one', 'the restore stands');
});

test('pass: a game that starts while the pass copies holds what is left, checked again just before each swap', async () => {
  let moved = false;
  const w = world({ hooks: { copy: { ...ROOM, beforeSwap: () => { if (!moved) { moved = true; w.now = NOW + 10 * MIN; } } } } });
  const files = v => [entry({ text: 'hype ' + v, version: v, eventKeys: ['EV0101'] }),
    entry({ kind: 'logo', tags: [], fileKey: 'SC0007', text: 'logo ' + v, version: v, drivePath: 'Logos/ROW v' + v + '.png', eventKeys: ['EV0101'] })];
  const win = [game('EV0101', NOW + 5 * MIN, NOW + 3 * HOUR)];
  w.now = NOW - HOUR;
  w.list('BD0001', 12, files(1), win);
  moved = true;
  await w.pass.runOnce();
  moved = false;
  w.list('BD0001', 13, files(2), win);
  w.now = NOW;                                  // five minutes before the game; the first copy takes ten
  const r = await w.pass.runOnce();
  assert.equal(w.read('hype-opening.mp4'), 'hype 1', 'the game started before the swap: not swapped');
  assert.equal(fs.readFileSync(path.join(w.logos, 'ROW.png'), 'utf8'), 'logo 1', 'the second file is held too');
  assert.deepEqual([r.delivered, r.waiting], [0, 2]);
  assert.deepEqual(fs.readdirSync(w.hype).filter(n => n.includes('courier')), ['hype-opening.mp4.courier-new'], 'the checked copy waits beside it');
  assert.equal(w.writer.kinds('deliveryFailed').length, 0, 'held is waiting, not a failure');
});

test('pass: while restored.json does not read, nothing is replaced (his restore may be in it)', async () => {
  const w = world();
  w.list('BD0001', 12, [entry({ text: 'version one' })]);
  await w.pass.runOnce();
  w.list('BD0001', 13, [entry({ text: 'version two', version: 2 })]);
  await w.pass.runOnce();
  const v = (await copy.listPrevious(w.dir)).versions[0];
  await w.pass.exclusive(async () => {
    await copy.restore({ courierDir: w.dir, id: v.id, folder: w.hype, nowMs: NOW, hooks: ROOM });
    await w.pass.recordRestored(rule.restoredRecord({ job: 'hype_videos', savedName: v.savedName, fileKey: v.fileKey, version: v.version, entry: { fileKey: 'EF0012', version: 2 }, nowMs: NOW }), NOW);
  });
  fs.writeFileSync(path.join(w.dir, copy.RESTORED), '{ broken');
  await w.pass.runOnce();
  assert.equal(w.read('hype-opening.mp4'), 'version one');
  w.list('BD0001', 14, [entry({ text: 'version three', version: 3 })]);
  const r = await w.pass.runOnce();
  assert.equal(w.read('hype-opening.mp4'), 'version one', 'not even a newer version');
  assert.equal(r.waiting, 1);
  assert.ok(w.log.codes().includes('RESTORED_UNREADABLE'));
});

test('pass: a restore record that could not be saved survives a restart, pauses every delivery, and is saved at a later pass', async () => {
  const w = world();
  w.list('BD0001', 12, [entry({ text: 'version one' }), entry({ kind: 'logo', tags: [], fileKey: 'SC0007', text: 'logo one', drivePath: 'Logos/ROW v1.png' })]);
  await w.pass.runOnce();
  w.list('BD0001', 13, [entry({ text: 'version two', version: 2 }), entry({ kind: 'logo', tags: [], fileKey: 'SC0007', text: 'logo one', drivePath: 'Logos/ROW v1.png' })]);
  await w.pass.runOnce();
  const v = (await copy.listPrevious(w.dir)).versions[0];
  const rec = rule.restoredRecord({ job: 'hype_videos', savedName: v.savedName, fileKey: v.fileKey, version: v.version, entry: { fileKey: 'EF0012', version: 2 }, nowMs: NOW });
  const blocker = path.join(w.dir, copy.RESTORED + '.tmp');
  fs.mkdirSync(blocker);                         // the write fails
  await w.pass.exclusive(async () => {
    await w.pass.notePending(rec);               // before the swap (C-023)
    await copy.restore({ courierDir: w.dir, id: v.id, folder: w.hype, nowMs: NOW, hooks: ROOM });
    await assert.rejects(w.pass.recordRestored(rec, NOW));
  });
  assert.equal(w.pass.paused(), 'RESTORE_PENDING');
  // The worker stops before the record is saved: the new one finds it in restored.pending.json and obeys it.
  w.pass = w.restart();
  w.list('BD0001', 14, [entry({ text: 'version three', version: 3 }), entry({ kind: 'logo', tags: [], fileKey: 'SC0007', text: 'logo two', version: 2, drivePath: 'Logos/ROW v2.png' })]);
  const r = await w.pass.runOnce();
  assert.equal(w.read('hype-opening.mp4'), 'version one', 'not even a newer version while it is not saved');
  assert.equal(fs.readFileSync(path.join(w.logos, 'ROW.png'), 'utf8'), 'logo one', 'every delivery waits');
  assert.equal(r.waiting, 2);
  assert.equal(w.pass.paused(), 'RESTORE_PENDING');
  assert.ok(w.log.codes().includes('RESTORE_PENDING'));
  fs.rmdirSync(blocker);
  w.list('BD0001', 15, [entry({ text: 'version two', version: 2 }), entry({ kind: 'logo', tags: [], fileKey: 'SC0007', text: 'logo two', version: 2, drivePath: 'Logos/ROW v2.png' })]);
  await w.pass.runOnce();
  assert.deepEqual((await copy.loadRestored(w.dir)).file.records.map(x => x.version), [1], 'saved at the next pass');
  assert.ok(!fs.existsSync(path.join(w.dir, copy.PENDING)), 'and out of the pending file');
  assert.equal(w.pass.paused(), null);
  assert.equal(w.read('hype-opening.mp4'), 'version one', 'his restore stands');
  assert.equal(fs.readFileSync(path.join(w.logos, 'ROW.png'), 'utf8'), 'logo two', 'deliveries carry on');
  cleanLogs(w.log);
});

test('pass: while restored.json is damaged the tray is red with the reason, and "Keep the files as they are now" keeps his restore and carries on', async () => {
  const w = world();
  const logo = (text, version) => entry({ kind: 'logo', tags: [], fileKey: 'SC0007', text, version, drivePath: 'Logos/ROW v' + version + '.png' });
  w.list('BD0001', 12, [entry({ text: 'version one' }), logo('logo one', 1)]);
  await w.pass.runOnce();
  w.list('BD0001', 13, [entry({ text: 'version two', version: 2 }), logo('logo one', 1)]);
  await w.pass.runOnce();
  // He restores version one (the window's wiring), then restored.json is damaged.
  require('../src/machine/setup.js').saveSetup(w.dir, w.setup);   // the guided setup finished (C-019)
  const opened = [], uiLog = memLog();
  const views = [];
  const ui = startUi({ dir: w.dir, log: uiLog, trayCommand: null, opener: u => { opened.push(u); return true; }, now: () => w.now,
    lists: w.pass.lists, exclusive: w.pass.exclusive, recordRestored: w.pass.recordRestored, notePending: w.pass.notePending,
    dropPending: w.pass.dropPending, resetRestored: w.pass.resetRestored, paused: w.pass.paused });
  await ui.start();
  try {
    ui.show('restore');
    const port = ui.window.port(), key = opened[0].split('/')[3];
    const post = (p, body) => req(port, 'POST', `/${key}/api/${p}`, { origin: `http://127.0.0.1:${port}`, type: 'application/json', body });
    const v = (await req(port, 'GET', `/${key}/api/restore`)).json.screen.jobs[0].versions[0];
    assert.equal((await post('restore/' + v.id, { check: v.check })).json.code, 'RESTORED');
    assert.ok(!fs.existsSync(path.join(w.dir, copy.PENDING)), 'saved, so not pending');
    fs.writeFileSync(path.join(w.dir, copy.RESTORED), '{ broken');
    // A newer logo and a newer hype video arrive while it is damaged: nothing is replaced.
    w.list('BD0001', 14, [entry({ text: 'version two', version: 2 }), logo('logo two', 2)]);
    await w.pass.runOnce();
    assert.equal(w.pass.paused(), 'RESTORED_DAMAGED');
    views.push(ui.refresh());
    assert.equal(views[0].colour, 'red');
    assert.equal(views[0].status, 'Deliveries are paused: the courier’s restore list is damaged');
    assert.ok(views[0].tip.length <= tray.TIP_MAX);
    const sc = (await req(port, 'GET', `/${key}/api/jobs`)).json.screen;
    assert.equal(sc.colour, 'red');
    assert.deepEqual(sc.paused && [sc.paused.code, sc.paused.button], ['RESTORED_DAMAGED', 'Keep the files as they are now and carry on']);
    assert.equal(w.read('hype-opening.mp4'), 'version one');
    assert.equal(fs.readFileSync(path.join(w.logos, 'ROW.png'), 'utf8'), 'logo one');
    // Only a JSON POST from the page itself.
    assert.equal((await req(port, 'POST', `/${key}/api/restored/reset`, { type: 'application/json', body: {} })).status, 403);
    // He presses the button: the damaged file is set aside, every file stays as it is, deliveries carry on.
    const r = (await post('restored/reset', {})).json;
    assert.deepEqual([r.ok, r.code], [true, 'RESET']);
    assert.equal(r.screen.paused, null);
    assert.equal(r.screen.status, 'Game-night stills: no folder chosen', 'back to the job problems only');
    await w.pass.trigger();
    assert.ok(fs.readdirSync(w.dir).some(n => n.startsWith(copy.RESTORED + '.damaged-')), 'set aside, never deleted');
    const recs = (await copy.loadRestored(w.dir)).file.records;
    assert.deepEqual(recs.map(x => [x.job, x.version, x.listVersion]), [['hype_videos', 1, 2]], 'only the file a restore put there');
    assert.equal(w.read('hype-opening.mp4'), 'version one', 'his restore stands');
    assert.equal(fs.readFileSync(path.join(w.logos, 'ROW.png'), 'utf8'), 'logo two', 'what only waited is delivered');
    assert.equal(ui.refresh().status, 'Game-night stills: no folder chosen');
    // A newer version is delivered as usual.
    w.list('BD0001', 15, [entry({ text: 'version three', version: 3 }), logo('logo three', 3)]);
    await w.pass.runOnce();
    assert.equal(w.read('hype-opening.mp4'), 'version three');
    assert.equal(fs.readFileSync(path.join(w.logos, 'ROW.png'), 'utf8'), 'logo three');
  } finally { await ui.stop(); }
  assert.ok(w.log.codes().includes('RESTORED_RESET'));
  assert.ok(uiLog.codes().includes('RESTORED_RESET_PRESSED'));
  cleanLogs(w.log); cleanLogs(uiLog);
});

test('pass: a pending record that does not read pauses too, and the button sets it aside', async () => {
  const w = world();
  w.list('BD0001', 12, [entry({ text: 'version one' })]);
  await w.pass.runOnce();
  fs.writeFileSync(path.join(w.dir, copy.PENDING), 'nope');
  w.list('BD0001', 13, [entry({ text: 'version two', version: 2 })]);
  await w.pass.runOnce();
  assert.equal(w.read('hype-opening.mp4'), 'version one');
  assert.equal(w.pass.paused(), 'RESTORE_PENDING');
  assert.equal(tray.trayState(jobs.defaultSettings('arena_laptop'), null, [], w.pass.paused()).reason, 'Deliveries are paused: a restore isn’t saved yet');
  const r = await w.pass.resetRestored();
  assert.equal(r.ok, true);
  await w.pass.trigger();
  assert.ok(fs.readdirSync(w.dir).some(n => n.startsWith(copy.PENDING + '.damaged-')));
  assert.equal(w.pass.paused(), null);
  assert.equal(w.read('hype-opening.mp4'), 'version two', 'delivered: no restore put version one there');
});

test('pass: the reset works after a restart, from the lists saved in the courier\'s folder', async () => {
  const w = world();
  w.list('BD0001', 12, [entry({ text: 'version one' })]);
  await w.pass.runOnce();
  fs.writeFileSync(path.join(w.dir, copy.RESTORED), '{ broken');
  w.list('BD0001', 13, [entry({ text: 'version two', version: 2 })]);
  w.pass = w.restart();
  // Pressed before the new worker's first pass: the saved list (12) is what it knows.
  assert.equal((await w.pass.resetRestored()).ok, true);
  await w.pass.trigger();
  // List 13 carries version two; the machine had the list's version one, so no record kept it: delivered.
  assert.equal(w.read('hype-opening.mp4'), 'version two');
});

test('pass: after "Keep the files as they are now", only a restored file stays; a file waiting on a game or a sync is delivered once it ends', async () => {
  const w = world();
  const logo = (team, text, version, eventKeys = []) => ({ ...entry({ kind: 'logo', tags: [], fileKey: 'SC00' + (team === 'ROW' ? '07' : '08'), text, version,
    drivePath: 'Logos/' + team + ' v' + version + '.png', eventKeys }), teamCode: team });
  w.list('BD0001', 12, [entry({ text: 'version one' }), logo('ROW', 'row one', 1), logo('EAG', 'eag one', 1)]);
  await w.pass.runOnce();
  w.list('BD0001', 13, [entry({ text: 'version two', version: 2 }), logo('ROW', 'row one', 1), logo('EAG', 'eag one', 1)]);
  await w.pass.runOnce();
  // He restores version one; then restored.json is damaged.
  const v = (await copy.listPrevious(w.dir)).versions.find(x => x.job === 'hype_videos');
  const rec = rule.restoredRecord({ job: 'hype_videos', savedName: v.savedName, fileKey: v.fileKey, version: v.version, entry: { fileKey: 'EF0012', version: 2 }, nowMs: NOW });
  await w.pass.exclusive(async () => {
    await w.pass.notePending(rec);
    assert.equal((await copy.restore({ courierDir: w.dir, id: v.id, folder: w.hype, nowMs: NOW, hooks: ROOM })).code, 'RESTORED');
    await w.pass.recordRestored(rec);
  });
  fs.writeFileSync(path.join(w.dir, copy.RESTORED), '{ broken');
  // New logos arrive: ROW is used by a game on now; EAG's file is still syncing in Drive.
  const tonight = [game('EV0101', NOW - HOUR, NOW + HOUR)];
  w.list('BD0001', 14, [entry({ text: 'version two', version: 2 }), logo('ROW', 'row two', 2, ['EV0101']), logo('EAG', 'eag two', 2)], tonight);
  fs.unlinkSync(path.join(w.root, 'Logos', 'EAG v2.png'));
  await w.pass.runOnce();
  assert.equal(w.pass.paused(), 'RESTORED_DAMAGED');
  assert.equal((await w.pass.resetRestored()).ok, true);
  await w.pass.trigger();
  assert.deepEqual((await copy.loadRestored(w.dir)).file.records.map(x => [x.job, x.version, x.listVersion]), [['hype_videos', 1, 2]], 'only the restored file');
  const logoNow = team => fs.readFileSync(path.join(w.logos, team + '.png'), 'utf8');
  assert.deepEqual([w.read('hype-opening.mp4'), logoNow('ROW'), logoNow('EAG')], ['version one', 'row one', 'eag one'], 'still waiting');
  // The game ends and the sync finishes: both are delivered; his restore stands.
  w.now = NOW + 2 * HOUR;
  fs.writeFileSync(path.join(w.root, 'Logos', 'EAG v2.png'), 'eag two');
  await w.pass.runOnce();
  assert.deepEqual([w.read('hype-opening.mp4'), logoNow('ROW'), logoNow('EAG')], ['version one', 'row two', 'eag two']);
});

test('pass: "Keep the files as they are now" keeps a restore whose job folder is gone, switched off or unreadable when pressed', async () => {
  for (const how of ['folder gone', 'switched off']) {
    const w = world();
    w.list('BD0001', 12, [entry({ text: 'version one' })]);
    await w.pass.runOnce();
    w.list('BD0001', 13, [entry({ text: 'version two', version: 2 })]);
    await w.pass.runOnce();
    const v = (await copy.listPrevious(w.dir)).versions[0];
    const rec = rule.restoredRecord({ job: 'hype_videos', savedName: v.savedName, fileKey: v.fileKey, version: v.version, entry: { fileKey: 'EF0012', version: 2 }, nowMs: NOW });
    await w.pass.exclusive(async () => {
      await w.pass.notePending(rec);
      await copy.restore({ courierDir: w.dir, id: v.id, folder: w.hype, nowMs: NOW, hooks: ROOM });
      await w.pass.recordRestored(rec);
    });
    fs.writeFileSync(path.join(w.dir, copy.RESTORED), '{ broken');
    const s = store.loadSettings(w.dir).settings;
    if (how === 'folder gone') fs.renameSync(w.hype, w.hype + ' away');
    else { s.jobs.hype_videos.on = false; store.saveSettings(w.dir, s); }
    assert.deepEqual(await w.pass.resetRestored(), { ok: true, code: 'RESET' });
    if (how === 'folder gone') fs.renameSync(w.hype + ' away', w.hype);
    else { s.jobs.hype_videos.on = true; store.saveSettings(w.dir, s); }
    await w.pass.trigger();
    assert.deepEqual((await copy.loadRestored(w.dir)).file.records.map(x => [x.job, x.version, x.listVersion]), [['hype_videos', 1, 2]], how);
    assert.equal(w.read('hype-opening.mp4'), 'version one', how + ': his restore stands');
  }
});

test('pass: a file already right on disk while its game is on still sends its delivered report', async () => {
  const w = world();
  const e = entry({ text: 'tonight', eventKeys: ['EV0101'] });
  w.list('BD0001', 12, [e], [game('EV0101', NOW + HOUR, NOW + 3 * HOUR)]);
  await w.pass.runOnce();
  assert.equal(w.read('hype-opening.mp4'), 'tonight');
  w.writer.calls.length = 0;
  // The worker restarts during the game (its report writer forgot nothing, but the pass is asked again).
  w.now = NOW + 2 * HOUR;
  w.list('BD0001', 13, [e], [game('EV0101', NOW + HOUR, NOW + 3 * HOUR)]);
  const r = await w.pass.runOnce();
  assert.deepEqual(w.writer.kinds('delivered').map(c => [c[1].listSequence, c[1].md5]), [[13, e.md5]]);
  assert.equal(r.waiting, 0);
  // A file not yet right during the game still waits, and sends nothing.
  w.writer.calls.length = 0;
  w.list('BD0001', 14, [entry({ text: 'tonight v2', version: 2, eventKeys: ['EV0101'] })], [game('EV0101', NOW + HOUR, NOW + 3 * HOUR)]);
  const r2 = await w.pass.runOnce();
  assert.equal(r2.waiting, 1);
  assert.equal(w.writer.kinds('delivered').length, 0);
  assert.equal(w.read('hype-opening.mp4'), 'tonight');
});

test('pass: Previous is tidied inside the copy lock (the window\'s Restore changes the same index)', async () => {
  let inLock = false;
  const lock = createLock();
  const w = world({ exclusive: fn => lock(async () => { inLock = true; try { return await fn(); } finally { inLock = false; } }) });
  w.list('BD0001', 12, [entry({ text: 'version one' })]);
  const real = copy.setIndexYear, seen = [];
  copy.setIndexYear = (...a) => { seen.push(inLock); return real(...a); };
  try { await w.pass.runOnce(); } finally { copy.setIndexYear = real; }
  assert.deepEqual(seen, [true]);
});

test('pass: only the boards this machine serves are read, delivered and reported; a board dropped from setup leaves', async () => {
  const w = world({ boards: ['BD0001', 'BD0002'] });
  w.list('BD0001', 12, [entry({ text: 'hype' })]);
  w.list('BD0002', 4, [entry({ kind: 'logo', tags: [], fileKey: 'SC0007', text: 'logo', drivePath: 'Logos/ROW.png' })]);
  w.list('BD0003', 7, [entry({ kind: 'picture', tags: ['still'], fileKey: 'EF0021', text: 'still', name: 'welcome.png', drivePath: 'Event Files/w.png' })]);
  await w.pass.runOnce();
  const boardsOf = () => [...new Set(w.writer.calls.flatMap(c => c.slice(1)).filter(x => x && x.boardKey).map(x => x.boardKey))].sort();
  assert.deepEqual(boardsOf(), ['BD0001', 'BD0002'], 'nothing about BD0003');
  assert.ok(fs.existsSync(path.join(w.logos, 'ROW.png')));
  w.setup = { ...w.setup, boards: ['BD0001'] };
  w.writer.calls.length = 0;
  w.list('BD0002', 5, [entry({ kind: 'logo', tags: [], fileKey: 'SC0007', text: 'logo two', version: 2, drivePath: 'Logos/ROW2.png' })]);
  await w.pass.runOnce();
  assert.deepEqual(boardsOf(), ['BD0001']);
  assert.deepEqual(w.writer.kinds('courierHeartbeat').at(-1)[1].boards, [{ boardKey: 'BD0001', listSequence: 12 }]);
  assert.deepEqual(w.pass.lists().map(l => l.boardKey), ['BD0001']);
  assert.equal(fs.readFileSync(path.join(w.logos, 'ROW.png'), 'utf8'), 'logo', 'its new list is not delivered');
});

test('pass: refused, untaken, folder problems and Drive sync are reported by their codes, once', async () => {
  const w = world();
  const colours = entry({ kind: 'data', tags: ['colours'], fileKey: 'BD0001-COLOURS', text: '{}', drivePath: 'PiRaiders Broadcast Exchange/To Boards/BD0001/colours.json' });
  colours.button = null; colours.suggestedFileName = 'colours.json';
  const a = entry({ text: 'one', fileKey: 'EF0001', name: 'same.mp4', drivePath: 'Hype Videos/a.mp4' });
  const b = entry({ text: 'two', fileKey: 'EF0002', name: 'same.mp4', drivePath: 'Hype Videos/b.mp4' });
  b.button = { ...b.button, buttonKey: 'BB0004' };
  const still = entry({ kind: 'picture', tags: ['still'], fileKey: 'EF0021', text: 'still', name: 'welcome.png', drivePath: 'Event Files/w.png' });
  still.button = { ...still.button, buttonKey: 'BB0007' };
  w.list('BD0001', 12, [colours, a, b, still]);
  await w.pass.runOnce();
  await w.pass.runOnce();
  const failed = w.writer.kinds('deliveryFailed').map(c => [c[1].fileKey, c[1].job, c[2]]);
  assert.deepEqual(failed.slice(0, 3), [['BD0001-COLOURS', null, 'NOT_TAKEN'], ['EF0001', null, 'SEVERAL_FILES'], ['EF0002', null, 'SEVERAL_FILES']]);
  assert.ok(!fs.readdirSync(w.hype).includes('same.mp4'), 'a several-file name is never copied');
  // Game-night stills has no folder: it waits on the job problem, the heartbeat says NO_FOLDER.
  assert.equal(w.writer.kinds('courierHeartbeat').at(-1)[1].jobs[1].waitingCount, 1);
  // A job folder gone: FOLDER_MISSING, nothing written anywhere.
  fs.rmSync(w.hype, { recursive: true });
  w.list('BD0001', 13, [entry({ text: 'x', fileKey: 'EF0003', name: 'x.mp4', drivePath: 'Hype Videos/x.mp4' })]);
  await w.pass.runOnce();
  assert.deepEqual(w.writer.kinds('deliveryFailed').at(-1).slice(1).map(x => x.job || x), ['hype_videos', 'FOLDER_MISSING']);
  assert.ok(!fs.existsSync(w.hype));
  // Drive for desktop: a file not there yet waits; its place in Drive missing is FOLDER_MISSING, sent once.
  fs.mkdirSync(w.hype);
  const ghost = entry({ text: 'never synced', fileKey: 'EF0004', name: 'g.mp4', drivePath: 'Nowhere/g.mp4' });
  w.list('BD0001', 14, [ghost]);
  fs.rmSync(path.join(w.root, 'Nowhere'), { recursive: true });
  w.writer.calls.length = 0;
  await w.pass.runOnce(); await w.pass.runOnce();
  assert.deepEqual(w.writer.kinds('deliveryFailed').map(c => [c[1].fileKey, c[2]]), [['EF0004', 'FOLDER_MISSING']]);
  cleanLogs(w.log);
});

// How many bytes of Drive's files a pass reads, by file.
const reading = () => { const seen = []; return { seen, observe: { onChunk: n => { seen.push(n); } } }; };

test('pass: each file is copied as soon as it is read, the one needed soonest first; a restart rereads nothing', async () => {
  const order = [], r = reading();
  const w = world({ hooks: { observe: r.observe, copy: { ...ROOM, beforeSwap: () => { order.push('swap ' + r.seen.length); } } } });
  const file = (n, text, eventKeys, sendNow) => entry({ text, fileKey: 'EF000' + n, name: n + '.mp4', drivePath: 'Hype Videos/' + n + '.mp4', eventKeys, sendNow });
  const buttons = es => es.map((e, i) => ({ ...e, button: { ...e.button, buttonKey: 'BB000' + (i + 1) } }));
  w.list('BD0001', 12, buttons([file(1, 'no game', []), file(2, 'next week', ['EV0102']), file(3, 'tonight, a longer one', ['EV0101'])]),
    [game('EV0101', NOW + 2 * HOUR, NOW + 5 * HOUR), game('EV0102', NOW + 100 * HOUR, NOW + 103 * HOUR)]);
  await w.pass.runOnce();
  assert.deepEqual(w.writer.kinds('delivered').map(c => c[1].fileKey), ['EF0003', 'EF0002', 'EF0001']);
  assert.deepEqual(order, ['swap 1', 'swap 2', 'swap 3'], 'tonight\'s is in place before the next is read');
  assert.equal(r.seen.length, 3);
  // A new process on the same machine: both memories emptied, as a restart does.
  require('../src/machine/boardlist.js').hashCache.clear();
  require('../src/machine/copy.js').hashCache.clear();
  let reads = 0;
  const open = fs.promises.open;
  fs.promises.open = (...a) => { if (/\.mp4$/.test(String(a[0]))) reads++; return open(...a); };
  try { const again = await w.restart().runOnce(); assert.equal(again.delivered, 0); } finally { fs.promises.open = open; }
  assert.equal(reads, 0, 'neither Drive\'s nor this machine\'s videos are read again');
  assert.equal(w.writer.kinds('delivered').length, 6);
  // A changed file is noticed: its times are part of what is remembered.
  fs.writeFileSync(path.join(w.hype, '3.mp4'), 'tonight, a changed on');
  await w.restart().runOnce();
  assert.equal(w.read('3.mp4'), 'tonight, a longer one');
  cleanLogs(w.log);
});

test('pass: a list that changes while a pass works goes first; what was done is not done again', async () => {
  let w = null, swaps = 0;
  const file = (n, eventKeys) => { const e = entry({ text: 'video ' + n, fileKey: 'EF000' + n, name: n + '.mp4', drivePath: 'Hype Videos/' + n + '.mp4', eventKeys }); e.button.buttonKey = 'BB000' + n; return e; };
  w = world({ hooks: { copy: { ...ROOM, beforeSwap: () => {
    if (++swaps === 1) { w.list('BD0001', 13, [file(1, []), file(2, []), file(3, ['EV0101'])], [game('EV0101', NOW + HOUR, NOW + 3 * HOUR)]); w.pass.trigger(); }
  } } } });
  w.list('BD0001', 12, [file(1, []), file(2, [])]);
  await w.pass.trigger();
  assert.deepEqual([...new Set(w.writer.kinds('delivered').map(c => c[1].fileKey))], ['EF0001', 'EF0003', 'EF0002']);
  assert.equal(swaps, 3);
  assert.equal(w.pass.trouble(), null);
});

test('pass: a file for later in the season waits for a game to end whatever its size, and for room that leaves 20 GB; this week\'s does not', async () => {
  const core = require('../src/core/pass.js');
  const week = game('EV0101', NOW + 100 * HOUR, NOW + 103 * HOUR), later = game('EV0102', NOW + 400 * HOUR, NOW + 403 * HOUR);
  const file = (n, eventKeys, o) => { const e = entry({ text: 'video ' + n, fileKey: 'EF000' + n, name: n + '.mp4', drivePath: 'Hype Videos/' + n + '.mp4', eventKeys, ...o }); e.button.buttonKey = 'BB000' + n; return e; };
  const use = (e, windows) => [{ list: { windows }, entry: e }];
  assert.deepEqual([core.forLater(use(file(1, ['EV0101']), [week, later]), NOW), core.forLater(use(file(1, ['EV0102']), [week, later]), NOW), core.forLater(use(file(1, ['EV0101', 'EV0102']), [week, later]), NOW)], [false, true, false]);
  assert.equal(core.forLater(use(file(1, []), [week]), NOW), false, 'a file no game uses');
  assert.equal(core.forLater(use(file(1, []), Array(50).fill(week)), NOW), true, 'a full list: a game after its 50th');
  assert.equal(core.forLater([...use(file(1, ['EV0102']), [later]), ...use(file(1, ['EV0101']), [week])], NOW), false, 'another list needs it this week');
  assert.equal(core.quietUntil([{ windows: [game('EV0103', NOW - HOUR, NOW + HOUR), later] }], use(file(1, ['EV0102']), [later]), NOW), NOW + HOUR);
  let free = core.KEEP_FREE_BYTES + 5;
  const w = world({ hooks: { freeBytes: () => free } });
  w.list('BD0001', 12, [file(1, ['EV0102']), file(2, ['EV0101'])], [week, later]);
  await w.pass.runOnce();
  assert.deepEqual([fs.existsSync(path.join(w.hype, '1.mp4')), w.read('2.mp4')], [false, 'video 2']);
  assert.deepEqual([w.pass.seasonShort(), w.pass.trouble()], [{ files: 1, bytes: 7 }, null]);
  assert.equal(w.writer.kinds('deliveryFailed').length + w.writer.kinds('noSpace').length, 0, 'nothing is wrong: it waits');
  free = 1e12;
  await w.pass.runOnce();
  assert.deepEqual([w.read('1.mp4'), w.pass.seasonShort()], ['video 1', null]);
  free = 0;
  await w.pass.runOnce();
  assert.equal(w.pass.seasonShort(), null, 'already here');
  assert.deepEqual((await w.pass.oldFiles()).files, [], 'a file for a later game is never old');
  cleanLogs(w.log);
});

test('pass: big files no game needs soon wait, unread, while a game is on; Copy now and the end of the game let them go', async () => {
  const core = require('../src/core/pass.js');
  const list = (windows, over) => ({ list: { windows }, entry: { size: core.BIG_BYTES + 1, eventKeys: [], sendNow: null, ...over } });
  const on = game('EV0101', NOW - HOUR, NOW + HOUR), later = game('EV0102', NOW + 100 * HOUR, NOW + 103 * HOUR), soon = game('EV0103', NOW + 5 * HOUR, NOW + 7 * HOUR);
  const q = u => core.quietUntil([u.list], [u], NOW);
  assert.equal(q(list([on, later], { eventKeys: ['EV0102'] })), NOW + HOUR);
  assert.equal(q(list([on])), NOW + HOUR);
  assert.equal(q(list([later])), null, 'no game on');
  assert.equal(q(list([on, soon], { eventKeys: ['EV0103'] })), null, 'needed tonight');
  assert.equal(q(list([on], { size: 1000 })), null, 'small');
  assert.equal(q(list([on], { sendNow: iso(NOW - MIN) })), null, 'his Send now');
  // In a pass: a real file just over the size, made of nothing (a hole), so the test stays light.
  const r = reading(), w = world({ hooks: { observe: { ...r.observe, isPlaceholder: () => false } } });
  const text = Buffer.alloc(core.BIG_BYTES + 1);
  const big = entry({ text, fileKey: 'EF0001', name: 'big.mp4', drivePath: 'Hype Videos/big.mp4', eventKeys: ['EV0102'] });
  const small = entry({ text: 'small', fileKey: 'EF0002', name: 'small.mp4', drivePath: 'Hype Videos/small.mp4' });
  small.button = { ...small.button, buttonKey: 'BB0004' };
  w.list('BD0001', 12, [big, small], [on, later]);
  const got = await w.pass.runOnce();
  assert.deepEqual([got.delivered, got.waiting, w.pass.quietFiles()], [1, 1, 1]);
  assert.equal(r.seen.length, 1, 'only the small one was read');
  await w.pass.quietOff();
  assert.ok(fs.existsSync(path.join(w.hype, 'big.mp4')));
  assert.equal(w.pass.quietFiles(), 0);
  cleanLogs(w.log);
});

test('pass: a held file\'s next version is got ready beside it and goes in when the game ends; one no list wants is cleared', async () => {
  const w = world();
  const win = [game('EV0101', NOW - HOUR, NOW + HOUR)], v = n => entry({ text: 'version ' + n, version: n, eventKeys: ['EV0101'] });
  const next = path.join(w.hype, 'hype-opening.mp4.courier-new');
  w.now = NOW - 2 * HOUR;
  w.list('BD0001', 12, [v(1)], win);
  await w.pass.runOnce();
  w.now = NOW;
  w.list('BD0001', 13, [v(2)], win);
  let r = await w.pass.runOnce();
  assert.deepEqual([r.delivered, r.waiting], [0, 1]);
  assert.equal(w.read('hype-opening.mp4'), 'version 1');
  assert.equal(fs.readFileSync(next, 'utf8'), 'version 2');
  // A newer one replaces what was ready.
  w.list('BD0001', 14, [v(3)], win);
  await w.pass.runOnce();
  assert.equal(fs.readFileSync(next, 'utf8'), 'version 3');
  // The game ends: only the swap is left.
  const timers = [];
  const p = createPass({ dir: w.dir, log: w.log, now: () => w.now, loadSetup: () => ({ setup: w.setup, problem: null }), makeReports: () => w.writer,
    hooks: { copy: { ...ROOM, freeBytes: () => 0 } }, setTimer: fn => { timers.push(fn); return timers.length; }, clearTimer: () => {} });
  await p.start();
  assert.equal(w.read('hype-opening.mp4'), 'version 1');
  timers[2]();
  assert.equal(p.busy(), false, 'the game is still on');
  w.now = NOW + HOUR;
  timers[2]();
  assert.equal(p.busy(), true, 'a pass within a minute of the end');
  await p.trigger();
  assert.equal(w.read('hype-opening.mp4'), 'version 3', 'no room was needed: it was there already');
  assert.ok(!fs.existsSync(next));
  await p.stop();
  // Got ready, then the file leaves the list: the copy goes; a file of his own with such a name stays.
  const win2 = [game('EV0102', NOW + HOUR, NOW + 4 * HOUR)], v4 = { ...v(4), eventKeys: ['EV0102'], text: 'version 4', size: 9 };
  w.now = NOW + 2 * HOUR;
  w.list('BD0001', 15, [v4], win2);
  const q = w.restart();
  await q.runOnce();
  assert.ok(fs.existsSync(next));
  fs.writeFileSync(path.join(w.hype, 'mine.mp4.courier-new'), 'his');
  w.list('BD0001', 16, [], win2);
  await q.runOnce();
  assert.ok(!fs.existsSync(next));
  assert.ok(fs.existsSync(path.join(w.hype, 'mine.mp4.courier-new')));
  assert.equal(w.read('hype-opening.mp4'), 'version 3');
  cleanLogs(w.log);
});

test('season: files stay after their games, a year on too; the rollover only offers them, and only ticked ones go', async () => {
  const w = world();
  const file = (n, o = {}) => { const e = entry({ text: 'video ' + n, fileKey: 'EF000' + n, name: n + '.mp4', drivePath: 'Hype Videos/' + n + '.mp4', ...o }); e.button.buttonKey = 'BB000' + n; return e; };
  const all = async () => (await w.pass.oldFiles()).files.map(f => [f.savedName, f.last, !!f.replacedAtMs]);
  w.list('BD0001', 12, [file(1, { text: 'v1' }), file(2), file(3)]);
  await w.pass.runOnce();
  w.now += HOUR;
  w.list('BD0001', 13, [file(1, { text: 'v2 longer', version: 2 }), file(3)]);   // 1 replaced, 2 taken off
  await w.pass.runOnce();
  w.list('BD0001', 14, []);
  for (let i = 0; i < 12; i++) { w.now += 30 * 24 * HOUR; await w.pass.runOnce(); }
  assert.deepEqual([w.read('1.mp4'), w.read('2.mp4'), w.read('3.mp4')], ['v2 longer', 'video 2', 'video 3']);
  w.list('BD0001', 15, []);
  assert.equal((await w.pass.runOnce()).alert, undefined);
  assert.deepEqual(await all(), [['1.mp4', false, false], ['2.mp4', false, false], ['3.mp4', false, false], ['1.mp4', false, true]]);
  assert.equal(w.pass.lastSeason(), null);
  // The rollover: 3 is still wanted, 4 is new.
  w.now += HOUR;
  w.list('BD0001', 16, [file(3), file(4)], [], { schoolYear: '2027-2028' });
  assert.equal((await w.pass.runOnce()).alert, 'SEASON_OVER');
  assert.equal((await w.pass.runOnce()).alert, undefined, 'said once');
  assert.deepEqual(w.pass.lastSeason(), { files: 3, bytes: 18 });
  assert.deepEqual(await all(), [['1.mp4', true, false], ['2.mp4', true, false], ['1.mp4', true, true]]);
  assert.equal(fs.readdirSync(w.hype).length, 4, 'nothing went by itself');
  // A file of the new season beside them, then his ticks.
  w.now += HOUR;
  w.list('BD0001', 17, [file(3)], [], { schoolYear: '2027-2028' });
  await w.pass.runOnce();
  const got = (await w.pass.oldFiles()).files;
  assert.deepEqual(got.map(f => f.last), [true, true, true, false]);
  const r = await w.pass.clearOut(got.filter(f => f.last).map(f => f.id));
  assert.deepEqual([r.removed, r.bytes, r.kept, r.open], [3, 18, 0, 0]);
  assert.equal(w.pass.lastSeason(), null);
  assert.deepEqual(fs.readdirSync(w.hype).sort(), ['3.mp4', '4.mp4']);
  assert.deepEqual((await copy.listPrevious(w.dir)).versions, []);
  cleanLogs(w.log);
});

test('stay: a file he marked in the Scheduler is never offered, a kept version too, and a mark is never lost to a missing or broken file', async () => {
  const w = world(), at = path.join(w.root, 'PiRaiders Broadcast Exchange', 'To Boards', 'BD0001', 'stay.json');
  const file = (n, o = {}) => { const e = entry({ text: 'video ' + n, fileKey: 'EF000' + n, name: n + '.mp4', drivePath: 'Hype Videos/' + n + '.mp4', ...o }); e.button.buttonKey = 'BB000' + n; return e; };
  const mark = (staySequence, texts, more = {}) => fs.writeFileSync(at, JSON.stringify({ contractVersion: 'piraiders-stay/1', boardKey: 'BD0001', staySequence, files: texts.map(t => ({ md5: md5(Buffer.from(t)) })), ...more }));
  const look = async () => { await w.pass.runOnce(); const g = await w.pass.oldFiles(); return [g.code, g.files.map(f => f.savedName), g.stay]; };
  w.list('BD0001', 12, [file(1, { text: 'v1' }), file(2), file(3)]);
  await w.pass.runOnce();
  w.list('BD0001', 13, [file(1, { text: 'v2 longer', version: 2 })]);
  await w.pass.runOnce();
  w.list('BD0001', 14, [], [], { schoolYear: '2027-2028' });
  assert.deepEqual(await look(), [null, ['1.mp4', '2.mp4', '3.mp4', '1.mp4'], 0], 'an older Scheduler writes no marks');
  const before = (await w.pass.oldFiles()).files;
  fs.writeFileSync(at, '{');
  assert.deepEqual(await look(), ['MARKS', [], 0], 'marks that were never read: nothing is offered');
  mark(2, ['v1', 'video 2']);
  assert.deepEqual(await look(), [null, ['1.mp4', '3.mp4'], 2]);
  assert.deepEqual(w.pass.lastSeason(), { files: 2, bytes: 16 });
  const r = await w.pass.clearOut(before.map(f => f.id));
  assert.deepEqual([r.removed, r.kept], [2, 2], 'ticked on an old screen: the marked ones stay');
  assert.equal(w.read('2.mp4'), 'video 2');
  for (const broken of [() => mark(1, []), () => mark(3, [], { boardKey: 'BD0002' }), () => mark(3, [], { extra: 1 }), () => fs.writeFileSync(at, 'x'), () => fs.unlinkSync(at)]) { broken(); assert.deepEqual(await look(), [null, [], 2]); }
  w.pass = w.restart();
  assert.deepEqual(await look(), [null, [], 2], 'kept over a restart');
  mark(4, []);
  assert.deepEqual(await look(), [null, ['2.mp4', '1.mp4'], 0], 'the marks taken off');
  cleanLogs(w.log);
});

test('stay: marks count only once settled: a locked file, Drive away, a damaged copy or a look still running never reads as none', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-stay-')), root = path.join(dir, 'drive'), B = 'BD0001', { createStays } = require('../src/machine/stay.js');
  const at = path.join(root, 'PiRaiders Broadcast Exchange', 'To Boards', B), kept = path.join(dir, 'Stay', B + '.json');
  const put = (n, texts) => fs.writeFileSync(path.join(at, 'stay.json'), JSON.stringify({ contractVersion: 'piraiders-stay/1', boardKey: B, staySequence: n, files: texts.map(t => ({ md5: md5(Buffer.from(t)) })) }));
  fs.mkdirSync(at, { recursive: true }); fs.writeFileSync(path.join(at, 'list.json'), '{}');
  const { safeReadFile } = require('../vendor/engine/exchange-safe-read.cjs');
  let read = safeReadFile; const make = () => createStays({ dir, read: o => read(o) }), n = s => { const m = s.marks([B]); return m && m.size; }, look = s => s.look({ root, boards: [B] });
  const locked = async () => { throw Error('INPUT_UNAVAILABLE'); };
  try {
    let s = make(); assert.equal(n(s), null, 'before the first look'); await look(s); assert.equal(n(s), 0, 'no file there');
    put(1, ['a']); read = locked; await look(s); assert.equal(n(s), null, 'a file there that is locked');
    fs.renameSync(root, root + '-gone'); await look(s); assert.equal(n(s), null, 'Drive away settles nothing'); fs.renameSync(root + '-gone', root);
    let go; read = async o => { await new Promise(r => { go = r; }); return safeReadFile(o); };
    s = make(); const p = look(s); while (!go) await new Promise(r => setImmediate(r)); assert.equal(n(s), null, 'the look is still running'); go(); await p; assert.equal(n(s), 1);
    read = safeReadFile; put(2, ['a', 'b']); fs.rmSync(path.join(dir, 'Stay'), { recursive: true }); fs.writeFileSync(path.join(dir, 'Stay'), '');
    await look(s); assert.equal(n(s), 2, 'a copy that can’t be saved: the new mark counts');
    fs.unlinkSync(path.join(dir, 'Stay')); await look(s); assert.ok(fs.existsSync(kept), 'saved at the next pass');
    fs.writeFileSync(kept, '{'); fs.unlinkSync(path.join(at, 'stay.json')); s = make(); await look(s); assert.equal(n(s), null, 'a damaged copy, and none on Drive');
    put(3, ['a']); await look(s); assert.equal(n(s), 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('season: a machine that updates over a rollover knows last season from the year its Previous index kept', async () => {
  const w = world();
  w.list('BD0001', 12, [entry({ text: 'v1' })]);
  await w.pass.runOnce();
  w.list('BD0001', 13, [entry({ text: 'v2', version: 2 })]);
  await w.pass.runOnce();
  fs.unlinkSync(path.join(w.dir, 'season.json'));
  const od = path.join(w.dir, 'ondisk.json'), v = JSON.parse(fs.readFileSync(od, 'utf8'));
  for (const r of v.records) delete r.year;
  fs.writeFileSync(od, JSON.stringify(v));
  w.now += HOUR;
  w.list('BD0001', 14, [], [], { schoolYear: '2027-2028' });
  await w.pass.runOnce();
  assert.deepEqual((await w.pass.oldFiles()).files.map(f => f.last), [true, true]);
  fs.writeFileSync(path.join(w.dir, 'season.json'), '{"seasonVersion":1}');
  await w.pass.runOnce();
  assert.deepEqual((await w.pass.oldFiles()).files.map(f => f.last), [false, false], 'a damaged record says nothing is from last season');
  assert.equal(w.read('hype-opening.mp4'), 'v2');
});

test('clear out: only the courier\'s own old deliveries are offered, and only the ticked ones go', async () => {
  let open = false;
  const w = world({ hooks: { copy: { ...ROOM, fileInUse: () => open } } });
  const file = (n, eventKeys = []) => { const e = entry({ text: 'video ' + n + 'x'.repeat(n), fileKey: 'EF000' + n, name: n + '.mp4', drivePath: 'Hype Videos/' + n + '.mp4', eventKeys }); e.button.buttonKey = 'BB000' + n; return e; };
  w.list('BD0001', 12, [1, 2, 3, 4, 5].map(n => file(n)));
  await w.pass.runOnce();
  fs.writeFileSync(path.join(w.hype, 'mine.mp4'), 'he put this here');
  fs.writeFileSync(path.join(w.hype, '3.mp4'), 'he changed this one');
  assert.deepEqual((await w.pass.oldFiles()).files, [], 'all still listed');
  w.list('BD0001', 13, [file(5)]);
  await w.pass.runOnce();
  let got = await w.pass.oldFiles();
  assert.deepEqual([got.code, got.files.map(f => f.savedName)], [null, ['4.mp4', '2.mp4', '1.mp4']], 'not his, not the changed one, not the listed one');
  const id = n => got.files.find(f => f.savedName === n + '.mp4').id;
  // Nothing goes without its tick, while it is open, or with an id that isn't offered.
  open = true;
  assert.deepEqual(await w.pass.clearOut([id(4)]), { code: null, removed: 0, bytes: 0, open: 1, kept: 0 });
  open = false;
  assert.deepEqual(await w.pass.clearOut(['0'.repeat(24)]), { code: null, removed: 0, bytes: 0, open: 0, kept: 1 });
  // One comes back on the list, and one is changed, after he looked.
  w.list('BD0001', 14, [file(5), file(2)]);
  await w.pass.runOnce();
  fs.writeFileSync(path.join(w.hype, '1.mp4'), 'changed since');
  const r = await w.pass.clearOut([id(4), id(2), id(1)]);
  assert.deepEqual([r.removed, r.kept], [1, 2]);
  assert.deepEqual(fs.readdirSync(w.hype).sort(), ['1.mp4', '2.mp4', '3.mp4', '5.mp4', 'mine.mp4']);
  assert.deepEqual((await w.pass.oldFiles()).files, []);
  // A list again: copied again.
  w.list('BD0001', 15, [file(4)]);
  await w.pass.runOnce();
  assert.ok(fs.existsSync(path.join(w.hype, '4.mp4')));
  cleanLogs(w.log);
});

test('clear out: nothing is offered in a game, without every list read lately, or for a restored file', async () => {
  const w = world({ boards: ['BD0001', 'BD0002'] });
  w.list('BD0001', 12, [entry({ text: 'v1' })]);
  await w.pass.runOnce();
  w.list('BD0001', 13, []);
  await w.pass.runOnce();
  assert.equal((await w.pass.oldFiles()).code, 'LISTS_OLD', 'the other list never came');
  w.list('BD0002', 12, [], [game('EV0101', NOW + HOUR, NOW + 3 * HOUR)]);
  await w.pass.runOnce();
  const got = await w.pass.oldFiles();
  assert.equal(got.files.length, 1);
  w.now = NOW + 2 * HOUR;
  assert.equal((await w.pass.oldFiles()).code, 'GAME_ON');
  assert.deepEqual(await w.pass.clearOut([got.files[0].id]), { code: 'GAME_ON', removed: 0, bytes: 0, open: 0, kept: 1 });
  w.now = NOW + 30 * HOUR;
  assert.equal((await w.pass.oldFiles()).code, 'LISTS_OLD', 'not read for a day');
  w.now = NOW;
  await w.pass.recordRestored({ job: 'hype_videos', savedName: 'hype-opening.mp4', fileKey: 'EF0012', version: 1, listVersion: null, restoredAtMs: NOW });
  assert.deepEqual((await w.pass.oldFiles()).files, []);
  assert.equal(w.read('hype-opening.mp4'), 'v1');
});

test('pass: trouble says why files are not arriving, and ends when they do', async () => {
  const w = world();
  const e = entry({ text: 'one', fileKey: 'EF0001', name: 'a.mp4', drivePath: 'Hype Videos/a.mp4' });
  w.list('BD0001', 12, [e]);
  assert.equal(w.pass.checkedAtMs(), null);
  await w.pass.runOnce();
  assert.equal(w.pass.trouble(), null);
  assert.equal(w.pass.checkedAtMs(), w.now);
  // Google Drive goes away: said at once on the dot, one pop-up when it lasts, and no failure for each file.
  const away = w.root + '-away', checked = w.now;
  fs.renameSync(w.root, away);
  w.writer.calls.length = 0;
  w.now += 60e3;
  assert.equal((await w.pass.runOnce()).alert, undefined);
  assert.equal(w.pass.trouble().code, 'DRIVE_GONE');
  assert.equal(w.pass.checkedAtMs(), checked, 'a look without Drive is no check');
  w.now += 10 * 60e3;
  assert.equal((await w.pass.runOnce()).alert, 'DRIVE_GONE');
  w.now += 10 * 60e3;
  assert.equal((await w.pass.runOnce()).alert, undefined, 'once');
  assert.equal(w.writer.kinds('deliveryFailed').length, 0);
  fs.renameSync(away, w.root);
  await w.pass.runOnce();
  assert.equal(w.pass.trouble(), null);
  // The file's folder in Drive is gone: his window says Drive's, the report keeps its closed code.
  w.list('BD0001', 13, [entry({ text: 'x', fileKey: 'EF0004', name: 'g.mp4', drivePath: 'Nowhere/g.mp4' })]);
  fs.rmSync(path.join(w.root, 'Nowhere'), { recursive: true });
  const r = await w.pass.runOnce();
  assert.deepEqual(w.pass.trouble(), { code: 'DRIVE_FOLDER_MISSING', job: 'hype_videos', count: 1 });
  assert.match(JSON.stringify(r.news), /DRIVE_FOLDER_MISSING/);
  assert.equal(w.writer.kinds('deliveryFailed').at(-1)[2], 'FOLDER_MISSING');
  cleanLogs(w.log);
});

test('pass: a full disk is trouble at once, an open file or an unread list only when it lasts', () => {
  const core = require('../src/core/pass.js'), MIN = 60e3;
  const f = code => ({ job: 'hype_videos', fileKey: 'EF0001', version: 2, code });
  assert.equal(core.troubleNow({ fails: [f('NO_SPACE')], nowMs: 0 }).trouble.code, 'NO_SPACE');
  let r = core.troubleNow({ fails: [f('FILE_IN_USE')], badLists: ['BD0001'], nowMs: 0 });
  assert.equal(r.trouble, null);
  r = core.troubleNow({ fails: [f('FILE_IN_USE')], badLists: ['BD0001'], since: r.since, nowMs: 15 * MIN });
  assert.deepEqual(r.trouble, { code: 'LIST_UNREAD', job: null, count: 2 });
  r = core.troubleNow({ since: r.since, nowMs: 16 * MIN });
  assert.deepEqual([r.trouble, r.since], [null, {}]);
  assert.equal(core.troubleNow({ fails: [f('FOLDER_MISSING')], nowMs: 0 }).trouble, null, 'the job check says it');
});

test('pass: no space is reported per job with everything waiting (D4), and cleared when the room comes back', async () => {
  let free = 10;
  const w = world({ hooks: { copy: { ...ROOM, freeBytes: () => free } } });
  const one = entry({ text: 'a'.repeat(100), fileKey: 'EF0001', name: 'a.mp4', drivePath: 'Hype Videos/a.mp4' });
  const two = entry({ text: 'b'.repeat(200), fileKey: 'EF0002', name: 'b.mp4', drivePath: 'Hype Videos/b.mp4' });
  two.button = { ...two.button, buttonKey: 'BB0004' };
  w.list('BD0001', 12, [one, two]);
  await w.pass.runOnce();
  const ns = w.writer.kinds('noSpace').map(c => c[1]);
  assert.equal(ns.length, 1);
  assert.equal(ns[0].job, 'hype_videos');
  assert.ok(ns[0].neededBytes >= 300 && ns[0].freeBytes === 10, JSON.stringify(ns[0]));
  assert.equal(fs.readdirSync(w.hype).filter(n => !n.startsWith('.')).length, 0, 'nothing copied');
  free = 1e12;
  await w.pass.runOnce();
  assert.deepEqual(w.writer.kinds('noSpaceCleared').map(c => c[1]), ['hype_videos']);
  assert.equal(fs.readFileSync(path.join(w.hype, 'b.mp4'), 'utf8'), two.text);
});

test('pass: one pass at a time; asked again while it runs, one more follows; a failing pass is logged and the next runs', async () => {
  const w = world();
  w.list('BD0001', 12, [entry({ text: 'v1' })]);
  let runs = 0, fail = true;
  const real = w.pass.runOnce;
  const log = memLog();
  const p = createPass({ dir: w.dir, log, loadSetup: () => { runs++; if (fail) { fail = false; throw new Error('boom'); } return { setup: null, problem: null }; } });
  const a = p.trigger(), b = p.trigger(), c = p.trigger();
  assert.equal(a, b); assert.equal(b, c);
  await a;
  assert.equal(runs, 2, 'the pass and one more');
  assert.deepEqual(log.codes(), ['PASS_FAILED', 'WHY_ERROR', 'AT_PASS'], 'and why: never the message, which could hold a name');
  assert.equal(typeof real, 'function');
});

test('pass: nothing is read or copied before setup, and a settings file that does not read copies nothing', async () => {
  const w = world();
  w.list('BD0001', 12, [entry({ text: 'v1' })]);
  const none = createPass({ dir: w.dir, log: memLog(), loadSetup: () => ({ setup: null, problem: null }), makeReports: () => { throw new Error('no'); } });
  assert.deepEqual(await none.runOnce(), { ran: false });
  fs.writeFileSync(path.join(w.dir, 'settings.json'), '{ broken');
  const r = await w.pass.runOnce();
  assert.equal(r.delivered, 0);
  assert.ok(!fs.existsSync(path.join(w.hype, 'hype-opening.mp4')));
  assert.equal(w.writer.kinds('deliveryFailed').length, 0, 'never "not taken" because the settings did not read');
  assert.ok(w.log.codes().includes('PASS_NO_SETTINGS'));
});

test('pass: a served board\'s list that changes is noticed by its size or time', async () => {
  const w = world();
  w.list('BD0001', 12, [entry({ text: 'v1' })]);
  assert.equal(await w.pass.listsChanged(), false, 'the first look only remembers');
  assert.equal(await w.pass.listsChanged(), false);
  w.list('BD0001', 13, [entry({ text: 'version two', version: 2 })]);
  assert.equal(await w.pass.listsChanged(), true);
});

test('pass (C-040): the same setup keeps delivering and reporting after the exchange moves into AppData', async () => {
  const w = world();
  w.list('BD0001', 12, [entry({ text: 'v1' })]);
  assert.equal((await w.pass.runOnce()).delivered, 1);
  assert.equal(await w.pass.listsChanged(), false);
  fs.mkdirSync(path.join(w.root, 'AppData'));
  fs.renameSync(path.join(w.root, 'PiRaiders Broadcast Exchange'), path.join(w.root, 'AppData', 'PiRaiders Broadcast Exchange'));
  const doc = JSON.parse(fs.readFileSync(path.join(w.root, 'AppData', 'PiRaiders Broadcast Exchange', 'To Boards', 'BD0001', 'list.json'), 'utf8'));
  const next = entry({ text: 'version two', version: 2 });
  fs.writeFileSync(path.join(w.root, ...next.drivePath.split('/')), next.text);
  const { text, ...e } = next;
  fs.writeFileSync(path.join(w.root, 'AppData', 'PiRaiders Broadcast Exchange', 'To Boards', 'BD0001', 'list.json'), JSON.stringify({ ...doc, listSequence: 13, files: [e] }));
  assert.equal(await w.pass.listsChanged(), true);
  assert.equal((await w.pass.runOnce()).delivered, 1);
  assert.equal(w.read('hype-opening.mp4'), text);
  assert.equal(w.leaf, path.join(w.root, 'AppData', 'PiRaiders Broadcast Exchange', 'From Engine', LEAF));
  assert.deepEqual(w.writer.kinds('courierHeartbeat').at(-1)[1].boards, [{ boardKey: 'BD0001', listSequence: 13 }]);
});

test('pass: start runs a pass and sets the 10-minute and list-change timers; stop clears them', async () => {
  const w = world();
  w.list('BD0001', 12, [entry({ text: 'v1' })]);
  const set = [], cleared = [];
  const done = [];
  const p = createPass({ dir: w.dir, log: memLog(), now: () => NOW, loadSetup: () => ({ setup: w.setup, problem: null }), makeReports: () => fakeWriter(),
    hooks: { copy: ROOM }, onDone: r => done.push(r), setTimer: (fn, ms) => { set.push(ms); return ms; }, clearTimer: t => cleared.push(t) });
  await p.start();
  assert.deepEqual(set, [10 * MIN, MIN, MIN]);
  assert.equal(done[0].delivered, 1, 'the tray redraws after the pass');
  await p.stop();
  assert.deepEqual(cleared.sort(), [MIN, MIN, 10 * MIN].sort());
});

test('setup: setup.json is checked whole; the leaf is From Engine/<installationId>', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courier-setup-'));
  assert.deepEqual(setupStore.loadSetup(dir), { setup: null, problem: null });
  const good = { setupVersion: 1, root: dir, boards: ['BD0001'], installationId: LEAF };
  setupStore.saveSetup(dir, good);
  assert.deepEqual(setupStore.loadSetup(dir).setup, good);
  assert.equal(setupStore.leafOf(good), path.join(dir, 'PiRaiders Broadcast Exchange', 'From Engine', LEAF));
  assert.equal(setupStore.leafOf({ ...good, installationId: null }), null);
  for (const bad of [{ ...good, boards: ['BD0001', 'BD0001'] }, { ...good, boards: ['../x'] }, { ...good, root: 'relative' }, { ...good, installationId: 'x' },
    { ...good, extra: 1 }, { ...good, boards: Array.from({ length: 9 }, (_, i) => 'BD000' + i) }]) assert.equal(setupStore.checkSetup(bad), null, JSON.stringify(bad));
  assert.equal(setupStore.checkSetup({ ...good, root: '\\\\server\\share' }, 'win32'), null, 'a network root');
  fs.writeFileSync(path.join(dir, 'setup.json'), '{');
  assert.deepEqual(setupStore.loadSetup(dir), { setup: null, problem: 'SETUP_UNREADABLE' });
});

test('pass decisions: the order of the checks', () => {
  const e = { version: 2, eventKeys: [], sendNow: null };
  assert.deepEqual(decide.beforeRead({ refused: true, job: 'logos', jobState: 'ok' }, e), { action: 'fail', code: 'SEVERAL_FILES', job: null });
  assert.deepEqual(decide.beforeRead({ refused: false, job: null }, e), { action: 'fail', code: 'NOT_TAKEN', job: null });
  assert.deepEqual(decide.beforeRead({ job: 'logos', jobState: 'NO_FOLDER' }, e), { action: 'wait' });
  assert.deepEqual(decide.beforeRead({ job: 'logos', jobState: 'FOLDER_NOT_WRITABLE' }, e), { action: 'fail', code: 'FOLDER_NOT_WRITABLE', job: 'logos' });
  assert.deepEqual(decide.beforeRead({ job: 'logos', jobState: 'ok', restored: { listVersion: 2, version: 1 } }, e), { action: 'keep_restored' });
  assert.deepEqual(decide.beforeRead({ job: 'logos', jobState: 'ok', restored: { listVersion: 1, version: 1 } }, e), { action: 'read' });
  assert.deepEqual(decide.afterRead({ status: 'failed', code: 'SYNC_TIMEOUT', send: false }, { windows: [] }, e, NOW), { action: 'fail', code: 'SYNC_TIMEOUT', send: false });
  assert.deepEqual(decide.noSpaceTotals([{ job: 'logos', neededBytes: 5, freeBytes: 3 }, { job: 'logos', neededBytes: 7, freeBytes: 2 }]), { logos: { neededBytes: 12, freeBytes: 2 } });
  assert.equal(decide.listLogCode('STALE'), 'LIST_STALE');
  assert.equal(decide.listLogCode('LIST_CONFLICT'), 'LIST_CONFLICT');
});

test('ondisk: a record answers only for the file whose md5 it holds', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courier-ondisk-'));
  await ondisk.recordOnDisk(dir, { job: 'logos', savedName: 'ROW.png', fileKey: 'SC0007', version: 4, md5: md5('x') });
  const f = await ondisk.loadOnDisk(dir);
  assert.equal(ondisk.onDiskFor(f, 'logos', 'row.PNG', md5('x')).version, 4);
  assert.equal(ondisk.onDiskFor(f, 'logos', 'ROW.png', md5('y')), null);
  fs.writeFileSync(path.join(dir, ondisk.FILE), 'not json');
  assert.deepEqual((await ondisk.loadOnDisk(dir)).records, []);
});

test('lock: one at a time, in order, and a failure does not stop the next', async () => {
  const lock = createLock(), order = [];
  const a = lock(async () => { await new Promise(r => setTimeout(r, 20)); order.push('a'); });
  const b = lock(() => { order.push('b'); throw new Error('x'); });
  const c = lock(() => order.push('c'));
  await a; await assert.rejects(b); await c;
  assert.deepEqual(order, ['a', 'b', 'c']);
});

test('pass: the real report writer writes what the pass sends, read back applied, no path or free text', async () => {
  const ref = require('./helpers/contract_reference');
  const { dpapiKeyStore } = require('../src/machine/keystore.js');
  const { createReports, STATE_DIR } = require('../src/machine/reports.js');
  const ctxPath = path.join(ref.CONTRACT, 'fixtures', 'reports', 'context.json');
  const ctx = JSON.parse(fs.readFileSync(ctxPath, 'utf8'));
  const SECRET = Buffer.from(ctx.keys.secretHex, 'hex');
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, value = 0, code = '';
  for (const byte of SECRET) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { code += A[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits) code += A[(value << (5 - bits)) & 31];
  const run = (mode, b64) => Promise.resolve(Buffer.from(b64, 'base64').reverse().toString('base64'));
  let writer;
  const w = world({ writer: null });
  w.pass = createPass({ dir: w.dir, log: w.log, now: () => NOW, loadSetup: () => ({ setup: w.setup, problem: null }), hooks: { copy: ROOM, freeBytes: () => 5e9 },
    makeReports: leaf => {
      w.leaf = leaf;
      fs.mkdirSync(leaf, { recursive: true });
      writer = createReports({ leaf, dir: w.dir, version: '0.1.0', trusted: { nowMs: () => NOW, offsetMinutes: () => -360,
        setTimeout: () => null, clearTimeout: () => {}, keyStore: dpapiKeyStore({ dir: path.join(w.dir, STATE_DIR), run, randomUUID: () => crypto.randomUUID() }) } });
      return writer;
    } });
  const e = entry({ text: 'opening hype' });
  const doc = w.list('BD0001', 12, [e, entry({ kind: 'data', tags: ['colours'], fileKey: 'BD0001-COLOURS', text: '{}', name: 'c.json', drivePath: 'c.json' })]);
  await w.pass.runOnce();                                  // the writer exists after the first pass
  assert.equal((await writer.pair({ keyId: ctx.keys.current, code })).ok, true);
  w.list('BD0001', 13, [{ ...e, version: 2 }]);
  fs.writeFileSync(path.join(w.root, ...e.drivePath.split('/')), e.text);
  await w.pass.runOnce();
  await writer.idle();
  const reports = path.join(w.leaf, 'reports'), names = fs.readdirSync(reports).sort();
  assert.ok(names.length >= 2, names.join());
  const c2 = { ...ctx, installations: { [LEAF]: { kind: 'courier', boards: ['BD0001'] } }, published: { BD0001: { 12: doc.files, 13: [{ ...doc.files[0], version: 2 }] } } };
  const valid = ref.makeValidator(ref.loadSchemas());
  for (const n of names) {
    assert.equal(ref.readReport11(valid, fs.readFileSync(path.join(reports, n)), LEAF, n, c2), 'applied', n);
    const text = fs.readFileSync(path.join(reports, n), 'utf8');
    assert.ok(!/Marker|drive|hype-opening|courier-pass/i.test(text), n);
  }
  // C-025: the board's button check went as version 3, keys and counts only.
  const v3 = names.map(n => JSON.parse(fs.readFileSync(path.join(reports, n), 'utf8'))).filter(m => m.contractVersion === 'piraiders-engine-report/3');
  assert.equal(v3.length, 1, 'one check: the same one again within the day is not written');
  assert.deepEqual(v3[0].buttonCheck, { boardKey: 'BD0001', buttonCount: 1, missingCount: 0, uncheckedCount: 0, missing: [] });
  cleanLogs(w.log);
});

function req(port, method, p, { origin, type, body } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Host: `127.0.0.1:${port}` };
    if (origin) headers.Origin = origin;
    if (type) headers['Content-Type'] = type;
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers }, res => {
      let t = '';
      res.setEncoding('utf8');
      res.on('data', d => { t += d; });
      res.on('end', () => { let j = null; try { j = JSON.parse(t); } catch { /* html */ } resolve({ status: res.statusCode, json: j }); });
    });
    r.on('error', reject);
    r.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

// --- C-021: Pause until tomorrow and Recent deliveries ---

test('pass: paused until tomorrow, nothing is copied and the heartbeat says paused; at 5 am, or resumed, it carries on', async () => {
  const pauseStore = require('../src/machine/pause.js');
  const w = world();
  w.list('BD0001', 12, [entry({ text: 'version one' })]);
  await w.pass.runOnce();
  w.list('BD0001', 13, [entry({ text: 'version two', version: 2, sendNow: iso(NOW - MIN) })]);
  pauseStore.savePause(w.dir, NOW + HOUR);
  const before = fs.readdirSync(w.hype).sort();
  const r = await w.pass.runOnce();
  assert.equal(r.paused, true);
  assert.equal(r.delivered, 0);
  assert.equal(r.waiting, 1);
  assert.deepEqual(r.news, []);
  assert.equal(w.read('hype-opening.mp4'), 'version one', 'not even Send now copies while he paused it');
  assert.deepEqual(fs.readdirSync(w.hype).sort(), before, 'no temp file either');
  const hb = w.writer.kinds('courierHeartbeat').at(-1)[1];
  assert.equal(hb.paused, true);
  assert.equal(hb.jobs[0].waitingCount, 1);
  // The pause ends by itself at its hour.
  w.now = NOW + HOUR;
  const after = await w.pass.runOnce();
  assert.equal(after.paused, false);
  assert.equal(w.read('hype-opening.mp4'), 'version two');
  assert.equal(w.writer.kinds('courierHeartbeat').at(-1)[1].paused, false);
  // A pause file that does not read is logged once and not obeyed.
  fs.writeFileSync(path.join(w.dir, pauseStore.FILE), 'nope');
  await w.pass.runOnce(); await w.pass.runOnce();
  assert.equal(w.log.codes().filter(c => c === 'PAUSE_UNREADABLE').length, 1);
  cleanLogs(w.log);
});

test('pass: each real copy and each new failure goes to Recent deliveries (kept across a restart), names never in the log', async () => {
  let inUse = false;
  const w = world({ hooks: { copy: { ...ROOM, fileInUse: () => inUse } } });
  w.list('BD0001', 12, [entry({ text: 'version one' })]);
  const one = await w.pass.runOnce();
  assert.deepEqual(one.news.map(n => [n.ok, n.savedName]), [[true, 'hype-opening.mp4']]);
  assert.equal(w.pass.lastDeliveryMs(), NOW);
  assert.deepEqual((await w.pass.runOnce()).news, [], 'already there: nothing new');
  inUse = true;
  w.list('BD0001', 13, [entry({ text: 'version two', version: 2 })]);
  w.now = NOW + 10 * MIN;
  assert.deepEqual((await w.pass.runOnce()).news.map(n => [n.ok, n.code, n.version]), [[false, 'FILE_IN_USE', 2]]);
  w.pass = w.restart();
  w.now = NOW + 20 * MIN;
  assert.deepEqual((await w.pass.runOnce()).news, [], 'the same failure after a restart is not told again');
  inUse = false;
  w.now = NOW + 30 * MIN;
  assert.deepEqual((await w.pass.runOnce()).news.map(n => [n.ok, n.version]), [[true, 2]]);
  assert.equal(w.pass.lastDeliveryMs(), NOW + 30 * MIN);
  const kept = await w.pass.recent();
  assert.deepEqual(kept.items.map(i => [i.ok, i.code, i.atMs]), [[true, 'DELIVERED', NOW + 30 * MIN], [false, 'FILE_IN_USE', NOW + 10 * MIN], [true, 'DELIVERED', NOW]]);
  // Untaken and several-file refusals are not his on this machine.
  const colours = entry({ kind: 'data', tags: ['colours'], fileKey: 'BD0001-COLOURS', text: '{}', drivePath: 'PiRaiders Broadcast Exchange/To Boards/BD0001/colours.json' });
  colours.button = null; colours.suggestedFileName = 'colours.json';
  w.list('BD0001', 14, [colours, entry({ text: 'version two', version: 2 })]);
  assert.deepEqual((await w.pass.runOnce()).news, []);
  cleanLogs(w.log);
  for (const l of w.log.lines) assert.ok(!/opening|Opening/.test(l), l);
});

test('pass: Pause pressed while a pass is copying stops it before the next file (checked again before each copy)', async () => {
  const pauseStore = require('../src/machine/pause.js');
  // His press lands while the first file is being swapped in.
  const w = world({ hooks: { copy: { ...ROOM, beforeSwap: () => { pauseStore.savePause(w.dir, w.now + HOUR); } } } });
  const a = entry({ text: 'first file', fileKey: 'EF0001', name: 'a.mp4', drivePath: 'Hype Videos/a.mp4' });
  const b = entry({ text: 'second file', fileKey: 'EF0002', name: 'b.mp4', drivePath: 'Hype Videos/b.mp4' });
  b.button = { ...b.button, buttonKey: 'BB0004' };
  w.list('BD0001', 12, [a, b]);
  const r = await w.pass.runOnce();
  assert.equal(r.paused, false, 'not paused when the pass began');
  assert.equal(w.read('a.mp4'), 'first file', 'the copy already under way finishes');
  assert.ok(!fs.existsSync(path.join(w.hype, 'b.mp4')), 'the next file waits for the pause');
  assert.equal(r.delivered, 1);
  assert.equal(r.waiting, 1);
});

test('season: a paused machine learns of a rollover only once it is resumed, and clears nothing either way', async () => {
  const pauseStore = require('../src/machine/pause.js');
  const seasonFile = require('../src/machine/season.js').FILE;
  const w = world();
  const saved = () => { try { return fs.readFileSync(path.join(w.dir, seasonFile), 'utf8'); } catch { return null; } };
  w.list('BD0001', 12, [entry({ text: 'version one' })]);
  await w.pass.runOnce();
  w.list('BD0001', 13, [entry({ text: 'version two', version: 2 })]);
  await w.pass.runOnce();
  const before = saved();
  assert.notEqual(before, null);
  w.list('BD0001', 14, [], [], { schoolYear: '2027-2028' });
  pauseStore.savePause(w.dir, w.now + HOUR);
  await w.pass.runOnce();
  assert.equal(saved(), before, 'paused: nothing written');
  pauseStore.clearPause(w.dir);
  await w.pass.runOnce();
  assert.match(saved(), /2027-2028/);
  assert.equal((await copy.listPrevious(w.dir)).versions.length, 1, 'the replaced version is still there');
});

test('pass (C-028): a list naming "<name>.courier-new" or ".courier-old" beside "<name>" copies nothing under that name and deletes nothing', async () => {
  for (const suffix of ['.courier-new', '.courier-old', '.Courier-NEW']) {
    const w = world();
    const odd = 'hype-opening.mp4' + suffix;
    const a = { ...entry({ text: 'the odd one', fileKey: 'EF0020', name: odd, drivePath: 'Hype Videos/odd.mp4' }), button: { buttonKey: 'BB0020', buttonName: 'Odd', fileName: odd } };
    const b = entry({ text: 'the real one' });
    w.list('BD0001', 12, [a, b]);
    const r = await w.pass.runOnce();
    assert.deepEqual([r.delivered, r.failed], [1, 1], suffix);
    assert.deepEqual(fs.readdirSync(w.hype), ['hype-opening.mp4'], suffix);
    assert.equal(w.read('hype-opening.mp4'), 'the real one');
    assert.deepEqual(w.writer.kinds('deliveryFailed').map(c => [c[1].fileKey, c[1].job, c[2]]), [['EF0020', 'hype_videos', 'BAD_NAME']], suffix);
    assert.deepEqual((await copy.listPrevious(w.dir)).versions, [], suffix);
    // A file of such a name already in the job folder (put there by hand) and named by the list is left exactly as it
    // is. (Only recover() for a listed "<name>" may delete "<name>.courier-new": its own unfinished copy.)
    const odd2 = 'hype-closing.mp4' + suffix;
    fs.writeFileSync(path.join(w.hype, odd2), 'his own');
    w.list('BD0001', 13, [{ ...a, version: 2, button: { ...a.button, fileName: odd2 } }, entry({ text: 'the real one, again', version: 2 })]);
    await w.pass.runOnce();
    assert.equal(fs.readFileSync(path.join(w.hype, odd2), 'utf8'), 'his own', suffix);
    assert.deepEqual(fs.readdirSync(w.hype).sort(), [odd2, 'hype-opening.mp4'].sort(), suffix);
    assert.equal(w.read('hype-opening.mp4'), 'the real one, again');
    assert.deepEqual((await copy.listPrevious(w.dir)).versions.map(v => v.savedName), ['hype-opening.mp4'], suffix);
    cleanLogs(w.log);
  }
});

test('pass: a list that cannot be saved is obeyed all the same, but does not count as read until it is', async () => {
  const w = world(), lists = path.join(w.dir, 'Lists');
  w.list('BD0001', 1, [entry({ text: 'one' })]);
  fs.writeFileSync(lists, 'in the way');                    // the folder can't be made
  await w.pass.runOnce();
  assert.equal(w.read('hype-opening.mp4'), 'one');
  assert.deepEqual(w.pass.forUpdate().readAtMs, {});
  await w.pass.runOnce();
  assert.equal(w.log.codes().filter(c => c === 'LIST_SAVE_FAILED').length, 1);
  fs.unlinkSync(lists);
  await w.pass.runOnce();                                   // the same bytes: saved now
  assert.deepEqual(w.pass.forUpdate().readAtMs, { BD0001: w.now });
  assert.ok(fs.existsSync(path.join(lists, 'BD0001.json')));
  cleanLogs(w.log);
});

test('pass: a clip a player keeps repeating is copied once, and goes in when the player lets go', async t => {
  let open = false;
  const hooks = { copy: { ...ROOM, fileInUse: () => open, beforeSwap: () => { open = true; } } };
  const w = world({ hooks });
  w.list('BD0001', 1, [entry({ text: 'one' })]);
  fs.writeFileSync(path.join(w.hype, 'hype-opening.mp4'), 'old');
  const copied = t.mock.method(fs.promises, 'copyFile');
  await w.pass.runOnce();
  await w.pass.runOnce();                                   // still open: nothing is copied again
  assert.equal(w.read('hype-opening.mp4'), 'old');
  assert.equal(w.read('hype-opening.mp4.courier-new'), 'one');
  assert.equal(w.writer.kinds('deliveryFailed')[0][2], 'FILE_IN_USE');
  open = false; hooks.copy.beforeSwap = () => {};
  await w.restart().runOnce();
  assert.equal(w.read('hype-opening.mp4'), 'one');
  assert.deepEqual(fs.readdirSync(w.hype), ['hype-opening.mp4']);
  assert.equal(copied.mock.callCount(), 1);
});

test('pass: a copy waiting beside an open file goes when the file leaves every list, his file stays', async () => {
  let open = false;
  const w = world({ hooks: { copy: { ...ROOM, fileInUse: () => open, beforeSwap: () => { open = true; } } } });
  w.list('BD0001', 1, [entry({ text: 'one' })]);
  fs.writeFileSync(path.join(w.hype, 'hype-opening.mp4'), 'old');
  await w.pass.runOnce();
  w.list('BD0001', 2, []);
  await w.restart().runOnce();
  assert.deepEqual(fs.readdirSync(w.hype), ['hype-opening.mp4']);
  assert.equal(w.read('hype-opening.mp4'), 'old');
});

test('pass: a later game\'s copy already waiting beside an open file needs no more room to go in', async () => {
  let open = false, free = 1e12;
  const hooks = { freeBytes: () => free, copy: { ...ROOM, fileInUse: () => open, beforeSwap: () => { open = true; free = 1e9; } } };
  const w = world({ hooks }), day = 24 * HOUR;
  w.list('BD0001', 1, [entry({ text: 'one', eventKeys: ['EV0100'] })], [game('EV0100', NOW + 20 * day, NOW + 20 * day + HOUR)]);
  fs.writeFileSync(path.join(w.hype, 'hype-opening.mp4'), 'old');
  await w.pass.runOnce();
  assert.equal(w.read('hype-opening.mp4.courier-new'), 'one');
  open = false; hooks.copy.beforeSwap = () => {};
  await w.pass.runOnce();
  assert.equal(w.read('hype-opening.mp4'), 'one');
  assert.equal(w.pass.seasonShort(), null);
});

test('pass: a copy that fails for an unknown reason logs why, once for every file it stopped', async () => {
  const w = world({ hooks: { copy: { ...ROOM, flush: async () => { throw Object.assign(new Error('EIO: C:\\Hype Folder Marker'), { code: 'EIO' }); } } } });
  w.list('BD0001', 1, [entry({ text: 'one' }), entry({ text: 'two', fileKey: 'EF0013', name: 'b.mp4', drivePath: 'Hype Videos/b.mp4' })].map((e, i) => (i ? { ...e, button: { ...e.button, buttonKey: 'BB0004' } } : e)));
  await w.pass.runOnce();
  assert.equal(w.log.codes().filter(c => c === 'DELIVERY_ERROR').length, 1);
  assert.equal(w.log.codes().filter(c => c === 'WHY_EIO').length, 1);
  assert.equal(w.writer.kinds('deliveryFailed').length, 2);
  cleanLogs(w.log);
});

test('pass: one look at the lists at a time, however long Drive takes', async t => {
  const w = world();
  w.list('BD0001', 1, [entry({ text: 'one' })]);
  let looks = 0, answer;
  t.mock.method(fs.promises, 'stat', () => { looks++; return new Promise(r => { answer = r; }); });
  const first = w.pass.listsChanged();
  assert.equal(await w.pass.listsChanged(), false);
  assert.equal(looks, 1);
  answer({ size: 1, mtimeMs: 1 });
  await first;
  const next = w.pass.listsChanged();
  answer({ size: 2, mtimeMs: 2 });
  assert.equal(await next, true);
});
