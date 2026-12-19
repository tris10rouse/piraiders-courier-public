// C-002: the Engine copies in vendor/engine/ load and behave, every one is pinned, the pin check catches an edit,
// and the npm packages they need are the exact pinned versions, kept in vendor/ with their licences.
'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const ROOT = path.join(__dirname, '..'), V = path.join(ROOT, 'vendor/engine');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const { check } = require('../tools/pin_check.js');
const json = require('../vendor/engine/exchange-json.cjs');
const fp = require('../vendor/engine/exchange-fingerprints.cjs');
const rewrite = require('../vendor/engine/exchange-schema-rewrite.cjs');
const gate = require('../vendor/engine/exchange-schema-gate.cjs');
const report = require('../vendor/engine/exchange-report.cjs');
const writer = require('../vendor/engine/exchange-report-writer.cjs');
const safe = require('../vendor/engine/exchange-safe-read.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'courier-vendor-'));
// SHA-256 over each file's '/'-path and SHA-256, sorted by path (vendor/npm.json › treeSha256).
const treeSha = d => {
  const out = [], walk = r => { for (const n of fs.readdirSync(path.join(d, r)).sort()) { const p = r ? r + '/' + n : n; fs.statSync(path.join(d, p)).isDirectory() ? walk(p) : out.push(p + ' ' + sha(fs.readFileSync(path.join(d, p)))); } };
  walk(''); return sha(out.join('\n'));
};
const codeOf = async p => { try { await p; return 'resolved'; } catch (e) { return e.message; } };

test('vendor: every Engine copy is pinned with its source, commit and both hashes', () => {
  const pin = JSON.parse(fs.readFileSync(path.join(V, 'PIN.json'), 'utf8'));
  for (const f of ['exchange-json.cjs', 'exchange-fingerprints.cjs', 'exchange-schema-gate.cjs', 'exchange-schema-rewrite.cjs',
    'exchange-safe-read.cjs', 'exchange-report.cjs', 'exchange-report-writer.cjs', 'exchange-schemas/provenance.json',
    'report-schemas/report.schema.json']) assert.ok(pin.files[f], f);
  for (const [f, p] of Object.entries(pin.files)) {
    assert.equal(p.sha256, sha(fs.readFileSync(path.join(V, f))), f);
    if (p.changed) assert.notEqual(p.originalSha256, p.sha256, f + ' says changed but is the original');
    else assert.equal(p.originalSha256, p.sha256, f + ' differs from its original but says nothing changed');
  }
  const r = check(ROOT);
  assert.deepEqual(r.problems, []);
});

test('vendor: the pin check fails on an edited copy', () => {
  const root = tmp();
  try {
    fs.cpSync(V, path.join(root, 'vendor/engine'), { recursive: true });
    assert.deepEqual(check(root).problems, []);
    fs.appendFileSync(path.join(root, 'vendor/engine/exchange-json.cjs'), '\n// edited\n');
    assert.deepEqual(check(root).problems, ['exchange-json.cjs: changed since pinned (pin it again with its reason)']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('vendor: exchange-json reads bounded JSON and refuses the rest', () => {
  assert.deepEqual({ ...json.parseExchangeJSON(Buffer.from('{"a":[1,"x",true,null]}')) }, { a: [1, 'x', true, null] });
  for (const bad of ['{"a":1,"a":2}', '\ufeff{}', '{"a":-1}', '{"a":1.5}', '[1,]', '{"a":"\\ud800"}', '[' .repeat(40) + ']'.repeat(40)])
    assert.throws(() => json.parseExchangeJSON(Buffer.from(bad)), /METADATA_INVALID/, bad);
  assert.throws(() => json.parseExchangeJSON('{}'), /METADATA_INVALID/);
});

test('vendor: exchange-fingerprints writes canonical JSON (sorted keys, safe integers only)', () => {
  assert.equal(fp.canonicalExchangeJSON({ b: 1, a: [true, 'é'] }), '{"a":[true,"é"],"b":1}');
  assert.throws(() => fp.canonicalExchangeJSON({ a: 1.5 }), /FINGERPRINT_INPUT_INVALID/);
  assert.match(fp.selectionId(['2026-2027', 'e', 'b', 'event', 'x']), /^sel_[0-9a-f]{32}$/);
});

test('vendor: exchange-schema-rewrite turns contains into allOf/not and counts it', () => {
  const r = rewrite.rewriteDefaultContains({ type: 'array', contains: { const: 1 } });
  assert.equal(r.rewrittenContains, 1);
  assert.deepEqual(r.schema.allOf, [{ not: { type: 'array', items: { not: { const: 1 } } } }]);
  assert.throws(() => rewrite.rewriteDefaultContains({ minContains: 1 }), /SCHEMA_REWRITE_SCOPE/);
});

test('vendor: exchange-schema-gate starts on the pinned Ajv from vendor/ and checks a document', () => {
  const g = gate.createExchangeSchemaGate();
  assert.equal(g.snapshot().ajv, '8.20.0');
  assert.equal(g.snapshot().rewrittenContains, 3);
  const r = g.validate('feed', {});
  assert.equal(r.ok, false); assert.equal(r.code, 'SCHEMA_INVALID');
  assert.equal(g.validate('nope', {}).code, 'SCHEMA_KIND_INVALID');
});

const KEY = { keyId: 'k1', secret: Buffer.alloc(32, 7) };
const IDS = { installationId: '11111111-1111-4111-8111-111111111111', messageId: '22222222-2222-4222-8222-222222222222', feedId: '33333333-3333-4333-8333-333333333333' };
const NOW = Date.UTC(2026, 11, 1, 18, 0, 0);

test('vendor: exchange-report builds, signs and checks a version 1 heartbeat; no free text gets through', () => {
  const b = report.buildReport({ ...IDS, kind: 'heartbeat', reportEpoch: 1, reportSequence: 1, observedAt: report.observedAtFrom(NOW, -360),
    engineVersion: '0.0.0', epoch: 1, engine: { catalogSequence: null, rebindRequired: false, waitingCount: 0 } }, KEY);
  assert.equal(b.fileName, 'r1-s0000000001.json');
  const { auth, ...unsigned } = b.message;
  assert.equal(auth.mac, crypto.createHmac('sha256', KEY.secret).update(fp.canonicalExchangeJSON(unsigned)).digest('hex'));
  assert.deepEqual(report.reportFailure({ condition: 'made up', detail: 'C:\\Users\\someone' }), { code: 'INTERNAL_ERROR', detail: null, willRetry: false });
  assert.throws(() => report.buildReport({ ...IDS, kind: 'heartbeat', reportEpoch: 1, reportSequence: 1, observedAt: 'x', engineVersion: '0', epoch: 1,
    engine: { catalogSequence: null, rebindRequired: false, waitingCount: 0, note: 'free text' } }, KEY), /REPORT_INVALID/);
  const code = 'A'.repeat(52);
  assert.equal(report.decodePairingCode(code).length, 32);
  assert.equal(report.recoverReportEpoch({ leafNames: ['r7-s0000000003.json'], nowMs: Date.UTC(2026, 10, 1) }), 8);
});

test('vendor: exchange-report-writer pairs, writes a heartbeat into the leaf and answers with codes only', async () => {
  const root = tmp();
  try {
    const leaf = path.join(root, 'From Engine', IDS.installationId), state = path.join(root, 'state');
    fs.mkdirSync(leaf, { recursive: true });
    let n = 0, held = null;
    const w = writer.createExchangeReportWriter({ folder: leaf, stateDirectory: state, feedId: IDS.feedId, epoch: 1, engineVersion: '0.0.0' },
      { nowMs: () => NOW, offsetMinutes: () => -360, randomUUID: () => '44444444-4444-4444-8444-' + String(++n).padStart(12, '0'), setTimeout: () => null, clearTimeout: () => {},
        keyStore: { read: async () => held, write: async k => { held = k; } } });   // C-007: the key lives in the caller's key store
    assert.deepEqual(await w.pair({ keyId: 'k1', code: 'A'.repeat(52) }), { ok: true, keyId: 'k1' });
    const r = await w.heartbeat({ catalogSequence: null, rebindRequired: false, waitingCount: 0 });
    // Epoch: whole hours from 2026-11-01 to the injected clock (E6).
    assert.equal(r.ok, true); assert.equal(r.fileName, 'r738-s0000000001.json');
    assert.deepEqual(fs.readdirSync(path.join(leaf, 'reports')), ['r738-s0000000001.json']);
    const text = JSON.stringify(r) + JSON.stringify(await w.status());
    assert.ok(!text.includes(root) && !text.includes('From Engine'), 'an answer carries a path');
    await w.close();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('vendor: exchange-safe-read reads inside the root and refuses escapes, big files and changes while read', async () => {
  const root = tmp();
  try {
    fs.mkdirSync(path.join(root, 'in', 'sub'), { recursive: true });
    fs.writeFileSync(path.join(root, 'in', 'sub', 'list.json'), '{"a":1}');
    fs.writeFileSync(path.join(root, 'outside.json'), '{}');
    const base = path.join(root, 'in');
    const r = await safe.safeReadJSON({ root: base, relative: 'sub/list.json', limit: 100 });
    assert.equal(r.value.a, 1); assert.equal(r.sha256, sha(Buffer.from('{"a":1}')));
    assert.equal(await codeOf(safe.safeReadFile({ root: base, relative: '../outside.json', limit: 100 })), 'UNSAFE_INPUT');
    assert.equal(await codeOf(safe.safeReadFile({ root: base, relative: 'sub', limit: 100 })), 'UNSAFE_INPUT');
    assert.equal(await codeOf(safe.safeReadFile({ root: base, relative: 'sub/list.json', limit: 3 })), 'LIMIT_EXCEEDED');
    assert.equal(await codeOf(safe.safeReadFile({ root: base, relative: 'sub/none.json', limit: 100 })), 'INPUT_UNAVAILABLE');
    assert.equal(await codeOf(safe.safeReadFile({ root: 'relative/path', relative: 'a', limit: 100 })), 'METADATA_INVALID');
    fs.writeFileSync(path.join(root, 'in', 'bad.json'), '{"a":1,"a":2}');
    assert.equal(await codeOf(safe.safeReadJSON({ root: base, relative: 'bad.json', limit: 100 })), 'METADATA_INVALID');
    // The file grows while it is read (Drive still syncing it): given up, nothing returned.
    let calls = 0;
    const active = () => { if (++calls === 5) fs.appendFileSync(path.join(root, 'in', 'sub', 'list.json'), ' '); };
    assert.equal(await codeOf(safe.safeReadFile({ root: base, relative: 'sub/list.json', limit: 100, active })), 'INPUT_CHANGED');
    // The caller's fence (a deadline, a close) stops the read with its own code.
    assert.equal(await codeOf(safe.safeReadFile({ root: base, relative: 'sub/list.json', limit: 100, active: () => { throw Error('CAPTURE_TIMEOUT'); } })), 'CAPTURE_TIMEOUT');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('vendor: exchange-safe-read refuses a link on the way', { skip: process.platform === 'win32' && 'symlinks need Developer Mode on Windows' }, async () => {
  const root = tmp();
  try {
    fs.mkdirSync(path.join(root, 'in')); fs.mkdirSync(path.join(root, 'real'));
    fs.writeFileSync(path.join(root, 'real', 'x.json'), '{}');
    fs.symlinkSync(path.join(root, 'real'), path.join(root, 'in', 'link'));
    fs.symlinkSync(path.join(root, 'real', 'x.json'), path.join(root, 'in', 'file.json'));
    assert.equal(await codeOf(safe.safeReadFile({ root: path.join(root, 'in'), relative: 'link/x.json', limit: 100 })), 'UNSAFE_INPUT');
    assert.equal(await codeOf(safe.safeReadFile({ root: path.join(root, 'in'), relative: 'file.json', limit: 100 })), 'UNSAFE_INPUT');
    assert.equal(await codeOf(safe.safeReadFile({ root: path.join(root, 'in', 'link'), relative: 'x.json', limit: 100 })), 'UNSAFE_INPUT');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// C-015: each safety check of the safe read has a test that fails when that check alone is removed.
const fsp = require('node:fs/promises');
// Swaps one fs/promises function for the length of a call (the copy looks them up at call time).
const patched = async (name, wrap, run) => { const orig = fsp[name]; fsp[name] = wrap(orig); try { return await run(); } finally { fsp[name] = orig; } };
const noWinLinks = { skip: process.platform === 'win32' && 'symlinks need Developer Mode on Windows' };

test('vendor: exchange-safe-read gives up with CAPTURE_TIMEOUT when a read never finishes, by default', { timeout: 15000 }, async () => {
  const root = tmp();
  try {
    fs.writeFileSync(path.join(root, 'x.json'), '{}');
    // A Drive for desktop placeholder that never answers: the open never resolves.
    const hang = () => () => new Promise(() => {});
    const t0 = process.hrtime.bigint();
    assert.equal(await patched('open', hang, () => codeOf(safe.safeReadFile({ root, relative: 'x.json', limit: 100, timeoutMs: 50 }))), 'CAPTURE_TIMEOUT');
    // No timeoutMs and no active: the Engine's 5 seconds still apply.
    assert.equal(await patched('open', hang, () => codeOf(safe.safeReadFile({ root, relative: 'x.json', limit: 100 }))), 'CAPTURE_TIMEOUT');
    assert.ok(process.hrtime.bigint() - t0 < 10_000_000_000n);
    // A caller's own fence does not replace the deadline.
    assert.equal(await patched('open', hang, () => codeOf(safe.safeReadFile({ root, relative: 'x.json', limit: 100, timeoutMs: 50, active: () => {} }))), 'CAPTURE_TIMEOUT');
    for (const timeoutMs of [9, 30001, 1.5, '50']) assert.equal(await codeOf(safe.safeReadFile({ root, relative: 'x.json', limit: 100, timeoutMs })), 'METADATA_INVALID');
    assert.equal((await safe.safeReadFile({ root, relative: 'x.json', limit: 100, timeoutMs: 1000 })).bytes.toString(), '{}');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('vendor: exchange-safe-read refuses a limit over 64 MiB', async () => {
  const root = tmp();
  try {
    fs.writeFileSync(path.join(root, 'x.json'), '{}');
    assert.equal(await codeOf(safe.safeReadFile({ root, relative: 'x.json', limit: 67108865 })), 'METADATA_INVALID');
    assert.equal((await safe.safeReadFile({ root, relative: 'x.json', limit: 67108864 })).bytes.length, 2);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('vendor: exchange-safe-read refuses a link above the root at the root step', noWinLinks, async () => {
  const root = tmp();
  try {
    fs.mkdirSync(path.join(root, 'real', 'in'), { recursive: true }); fs.writeFileSync(path.join(root, 'real', 'in', 'x.json'), '{}');
    fs.symlinkSync(path.join(root, 'real'), path.join(root, 'lnk'));
    // Refused before the read goes past its first fence (a later check would also refuse it, but only after more work).
    let calls = 0; const active = () => { if (++calls === 2) throw Error('READER_CLOSED'); };
    assert.equal(await codeOf(safe.safeReadFile({ root: path.join(root, 'lnk', 'in'), relative: 'x.json', limit: 100, active })), 'UNSAFE_INPUT');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('vendor: exchange-safe-read refuses a link that stays inside the root, before reading', noWinLinks, async () => {
  const root = tmp();
  try {
    fs.mkdirSync(path.join(root, 'in', 'real'), { recursive: true }); fs.writeFileSync(path.join(root, 'in', 'real', 'x.json'), '{}');
    fs.symlinkSync(path.join(root, 'in', 'real'), path.join(root, 'in', 'lnk'));
    let calls = 0; const active = () => { if (++calls === 3) throw Error('READER_CLOSED'); };
    assert.equal(await codeOf(safe.safeReadFile({ root: path.join(root, 'in'), relative: 'lnk/x.json', limit: 100, active })), 'UNSAFE_INPUT');
    assert.equal(await codeOf(safe.safeReadFile({ root: path.join(root, 'in'), relative: 'lnk/x.json', limit: 100 })), 'UNSAFE_INPUT');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('vendor: exchange-safe-read refuses a link put on the way while the file is read', noWinLinks, async () => {
  const root = tmp();
  try {
    const base = path.join(root, 'in');
    fs.mkdirSync(path.join(base, 'sub'), { recursive: true }); fs.writeFileSync(path.join(base, 'sub', 'x.json'), '{}');
    // The folder is moved and a link left in its place: same file, same root, now reached through a link.
    let calls = 0; const active = () => { if (++calls === 6) { fs.renameSync(path.join(base, 'sub'), path.join(base, 'sub2')); fs.symlinkSync(path.join(base, 'sub2'), path.join(base, 'sub')); } };
    assert.equal(await codeOf(safe.safeReadFile({ root: base, relative: 'sub/x.json', limit: 100, active })), 'UNSAFE_INPUT');
    assert.ok(calls >= 6);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('vendor: exchange-safe-read gives up when the root is swapped during the read', { skip: process.platform === 'win32' && 'Windows will not move a folder that holds an open file' }, async () => {
  const root = tmp();
  try {
    const base = path.join(root, 'in');
    fs.mkdirSync(path.join(base, 'sub'), { recursive: true }); fs.writeFileSync(path.join(base, 'sub', 'x.json'), '{}');
    // A new root folder with the same name, holding the very same file: only the root's identity tells.
    let calls = 0; const active = () => { if (++calls === 6) { fs.renameSync(base, base + '.old'); fs.mkdirSync(base); fs.renameSync(path.join(base + '.old', 'sub'), path.join(base, 'sub')); } };
    assert.equal(await codeOf(safe.safeReadFile({ root: base, relative: 'sub/x.json', limit: 100, active })), 'INPUT_CHANGED');
    assert.ok(calls >= 6);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('vendor: exchange-safe-read gives up when the root resolves somewhere else by the end', async () => {
  const root = tmp();
  try {
    const base = path.join(root, 'in');
    fs.mkdirSync(path.join(base, 'sub'), { recursive: true }); fs.writeFileSync(path.join(base, 'sub', 'x.json'), '{}');
    // On Windows a case or short-name change; elsewhere every such change is caught earlier by the link and
    // inside-the-root checks, so the file system is made to say it here.
    let roots = 0;
    const lie = orig => async (p, ...a) => { const r = await orig(p, ...a); return p === base && ++roots === 2 ? r + '-elsewhere' : r; };
    assert.equal(await patched('realpath', lie, () => codeOf(safe.safeReadFile({ root: base, relative: 'sub/x.json', limit: 100 }))), 'INPUT_CHANGED');
    assert.equal(roots, 2);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('vendor: exchange-safe-read never opens through a link that replaced the file after it was checked', noWinLinks, async () => {
  const root = tmp();
  try {
    const file = path.join(root, 'x.json');
    fs.writeFileSync(file, '{}');
    // Swapped between the last check and the open: no fence there, so the open itself must refuse the link.
    let seen = 0;
    const swap = orig => async (p, ...a) => { const r = await orig(p, ...a); if (p === file && ++seen === 2) { fs.renameSync(file, file + '.real'); fs.symlinkSync(file + '.real', file); } return r; };
    assert.equal(await patched('lstat', swap, () => codeOf(safe.safeReadFile({ root, relative: 'x.json', limit: 100 }))), 'UNSAFE_INPUT');
    assert.equal(seen >= 2, true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('vendor: npm packages are the pinned versions with their licences, and nothing else is a dependency', () => {
  const npm = JSON.parse(fs.readFileSync(path.join(ROOT, 'vendor/npm.json'), 'utf8'));
  const dir = path.join(ROOT, 'vendor/node_modules');
  assert.deepEqual(fs.readdirSync(dir).sort(), Object.keys(npm.packages).sort());
  for (const [name, p] of Object.entries(npm.packages)) {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, name, 'package.json'), 'utf8'));
    assert.equal(pkg.version, p.version, name); assert.equal(pkg.license, p.license, name);
    assert.ok(fs.readdirSync(path.join(dir, name)).some(f => /^licen[cs]e/i.test(f)), name + ' has no licence file');
    for (const dep of Object.keys(pkg.dependencies || {})) assert.ok(npm.packages[dep], name + ' needs ' + dep);
    assert.equal(treeSha(path.join(dir, name)), p.treeSha256, name + ': a file changed since it was vendored');
  }
  assert.equal(require.resolve('ajv/dist/2020', { paths: [V] }), path.join(dir, 'ajv', 'dist', '2020.js'));
  const root = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(root.dependencies, undefined);
});
