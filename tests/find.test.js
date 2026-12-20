'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { lookup } = require('../tools/find.cjs');

test('source lookup ranks current definitions, references and tests with bounded output', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'source-lookup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: root });
  const write = (file, body) => {
    const abs = path.join(root, file);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body);
  };
  write('src/sample.js', '// compute()\nfunction compute(x) {\n  return x * 2;\n}\n');
  execFileSync('git', ['add', 'src/sample.js'], { cwd: root });
  write('src/caller.js', ('compute(' + 'x'.repeat(3000) + ');\n').repeat(50));
  write('tests/example.test.js', 'assert.equal(compute(2), 4);');
  write('private/data.js', 'compute()');
  write('src/private/data.js', 'compute()');
  write('tests/fixtures/no.js', 'compute()');
  write('vendor/example.js', 'compute()');
  write('dist/out.js', 'compute()');
  if (process.platform !== 'win32')
    fs.symlinkSync('../private/data.js', path.join(root, 'src/link.js'));
  const result = lookup('compute', root);
  assert.match(result, /^definitions \(1\/1\)\nsrc\/sample.js:2 /);
  assert.match(result, /src\/caller.js:1 /);
  assert.match(result, /tests\/example.test.js:1 /);
  assert.ok(result.length < 2200);
  assert.equal(lookup('--files', root), 'src/caller.js\nsrc/sample.js\ntests/example.test.js');
  assert.throws(() => lookup('../data.js:2', root));
  assert.throws(() => lookup('src/sample.js:999', root));
  assert.match(lookup('src/sample.js:2', root), /3 +return x \* 2/);
  write('src/sample.js', 'function updated() {}');
  assert.match(lookup('UPDATED', root), /src\/sample.js:1/);
  assert.match(lookup('[.*]', root), /^No source matches/);
  write('src/other.js', '  async function doThing(x) {}\nconst other = { run() {} };\n  updated(x) {');
  assert.equal(lookup('--defs doThing updated compute updated', root),
    'doThing src/other.js:1\nupdated src/other.js:3 src/sample.js:1\ncompute no definition found');
  assert.throws(() => lookup('--defs', root));
  assert.throws(() => lookup('--defs .*', root));
  assert.throws(() => lookup('--defs ' + Array(13).fill('x').join(' '), root));
  assert.equal(lookup('src/other.js:1:12', root), lookup('src/other.js:1', root));
});
