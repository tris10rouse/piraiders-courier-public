'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { lookup, locate } = require('../tools/find.cjs');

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
  assert.equal(locate(['src', 'compute'], root), 'compute src/caller.js:1-12 src/sample.js:1-2 +38 more');
  assert.equal(locate(['./src/caller.js', 'Compute', 'no match'], root), 'Compute 1-50\nno match no matches');
  assert.throws(() => locate(['src/private/data.js','compute'], root));
  assert.throws(() => locate(['src/link.js','compute'], root));
  assert.throws(() => locate(['../src', 'compute'], root));
  assert.throws(() => lookup('../data.js:2', root));
  assert.throws(() => lookup('src/sample.js:999', root));
  assert.match(lookup('src/sample.js:2', root), /3 +return x \* 2/);
  write('src/sample.js', 'function updated() {}');
  assert.match(lookup('UPDATED', root), /src\/sample.js:1/);
  assert.match(lookup('[.*]', root), /^No source matches/);
  write('src/other.js', '  async function doThing(x) {}\nconst other = { run() {} };\n  updated(x) {');
  assert.equal(lookup('--defs doThing updated compute updated', root),
    'doThing src/other.js:1\nupdated src/other.js:3 src/sample.js:1\ncompute no definition found');
  write('src/page.html', '<script>\nasync function drawPage() {}\n</script>');
  write('src/host.ps1', 'function Send($m) {\n}\nfunction New-Dot($r) {\n}');
  assert.equal(lookup('--defs drawPage Send New-Dot New', root),
    'drawPage src/page.html:2\nSend src/host.ps1:1\nNew-Dot src/host.ps1:3\nNew no definition found');
  assert.throws(() => lookup('--defs', root));
  assert.throws(() => lookup('--defs .*', root));
  assert.throws(() => lookup('--defs ' + Array(13).fill('x').join(' '), root));
  assert.equal(lookup('src/other.js:1:12', root), lookup('src/other.js:1', root));
});

test('scoped lookup respects literal phrases, argument boundaries and tracked documentation', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'find-scope-'));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  const git = (...args) => execFileSync('git', args, {cwd:root});
  git('init','-q');
  fs.mkdirSync(path.join(root,'docs'));
  fs.writeFileSync(path.join(root,'docs/guide.md'), 'Two words\r\n[.*]\r\nother\r\ntwo words\r\n');
  fs.writeFileSync(path.join(root,'docs/local.md'), 'two words');
  git('add','docs/guide.md');
  assert.equal(locate(['docs/', 'two words', '[.*]'], root), 'two words docs/guide.md:1,4\n[.*] docs/guide.md:2');
  fs.mkdirSync(path.join(root, 'tools'));
  fs.copyFileSync(require.resolve('../tools/find.cjs'), path.join(root, 'tools/find.cjs'));
  const cli = execFileSync(process.execPath, ['tools/find.cjs', '--in', 'docs/guide.md',
    'two words', '[.*]'], {cwd:root, encoding:'utf8'});
  assert.equal(cli.trim(), 'two words 1,4\n[.*] 2');
  assert.throws(() => locate(['docs'], root));
  assert.throws(() => locate(['docs', ...Array(9).fill('x')], root));
  assert.throws(() => locate(['docs', '\n'], root));
  assert.throws(() => locate(['/', 'anything'], root));
  assert.throws(() => locate(['docs/local.md', 'two words'], root));
});
