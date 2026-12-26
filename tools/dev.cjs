'use strict';
// Local iteration only. Product changes and main keep the full cross-platform checks.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

// Keep this list deliberately narrow. Copy, restore, holds, credentials, updates,
// pins, contracts, packaging and shared code default to the full gate.
const focus = new Map([
  ['tools/dev.cjs', ['dev']],
  ['tools/find.cjs', ['find']],
  ['OPERATOR-CHECKLIST.md', ['own_folders', 'setup', 'words']],
  ['src/app/ui/window.html', ['buttons', 'own_folders', 'restore', 'setup', 'tray']],
  ['src/app/guide.js', ['exchange_place', 'own_folders', 'setup', 'tray']],
  ['src/app/tray.ps1', ['tray']],
  ['src/app/trayhost.js', ['tray']],
  ['src/core/tray.js', ['buttons', 'own_folders', 'pass', 'recent', 'restore', 'setup', 'tray']]
]);

// Opt-in first pass only. Pair each known module with its primary regression file.
// New modules must opt in explicitly. Integration and release checks stay in --full.
const primary = new Map();
for (const name of ['boardlist', 'buttons', 'copy', 'hold', 'jobs', 'pass', 'recent', 'restore', 'setup', 'tray'])
  primary.set('src/core/' + name + '.js', name);
for (const name of ['boardlist', 'buttons', 'copy', 'pass', 'recent', 'reports', 'setup', 'store'])
  primary.set('src/machine/' + name + '.js', name);
for (const name of ['pass_buttons', 'pass_deliver', 'pass_lists', 'pass_restores'])
  primary.set('src/machine/' + name + '.js', 'pass');
primary.set('src/core/update.js', 'updates');
primary.set('src/machine/update.js', 'self_update');
primary.set('src/machine/guided.js', 'setup');
primary.set('src/machine/pause.js', 'recent');
primary.set('src/machine/ondisk.js', 'pass');
primary.set('src/machine/season.js', 'pass');
primary.set('src/machine/stay.js', 'pass');
primary.set('src/core/stay.js', 'pass');
primary.set('src/app/ui.js', 'tray');
primary.set('src/app/window.js', 'tray');
primary.set('src/app/worker.js', 'package');
primary.set('packaging/install.js', 'installer');
primary.set('tools/release.js', 'publish');
primary.set('tools/lib/release_publish.js', 'publish');

function choose(files, quick = false) {
  const names = new Set();
  if (!files.length) return { kind: 'full' };
  for (const file of files) {
    if (['README.md', 'CLAUDE.md', 'DEPLOYMENT.md'].includes(file)) continue;
    if (quick && primary.has(file)) {
      names.add(primary.get(file));
      continue;
    }
    const test = /^tests\/([a-z0-9_-]+)\.test\.js$/.exec(file);
    const selected = test ? [test[1]] : focus.get(file);
    if (!selected) return { kind: 'full' };
    for (const name of selected) names.add(name);
    if (file.startsWith('src/')) { names.add('words'); names.add('motion'); }
  }
  return names.size ? { kind: 'focused', tests: [...names].sort() } : { kind: 'docs' };
}

function plan(cwd, explicit = [], quick = false) {
  const git = (...args) => execFileSync('git', args, {cwd, encoding: 'utf8', stdio: 'pipe'});
  try {
    let base = 'HEAD', files = explicit;
    if (!files.length) {
      base = git('merge-base', 'origin/main', 'HEAD').trim();
      const changes = git('diff', '--no-renames', '--name-status', '-z', base, '--').split('\0');
      files = git('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean);
      for (let i = 0; i < changes.length - 1; i += 2) {
        if (!['A', 'M'].includes(changes[i])) return {kind: 'full'};
        files.push(changes[i + 1]);
      }
    }
    const selection = choose(files, quick);
    if (selection.kind !== 'full' && !files.every(f => fs.lstatSync(path.join(cwd, f)).isFile()))
      return {kind: 'full'};
    if (selection.kind !== 'docs') return selection;
    if (explicit.length) base = git('merge-base', 'origin/main', 'HEAD').trim();
    return {...selection, base, files};
  } catch {
    return {kind: 'full'};
  }
}

function run(args) {
  const quick = args.includes('--quick');
  const matches = args.filter(s => s.startsWith('--match='));
  const match = matches[0]?.slice(8);
  const paths = args.filter(s => !['--plan', '--full', '--quick'].includes(s) && !matches.includes(s));
  if (paths.some(p => p.startsWith('-')) || ((quick || paths.length) && args.includes('--full')) ||
      (matches.length && (!match || match.length > 180 || /[\x00-\x1f]/.test(match) || matches.length > 1 ||
        !quick || paths.length !== 1))) {
    console.error('Usage: node tools/dev.cjs [--plan] [--full | [--quick [--match=text]] repo-relative paths...]');
    return 2;
  }
  const cwd = path.resolve(__dirname, '..');
  const p = args.includes('--full') ? {kind: 'full'} : plan(cwd, paths.map(s => s.replaceAll('\\', '/').replace(/^\.\//, '')), quick);
  if (match && (p.kind !== 'focused' || p.tests.length !== 1)) {
    console.error('--match needs one test file or a module with one primary test');
    return 2;
  }
  const label = p.kind === 'focused' ? (quick ? 'quick ' : 'focused ') + p.tests.join(', ') +
    (match ? ' matching ' + JSON.stringify(match) : '') :
    p.kind === 'docs' ? 'docs diff check' : 'full npm run check';
  if (args.includes('--plan')) { console.log(label); return 0; }

  // Direct Node invocation avoids a second process and exposes a genuine zero-test
  // count for an unmatched name. A multi-file run still needs worker isolation.
  const flags = quick && p.tests?.length === 1 ? [] : ['--test'];
  if (match) flags.push('--test-name-pattern=' + match.replace(/[.*+?^${}()|/[\]\\]/g, '\\$&'));
  const [cmd, ...argv] = p.kind === 'focused' ?
    [process.execPath, ...flags, '--test-reporter=tap', ...p.tests.map(n => 'tests/' + n + '.test.js')] :
    p.kind === 'docs' ? ['git', 'diff', '--check', p.base, '--', ...new Set(p.files)] :
    process.platform === 'win32' ? ['cmd.exe', '/d', '/c', 'npm run check'] : ['npm', 'run', 'check'];
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT;
  const start = Date.now();
  const r = spawnSync(cmd, argv, {cwd, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024});
  const output = [r.stdout, r.stderr, r.error?.message].filter(Boolean).join('\n');
  const info = (output.match(/^# (?:pass|fail|skipped) \d{1,9}$/gm) || []).slice(-3);
  const empty = quick && p.kind === 'focused' && !info.some(s => /^# pass [1-9]/.test(s));
  const ok = r.status === 0 && !r.error && !empty;
  console.log([ok ? 'PASS' : 'FAIL', label, ...info, (Date.now() - start) + 'ms'].join(' '));
  if (!ok) {
    if (empty && r.status === 0) console.error('No passing tests. Check the filter and platform skips.');
    const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'courier-check-')), 'check.log');
    fs.writeFileSync(log, output, {mode: 0o600});
    const first = output.search(/^not ok /m);
    console.error(first < 0 ? output.slice(-1200) : output.slice(first, first + 1200));
    console.error('Local log:', log);
    return 1;
  }
  return 0;
}

module.exports = {choose, plan};
if (require.main === module) process.exitCode = run(process.argv.slice(2));
