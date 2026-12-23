'use strict';
// C-009 part 1: the tray icon (green, or red with the reason), its menu, the window and its Jobs and folders screen.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process'), http = require('http');
const jobs = require('../src/core/jobs.js');
const tray = require('../src/core/tray.js');
const store = require('../src/machine/settings.js');
const { trayHost, defaultCommand, SLOW_RETRY_MS } = require('../src/app/trayhost.js');
const { windowServer, goodFolder } = require('../src/app/window.js');
const { startUi } = require('../src/app/ui.js');
const open = require('../src/app/open.js');
const logfmt = require('../src/app/log.js');

const WIN = process.platform === 'win32';
const FAKE = path.join(__dirname, 'helpers', 'fake_tray.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'courier-tray-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(25); }
  return null;
}
// A log that keeps what it was given, and fails the test on anything the real log would refuse (hard rule 3).
function memLog() {
  const lines = [];
  const log = (code, ...counts) => { lines.push(logfmt.format(0, code, counts)); };
  log.lines = lines;
  log.codes = () => lines.map(l => l.split(' ')[1]);
  return log;
}
const states = (pairs) => jobs.JOB_IDS.map(id => ({ job: id, state: pairs[id] || 'off' }));
const arena = () => jobs.defaultSettings('arena_laptop');

test('tray: green while every job that is on can work; red with the reason otherwise', () => {
  const s = arena();
  const allOk = states({ hype_videos: 'ok', game_night_stills: 'ok', logos: 'ok' });
  assert.deepEqual(tray.trayState(s, null, allOk), { colour: 'green', reason: null, problems: 0 });
  assert.deepEqual(tray.trayState(s, null, states({ hype_videos: 'ok', game_night_stills: 'ok', logos: 'FOLDER_MISSING' })),
    { colour: 'red', reason: 'Logos: the folder is gone', problems: 1 });
  assert.deepEqual(tray.trayState(s, null, states({ hype_videos: 'NO_FOLDER', game_night_stills: 'FOLDER_NOT_WRITABLE', logos: 'NO_FOLDER' })),
    { colour: 'red', reason: 'Videos: no folder chosen (and 2 more)', problems: 3 });
  assert.equal(tray.trayState(s, null, states({ hype_videos: 'FOLDER_NOT_WRITABLE' })).reason, "Videos: can't write in the folder");
  assert.deepEqual(tray.trayState(jobs.defaultSettings(null), null, states({})), { colour: 'red', reason: 'Not set up yet', problems: 1 });
  for (const code of ['SETTINGS_UNREADABLE', 'SETTINGS_INVALID']) {
    assert.equal(tray.trayState(jobs.defaultSettings(null), code, states({})).reason, "The settings can't be read");
  }
});

test('tray: the menu is the deck\'s, in its order; only built screens can be clicked', () => {
  const v = tray.trayView(arena(), null, states({ hype_videos: 'ok', game_night_stills: 'ok', logos: 'ok' }));
  assert.equal(v.colour, 'green');
  assert.equal(v.title, 'PiRaiders Courier · Arena laptop');
  assert.equal(v.status, 'Running');
  assert.equal(v.tip, 'PiRaiders Courier: Running');
  assert.deepEqual(v.items.map(i => i.label), ['Check now', 'Jobs and folders…', 'Buttons…', 'Practice run', 'Pause until tomorrow', 'Restore a previous version…', 'Clear out old files…', 'Recent deliveries']);
  assert.deepEqual(v.items.filter(i => i.enabled).map(i => i.id), ['check', 'jobs', 'buttons', 'practice', 'pause', 'restore', 'cleanup', 'recent']);
  assert.equal(tray.trayView(jobs.defaultSettings('stadium_daktronics_pc'), null, []).title, 'PiRaiders Courier · Stadium Daktronics PC');
});

test('tray: files not arriving turn the dot red with why; every reason fits the tip', () => {
  const ok = states({ hype_videos: 'ok', game_night_stills: 'ok', logos: 'ok' });
  const t = (trouble, more = {}) => tray.trayView(arena(), null, ok, null, { trouble, ...more });
  const gone = t({ code: 'DRIVE_GONE', job: null, count: 1 });
  assert.equal(gone.colour, 'red');
  assert.equal(gone.status, 'Google Drive isn’t running or signed in');
  assert.equal(t({ code: 'NO_SPACE', job: 'hype_videos', count: 3 }).status, 'Videos: not enough free space (and 2 more)');
  const noFolder = states({ hype_videos: 'ok', game_night_stills: 'NO_FOLDER', logos: 'ok' }), first = code => tray.trayView(arena(), null, noFolder, null, { trouble: { code, job: null, count: 1 } }).status;
  assert.equal(first('DRIVE_GONE'), 'Google Drive isn’t running or signed in', 'before a job with no folder');
  assert.match(first('LIST_UNREAD'), /no folder chosen/);
  assert.equal(t(null).colour, 'green');
  assert.equal(t({ code: 'DRIVE_GONE', job: null, count: 1 }, { himPausedUntilMs: 2e12, nowMs: 1e12 }).colour, 'red', 'a problem shows red first');
  for (const code of Object.keys(tray.TROUBLE_WORDS)) for (const job of [null, ...jobs.JOB_IDS]) {
    if (!job) assert.ok(tray.troubleWords({ code, job, count: 1 }).length <= tray.TIP_MAX - 'PiRaiders Courier: '.length, code);
    assert.ok(t({ code, job, count: 12 }).tip.length <= tray.TIP_MAX);
  }
  const at = new Date(2026, 11, 4, 16, 10).getTime();
  const sc = tray.jobsScreen(arena(), null, ok, null, { checkedAtMs: at, nowMs: at + 60e3, version: '0.2.0-build.9' });
  assert.equal(sc.checked, 'Last checked 4:10 pm');
  assert.equal(sc.version, '0.2.0-build.9');
  assert.equal(tray.jobsScreen(arena(), null, ok, null, { checking: true }).checked, 'Checking now…');
  assert.match(tray.jobsScreen(arena(), null, ok, null, { quietFiles: 2 }).quiet, /^2 files wait until the game ends/);
  assert.equal(tray.jobsScreen(arena(), null, ok, null, { quietFiles: 0 }).quiet, null);
  const green = { colour: 'green' };
  const seasonShort = { files: 12, bytes: 40e9 };
  assert.match(tray.jobsScreen(arena(), null, ok, null, { seasonShort }).season, /^The whole season doesn’t fit on this machine\. 12 files for later games \(40\.0 GB\) wait, so 20 GB stays free\./);
  assert.match(tray.checkWords(green, { waiting: 12 }, { seasonShort }), /^Checked\. The whole season/);
  assert.equal(tray.checkWords(green, { waiting: 0 }, {}), 'Checked. Everything is up to date.');
  assert.match(tray.checkWords(green, { waiting: 2 }, {}), /2 files are waiting/);
  assert.equal(tray.checkWords({ colour: 'red', reason: 'X' }, { waiting: 2 }, {}), 'X.');
});

test('tray: the tip fits Windows\' 63 characters, and never carries a folder', () => {
  const s = jobs.defaultSettings('stadium_daktronics_pc');
  for (const id of jobs.JOB_IDS) s.jobs[id].folder = 'D:\\Secret Folder Marker\\' + id;
  for (const st of ['NO_FOLDER', 'FOLDER_MISSING', 'FOLDER_NOT_WRITABLE']) {
    for (const id of jobs.JOB_IDS) {
      const v = tray.trayView(s, null, states({ [id]: st, logos: st, school_colours: st }));
      assert.ok(v.tip.length <= tray.TIP_MAX, v.tip);
      assert.doesNotMatch(JSON.stringify(v), /Secret Folder Marker|[\\/]/);
    }
  }
  assert.equal(tray.clip('x'.repeat(70)).length, 63);
});

test('jobs screen: every job, on or off, its folder, its hint and its problem in his words', () => {
  const s = arena();
  s.jobs.hype_videos.folder = 'D:\\Arena\\Hype Videos';
  const sc = tray.jobsScreen(s, null, states({ hype_videos: 'ok', game_night_stills: 'NO_FOLDER', logos: 'FOLDER_MISSING' }));
  assert.equal(sc.machine, 'Arena laptop');
  assert.equal(sc.colour, 'red');
  assert.deepEqual(sc.jobs.map(j => [j.name, j.on, j.folder, j.problem]), [
    ['Videos', true, 'D:\\Arena\\Hype Videos', null],
    ['Game-night stills', true, null, 'No folder chosen yet'],
    ['Logos', true, null, 'The folder is gone'],
    ['School colours', false, null, null],
  ]);
  assert.equal(sc.jobs[0].hint, 'one video per button', 'C-035: every video, saved under its button\'s file name');
  assert.equal(sc.jobs[2].hint, 'named by team code');
});

// --- the tray helper's channel, with a stand-in helper ---

function fakeCommand(record, mode, folder = '-') {
  return { file: process.execPath, args: [FAKE, record, mode, folder] };
}
const readRecord = f => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };

test('tray host: sends the newest view once the helper is ready, and turns its lines into calls', async () => {
  const d = tmp(), record = path.join(d, 'rec.jsonl'), log = memLog();
  const menus = [], opens = [];
  const h = trayHost({ command: fakeCommand(record, 'normal', '/picked/folder'), log, onMenu: id => menus.push(id), onOpen: () => opens.push(1) });
  h.show({ colour: 'red', tip: 'one', title: 't', status: 's', items: [] });
  h.show({ colour: 'green', tip: 'two', title: 't', status: 's', items: [] });
  h.start();
  assert.ok(await waitFor(() => opens.length === 1));
  assert.deepEqual(menus, ['jobs', 'buttons']);
  assert.deepEqual(readRecord(record).map(m => [m.type, m.tip]), [['view', 'two']]);
  assert.deepEqual(await h.pickFolder('Choose the folder for Logos'), { ok: true, folder: '/picked/folder' });
  const asked = readRecord(record).find(m => m.type === 'pickFolder');
  assert.equal(asked.title, 'Choose the folder for Logos');
  assert.ok(log.codes().includes('TRAY_READY') && log.codes().includes('TRAY_BAD_LINE'));
  const pid = h.status().pid;
  h.stop();
  assert.ok(await waitFor(() => { try { process.kill(pid, 0); return false; } catch { return true; } }), 'the helper ends');
  assert.ok(readRecord(record).some(m => m.type === 'quit'));
  assert.ok(!log.codes().includes('TRAY_EXIT'), 'a stop is not a crash');
});

test('tray host: a cancelled picker, and no tray at all, change nothing', async () => {
  const d = tmp(), record = path.join(d, 'rec.jsonl');
  const h = trayHost({ command: fakeCommand(record, 'silent', '-'), log: memLog(), onMenu() {}, onOpen() {} });
  assert.deepEqual(await h.pickFolder('x'), { ok: false, code: 'NO_TRAY' });
  h.start();
  assert.ok(await waitFor(() => h.status().ready));
  assert.deepEqual(await h.pickFolder('x'), { ok: false, code: 'CANCELLED' });
  h.stop();
});

test('tray host: a helper that keeps dying is restarted with the back-off, then every 10 minutes', async () => {
  const d = tmp(), record = path.join(d, 'rec.jsonl'), log = memLog();
  const delays = [];
  let h;
  const setTimer = (fn, ms) => { delays.push(ms); if (delays.length < 8) setImmediate(fn); else h.stop(); return { unref() {} }; };
  h = trayHost({ command: fakeCommand(record, 'crash'), log, onMenu() {}, onOpen() {}, now: () => 0, setTimer, clearTimer() {} });
  h.start();
  assert.ok(await waitFor(() => delays.length >= 8));
  assert.deepEqual(delays.slice(0, 8), [1000, 2000, 5000, 10000, 30000, SLOW_RETRY_MS, SLOW_RETRY_MS, SLOW_RETRY_MS]);
  assert.ok(log.codes().every(c => c === 'TRAY_EXIT'));
});

test('tray host: a helper that cannot start is retried, never a crash', async () => {
  const delays = [], log = memLog();
  let h;
  const setTimer = (fn, ms) => { delays.push(ms); h.stop(); return { unref() {} }; };
  h = trayHost({ command: { file: path.join(tmp(), 'no-such-helper'), args: [] }, log, onMenu() {}, onOpen() {}, setTimer, clearTimer() {} });
  h.start();
  assert.ok(await waitFor(() => delays.length === 1));
  assert.deepEqual(log.codes(), ['TRAY_SPAWN_FAILED']);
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
      res.on('end', () => { let j = null; try { j = JSON.parse(t); } catch { /* html */ } resolve({ status: res.statusCode, text: t, json: j, headers: res.headers }); });
    });
    r.on('error', reject);
    r.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

function memStore(initial) {
  let saved = JSON.parse(JSON.stringify(initial)), saves = 0;
  return {
    load: () => ({ settings: JSON.parse(JSON.stringify(saved)), problem: null }),
    save: s => { jobs.serialiseSettings(s); saved = JSON.parse(JSON.stringify(s)); saves++; },
    check: s => jobs.JOB_IDS.map(id => ({ job: id, state: jobs.jobState(s.jobs[id], { exists: true, writable: true }) })),
    saved: () => saved,
    saves: () => saves,
  };
}

test('window: only this machine, only with the key, only from its own page', async () => {
  const st = memStore(arena()), log = memLog();
  const key = 'a'.repeat(32);
  const w = windowServer({ store: st, key, log, pickFolder: async () => ({ ok: true, folder: '/x' }) });
  const port = await w.listen();
  try {
    assert.equal(w.url('jobs'), `http://127.0.0.1:${port}/${key}/#jobs`);
    assert.equal(w.url('nonsense'), `http://127.0.0.1:${port}/${key}/#jobs`);
    const own = `http://127.0.0.1:${port}`;
    const page = await req(port, 'GET', `/${key}/`);
    assert.equal(page.status, 200);
    assert.match(page.text, /<title>PiRaiders Courier<\/title>/);
    assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.equal((await req(port, 'GET', `/${'b'.repeat(32)}/api/jobs`)).status, 404, 'wrong key');
    assert.equal((await req(port, 'GET', '/api/jobs')).status, 404, 'no key');
    assert.equal((await req(port, 'GET', `/${key}/api/jobs`, { host: `localhost:${port}` })).status, 403, 'another host name (DNS rebinding)');
    assert.equal((await req(port, 'GET', `/${key}/api/jobs`, { host: `evil.example:${port}` })).status, 403);
    const on = { on: false };
    assert.equal((await req(port, 'POST', `/${key}/api/jobs/logos/on`, { type: 'application/json', body: on })).status, 403, 'no Origin');
    assert.equal((await req(port, 'POST', `/${key}/api/jobs/logos/on`, { origin: 'http://evil.example', type: 'application/json', body: on })).status, 403);
    assert.equal((await req(port, 'POST', `/${key}/api/jobs/logos/on`, { origin: own, type: 'text/plain', body: on })).status, 403, 'a form post');
    assert.equal((await req(port, 'POST', `/${key}/api/jobs/nope/on`, { origin: own, type: 'application/json', body: on })).status, 404);
    assert.equal((await req(port, 'POST', `/${key}/api/jobs/logos/on`, { origin: own, type: 'application/json', body: { on: 'no' } })).status, 400);
    assert.equal(st.saves(), 0, 'nothing refused was saved');
  } finally { await w.close(); }
});

test('window: switching a job and choosing its folder save at once and redraw', async () => {
  const st = memStore(arena()), log = memLog();
  let answer = { ok: true, folder: 'D:\\Media\\RTD' }, titles = [], changes = 0;
  const w = windowServer({ platform: 'win32', store: st, log, onChange: () => changes++, pickFolder: async t => { titles.push(t); return answer; } });
  const port = await w.listen();
  const key = w.url('jobs').split('/')[3];
  const post = (p, body) => req(port, 'POST', `/${key}/api/${p}`, { origin: `http://127.0.0.1:${port}`, type: 'application/json', body });
  try {
    const first = await req(port, 'GET', `/${key}/api/jobs`);
    assert.equal(first.json.screen.jobs[2].problem, 'No folder chosen yet');
    let r = await post('jobs/logos/folder', {});
    assert.equal(r.json.ok, true);
    assert.deepEqual(titles, ['Choose the folder for Logos']);
    assert.equal(st.saved().jobs.logos.folder, 'D:\\Media\\RTD');
    assert.equal(r.json.screen.jobs[2].folder, 'D:\\Media\\RTD');
    assert.equal(r.json.screen.jobs[2].problem, null);
    r = await post('jobs/school_colours/on', { on: true });
    assert.equal(st.saved().jobs.school_colours.on, true);
    assert.equal(r.json.screen.jobs[3].on, true);
    answer = { ok: false, code: 'CANCELLED' };
    r = await post('jobs/hype_videos/folder', {});
    assert.deepEqual([r.json.ok, r.json.code, st.saved().jobs.hype_videos.folder], [false, 'CANCELLED', null]);
    for (const bad of ['relative\\folder', 'D:\\bad\u0007name', 'D:\\' + 'x'.repeat(400), '\\\\server\\share\\Hype',
      '\\\\?\\UNC\\server\\share', '\\\\?\\D:\\x', '\\\\.\\D:\\x', '\\Arena', 'D:/Arena', '//server/share']) {
      answer = { ok: true, folder: bad };
      r = await post('jobs/hype_videos/folder', {});
      assert.deepEqual([r.json.ok, r.json.code, st.saved().jobs.hype_videos.folder], [false, 'FOLDER_REFUSED', null]);
    }
    assert.equal(st.saves(), 2);
    assert.equal(changes, 2);
    assert.deepEqual(log.codes(), ['JOB_FOLDER_SET', 'JOB_SWITCHED_ON']);
    assert.ok(goodFolder('D:\\Arena\\Tonight', 'win32') && goodFolder('/srv/x', 'linux') && !goodFolder(null));
  } finally { await w.close(); }
});

test('window: never overwrites a settings file it can\'t read (broken, or from a newer courier)', async () => {
  for (const text of ['{"broken":', JSON.stringify({ settingsVersion: 2, machineType: 'arena_laptop', jobs: {} })]) {
    const dir = tmp(), file = path.join(dir, 'settings.json');
    fs.writeFileSync(file, text);
    const picks = [], log = memLog();
    const st = { load: () => store.loadSettings(dir), save: s => store.saveSettings(dir, s), check: s => store.checkJobs(s) };
    const w = windowServer({ store: st, log, pickFolder: async () => { picks.push(1); return { ok: true, folder: dir }; } });
    const port = await w.listen();
    const key = w.url('jobs').split('/')[3];
    const post = (p, body) => req(port, 'POST', `/${key}/api/${p}`, { origin: `http://127.0.0.1:${port}`, type: 'application/json', body });
    try {
      for (const [p, body] of [['jobs/hype_videos/on', { on: true }], ['jobs/logos/on', { on: false }], ['jobs/logos/folder', {}]]) {
        const r = await post(p, body);
        assert.equal(r.status, 409);
        assert.equal(r.json.ok, false);
        assert.match(r.json.code, /^SETTINGS_(UNREADABLE|INVALID)$/);
        assert.equal(r.json.screen.status, "The settings can't be read");
      }
      assert.equal(fs.readFileSync(file, 'utf8'), text, 'the file is left exactly as it was');
      assert.deepEqual(picks, [], 'no folder picker for settings that can\'t be saved');
      assert.deepEqual(log.codes(), ['CHANGE_REFUSED', 'CHANGE_REFUSED', 'CHANGE_REFUSED']);
    } finally { await w.close(); }
  }
});

test('jobs: a folder must be on this machine; a network folder is never touched and never counts as ok', () => {
  for (const f of ['D:\\Arena\\Hype Videos', 'C:\\x', 'e:\\']) assert.ok(jobs.localFolder(f, 'win32'), f);
  for (const f of ['\\\\server\\share', '\\\\server\\share\\Hype', '\\\\?\\UNC\\server\\share\\x', '\\\\?\\D:\\x',
    '\\\\.\\D:\\x', '\\Arena', 'D:Arena', 'D:/Arena', '//server/share', 'relative', '', null]) assert.ok(!jobs.localFolder(f, 'win32'), String(f));
  assert.ok(jobs.localFolder('/srv/x', 'linux'));
  assert.ok(!jobs.localFolder('//server/share', 'linux'));
  const untouchable = new Proxy({}, { get: () => () => { throw new Error('the network folder was touched'); } });
  assert.deepEqual(store.probeFolder('\\\\server\\share\\Hype', untouchable, () => 'x', 'win32'), { exists: true, writable: false });
  const s = arena();
  s.jobs.hype_videos.folder = '\\\\server\\share\\Hype';
  assert.equal(store.checkJobs(s, untouchable, () => 'x', 'win32')[0].state, 'FOLDER_NOT_WRITABLE');
});

// --- the whole screen side, with a stand-in helper and a real settings file ---

test('ui: the tray shows the settings, opens the window from its menu, and turns green once folders are chosen', async () => {
  const dir = tmp(), record = path.join(dir, 'rec.jsonl'), log = memLog();
  const folder = path.join(dir, 'Hype Videos');
  fs.mkdirSync(folder);
  const s = jobs.defaultSettings('arena_laptop');
  s.jobs.game_night_stills.on = false;
  s.jobs.logos.on = false;
  store.saveSettings(dir, s);
  require('../src/machine/setup.js').saveSetup(dir, { setupVersion: 1, root: dir, boards: [], installationId: null });   // set up (C-019)
  const opened = [];
  const ui = startUi({ dir, log, trayCommand: fakeCommand(record, 'normal', folder), opener: url => { opened.push(url); return true; } });
  await ui.start();
  try {
    assert.ok(await waitFor(() => opened.length === 3), 'menu Jobs, menu Buttons (C-020) and a double click each open the window');
    assert.deepEqual(opened.map(u => /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/#(\w+)$/.exec(u)[1]), ['jobs', 'buttons', 'jobs']);
    assert.ok(opened.every(u => open.openCommand(u, { platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, exists: () => false })), 'the opener accepts the address');
    assert.equal(readRecord(record)[0].colour, 'red');
    assert.equal(readRecord(record)[0].status, 'Videos: no folder chosen');
    const port = ui.window.port(), key = opened[0].split('/')[3];
    const r = await req(port, 'POST', `/${key}/api/jobs/hype_videos/folder`, { origin: `http://127.0.0.1:${port}`, type: 'application/json', body: {} });
    assert.equal(r.json.ok, true);
    assert.equal(store.loadSettings(dir).settings.jobs.hype_videos.folder, folder);
    assert.ok(await waitFor(() => { const v = readRecord(record).filter(m => m.type === 'view').pop(); return v && v.colour === 'green'; }));
    assert.deepEqual(log.codes().filter(c => c.startsWith('TRAY_') && c !== 'TRAY_BAD_LINE'), ['TRAY_RED', 'TRAY_READY', 'TRAY_GREEN']);
    assert.ok(log.codes().includes('WINDOW_OPENED'));
  } finally { await ui.stop(); }
  // Hard rule 3: every log line is a code and numbers, nothing from the folder.
  for (const l of log.lines) { assert.match(l, logfmt.LINE); assert.ok(!l.includes('Hype Videos')); }
});

// --- the opener ---

test('open: Edge in app mode when it is there, else Explorer; nothing off Windows or for another address', () => {
  const url = 'http://127.0.0.1:51234/' + '0'.repeat(32) + '/#jobs';
  const env = { 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local', SystemRoot: 'C:\\Windows' };
  const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  assert.deepEqual(open.openCommand(url, { platform: 'win32', env, exists: p => p === edge }), { file: edge, args: ['--app=' + url, '--window-size=920,640'] });
  assert.deepEqual(open.openCommand(url, { platform: 'win32', env, exists: () => false }), { file: 'C:\\Windows\\explorer.exe', args: [url] });
  assert.equal(open.openCommand(url, { platform: 'linux', env, exists: () => true }), null);
  for (const bad of ['https://example.com/', 'http://127.0.0.1:5/abc/#jobs', url + '&x', 'file:///C:/x']) {
    assert.equal(open.openCommand(bad, { platform: 'win32', env, exists: () => true }), null, bad);
  }
  assert.equal(open.openWindow(url, { platform: 'linux' }), false);
});

// --- Windows: the real helper ---

test('Windows: tray.ps1 parses with Windows PowerShell', { skip: !WIN && 'Windows only (the Windows runner runs it)', timeout: 60000 }, () => {
  const c = defaultCommand();
  const script = c.args[c.args.length - 1];
  const ps = "$e=$null;$t=$null;[void][System.Management.Automation.Language.Parser]::ParseFile($env:TRAY_PS1,[ref]$t,[ref]$e);if($e.Count){$e|%{$_.Message};exit 1};'PARSED'";
  const r = cp.spawnSync(c.file, ['-NoProfile', '-NonInteractive', '-Command', ps], { env: Object.assign({}, process.env, { TRAY_PS1: script }), encoding: 'utf8', timeout: 50000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /PARSED/);
});

test('Windows: the real tray helper starts, takes a view, and ends on quit and when the worker goes', { skip: !WIN && 'Windows only (the Windows runner runs it)', timeout: 90000 }, async () => {
  const log = memLog();
  const h = trayHost({ command: defaultCommand(), log, onMenu() {}, onOpen() {} });
  h.show(tray.trayView(arena(), null, states({ hype_videos: 'NO_FOLDER' })));
  h.start();
  assert.ok(await waitFor(() => h.status().ready, 60000), 'ready: ' + log.codes().join(' '));
  assert.ok(h.notify('PiRaiders Courier', 'Test pop-up'));
  // C-021: the paused colour (amber) and the Resume item draw too.
  const paused = tray.trayView(arena(), null, states({ hype_videos: 'ok', game_night_stills: 'ok', logos: 'ok' }), null, { himPausedUntilMs: Date.now() + 3600e3 });
  assert.equal(paused.colour, 'paused');
  h.show(paused);
  await sleep(1000);
  const pid = h.status().pid;
  assert.ok(pid, 'still running after a view and a pop-up: ' + log.codes().join(' '));
  assert.ok(!log.codes().includes('TRAY_BAD_LINE'), log.codes().join(' '));
  h.stop();
  assert.ok(await waitFor(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 20000), 'the helper ends on quit');
  assert.ok(!log.codes().includes('TRAY_EXIT'));
});

test('Windows: Edge is found where Windows keeps it', { skip: !WIN && 'Windows only (the Windows runner runs it)' }, () => {
  const c = open.openCommand('http://127.0.0.1:1/' + '0'.repeat(32) + '/#jobs');
  assert.ok(c && /msedge\.exe$|explorer\.exe$/i.test(c.file));
});
