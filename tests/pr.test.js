'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { choose, plan } = require('../tools/pr.cjs');
const edit = file => ':100644 100644 aabb11 ccdd22 M\0' + file + '\0';

test('PR scope combines known standalone tests and keeps the full gate for risky mixtures', () => {
  assert.deepEqual(choose(edit('README.md')), {mode:'focused', tests:[]});
  const files = ['CLAUDE.md', 'tools/dev.cjs', 'tests/dev.test.js', 'tools/find.cjs'].map(edit).join('');
  assert.deepEqual(choose(files), {mode:'focused', tests:['tests/dev.test.js', 'tests/find.test.js']});
  for (const other of ['src/app.js', 'tools/pr.cjs', 'DEPLOYMENT.md', 'package.json', 'tests/data.json',
    '.github/workflows/check.yml', 'unknown', 'tests/../test.test.js', 'tests/file.test.js\n']) {
    assert.equal(choose(files + edit(other)).mode, 'full', other);
  }
  for (const raw of ['', files.slice(0, -1), files.replace(' M\0', ' D\0'), files.replace('100644', '120000')])
    assert.equal(choose(raw).mode, 'full');
});

test('only the matching PR base may narrow checks', () => {
  const base = 'a'.repeat(40);
  const git = cmd => cmd === 'rev-parse' ? base + '\n' : edit('README.md');
  assert.equal(plan(base, git).mode, 'focused');
  assert.equal(plan('', git).mode, 'full');
  assert.equal(plan('b'.repeat(40), git).mode, 'full');
  assert.equal(plan(base, () => { throw Error('missing base'); }).mode, 'full');
});
