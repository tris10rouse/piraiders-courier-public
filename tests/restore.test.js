'use strict';
// C-018: Restore a previous version… (the deck's slide 6 menu): the versions kept in Previous, newest first, per job,
// each with the day it was replaced and a Restore button that puts it back by the safe copy, never over an open file.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), http = require('http');
const jobs = require('../src/core/jobs.js');
const tray = require('../src/core/tray.js');
const copy = require('../src/machine/copy.js');
const store = require('../src/machine/settings.js');
const { windowServer } = require('../src/app/window.js');
const { startUi } = require('../src/app/ui.js');
const logfmt = require('../src/app/log.js');
const rule = require('../src/core/restore.js');

// A board list as the delivery pass would hand it over (docs/contract/board-list.md), made up.
const iso = ms => new Date(ms).toISOString();
const hypeEntry = (version, name = 'hype.mp4') => ({ fileKey: 'EF0012', version, kind: 'video', tags: ['hype'], button: { buttonKey: 'BT0001', buttonName: 'Hype', fileName: name }, suggestedFileName: null });
const board = (boardKey, files, windows = []) => ({ boardKey, files, windows });
const gameAt = (start, end) => ({ eventKey: 'EV0001', start: iso(start), end: iso(end) });

const NOW = Date.parse('2026-12-04T15:00:00-06:00');
const DAY = 24 * 3600e3;
const md5 = b => crypto.createHash('md5').update(b).digest('hex');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const expectOf = b => ({ size: b.length, md5: md5(b), sha256: sha(b) });
const ROOM = { freeBytes: () => 1e12, fileInUse: () => false };

function memLog() {
  const lines = [];
  const log = (code, ...counts) => { lines.push(logfmt.format(0, code, counts)); };
  log.lines = lines;
  log.codes = () => lines.map(l => l.split(' ')[1]);
  return log;
}

// A courier folder with a job folder holding "hype.mp4", replaced twice (v1 kept on day 1, v2 on day 2), and a logo
// replaced once.
async function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'courier-restore-'));
  const dir = path.join(root, 'courier'), hype = path.join(root, 'Hype Folder Marker'), logos = path.join(root, 'Logo Folder Marker'), drive = path.join(root, 'drive');
  for (const d of [dir, hype, logos, drive]) fs.mkdirSync(d);
  const put = async (job, folder, name, text, nowMs) => {
    const src = path.join(drive, name + '.' + nowMs);
    fs.writeFileSync(src, text);
    const r = await copy.deliver({ job, folder, savedName: name, source: src, expect: expectOf(Buffer.from(text)), courierDir: dir, nowMs, fileKey: null, hooks: ROOM });
    assert.equal(r.ok, true, r.code);
  };
  await put('hype_videos', hype, 'hype.mp4', 'version one', NOW - 3 * DAY);
  await put('hype_videos', hype, 'hype.mp4', 'version two', NOW - 2 * DAY);
  await put('hype_videos', hype, 'hype.mp4', 'version three', NOW - 1 * DAY);
  await put('logos', logos, 'EAG.png', 'old logo', NOW - 3 * DAY);
  await put('logos', logos, 'EAG.png', 'new logo', NOW - 2 * DAY + 5);
  const s = jobs.defaultSettings('arena_laptop');
  s.jobs.hype_videos.folder = hype;
  s.jobs.logos.folder = logos;
  store.saveSettings(dir, s);
  return { root, dir, hype, logos };
}

test('restore screen: per job in the deck\'s order, newest first, the day it was replaced, and why it can\'t go back', () => {
  const s = jobs.defaultSettings('arena_laptop');
  s.jobs.hype_videos.folder = 'D:\\Arena\\Hype';
  const versions = [
    { id: 4, job: 'logos', savedName: 'EAG.png', keptAtMs: NOW - DAY },
    { id: 3, job: 'hype_videos', savedName: 'hype.mp4', keptAtMs: NOW - 2 * DAY, md5: 'c'.repeat(32) },
    { id: 9, job: 'school_colours', savedName: 'colours.json', keptAtMs: NOW - 2 * DAY },
    { id: 1, job: 'hype_videos', savedName: 'hype.mp4', keptAtMs: NOW - 3 * DAY },
    { id: 2, job: 'hype_videos', savedName: 'hype.mp4', keptAtMs: NOW - 3 * DAY },
  ];
  const sc = tray.restoreScreen(s, null, { problem: null, versions });
  assert.equal(sc.machine, 'Arena laptop');
  assert.equal(sc.problem, null);
  assert.deepEqual(sc.jobs.map(j => j.name), ['Videos', 'Logos', 'School colours']);
  assert.deepEqual(sc.jobs[0].versions.map(v => v.id), [3, 2, 1]);
  assert.deepEqual(sc.jobs[0].versions[0], { id: 3, check: 'c'.repeat(32) + '.' + (NOW - 2 * DAY), savedName: 'hype.mp4', keptAtMs: NOW - 2 * DAY, warning: null });
  assert.deepEqual(sc.jobs.map(j => [j.canRestore, j.why]), [
    [true, null],
    [false, 'No folder chosen yet'],
    [false, 'This job is switched off'],
  ]);
  assert.equal(tray.restoreScreen(s, null, { problem: null, versions: [] }).jobs.length, 0);
  assert.equal(tray.restoreScreen(s, null, { problem: 'PREVIOUS_UNREADABLE', versions: [] }).problem, "The list of kept versions can't be read");
  assert.equal(tray.restoreScreen(jobs.defaultSettings(null), 'SETTINGS_INVALID', { problem: null, versions }).jobs[0].canRestore, false);
});

test('restore words: every refusal in his words, an open file first of all', () => {
  assert.match(tray.RESTORE_WORDS.FILE_IN_USE, /open or playing/);
  for (const code of ['FILE_IN_USE', 'NO_SPACE', 'CHECKSUM_MISMATCH', 'FOLDER_MISSING', 'FOLDER_NOT_WRITABLE', 'NOT_FOUND', 'NO_FOLDER', 'JOB_OFF', 'FOLDER_REFUSED', 'BUSY', 'INTERNAL_ERROR', 'BAD_NAME', 'SETTINGS_UNREADABLE', 'SETTINGS_INVALID']) {
    assert.equal(typeof tray.RESTORE_WORDS[code], 'string', code);
  }
});

test('tray: Restore a previous version… can be clicked now', () => {
  const v = tray.trayView(jobs.defaultSettings('arena_laptop'), null, []);
  assert.ok(v.items.find(i => i.id === 'restore').enabled);
  assert.ok(tray.READY.includes('restore'));
});

// --- the window ---

function req(port, method, p, { host = `127.0.0.1:${port}`, origin, type, body } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Host: host };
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

function server(t, extra = {}) {
  const log = memLog();
  const st = {
    load: () => store.loadSettings(t.dir), save: s => store.saveSettings(t.dir, s), check: s => store.checkJobs(s),
    previous: () => copy.listPrevious(t.dir),
    restore: (id, folder, nowMs) => copy.restore({ courierDir: t.dir, id, folder, nowMs, hooks: extra.hooks || ROOM }),
  };
  let changes = 0;
  const w = windowServer({ store: st, log, now: () => NOW, onChange: () => changes++, pickFolder: async () => ({ ok: false, code: 'CANCELLED' }), ...extra.win });
  return { w, log, changes: () => changes };
}
async function open(t, extra) {
  const s = server(t, extra);
  const port = await s.w.listen();
  const key = s.w.url('restore').split('/')[3];
  const own = `http://127.0.0.1:${port}`;
  return {
    ...s, port, key, own,
    get: p => req(port, 'GET', `/${key}/api/${p}`),
    post: (p, body = {}, o = {}) => req(port, 'POST', `/${key}/api/${p}`, { origin: own, type: 'application/json', body, ...o }),
  };
}

test('window: the Restore screen lists the kept versions, and Restore puts one back by the safe copy', async () => {
  const t = await setup();
  const o = await open(t);
  try {
    assert.match(o.w.url('restore'), /#restore$/);
    const r = await o.get('restore');
    assert.equal(r.status, 200);
    const sc = r.json.screen;
    assert.deepEqual(sc.jobs.map(j => j.name), ['Videos', 'Logos']);
    assert.deepEqual(sc.jobs[0].versions.map(v => [v.savedName, v.keptAtMs]), [['hype.mp4', NOW - DAY], ['hype.mp4', NOW - 2 * DAY]]);
    const two = sc.jobs[0].versions[0].id;
    assert.equal((await o.post('restore/' + two)).status, 400, 'a press without the version check');
    assert.equal(fs.readFileSync(path.join(t.hype, 'hype.mp4'), 'utf8'), 'version three');
    const done = await o.post('restore/' + two, { check: sc.jobs[0].versions[0].check });
    assert.equal(done.status, 200);
    assert.deepEqual([done.json.ok, done.json.code], [true, 'RESTORED']);
    assert.equal(fs.readFileSync(path.join(t.hype, 'hype.mp4'), 'utf8'), 'version two');
    // The version it replaced is kept in turn, so he can go forward again.
    const after = done.json.screen.jobs[0].versions;
    assert.equal(after.length, 2);
    assert.equal(after[0].keptAtMs, NOW);
    assert.ok(!after.some(v => v.id === two), 'the restored copy is no longer offered');
    assert.equal(o.changes(), 1);
    assert.deepEqual(o.log.codes(), ['RESTORED']);
    assert.deepEqual(o.log.lines.map(l => l.split(' ').slice(1).join(' ')), ['RESTORED 0']);
  } finally { await o.w.close(); }
});

test('window: never over an open file: FILE_IN_USE, nothing touched, the kept copy still offered', async () => {
  const t = await setup();
  const o = await open(t, { hooks: { freeBytes: () => 1e12, fileInUse: () => true } });
  try {
    const before = fs.readFileSync(path.join(t.hype, 'hype.mp4'), 'utf8');
    const shown = (await o.get('restore')).json.screen.jobs[0].versions[0], id = shown.id;
    const r = await o.post('restore/' + id, { check: shown.check });
    assert.deepEqual([r.status, r.json.ok, r.json.code], [200, false, 'FILE_IN_USE']);
    assert.match(r.json.words, /open or playing/);
    assert.equal(fs.readFileSync(path.join(t.hype, 'hype.mp4'), 'utf8'), before);
    assert.ok(r.json.screen.jobs[0].versions.some(v => v.id === id));
    assert.deepEqual(fs.readdirSync(t.hype), ['hype.mp4']);
    assert.equal(o.changes(), 0);
    assert.deepEqual(o.log.lines.map(l => l.split(' ').slice(1).join(' ')), ['RESTORE_REFUSED 0']);
  } finally { await o.w.close(); }
});

test('window: a job with no folder, switched off, or a folder off this machine restores nothing', async () => {
  const t = await setup();
  const hypeV = (await copy.listPrevious(t.dir)).versions.find(v => v.job === 'hype_videos');
  const logoV = (await copy.listPrevious(t.dir)).versions.find(v => v.job === 'logos');
  const cases = [
    [s => { s.jobs.hype_videos.folder = null; }, hypeV, 'NO_FOLDER'],
    [s => { s.jobs.logos.on = false; }, logoV, 'JOB_OFF'],
  ];
  for (const [change, v, code] of cases) {
    const s = store.loadSettings(t.dir).settings;
    change(s);
    store.saveSettings(t.dir, s);
    const o = await open(t);
    try {
      const r = await o.post('restore/' + v.id, { check: tray.versionCheck(v) });
      assert.deepEqual([r.json.ok, r.json.code], [false, code]);
      assert.equal(typeof r.json.words, 'string');
    } finally { await o.w.close(); }
  }
  assert.equal(fs.readFileSync(path.join(t.logos, 'EAG.png'), 'utf8'), 'new logo');
  // A folder in the file that is off this machine (a network share): never touched.
  const restores = [];
  const log = memLog();
  const s = jobs.defaultSettings('arena_laptop');
  s.jobs.hype_videos.folder = '\\\\server\\share\\Hype';
  const w = windowServer({
    platform: 'win32', log, now: () => NOW, pickFolder: async () => ({ ok: false }),
    store: { load: () => ({ settings: s, problem: null }), save() { throw new Error('no save'); }, check: () => [],
      previous: async () => ({ problem: null, versions: [{ id: 1, job: 'hype_videos', savedName: 'hype.mp4', keptAtMs: NOW, md5: 'a'.repeat(32) }] }),
      restore: async (...a) => { restores.push(a); return { ok: true, code: 'RESTORED' }; } },
  });
  const port = await w.listen();
  try {
    const key = w.url('restore').split('/')[3];
    const r = await req(port, 'POST', `/${key}/api/restore/1`, { origin: `http://127.0.0.1:${port}`, type: 'application/json', body: { check: 'a'.repeat(32) + '.' + NOW } });
    assert.deepEqual([r.json.ok, r.json.code], [false, 'FOLDER_REFUSED']);
    assert.deepEqual(restores, []);
  } finally { await w.close(); }
});

test('window: an unknown version, a damaged list of kept versions, and unreadable settings restore nothing', async () => {
  const t = await setup();
  let o = await open(t);
  try {
    const r = await o.post('restore/999', { check: 'x' });
    assert.deepEqual([r.json.ok, r.json.code], [false, 'NOT_FOUND']);
  } finally { await o.w.close(); }
  const settingsFile = path.join(t.dir, 'settings.json');
  const good = fs.readFileSync(settingsFile, 'utf8');
  fs.writeFileSync(settingsFile, '{"broken":');
  o = await open(t);
  try {
    const r = await o.post('restore/1', { check: 'x' });
    assert.deepEqual([r.status, r.json.ok], [409, false]);
    assert.match(r.json.code, /^SETTINGS_/);
    assert.equal(fs.readFileSync(settingsFile, 'utf8'), '{"broken":');
  } finally { await o.w.close(); }
  fs.writeFileSync(settingsFile, good);
  fs.writeFileSync(path.join(t.dir, 'Previous', 'index.json'), '{"nope"');
  o = await open(t);
  try {
    const sc = (await o.get('restore')).json.screen;
    assert.equal(sc.problem, "The list of kept versions can't be read");
    assert.deepEqual(sc.jobs, []);
    const r = await o.post('restore/1', { check: 'x' });
    assert.deepEqual([r.json.ok, r.json.code], [false, 'NOT_FOUND']);
  } finally { await o.w.close(); }
  assert.equal(fs.readFileSync(path.join(t.hype, 'hype.mp4'), 'utf8'), 'version three');
});

test('window: the restore routes keep the window\'s rules (key, host, origin, JSON only, one at a time)', async () => {
  const t = await setup();
  let release;
  const gate = new Promise(r => { release = r; });
  const o = await open(t);
  // A second click while the first restore is still copying is refused, never run twice.
  const slow = await open(t, { hooks: { freeBytes: () => 1e12, fileInUse: () => false, beforeSwap: () => gate } });
  try {
    assert.equal((await req(o.port, 'GET', `/${'b'.repeat(32)}/api/restore`)).status, 404, 'wrong key');
    assert.equal((await req(o.port, 'GET', `/${o.key}/api/restore`, { host: `localhost:${o.port}` })).status, 403, 'another host');
    assert.equal((await o.post('restore/1', {}, { origin: undefined })).status, 403, 'no Origin');
    assert.equal((await o.post('restore/1', {}, { origin: 'http://evil.example' })).status, 403);
    assert.equal((await o.post('restore/1', {}, { type: 'text/plain' })).status, 403, 'a form post');
    for (const p of ['restore/x', 'restore/-1', 'restore/1/2', 'restore/', 'restore/01234567890123']) {
      assert.equal((await o.post(p)).status, 404, p);
    }
    assert.equal((await req(o.port, 'GET', `/${o.key}/api/restore/1`)).status, 404, 'a GET never restores');
    assert.equal(fs.readFileSync(path.join(t.hype, 'hype.mp4'), 'utf8'), 'version three');
    const shown = (await slow.get('restore')).json.screen.jobs[0].versions[0], id = shown.id;
    const first = slow.post('restore/' + id, { check: shown.check });
    await new Promise(r => setTimeout(r, 100));
    const second = await Promise.race([slow.post('restore/' + id, { check: shown.check }), new Promise(r => setTimeout(() => r({ json: { code: 'WAITED' } }), 2000))]);
    assert.deepEqual([second.json.ok, second.json.code], [false, 'BUSY']);
    release();
    assert.equal((await first).json.code, 'RESTORED');
  } finally { release(); await o.w.close(); await slow.w.close(); }
});

test('ui: the tray menu opens the Restore screen, and the real courier folder is used for Previous', async () => {
  const t = await setup();
  const opened = [], log = memLog();
  const ui = startUi({ dir: t.dir, log, trayCommand: null, opener: url => { opened.push(url); return true; }, now: () => NOW });
  await ui.start();
  try {
    assert.ok(ui.show('restore'));
    assert.match(opened[0], /\/#restore$/);
    const port = ui.window.port(), key = opened[0].split('/')[3];
    const sc = (await req(port, 'GET', `/${key}/api/restore`)).json.screen;
    assert.deepEqual(sc.jobs.map(j => j.versions.length), [2, 1]);
    const v = sc.jobs[1].versions[0];
    const r = await req(port, 'POST', `/${key}/api/restore/${v.id}`, { origin: `http://127.0.0.1:${port}`, type: 'application/json', body: { check: v.check } });
    assert.equal(r.json.code, 'RESTORED');
    assert.equal(fs.readFileSync(path.join(t.logos, 'EAG.png'), 'utf8'), 'old logo');
  } finally { await ui.stop(); }
  // Hard rule 3: every log line is a code and numbers, never a file name or a folder.
  for (const l of log.lines) { assert.match(l, logfmt.LINE); assert.ok(!/Marker|hype|EAG/i.test(l), l); }
});

test('page: the window\'s page draws the Restore screen with textContent only', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'ui', 'window.html'), 'utf8');
  assert.match(html, /function drawRestore\(/);
  assert.doesNotMatch(html, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

// --- a restore sticks until a newer version is published (PLAN decision 6), and a game on is said plainly ---

test('restore rule: the list entry for a job and saved name, a game on now, and when a restore stands', () => {
  const s = jobs.defaultSettings('arena_laptop');
  const lists = [board('BD0001', [hypeEntry(7)]), board('BD0002', [hypeEntry(9, 'HYPE.MP4')], [gameAt(NOW - 3600e3, NOW + 3600e3)])];
  assert.deepEqual(rule.listEntry(lists, s, 'hype_videos', 'Hype.mp4'), { fileKey: 'EF0012', version: 9, boards: ['BD0002'] });
  assert.equal(rule.listEntry(lists, s, 'logos', 'hype.mp4'), null, 'another job never matches');
  assert.equal(rule.listEntry(lists, s, 'hype_videos', 'other.mp4'), null);
  assert.equal(rule.gameOn(lists, ['BD0002'], NOW), true);
  assert.equal(rule.gameOn(lists, ['BD0001'], NOW), false, 'a game at another board');
  assert.equal(rule.gameOn(lists, null, NOW), true, 'no list carries the file: any board this machine serves');
  assert.equal(rule.gameOn(lists, ['BD0002'], NOW + 3600e3), false, 'the window has ended');
  assert.equal(rule.gameOn(lists, ['BD0002'], NOW - 3600e3), true, 'from its start');
  assert.equal(rule.gameOn([], null, NOW), false);
  const rec = rule.restoredRecord({ job: 'hype_videos', savedName: 'hype.mp4', fileKey: 'EF0012', version: 5, entry: { fileKey: 'EF0012', version: 7 }, nowMs: NOW });
  assert.deepEqual(rec, { job: 'hype_videos', savedName: 'hype.mp4', fileKey: 'EF0012', version: 5, listVersion: 7, restoredAtMs: NOW });
  assert.equal(rule.restoreHolds(rec, { version: 7 }), true, 'the same version: the restore stands');
  assert.equal(rule.restoreHolds(rec, { version: 8 }), false, 'a newer version is delivered normally');
  assert.equal(rule.restoreHolds(rec, null), true);
  assert.equal(rule.restoreHolds(null, { version: 1 }), false);
  const noList = { ...rec, listVersion: null };
  assert.equal(rule.restoreHolds(noList, { version: 5 }), true);
  assert.equal(rule.restoreHolds(noList, { version: 6 }), false);
  assert.equal(rule.restoreHolds({ ...noList, version: null }, { version: 1 }), false, 'nothing known: the list wins');
  let f = rule.withRestored(rule.emptyRestored(), rec);
  f = rule.withRestored(f, { ...rec, savedName: 'HYPE.mp4', listVersion: 8 });
  assert.equal(f.records.length, 1, 'one record per job and saved name');
  assert.equal(rule.findRestored(f, 'hype_videos', 'hype.MP4').listVersion, 8);
  assert.ok(rule.checkRestored(f));
  assert.equal(rule.checkRestored({ ...f, records: [{ ...rec, job: 'nope' }] }), null);
});

test('window: a restore records which list version was current, one record per file, no names in the log', async () => {
  const t = await setup();
  const lists = [board('BD0001', [hypeEntry(7)])];
  const log = memLog();
  const ui = startUi({ dir: t.dir, log, trayCommand: null, opener: () => true, now: () => NOW, lists: () => lists });
  await ui.start();
  try {
    const port = ui.window.port(), key = ui.window.url('restore').split('/')[3];
    const post = v => req(port, 'POST', `/${key}/api/restore/${v.id}`, { origin: `http://127.0.0.1:${port}`, type: 'application/json', body: { check: v.check } });
    const shown = (await req(port, 'GET', `/${key}/api/restore`)).json.screen.jobs[0].versions;
    assert.equal((await post(shown[1])).json.code, 'RESTORED');
    let saved = JSON.parse(fs.readFileSync(path.join(t.dir, copy.RESTORED), 'utf8'));
    assert.deepEqual(saved.records, [{ job: 'hype_videos', savedName: 'hype.mp4', fileKey: 'EF0012', version: null, listVersion: 7, restoredAtMs: NOW }]);
    lists[0] = board('BD0001', [hypeEntry(8)]);
    const again = (await req(port, 'GET', `/${key}/api/restore`)).json.screen.jobs[0].versions[0];
    assert.equal((await post(again)).json.code, 'RESTORED');
    saved = (await copy.loadRestored(t.dir)).file;
    assert.equal(saved.records.length, 1);
    assert.equal(saved.records[0].listVersion, 8);
    // A damaged restored.json.
    fs.writeFileSync(path.join(t.dir, copy.RESTORED), '{"damaged"');
    assert.equal((await copy.loadRestored(t.dir)).problem, 'RESTORED_UNREADABLE');
    const third = (await req(port, 'GET', `/${key}/api/restore`)).json.screen.jobs[0].versions[0];
    assert.equal((await post(third)).json.code, 'RESTORED');
    // C-023: a damaged file is never set aside by a restore (his earlier restores may be in it): the record waits in
    // the pending file and deliveries stay paused until he presses "Keep the files as they are now".
    assert.equal((await copy.loadRestored(t.dir)).problem, 'RESTORED_UNREADABLE');
    assert.equal((await copy.loadPending(t.dir)).file.records.length, 1, 'the record waits in restored.pending.json');
    assert.ok(!fs.readdirSync(t.dir).some(n => n.startsWith(copy.RESTORED + '.damaged-')));
  } finally { await ui.stop(); }
  for (const l of log.lines) { assert.match(l, logfmt.LINE); assert.ok(!/hype|EF0012|Marker/i.test(l), l); }
});

test('window: the confirm step says plainly when a game is on at a board that uses the file', async () => {
  const t = await setup();
  for (const [lists, warned] of [
    [[board('BD0001', [hypeEntry(7)], [gameAt(NOW - 60e3, NOW + 60e3)])], true],
    [[board('BD0001', [hypeEntry(7)], [gameAt(NOW - 3600e3, NOW)])], false],
    [[board('BD0001', [hypeEntry(7)]), board('BD0002', [], [gameAt(NOW - 60e3, NOW + 60e3)])], false],
    [[], false],
  ]) {
    const st = {
      load: () => store.loadSettings(t.dir), save() {}, check: s => store.checkJobs(s),
      previous: () => copy.listPrevious(t.dir), restore: async () => ({ ok: false, code: 'FILE_IN_USE' }), lists: () => lists,
    };
    const w = windowServer({ store: st, now: () => NOW, pickFolder: async () => ({ ok: false }) });
    const port = await w.listen();
    try {
      const key = w.url('restore').split('/')[3];
      const sc = (await req(port, 'GET', `/${key}/api/restore`)).json.screen;
      assert.deepEqual(sc.jobs[0].versions.map(v => v.warning), sc.jobs[0].versions.map(() => warned ? 'A game is on: this changes the file right away.' : null), JSON.stringify(lists));
      // The press may still go ahead, and an open file is still never touched.
      const v = sc.jobs[0].versions[0];
      const r = await req(port, 'POST', `/${key}/api/restore/${v.id}`, { origin: `http://127.0.0.1:${port}`, type: 'application/json', body: { check: v.check } });
      assert.equal(r.json.code, 'FILE_IN_USE');
    } finally { await w.close(); }
  }
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'ui', 'window.html'), 'utf8');
  assert.match(html, /v\.warning \? v\.warning/);
});

test('window: a page left open across a damaged index never restores a different version than it showed', async () => {
  const t = await setup();
  const o = await open(t);
  try {
    const shown = (await o.get('restore')).json.screen.jobs[0].versions.find(v => v.id === 1);
    assert.ok(shown, 'version 1 is on the page');
    // The index is damaged, set aside at the next swap, and ids start again at 1 for another version.
    fs.writeFileSync(path.join(t.dir, 'Previous', 'index.json'), '{"damaged"');
    const src = path.join(t.root, 'drive', 'four');
    fs.writeFileSync(src, 'version four');
    assert.equal((await copy.deliver({ job: 'hype_videos', folder: t.hype, savedName: 'hype.mp4', source: src, expect: expectOf(Buffer.from('version four')), courierDir: t.dir, nowMs: NOW, hooks: ROOM })).ok, true);
    assert.equal((await copy.listPrevious(t.dir)).versions[0].id, 1);
    const r = await o.post('restore/1', { check: shown.check });
    assert.deepEqual([r.json.ok, r.json.code], [false, 'CHANGED']);
    assert.match(r.json.words, /list changed.*refreshed/);
    assert.equal(r.json.screen.jobs[0].versions[0].id, 1, 'the answer carries the list as it is now');
    assert.equal(fs.readFileSync(path.join(t.hype, 'hype.mp4'), 'utf8'), 'version four', 'nothing was put back');
    assert.deepEqual(o.log.lines.map(l => l.split(' ').slice(1).join(' ')), ['RESTORE_REFUSED 0']);
    assert.equal((await o.post('restore/1', { check: 'x'.repeat(81) })).status, 400, 'a check over 80 characters');
  } finally { await o.w.close(); }
});

test('window: the restore record is written before the swap; a restore that did not happen drops it, and one that cannot be noted is refused', async () => {
  const t = await setup();
  const lists = [board('BD0001', [hypeEntry(7)])];
  const log = memLog();
  let inUse = false, sawPending = null;
  const ui = startUi({ dir: t.dir, log, trayCommand: null, opener: () => true, now: () => NOW, lists: () => lists });
  // The restore sees the record already in restored.pending.json (C-023 (b)).
  const realRestore = copy.restore;
  copy.restore = async o => { sawPending = (await copy.loadPending(t.dir)).file.records.length; return inUse ? { ok: false, code: 'FILE_IN_USE' } : realRestore({ ...o, hooks: ROOM }); };
  await ui.start();
  try {
    const port = ui.window.port(), key = ui.window.url('restore').split('/')[3];
    const post = v => req(port, 'POST', `/${key}/api/restore/${v.id}`, { origin: `http://127.0.0.1:${port}`, type: 'application/json', body: { check: v.check } });
    const shown = async () => (await req(port, 'GET', `/${key}/api/restore`)).json.screen.jobs[0].versions[0];
    inUse = true;
    assert.equal((await post(await shown())).json.code, 'FILE_IN_USE');
    assert.equal(sawPending, 1, 'noted before the swap');
    assert.ok(!fs.existsSync(path.join(t.dir, copy.PENDING)), 'dropped: nothing was restored');
    assert.equal((await copy.loadRestored(t.dir)).file.records.length, 0);
    inUse = false;
    assert.equal((await post(await shown())).json.code, 'RESTORED');
    assert.equal(sawPending, 1);
    assert.ok(!fs.existsSync(path.join(t.dir, copy.PENDING)), 'saved, then out of the pending file');
    assert.equal((await copy.loadRestored(t.dir)).file.records.length, 1);
    // A pending file that doesn't read is never overwritten: the restore is refused and nothing changes.
    fs.writeFileSync(path.join(t.dir, copy.PENDING), 'nope');
    const before = fs.readFileSync(path.join(t.hype, 'hype.mp4'), 'utf8');
    sawPending = null;
    const r = (await post(await shown())).json;
    assert.deepEqual([r.ok, r.code, r.words], [false, 'PENDING_FAILED', 'The courier couldn’t note the restore first, so nothing was changed.']);
    assert.equal(sawPending, null, 'no swap');
    assert.equal(fs.readFileSync(path.join(t.hype, 'hype.mp4'), 'utf8'), before);
    assert.equal(fs.readFileSync(path.join(t.dir, copy.PENDING), 'utf8'), 'nope');
  } finally { copy.restore = realRestore; await ui.stop(); }
  for (const l of log.lines) { assert.match(l, logfmt.LINE); assert.ok(!/hype|EF0012|Marker/i.test(l), l); }
});

test('rebuild: every restored file not at the list\'s current version gets a record that keeps it; a file already right gets none', () => {
  const s = jobs.defaultSettings('arena_laptop');
  s.jobs.hype_videos.folder = 'D:\\Hype';
  s.jobs.logos.folder = 'D:\\Logos';
  const hype = (v, md) => ({ ...hypeEntry(v), md5: md });
  const logo = (v, md) => ({ fileKey: 'SC0007', version: v, kind: 'logo', tags: [], button: null, suggestedFileName: null, teamCode: 'EAG', md5: md });
  const lists = [board('BD0001', [hype(3, 'a'.repeat(32)), logo(2, 'b'.repeat(32))]), board('BD0002', [hype(4, 'c'.repeat(32))])];
  const onDisk = [
    { job: 'hype_videos', savedName: 'HYPE.mp4', md5: 'd'.repeat(32), version: 1 },
    { job: 'logos', savedName: 'EAG.png', md5: 'b'.repeat(32), version: 2 },
  ];
  const recs = rule.rebuildRestored({ lists, settings: s, onDisk, nowMs: NOW });
  assert.deepEqual(recs, [{ job: 'hype_videos', savedName: 'HYPE.mp4', fileKey: 'EF0012', version: 1, listVersion: 4, restoredAtMs: NOW }]);
  assert.equal(rule.restoreHolds(recs[0], { version: 4 }), true, 'kept while the list carries version 4');
  assert.equal(rule.restoreHolds(recs[0], { version: 5 }), false, 'a newer version is delivered');
  assert.ok(rule.checkRestored({ ...rule.emptyRestored(), records: recs }));
  // Unknown version on disk; a file not on the machine gets no record (delivering it changes nothing there).
  assert.deepEqual(rule.rebuildRestored({ lists, settings: s, onDisk: [{ job: 'hype_videos', savedName: 'hype.mp4', md5: 'e'.repeat(32), version: null }], nowMs: NOW }).map(r => [r.version, r.listVersion]), [[null, 4]]);
  assert.deepEqual(rule.rebuildRestored({ lists, settings: s, onDisk: [], nowMs: NOW }), []);
});

test('tray: paused deliveries turn the tray red with the reason, after a settings problem and before job problems', () => {
  const s = jobs.defaultSettings('arena_laptop');
  const ok = jobs.JOBS.map(j => ({ job: j.id, state: 'ok' }));
  assert.deepEqual(tray.trayState(s, null, ok, 'RESTORED_DAMAGED'), { colour: 'red', reason: 'Deliveries are paused: the courier’s restore list is damaged', problems: 1 });
  assert.equal(tray.trayState(s, null, ok, 'RESTORE_PENDING').reason, 'Deliveries are paused: a restore isn’t saved yet');
  assert.equal(tray.trayState(s, null, [{ job: 'logos', state: 'NO_FOLDER' }], 'RESTORE_PENDING').problems, 2);
  assert.equal(tray.trayState(s, 'SETTINGS_INVALID', ok, 'RESTORE_PENDING').reason, "The settings can't be read");
  assert.deepEqual(tray.trayState(s, null, ok, null), { colour: 'green', reason: null, problems: 0 });
  for (const code of Object.keys(tray.PAUSE_WORDS)) {
    const v = tray.trayView(s, null, ok, code);
    assert.ok(v.tip.length <= tray.TIP_MAX && v.status.length <= 80);
    const sc = tray.jobsScreen(s, null, ok, code);
    assert.deepEqual([sc.colour, sc.paused.code, sc.paused.button], ['red', code, 'Keep the files as they are now and carry on']);
  }
  assert.equal(tray.jobsScreen(s, null, ok).paused, null);
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'ui', 'window.html'), 'utf8');
  assert.match(html, /call\('restored\/reset', \{\}\)/);
});

test('ondisk: each record says what put the file there; an old record without it counts as a delivery', async () => {
  const ondisk = require('../src/machine/ondisk.js');
  const t = await setup();
  const md = 'a'.repeat(32);
  await ondisk.recordOnDisk(t.dir, { job: 'logos', savedName: 'EAG.png', fileKey: null, version: 1, md5: md });
  assert.equal(ondisk.onDiskFor(await ondisk.loadOnDisk(t.dir), 'logos', 'EAG.png', md).source, 'delivery');
  await ondisk.recordOnDisk(t.dir, { job: 'logos', savedName: 'EAG.png', fileKey: null, version: 1, md5: md, source: 'restore' });
  assert.equal(ondisk.onDiskFor(await ondisk.loadOnDisk(t.dir), 'logos', 'EAG.png', md).source, 'restore');
  const file = path.join(t.dir, ondisk.FILE);
  const old = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const r of old.records) delete r.source;
  fs.writeFileSync(file, JSON.stringify(old));
  const got = ondisk.onDiskFor(await ondisk.loadOnDisk(t.dir), 'logos', 'EAG.png', md);
  assert.equal(ondisk.sourceOf(got), 'delivery', 'an older courier\'s record still reads');
  // The safe copy's restore marks what it put back.
  const v = (await copy.listPrevious(t.dir)).versions.find(x => x.job === 'hype_videos');
  assert.equal((await copy.restore({ courierDir: t.dir, id: v.id, folder: t.hype, nowMs: NOW, hooks: ROOM })).code, 'RESTORED');
  assert.equal(ondisk.onDiskFor(await ondisk.loadOnDisk(t.dir), 'hype_videos', 'hype.mp4', v.md5).source, 'restore');
});
