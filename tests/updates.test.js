// C-037: courier updates, format 1 (docs/contract/updates.md): the release manifest and the update note, their schemas,
// their fixtures, and the courier's reader (src/core/update.js), which must give every case's hand-written expected.json.
'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const ref = require('./helpers/contract_reference');
const gen = require('../tools/update_fixtures');
const up = require('../src/core/update.js');

const ROOT = path.join(__dirname, '..');
const FIX = path.join(ref.CONTRACT, 'fixtures', 'updates');
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const cases = d => fs.readdirSync(path.join(FIX, d)).filter(n => fs.statSync(path.join(FIX, d, n)).isDirectory()).sort();
const SCHEMAS = ['release-manifest.schema.json', 'update-note.schema.json'];
const schemas = Object.fromEntries(SCHEMAS.map(f => [f, readJson(path.join(ref.CONTRACT, f))]));

// The schemas through Ajv 2020 + formats, set up as src/machine/boardlist.js sets it (the Engine gate's options).
function ajvFor() {
  const NM = path.join(ROOT, 'vendor', 'node_modules');
  const Ajv2020 = require(path.join(NM, 'ajv', 'dist', '2020')), addFormats = require(path.join(NM, 'ajv-formats'));
  const ajv = new Ajv2020({ strictSchema: true, strictTypes: false, strictTuples: false, allErrors: false, ownProperties: true,
    coerceTypes: false, useDefaults: false, removeAdditional: false, validateFormats: true });
  ajv.addKeyword({ keyword: 'x-contract', schemaType: 'string', valid: true });
  addFormats(ajv, { mode: 'full', formats: ['date-time'] });
  return ajv;
}
const ajv = ajvFor();
const ajvManifest = ajv.compile(schemas['release-manifest.schema.json']);
const ajvNote = ajv.compile(schemas['update-note.schema.json']);
const refValid = ref.makeValidator(schemas);
const validators = { validManifest: d => ajvManifest(d), validNote: d => ajvNote(d) };
const refValidators = { validManifest: d => refValid('release-manifest.schema.json', d), validNote: d => refValid('update-note.schema.json', d) };
const ctx = readJson(path.join(FIX, 'context.json'));
const own = { installationId: ctx.installationId, keyId: ctx.keyId, secretHex: ctx.secretHex };

test('updates: the documents, schemas and the reader\'s copies exist and name their formats', () => {
  assert.ok(fs.existsSync(path.join(ref.CONTRACT, 'updates.md')));
  assert.equal(schemas['release-manifest.schema.json']['x-contract'], 'piraiders-courier-release/1');
  assert.equal(schemas['update-note.schema.json']['x-contract'], 'piraiders-courier-update/1');
  assert.equal(schemas['release-manifest.schema.json'].properties.format.const, up.RELEASE_FORMAT);
  assert.equal(schemas['update-note.schema.json'].properties.format.const, up.NOTE_FORMAT);
  for (const f of SCHEMAS) assert.deepEqual(readJson(path.join(ROOT, 'src', 'core', 'contract', f)), schemas[f], f);
});

test('updates: format 1, agreed (Dec 4, 2026), everywhere it is written', () => {
  for (const f of ['updates.md', 'README.md', 'AGREEMENT.md']) assert.match(fs.readFileSync(path.join(ref.CONTRACT, f), 'utf8'), /format 1, agreed \(Dec 4, 2026\)/, f);
  for (const f of SCHEMAS) assert.match(schemas[f].title, /format 1 \(agreed Dec 4, 2026; a change is formatVersion 2\)/, f);
});

test('updates: the fixture inputs are exactly what tools/update_fixtures.js writes', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'courier-update-fixtures-'));
  try {
    gen.write(tmp);
    const list = root => {
      const out = [];
      const walk = d => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); fs.statSync(p).isDirectory() ? walk(p) : out.push(path.relative(root, p)); } };
      walk(root); return out.filter(p => path.basename(p) !== 'expected.json').sort();
    };
    const mine = list(tmp);
    assert.deepEqual(list(FIX), mine);
    for (const p of mine) assert.ok(fs.readFileSync(path.join(tmp, p)).equals(fs.readFileSync(path.join(FIX, p))), p);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('updates: every case has a hand-written expected.json, and both kinds of refusal are there', () => {
  for (const d of ['manifests', 'notes']) for (const c of cases(d)) assert.ok(fs.existsSync(path.join(FIX, d, c, 'expected.json')), d + '/' + c);
  const results = new Set(cases('notes').map(c => readJson(path.join(FIX, 'notes', c, 'expected.json')).result));
  for (const code of Object.values(up.CODES).filter(c => c !== up.CODES.MANIFEST_INVALID)) assert.ok(results.has(code), code);
  assert.ok(cases('manifests').some(c => !readJson(path.join(FIX, 'manifests', c, 'expected.json')).valid));
});

for (const c of cases('manifests')) {
  test('update manifest ' + c, () => {
    const exp = readJson(path.join(FIX, 'manifests', c, 'expected.json'));
    const bytes = fs.readFileSync(path.join(FIX, 'manifests', c, 'release-manifest.json'));
    for (const v of [validators, refValidators]) {
      const got = up.readManifest(bytes, v.validManifest);
      assert.equal(got.ok, exp.valid);
      if (!exp.valid) assert.equal(got.code, 'RELEASE_MANIFEST_INVALID');
    }
  });
}

function noteCase(c, v = validators) {
  const exp = readJson(path.join(FIX, 'notes', c, 'expected.json'));
  const dir = path.join(FIX, 'notes', c, exp.folder);
  const m = path.join(dir, up.MANIFEST_NAME);
  return { exp, got: up.readNote({ folder: exp.folder, noteBytes: fs.readFileSync(path.join(dir, up.noteName(own.installationId))),
    manifestBytes: fs.existsSync(m) ? fs.readFileSync(m) : null }, own, v) };
}

for (const c of cases('notes')) {
  test('update note ' + c, () => {
    for (const v of [validators, refValidators]) {
      const { exp, got } = noteCase(c, v);
      assert.equal(got.result, exp.result);
      if (exp.result === 'ready') { assert.equal(got.mode, exp.mode); assert.equal(got.now, exp.now); assert.equal(got.version, exp.folder); }
    }
  });
}

test('updates: Ajv and the reference checker agree on every fixture document that parses', () => {
  let n = 0;
  for (const c of cases('manifests')) {
    const b = fs.readFileSync(path.join(FIX, 'manifests', c, 'release-manifest.json'));
    let d; try { d = ref.strictParse(b, 1 << 20); } catch { continue; }
    assert.equal(ajvManifest(d), refValid('release-manifest.schema.json', d), c); n++;
  }
  for (const c of cases('notes')) {
    const exp = readJson(path.join(FIX, 'notes', c, 'expected.json'));
    const b = fs.readFileSync(path.join(FIX, 'notes', c, exp.folder, up.noteName(own.installationId)));
    let d; try { d = ref.strictParse(b, 1 << 20); } catch { continue; }
    assert.equal(ajvNote(d), refValid('update-note.schema.json', d), c); n++;
  }
  assert.ok(n > 40);
});

test('updates: a note signed by the Scheduler\'s way (JCS without auth, HMAC-SHA256) is what the reader checks', () => {
  const n = gen.sign({ format: 'piraiders-courier-update', formatVersion: 1, installationId: own.installationId, version: '1.0.0',
    commit: 'a'.repeat(40), kind: 'full', buildSha256: 'b'.repeat(64), manifestSha256: 'c'.repeat(64), appliesTo: null, mode: 'safe',
    now: false, completedAt: '2026-12-04T14:05:00-06:00' });
  const body = Object.assign({}, n); delete body.auth;
  // JCS: keys sorted by code unit, no spaces (RFC 8785 for strings, booleans, null and safe integers).
  assert.equal(up.jcs(body), '{"appliesTo":null,"buildSha256":"' + 'b'.repeat(64) + '","commit":"' + 'a'.repeat(40) +
    '","completedAt":"2026-12-04T14:05:00-06:00","format":"piraiders-courier-update","formatVersion":1,"installationId":"' +
    own.installationId + '","kind":"full","manifestSha256":"' + 'c'.repeat(64) + '","mode":"safe","now":false,"version":"1.0.0"}');
  assert.equal(n.auth.mac, crypto.createHmac('sha256', Buffer.from(own.secretHex, 'hex')).update(up.jcs(body)).digest('hex'));
});

test('updates: every format 1 version is a valid engineVersion in a version 2 or 3 report (U6)', () => {
  const v = schemas['release-manifest.schema.json'].$defs.version;
  assert.deepEqual(schemas['update-note.schema.json'].$defs.version.pattern, v.pattern);
  assert.equal(schemas['update-note.schema.json'].$defs.version.maxLength, v.maxLength);
  for (const f of ['report-2.schema.json', 'report-3.schema.json']) {
    const ev = new RegExp(readJson(path.join(ref.CONTRACT, f)).properties.engineVersion.pattern, 'u');
    for (const s of ['0.0.0-build.1', '0.1.0-build.42', '999999.999999.999999-build.999999999'])
      { assert.ok(new RegExp(v.pattern, 'u').test(s) && s.length <= v.maxLength, s); assert.ok(ev.test(s), f + ' ' + s); }
  }
});

test('updates: the limits are the contract\'s (M1, N1; cases manifests 03, 21 and notes 05, 06 sit on each side)', () => {
  assert.equal(up.MAX_MANIFEST_BYTES, 65536);
  assert.equal(up.MAX_NOTE_BYTES, 4096);
  assert.equal(up.PART_BYTES_MAX, schemas['release-manifest.schema.json'].properties.partBytesMax.maximum);
  assert.equal(up.readManifest('{}', validators.validManifest).ok, false);   // bytes only, never a string
});

test('updates: the reader never throws, whatever the folder holds', () => {
  const junk = [Buffer.alloc(0), Buffer.from('null'), Buffer.from('[]'), Buffer.from('"x"'), Buffer.from('{"format":"piraiders-courier-update","formatVersion":1}'),
    Buffer.from([0xff, 0xfe]), Buffer.from('{"a":1.5}')];
  for (const b of junk) {
    assert.equal(up.readManifest(b, validators.validManifest).ok, false);
    assert.notEqual(up.readNote({ folder: '0.1.0-build.42', noteBytes: b, manifestBytes: b }, own, validators).result, 'ready');
  }
});

test('updates: the reader is pure (no file system, no clock, nothing but node:crypto and the board list\'s strict JSON)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'core', 'update.js'), 'utf8');
  const reqs = [...src.matchAll(/require\('([^']+)'\)/g)].map(m => m[1]).sort();
  assert.deepEqual(reqs, ['./boardlist.js', 'crypto']);
  assert.doesNotMatch(src, /Date\.now|new Date\(|Math\.random/);
});

test('updates: the install rules say hard rule 1 wins in both modes and on Update now (updates.md I1-I7)', () => {
  const t = fs.readFileSync(path.join(ref.CONTRACT, 'updates.md'), 'utf8').replace(/\s+/g, ' ');
  for (const s of ['never while a copy is running', 'never while a file it handles is open or playing', 'Send now never lifts',
    'at most one a night', 'the version before is kept']) assert.ok(t.includes(s), s);
});

test('updates: versions are ordered as numbers, X, Y, Z, then the build number (I5)', () => {
  const order = ['0.0.0-build.1', '0.0.0-build.2', '0.0.0-build.10', '0.0.0-build.99', '0.0.0-build.100', '0.0.1-build.1',
    '0.1.0-build.1', '0.10.0-build.1', '1.0.0-build.1', '999999.999999.999999-build.999999999'];
  for (let i = 0; i < order.length; i++) for (let j = 0; j < order.length; j++)
    assert.equal(up.versionCompare(order[i], order[j]), Math.sign(i - j), order[i] + ' vs ' + order[j]);
  for (const bad of ['1.0.0', '01.2.3-build.1', '0.1.0-build.042', '0.1.0-build.0', '0.1.0-rc.1', '', null])
    assert.throws(() => up.versionCompare(bad, '0.0.0-build.1'), /VERSION_INVALID/, String(bad));
  // The reader's version rule is the schema's.
  const v = new RegExp(schemas['release-manifest.schema.json'].$defs.version.pattern, 'u');
  for (const s of order.concat(['1.0.0', '01.2.3-build.1', '0.1.0-build.042', '0.1.0-build.0'])) assert.equal(up.VERSION_RE.test(s), v.test(s), s);
});

test('updates: the contract settles the review points (U1 tag and redirect, never backwards, holds, packs)', () => {
  const t = fs.readFileSync(path.join(ref.CONTRACT, 'updates.md'), 'utf8').replace(/\s+/g, ' ');
  for (const s of ['followRedirects false', 'with no login, key or `Authorization` header', 'under that same `<tag>`', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'never logged or stored',
    'lower than the newest it has already copied', 'publishing a higher version', 'always copies the full parts',
    'within the last 24 hours', '60 minutes after', 'including after going back', 'engineParseStrict', 'case-sensitive'])
    assert.ok(t.includes(s), s);
});
