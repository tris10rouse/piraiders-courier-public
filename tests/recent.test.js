'use strict';
// C-021: Recent deliveries, the pop-ups, the tray's "last delivery" line and Pause until tomorrow. Everything here is
// made up. Times are built in this machine's own time zone (new Date(y, m, d, h, min)), as the tray shows them.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const jobs = require('../src/core/jobs.js');
const tray = require('../src/core/tray.js');
const rule = require('../src/core/recent.js');
const pauseStore = require('../src/machine/pause.js');
const recentStore = require('../src/machine/recent.js');
const store = require('../src/machine/settings.js');
const { startUi } = require('../src/app/ui.js');
const logfmt = require('../src/app/log.js');

const FAKE = path.join(__dirname, 'helpers', 'fake_tray.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'courier-recent-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(25); }
  return null;
}
function memLog() {
  const lines = [];
  const log = (code, ...counts) => { lines.push(logfmt.format(0, code, counts)); };
  log.lines = lines;
  log.codes = () => lines.map(l => l.split(' ')[1]);
  return log;
}
const local = (h, min = 0, day = 4) => new Date(2026, 11, day, h, min).getTime();   // Dec <day>, 2026, this machine's time
const states = pairs => jobs.JOB_IDS.map(id => ({ job: id, state: pairs[id] || 'off' }));
const allOk = states({ hype_videos: 'ok', game_night_stills: 'ok', logos: 'ok' });
const arena = () => jobs.defaultSettings('arena_laptop');
const out = (o) => ({ ok: false, code: 'FILE_IN_USE', job: 'hype_videos', savedName: 'Girls Hype.mp4', buttonName: 'Girls Basketball Hype',
  fileKey: 'EF0012', version: 2, size: 3100000000, ...o });

test('recent: a real copy is always news; a failure only once until its outcome changes; "already there" and untaken never', () => {
  let r = rule.addOutcomes(null, [out({ ok: true, code: 'DELIVERED' })], local(16, 10));
  assert.deepEqual(r.news.map(n => [n.ok, n.code, n.savedName, n.buttonName, n.size]), [[true, 'DELIVERED', 'Girls Hype.mp4', 'Girls Basketball Hype', 3100000000]]);
  r = rule.addOutcomes(r.state, [out({ ok: true, code: 'ALREADY_THERE' }), out({ job: null, code: 'NOT_TAKEN' }), out({ code: 'SEVERAL_FILES', job: null })], local(16, 20));
  assert.equal(r.news.length, 0, 'nothing he needs to hear');
  r = rule.addOutcomes(r.state, [out({ version: 3 })], local(16, 30));
  assert.deepEqual(r.news.map(n => n.code), ['FILE_IN_USE']);
  r = rule.addOutcomes(r.state, [out({ version: 3 }), out({ version: 3, savedName: 'girls hype.MP4' })], local(16, 40));
  assert.equal(r.news.length, 0, 'the same failure again (names compare without case): not news');
  r = rule.addOutcomes(r.state, [out({ version: 3, code: 'NO_SPACE' })], local(16, 50));
  assert.deepEqual(r.news.map(n => n.code), ['NO_SPACE'], 'another reason is news');
  r = rule.addOutcomes(r.state, [out({ version: 3, ok: true, code: 'DELIVERED' })], local(17));
  r = rule.addOutcomes(r.state, [out({ version: 4, code: 'NO_SPACE' })], local(17, 10));
  assert.equal(r.news.length, 1, 'after a delivery, a failure is news again');
  // Newest first, at most 50, and a file gone from every list is forgotten.
  assert.deepEqual(r.state.items.map(i => i.atMs), [local(17, 10), local(17), local(16, 50), local(16, 30), local(16, 10)]);
  r = rule.addOutcomes(r.state, [], local(18), new Set());
  assert.deepEqual(r.state.last, {});
  let s = r.state;
  for (let i = 0; i < 60; i++) s = rule.addOutcomes(s, [out({ ok: true, code: 'DELIVERED', version: i })], local(18, i % 60)).state;
  assert.equal(s.items.length, rule.MAX_ITEMS);
  assert.ok(rule.check(s));
  assert.equal(rule.lastDeliveryMs(s), local(18, 59));
  assert.equal(rule.lastDeliveryMs(rule.empty()), null);
});

test('recent: the screen and the pop-ups say it in his words; more than three in a pass is one pop-up', () => {
  const r = rule.addOutcomes(null, [out({ ok: true, code: 'DELIVERED' }), out({ savedName: 'ROW.png', job: 'logos', buttonName: null, fileKey: 'SC0007', code: 'CHECKSUM_MISMATCH' })], local(16, 10));
  const sc = rule.recentScreen('Arena laptop', r.state);
  assert.deepEqual(sc.items.map(i => [i.ok, i.job, i.label, i.words]), [
    [false, 'Logos', 'ROW.png', 'Couldn’t deliver: The copy in Drive doesn’t match the Scheduler’s list. It keeps trying.'],
    [true, 'Videos', 'Girls Basketball Hype', 'Delivered (3.1 GB)'],
  ]);
  const ups = rule.popups(r.news, { hype_videos: 'D:\\Arena\\Hype Videos' });
  assert.deepEqual(ups, [
    { title: 'PiRaiders Courier', text: 'Delivered: Girls Basketball Hype (3.1 GB)\nD:\\Arena\\Hype Videos' },
    { title: 'PiRaiders Courier', text: 'Couldn’t deliver ROW.png: The copy in Drive doesn’t match the Scheduler’s list. It keeps trying.' },
  ]);
  const many = [1, 2, 3].map(v => ({ ...r.news[0], version: v })).concat(r.news[1]);
  assert.deepEqual(rule.popups(many), [{ title: 'PiRaiders Courier', text: 'Delivered 3 files; 1 file couldn’t be delivered. Click to see Recent deliveries.' }]);
  assert.deepEqual(rule.popups([]), []);
  for (const code of Object.keys(rule.FAIL_WORDS)) assert.ok(rule.failWords(code).length > 10);
  assert.equal(rule.failWords('BAD_NAME'), rule.FAIL_WORDS.INTERNAL_ERROR);
  assert.ok(rule.popups([{ ...r.news[0], buttonName: null, savedName: 'x'.repeat(120) }], { hype_videos: 'D:\\' + 'y'.repeat(300) })[0].text.length <= 250);
  assert.deepEqual([999, 1000, 850e6, 3.14e9, 123.4e9].map(rule.sizeWords), ['999 bytes', '1 KB', '850 MB', '3.1 GB', '123 GB']);
  assert.equal(rule.check({ ...r.state, items: [{ ...r.state.items[0], savedName: 'a\nb' }] }), null, 'a damaged file is a fresh start');
});

test('tray: the second line says when the last delivery was, in this machine\'s own time', () => {
  const now = local(16, 12);
  const v = tray.trayView(arena(), null, allOk, null, { lastDeliveryMs: local(16, 10), nowMs: now });
  assert.equal(v.status, 'Running · last delivery 4:10 pm');
  assert.equal(v.tip, 'PiRaiders Courier: Running · last delivery 4:10 pm');
  assert.equal(tray.trayView(arena(), null, allOk, null, { lastDeliveryMs: null, nowMs: now }).status, 'Running');
  assert.equal(tray.clockWords(local(0, 5), now), '12:05 am');
  assert.equal(tray.clockWords(local(12, 0), now), '12:00 pm');
  assert.equal(tray.clockWords(local(23, 59, 3), now), 'yesterday 11:59 pm');
  assert.equal(tray.clockWords(local(9, 30, 1), now), 'Tue 9:30 am');
  assert.equal(tray.clockWords(new Date(2026, 10, 27, 9, 30).getTime(), now), 'Nov 27', 'a week or more ago: the day only');
  assert.equal(tray.clockWords(new Date(2026, 10, 20, 9).getTime(), now), 'Nov 20');
  // The longest line still fits Windows' tip.
  assert.ok(tray.trayView(arena(), null, allOk, null, { lastDeliveryMs: local(23, 59, 3), nowMs: now }).tip.length <= tray.TIP_MAX);
  const sc = tray.jobsScreen(arena(), null, allOk, null, { lastDeliveryMs: local(16, 10), nowMs: now });
  assert.equal(sc.status, 'Running · last delivery 4:10 pm');
});

test('tray: paused until tomorrow is its own colour and says so; the menu item resumes; a problem still shows red first', () => {
  const until = local(5, 0, 5);
  const v = tray.trayView(arena(), null, allOk, null, { himPausedUntilMs: until, nowMs: local(21) });
  assert.equal(v.colour, 'paused');
  assert.equal(v.status, 'Paused until 5 am');
  assert.equal(v.tip, 'PiRaiders Courier: Paused until 5 am');
  assert.equal(v.items.find(i => i.id === 'pause').label, 'Resume deliveries now');
  assert.equal(tray.trayView(arena(), null, allOk).items.find(i => i.id === 'pause').label, 'Pause until tomorrow');
  const red = tray.trayState(arena(), null, states({ hype_videos: 'FOLDER_MISSING' }), null, { himPausedUntilMs: until });
  assert.equal(red.colour, 'red');
  assert.equal(tray.trayState(arena(), null, allOk, 'RESTORE_PENDING', { himPausedUntilMs: until }).colour, 'red');
  assert.equal(tray.jobsScreen(arena(), null, allOk, null, { himPausedUntilMs: until }).status, 'Paused until 5 am');
});

test('pause: until the next 5 am in this machine\'s own time, kept in the courier\'s folder, never for days', () => {
  assert.equal(pauseStore.nextResume(local(21)), local(5, 0, 5), 'in the evening: tomorrow 5 am');
  assert.equal(pauseStore.nextResume(local(1, 30)), local(5, 0, 4), 'after midnight: this morning at 5');
  assert.equal(pauseStore.nextResume(local(5, 0)), local(5, 0, 5), 'at 5 am: the next day');
  const dir = tmp();
  assert.deepEqual(pauseStore.loadPause(dir, local(21)), { untilMs: null, problem: null });
  pauseStore.savePause(dir, local(5, 0, 5));
  assert.deepEqual(pauseStore.loadPause(dir, local(21)), { untilMs: local(5, 0, 5), problem: null });
  assert.equal(pauseStore.loadPause(dir, local(5, 0, 5)).untilMs, null, 'at 5 am it ends by itself');
  assert.equal(pauseStore.loadPause(dir, local(21, 0, 1)).untilMs, null, 'a clock moved back days does not pause for days');
  pauseStore.clearPause(dir);
  pauseStore.clearPause(dir);
  assert.equal(pauseStore.loadPause(dir, local(21)).untilMs, null);
  fs.writeFileSync(path.join(dir, pauseStore.FILE), '{nope');
  assert.deepEqual(pauseStore.loadPause(dir, local(21)), { untilMs: null, problem: 'PAUSE_UNREADABLE' });
});

test('recent.json: written whole in the courier\'s folder; missing or damaged starts empty', async () => {
  const dir = tmp();
  assert.deepEqual(await recentStore.loadRecent(dir), rule.empty());
  const r = rule.addOutcomes(null, [out({ ok: true, code: 'DELIVERED' })], local(16, 10));
  await recentStore.saveRecent(dir, r.state);
  assert.deepEqual(await recentStore.loadRecent(dir), r.state);
  await assert.rejects(recentStore.saveRecent(dir, { nope: 1 }));
  fs.writeFileSync(path.join(dir, recentStore.FILE), '[]');
  assert.deepEqual(await recentStore.loadRecent(dir), rule.empty());
});

// --- the screen side, with the stand-in helper ---

function req(port, method, p, { origin, body } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Host: `127.0.0.1:${port}` };
    if (origin) { headers.Origin = origin; headers['Content-Type'] = 'application/json'; }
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
const readRecord = f => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };

test('ui: Pause until tomorrow from the tray, then resume; pop-ups go to the tray; a clicked pop-up opens Recent deliveries', async () => {
  const dir = tmp(), record = path.join(dir, 'rec.jsonl'), log = memLog();
  const folder = path.join(dir, 'Hype Folder Marker');
  fs.mkdirSync(folder);
  const s = arena();
  s.jobs.hype_videos.folder = folder;
  s.jobs.game_night_stills.on = false;
  s.jobs.logos.on = false;
  store.saveSettings(dir, s);
  require('../src/machine/setup.js').saveSetup(dir, { setupVersion: 1, root: dir, boards: [], installationId: null });   // set up (C-019)
  const r = rule.addOutcomes(null, [out({ ok: true, code: 'DELIVERED' })], local(16, 10));
  await recentStore.saveRecent(dir, r.state);
  const opened = [];
  let resumed = 0, checks = 0, quietOff = 0;
  const cleared = [];
  const ui = startUi({ dir, log, now: () => local(21), resume: () => resumed++, quietOff: async () => { quietOff++; },
    oldFiles: async () => ({ code: null, more: 0, files: [{ id: 'ab'.repeat(12), job: 'hype_videos', savedName: 'old.mp4', size: 3.1e9, mtimeMs: 1 }] }),
    clearOut: async ids => { cleared.push(ids); return { code: null, removed: 1, bytes: 3.1e9, open: 2, kept: 0 }; }, checkNow: async () => { checks++; return { ran: true, waiting: 0, news: [] }; }, opener: url => { opened.push(url); return true; },
    trayCommand: { file: process.execPath, args: [FAKE, record, 'pause', '-'] } });
  await ui.start();
  try {
    const views = () => readRecord(record).filter(m => m.type === 'view');
    assert.ok(await waitFor(() => views().length >= 3), 'paused, then resumed');
    const [first, paused, again] = views();
    assert.equal(first.status, 'Running · last delivery 4:10 pm');
    assert.equal(paused.colour, 'paused');
    assert.equal(paused.status, 'Paused until 5 am');
    assert.equal(paused.items.find(i => i.id === 'pause').label, 'Resume deliveries now');
    assert.equal(again.colour, 'green');
    assert.equal(resumed, 1, 'resuming runs a pass at once');
    assert.ok(!fs.existsSync(path.join(dir, pauseStore.FILE)));
    assert.ok(await waitFor(() => opened.some(u => u.endsWith('/#recent'))), 'a clicked pop-up opens Recent deliveries');
    // A pass's news: one pop-up each, with the folder (his screen only).
    assert.equal(ui.notify(r.news), 1);
    const note = await waitFor(() => readRecord(record).find(m => m.type === 'notify'));
    assert.deepEqual(note, { type: 'notify', title: 'PiRaiders Courier', text: 'Delivered: Girls Basketball Hype (3.1 GB)\n' + folder });
    // Check now, from the tray and from the window: one pass, and the tray's press is always answered.
    await ui.checkFromTray();
    assert.equal(checks, 1);
    assert.ok(await waitFor(() => readRecord(record).some(m => m.type === 'notify' && m.text === 'Checked. Everything is up to date.')));
    ui.alert('DRIVE_GONE');
    assert.ok(await waitFor(() => readRecord(record).some(m => m.type === 'notify' && /^Google Drive isn’t running/.test(m.text))));
    // The window's Recent deliveries screen.
    const port = ui.window.port(), key = opened[0].split('/')[3];
    const pressed = await req(port, 'POST', `/${key}/api/check`, { origin: `http://127.0.0.1:${port}`, body: {} });
    assert.equal(pressed.json.screen.checked, 'Checking now…');
    assert.ok(await waitFor(() => checks === 2));
    assert.equal((await req(port, 'POST', `/${key}/api/quiet/off`, { origin: `http://127.0.0.1:${port}`, body: {} })).json.ok, true);
    assert.equal(quietOff, 1);
    // Clear out old files: only ids of the right shape, and only the ones sent.
    const id = 'ab'.repeat(12), at = `/${key}/api/cleanup`, origin = `http://127.0.0.1:${port}`;
    const old = await req(port, 'GET', at);
    assert.deepEqual([old.json.screen.files[0].size, old.json.screen.files[0].job], ['3.1 GB', 'Videos']);
    for (const ids of [undefined, [], ['../x'], Array(501).fill(id)]) assert.equal((await req(port, 'POST', at + '/delete', { origin, body: { ids } })).status, 400);
    assert.deepEqual(cleared, []);
    const gone = await req(port, 'POST', at + '/delete', { origin, body: { ids: Array(500).fill(id) } });
    assert.equal(gone.json.words, 'Deleted 1 file (3.1 GB). 2 files stayed: open or playing right now.');
    assert.equal(cleared[0].length, 500);
    const got = await req(port, 'GET', `/${key}/api/recent`);
    assert.equal(got.json.screen.machine, 'Arena laptop');
    assert.deepEqual(got.json.screen.items.map(i => [i.label, i.words]), [['Girls Basketball Hype', 'Delivered (3.1 GB)']]);
    const page = await req(port, 'GET', `/${key}/`);
    assert.match(page.text, /function drawRecent/);
  } finally { await ui.stop(); }
  assert.deepEqual(log.codes().filter(c => /^PAUSE|^POPUPS|^TRAY_(GREEN|PAUSED)/.test(c)), ['TRAY_GREEN', 'PAUSE_ON', 'TRAY_PAUSED', 'PAUSE_OFF', 'TRAY_GREEN', 'POPUPS']);
  // Hard rule 3: codes and counts only; no name, no folder.
  for (const l of log.lines) { assert.match(l, logfmt.LINE); assert.ok(!/Marker|Hype|Girls/.test(l), l); }
});
