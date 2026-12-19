// C-007: signed reports version 2 from the courier (docs/contract/report-2.md, 1.0). The adapted Engine builder
// rebuilds every applied contract fixture exactly; the adapted writer writes each kind into the leaf, every file it
// writes is read back by the contract's reference reader as "applied" and holds no path or free text outside
// button_map; D3, no_space, E-b (memory across restarts) and E-f (nothing but the heartbeat before a list); the
// heartbeat's timing; and the pairing key kept only by DPAPI, never in a file, an answer or a report.
'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const ref = require('./helpers/contract_reference');
const report = require('../vendor/engine/exchange-report.cjs');
const { createExchangeReportWriter, HEARTBEAT_MS, RESEND_MS } = require('../vendor/engine/exchange-report-writer.cjs');
const { dpapiKeyStore, FILE: KEY_FILE, script, RETRY_MS } = require('../src/machine/keystore.js');
const { createReports, courierVersion, STATE_DIR } = require('../src/machine/reports.js');

const ROOT = path.join(__dirname, '..'), FIX = path.join(ref.CONTRACT, 'fixtures', 'reports');
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const ctx = readJson(path.join(FIX, 'context.json'));
const valid = ref.makeValidator(ref.loadSchemas());
const SECRET = Buffer.from(ctx.keys.secretHex, 'hex'), KEY = { keyId: ctx.keys.current, secret: SECRET };
const LEAF_ID = '6a1f0b2c-7d3e-4f5a-9b6c-1d2e3f4a5b6c';
const NOW = Date.UTC(2026, 11, 4, 22, 2, 11, 250);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'courier-reports-'));

// RFC 4648 base32, no padding: the 52-character code the Scheduler shows for a 32-byte key.
function base32(bytes) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, value = 0, out = '';
  for (const b of bytes) { value = (value << 8) | b; bits += 8; while (bits >= 5) { out += A[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits) out += A[(value << (5 - bits)) & 31];
  return out;
}
const CODE = base32(SECRET);

// A stand-in for DPAPI: a reversible scramble, so the blob is never the key's own bytes.
function fakeDpapi(calls = []) {
  return (mode, b64) => { calls.push(mode); return Promise.resolve((mode === 'protect' ? fake(b64) : unfake(b64)).toString('base64')); };
}
function fake(b64) { const b = Buffer.from(b64, 'base64'); for (let i = 0; i < b.length; i++) b[i] ^= 0x5a ^ i; return b.reverse(); }
function unfake(b64) { const b = Buffer.from(b64, 'base64').reverse(); for (let i = 0; i < b.length; i++) b[i] ^= 0x5a ^ i; return b; }

function setup(root, extra = {}) {
  const leaf = path.join(root, 'Drive', 'From Engine', LEAF_ID), dir = path.join(root, 'courier');
  fs.mkdirSync(leaf, { recursive: true });
  let n = 0;
  const timers = [];
  const trusted = { nowMs: extra.now || (() => NOW), offsetMinutes: () => -360, randomUUID: () => '44444444-4444-4444-8444-' + String(++n).padStart(12, '0'),
    setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; }, clearTimeout: t => { if (t) t.cleared = true; },
    keyStore: dpapiKeyStore({ dir: path.join(dir, STATE_DIR), run: fakeDpapi(extra.calls), randomUUID: () => crypto.randomUUID() }),
    ...(extra.fs ? { fs: extra.fs } : {}) };
  const w = createReports({ leaf, dir, version: '0.1.0', trusted });
  return { leaf, dir, w, timers, files: () => fs.existsSync(path.join(leaf, 'reports')) ? fs.readdirSync(path.join(leaf, 'reports')).sort() : [] };
}
const readBack = (leaf, name) => ref.readReport(valid, fs.readFileSync(path.join(leaf, 'reports', name)), path.basename(leaf), name, ctx);
const message = (leaf, name) => readJson(path.join(leaf, 'reports', name));

const DELIVERY = { boardKey: 'BD0001', listSequence: 12, fileKey: 'EF0012', version: 3, job: 'hype_videos' };
const HEART = () => ({ paused: false, boards: [{ boardKey: 'BD0001', listSequence: 12 }],
  jobs: [{ job: 'hype_videos', state: 'ok', waitingCount: 1, folderFreeBytes: 402653184 }, { job: 'logos', state: 'FOLDER_MISSING', waitingCount: 1, folderFreeBytes: null }] });

// No field but a button_map's names may hold anything but a key, a number, a checksum or a closed code.
function assertNoFreeText(msg, where) {
  const allowed = new Set(['buttonName', 'fileName']);
  const walk = (v, key) => {
    if (Array.isArray(v)) return v.forEach(x => walk(x, key));
    if (v && typeof v === 'object') return Object.entries(v).forEach(([k, x]) => walk(x, k));
    if (typeof v !== 'string' || (allowed.has(key) && msg.kind === 'button_map')) return;
    if (key === 'contractVersion') return assert.equal(v, 'piraiders-engine-report/2');
    assert.match(v, /^[A-Za-z0-9_.:+-]+$/, where + ': ' + key + ' = ' + v);
    assert.doesNotMatch(v, /[\\/]/, where + ': ' + key);
  };
  walk(msg, '');
}

test('reports: the shipped report-2 schema is the contract\'s', () => {
  assert.deepEqual(readJson(path.join(ROOT, 'src', 'core', 'contract', 'report-2.schema.json')), readJson(path.join(ref.CONTRACT, 'report-2.schema.json')));
});

test('reports: the adapted builder rebuilds every applied contract report, signature and all', () => {
  let count = 0;
  for (const c of fs.readdirSync(FIX).filter(n => fs.statSync(path.join(FIX, n)).isDirectory())) {
    const exp = readJson(path.join(FIX, c, 'expected.json'));
    if (exp.result !== 'applied') continue;
    const bytes = fs.readFileSync(path.join(FIX, c, exp.leaf, exp.file)), want = JSON.parse(bytes.toString('utf8'));
    const { contractVersion, auth, ...input } = want;
    const built = report.buildReport(input, KEY);
    assert.deepEqual(JSON.parse(JSON.stringify(built.message)), want, c);
    assert.equal(built.fileName, exp.file, c);
    // Fixture 28 is printed as the Engine prints (2 spaces): the builder's bytes are the fixture's.
    if (c.startsWith('28-')) assert.ok(built.bytes.equals(bytes), c);
    count++;
  }
  assert.equal(count, 11);
});

test('reports: the builder refuses free text riding along, a duplicate board or job (D6), a lone surrogate and a path in a name', () => {
  const base = { messageId: '4b48777d-efa6-471b-ac10-3bb0a4b6dd3a', installationId: LEAF_ID, reportEpoch: 1, reportSequence: 1,
    observedAt: '2026-12-04T16:02:11.250-06:00', engineVersion: '0.1.0', feedId: null, epoch: null };
  const ok = { ...base, kind: 'delivered', delivery: { ...DELIVERY, size: 734003200, md5: '452510c4b015175eb4cdb7398c3299b0' } };
  assert.equal(report.buildReport(ok, KEY).message.kind, 'delivered');
  const bad = [
    { ...ok, delivery: { ...ok.delivery, note: 'C:\\Users\\someone' } },
    { ...base, kind: 'delivery_failed', delivery: DELIVERY, deliveryFailure: { code: 'FILE_IN_USE', willRetry: true, detail: 'x' } },
    { ...base, kind: 'delivery_failed', delivery: { ...DELIVERY, size: 1, md5: '0'.repeat(32) }, deliveryFailure: { code: 'FILE_IN_USE', willRetry: true } },
    { ...base, kind: 'courier_heartbeat', courier: { ...HEART(), jobs: [...HEART().jobs, HEART().jobs[0]] } },
    { ...base, kind: 'courier_heartbeat', courier: { ...HEART(), boards: [HEART().boards[0], HEART().boards[0]] } },
    { ...base, kind: 'button_map', buttonMap: { boardKey: 'BD0001', buttons: [{ buttonKey: null, buttonName: 'a\ud800', fileName: 'a.mp4' }] } },
    { ...base, kind: 'button_map', buttonMap: { boardKey: 'BD0001', buttons: [{ buttonKey: null, buttonName: 'a', fileName: 'C:\\clips\\a.mp4' }] } },
    { ...base, kind: 'button_map', buttonMap: { boardKey: 'BD0001', buttons: Array.from({ length: 101 }, () => ({ buttonKey: null, buttonName: 'a', fileName: 'a.mp4' })) } },
    { ...base, kind: 'no_space', space: { job: 'recordings_up', neededBytes: 1, freeBytes: 0 } },
    { ...base, feedId: null, epoch: 1, kind: 'no_space', space: { job: 'logos', neededBytes: 1, freeBytes: 0 } },
    { ...base, kind: 'heartbeat', engine: { catalogSequence: null, rebindRequired: false, waitingCount: 0 } },
  ];
  for (const [i, input] of bad.entries()) assert.throws(() => report.buildReport(input, KEY), /REPORT_INVALID/, 'case ' + i);
  assert.throws(() => report.buildReport(ok, null), /REPORT_NOT_PAIRED/);
});

test('reports: the closed failure table; any other code is INTERNAL_ERROR', () => {
  assert.deepEqual({ ...report.deliveryFailure('FILE_IN_USE') }, { code: 'FILE_IN_USE', willRetry: true, namesJob: true });
  assert.deepEqual({ ...report.deliveryFailure('NOT_TAKEN') }, { code: 'NOT_TAKEN', willRetry: false, namesJob: false });
  assert.deepEqual({ ...report.deliveryFailure('SEVERAL_FILES') }, { code: 'SEVERAL_FILES', willRetry: false, namesJob: false });
  for (const other of ['BAD_NAME', 'ALREADY_THERE', undefined, 'C:\\x', 'toString', '__proto__'])
    assert.deepEqual({ ...report.deliveryFailure(other) }, { code: 'INTERNAL_ERROR', willRetry: true, namesJob: true }, String(other));
});

test('reports: every kind the courier writes lands in the leaf, reads back applied, and holds no path or free text', async () => {
  const root = tmp();
  try {
    const { leaf, w, files } = setup(root);
    assert.deepEqual(await w.pair({ keyId: 'k2', code: CODE }), { ok: true, keyId: 'k2' });
    const answers = [];
    answers.push(await w.courierHeartbeat(HEART()));
    assert.equal((await w.boardListReceived()).ok, true);
    answers.push(await w.delivered({ ...DELIVERY, size: 734003200, md5: '452510c4b015175eb4cdb7398c3299b0' }));
    answers.push(await w.deliveryFailed(DELIVERY, 'FILE_IN_USE'));
    answers.push(await w.deliveryFailed(DELIVERY, 'BAD_NAME'));
    answers.push(await w.deliveryFailed({ ...DELIVERY, fileKey: 'BD0001-COLOURS', version: 5, job: 'school_colours' }, 'NOT_TAKEN'));
    answers.push(await w.noSpace({ job: 'hype_videos', neededBytes: 1371203520, freeBytes: 402653184 }));
    answers.push(await w.buttonMap({ boardKey: 'BD0001', buttons: [{ buttonKey: 'BB0003', buttonName: 'Rowlett 10/15 hype', fileName: 'hype-opening.mp4' },
      { buttonKey: null, buttonName: 'Senior night \u{1F3C8}', fileName: 'hype-senior-night.mp4' }] }));
    for (const a of answers) assert.equal(a.ok, true, JSON.stringify(a));
    const names = files();
    assert.equal(names.length, 7);
    const kinds = [];
    for (const name of names) {
      assert.equal(readBack(leaf, name), 'applied', name);
      const m = message(leaf, name);
      assert.equal(m.feedId, null); assert.equal(m.epoch, null); assert.equal(m.engineVersion, '0.1.0');
      assertNoFreeText(m, name);
      kinds.push(m.kind + (m.deliveryFailure ? ':' + m.deliveryFailure.code + ':' + m.delivery.job : ''));
    }
    assert.deepEqual(kinds, ['courier_heartbeat', 'delivered', 'delivery_failed:FILE_IN_USE:hype_videos', 'delivery_failed:INTERNAL_ERROR:hype_videos',
      'delivery_failed:NOT_TAKEN:null', 'no_space', 'button_map']);
    // One sequence across kinds, as version 1 numbers them.
    assert.deepEqual(names.map(n => report.parseReportFileName(n).reportSequence), [1, 2, 3, 4, 5, 6, 7]);
    // Answers carry codes and counters, never a path or a name.
    const text = JSON.stringify(answers) + JSON.stringify(await w.status());
    for (const bad of [root, 'Drive', 'Rowlett', 'hype-opening']) assert.ok(!text.includes(bad), bad);
    await w.close();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('reports: nothing version 2 but the heartbeat before a first board list (E-f), and the flag survives a restart', async () => {
  const root = tmp();
  try {
    let s = setup(root);
    await s.w.pair({ keyId: 'k2', code: CODE });
    const empty = { paused: false, boards: [], jobs: [{ job: 'hype_videos', state: 'NO_FOLDER', waitingCount: 0, folderFreeBytes: null }] };
    assert.equal((await s.w.courierHeartbeat(empty)).ok, true);
    assert.equal((await s.w.delivered({ ...DELIVERY, size: 734003200, md5: '452510c4b015175eb4cdb7398c3299b0' })).code, 'REPORT_NO_BOARD_LIST');
    assert.equal((await s.w.deliveryFailed(DELIVERY, 'FILE_IN_USE')).code, 'REPORT_NO_BOARD_LIST');
    assert.equal((await s.w.noSpace({ job: 'logos', neededBytes: 2, freeBytes: 1 })).code, 'REPORT_NO_BOARD_LIST');
    assert.equal((await s.w.buttonMap({ boardKey: 'BD0001', buttons: [] })).code, 'REPORT_NO_BOARD_LIST');
    assert.equal(s.files().length, 1);
    assert.equal(readBack(s.leaf, s.files()[0]), 'applied');
    await s.w.boardListReceived();
    await s.w.close();
    s = setup(root);
    assert.equal((await s.w.deliveryFailed(DELIVERY, 'FILE_IN_USE')).ok, true);
    await s.w.close();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('reports: a delivery outcome is written once until it changes (D3), and a restart remembers it (E-b)', async () => {
  const root = tmp();
  try {
    let s = setup(root);
    await s.w.pair({ keyId: 'k2', code: CODE }); await s.w.boardListReceived();
    const done = { ...DELIVERY, size: 734003200, md5: '452510c4b015175eb4cdb7398c3299b0' };
    assert.equal((await s.w.deliveryFailed(DELIVERY, 'FILE_IN_USE')).ok, true);
    assert.deepEqual({ ...(await s.w.deliveryFailed({ ...DELIVERY, listSequence: 13 }, 'FILE_IN_USE')) }, { ok: true, unchanged: true });
    assert.equal(s.files().length, 1);
    await s.w.close();
    s = setup(root);   // a restart: same state folder
    assert.equal((await s.w.deliveryFailed(DELIVERY, 'FILE_IN_USE')).unchanged, true);
    assert.equal((await s.w.deliveryFailed(DELIVERY, 'CHECKSUM_MISMATCH')).fileName !== undefined, true);   // the outcome changed
    assert.equal((await s.w.delivered(done)).ok, true);
    assert.equal((await s.w.delivered(done)).unchanged, true);
    // The same file for a second board this machine serves is its own outcome (D3, E5).
    assert.equal((await s.w.delivered({ ...done, boardKey: 'BD0002' })).unchanged, undefined);
    // A newer version is a new outcome.
    assert.equal((await s.w.deliveryFailed({ ...DELIVERY, version: 4 }, 'FILE_IN_USE')).unchanged, undefined);
    assert.equal(s.files().length, 5);
    // A failed write is not remembered: once paired again it is written.
    await s.w.close();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('reports: a failed write is not remembered, so it is written once it can be', async () => {
  const root = tmp();
  try {
    const s = setup(root);
    await s.w.pair({ keyId: 'k2', code: CODE }); await s.w.boardListReceived();
    fs.rmSync(path.join(s.leaf), { recursive: true });   // the leaf is gone (Drive folder missing)
    assert.equal((await s.w.deliveryFailed(DELIVERY, 'FILE_IN_USE')).code, 'REPORT_FOLDER_UNAVAILABLE');
    fs.mkdirSync(s.leaf, { recursive: true });
    assert.equal((await s.w.deliveryFailed(DELIVERY, 'FILE_IN_USE')).ok, true);
    assert.equal(s.files().length, 1);
    await s.w.close();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('reports: a copy into the leaf that fails midway leaves no cut-off report there (C-033, the Engine\'s Q-071)', async () => {
  const root = tmp();
  try {
    // `plan(to, bytes)` puts something under the report's name and answers the code the copy then fails with (null: copy as usual).
    let plan = null, unlinkFails = null;
    const fsp = fs.promises;
    const stub = { ...fsp,
      copyFile: async (from, to, mode) => { if (!plan) return fsp.copyFile(from, to, mode); const code = await plan(to, await fsp.readFile(from)); throw Object.assign(Error('x'), { code }); },
      unlink: async file => { if (unlinkFails) throw Object.assign(Error('x'), { code: unlinkFails }); return fsp.unlink(file); } };
    const s = setup(root, { fs: stub });
    const dir = path.join(s.leaf, 'reports'), at = name => path.join(dir, name);
    await s.w.pair({ keyId: 'k2', code: CODE }); await s.w.boardListReceived();
    const only = () => { const names = s.files(); assert.equal(names.length, 1); return names[0]; };
    // The drive fills up halfway through the copy: nothing cut off is left under the report's name.
    plan = async (to, bytes) => { await fsp.writeFile(to, bytes.subarray(0, Math.floor(bytes.length / 2)), { flag: 'wx' }); return 'ENOSPC'; };
    assert.deepEqual(await s.w.deliveryFailed(DELIVERY, 'FILE_IN_USE'), { ok: false, code: 'REPORT_STORAGE_FULL' });
    assert.deepEqual(s.files(), []);
    // An empty file on a failure other than EEXIST: this copy made it (COPYFILE_EXCL), so it goes.
    plan = async to => { await fsp.writeFile(to, '', { flag: 'wx' }); return 'EIO'; };
    assert.deepEqual(await s.w.deliveryFailed(DELIVERY, 'FILE_IN_USE'), { ok: false, code: 'REPORT_WRITE_FAILED' });
    assert.deepEqual(s.files(), []);
    // A file this copy did not write is never removed.
    plan = async to => { await fsp.writeFile(to, '{"theirs":true}', { flag: 'wx' }); return 'EACCES'; };
    assert.deepEqual(await s.w.deliveryFailed(DELIVERY, 'FILE_IN_USE'), { ok: false, code: 'REPORT_WRITE_FAILED' });
    assert.equal(fs.readFileSync(at(only()), 'utf8'), '{"theirs":true}');
    fs.rmSync(at(only()));
    // EEXIST: whatever is under the name is never touched, even a start of this report's own bytes.
    plan = async (to, bytes) => { await fsp.writeFile(to, bytes.subarray(0, 10), { flag: 'wx' }); return 'EEXIST'; };
    assert.deepEqual(await s.w.deliveryFailed(DELIVERY, 'FILE_IN_USE'), { ok: false, code: 'REPORT_NAME_TAKEN' });
    assert.equal(fs.statSync(at(only())).size, 10);
    fs.rmSync(at(only()));
    // A cut-off file the drive won't let go of: the failure's code stays, and the answer says one was left (a fixed code).
    plan = async (to, bytes) => { await fsp.writeFile(to, bytes.subarray(0, 20), { flag: 'wx' }); return 'ENOSPC'; };
    unlinkFails = 'EBUSY';
    assert.deepEqual(await s.w.deliveryFailed(DELIVERY, 'FILE_IN_USE'), { ok: false, code: 'REPORT_STORAGE_FULL', leftover: 'REPORT_CUT_OFF_LEFT' });
    unlinkFails = null; fs.rmSync(at(only()));
    // Every byte written, then the copy fails at its close: the whole signed report is there, so it counts as written.
    plan = async (to, bytes) => { await fsp.writeFile(to, bytes, { flag: 'wx' }); return 'EIO'; };
    const whole = await s.w.deliveryFailed(DELIVERY, 'FILE_IN_USE');
    assert.equal(whole.ok, true);
    assert.deepEqual(s.files(), [whole.fileName]);
    assert.equal(readBack(s.leaf, whole.fileName), 'applied');
    // The room comes back: the same outcome is not written again (D3 remembers the whole one); a new outcome is whole.
    plan = null;
    assert.equal((await s.w.deliveryFailed(DELIVERY, 'FILE_IN_USE')).unchanged, true);
    const next = await s.w.deliveryFailed(DELIVERY, 'NO_SPACE');
    assert.equal(next.ok, true);
    assert.equal(readBack(s.leaf, next.fileName), 'applied');
    assert.ok(next.reportSequence > whole.reportSequence);
    assert.deepEqual(fs.readdirSync(path.join(s.dir, STATE_DIR)).filter(n => n.startsWith('.out-')), []);
    await s.w.close();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('reports: no_space again only when neededBytes changes, or after the room came back', async () => {
  const root = tmp();
  try {
    const s = setup(root);
    await s.w.pair({ keyId: 'k2', code: CODE }); await s.w.boardListReceived();
    const ns = { job: 'hype_videos', neededBytes: 1000, freeBytes: 10 };
    assert.equal((await s.w.noSpace(ns)).ok, true);
    assert.equal((await s.w.noSpace({ ...ns, freeBytes: 20 })).unchanged, true);
    assert.equal((await s.w.noSpace({ ...ns, job: 'logos' })).unchanged, undefined);
    assert.equal((await s.w.noSpace({ ...ns, neededBytes: 2000 })).unchanged, undefined);
    assert.equal((await s.w.noSpaceCleared('hype_videos')).ok, true);
    assert.equal((await s.w.noSpace({ ...ns, neededBytes: 2000 })).unchanged, undefined);
    assert.equal((await s.w.noSpace({ ...ns, job: 'nope' })).code, 'REPORT_INVALID');
    assert.equal(s.files().length, 4);
    await s.w.close();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('reports: the courier heartbeat at start, on a change of anything but free space, and every 15 minutes', async () => {
  const root = tmp();
  try {
    const s = setup(root);
    await s.w.pair({ keyId: 'k2', code: CODE });
    assert.equal((await s.w.courierHeartbeat(HEART())).ok, true);                    // at start
    const freeOnly = HEART(); freeOnly.jobs[0].folderFreeBytes = 1;
    assert.equal((await s.w.courierHeartbeat(freeOnly)).unchanged, true);
    const changed = HEART(); changed.jobs[1].state = 'ok'; changed.jobs[1].folderFreeBytes = 5;
    assert.equal((await s.w.courierHeartbeat(changed)).ok, true);                    // a job state changed
    const paused = HEART(); paused.paused = true;
    assert.equal((await s.w.courierHeartbeat(paused)).unchanged, undefined);
    assert.equal(s.files().length, 3);
    const live = s.timers.filter(t => !t.cleared && !t.fired);
    assert.equal(live.length, 1); assert.equal(live[0].ms, HEARTBEAT_MS);
    live[0].fired = true; live[0].fn(); await s.w.idle();                                                   // 15 minutes on
    assert.equal(s.files().length, 4);
    assert.equal(message(s.leaf, s.files()[3]).courier.paused, true);
    // A caller changing its object afterwards changes nothing already sent or held.
    const held = HEART(); await s.w.courierHeartbeat(held); held.jobs[0].state = 'off';
    const next = s.timers.filter(t => !t.cleared && !t.fired).pop(); next.fired = true; next.fn(); await s.w.idle();
    assert.equal(message(s.leaf, s.files().at(-1)).courier.jobs[0].state, 'ok');
    assert.equal((await s.w.courierHeartbeat({ ...HEART(), note: 'x' })).code, 'REPORT_INVALID');
    assert.equal((await s.w.courierHeartbeat({ ...HEART(), jobs: [HEART().jobs[0], HEART().jobs[0]] })).code, 'REPORT_INVALID');
    for (const n of s.files()) assert.equal(readBack(s.leaf, n), 'applied', n);
    await s.w.close();
    assert.ok(s.timers.every(t => t.cleared || t.fired), 'close stops the timer');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('reports: the pairing key is never in a file, an answer or a report; DPAPI is asked once per run', async () => {
  const root = tmp();
  try {
    const calls = [];
    const s = setup(root, { calls });
    assert.equal((await s.w.status()).paired, false);
    assert.equal((await s.w.courierHeartbeat(HEART())).code, 'REPORT_NOT_PAIRED');
    assert.equal((await s.w.pair({ keyId: 'k2', code: 'not a code' })).code, 'REPORT_PAIRING_CODE_INVALID');
    const answer = await s.w.pair({ keyId: 'k2', code: CODE.toLowerCase().replace(/(.{4})/g, '$1-') });
    assert.deepEqual(answer, { ok: true, keyId: 'k2' });
    await s.w.courierHeartbeat(HEART());
    await s.w.boardListReceived();
    await s.w.deliveryFailed(DELIVERY, 'FILE_IN_USE');
    const status = await s.w.status();
    assert.deepEqual({ ...status }, { installationValid: true, paired: true, keyId: 'k2', written: 2, code: null });
    assert.deepEqual(calls, ['protect']);   // cached after pairing: no DPAPI call per report
    const forms = [SECRET.toString('hex'), SECRET.toString('base64'), CODE, ctx.keys.secretHex.toUpperCase()];
    const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
    for (const f of walk(root)) {
      const bytes = fs.readFileSync(f);
      assert.ok(!bytes.includes(SECRET), f + ' holds the key bytes');
      for (const form of forms) assert.ok(!bytes.toString('latin1').includes(form), f + ' holds the key');
    }
    assert.ok(!fs.existsSync(path.join(s.dir, STATE_DIR, 'pairing.json')));
    const saved = readJson(path.join(s.dir, STATE_DIR, KEY_FILE));
    assert.deepEqual(Object.keys(saved).sort(), ['keyId', 'protected']);
    assert.ok(unfake(saved.protected).equals(SECRET), 'the blob is what DPAPI made of the key');
    const text = JSON.stringify(answer) + JSON.stringify(status);
    for (const form of forms) assert.ok(!text.includes(form));
    await s.w.close();
    // The next run reads it back through DPAPI once, then from memory.
    const again = [];
    const t = setup(root, { calls: again });
    await t.w.boardListReceived();
    await t.w.deliveryFailed(DELIVERY, 'CHECKSUM_MISMATCH'); await t.w.deliveryFailed(DELIVERY, 'NO_SPACE');
    assert.deepEqual(again, ['unprotect']);
    for (const n of t.files()) assert.equal(readBack(t.leaf, n), 'applied', n);
    await t.w.close();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('reports: a damaged key file is "not paired"; a key store that fails answers a code', async () => {
  const root = tmp();
  try {
    const dir = path.join(root, 'state'); fs.mkdirSync(dir);
    const store = dpapiKeyStore({ dir, run: fakeDpapi() });
    assert.equal(await store.read(), null);
    for (const bad of ['{', '{"keyId":"k2"}', '{"keyId":"x","protected":"AAAA"}', '{"keyId":"k2","protected":"not base64!"}']) {
      fs.writeFileSync(path.join(dir, KEY_FILE), bad);
      assert.equal(await dpapiKeyStore({ dir, run: fakeDpapi() }).read(), null, bad);
    }
    fs.writeFileSync(path.join(dir, KEY_FILE), JSON.stringify({ keyId: 'k2', protected: Buffer.alloc(16).toString('base64') }));
    assert.equal(await dpapiKeyStore({ dir, run: fakeDpapi() }).read(), null, 'a blob that is not 32 bytes');
    const failing = dpapiKeyStore({ dir, run: () => Promise.reject(Object.assign(new Error('KEY_STORE_FAILED'), { code: 'KEY_STORE_FAILED' })) });
    await assert.rejects(failing.write({ keyId: 'k2', secret: SECRET }), /KEY_STORE_FAILED/);
    // DPAPI not there (not Windows): the writer answers a fixed code, and nothing is written.
    const leaf = path.join(root, 'From Engine', LEAF_ID); fs.mkdirSync(leaf, { recursive: true });
    const w = createExchangeReportWriter({ folder: leaf, stateDirectory: path.join(root, 'w'), feedId: null, epoch: null, engineVersion: '0.1.0' },
      { keyStore: failing, setTimeout: () => null, clearTimeout: () => {} });
    assert.deepEqual({ ...(await w.pair({ keyId: 'k2', code: CODE })) }, { ok: false, code: 'REPORT_KEY_STORE_FAILED' });
    const reading = dpapiKeyStore({ dir, run: () => Promise.reject(new Error('x')) });
    fs.writeFileSync(path.join(dir, KEY_FILE), JSON.stringify({ keyId: 'k2', protected: 'AAAA' }));
    const w2 = createExchangeReportWriter({ folder: leaf, stateDirectory: path.join(root, 'w'), feedId: null, epoch: null, engineVersion: '0.1.0' },
      { keyStore: reading, setTimeout: () => null, clearTimeout: () => {} });
    assert.equal((await w2.courierHeartbeat(HEART())).code, 'REPORT_KEY_STORE_FAILED');
    assert.ok(!fs.existsSync(path.join(leaf, 'reports')) || fs.readdirSync(path.join(leaf, 'reports')).length === 0);
    await w.close(); await w2.close();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('reports: the writer wants a key store and either a whole feed or none; the courier writes with none and its own version', () => {
  const opts = { folder: path.resolve('/x', LEAF_ID), stateDirectory: path.resolve('/s'), engineVersion: '0.1.0' };
  const store = { read: async () => null, write: async () => {} };
  assert.throws(() => createExchangeReportWriter({ ...opts, feedId: null, epoch: null }, {}), /REPORT_WRITER_OPTIONS_INVALID/);
  assert.throws(() => createExchangeReportWriter({ ...opts, feedId: null, epoch: 1 }, { keyStore: store }), /REPORT_WRITER_OPTIONS_INVALID/);
  assert.throws(() => createExchangeReportWriter({ ...opts, feedId: '7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f', epoch: null }, { keyStore: store }), /REPORT_WRITER_OPTIONS_INVALID/);
  assert.ok(createExchangeReportWriter({ ...opts, feedId: '7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f', epoch: 1 }, { keyStore: store }));
  assert.equal(courierVersion(), readJson(path.join(ROOT, 'package.json')).version);
  assert.match(courierVersion(), /^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/);
});

test('reports: the DPAPI script takes the key on stdin, never on its command line', () => {
  for (const mode of ['protect', 'unprotect']) {
    const s = script(mode);
    assert.match(s, /\[Console\]::In\.ReadToEnd\(\)/);
    assert.match(s, /DataProtectionScope\]::CurrentUser/);
    assert.match(s, mode === 'protect' ? /ProtectedData\]::Protect\(/ : /ProtectedData\]::Unprotect\(/);
  }
});

test('reports: Windows DPAPI keeps the key for this user and gives it back', { skip: process.platform !== 'win32' && 'DPAPI is Windows only (the Windows CI runner runs this)' }, async () => {
  const root = tmp();
  try {
    const store = dpapiKeyStore({ dir: root });
    await store.write({ keyId: 'k2', secret: SECRET });
    const saved = fs.readFileSync(path.join(root, KEY_FILE));
    assert.ok(!saved.includes(SECRET));
    for (const form of [SECRET.toString('hex'), SECRET.toString('base64'), CODE]) assert.ok(!saved.toString('latin1').includes(form));
    const back = await dpapiKeyStore({ dir: root }).read();   // a new run: through DPAPI
    assert.equal(back.keyId, 'k2'); assert.ok(back.secret.equals(SECRET));
    // A blob tampered with is refused by DPAPI: not a key.
    const json = JSON.parse(saved); const blob = Buffer.from(json.protected, 'base64'); blob[blob.length - 1] ^= 1;
    fs.writeFileSync(path.join(root, KEY_FILE), JSON.stringify({ keyId: 'k2', protected: blob.toString('base64') }));
    await assert.rejects(dpapiKeyStore({ dir: root }).read(), /KEY_STORE_FAILED/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('reports: a heartbeat whose write failed is written at the next state check, not only by the timer (review of #24)', async () => {
  const root = tmp();
  try {
    const s = setup(root);
    assert.equal((await s.w.courierHeartbeat(HEART())).code, 'REPORT_NOT_PAIRED');
    await s.w.pair({ keyId: 'k2', code: CODE });
    await s.w.idle();
    const before = s.files().length;   // pairing sends the held state at once
    fs.rmSync(s.leaf, { recursive: true });
    assert.equal((await s.w.courierHeartbeat({ ...HEART(), paused: true })).code, 'REPORT_FOLDER_UNAVAILABLE');
    fs.mkdirSync(s.leaf, { recursive: true });
    const again = await s.w.courierHeartbeat({ ...HEART(), paused: true });   // the same state, the leaf back
    assert.equal(again.ok, true); assert.equal(again.unchanged, undefined);
    assert.equal(s.files().length, 1);
    assert.equal(message(s.leaf, s.files()[0]).courier.paused, true);
    assert.equal((await s.w.courierHeartbeat({ ...HEART(), paused: true })).unchanged, true);
    assert.ok(before >= 1);
    await s.w.close();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('reports: a DPAPI read that failed is not tried again for a while; pairing again clears it (review of #24)', async () => {
  const root = tmp();
  try {
    let now = 1000, calls = 0, broken = true;
    const run = (mode, b64) => { calls++; return broken && mode === 'unprotect' ? Promise.reject(new Error('x')) : fakeDpapi()(mode, b64); };
    fs.writeFileSync(path.join(root, KEY_FILE), JSON.stringify({ keyId: 'k2', protected: 'AAAA' }));
    const store = dpapiKeyStore({ dir: root, run, nowMs: () => now });
    for (let i = 0; i < 5; i++) await assert.rejects(store.read(), /KEY_STORE_FAILED/);
    assert.equal(calls, 1, 'one PowerShell start, not one per report');
    now += RETRY_MS - 1; await assert.rejects(store.read(), /KEY_STORE_FAILED/); assert.equal(calls, 1);
    now += 1; await assert.rejects(store.read(), /KEY_STORE_FAILED/); assert.equal(calls, 2);
    broken = false;
    await store.write({ keyId: 'k3', secret: SECRET });   // re-pairing: works at once, from memory
    const back = await store.read();
    assert.equal(back.keyId, 'k3'); assert.ok(back.secret.equals(SECRET));
    // A fresh run after the store is fixed reads through DPAPI straight away.
    const fresh = dpapiKeyStore({ dir: root, run, nowMs: () => now });
    assert.ok((await fresh.read()).secret.equals(SECRET));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ---------- C-025: button checks, report version 3 (docs/contract/report-3.md, contract 1.1) ----------

const FIX3 = path.join(ref.CONTRACT, 'fixtures', 'reports-1.1');
const readBack11 = (leaf, name) => ref.readReport11(valid, fs.readFileSync(path.join(leaf, 'reports', name)), path.basename(leaf), name, ctx);
const CHECK = () => ({ boardKey: 'BD0001', buttonCount: 3, missingCount: 2, uncheckedCount: 1, missing: ['BB0007', 'BB0003'] });
// A version 3 message holds keys, counts, codes and the envelope only: never a name, a file name or a path.
function assertKeysOnly(msg, where) {
  const walk = (v, key) => {
    if (Array.isArray(v)) return v.forEach(x => walk(x, key));
    if (v && typeof v === 'object') return Object.entries(v).forEach(([k, x]) => walk(x, k));
    if (typeof v !== 'string') return;
    if (key === 'contractVersion') return assert.equal(v, 'piraiders-engine-report/3');
    if (key === 'missing') return assert.match(v, /^BB[0-9]{4,8}$/, where);
    assert.match(v, /^[A-Za-z0-9_.:+-]+$/, where + ': ' + key + ' = ' + v);
  };
  walk(msg, '');
  assert.deepEqual(Object.keys(msg.buttonCheck).sort(), ['boardKey', 'buttonCount', 'missing', 'missingCount', 'uncheckedCount']);
}

test('button checks: the shipped report-3 schema is the contract\'s', () => {
  assert.deepEqual(readJson(path.join(ROOT, 'src', 'core', 'contract', 'report-3.schema.json')), readJson(path.join(ref.CONTRACT, 'report-3.schema.json')));
});

test('button checks: the adapted builder rebuilds every applied 1.1 button_check fixture, signature and all, and a 1.1 reader applies it', () => {
  let count = 0;
  for (const c of fs.readdirSync(FIX3).filter(n => fs.statSync(path.join(FIX3, n)).isDirectory()).sort()) {
    const exp = readJson(path.join(FIX3, c, 'expected.json'));
    const bytes = fs.readFileSync(path.join(FIX3, c, exp.leaf, exp.file)), want = JSON.parse(bytes.toString('utf8'));
    if (exp.result !== 'applied' || want.contractVersion !== report.REPORT_CONTRACT_3) continue;
    const { contractVersion, auth, ...input } = want;
    const built = report.buildReport(input, KEY);
    assert.deepEqual(JSON.parse(JSON.stringify(built.message)), want, c);
    assert.equal(built.fileName, exp.file, c);
    assert.equal(ref.readReport11(valid, built.bytes, exp.leaf, exp.file, ctx), 'applied', c);
    // Fixture 16 is printed as the Engine prints (2 spaces): the builder's bytes are the fixture's.
    if (c.startsWith('16-')) assert.ok(built.bytes.equals(bytes), c);
    count++;
  }
  assert.ok(count >= 7, String(count));
});

test('button checks: the builder sorts the keys, and refuses B1, a name or path riding along, a key twice, over 100 keys; a v2 kind stays v2', () => {
  const base = { messageId: '4b48777d-efa6-471b-ac10-3bb0a4b6dd3a', installationId: LEAF_ID, reportEpoch: 1, reportSequence: 1,
    observedAt: '2026-12-04T16:02:11.250-06:00', engineVersion: '0.1.0', feedId: null, epoch: null, kind: 'button_check' };
  const built = report.buildReport({ ...base, buttonCheck: CHECK() }, KEY);
  assert.equal(built.message.contractVersion, 'piraiders-engine-report/3');
  assert.deepEqual(built.message.buttonCheck.missing, ['BB0003', 'BB0007'], 'ascending, each once');
  assert.equal(ref.readReport11(valid, built.bytes, LEAF_ID, built.fileName, ctx), 'applied');
  const bad = [
    { ...CHECK(), missingCount: 3 },                                  // B1: 3 + 1 > 3
    { ...CHECK(), missingCount: 1 },                                  // B1: two keys, one missing
    { ...CHECK(), buttonName: 'Opening hype' },
    { ...CHECK(), missing: ['BB0003', 'Opening hype'] },
    { ...CHECK(), missing: ['BB0003', 'C:\\clips\\a.mp4'] },
    { ...CHECK(), missing: ['BB0003', 'BB0003'] },
    { boardKey: 'BD0001', buttonCount: 100, missingCount: 100, uncheckedCount: 0, missing: Array.from({ length: 101 }, (_, k) => 'BB' + String(1000 + k)) },
    { ...CHECK(), buttonCount: 101, missingCount: 2 },
    { ...CHECK(), boardKey: 'East gym' },
    { ...CHECK(), missing: 'BB0003' },
  ];
  for (const [i, c] of bad.entries()) assert.throws(() => report.buildReport({ ...base, buttonCheck: c }, KEY), /REPORT_INVALID/, 'case ' + i);
  assert.throws(() => report.buildReport({ ...base, kind: 'button_check' }, KEY), /REPORT_INVALID/);
  assert.throws(() => report.buildReport({ ...base, buttonCheck: CHECK() }, null), /REPORT_NOT_PAIRED/);
  // A version 2 kind is still built as version 2.
  const v2 = report.buildReport({ ...base, kind: 'no_space', space: { job: 'logos', neededBytes: 2, freeBytes: 1 } }, KEY);
  assert.equal(v2.message.contractVersion, 'piraiders-engine-report/2');
});

test('button checks: nothing before a first list; then at start, on any change, and again a day later; one sequence with version 2', async () => {
  const root = tmp();
  try {
    let now = NOW;
    const s = setup(root, { now: () => now });
    await s.w.pair({ keyId: 'k2', code: CODE });
    assert.equal((await s.w.buttonCheck(CHECK())).code, 'REPORT_NO_BOARD_LIST', 'no buttons before the board\'s first list');
    assert.equal(s.files().length, 0);
    await s.w.boardListReceived();
    assert.equal((await s.w.courierHeartbeat(HEART())).ok, true);
    const first = await s.w.buttonCheck(CHECK());
    assert.equal(first.ok, true); assert.equal(first.kind, 'button_check');
    now += 10 * 60e3;
    assert.equal((await s.w.buttonCheck(CHECK())).unchanged, true, 'the same check 10 minutes later: not written again');
    assert.equal((await s.w.buttonCheck({ ...CHECK(), missing: ['BB0003', 'BB0007'] })).unchanged, true, 'the order of the keys is no change');
    // Each of the four values is a change (B3).
    for (const c of [{ ...CHECK(), buttonCount: 4 }, { ...CHECK(), buttonCount: 4, missingCount: 1, missing: ['BB0003'] },
      { ...CHECK(), buttonCount: 4, missingCount: 1, uncheckedCount: 0, missing: ['BB0003'] }, { ...CHECK(), buttonCount: 4, missingCount: 1, uncheckedCount: 0, missing: ['BB0009'] }]) {
      const a = await s.w.buttonCheck(c);
      assert.equal(a.ok, true); assert.equal(a.unchanged, undefined, JSON.stringify(c));
    }
    const last = { ...CHECK(), buttonCount: 4, missingCount: 1, uncheckedCount: 0, missing: ['BB0009'] };
    // Another board is its own check.
    assert.equal((await s.w.buttonCheck({ ...last, boardKey: 'BD0002' })).unchanged, undefined);
    // B3's daily resend: unchanged, written again once the last one is RESEND_MS old (under 24 hours, from a 10-minute pass).
    assert.ok(RESEND_MS <= 24 * 3600e3 - 10 * 60e3);
    now += RESEND_MS - 1;
    assert.equal((await s.w.buttonCheck(last)).unchanged, true);
    now += 1;
    const resent = await s.w.buttonCheck(last);
    assert.equal(resent.ok, true); assert.equal(resent.unchanged, undefined, 'resent a day later with nothing changed');
    assert.equal((await s.w.buttonCheck(last)).unchanged, true);
    // A clock set back is no reason to stay quiet.
    now -= 3600e3;
    assert.equal((await s.w.buttonCheck(last)).unchanged, undefined);
    const names = s.files();
    assert.deepEqual(names.map(n => report.parseReportFileName(n).reportSequence), names.map((_, i) => i + 1), 'one sequence across versions');
    const versions = names.map(n => message(s.leaf, n).contractVersion);
    assert.equal(versions[0], 'piraiders-engine-report/2');
    assert.equal(versions.filter(v => v === 'piraiders-engine-report/3').length, names.length - 1);
    const sc = { ...ctx, installations: { ...ctx.installations, [LEAF_ID]: { kind: 'courier', boards: ['BD0001', 'BD0002'] } } };
    for (const n of names) {
      assert.equal(ref.readReport11(valid, fs.readFileSync(path.join(s.leaf, 'reports', n)), LEAF_ID, n, sc), 'applied', n);
      const m = message(s.leaf, n);
      if (m.kind === 'button_check') { assertKeysOnly(m, n); assert.ok(fs.statSync(path.join(s.leaf, 'reports', n)).size <= report.MAX_REPORT_3_BYTES); }
    }
    assert.equal((await s.w.buttonCheck({ ...CHECK(), missingCount: 3 })).code, 'REPORT_INVALID', 'B1');
    await s.w.close();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('button checks: B3\'s "at start": the first check for each board after a restart is written even unchanged (C-027), then memory (E-b) rules', async () => {
  const root = tmp();
  try {
    let now = NOW;
    let s = setup(root, { now: () => now });
    await s.w.pair({ keyId: 'k2', code: CODE }); await s.w.boardListReceived();
    assert.equal((await s.w.buttonCheck(CHECK())).ok, true);
    assert.equal(s.files().length, 1);
    await s.w.close();
    now += 3600e3;
    s = setup(root, { now: () => now });
    const atStart = await s.w.buttonCheck(CHECK());
    assert.equal(atStart.ok, true); assert.equal(atStart.unchanged, undefined, 'a restart an hour later: the unchanged check is written at start');
    assert.equal(s.files().length, 2);
    now += 10 * 60e3;
    assert.equal((await s.w.buttonCheck(CHECK())).unchanged, true, 'the next pass in the same run: not written again');
    assert.equal((await s.w.buttonCheck({ ...CHECK(), boardKey: 'BD0002' })).unchanged, undefined, 'another board has its own first check');
    assert.equal((await s.w.buttonCheck({ ...CHECK(), boardKey: 'BD0002' })).unchanged, true);
    const changed = await s.w.buttonCheck({ ...CHECK(), missingCount: 1, missing: ['BB0003'] });
    assert.equal(changed.ok, true); assert.equal(changed.unchanged, undefined);
    assert.equal(s.files().length, 4);
    await s.w.close();
    // The memory still counts across a restart: the first check after it is written, and the 23 hours start from it.
    now += 3600e3;
    s = setup(root, { now: () => now });
    assert.equal((await s.w.buttonCheck({ ...CHECK(), missingCount: 1, missing: ['BB0003'] })).unchanged, undefined, 'at start again');
    now += RESEND_MS - 1;
    assert.equal((await s.w.buttonCheck({ ...CHECK(), missingCount: 1, missing: ['BB0003'] })).unchanged, true);
    now += 1;
    assert.equal((await s.w.buttonCheck({ ...CHECK(), missingCount: 1, missing: ['BB0003'] })).unchanged, undefined, 'a day later: sent again');
    assert.equal(s.files().length, 6);
    // A failed write is not remembered: the same check goes at the next call.
    await s.w.close();
    s = setup(root, { now: () => now });
    fs.rmSync(s.leaf, { recursive: true, force: true });
    assert.equal((await s.w.buttonCheck(CHECK())).ok, false);
    fs.mkdirSync(s.leaf, { recursive: true });
    assert.equal((await s.w.buttonCheck(CHECK())).unchanged, undefined);
    await s.w.close();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
