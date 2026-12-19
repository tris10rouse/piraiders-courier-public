'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { choose, plan } = require('../tools/dev.cjs');

test('dev combines focused checks and includes every window and checklist reader', () => {
  assert.equal(choose(['README.md', 'DEPLOYMENT.md', 'CLAUDE.md']).kind, 'docs');
  assert.deepEqual(choose(['OPERATOR-CHECKLIST.md']).tests, ['own_folders', 'setup', 'words']);
  assert.deepEqual(choose(['src/app/ui/window.html', 'tests/buttons.test.js', 'src/app/tray.ps1']).tests,
    ['buttons', 'motion', 'own_folders', 'restore', 'setup', 'tray', 'words']);
  assert.deepEqual(choose(['tools/dev.cjs', 'tools/find.cjs', 'tests/jobs.test.js']).tests, ['dev', 'find', 'jobs']);
});

test('dev never shrinks an unknown, sensitive or empty change', () => {
  assert.equal(choose([]).kind, 'full');
  for (const file of ['src/app/window.js', 'src/machine/copy.js', 'src/core/hold.js', 'docs/contract/README.md',
    'tests/helpers/fake_tray.js', 'vendor/engine/PIN.json', 'package.json', 'packaging/install.js',
    'tests/../../test.js', 'tests/a b.test.js', '.github/workflows/check.yml', 'toString']) {
    assert.equal(choose(['README.md', file, 'tools/dev.cjs']).kind, 'full', file);
  }
});

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'courier-dev-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=x@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], {cwd, stdio: 'pipe'});
  const put = (name, data = 'sample\n') => fs.writeFileSync(path.join(cwd, name), data);
  fs.mkdirSync(path.join(cwd, 'tests'));
  git('init', '-q');
  for (const name of ['README.md', 'tests/a.test.js', 'tests/b.test.js']) put(name);
  git('add', '.');
  git('commit', '-qm', 'base');
  return {cwd, git, put};
}

test('dev scans branch, index, unstaged and untracked files and fails closed on missing base or renames', t => {
  const {cwd, git, put} = fixture(t);
  put('README.md', 'edit\n');
  assert.equal(plan(cwd).kind, 'full');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.equal(plan(cwd).kind, 'docs');
  put('tests/a.test.js', 'edit\n');
  git('commit', '-qam', 'feature');
  put('tests/b.test.js', 'edit\n');
  git('add', 'tests/b.test.js');
  put('OPERATOR-CHECKLIST.md');
  put('README.md', 'again\n');
  assert.deepEqual(plan(cwd).tests, ['a', 'b', 'own_folders', 'setup', 'words']);
  put('another file.js');
  assert.equal(plan(cwd).kind, 'full');
  fs.unlinkSync(path.join(cwd, 'another file.js'));
  git('mv', 'tests/a.test.js', 'tests/c.test.js');
  assert.equal(plan(cwd).kind, 'full');
});

test('dev previews without running tests, bounds diagnostics and propagates errors', t => {
  const {cwd, put} = fixture(t);
  fs.mkdirSync(path.join(cwd, 'tools'));
  fs.copyFileSync(path.join(__dirname, '../tools/dev.cjs'), path.join(cwd, 'tools/dev.cjs'));
  const env = {...process.env, TMPDIR: cwd, TEMP: cwd, TMP: cwd};
  const run = (...args) => spawnSync(process.execPath, ['tools/dev.cjs', ...args], {cwd, env, encoding: 'utf8'});
  const file = 'tests/a.test.js';
  put(file, "require('node:test')('short failure', () => { throw Error('reason ' + 'x'.repeat(5000)); });");
  assert.equal(run('--plan', file).stdout.trim(), 'focused a');
  assert.equal(run('--plan', './' + file).stdout.trim(), 'focused a');
  assert.equal(run('--plan', '--full').stdout.trim(), 'full npm run check');
  assert.equal(run('--full', file).status, 2);
  const fail = run(file);
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /not ok 1 - short failure/);
  assert.ok(fail.stderr.length < 2000);
  const log = fail.stderr.match(/Local log: (.*)/)[1];
  assert.ok(fs.readFileSync(log, 'utf8').includes('x'.repeat(5000)));
  put(file, "require('node:test')('ok', () => console.log('y'.repeat(5000)));");
  const ok = run(file);
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /^PASS focused a # pass 1 # fail 0 # skipped 0/);
  assert.ok(ok.stdout.length < 100);
});
