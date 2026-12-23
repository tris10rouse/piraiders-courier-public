'use strict';
// C-004: the built-in jobs (PLAN › Jobs, decision E), which entries each takes, the name each saves under,
// the defaults per machine type, the settings file, and the job check at start (never a crash).
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const jobs = require('../src/core/jobs.js');
const store = require('../src/machine/settings.js');

const LIST = path.join(__dirname, '../docs/contract/fixtures/board-lists/01-valid/list.json');
const entries = () => JSON.parse(fs.readFileSync(LIST, 'utf8')).files;
const byKey = k => entries().find(e => e.fileKey === k);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'courier-jobs-'));
const allOn = folder => {
  const s = jobs.defaultSettings('stadium_daktronics_pc');
  for (const id of jobs.JOB_IDS) s.jobs[id].folder = folder;
  return s;
};

test('jobs: the four built-in jobs, in order, with the report contract\'s ids', () => {
  assert.deepEqual(jobs.JOB_IDS, ['hype_videos', 'game_night_stills', 'logos', 'school_colours']);
  const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '../docs/contract/report-2.schema.json'), 'utf8'));
  assert.deepEqual(jobs.JOB_IDS, schema.$defs.job.enum);
  assert.deepEqual(jobs.JOBS.map(j => j.name), ['Videos', 'Game-night stills', 'Logos', 'School colours']);
});

test('jobs: which job takes each entry of the valid list, and the name it saves under', () => {
  const s = allOn('/x');
  const got = entries().map(e => [e.fileKey, jobs.jobFor(e, s), jobs.savedName(e)]);
  assert.deepEqual(got, [
    ['EF0012', 'hype_videos', 'hype-opening.mp4'],
    ['EF0015', 'hype_videos', 'hype-senior-night.mp4'],
    ['EF0021', 'game_night_stills', 'welcome.png'],
    ['SC0007', 'logos', 'ROW.png'],
    ['BD0001-COLOURS', 'school_colours', 'colours.json'],
  ]);
});

test('jobs: anything no job takes is skipped (null)', () => {
  const s = allOn('/x');
  const otherData = { ...byKey('BD0001-COLOURS'), tags: [] };
  assert.equal(jobs.jobFor(otherData, s), null);
  assert.equal(jobs.jobFor({ ...byKey('SC0007'), kind: 'slideshow' }, s), null);
  assert.equal(jobs.jobFor(null, s), null);
});

test('jobs: a job that is off takes nothing; one on with no folder still takes its entries', () => {
  const s = allOn('/x');
  s.jobs.logos.on = false;
  assert.equal(jobs.jobFor(byKey('SC0007'), s), null);
  s.jobs.hype_videos.folder = null;
  assert.equal(jobs.jobFor(byKey('EF0012'), s), 'hype_videos');
});

test('jobs: default jobs per machine type', () => {
  const on = t => jobs.JOB_IDS.filter(id => jobs.defaultSettings(t).jobs[id].on);
  assert.deepEqual(on('arena_laptop'), ['hype_videos', 'game_night_stills', 'logos']);
  assert.deepEqual(on('stadium_daktronics_pc'), ['hype_videos', 'game_night_stills', 'logos', 'school_colours']);
  assert.deepEqual(on('tricaster'), ['hype_videos', 'game_night_stills']);
  assert.deepEqual(on('replay'), ['hype_videos', 'game_night_stills']);
  assert.deepEqual(on(null), []);
  assert.throws(() => jobs.defaultSettings('gym_pc'), /unknown machine type/);
  for (const id of jobs.JOB_IDS) assert.equal(jobs.defaultSettings('arena_laptop').jobs[id].folder, null);
});

test('jobs: the state of each job from its settings and what the folder check found', () => {
  const st = (on, folder, probe) => jobs.jobState({ on, folder }, probe);
  assert.equal(st(false, null, null), 'off');
  assert.equal(st(false, 'C:\\Media', { exists: false, writable: false }), 'off');
  assert.equal(st(true, null, null), 'NO_FOLDER');
  assert.equal(st(true, 'C:\\Media', { exists: false, writable: false }), 'FOLDER_MISSING');
  assert.equal(st(true, 'C:\\Media', { exists: true, writable: false }), 'FOLDER_NOT_WRITABLE');
  assert.equal(st(true, 'C:\\Media', { exists: true, writable: true }), 'ok');
  assert.deepEqual(jobs.JOB_STATES, ['off', 'ok', 'NO_FOLDER', 'FOLDER_MISSING', 'FOLDER_NOT_WRITABLE']);
  assert.deepEqual(jobs.problems([{ job: 'logos', state: 'ok' }, { job: 'hype_videos', state: 'NO_FOLDER' }, { job: 'school_colours', state: 'off' }]),
    [{ job: 'hype_videos', state: 'NO_FOLDER' }]);
});

test('jobs: the settings file is checked; anything odd is refused with a code, never thrown', () => {
  const good = jobs.defaultSettings('arena_laptop');
  good.jobs.hype_videos.folder = 'C:\\Users\\Media\\RTD';
  assert.deepEqual(jobs.parseSettings(jobs.serialiseSettings(good)), { ok: true, settings: good });
  const bad = [
    'not json', '', '[]', 'null', '{"settingsVersion":2,"machineType":null,"jobs":{}}',
    JSON.stringify({ ...good, machineType: 'gym_pc' }),
    JSON.stringify({ ...good, extra: 1 }),
    JSON.stringify({ ...good, jobs: { ...good.jobs, recordings_up: { on: true, folder: null } } }),
    JSON.stringify({ ...good, jobs: { ...good.jobs, logos: { on: 'yes', folder: null } } }),
    JSON.stringify({ ...good, jobs: { ...good.jobs, logos: { on: true, folder: '' } } }),
    JSON.stringify({ ...good, jobs: { ...good.jobs, logos: { on: true, folder: 'C:\\a\u0007b' } } }),
    JSON.stringify({ ...good, jobs: { ...good.jobs, logos: { on: true, folder: 'C:\\' + 'a'.repeat(400) } } }),
    JSON.stringify({ ...good, jobs: { ...good.jobs, logos: { on: true, folder: null, colour: 'red' } } }),
    'x'.repeat(70000),
  ];
  for (const t of bad) {
    const r = jobs.parseSettings(t);
    assert.equal(r.ok, false, t.slice(0, 60));
    assert.ok(['SETTINGS_UNREADABLE', 'SETTINGS_INVALID'].includes(r.code), t.slice(0, 60));
  }
  // A job missing from the file is off (a file from before a job existed still loads).
  const partial = { settingsVersion: 1, machineType: 'tricaster', jobs: { logos: { on: true, folder: 'D:\\Logos' } } };
  const r = jobs.parseSettings(JSON.stringify(partial));
  assert.equal(r.ok, true);
  assert.deepEqual(r.settings.jobs.hype_videos, { on: false, folder: null });
  assert.deepEqual(r.settings.jobs.logos, { on: true, folder: 'D:\\Logos' });
  assert.throws(() => jobs.serialiseSettings({ ...good, machineType: 'gym_pc' }), /SETTINGS_INVALID/);
});

test('settings file: lives in the courier\'s own folder under LOCALAPPDATA', () => {
  const base = path.join(os.tmpdir(), 'AppData', 'Local');
  assert.equal(store.settingsDir({ LOCALAPPDATA: base }), path.join(base, 'PiRaiders Courier'));
  assert.equal(store.settingsDir({}), null);
  assert.equal(store.settingsDir({ LOCALAPPDATA: 'relative' }), null);
});

test('settings file: first start, save and load again, a broken file', () => {
  const dir = path.join(tmp(), 'PiRaiders Courier');
  assert.deepEqual(store.loadSettings(dir), { settings: jobs.defaultSettings(null), problem: null });
  const s = jobs.defaultSettings('arena_laptop');
  s.jobs.logos.folder = path.join(dir, 'logos');
  store.saveSettings(dir, s);
  assert.deepEqual(fs.readdirSync(dir), ['settings.json']);
  assert.deepEqual(store.loadSettings(dir), { settings: s, problem: null });
  fs.writeFileSync(path.join(dir, 'settings.json'), '{"settingsVersion":1,');
  assert.deepEqual(store.loadSettings(dir), { settings: jobs.defaultSettings(null), problem: 'SETTINGS_UNREADABLE' });
  assert.equal(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'), '{"settingsVersion":1,', 'a broken file is left for a look, not overwritten');
  assert.deepEqual(store.loadSettings(null), { settings: jobs.defaultSettings(null), problem: 'SETTINGS_UNREADABLE' });
  assert.throws(() => store.saveSettings(dir, { ...s, machineType: 'gym_pc' }), /SETTINGS_INVALID/);
});

test('job check at start: each state, and nothing is left in his folders', () => {
  const root = tmp(), media = path.join(root, 'Media');
  fs.mkdirSync(media);
  fs.writeFileSync(path.join(root, 'a-file'), 'x');
  const s = jobs.defaultSettings('stadium_daktronics_pc');
  s.jobs.hype_videos.folder = media;
  s.jobs.game_night_stills.folder = path.join(root, 'gone');
  s.jobs.logos.folder = path.join(root, 'a-file');
  s.jobs.school_colours.on = false;
  assert.deepEqual(store.checkJobs(s), [
    { job: 'hype_videos', state: 'ok' },
    { job: 'game_night_stills', state: 'FOLDER_MISSING' },
    { job: 'logos', state: 'FOLDER_MISSING' },
    { job: 'school_colours', state: 'off' },
  ]);
  s.jobs.logos.folder = null;
  s.jobs.game_night_stills.folder = 'relative/folder';
  assert.deepEqual(store.checkJobs(s).map(j => j.state), ['ok', 'FOLDER_MISSING', 'NO_FOLDER', 'off']);
  assert.deepEqual(fs.readdirSync(media), []);
});

test('job check at start: a folder that refuses writing, and a check that throws, are job problems', () => {
  const s = allOn('/media');
  const refuses = { statSync: () => ({ isDirectory: () => true }), writeFileSync: () => { const e = new Error('no'); e.code = 'EACCES'; throw e; }, unlinkSync() {} };
  // A made-up file system with a POSIX folder: the platform is given, so the Windows runner checks the same thing
  // (on Windows '/media' has no drive letter and would be refused as not on this machine, C-009 review).
  assert.deepEqual(store.checkJobs(s, refuses, undefined, 'linux').map(j => j.state), Array(4).fill('FOLDER_NOT_WRITABLE'));
  const weird = { statSync: () => { throw new TypeError('boom'); } };
  assert.deepEqual(store.checkJobs(s, weird, undefined, 'linux').map(j => j.state), Array(4).fill('FOLDER_MISSING'));
  const wweird = allOn('D:\\media');
  assert.deepEqual(store.checkJobs(wweird, weird, undefined, 'win32').map(j => j.state), Array(4).fill('FOLDER_MISSING'));
  assert.deepEqual(store.checkJobs(null).map(j => j.state), Array(4).fill('off'));
});

test('job check at start: a real read-only folder (POSIX, not as root)', { skip: process.platform === 'win32' ? 'Windows folder rights need an ACL; the arena laptop run (C-011) covers it' : process.getuid && process.getuid() === 0 ? 'root can write anywhere' : false }, () => {
  const ro = path.join(tmp(), 'ro');
  fs.mkdirSync(ro);
  fs.chmodSync(ro, 0o555);
  try {
    const s = allOn(ro);
    assert.deepEqual(store.checkJobs(s).map(j => j.state), Array(4).fill('FOLDER_NOT_WRITABLE'));
  } finally { fs.chmodSync(ro, 0o755); }
});

test('job check results carry only job ids and closed states (no paths)', () => {
  const root = tmp();
  const s = allOn(path.join(root, 'nowhere'));
  for (const r of store.checkJobs(s)) {
    assert.deepEqual(Object.keys(r), ['job', 'state']);
    assert.ok(jobs.JOB_IDS.includes(r.job));
    assert.ok(jobs.JOB_STATES.includes(r.state));
  }
});

// C-016: the write check never touches a file it didn't make.
const snapshot = dir => fs.readdirSync(dir).sort().map(n => [n, fs.readFileSync(path.join(dir, n), 'utf8')]);
const suffixes = (...list) => { let i = 0; return () => list[i++] || 'zz' + i; };
const probeName = sfx => `.courier-write-check-${process.pid}-${sfx}.tmp`;

test('write check: a file already named like the old probe survives with its content (C-016)', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, '.courier-write-check.tmp'), 'REAL DATA');
  fs.writeFileSync(path.join(dir, 'clip.mp4'), 'video');
  const before = snapshot(dir);
  assert.deepEqual(store.probeFolder(dir, fs), { exists: true, writable: true });
  assert.deepEqual(snapshot(dir), before);
  assert.deepEqual(store.checkJobs(allOn(dir)).map(j => j.state), Array(4).fill('ok'));
  assert.deepEqual(snapshot(dir), before);
});

test('write check: a name already taken is never overwritten; one retry, then the folder is not writable (C-016)', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, probeName('aa')), 'REAL A');
  let before = snapshot(dir);
  assert.deepEqual(store.probeFolder(dir, fs, suffixes('aa', 'bb')), { exists: true, writable: true });
  assert.deepEqual(snapshot(dir), before);
  fs.writeFileSync(path.join(dir, probeName('bb')), 'REAL B');
  before = snapshot(dir);
  const tries = [];
  const spy = { ...fs, writeFileSync: (p, d, o) => { tries.push(o && o.flag); return fs.writeFileSync(p, d, o); } };
  assert.deepEqual(store.probeFolder(dir, spy, suffixes('aa', 'bb', 'cc')), { exists: true, writable: false });
  assert.deepEqual(tries, ['wx', 'wx']);
  assert.deepEqual(snapshot(dir), before);
});

test('write check: a probe it could not remove is the only thing left, and the next check leaves it alone (C-016)', () => {
  const dir = tmp();
  const sticky = { ...fs, unlinkSync: () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } };
  assert.deepEqual(store.probeFolder(dir, sticky, suffixes('aa')), { exists: true, writable: true });
  assert.deepEqual(snapshot(dir), [[probeName('aa'), '']]);
  fs.writeFileSync(path.join(dir, probeName('aa')), 'now his');
  assert.deepEqual(store.probeFolder(dir, fs, suffixes('aa', 'bb')), { exists: true, writable: true });
  assert.deepEqual(snapshot(dir), [[probeName('aa'), 'now his']]);
});

// C-035 (his words, Dec 3, 2026): the videos job takes every video on its playback system's list, hype or not; the
// Daktronics button is the check (decisions M and N). The id stays hype_videos (report 2's closed list); he sees Videos.
test('jobs: the Videos job takes every video, tagged hype or not; the id stays hype_videos', () => {
  const s = allOn('/x');
  const video = tags => ({ ...byKey('EF0015'), tags, button: null, suggestedFileName: 'Band intro walk-on.mov' });
  for (const tags of [[], ['intro'], ['hype'], ['band', 'walk-on']]) assert.equal(jobs.jobFor(video(tags), s), 'hype_videos', JSON.stringify(tags));
  assert.equal(jobs.JOBS.find(j => j.id === 'hype_videos').name, 'Videos');
  // Saved as any button media: the button's file name when mapped, else the name the Scheduler suggests.
  assert.equal(jobs.savedName(video([])), 'Band intro walk-on.mov');
  assert.equal(jobs.savedName({ ...video([]), button: { buttonKey: 'BB0009', buttonName: 'Band intro', fileName: 'band.mov' } }), 'band.mov');
  // A hype video still gets the Scheduler's steady name until a button is mapped.
  assert.equal(jobs.savedName({ ...byKey('EF0015'), button: null }), 'hype-senior-night.mp4');
  // A machine whose videos job is off takes no video at all (NOT_TAKEN), hype or not.
  s.jobs.hype_videos.on = false;
  for (const tags of [[], ['hype']]) assert.equal(jobs.jobFor(video(tags), s), null, JSON.stringify(tags));
  // Only videos: a picture, a logo or data is never the videos job's.
  const on = allOn('/x');
  assert.notEqual(jobs.jobFor({ ...byKey('EF0021'), tags: ['hype'] }, on), 'hype_videos');
  assert.equal(jobs.jobFor({ ...byKey('BD0001-COLOURS'), tags: ['hype'] }, on), null);
});
