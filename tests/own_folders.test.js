'use strict';
// C-034: a courier laptop never takes the Engine's files. It opens only its own lists (To Boards), the media they name,
// and its own report folder in From Engine; never Engine updates, To Engine or another installation's folder (with
// Drive's Stream files, opening a file is what downloads it). And the window's one line about Google Drive's setting.
// Everything here is made up.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const jobs = require('../src/core/jobs.js');
const core = require('../src/core/boardlist.js');
const tray = require('../src/core/tray.js');
const rule = require('../src/core/setup.js');
const store = require('../src/machine/settings.js');
const machine = require('../src/machine/boardlist.js');
const guided = require('../src/machine/guided.js');
const { createPass } = require('../src/machine/pass.js');
const { createReports, STATE_DIR } = require('../src/machine/reports.js');
const { dpapiKeyStore } = require('../src/machine/keystore.js');

const NOW = Date.parse('2026-12-04T15:00:00-06:00');
const LEAF = '6a1f0b2c-7d3e-4f5a-9b6c-1d2e3f4a5b6c', OTHER = '2b3c4d5e-6f70-4182-a3b4-c5d6e7f8a9b0';
const EX = 'PiRaiders Broadcast Exchange';
const md5 = b => crypto.createHash('md5').update(b).digest('hex');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

// ---- every file-system call, with its path ----

const SYNC = ['openSync', 'readFileSync', 'readdirSync', 'statSync', 'lstatSync', 'realpathSync', 'accessSync', 'existsSync',
  'opendirSync', 'copyFileSync', 'createReadStream', 'watch', 'watchFile'];
const ASYNC = ['open', 'readFile', 'readdir', 'stat', 'lstat', 'realpath', 'access', 'opendir', 'copyFile', 'cp', 'watch'];
// Calls that only look at a folder on the way (its own entry), never what is inside it.
const ON_THE_WAY = new Set(['stat', 'lstat', 'realpath', 'access', 'statSync', 'lstatSync', 'realpathSync', 'accessSync', 'existsSync']);

function spy() {
  const seen = [], undo = [];
  const wrap = (obj, name, label) => {
    const orig = obj[name];
    if (typeof orig !== 'function') return;
    obj[name] = function (...args) {
      for (const a of name.startsWith('copyFile') || name === 'cp' ? args.slice(0, 1) : args.slice(0, 1)) {
        if (typeof a === 'string') seen.push({ op: label, p: path.resolve(a) });
      }
      return orig.apply(this, args);
    };
    undo.push(() => { obj[name] = orig; });
  };
  for (const n of SYNC) wrap(fs, n, n);
  for (const n of ASYNC) wrap(fs.promises, n, n);
  return { seen, stop: () => { for (const u of undo.reverse()) u(); } };
}

// A made-up laptop: the PiRaiders folder with the whole exchange in it (the Engine's parts too), the courier's folder.
function world(place = EX) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'courier-own-'));
  const root = path.join(base, 'drive'), dir = path.join(base, 'courier'), hype = path.join(base, 'Hype Folder Marker'), logos = path.join(base, 'Logo Folder Marker');
  for (const d of [root, dir, hype, logos]) fs.mkdirSync(d, { recursive: true });
  const put = (rel, text) => { const p = path.join(root, ...rel.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
  // The Engine's parts of the exchange, each with a file in it.
  const zip = 'engine update bytes';
  put(place + '/Engine updates/PiRaiders-Engine-9.9.9.zip', zip);
  put(place + '/Engine updates/manifest.json', '{"version":"9.9.9"}');
  put(place + '/To Engine/slides.json', '{}');
  put(place + '/From Engine/' + OTHER + '/reports/r1-s0000000001.json', '{}');
  put('AppData/Data exports/made-up.csv', 'made up');
  fs.mkdirSync(path.join(root, ...place.split('/'), 'From Engine', LEAF, 'reports'), { recursive: true });
  const s = jobs.defaultSettings('arena_laptop');
  s.jobs.hype_videos.folder = hype;
  s.jobs.logos.folder = logos;
  store.saveSettings(dir, s);
  const entry = (o) => {
    const bytes = Buffer.from(o.text);
    return { fileKey: o.fileKey, version: 1, kind: o.kind || 'video', tags: o.kind === 'logo' ? [] : ['hype'],
      button: o.kind === 'logo' ? null : { buttonKey: o.buttonKey, buttonName: 'Opening hype', fileName: o.name },
      suggestedFileName: null, teamCode: o.kind === 'logo' ? 'ROW' : null, drivePath: o.drivePath,
      size: bytes.length, md5: md5(bytes), sha256: sha(bytes), eventKeys: [], sendNow: null };
  };
  const hypeText = 'opening hype';
  put('Hype Videos/Opening hype.mp4', hypeText);
  put('Logos/ROW.png', 'row logo');
  const files = [
    entry({ fileKey: 'EF0012', buttonKey: 'BB0003', name: 'hype-opening.mp4', drivePath: 'Hype Videos/Opening hype.mp4', text: hypeText }),
    entry({ fileKey: 'EF0013', kind: 'logo', drivePath: 'Logos/ROW.png', text: 'row logo' }),
    // A list that names the Engine's update (a mistake, or a list someone else wrote): bytes and checksums match.
    entry({ fileKey: 'EF0014', buttonKey: 'BB0004', name: 'hype-zip.mp4', drivePath: place + '/Engine updates/PiRaiders-Engine-9.9.9.zip', text: zip }),
    entry({ fileKey: 'EF0015', buttonKey: 'BB0005', name: 'hype-slides.mp4', drivePath: place.toLowerCase() + '/To Engine/slides.json', text: '{}' }),
    entry({ fileKey: 'EF0016', buttonKey: 'BB0006', name: 'hype-csv.mp4', drivePath: 'AppData/Data exports/made-up.csv', text: 'made up' }),
  ];
  const doc = { contractVersion: 'piraiders-board-list/1', boardKey: 'BD0001', boardName: 'East gym', schoolYear: '2026-2027', listSequence: 4,
    publishedAt: '2026-12-04T15:00:00-06:00', windows: [], files };
  put(place + '/To Boards/BD0001/list.json', JSON.stringify(doc, null, 2));
  return { base, root, dir, hype, logos, settings: s, setup: { setupVersion: 1, root, boards: ['BD0001'], installationId: LEAF } };
}

// What the courier may touch under the PiRaiders folder: To Boards, its own report folder, the media its lists name
// (only the ones in its own places); a folder on the way to one of those only by looking at that folder itself.
function allowedUnder(root, place = EX) {
  const ex = path.join(root, ...place.split('/'));
  const looked = [path.join(root, 'AppData', EX), path.join(root, EX), path.join(root, 'AppData', EX, 'To Boards'), path.join(root, EX, 'To Boards')];
  const inside = [path.join(ex, 'To Boards'), path.join(ex, 'From Engine', LEAF),
    path.join(root, 'Hype Videos', 'Opening hype.mp4'), path.join(root, 'Logos', 'ROW.png')];
  const isIn = (p, f) => p === f || p.startsWith(f + path.sep);
  return ({ op, p }) => {
    if (!isIn(p, root)) return true;                                   // not the PiRaiders folder: the courier's own
    if (inside.some(f => isIn(p, f))) return true;
    if (ON_THE_WAY.has(op) && looked.includes(p)) return true;
    return ON_THE_WAY.has(op) && inside.some(f => isIn(f, p));         // a folder on the way, looked at itself only
  };
}
const ENGINE_PARTS = (root, place = EX) => [path.join(root, ...place.split('/'), 'Engine updates'), path.join(root, ...place.split('/'), 'To Engine'),
  path.join(root, ...place.split('/'), 'From Engine', OTHER), path.join(root, 'AppData', 'Data exports')];

function fakeDpapi() { return (mode, b64) => Promise.resolve(Buffer.from(b64, 'base64').reverse().toString('base64')); }

for (const place of [EX, 'AppData/' + EX]) test('C-034, C-040: a whole pass, the setup screen\'s look and the practice run open nothing of the Engine\'s (' + place + ')', async () => {
  const w = world(place);
  const valid = machine.makeListValidator();
  const failed = [];
  const s = spy();
  try {
    // The guided setup's look at the folder, once this machine has its own folder in From Engine.
    assert.equal(guided.rootOk(w.root), true);
    assert.deepEqual((await guided.findBoards(w.root, { valid })).map(b => b.boardKey), ['BD0001']);
    assert.deepEqual(rule.pickLeaf(await guided.findLeaves(w.root, LEAF), LEAF), { ok: true, installationId: LEAF });
    // The practice run.
    const states = jobs.JOB_IDS.map(id => ({ job: id, state: jobs.jobState(w.settings.jobs[id], { exists: true, writable: true }) }));
    const pr = await guided.practice({ dir: w.dir, plan: { root: w.root, boards: ['BD0001'] }, settings: w.settings, states, valid, nowMs: NOW,
      hooks: { freeBytes: () => 5e9, dev: () => 1 } });
    assert.deepEqual(pr.items.map(i => i.state).sort(), ['copy', 'copy', 'outside', 'outside', 'outside']);
    assert.match(rule.practiceScreen({ settings: w.settings, ...pr, nowMs: NOW }).lines.join(' '), /Would skip 3 \(in a Drive folder the courier never opens\)\./);
    // A delivery pass with the real report writer.
    const pass = createPass({ dir: w.dir, now: () => NOW, loadSetup: () => ({ setup: w.setup, problem: null }), valid,
      hooks: { copy: { freeBytes: () => 1e12, fileInUse: () => false }, freeBytes: () => 5e9 },
      makeReports: leaf => {
        const real = createReports({ leaf, dir: w.dir, version: '0.1.0', trusted: { nowMs: () => NOW, offsetMinutes: () => -360,
          setTimeout: () => null, clearTimeout: () => {}, keyStore: dpapiKeyStore({ dir: path.join(w.dir, STATE_DIR), run: fakeDpapi(), randomUUID: () => crypto.randomUUID() }) } });
        return { ...real, deliveryFailed: (d, code) => { failed.push({ fileKey: d.fileKey, code }); return real.deliveryFailed(d, code); } };
      } });
    const r = await pass.runOnce();
    assert.equal(r.delivered, 2, 'the hype video and the logo');
  } finally { s.stop(); }
  assert.equal(fs.readFileSync(path.join(w.hype, 'hype-opening.mp4'), 'utf8'), 'opening hype');
  assert.ok(!fs.existsSync(path.join(w.hype, 'hype-zip.mp4')) && !fs.existsSync(path.join(w.hype, 'hype-slides.mp4')), 'nothing of the Engine\'s copied');
  assert.deepEqual(failed.map(f => [f.fileKey, f.code]).sort(), [['EF0014', 'FOLDER_MISSING'], ['EF0015', 'FOLDER_MISSING'], ['EF0016', 'FOLDER_MISSING']]);
  // No call of any kind reached the Engine's parts; every call under the PiRaiders folder was to the courier's own.
  const engine = ENGINE_PARTS(w.root, place);
  assert.deepEqual(s.seen.filter(c => engine.some(f => c.p === f || c.p.startsWith(f + path.sep))), []);
  assert.deepEqual(s.seen.filter(c => !allowedUnder(w.root, place)(c)), []);
  assert.ok(s.seen.some(c => c.p === path.join(w.root, 'Hype Videos', 'Opening hype.mp4') && c.op === 'open'), 'the spy sees the media opened');
});

test('C-034: other folders in From Engine are listed only while this machine has none of its own (pairing), by name', async () => {
  const w = world();
  const s = spy();
  let leaves;
  try { leaves = await guided.findLeaves(w.root, null); } finally { s.stop(); }
  assert.deepEqual(leaves.map(l => [l.name, l.used]).sort(), [[OTHER, true], [LEAF, false]]);
  const opened = s.seen.filter(c => /^(open|readFile|createReadStream|openSync|readFileSync|copyFile)/.test(c.op));
  assert.deepEqual(opened, [], 'names only: no file in them is opened');
  // Its own folder gone (removed in Drive): pairing looks again.
  fs.rmSync(path.join(w.root, EX, 'From Engine', LEAF), { recursive: true });
  assert.deepEqual((await guided.findLeaves(w.root, LEAF)).map(l => l.name), [OTHER]);
});

test('C-034: only To Boards is the courier\'s in the exchange; media anywhere else under the PiRaiders folder is the list\'s', () => {
  for (const p of ['Hype Videos/2026-2027/Opening hype.mp4', 'Logos/ROW.png', EX + '/To Boards/BD0001/colours.json', 'Event Files/EV0101/Welcome.png',
    'PiRaiders Broadcast Exchange copy/x.mp4']) assert.equal(core.ownPlace(p), true, p);
  for (const p of [EX + '/Engine updates/PiRaiders-Engine-9.9.9.zip', EX + '/To Engine/slides.json', EX + '/From Engine/' + OTHER + '/reports/r1-s0000000001.json',
    'piraiders broadcast exchange/ENGINE UPDATES/a.zip', EX + '/list.json', EX + '/To Boards', EX + '/to boards']) assert.equal(core.ownPlace(p), false, p);
  assert.equal(core.ownPlace(EX + '/to boards/BD0001/colours.json'), true, 'Windows names: case doesn\'t count');
  assert.equal(core.ownPlace(null), false);
});

test('C-034: the window says to use Stream files, and one quiet line only when the folder is a Mirror files copy', () => {
  assert.equal(jobs.driveSetting('C:\\Users\\coach\\My Drive\\PiRaiders', 'win32'), 'mirror');
  assert.equal(jobs.driveSetting('c:\\users\\coach\\my drive', 'win32'), 'mirror');
  for (const r of ['G:\\My Drive\\PiRaiders', 'D:\\My Drive\\PiRaiders', 'C:\\Users\\coach\\Google Drive\\My Drive\\PiRaiders', 'D:\\Media\\PiRaiders', null])
    assert.equal(jobs.driveSetting(r, 'win32'), null, String(r) + ': can\'t be told, nothing said');
  assert.equal(jobs.driveSetting('/Users/coach/My Drive/PiRaiders', 'linux'), null);
  const s = jobs.defaultSettings('arena_laptop');
  const states = jobs.JOB_IDS.map(id => ({ job: id, state: 'ok' }));
  assert.equal(tray.jobsScreen(s, null, states, null, { root: 'C:\\Users\\coach\\My Drive\\PiRaiders', platform: 'win32' }).driveNote, tray.DRIVE_WORDS.mirror);
  assert.equal(tray.jobsScreen(s, null, states, null, { root: 'G:\\My Drive\\PiRaiders', platform: 'win32' }).driveNote, null);
  assert.equal(tray.jobsScreen(s, null, states).driveNote, null);
  assert.match(tray.DRIVE_WORDS.mirror, /Mirror files.*Stream files.*works either way\.$/);
  // The button it names is the one the window shows: the note only shows once a folder is chosen, so step 1 reads Change….
  assert.match(tray.DRIVE_WORDS.mirror, /press Change… next to the PiRaiders folder in Set up this machine/);
  assert.ok(!/choose the PiRaiders folder again/.test(tray.DRIVE_WORDS.mirror));
  const draft = { draftVersion: 1, root: 'C:\\Users\\coach\\My Drive\\PiRaiders', boards: [], installationId: null };
  const sc = rule.setupScreen({ settings: s, settingsProblem: null, states, draft, done: false, found: [], rootOk: true, paired: null, platform: 'win32' });
  assert.equal(sc.driveHint, 'Google Drive on this computer should be set to Stream files, so only the media this machine plays is kept on it.');
  assert.equal(sc.driveNote, tray.DRIVE_WORDS.mirror);
  assert.equal(rule.setupScreen({ settings: s, settingsProblem: null, states, draft: { ...draft, root: 'G:\\My Drive\\PiRaiders' }, done: false, found: [], rootOk: true, paired: null, platform: 'win32' }).driveNote, null);
  // The page shows both; the checklist says which setting to use.
  const page = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'ui', 'window.html'), 'utf8');
  assert.ok(page.includes('sc.driveHint') && (page.match(/sc\.driveNote/g) || []).length >= 4);
  assert.ok(page.includes("sc.root ? 'Change…' : 'Choose…'"), 'step 1\'s button, as the mirror note names it');
  const list = fs.readFileSync(path.join(__dirname, '..', 'OPERATOR-CHECKLIST.md'), 'utf8');
  assert.match(list, /Set it to \*\*Stream files\*\*/);
});
