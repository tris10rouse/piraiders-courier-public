// C-001: the contract (docs/contract/) and its fixtures. Every case's expected.json is hand-written from the contract;
// the reference readers in helpers/contract_reference.js must agree with each one.
'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const ref = require('./helpers/contract_reference');
const gen = require('../tools/contract_fixtures');

const FIX = path.join(ref.CONTRACT, 'fixtures');
const valid = ref.makeValidator(ref.loadSchemas());
const cases = dir => fs.readdirSync(path.join(FIX, dir)).filter(n => fs.statSync(path.join(FIX, dir, n)).isDirectory()).sort();
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));

test('contract: the documents and schemas exist and name their versions', () => {
  for (const f of ['board-list.md', 'report-2.md', 'report-3.md', 'README.md']) assert.ok(fs.existsSync(path.join(ref.CONTRACT, f)), f);
  const s = ref.loadSchemas();
  assert.equal(s['board-list.schema.json']['x-contract'], 'piraiders-board-list/1');
  assert.equal(s['report-2.schema.json']['x-contract'], 'piraiders-engine-report/2');
  assert.equal(s['board-list.schema.json'].properties.contractVersion.const, 'piraiders-board-list/1');
  assert.equal(s['report-2.schema.json'].properties.contractVersion.const, 'piraiders-engine-report/2');
  assert.equal(s['report-3.schema.json']['x-contract'], 'piraiders-engine-report/3');
  assert.equal(s['report-3.schema.json'].properties.contractVersion.const, 'piraiders-engine-report/3');
});

test('contract: the fixture inputs are exactly what tools/contract_fixtures.js writes', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'courier-fixtures-'));
  try {
    gen.write(tmp);
    const list = (root) => {
      const out = [];
      const walk = d => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); fs.statSync(p).isDirectory() ? walk(p) : out.push(path.relative(root, p)); } };
      walk(root); return out.filter(p => path.basename(p) !== 'expected.json').sort();
    };
    // from-scheduler/ holds lists the Scheduler wrote (C-032, tools/scheduler_lists.js), not this generator's; updates/
    // is tools/update_fixtures.js's (C-037, tests/updates.test.js).
    const mine = list(tmp), committed = list(FIX).filter(p => p !== 'README.md' && !['from-scheduler', 'updates'].includes(p.split(path.sep)[0]));
    assert.deepEqual(committed, mine);
    for (const p of mine) assert.ok(fs.readFileSync(path.join(tmp, p)).equals(fs.readFileSync(path.join(FIX, p))), p);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('contract: every case has a hand-written expected.json', () => {
  for (const d of ['board-lists', 'reports', 'colours', 'reports-1.1', 'school-names']) for (const c of cases(d)) assert.ok(fs.existsSync(path.join(FIX, d, c, 'expected.json')), d + '/' + c);
});

for (const c of cases('board-lists')) {
  test('board list ' + c, () => {
    const exp = readJson(path.join(FIX, 'board-lists', c, 'expected.json'));
    const bytes = fs.readFileSync(path.join(FIX, 'board-lists', c, 'list.json'));
    const prior = exp.prior && Object.assign({}, exp.prior, { bytes: fs.readFileSync(path.join(FIX, exp.prior.bytes)) });
    const got = ref.readList(valid, bytes, exp.folder, prior);
    assert.equal(got.result, exp.result);
    if (exp.result === 'applied') {
      assert.equal(got.clearsPrevious, exp.clearsPrevious);
      assert.deepEqual(got.entries, exp.entries);
    }
  });
}

for (const c of cases('colours')) {
  test('colours file ' + c, () => {
    const exp = readJson(path.join(FIX, 'colours', c, 'expected.json'));
    assert.equal(valid('colours.schema.json', ref.strictParse(fs.readFileSync(path.join(FIX, 'colours', c, 'colours.json')), 1048576)), exp.valid);
  });
}
for (const c of cases('school-names')) test('school names file ' + c, () => {
  const exp = readJson(path.join(FIX, 'school-names', c, 'expected.json')), doc = ref.strictParse(fs.readFileSync(path.join(FIX, 'school-names', c, 'schools.json')), 1048576);
  assert.equal(valid('school-names.schema.json', doc), exp.valid);
  assert.equal(contractAjv()('school-names.schema.json', doc), exp.valid);
});

const ctx = readJson(path.join(FIX, 'reports', 'context.json'));
for (const c of cases('reports')) {
  test('report ' + c, () => {
    const exp = readJson(path.join(FIX, 'reports', c, 'expected.json'));
    const bytes = fs.readFileSync(path.join(FIX, 'reports', c, exp.leaf, exp.file));
    if (exp.result !== 'UNREADABLE') assert.ok(bytes.length <= ref.MAX_REPORT_BYTES);
    assert.equal(ref.readReport(valid, bytes, exp.leaf, exp.file, ctx), exp.result);
  });
}

test('reports: no field carries a path or free text, except button names and file names in button_map', () => {
  const allowed = new Set(['buttonName', 'fileName']);
  for (const c of cases('reports')) {
    const exp = readJson(path.join(FIX, 'reports', c, 'expected.json'));
    if (exp.result !== 'applied') continue;
    const walk = (v, key) => {
      if (Array.isArray(v)) return v.forEach(x => walk(x, key));
      if (v && typeof v === 'object') return Object.entries(v).forEach(([k, x]) => walk(x, k));
      if (typeof v !== 'string' || allowed.has(key)) return;
      if (key === 'contractVersion') return assert.match(v, /^piraiders-engine-report\/2$/);
      assert.match(v, /^[A-Za-z0-9_.:+-]+$/, c + ': ' + key + ' = ' + v);
      assert.doesNotMatch(v, /[\\/]/, c + ': ' + key);
    };
    walk(JSON.parse(fs.readFileSync(path.join(FIX, 'reports', c, exp.leaf, exp.file), 'utf8')), '');
  }
});

// The checks the fixtures rely on, each shown to bite on its own.
test('strict JSON: duplicate key, BOM, fraction, unsafe integer, depth and size are refused', () => {
  const p = s => () => ref.strictParse(Buffer.from(s), 1000);
  assert.deepEqual(ref.strictParse(Buffer.from('{"a":[1,{"b":null}]}'), 1000), { a: [1, { b: null }] });
  assert.throws(p('{"a":1,"a":2}'), /duplicate/);
  assert.throws(() => ref.strictParse(Buffer.from('\ufeff{}'), 1000), /bom/);
  assert.throws(p('{"a":1.5}'), /integer/);
  assert.throws(p('{"a":9007199254740992}'), /unsafe/);
  assert.doesNotThrow(p('['.repeat(33) + ']'.repeat(33)));          // innermost at depth 32, as the Engine counts
  assert.throws(p('['.repeat(34) + ']'.repeat(34)), /depth/);
  assert.doesNotThrow(p('{"a":'.repeat(32) + '1' + '}'.repeat(32)));
  assert.throws(p('{"a":'.repeat(33) + '1' + '}'.repeat(33)), /depth/);
  assert.throws(p('"\\ud800"'), /surrogate/);
  assert.throws(p('"\\udc00x"'), /surrogate/);
  assert.equal(ref.strictParse(Buffer.from('"\\ud83c\\udfc8"'), 100), '\u{1F3C8}');
  assert.throws(() => ref.strictParse(Buffer.from('[1]'), 2), /too big/);
  assert.throws(() => ref.strictParse(Buffer.from([0x22, 0xff, 0x22]), 10));
});

test('schema checker: inherited names are not properties, and object equality ignores key order', () => {
  const v = ref.makeValidator({ 'a.json': { type: 'object', required: ['x'], properties: { x: { type: 'integer' } }, additionalProperties: false },
    'b.json': { type: 'object', required: ['constructor'] }, 'u.json': { type: 'array', uniqueItems: true }, 'c.json': { const: { a: 1, b: 2 } } });
  for (const k of ['constructor', 'toString', 'hasOwnProperty']) assert.ok(!v('a.json', JSON.parse('{"x":1,"' + k + '":5}')), k);
  assert.ok(!v('a.json', ref.strictParse(Buffer.from('{"x":1,"__proto__":5}'), 100)));
  assert.ok(!v('b.json', {}));
  assert.ok(!v('u.json', [{ a: 1, b: 2 }, { b: 2, a: 1 }]));
  assert.ok(v('c.json', { b: 2, a: 1 }));
});

test('schema checker: date-time is asserted', () => {
  const v = ref.makeValidator({ 'd.json': { type: 'string', format: 'date-time' } });
  for (const good of ['2026-12-04T16:02:11.250-06:00', '2028-02-29T00:00:00Z']) assert.ok(v('d.json', good), good);
  for (const bad of ['2026-13-45T99:99:99Z', '2026-02-29T00:00:00Z', '2026-04-31T00:00:00Z', '2026-12-04 16:02:11Z']) assert.ok(!v('d.json', bad), bad);
});

test('schema checker: refuses keywords it does not know, so a schema can never be half-checked', () => {
  const v = ref.makeValidator({ 'x.json': { type: 'object', patternProperties: { '^a': true } } });
  assert.throws(() => v('x.json', {}), /not supported/);
});

test('board list schema: file names Windows would change or refuse', () => {
  const fileName = { $ref: 'board-list.schema.json#/$defs/fileName' };
  const v = ref.makeValidator(Object.assign(ref.loadSchemas(), { 't.json': fileName }));
  for (const good of ['hype-opening.mp4', 'Welcome still.png', 'CONSOLE.mp4', 'con-hype.mp4', 'a']) assert.ok(v('t.json', good), good);
  for (const bad of [' a.mp4', 'CON', 'con.mp4', 'Lpt1.png', 'nul', 'a.', 'a ', ' a', 'a/b', 'a\\b', 'a:b', 'a?', 'x'.repeat(121), '']) assert.ok(!v('t.json', bad), JSON.stringify(bad));
});

test('board list schema: drive paths stay under the PiRaiders folder, each segment a name Windows holds as it is', () => {
  const v = ref.makeValidator(Object.assign(ref.loadSchemas(), { 't.json': { $ref: 'board-list.schema.json#/$defs/drivePath' } }));
  for (const good of ['a.mp4', 'Hype Videos/2026-2027/a.mp4', 'a/..b/c', 'a/b..c', "Rock & Roll's #1 – é \u{1F3C8}.mp4", 'CONSOLE/con-a.png', 'COM10/a'])
    assert.ok(v('t.json', good), good);
  for (const bad of ['/a', 'a//b', 'a/', '../a', 'a/../b', 'a/./b', '.', '..', 'a\\b', 'a\u0001b', 'Senior: Night?.mp4', 'C:/a', 'a"b', 'a|b',
    'a/CON/b', 'a/con.txt', 'nul', 'Lpt1/a', 'a /b', 'a/ b', ' a', 'a./b', 'a/b.', 'a/b ']) assert.ok(!v('t.json', bad), JSON.stringify(bad));
});

test('board list schema: a team code is the Shorthand in capitals, 1 to 12 characters, never a device name', () => {
  const v = ref.makeValidator(Object.assign(ref.loadSchemas(), { 't.json': { $ref: 'board-list.schema.json#/$defs/entry/properties/teamCode' } }));
  for (const good of ['ROW', 'A', 'WEHS', 'PRNC', 'ABCDEFGHIJKL', 'COM10', null]) assert.ok(v('t.json', good), String(good));
  for (const bad of ['row', 'ABCDEFGHIJKLM', '', 'J J P', 'CON', 'PRN', 'AUX', 'NUL', 'COM1', 'LPT9', 'R-W']) assert.ok(!v('t.json', bad), bad);
});

test('board list schema: a button name is free text as typed in Daktronics, without control characters', () => {
  const v = ref.makeValidator(Object.assign(ref.loadSchemas(), { 't.json': { $ref: 'board-list.schema.json#/$defs/buttonName' } }));
  for (const good of ['Opening hype', 'Él "Opening" hype \u{1F3C8}', 'a', 'Rowlett 10/15 hype', 'C:\\RTD', 'a:b', 'x'.repeat(64), '\u{1F3C8}'.repeat(64)])
    assert.ok(v('t.json', good), good);
  for (const bad of [' a', 'a ', 'a\u0001', 'a\nb', 'a\u007f', '', 'x'.repeat(65), '\u{1F3C8}'.repeat(65)]) assert.ok(!v('t.json', bad), JSON.stringify(bad));
});

// Draft 1.0: every contract document and schema says it is frozen.
test('contract: 1.0, frozen, everywhere', () => {
  for (const f of ['README.md', 'board-list.md', 'report-2.md', 'AGREEMENT.md']) assert.match(fs.readFileSync(path.join(ref.CONTRACT, f), 'utf8'), /1\.0, frozen/, f);
  for (const [f, sch] of Object.entries(ref.loadSchemas())) {
    if (['report-3.schema.json', 'school-names.schema.json'].includes(f)) continue;   // contracts 1.1 (C-024, below) and 1.5
    assert.match(sch.title, /1\.0, frozen/, f);
    assert.doesNotMatch(sch.title, /draft/, f);
  }
});

test('reports: the biggest button_map the schema allows fits in a version 2 file, as the Engine prints it', () => {
  // 100 buttons, every name at its longest in 4-byte characters, the largest keys and numbers, 2-space printing.
  const astral = n => '\u{1F3C8}'.repeat(n);
  const msg = { contractVersion: 'piraiders-engine-report/2', messageId: '70ccb1cb-6d6a-4a30-ab52-9c914acd256f', installationId: '6a1f0b2c-7d3e-4f5a-9b6c-1d2e3f4a5b6c',
    reportEpoch: 999999, reportSequence: 9999999999, observedAt: '2026-12-04T16:02:11.250-06:00', engineVersion: 'x'.repeat(40),
    feedId: '7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f', epoch: 999999, kind: 'button_map',
    buttonMap: { boardKey: 'BD12345678', buttons: Array.from({ length: 100 }, () => ({ buttonKey: 'BB12345678', buttonName: astral(64), fileName: astral(116) + '.mp4' })) },
    auth: { alg: 'HMAC-SHA256', keyId: 'k9999', mac: 'a'.repeat(64) } };
  assert.ok(valid('report-2.schema.json', msg));
  const size = Buffer.byteLength(JSON.stringify(msg, null, 2) + '\n');
  assert.ok(size > 16384, 'over version 1\'s limit: ' + size);
  assert.ok(size <= ref.MAX_REPORT_BYTES, size + ' bytes');
});

test('reports: a signed fixture verifies, and any changed byte of it does not', () => {
  const exp = readJson(path.join(FIX, 'reports', '01-delivered', 'expected.json'));
  const bytes = fs.readFileSync(path.join(FIX, 'reports', '01-delivered', exp.leaf, exp.file));
  const msg = JSON.parse(bytes);
  const body = Object.assign({}, msg); delete body.auth;
  const mac = crypto.createHmac('sha256', Buffer.from(gen.KEYS.k2, 'hex')).update(ref.jcs(body)).digest('hex');
  assert.equal(msg.auth.mac, mac);
  assert.equal(ref.readReport(valid, bytes, exp.leaf, exp.file, ctx), 'applied');
  // A change that keeps it schema-valid and published: only the mac can catch it.
  const changed = Buffer.from(bytes.toString().replace('"observedAt":"2026-12-04T16:02:11.250', '"observedAt":"2026-12-04T16:02:12.250'));
  assert.ok(!changed.equals(bytes));
  assert.equal(ref.readReport(valid, changed, exp.leaf, exp.file, ctx), 'NOT_AUTHORIZED');
});

// C-014: the same schemas through Ajv 2020 + formats, set up as the Engine's gate sets it (vendor/engine/
// exchange-schema-gate.cjs), must give the reference checker's verdict on every fixture document that parses.
function contractAjv() {
  const NM = path.join(__dirname, '..', 'vendor', 'node_modules');
  const Ajv2020 = require(path.join(NM, 'ajv', 'dist', '2020')), addFormats = require(path.join(NM, 'ajv-formats'));
  assert.equal(require(path.join(NM, 'ajv', 'package.json')).version, '8.20.0');
  assert.equal(require(path.join(NM, 'ajv-formats', 'package.json')).version, '3.0.1');
  const ajv = new Ajv2020({ strictSchema: true, strictTypes: false, strictTuples: false, allErrors: false, ownProperties: true,
    coerceTypes: false, useDefaults: false, removeAdditional: false, validateFormats: true });
  ajv.addKeyword({ keyword: 'x-contract', schemaType: 'string', valid: true });
  addFormats(ajv, { mode: 'full', formats: ['date-time'] });
  const s = ref.loadSchemas(), out = {};
  for (const [f, schema] of Object.entries(s)) out[f] = ajv.compile(schema);   // strict: an unknown keyword throws here
  return (file, v) => out[file](v);
}

function fixtureDocuments() {
  const out = [];
  const walk = (d, schema) => {
    for (const n of fs.readdirSync(d).sort()) {
      const p = path.join(d, n);
      if (fs.statSync(p).isDirectory()) walk(p, schema);
      else if (n.endsWith('.json') && n !== 'expected.json' && n !== 'context.json') out.push({ p: path.relative(FIX, p), schema });
    }
  };
  walk(path.join(FIX, 'board-lists'), 'board-list.schema.json');
  walk(path.join(FIX, 'reports'), 'report-2.schema.json');
  walk(path.join(FIX, 'reports-1.1'), 'by contractVersion');
  walk(path.join(FIX, 'colours'), 'colours.schema.json');
  walk(path.join(FIX, 'school-names'), 'school-names.schema.json');
  return out;
}

test('contract: Ajv 2020 + formats (strict, as the Engine gate) and the reference checker agree on every fixture', () => {
  const ajvValid = contractAjv(), seen = {};
  let parsed = 0;
  for (const { p, schema: folder } of fixtureDocuments()) {
    let schema = folder;
    let doc;
    try { doc = ref.strictParse(fs.readFileSync(path.join(FIX, p)), 1048576); } catch (e) { continue; } // refused before any schema
    parsed++;
    if (schema === 'by contractVersion') schema = doc.contractVersion === 'piraiders-engine-report/3' ? 'report-3.schema.json' : 'report-2.schema.json';
    const mine = valid(schema, doc), theirs = ajvValid(schema, doc);
    assert.equal(theirs, mine, p + ': Ajv says ' + theirs + ', the reference checker ' + mine);
    seen[schema + ' ' + mine] = true;
  }
  assert.ok(parsed >= 40, 'only ' + parsed + ' fixture documents parsed');
  for (const f of ['board-list.schema.json', 'report-2.schema.json', 'colours.schema.json', 'report-3.schema.json', 'school-names.schema.json']) for (const v of [true, false]) assert.ok(seen[f + ' ' + v], f + ' has no ' + v + ' case');
});

test('contract: Ajv refuses what each SCHEMA_INVALID fixture expects it to refuse', () => {
  const ajvValid = contractAjv();
  let n = 0;
  for (const c of cases('board-lists')) {
    if (readJson(path.join(FIX, 'board-lists', c, 'expected.json')).result !== 'SCHEMA_INVALID') continue;
    n++; assert.equal(ajvValid('board-list.schema.json', ref.strictParse(fs.readFileSync(path.join(FIX, 'board-lists', c, 'list.json')), 1048576)), false, c);
  }
  for (const c of cases('reports')) {
    const exp = readJson(path.join(FIX, 'reports', c, 'expected.json'));
    if (exp.result !== 'SCHEMA_INVALID' || c === '24-job-twice-in-a-heartbeat') continue;   // D6 is checked after the schema
    n++; assert.equal(ajvValid('report-2.schema.json', ref.strictParse(fs.readFileSync(path.join(FIX, 'reports', c, exp.leaf, exp.file)), ref.MAX_REPORT_BYTES)), false, c);
  }
  for (const c of cases('reports-1.1')) {
    const exp = readJson(path.join(FIX, 'reports-1.1', c, 'expected.json'));
    if (exp.result !== 'SCHEMA_INVALID' || /^0[67]-/.test(c)) continue;   // 06, 07: B1 is checked after the schema
    const doc = ref.strictParse(fs.readFileSync(path.join(FIX, 'reports-1.1', c, exp.leaf, exp.file)), ref.MAX_REPORT_BYTES);
    n++; assert.equal(ajvValid(doc.contractVersion === 'piraiders-engine-report/3' ? 'report-3.schema.json' : 'report-2.schema.json', doc), false, c);
  }
  for (const c of cases('colours')) {
    if (readJson(path.join(FIX, 'colours', c, 'expected.json')).valid) continue;
    n++; assert.equal(ajvValid('colours.schema.json', ref.strictParse(fs.readFileSync(path.join(FIX, 'colours', c, 'colours.json')), 1048576)), false, c);
  }
  assert.ok(n > 0);
});

// Review of C-014: no fixture reaches maxLength, maxItems or uniqueItems, so documents at each limit and one past it
// (and repeated tags) are built from the valid fixtures. Each must get the stated verdict from both checkers.
test('contract: Ajv and the reference checker agree at every length, count and uniqueness limit of the schemas', () => {
  const ajvValid = contractAjv();
  const load = p => ref.strictParse(fs.readFileSync(path.join(FIX, p)), 1048576);
  const list = () => load('board-lists/01-valid/list.json');
  const rep = c => { const dir = c.includes('/') ? c : path.join('reports', c);
    return load(fs.readdirSync(path.join(FIX, dir)).filter(n => n !== 'expected.json')
      .map(d => path.join(dir, d, fs.readdirSync(path.join(FIX, dir, d))[0]))[0]); };
  const times = (n, f) => Array.from({ length: n }, (_, k) => f(k));
  const cases = [];
  const add = (label, schema, make, want) => cases.push({ label, schema, doc: make(), want });
  const L = 'board-list.schema.json', R = 'report-2.schema.json';
  for (const [n, want] of [[64, true], [65, false]]) {
    add('boardName ' + n, L, () => Object.assign(list(), { boardName: 'a'.repeat(n) }), want);
    add('boardName ' + n + ' astral', L, () => Object.assign(list(), { boardName: '\u{1F3C8}'.repeat(n) }), want); // code points, not UTF-16 units
    add('buttonName ' + n, R, () => { const d = rep('04-button-map'); d.buttonMap.buttons[0].buttonName = 'b'.repeat(n); return d; }, want);
  }
  for (const [n, want] of [[120, true], [121, false]]) add('suggestedFileName ' + n, L, () => { const d = list(); d.files[1].suggestedFileName = 'f'.repeat(n - 4) + '.mp4'; return d; }, want);
  for (const [n, want] of [[400, true], [401, false]]) add('drivePath ' + n, L, () => { const d = list(); d.files[0].drivePath = 'd'.repeat(n); return d; }, want);
  for (const [n, want] of [[50, true], [51, false]]) add('windows ' + n, L, () => { const d = list(); d.windows = times(n, () => d.windows[0]); return d; }, want);
  for (const [n, want] of [[2000, true], [2001, false]]) add('files ' + n, L, () => { const d = list(); d.files = times(n, () => d.files[0]); return d; }, want);
  for (const [n, want] of [[8, true], [9, false]]) add('tags ' + n, L, () => { const d = list(); d.files[0].tags = times(n, k => 't' + k); return d; }, want);
  add('tags repeated', L, () => { const d = list(); d.files[0].tags = ['hype', 'game', 'hype']; return d; }, false);
  for (const [n, want] of [[100, true], [101, false]]) add('buttons ' + n, R, () => { const d = rep('04-button-map'); d.buttonMap.buttons = times(n, () => d.buttonMap.buttons[1]); return d; }, want);
  for (const [n, want] of [[8, true], [9, false]]) {
    add('heartbeat boards ' + n, R, () => { const d = rep('05-courier-heartbeat'); d.courier.boards = times(n, k => ({ boardKey: 'BD' + String(k + 1).padStart(4, '0'), listSequence: 1 })); return d; }, want);
    add('heartbeat jobs ' + n, R, () => { const d = rep('05-courier-heartbeat'); d.courier.jobs = times(n, () => d.courier.jobs[0]); return d; }, want);
  }
  const col = () => load('colours/01-valid/colours.json'), C2 = 'colours.schema.json';
  for (const [n, want] of [[200, true], [201, false]]) add('colour schools ' + n, C2, () => { const d = col(); d.schools = {}; for (let k = 0; k < n; k++) d.schools['T' + k] = { primary: null, secondary: null }; return d; }, want);
  const names = () => load('school-names/01-valid/schools.json'), C3 = 'school-names.schema.json';
  for (const [n, want] of [[200, true], [201, false]]) add('named schools ' + n, C3, () => { const d = names(); d.schools = {}; for (let k = 0; k < n; k++) d.schools['T' + k] = { name: 'School ' + k, mascot: null }; return d; }, want);
  for (const [name, want] of [['N'.repeat(100), true], ['N'.repeat(101), false], [' Northfield', false], ['Northfield ', false], ['North\nfield', false]]) add('school name ' + JSON.stringify(name.slice(0, 12)) + ' ' + name.length, C3, () => { const d = names(); d.schools.NTH.name = name; return d; }, want);
  add('colour school named CON', C2, () => { const d = col(); d.schools.CON = d.schools.ROW; return d; }, false);
  for (const [n, want] of [[50, true], [51, false]]) add('eventKeys ' + n, L, () => { const d = list(); d.files[0].eventKeys = times(n, k => 'EV' + String(k + 1000)); return d; }, want);
  add('eventKeys repeated', L, () => { const d = list(); d.files[0].eventKeys = ['EV0101', 'EV0101']; return d; }, false);
  const R3 = 'report-3.schema.json', bc = () => rep('reports-1.1/01-button-check');
  for (const [n, want] of [[100, true], [101, false]]) {
    add('button_check missing ' + n, R3, () => { const d = bc(); d.buttonCheck.missing = times(n, k => 'BB' + String(k + 1000)); return d; }, want);
    for (const f of ['buttonCount', 'missingCount', 'uncheckedCount']) add('button_check ' + f + ' ' + n, R3, () => { const d = bc(); d.buttonCheck[f] = n; return d; }, want);
  }
  for (const c of cases) {
    assert.equal(valid(c.schema, c.doc), c.want, 'reference checker: ' + c.label);
    assert.equal(ajvValid(c.schema, c.doc), c.want, 'Ajv: ' + c.label);
  }
});

// minLength is 1 wherever the schemas use it, and each of those patterns also needs a character, so no contract
// document can tell minLength apart: it is checked on a small schema of its own, with the other three beside it.
test('contract: Ajv and the reference checker agree on minLength, maxLength, maxItems and uniqueItems', () => {
  const NM = path.join(__dirname, '..', 'vendor', 'node_modules');
  const Ajv2020 = require(path.join(NM, 'ajv', 'dist', '2020'));
  const ajv = new Ajv2020({ strictSchema: true, ownProperties: true });
  const schemas = { 's.json': { type: 'string', minLength: 2, maxLength: 3 }, 'a.json': { type: 'array', maxItems: 2, uniqueItems: true } };
  const mine = ref.makeValidator(schemas);
  for (const [f, v, want] of [['s.json', 'a', false], ['s.json', 'ab', true], ['s.json', 'abc', true], ['s.json', 'abcd', false],
    ['s.json', '\u{1F3C8}', false], ['s.json', '\u{1F3C8}\u{1F3C8}', true],
    ['a.json', [1, 2], true], ['a.json', [1, 2, 3], false], ['a.json', [1, 1], false], ['a.json', [{ a: 1, b: 2 }, { b: 2, a: 1 }], false]]) {
    assert.equal(mine(f, v), want, 'reference checker: ' + f + ' ' + JSON.stringify(v));
    assert.equal(ajv.validate(schemas[f], v), want, 'Ajv: ' + f + ' ' + JSON.stringify(v));
  }
});

// ---------- contract 1.1 (C-024): version 3, button_check (report-3.md) ----------
const FROZEN_1_0 = {   // sha256 of each 1.0 document as frozen on Dec 2 (line endings as LF); 1.1 must not change them
  'report-2.md': '51e1408c4c0d00e4c726cd8f842e6e7d893ae926fc629f7270c1b73781565ba1',
  'report-2.schema.json': '834f73e1b27a6db1c1e7ed4fa498aba858a9b9395d4f63f4ad147347aa9af22a',
  'board-list.md': 'a25efd593ab76de07f41de13b7744523c0614ab34c480863e17ca51654af6d87',
  'board-list.schema.json': 'c1fa270d0f2b1e8293464033df0c5b68144de5490814098e3b9f29f22017b27f',
  'colours.schema.json': '8e759b7e4b3995571632a093905044740b3fac2e94b20ed41898c7e7c246ff39'
};
const FROZEN_1_0_FIXTURES = 'f949849e14d7f8d233477e6aa3b9e29186cf1d74459b7c317b14e24d9d5e5a16';
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
function fixtures10Hash() {
  const files = [];
  const walk = d => { for (const n of fs.readdirSync(d).sort()) { const p = path.join(d, n); fs.statSync(p).isDirectory() ? walk(p) : files.push(p); } };
  for (const d of ['board-lists', 'reports', 'colours']) walk(path.join(FIX, d));
  return sha(files.map(p => path.relative(FIX, p).split(path.sep).join('/') + ' ' + sha(fs.readFileSync(p))).join('\n'));
}

test('contract 1.1: the 1.0 documents, schemas and fixtures are byte for byte as frozen', () => {
  for (const [f, want] of Object.entries(FROZEN_1_0)) assert.equal(sha(fs.readFileSync(path.join(ref.CONTRACT, f), 'utf8').replace(/\r\n/g, '\n')), want, f);
  assert.equal(fixtures10Hash(), FROZEN_1_0_FIXTURES);
});

test('contract 1.1: frozen (Dec 2), everywhere it is written', () => {
  for (const f of ['report-3.md', 'README.md', 'AGREEMENT.md']) {
    const text = fs.readFileSync(path.join(ref.CONTRACT, f), 'utf8');
    assert.match(text, /1\.1, frozen \(Dec 2, 2026\)/, f);
    assert.doesNotMatch(text, /1\.1, draft/, f);
  }
  const t = ref.loadSchemas()['report-3.schema.json'].title;
  assert.match(t, /contract 1\.1, frozen/);
  assert.doesNotMatch(t, /draft/);
});

test('contract 1.1: a check is resent at least daily, and an unknown key is never a refusal (the side reviews)', () => {
  const text = fs.readFileSync(path.join(ref.CONTRACT, 'report-3.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(text, /at least once every 24 hours/);
  assert.match(text, /bc:<installationId>:<boardKey>/);
  assert.match(text, /never a reason to refuse/);
  const a = readJson(path.join(FIX, 'reports-1.1', '01-button-check', 'expected.json')), b = readJson(path.join(FIX, 'reports-1.1', '18-the-same-check-a-day-later', 'expected.json'));
  const m = f => JSON.parse(fs.readFileSync(path.join(FIX, 'reports-1.1', f.c, f.x.leaf, f.x.file), 'utf8'));
  const first = m({ c: '01-button-check', x: a }), again = m({ c: '18-the-same-check-a-day-later', x: b });
  assert.deepEqual(again.buttonCheck, first.buttonCheck);
  assert.notEqual(again.messageId, first.messageId);
  assert.equal(b.result, 'applied');
});

test('contract 1.1: version 3 keeps version 2\'s envelope word for word, and only button_check', () => {
  const s = ref.loadSchemas(), v2 = s['report-2.schema.json'], v3 = s['report-3.schema.json'];
  assert.deepEqual(v3.required, v2.required);
  assert.deepEqual(v3.allOf[0], v2.allOf[0]);                       // feedId null means epoch null
  for (const k of ['messageId', 'installationId', 'reportEpoch', 'reportSequence', 'observedAt', 'engineVersion', 'feedId', 'epoch', 'auth'])
    assert.deepEqual(v3.properties[k], v2.properties[k], k);
  for (const k of ['uuid', 'seq', 'sha256', 'boardKey', 'auth']) assert.deepEqual(v3.$defs[k], v2.$defs[k], k);
  assert.deepEqual(v3.properties.kind.enum, ['button_check']);
  assert.deepEqual(Object.keys(v3.properties).sort(), Object.keys(v2.properties).filter(k => !['delivery', 'deliveryFailure', 'space', 'buttonMap', 'courier'].includes(k)).concat('buttonCheck').sort());
  assert.ok(!v2.properties.kind.enum.includes('button_check'));
});

for (const c of cases('reports-1.1')) {
  test('report 1.1 ' + c, () => {
    const exp = readJson(path.join(FIX, 'reports-1.1', c, 'expected.json'));
    const bytes = fs.readFileSync(path.join(FIX, 'reports-1.1', c, exp.leaf, exp.file));
    assert.equal(ref.readReport11(valid, bytes, exp.leaf, exp.file, ctx), exp.result, 'a 1.1 reader');
    assert.equal(ref.readReport(valid, bytes, exp.leaf, exp.file, ctx), exp.result1_0, 'a 1.0 reader');
  });
}

test('contract 1.1: a 1.1 reader gives every 1.0 report case its 1.0 answer, but 16 (version 3) is now SCHEMA_INVALID', () => {
  for (const c of cases('reports')) {
    const exp = readJson(path.join(FIX, 'reports', c, 'expected.json'));
    const got = ref.readReport11(valid, fs.readFileSync(path.join(FIX, 'reports', c, exp.leaf, exp.file)), exp.leaf, exp.file, ctx);
    assert.equal(got, c === '16-unknown-version' ? 'SCHEMA_INVALID' : exp.result, c);
  }
});

test('contract 1.1: a 1.0 reader never applies a version 3 file, and a 1.1 courier\'s heartbeat reads the same to both', () => {
  let v3 = 0;
  for (const c of cases('reports-1.1')) {
    const exp = readJson(path.join(FIX, 'reports-1.1', c, 'expected.json'));
    const doc = JSON.parse(fs.readFileSync(path.join(FIX, 'reports-1.1', c, exp.leaf, exp.file), 'utf8'));
    if (doc.contractVersion === 'piraiders-engine-report/3') { v3++; assert.notEqual(exp.result1_0, 'applied', c); }
    if (doc.kind === 'courier_heartbeat' && doc.contractVersion === 'piraiders-engine-report/2') assert.equal(exp.result, exp.result1_0, c);
  }
  assert.ok(v3 >= 10);
});

test('contract 1.1: button_check carries keys and counts only, never a name, a file name or a path', () => {
  for (const c of cases('reports-1.1')) {
    const exp = readJson(path.join(FIX, 'reports-1.1', c, 'expected.json'));
    if (exp.result !== 'applied') continue;
    const walk = (v, key) => {
      if (Array.isArray(v)) return v.forEach(x => walk(x, key));
      if (v && typeof v === 'object') return Object.entries(v).forEach(([k, x]) => walk(x, k));
      if (typeof v !== 'string') return;
      if (key === 'contractVersion') return assert.match(v, /^piraiders-engine-report\/[23]$/);
      if (key === 'missing') return assert.match(v, /^BB[0-9]{4,8}$/, c);
      assert.match(v, /^[A-Za-z0-9_.:+-]+$/, c + ': ' + key + ' = ' + v);
    };
    walk(JSON.parse(fs.readFileSync(path.join(FIX, 'reports-1.1', c, exp.leaf, exp.file), 'utf8')), '');
  }
  const bc = ref.loadSchemas()['report-3.schema.json'].$defs.buttonCheck;
  assert.deepEqual(Object.keys(bc.properties).sort(), ['boardKey', 'buttonCount', 'missing', 'missingCount', 'uncheckedCount']);
  assert.equal(bc.additionalProperties, false);
});

test('contract 1.1: the biggest button_check the schema allows fits in 16,384 bytes, as the Engine prints it', () => {
  const msg = { contractVersion: 'piraiders-engine-report/3', messageId: '70ccb1cb-6d6a-4a30-ab52-9c914acd256f', installationId: '6a1f0b2c-7d3e-4f5a-9b6c-1d2e3f4a5b6c',
    reportEpoch: 999999, reportSequence: 9999999999, observedAt: '2026-12-04T16:02:11.250-06:00', engineVersion: 'x'.repeat(40),
    feedId: '7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f', epoch: 999999, kind: 'button_check',
    buttonCheck: { boardKey: 'BD12345678', buttonCount: 100, missingCount: 100, uncheckedCount: 0, missing: Array.from({ length: 100 }, (_, k) => 'BB' + String(12345000 + k)) },
    auth: { alg: 'HMAC-SHA256', keyId: 'k9999', mac: 'a'.repeat(64) } };
  assert.ok(valid('report-3.schema.json', msg));
  const size = Buffer.byteLength(JSON.stringify(msg, null, 2) + '\n');
  assert.ok(size <= ref.MAX_REPORT_3_BYTES, size + ' bytes');
  assert.ok(size < 4000, size + ' bytes');
});
