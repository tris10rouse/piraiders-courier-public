'use strict';
// PRs use GitHub's merged tree. Only narrow a known, complete comparison to its first parent.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');

function choose(raw) {
  const fields = raw.split('\0');
  if (fields.pop() !== '' || !fields.length || fields.length % 2) return { mode: 'full' };
  const tests = new Set();
  for (let i = 0; i < fields.length; i += 2) {
    if (!/^:(100644|000000) 100644 [0-9a-f]+ [0-9a-f]+ [AM]$/.test(fields[i])) return { mode: 'full' };
    const file = fields[i + 1];
    if (['CLAUDE.md', 'README.md'].includes(file)) continue;
    if (file === 'tools/find.cjs') tests.add('tests/find.test.js');
    else if (file === 'tools/dev.cjs') tests.add('tests/dev.test.js');
    else if (/^tests\/[a-z0-9_-]+\.test\.js$/.test(file)) tests.add(file);
    else return { mode: 'full' };
  }
  return { mode: 'focused', tests: [...tests].sort() };
}

function plan(base, git) {
  if (!/^[0-9a-f]{40}$/.test(base)) return { mode: 'full' };
  try {
    if (git('rev-parse', 'HEAD^1').trim() !== base) return { mode: 'full' };
    return choose(git('diff', '--raw', '-z', '--no-renames', base, 'HEAD', '--'));
  } catch {
    return { mode: 'full' };
  }
}

if (require.main === module) {
  const { GITHUB_EVENT_NAME, PR_BASE, GITHUB_OUTPUT } = process.env;
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' });
  const p = plan(GITHUB_EVENT_NAME === 'pull_request' ? PR_BASE : '', git);
  console.log('Review checks:', p.mode);
  if (p.mode === 'focused') {
    execFileSync('git', ['diff', '--check', PR_BASE, 'HEAD'], { stdio: 'inherit' });
    if (p.tests.length) execFileSync(process.execPath, ['--test', ...p.tests], { stdio: 'inherit' });
  }
  fs.appendFileSync(GITHUB_OUTPUT, 'mode=' + p.mode + '\n');
}
module.exports = { choose, plan };
