'use strict';
// C-019: the guided setup (which machine, pair it, point the folders, practice run) and the practice run in the tray.
// Everything here is made up.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), http = require('http');
const jobs = require('../src/core/jobs.js');
const tray = require('../src/core/tray.js');
const rule = require('../src/core/setup.js');
const store = require('../src/machine/settings.js');
const setupStore = require('../src/machine/setup.js');
const guided = require('../src/machine/guided.js');
const { decodePairingCode } = require('../vendor/engine/exchange-report.cjs');
const { readPairingCode } = require('../src/core/pairing-code.js');
const { startUi } = require('../src/app/ui.js');
const logfmt = require('../src/app/log.js');

const NOW = Date.parse('2026-12-04T15:00:00-06:00');
const HOUR = 3600e3;
const LEAF = '6a1f0b2c-7d3e-4f5a-9b6c-1d2e3f4a5b6c', LEAF2 = '2b3c4d5e-6f70-4182-a3b4-c5d6e7f8a9b0', LEAF3 = '7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f';
const iso = ms => new Date(ms - 6 * 3600e3).toISOString().slice(0, 19) + '-06:00';
const md5 = b => crypto.createHash('md5').update(b).digest('hex');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

// RFC 4648 base32 of 32 bytes: 52 characters, shown in groups of four as the Scheduler shows it.
// The Scheduler's one code: the 52 characters, then the group with the key's number and its check.
function oneCode(code, n) {
  const body = code.replace(/ /g, ''), bits = n * 64 + (crypto.createHash('sha256').update('piraiders-pairing/1:' + body + ':k' + n).digest()[0] >> 2);
  return code + ' ' + [15, 10, 5, 0].map(i => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[(bits >> i) & 31]).join('');
}
function codeOf(bytes) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  bits = bits.padEnd(260, '0');
  let out = '';
  for (let i = 0; i < 260; i += 5) out += A[parseInt(bits.slice(i, i + 5), 2)];
  return out.match(/.{1,4}/g).join(' ');
}

function memLog() {
  const lines = [];
  const log = (code, ...counts) => { lines.push(logfmt.format(NOW, code, counts)); };
  log.lines = lines;
  log.codes = () => lines.map(l => l.split(' ')[1]);
  return log;
}

// A key store that keeps what it was given, as DPAPI would (in memory only).
function memKeyStore() {
  const kept = [];
  return { kept, write: async ({ keyId, secret }) => { kept.push({ keyId, secret: Buffer.from(secret) }); }, read: async () => { const k = kept[kept.length - 1]; return k ? { keyId: k.keyId, secret: Buffer.from(k.secret) } : null; } };
}

const entry = o => {
  const bytes = Buffer.from(o.text);
  return { fileKey: o.fileKey || 'EF0012', version: o.version || 1, kind: o.kind || 'video', tags: o.tags || ['hype'],
    button: o.kind === 'logo' || o.kind === 'data' ? null : { buttonKey: o.buttonKey || 'BB0003', buttonName: 'Opening hype', fileName: o.name || 'hype-opening.mp4' },
    suggestedFileName: null, teamCode: o.kind === 'logo' ? (o.team || 'ROW') : null,
    drivePath: o.drivePath || 'Hype Videos/' + (o.name || 'hype-opening.mp4'),
    size: bytes.length, md5: md5(bytes), sha256: sha(bytes), eventKeys: o.eventKeys || [], sendNow: null, text: o.text };
};

// A made-up machine: the PiRaiders folder as Drive for desktop shows it, the courier's folder, two job folders.
function machineWorld() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'courier-setup-'));
  const root = path.join(base, 'My Drive', 'PiRaiders'), dir = path.join(base, 'courier');
  const hype = path.join(base, 'Hype Folder Marker'), stills = path.join(base, 'Stills Folder Marker'), logos = path.join(base, 'Logo Folder Marker');
  for (const d of [root, dir, hype, stills, logos]) fs.mkdirSync(d, { recursive: true });
  const w = { base, root, dir, hype, stills, logos };
  w.list = (boardKey, boardName, files, windows = []) => {
    for (const f of files) {
      const p = path.join(root, ...f.drivePath.split('/'));
      fs.mkdirSync(path.dirname(p), { recursive: true });
      if (!f.notSynced) fs.writeFileSync(p, f.text);
    }
    const doc = { contractVersion: 'piraiders-board-list/1', boardKey, boardName, schoolYear: '2026-2027', listSequence: 3,
      publishedAt: '2026-12-04T15:00:00-06:00', windows, files: files.map(({ text, notSynced, ...e }) => e) };
    const p = path.join(root, 'PiRaiders Broadcast Exchange', 'To Boards', boardKey, 'list.json');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(doc, null, 2));
  };
  w.leaf = (name, used) => {
    const p = path.join(root, 'PiRaiders Broadcast Exchange', 'From Engine', name, 'reports');
    fs.mkdirSync(p, { recursive: true });
    if (used) fs.writeFileSync(path.join(p, 'r1-s0000000001.json'), '{}');
  };
  return w;
}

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

// The window as the worker builds it, with the picker answering what the test says and a made-up key store.
async function openWindow(w, { keyStore = memKeyStore(), now = NOW } = {}) {
  const log = memLog(), opened = [], told = { paired: 0, resumed: 0 };
  // No tray in tests: the folder picker answers what pick.answer says.
  const pick = { answer: { ok: false, code: 'CANCELLED' } };
  const ui = startUi({ dir: w.dir, log, trayCommand: null, now: () => now, opener: u => { opened.push(u); return true; },
    resume: () => told.resumed++, onPaired: () => told.paired++, guideHooks: { keyStore }, picker: async () => pick.answer });
  await ui.start();
  ui.show('setup');
  const port = ui.window.port(), key = opened[0].split('/')[3];
  const own = `http://127.0.0.1:${port}`;
  return {
    ui, log, opened, told, keyStore, pick, port, key,
    get: p => req(port, 'GET', `/${key}/api/${p}`).then(r => r.json),
    post: (p, body = {}) => req(port, 'POST', `/${key}/api/${p}`, { origin: own, body }).then(r => r.json),
    close: () => ui.stop(),
  };
}

// ---- the core ----

test('setup: the four steps, each done only when its part is chosen; Start delivering waits for every folder', () => {
  const states = s => jobs.JOB_IDS.map(id => ({ job: id, state: jobs.jobState(s.jobs[id], { exists: true, writable: true }) }));
  const none = jobs.defaultSettings(null);
  let sc = rule.setupScreen({ settings: none, settingsProblem: null, states: states(none), draft: null, done: false, found: [], rootOk: false, paired: null });
  assert.deepEqual(sc.machines.map(m => m.label), ['Arena laptop', 'Stadium Daktronics PC', 'TriCaster', '3Play']);
  assert.deepEqual(sc.steps, { 1: false, 2: false, 3: false });
  assert.equal(sc.canStart, false);
  assert.equal(sc.startProblem, 'Choose which machine this is first (step 1).');
  assert.match(sc.boardsHint, /^Tick the playback systems this machine serves/);
  for (const t of ['tricaster', 'replay']) {
    const own = rule.setupScreen({ settings: jobs.defaultSettings(t), settingsProblem: null, states: states(jobs.defaultSettings(t)), draft: null, done: false, found: [], rootOk: false, paired: null });
    assert.match(own.boardsHint, /^Tick only this machine’s own name.*Pair… on its row in the Scheduler first/);
    assert.deepEqual([own.jobs.map(j => j.name), own.canStart], [['Videos', 'Game-night stills'], false]);
  }
  const s = jobs.defaultSettings('arena_laptop');
  const draft = { draftVersion: 1, root: 'G:\\My Drive\\PiRaiders', boards: ['BD0001'], installationId: null };
  const found = [{ boardKey: 'BD0001', boardName: 'East gym' }, { boardKey: 'BD0002', boardName: null }];
  sc = rule.setupScreen({ settings: s, settingsProblem: null, states: states(s), draft, done: false, found, rootOk: true, paired: null });
  assert.equal(sc.machines[0].chosen, true);
  assert.deepEqual(sc.boards, [{ boardKey: 'BD0001', name: 'East gym', ticked: true }, { boardKey: 'BD0002', name: 'Playback system BD0002 (its list can’t be read yet)', ticked: false }]);
  assert.deepEqual(sc.jobs.map(j => j.name), ['Videos', 'Game-night stills', 'Logos'], 'the arena laptop\'s default jobs');
  assert.deepEqual(sc.steps, { 1: true, 2: false, 3: false });
  assert.equal(sc.canStart, false);
  assert.equal(sc.startProblem, 'Choose a folder for every job that is on first (step 3).');
  for (const id of jobs.JOB_IDS) s.jobs[id].folder = 'D:\\Arena\\' + id;
  sc = rule.setupScreen({ settings: s, settingsProblem: null, states: states(s), draft: { ...draft, installationId: LEAF }, done: false, found, rootOk: true, paired: { keyId: 'k2' } });
  assert.deepEqual(sc.steps, { 1: true, 2: true, 3: true });
  assert.deepEqual(sc.paired, { keyId: 'k2' });
  assert.equal(sc.canStart, true, 'pairing is not needed to start (deliveries work; reports wait for it)');
  sc = rule.setupScreen({ settings: s, settingsProblem: null, states: states(s), draft: { ...draft, boards: [] }, done: false, found, rootOk: true, paired: null });
  assert.equal(sc.startProblem, 'Tick at least one playback system this machine serves (step 1).');
  sc = rule.setupScreen({ settings: s, settingsProblem: null, states: states(s), draft, done: false, found, rootOk: false, paired: null });
  assert.match(sc.rootProblem, /isn’t the PiRaiders folder/);
  assert.equal(sc.steps[1], false);
  sc = rule.setupScreen({ settings: none, settingsProblem: 'SETTINGS_INVALID', states: [], draft, done: false, found, rootOk: true, paired: null });
  assert.match(sc.settingsProblem, /Choose the machine again/);
  assert.ok(sc.machines.every(m => !m.chosen));
});

test('setup: which folder in From Engine is this machine\'s: the one not used yet, or the one already paired; never a guess', () => {
  assert.deepEqual(rule.pickLeaf([{ name: LEAF, used: false }, { name: LEAF2, used: true }], null), { ok: true, installationId: LEAF });
  assert.deepEqual(rule.pickLeaf([{ name: LEAF2, used: true }], null), { ok: false, code: 'NO_LEAF' });
  assert.deepEqual(rule.pickLeaf([], null), { ok: false, code: 'NO_LEAF' });
  assert.deepEqual(rule.pickLeaf([{ name: LEAF, used: false }, { name: LEAF3, used: false }], null), { ok: false, code: 'SEVERAL_LEAVES' });
  assert.deepEqual(rule.pickLeaf([{ name: LEAF, used: false }, { name: LEAF2, used: true }], LEAF2), { ok: true, installationId: LEAF2 }, 'pairing again keeps its folder');
  assert.deepEqual(rule.pickLeaf([{ name: 'Not A Leaf', used: false }, { name: LEAF.toUpperCase(), used: false }], null), { ok: false, code: 'NO_LEAF' });
  assert.deepEqual(rule.pickBoards(['BD0002', 'BD0001'], [{ boardKey: 'BD0001' }, { boardKey: 'BD0002' }]), ['BD0001', 'BD0002']);
  assert.equal(rule.pickBoards(['BD0009'], [{ boardKey: 'BD0001' }]), null, 'only boards found under To Boards');
  assert.equal(rule.pickBoards(['BD0001', 'BD0001'], [{ boardKey: 'BD0001' }]), null);
  assert.equal(rule.pickBoards(Array.from({ length: 9 }, (_, i) => 'BD000' + i), Array.from({ length: 9 }, (_, i) => ({ boardKey: 'BD000' + i }))), null, 'at most 8');
  assert.equal(rule.checkDraft({ draftVersion: 1, root: null, boards: [], installationId: null, code: 'x' }), null, 'nothing else ever rides in the draft');
  assert.deepEqual(rule.checkDraft(rule.emptyDraft()), rule.emptyDraft());
});

test('practice run: what it would copy (files, size, space after) and skip, in his words', () => {
  assert.deepEqual(['0', '512', '1023', '1024', '1536', String(350 * 1024 * 1024), String(2.4 * 1024 ** 3)].map(Number).map(rule.sizeWords),
    ['0 bytes', '512 bytes', '1023 bytes', '1 KB', '1.5 KB', '350 MB', '2.4 GB']);
  const s = jobs.defaultSettings('arena_laptop');
  const items = [
    { job: 'hype_videos', savedAs: 'hype-opening.mp4', size: 2 * 1024 ** 3, state: 'copy' },
    { job: 'game_night_stills', savedAs: 'senior-night.png', size: 400 * 1024 ** 2, state: 'copy' },
    { job: 'logos', savedAs: 'ROW.png', size: 1024, state: 'there' },
    { job: 'hype_videos', savedAs: 'tonight.mp4', size: 5, state: 'game' },
    ...Array.from({ length: 12 }, () => ({ job: null, savedAs: null, size: 0, state: 'other_board' })),
  ];
  const sc = rule.practiceScreen({ settings: s, items, drives: [{ jobs: ['hype_videos', 'game_night_stills'], freeBytes: Math.round(63.4 * 1024 ** 3) }], folders: { hype_videos: 'D:\\Arena\\Hype Videos' }, nowMs: NOW });
  assert.deepEqual(sc.lines, ['Would copy 2 files, 2.4 GB.', 'Already here: 1 file.', 'Waiting for a game to end: 1 file.', 'Would skip 12 (other playback systems).']);
  assert.equal(sc.jobs[0].words, 'Would copy 1 file, 2 GB. Space after: 61 GB.', 'the space after counts both jobs on that drive');
  assert.equal(sc.jobs[0].folder, 'D:\\Arena\\Hype Videos');
  assert.deepEqual(sc.jobs[0].files, [{ name: 'hype-opening.mp4', size: '2 GB' }]);
  assert.equal(sc.short, false);
  assert.equal(sc.note, 'A practice run only looks: nothing was copied.');
  const tight = rule.practiceScreen({ settings: s, items, drives: [{ jobs: ['hype_videos'], freeBytes: 1024 ** 3 }, { jobs: ['game_night_stills'], freeBytes: null }], folders: {}, nowMs: NOW });
  assert.equal(tight.jobs[0].words, 'Would copy 1 file, 2 GB. Not enough space for all of it: 1 GB more is needed. The nearest games come first.');
  assert.equal(tight.jobs[1].words, 'Would copy 1 file, 400 MB.');
  assert.equal(tight.short, true);
  assert.deepEqual(rule.practiceScreen({ settings: s, items: [], drives: [], folders: {}, nowMs: NOW }).lines, ['Nothing to copy right now.']);
});

test('tray: red "Not set up yet" until Start delivering wrote setup.json, even with every folder chosen; Practice run can be clicked', () => {
  const s = jobs.defaultSettings('arena_laptop');
  const ok = jobs.JOB_IDS.map(id => ({ job: id, state: s.jobs[id].on ? 'ok' : 'off' }));
  assert.deepEqual(tray.trayState(s, null, ok, null, { setupDone: false }), { colour: 'red', reason: 'Not set up yet', problems: 1 });
  assert.equal(tray.trayState(s, null, ok, null, { setupDone: true }).colour, 'green');
  assert.equal(tray.trayState(s, null, ok, null, {}).colour, 'green', 'callers that don\'t know (the Engine\'s module) stay as they were');
  assert.equal(tray.trayView(s, null, ok).items.find(i => i.id === 'practice').enabled, true);
  assert.ok(tray.SCREEN_IDS.includes('setup') && !tray.MENU_IDS.includes('setup'));
});

// ---- the whole guided setup through the window ----

test('guided setup: first start opens on it; machine, PiRaiders folder, boards, pairing, folders, practice, Start delivering', async () => {
  const w = machineWorld();
  w.list('BD0001', 'East gym', [entry({ text: 'hype video one' }), entry({ fileKey: 'LG0001', kind: 'logo', tags: [], text: 'a logo', drivePath: 'Logos/ROW.png' })]);
  w.list('BD0002', 'Stadium', [entry({ fileKey: 'EF0099', text: 'stadium hype', name: 'stadium.mp4', buttonKey: 'BB0009' })]);
  w.leaf(LEAF2, true);    // the stadium PC's Engine, already reporting
  w.leaf(LEAF, false);    // this machine's, made by Pair… in the Scheduler
  const code = codeOf(crypto.randomBytes(32));
  const win = await openWindow(w);
  try {
    assert.match(win.opened[0], /#setup$/);
    let sc = (await win.get('jobs')).screen;
    assert.equal(sc.setupNeeded, true);
    assert.equal(sc.status, 'Not set up yet');

    // Step 1: which machine (its default jobs on), the PiRaiders folder (checked), the boards (named by their lists).
    let r = await win.post('setup/machine', { machineType: 'arena_laptop' });
    assert.equal(r.ok, true);
    assert.deepEqual(store.loadSettings(w.dir).settings, jobs.defaultSettings('arena_laptop'));
    win.pick.answer = ({ ok: true, folder: w.base });
    r = await win.post('setup/root');
    assert.deepEqual([r.ok, r.code], [false, 'NOT_PIRAIDERS'], 'a folder without the exchange inside is refused');
    assert.equal(guided.loadDraft(w.dir).root, null);
    win.pick.answer = ({ ok: true, folder: w.root });
    r = await win.post('setup/root');
    assert.equal(r.ok, true);
    assert.deepEqual(r.screen.boards.map(b => b.name), ['East gym', 'Stadium']);
    r = await win.post('setup/boards', { boards: ['BD0009'] });
    assert.equal(r.ok, false, 'a board that isn\'t there');
    r = await win.post('setup/boards', { boards: ['BD0001'] });
    assert.equal(r.ok, true);
    assert.equal(r.screen.steps[1], true);
    assert.equal(fs.existsSync(path.join(w.dir, setupStore.FILE)), false, 'nothing delivered before Start delivering');

    // Step 2: pair. Bad key number, bad code: refused, nothing kept.
    r = await win.post('setup/pair', { keyId: 'one', code });
    assert.deepEqual([r.ok, r.code, r.words], [false, 'BAD_KEY_NUMBER', 'Type the key number the Scheduler shows with the code, like k1.']);
    r = await win.post('setup/pair', { code });
    assert.deepEqual([r.ok, r.code, r.words], [false, 'REPORT_PAIRING_KEY_NEEDED', 'This code is from an older Scheduler. Type the key number shown with it too, like k1.']);
    r = await win.post('setup/pair', { code: oneCode(code, 7).replace(/.$/, c => c === 'A' ? 'B' : 'A') });
    assert.deepEqual([r.ok, r.code], [false, 'REPORT_PAIRING_CODE_INVALID'], 'the check in the last group');
    r = await win.post('setup/pair', { keyId: 'k1', code: code.slice(0, 20) });
    assert.deepEqual([r.ok, r.code], [false, 'REPORT_PAIRING_CODE_INVALID']);
    assert.equal(win.keyStore.kept.length, 0);
    r = await win.post('setup/pair', { keyId: '', code: oneCode(code, 1).toLowerCase() });
    assert.deepEqual([r.ok, r.code], [true, 'PAIRED']);
    assert.equal(r.words, 'Paired. The code is kept safe on this machine and isn’t shown again.');
    assert.deepEqual(win.keyStore.kept.map(k => k.keyId), ['k1']);
    assert.ok(win.keyStore.kept[0].secret.equals(decodePairingCode(code)), 'the key store got the 32 bytes');
    assert.equal(guided.loadDraft(w.dir).installationId, LEAF, 'the empty folder in From Engine is this machine\'s');
    assert.equal(win.told.paired, 1, 'the pass is told to read the new key');
    // The folder is claimed at once: this machine's first courier_heartbeat, signed with the new key, is in it.
    const reports = path.join(w.root, 'PiRaiders Broadcast Exchange', 'From Engine', LEAF, 'reports');
    const files = fs.readdirSync(reports);
    assert.equal(files.length, 1);
    const hb = JSON.parse(fs.readFileSync(path.join(reports, files[0]), 'utf8'));
    assert.deepEqual([hb.contractVersion, hb.kind, hb.installationId, hb.auth.keyId, hb.courier.boards], ['piraiders-engine-report/2', 'courier_heartbeat', LEAF, 'k1', []]);

    // Step 3: point the folders (the Jobs screen's picker).
    assert.equal(r.screen.canStart, false);
    for (const [id, folder] of [['hype_videos', w.hype], ['game_night_stills', w.stills], ['logos', w.logos]]) {
      win.pick.answer = ({ ok: true, folder });
      assert.equal((await win.post('jobs/' + id + '/folder')).ok, true);
    }
    sc = (await win.get('setup')).screen;
    assert.deepEqual(sc.steps, { 1: true, 2: false, 3: true }, 'paired needs the key file on disk; the made-up store keeps none');
    assert.equal(sc.canStart, true);

    // Step 4: the practice run lists, copies nothing.
    const before = [w.hype, w.stills, w.logos].map(d => fs.readdirSync(d).length);
    const p = (await win.get('practice')).screen;
    assert.deepEqual(p.lines, ['Would copy 2 files, 20 bytes.', 'Would skip 1 (other playback systems).']);
    assert.deepEqual(p.jobs.map(j => [j.name, j.files.map(f => f.name)]), [['Videos', ['hype-opening.mp4']], ['Logos', ['ROW.png']]]);
    assert.deepEqual([w.hype, w.stills, w.logos].map(d => fs.readdirSync(d).length), before, 'nothing copied');

    r = await win.post('setup/start');
    assert.deepEqual([r.ok, r.code], [true, 'STARTED']);
    assert.deepEqual(setupStore.loadSetup(w.dir).setup, { setupVersion: 1, root: w.root, boards: ['BD0001'], installationId: LEAF });
    assert.equal(fs.existsSync(path.join(w.dir, guided.DRAFT)), false);
    assert.equal(win.told.resumed >= 2, true, 'a pass runs at once (after pairing and after Start delivering)');
    assert.equal((await win.get('jobs')).screen.setupNeeded, false);
    assert.equal(r.screen.done, true);

    // Hard rule 3 and C-007: the code is in no file, no log line and no answer.
    const all = [];
    const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const q = path.join(d, e.name); if (e.isDirectory()) walk(q); else all.push(fs.readFileSync(q, 'latin1')); } };
    walk(w.base);
    const bare = code.replace(/ /g, '');
    for (const t of all) { assert.ok(!t.includes(bare) && !t.toLowerCase().includes(bare.toLowerCase()) && !t.includes(code), 'the code is in no file'); }
    for (const l of win.log.lines) { assert.match(l, logfmt.LINE); assert.ok(!/Marker|PiRaiders|East|ROW|hype|BD0/i.test(l), l); }
    assert.deepEqual(win.log.codes().filter(c => /^(SETUP|PAIR|PRACTICE)/.test(c)),
      ['SETUP_MACHINE', 'SETUP_ROOT_REFUSED', 'SETUP_ROOT_SET', 'SETUP_BOARDS', 'PAIR_REFUSED', 'PAIR_REFUSED', 'PAIR_REFUSED', 'PAIR_REFUSED', 'PAIRED', 'PRACTICE', 'SETUP_DONE']);
  } finally { await win.close(); }
});

test('guided setup: pairing finds no folder, or several, and keeps nothing; pairing again keeps its folder', async () => {
  const w = machineWorld();
  w.list('BD0001', 'East gym', [entry({ text: 'hype' })]);
  guided.saveDraft(w.dir, { draftVersion: 1, root: w.root, boards: ['BD0001'], installationId: null });
  const code = codeOf(crypto.randomBytes(32));
  const win = await openWindow(w);
  try {
    let r = await win.post('setup/pair', { keyId: 'k1', code });
    assert.deepEqual([r.ok, r.code], [false, 'NO_LEAF']);
    assert.match(r.words, /Press Pair… on this machine’s row in the Scheduler/);
    w.leaf(LEAF, false); w.leaf(LEAF3, false);
    r = await win.post('setup/pair', { keyId: 'k1', code });
    assert.deepEqual([r.ok, r.code], [false, 'SEVERAL_LEAVES']);
    assert.equal(win.keyStore.kept.length, 0, 'nothing kept when its folder can\'t be told');
    assert.equal(guided.loadDraft(w.dir).installationId, null);
    // Once set up and paired, pairing again (a new code, k2) keeps this machine's folder whatever else is waiting.
    setupStore.saveSetup(w.dir, { setupVersion: 1, root: w.root, boards: ['BD0001'], installationId: LEAF3 });
    r = await win.post('setup/pair', { keyId: 'k2', code: codeOf(crypto.randomBytes(32)) });
    assert.deepEqual([r.ok, r.code], [true, 'PAIRED']);
    assert.equal(setupStore.loadSetup(w.dir).setup.installationId, LEAF3);
  } finally { await win.close(); }
});

test('one pairing code: the Scheduler\'s example gives its key and number; a typing mistake is refused', () => {
  const k2 = 'R45J YHJO JNPW A4MC SOSL LRWX 5D4Q UGZM HVHF 6YDR QKJ2 JNOG 27UA AAFH', body = k2.replace(/ /g, '').slice(0, 52);
  assert.deepEqual({ ...readPairingCode(k2) }, { ok: true, keyId: 'k2', code: body });
  assert.deepEqual({ ...readPairingCode(k2.toLowerCase().replace(/ /g, '-'), 'k9') }, { ok: true, keyId: 'k2', code: body }, 'the code\'s own number counts');
  assert.deepEqual({ ...readPairingCode(body, 'k3') }, { ok: true, keyId: 'k3', code: body }, 'an older Scheduler\'s code with its key number');
  assert.equal(readPairingCode(body).code, 'REPORT_PAIRING_KEY_NEEDED');
  for (const bad of ['', body.slice(1), k2 + 'A', k2.replace('R45J', 'R45K'), k2.replace('AAFH', 'AAFI'), k2.replace('AAFH', 'AAF1'), body + 'AAAA', null]) assert.equal(readPairingCode(bad).code, 'REPORT_PAIRING_CODE_INVALID', String(bad));
});

test('guided setup: the key number goes in the key store\'s file; the key itself only as DPAPI protected it', async () => {
  const w = machineWorld();
  w.list('BD0001', 'East gym', [entry({ text: 'hype' })]);
  w.leaf(LEAF, false);
  guided.saveDraft(w.dir, { draftVersion: 1, root: w.root, boards: ['BD0001'], installationId: null });
  const { dpapiKeyStore } = require('../src/machine/keystore.js');
  // DPAPI's stand-in: "protects" by reversing the bytes (the real round trip runs on the Windows runner, C-007).
  const run = async (mode, b64) => Buffer.from(b64, 'base64').reverse().toString('base64');
  const code = codeOf(crypto.randomBytes(32));
  const win = await openWindow(w, { keyStore: dpapiKeyStore({ dir: path.join(w.dir, 'Reports'), run }) });
  try {
    const r = await win.post('setup/pair', { keyId: ' K4 ', code });
    assert.equal(r.ok, true, r.code);
    assert.deepEqual(guided.pairedKey(w.dir), { keyId: 'k4' });
    assert.deepEqual(r.screen.paired, { keyId: 'k4' });
    assert.equal(r.screen.steps[2], true);
    const kept = fs.readFileSync(path.join(w.dir, 'Reports', 'pairing.dpapi.json'), 'utf8');
    assert.ok(!kept.includes(decodePairingCode(code).toString('base64')), 'never the key in plain');
    assert.ok(!kept.includes(code.replace(/ /g, '')), 'never the code');
  } finally { await win.close(); }
});

test('guided setup: a settings file that doesn\'t read is set aside by his machine choice, never overwritten in place', async () => {
  const w = machineWorld();
  fs.writeFileSync(path.join(w.dir, 'settings.json'), '{ broken');
  const win = await openWindow(w);
  try {
    let sc = (await win.get('setup')).screen;
    assert.match(sc.settingsProblem, /couldn’t be read/);
    const r = await win.post('setup/machine', { machineType: 'stadium_daktronics_pc' });
    assert.equal(r.ok, true);
    assert.deepEqual(store.loadSettings(w.dir), { settings: jobs.defaultSettings('stadium_daktronics_pc'), problem: null });
    const aside = fs.readdirSync(w.dir).filter(n => n.startsWith('settings.json.damaged-'));
    assert.equal(aside.length, 1);
    assert.equal(fs.readFileSync(path.join(w.dir, aside[0]), 'utf8'), '{ broken');
    assert.ok(win.log.codes().includes('SETTINGS_SET_ASIDE'));
    // A second choice changes the jobs and keeps the folders already chosen.
    const s = store.loadSettings(w.dir).settings;
    s.jobs.logos.folder = w.logos;
    store.saveSettings(w.dir, s);
    await win.post('setup/machine', { machineType: 'arena_laptop' });
    sc = store.loadSettings(w.dir).settings;
    assert.deepEqual([sc.machineType, sc.jobs.school_colours.on, sc.jobs.logos.folder], ['arena_laptop', false, w.logos]);
    assert.equal((await win.post('setup/machine', { machineType: 'mainframe' })).ok, false);
    // A TriCaster chosen before it had jobs: pressing it again switches them on. A job he switched off himself stays off.
    const on = () => { const j = store.loadSettings(w.dir).settings.jobs; return jobs.JOB_IDS.filter(id => j[id].on); };
    const old = jobs.defaultSettings('tricaster'); for (const id of jobs.JOB_IDS) old.jobs[id].on = false; old.jobs.hype_videos.folder = w.hype;
    store.saveSettings(w.dir, old);
    assert.equal(rule.startBlock({ settings: old, settingsProblem: null, draft: { root: w.root, boards: ['BD0012'] }, states: [] }), 'NO_JOBS');
    await win.post('setup/machine', { machineType: 'tricaster' });
    assert.deepEqual([on(), store.loadSettings(w.dir).settings.jobs.hype_videos.folder], [['hype_videos', 'game_night_stills'], w.hype]);
    const one = store.loadSettings(w.dir).settings; one.jobs.hype_videos.on = false; store.saveSettings(w.dir, one);
    await win.post('setup/machine', { machineType: 'tricaster' });
    assert.deepEqual(on(), ['game_night_stills']);
  } finally { await win.close(); }
});

test('practice run: copy, already here, a game on, Drive still syncing, no job, other boards; nothing written anywhere', async () => {
  const w = machineWorld();
  const now = NOW;
  const game = { eventKey: 'EV0001', start: iso(now - HOUR), end: iso(now + 2 * HOUR) };
  const there = entry({ fileKey: 'EF0002', text: 'already here', name: 'here.mp4', buttonKey: 'BB0004' });
  fs.writeFileSync(path.join(w.hype, 'here.mp4'), 'already here');
  w.list('BD0001', 'East gym', [
    entry({ text: 'to copy' }),
    there,
    entry({ fileKey: 'EF0003', text: 'tonight', name: 'tonight.mp4', buttonKey: 'BB0005', eventKeys: ['EV0001'] }),
    { ...entry({ fileKey: 'EF0004', text: 'not here yet', name: 'later.mp4', buttonKey: 'BB0006' }), notSynced: true },
    entry({ fileKey: 'EF0005', kind: 'picture', tags: [], text: 'a still, stills off', name: 'plain.jpg', buttonKey: 'BB0007' }), // C-035: any video is taken
  ], [game]);
  w.list('BD0002', 'Stadium', [entry({ fileKey: 'EF0099', text: 'x', name: 'stadium.mp4' }), entry({ fileKey: 'EF0098', text: 'y', name: 's2.mp4', buttonKey: 'BB0010' })]);
  const s = jobs.defaultSettings('arena_laptop');
  s.jobs.hype_videos.folder = w.hype; s.jobs.game_night_stills.on = false; s.jobs.logos.on = false;
  store.saveSettings(w.dir, s);
  setupStore.saveSetup(w.dir, { setupVersion: 1, root: w.root, boards: ['BD0001'], installationId: null });
  const snap = () => { const out = []; const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const q = path.join(d, e.name); if (e.isDirectory()) walk(q); else out.push(q + ':' + fs.statSync(q).mtimeMs); } }; walk(w.base); return out.sort().join('\n'); };
  const win = await openWindow(w, { now });
  try {
    const before = snap();
    const p = (await win.get('practice')).screen;
    assert.deepEqual(p.lines, ['Would copy 1 file, 7 bytes.', 'Already here: 1 file.', 'Waiting for a game to end: 1 file.',
      'Waiting for Google Drive to finish bringing 1 file to this computer.', 'Would skip 2 (other playback systems), 1 (no job on this machine takes them).']);
    assert.equal(p.jobs[0].folder, w.hype);
    assert.match(p.jobs[0].words, /^Would copy 1 file, 7 bytes\. Space after: /);
    assert.equal(snap().replace(/.*logs.*\n?/g, ''), before.replace(/.*logs.*\n?/g, ''), 'a practice run writes nothing but its log line');
    assert.deepEqual(win.log.codes().filter(c => c === 'PRACTICE'), ['PRACTICE']);
    assert.ok(win.log.lines.some(l => / PRACTICE 1 3$/.test(l)));
  } finally { await win.close(); }
  // Not set up: it says so instead of guessing.
  const w2 = machineWorld();
  const win2 = await openWindow(w2);
  try {
    const p = (await win2.get('practice')).screen;
    assert.equal(p.needsSetup, true);
    assert.deepEqual(p.lines, ['Set up this machine first: choose which machine it is, the PiRaiders folder and its playback systems.']);
  } finally { await win2.close(); }
});

test('pairing again: the delivery pass makes its report writer anew, so the next pass signs with the new key', async () => {
  const { createPass } = require('../src/machine/pass.js');
  const w = machineWorld();
  store.saveSettings(w.dir, jobs.defaultSettings('arena_laptop'));
  const made = [], closed = [];
  const writer = n => ({ n, boardListReceived: async () => ({ ok: true }), courierHeartbeat: async () => ({ ok: true }), close: async () => { closed.push(n); } });
  const pass = createPass({ dir: w.dir, now: () => NOW, valid: () => true,
    loadSetup: () => ({ setup: { setupVersion: 1, root: w.root, boards: [], installationId: LEAF }, problem: null }),
    makeReports: leaf => { made.push(leaf); return writer(made.length); } });
  await pass.runOnce();
  await pass.runOnce();
  assert.equal(made.length, 1, 'one writer while nothing changes');
  pass.forgetWriter();
  await pass.runOnce();
  assert.equal(made.length, 2, 'a new writer after pairing');
  assert.deepEqual(closed, [1], 'the old one is closed');
  await pass.stop();
});

test('pairing claims the folder at once: a second machine never pairs into a folder another machine has just paired', async () => {
  const w = machineWorld();
  w.list('BD0001', 'East gym', [entry({ text: 'hype' })]);
  w.leaf(LEAF, false);
  // Machine A pairs, but is not set up or delivering yet.
  const a = { dir: path.join(w.base, 'courier A') };
  guided.saveDraft(a.dir, { draftVersion: 1, root: w.root, boards: ['BD0001'], installationId: null });
  const ra = await guided.pair({ dir: a.dir, root: w.root, current: null, keyId: 'k1', code: codeOf(crypto.randomBytes(32)), keyStore: memKeyStore(), states: [] });
  assert.deepEqual([ra.ok, ra.installationId], [true, LEAF]);
  assert.equal((await guided.findLeaves(w.root)).find(l => l.name === LEAF).used, true, 'A\'s folder is no longer fresh');
  // Machine B, before its own folder has come through Drive: nothing to take, nothing kept.
  const b = { dir: path.join(w.base, 'courier B'), store: memKeyStore() };
  let rb = await guided.pair({ dir: b.dir, root: w.root, current: null, keyId: 'k1', code: codeOf(crypto.randomBytes(32)), keyStore: b.store, states: [] });
  assert.deepEqual([rb.ok, rb.code], [false, 'NO_LEAF']);
  assert.equal(b.store.kept.length, 0);
  // Its folder arrives: B takes that one.
  w.leaf(LEAF3, false);
  rb = await guided.pair({ dir: b.dir, root: w.root, current: null, keyId: 'k1', code: codeOf(crypto.randomBytes(32)), keyStore: b.store, states: [] });
  assert.deepEqual([rb.ok, rb.installationId], [true, LEAF3]);
  // A claim that can't be written (Drive not running): not paired, the folder not taken.
  const c = { dir: path.join(w.base, 'courier C') };
  w.leaf(LEAF2, false);
  const rc = await guided.pair({ dir: c.dir, root: w.root, current: null, keyId: 'k1', code: codeOf(crypto.randomBytes(32)), keyStore: memKeyStore(), states: [], claim: async () => false });
  assert.deepEqual([rc.ok, rc.code], [false, 'CLAIM_FAILED']);
  assert.match(rule.pairWords('CLAIM_FAILED'), /Google Drive/);
});

test('two machines set up the same day: he chooses which fresh folder, each shown with when it was made', async () => {
  const day = Date.parse('2026-12-04T09:00:00');
  const leaves = [{ name: LEAF, used: false, madeMs: day + 6 * HOUR + 2 * 60e3 }, { name: LEAF3, used: false, madeMs: day + 5 * HOUR }, { name: LEAF2, used: true, madeMs: day }];
  assert.deepEqual(rule.leafChoices(leaves, null, day + 7 * HOUR), [{ id: LEAF, made: 'Made today 3:02 pm' }, { id: LEAF3, made: 'Made today 2:00 pm' }]);
  assert.deepEqual(rule.leafChoices(leaves, null, day + 31 * HOUR)[0].made, 'Made yesterday 3:02 pm');
  assert.deepEqual(rule.leafChoices(leaves.slice(1), null, day), [], 'one fresh folder: no choice');
  assert.deepEqual(rule.leafChoices(leaves, LEAF2, day), [], 'already paired: no choice');
  assert.deepEqual(rule.pickLeaf(leaves, null, LEAF3), { ok: true, installationId: LEAF3 });
  assert.deepEqual(rule.pickLeaf(leaves, null, LEAF2), { ok: false, code: 'CHOICE_GONE' }, 'one already used is never taken');
  const w = machineWorld();
  w.list('BD0001', 'East gym', [entry({ text: 'hype' })]);
  w.leaf(LEAF, false); w.leaf(LEAF3, false);
  guided.saveDraft(w.dir, { draftVersion: 1, root: w.root, boards: ['BD0001'], installationId: null });
  const win = await openWindow(w);
  try {
    let sc = (await win.get('setup')).screen;
    assert.deepEqual(sc.leaves.map(l => l.id).sort(), [LEAF, LEAF3].sort());
    assert.ok(sc.leaves.every(l => /^Made /.test(l.made)));
    const code = codeOf(crypto.randomBytes(32));
    let r = await win.post('setup/pair', { keyId: 'k1', code });
    assert.deepEqual([r.ok, r.code], [false, 'SEVERAL_LEAVES']);
    assert.match(r.words, /Choose the one made when you pressed Pair…/);
    assert.equal((await win.post('setup/pair', { keyId: 'k1', code, leaf: 'x'.repeat(37) })).code, 'BAD_REQUEST');
    r = await win.post('setup/pair', { keyId: 'k1', code, leaf: LEAF3 });
    assert.deepEqual([r.ok, r.code], [true, 'PAIRED']);
    assert.equal(guided.loadDraft(w.dir).installationId, LEAF3);
    assert.deepEqual(r.screen.leaves, [], 'paired: nothing left to choose');
  } finally { await win.close(); }
});

test('Start delivering sets a damaged setup.json aside, never overwrites it in place', async () => {
  const w = machineWorld();
  w.list('BD0001', 'East gym', [entry({ text: 'hype' })]);
  const s = jobs.defaultSettings('arena_laptop');
  s.jobs.hype_videos.folder = w.hype; s.jobs.game_night_stills.folder = w.stills; s.jobs.logos.folder = w.logos;
  store.saveSettings(w.dir, s);
  fs.writeFileSync(path.join(w.dir, setupStore.FILE), '{ damaged setup');
  guided.saveDraft(w.dir, { draftVersion: 1, root: w.root, boards: ['BD0001'], installationId: null });
  const win = await openWindow(w);
  try {
    const sc = (await win.get('setup')).screen;
    assert.match(sc.setupProblem, /couldn’t be read/);
    assert.equal(sc.done, false);
    const r = await win.post('setup/start');
    assert.deepEqual([r.ok, r.code], [true, 'STARTED']);
    const aside = fs.readdirSync(w.dir).filter(n => n.startsWith(setupStore.FILE + '.damaged-'));
    assert.deepEqual(aside, [setupStore.FILE + '.damaged-' + NOW]);
    assert.equal(fs.readFileSync(path.join(w.dir, aside[0]), 'utf8'), '{ damaged setup');
    assert.deepEqual(setupStore.loadSetup(w.dir).setup, { setupVersion: 1, root: w.root, boards: ['BD0001'], installationId: null });
  } finally { await win.close(); }
});

test('pairing again while a pass is writing its reports: one writer at a time, every report written with its own number', async () => {
  const { createPass } = require('../src/machine/pass.js');
  const { createReports } = require('../src/machine/reports.js');
  const machine = require('../src/machine/boardlist.js');
  const w = machineWorld();
  w.list('BD0001', 'East gym', [entry({ text: 'hype video' })]);
  w.leaf(LEAF, false);
  const s = jobs.defaultSettings('arena_laptop');
  s.jobs.hype_videos.folder = w.hype; s.jobs.game_night_stills.folder = w.stills; s.jobs.logos.folder = w.logos;
  store.saveSettings(w.dir, s);
  setupStore.saveSetup(w.dir, { setupVersion: 1, root: w.root, boards: ['BD0001'], installationId: LEAF });
  const keyStore = memKeyStore();
  await keyStore.write({ keyId: 'k1', secret: decodePairingCode(codeOf(crypto.randomBytes(32))) });
  // The pass is held inside its list read until the pairing has been asked for.
  let open; const gate = new Promise(r => { open = r; });
  let reading = null; const inRead = new Promise(r => { reading = r; });
  const answers = [];
  const pass = createPass({ dir: w.dir, now: () => NOW,
    read: async args => { reading(); await gate; return machine.readBoardList(args); },
    makeReports: leaf => {
      const real = createReports({ leaf, dir: w.dir, trusted: { keyStore } });
      const out = {};
      for (const k of Object.keys(real)) out[k] = k === 'close' ? real.close : (...a) => real[k](...a).then(x => { answers.push(x); return x; });
      return out;
    },
    hooks: { copy: { freeBytes: () => 1e12, fileInUse: () => false }, freeBytes: () => 5e9 } });
  const log = memLog(), opened = [];
  const ui = startUi({ dir: w.dir, log, trayCommand: null, now: () => NOW, opener: u => { opened.push(u); return true; },
    resume: () => pass.trigger(), onPaired: () => pass.forgetWriter(), quietReports: fn => pass.withoutWriter(fn), guideHooks: { keyStore } });
  await ui.start();
  try {
    const running = pass.trigger();
    await inRead;
    ui.show('setup');
    const port = ui.window.port(), key = opened[0].split('/')[3];
    const paired = req(port, 'POST', `/${key}/api/setup/pair`, { origin: `http://127.0.0.1:${port}`, body: { keyId: 'k2', code: codeOf(crypto.randomBytes(32)) } });
    await new Promise(r => setTimeout(r, 100));
    open();
    const first = await running;
    const r = (await paired).json;
    assert.deepEqual([r.ok, r.code], [true, 'PAIRED']);
    assert.equal(first.reportsFailed, 0, 'the pass\'s reports were all written');
    assert.ok(answers.length >= 2 && answers.every(a => a.ok), JSON.stringify(answers.map(a => a.code)));
    await pass.trigger();
    const files = fs.readdirSync(path.join(w.root, 'PiRaiders Broadcast Exchange', 'From Engine', LEAF, 'reports'));
    const seqs = files.map(f => JSON.parse(fs.readFileSync(path.join(w.root, 'PiRaiders Broadcast Exchange', 'From Engine', LEAF, 'reports', f), 'utf8')).reportSequence);
    assert.equal(new Set(seqs).size, seqs.length, 'distinct numbers');
    const kinds = files.map(f => JSON.parse(fs.readFileSync(path.join(w.root, 'PiRaiders Broadcast Exchange', 'From Engine', LEAF, 'reports', f), 'utf8')));
    assert.ok(kinds.some(k => k.kind === 'courier_heartbeat' && k.auth.keyId === 'k2'), 'the claim\'s heartbeat, with the new key');
    assert.ok(kinds.some(k => k.auth.keyId === 'k1'), 'the pass\'s reports, with the key it had');
  } finally { await ui.stop(); await pass.stop(); }
});

test('guided setup: the pairing step names the Scheduler\'s screen as he sees it (Settings › General › Playback Systems)', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'ui', 'window.html'), 'utf8');
  const step = html.split('\n').filter(l => l.includes('In the Scheduler:') && l.includes('Pair…'));
  assert.equal(step.length, 1, 'one pairing step');
  assert.ok(step[0].includes('In the Scheduler: Settings › General › Playback Systems › this machine’s row › Pair…'), 'the full path');
  assert.ok(!/Settings › Playback Systems/.test(html), 'never the short path');
  // C-030: the Scheduler moved the list there in 2.226.0; the old screen is gone from the window and the checklist.
  const checklist = fs.readFileSync(path.join(__dirname, '..', 'OPERATOR-CHECKLIST.md'), 'utf8');
  for (const [where, text] of [['window.html', html], ['OPERATOR-CHECKLIST.md', checklist]]) {
    assert.ok(!/Places\s*›\s*Boards/.test(text), where + ' never names Places › Boards');
    assert.ok(!/keeps its name in the Scheduler/.test(text), where + ' says nothing about the old name');
  }
  assert.ok(checklist.includes('**Settings › General › Playback Systems ›** the **Arena laptop** row **› Pair…**'), 'the checklist\'s Step 2');
});

// C-031: the checklist names the pairing step's button as the window shows it ("Pair", then "Pair again"); the step's
// heading "Pair it" is not a button. Read from the window, so a reworded button fails here until the checklist follows.
function pairButtonNames(checklistText, html) {
  const made = /=\s*el\('button',\s*null,\s*sc\.paired\s*\?\s*'([^']+)'\s*:\s*'([^']+)'\)/.exec(html);
  assert.ok(made, 'the pairing step\'s button is found in the window');
  const [, again, first] = made;
  const step = /\*\*Step 2: pair it\.\*\*([\s\S]*?)\*\*Step 3:/.exec(checklistText);
  assert.ok(step, 'the checklist has the guided setup\'s step 2');
  // On the laptop (the Scheduler's own Pair… is reached with "go to", never "press", in this step).
  const pressed = [...step[1].matchAll(/\bpress\s+\*\*([^*]+)\*\*/gi)].map(m => m[1]);
  // Anything in bold starting "Pair" is this button, the Scheduler's Pair… or the words the window answers with.
  const said = /'said ok', '(Paired)\.'/.exec(html);
  assert.ok(said, 'the window\'s answer once paired');
  const real = [first, again, 'Pair…', said[1]];
  const others = [...checklistText.matchAll(/\*\*(Pair[^*]*)\*\*/g)].map(m => m[1]).filter(n => !real.includes(n));
  return { first, again, pressed, others };
}

test('guided setup: the checklist names the Pair button as the window shows it', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'ui', 'window.html'), 'utf8');
  const checklist = fs.readFileSync(path.join(__dirname, '..', 'OPERATOR-CHECKLIST.md'), 'utf8');
  const got = pairButtonNames(checklist, html);
  assert.deepEqual([got.first, got.again], ['Pair', 'Pair again'], 'the button\'s words in the window');
  assert.deepEqual(got.pressed, [got.first], 'step 2 has one press on the laptop, named as the button reads');
  assert.deepEqual(got.others, [], 'no other button named Pair… anywhere in the checklist');
  // The check itself: the step's heading used as a button name is caught, in the step and in a "Tell us" line.
  const old = checklist.replace('then press **' + got.first + '**', 'then press **Pair it**') + '\n- Whether **Pair it** worked.\n';
  const bad = pairButtonNames(old, html);
  assert.deepEqual(bad.pressed, ['Pair it']);
  assert.deepEqual(bad.others, ['Pair it', 'Pair it']);
  // A reworded button in the window is followed: the checklist's press no longer matches it.
  const reworded = pairButtonNames(checklist, html.replace('\'Pair again\' : \'Pair\'', '\'Pair again\' : \'Pair this machine\''));
  assert.equal(reworded.first, 'Pair this machine');
  assert.notDeepEqual(reworded.pressed, [reworded.first]);
  assert.deepEqual(reworded.others, ['Pair'], 'the old name is then no button at all');
});

// C-031, review of #45: a pairing refusal can show before the first pairing (the button reads "Pair") and when
// pairing again (it reads "Pair again"), so it may name the laptop's button only by a name both states show. Today
// the two differ, so no refusal names it; the Scheduler's own Pair… is a different button and stays.
function buttonsNamedIn(words, first, again) {
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const names = [again, first].sort((a, b) => b.length - a.length).map(esc).join('|');
  const rest = words.split('Pair…').join(' ');
  return [...rest.matchAll(new RegExp('(?<![\\p{L}\\p{N}])(?:' + names + ')(?![\\p{L}\\p{N}])', 'gu'))].map(m => m[0]).filter(n => first !== again || n !== first);
}

test('guided setup: no pairing refusal names a button the window isn\'t showing', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'app', 'ui', 'window.html'), 'utf8');
  const checklist = fs.readFileSync(path.join(__dirname, '..', 'OPERATOR-CHECKLIST.md'), 'utf8');
  const { first, again } = pairButtonNames(checklist, html);
  const found = [];
  for (const [code, words] of Object.entries(rule.PAIR_WORDS)) for (const n of buttonsNamedIn(words, first, again)) found.push(code + ': ' + n);
  assert.deepEqual(found, []);
  assert.equal(rule.pairWords('SEVERAL_LEAVES'), 'More than one machine is waiting to be paired. Choose the one made when you pressed Pair… for this machine (the Scheduler’s Pair… window shows the same time), then try again.');
  assert.equal(rule.pairWords('CLAIM_FAILED'), 'The courier couldn’t write to this machine’s folder in Google Drive, so it isn’t paired. Check that Google Drive is running, then try again.');
  // The check itself: either name of the button is caught; the Scheduler's Pair… and "paired", "Paired" are not.
  assert.deepEqual(buttonsNamedIn('Check that Google Drive is running, then press Pair again.', first, again), ['Pair again']);
  assert.deepEqual(buttonsNamedIn('Type the code, then press Pair.', first, again), ['Pair']);
  assert.deepEqual(buttonsNamedIn('Press Pair… on this machine’s row. It isn’t paired. Paired. Already pairing.', first, again), []);
  assert.deepEqual(buttonsNamedIn('Press Pair.', 'Pair', 'Pair'), [], 'a name both states show may be used');
});

// The Scheduler's From Engine/paired.json (contract 8.2, "Which PC a code is for"): the code says its folder.
function pairedList(w, systems) {
  const V = 'piraiders-paired/1', dir = path.join(w.root, 'PiRaiders Broadcast Exchange', 'From Engine');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'paired.json'), JSON.stringify({ contractVersion: V, systems: systems.map(({ installationId, boardKey, keyId = 'k1', key }) => ({ installationId, boardKey, name: 'Made up ' + boardKey, kind: 'Daktronics Playback', keyId,
    check: crypto.createHmac('sha256', key).update(V + ':' + installationId + ':' + keyId).digest('hex') })) }));
}
const LEAF4 = '8d9e0f1a-2b3c-4d4e-9f5a-6b7c8d9e0f1a';
test('the code says which machine it is for: no choosing between folders, and its playback system is ticked', async () => {
  const w = machineWorld(), key = crypto.randomBytes(32), other = crypto.randomBytes(32);
  w.list('BD0001', 'East gym', [entry({ text: 'hype' })]); w.leaf(LEAF, false); w.leaf(LEAF3, false);
  pairedList(w, [{ installationId: LEAF, boardKey: 'BD0001', key: other }, { installationId: LEAF3, boardKey: 'BD0002', key }]);
  guided.saveDraft(w.dir, { draftVersion: 1, root: w.root, boards: [], installationId: null });
  const win = await openWindow(w);
  try {
    assert.deepEqual((await win.get('setup')).screen.leaves, [], 'nothing to choose');
    const r = await win.post('setup/pair', { keyId: '', code: oneCode(codeOf(key), 1) });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual([guided.loadDraft(w.dir).installationId, guided.loadDraft(w.dir).boards], [LEAF3, ['BD0002']]);
    // A code the list doesn't know yet, with two fresh folders: then there is something to choose.
    guided.saveDraft(w.dir, { draftVersion: 1, root: w.root, boards: ['BD0002'], installationId: null }); w.leaf(LEAF2, false); w.leaf(LEAF4, false);
    const several = await win.post('setup/pair', { keyId: '', code: oneCode(codeOf(crypto.randomBytes(32)), 1) });
    assert.deepEqual([several.code, several.screen.leaves.length], ['SEVERAL_LEAVES', 2]);
    // The wrong code typed first, then the right one: still in the steps, so it moves to that one's folder.
    assert.equal((await win.post('setup/pair', { keyId: '', code: oneCode(codeOf(other), 1) })).ok, true);
    assert.deepEqual([guided.loadDraft(w.dir).installationId, guided.loadDraft(w.dir).boards], [LEAF, ['BD0002']], 'what he ticked stays');
  } finally { await win.close(); }
});
test('a machine set up again after Pair again… takes its kept folder, reports and all, and writes on after them', async () => {
  const w = machineWorld(), key = crypto.randomBytes(32);
  w.list('BD0001', 'East gym', [entry({ text: 'hype' })]); w.leaf(LEAF, false);
  const first = path.join(w.base, 'first'), again = path.join(w.base, 'again');
  const pair = (dir, k, keyId, extra = {}) => guided.pair({ dir, root: w.root, current: null, keyId: '', code: oneCode(codeOf(k), +keyId.slice(1)), keyStore: memKeyStore(), states: [], ...extra });
  pairedList(w, []);
  assert.equal((await pair(first, crypto.randomBytes(32), 'k1')).installationId, LEAF, 'a code the list does not know yet: the fresh folder, as before');
  w.leaf(LEAF3, false); pairedList(w, [{ installationId: LEAF, boardKey: 'BD0001', key: crypto.randomBytes(32) }, { installationId: LEAF3, boardKey: 'BD0002', key: crypto.randomBytes(32) }]);
  const reports = path.join(w.root, 'PiRaiders Broadcast Exchange', 'From Engine', LEAF, 'reports'), before = fs.readdirSync(reports);
  assert.equal(before.length, 1);
  assert.deepEqual(await pair(again, key, 'k2'), { ok: false, code: 'NO_LEAF' }, 'the list is behind: never the fresh folder of another machine');
  pairedList(w, [{ installationId: LEAF, boardKey: 'BD0001', keyId: 'k2', key }]);
  const r = await pair(again, key, 'k2');
  assert.deepEqual([r.ok, r.installationId, r.boardKey], [true, LEAF, 'BD0001'], JSON.stringify(r));
  const after = fs.readdirSync(reports).filter(n => !before.includes(n));
  assert.equal(after.length, 1); assert.ok(after[0] > before[0], 'numbered after the ones there');
});
test('a machine that is set up refuses another machine\'s code, unless the Scheduler no longer has this one', async () => {
  const w = machineWorld(), mine = crypto.randomBytes(32), key = crypto.randomBytes(32), kept = memKeyStore();
  w.list('BD0001', 'East gym', [entry({ text: 'hype' })]); w.leaf(LEAF, true); w.leaf(LEAF3, false);
  const pair = () => guided.pair({ dir: w.dir, root: w.root, current: LEAF, done: true, keyId: '', code: oneCode(codeOf(key), 1), keyStore: kept, states: [] });
  pairedList(w, [{ installationId: LEAF, boardKey: 'BD0001', key: mine }, { installationId: LEAF3, boardKey: 'BD0002', key }]);
  assert.deepEqual(await pair(), { ok: false, code: 'CODE_OTHER' }); assert.equal(kept.kept.length, 0);
  assert.match(rule.pairWords('CODE_OTHER'), /another machine/);
  pairedList(w, [{ installationId: LEAF, boardKey: 'BD0001', keyId: 'k2', key: mine }]);
  assert.deepEqual(await pair(), { ok: false, code: 'REPORT_PAIRING_CODE_INVALID' }, 'a code from before Pair again…'); assert.equal(kept.kept.length, 0);
  pairedList(w, [{ installationId: LEAF3, boardKey: 'BD0002', key }]);
  assert.equal((await pair()).installationId, LEAF3);
  pairedList(w, [{ installationId: LEAF2, boardKey: 'BD0002', key }]);
  assert.deepEqual(await pair(), { ok: false, code: 'NO_LEAF' }, 'its folder has not come through Drive yet');
});
test('a list that is damaged, unknown or missing is no list', () => {
  const { parsePaired } = require('../src/core/paired.js');
  const good = { contractVersion: 'piraiders-paired/1', systems: [{ installationId: LEAF, boardKey: 'BD0001', name: 'A', kind: 'x', keyId: 'k1', check: 'a'.repeat(64) }] };
  assert.equal(parsePaired(JSON.stringify(good)).length, 1);
  const bad = f => { const v = structuredClone(good); f(v); return JSON.stringify(v); };
  for (const t of ['', '{', 'null', bad(v => { v.contractVersion = 'piraiders-paired/2'; }), bad(v => { v.systems[0].check = 'x'; }), bad(v => { v.systems[0].installationId = '../up'; }), bad(v => { v.systems.push(v.systems[0]); }), bad(v => { v.systems = {}; }), bad(v => { v.systems[0].check = [v.systems[0].check]; })]) assert.equal(parsePaired(t), null, t);
});
