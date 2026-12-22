'use strict';
// C-038: each green build of main is published (docs/contract/updates.md U1, M1-M5). The publish decision, the newest
// 5 kept and the version name (the Engine's rules, its Q-113 with the review fixes, plus a tag that already exists),
// the parts and the manifest, the release read back, the build's version stamp and the workflow itself. Stand-in
// GitHub answers; nothing is read from or written to GitHub.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const publish = require('../tools/lib/release_publish.js');
const parts = require('../tools/lib/release_parts.js');
const cli = require('../tools/release.js');
const up = require('../src/core/update.js');
const { build } = require('../packaging/build.js');

const ROOT = path.join(__dirname, '..');
const REPO = 'owner/courier';
const SHA = 'b'.repeat(40);
const WF = '.github/workflows/check.yml';
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const tmp = name => fs.mkdtempSync(path.join(os.tmpdir(), name));

function green() {
  return {
    event: { name: 'push', branch: 'main', repository: REPO, sha: SHA },
    repository: REPO, mainHead: SHA, buildCount: 57, agreed: true, releases: [], tagExists: false,
    workflowRuns: [{ path: WF, event: 'push', head_branch: 'main', head_sha: SHA, status: 'completed', conclusion: 'success',
      check_suite_id: 100, run_number: 50, run_attempt: 1 }],
    checkRuns: publish.EXPECTED_CHECKS.map(name => ({ name, status: 'completed', conclusion: 'success',
      started_at: '2026-12-04T10:00:00Z', check_suite: { id: 100 } })),
  };
}
const code = inputs => publish.publishDecision(inputs).code;
const withCheck = (name, change) => { const g = green(); Object.assign(g.checkRuns.find(c => c.name === name), change); return g; };
const own = (count, extra = {}) => ({ id: 9000 + count, tag_name: 'courier-0.1.0-build.' + count, draft: false, prerelease: false, ...extra });

test('publish: every check green on main\'s head publishes', () => {
  assert.deepEqual(publish.publishDecision(green()), { publish: true, code: 'PUBLISH_GO' });
  assert.ok(publish.CODES.includes('PUBLISH_GO') && publish.CODES.includes('PUBLISH_TAG_EXISTS'));
});

test('publish: a red, cancelled, skipped or timed-out check publishes nothing', () => {
  for (const conclusion of ['failure', 'cancelled', 'skipped', 'timed_out', 'neutral', 'action_required', null]) {
    assert.equal(code(withCheck('check (windows-latest)', { conclusion })), 'PUBLISH_CHECK_FAILED', String(conclusion));
  }
  const g = green();
  g.workflowRuns.push({ path: '.github/workflows/new.yml', event: 'push', head_branch: 'main', head_sha: SHA, status: 'completed',
    conclusion: 'startup_failure', check_suite_id: 999, run_number: 1 });
  assert.equal(code(g), 'PUBLISH_CHECK_FAILED', 'a workflow that failed without a check run');
});

test('publish: a check or workflow still running waits; a queued rerun with no start time is the newest', () => {
  assert.equal(code(withCheck('check (ubuntu-latest)', { status: 'in_progress', conclusion: null })), 'PUBLISH_CHECK_RUNNING');
  const g = green();
  g.workflowRuns[0].status = 'queued'; g.workflowRuns[0].conclusion = null;
  assert.equal(code(g), 'PUBLISH_CHECK_RUNNING');
  const q = green();
  q.checkRuns.push({ name: 'check (windows-latest)', status: 'queued', conclusion: null, started_at: null, check_suite: { id: 100 } });
  assert.equal(code(q), 'PUBLISH_CHECK_RUNNING');
  const w = green();
  w.workflowRuns.push({ ...w.workflowRuns[0], run_attempt: 2, status: 'in_progress', conclusion: null });
  assert.equal(code(w), 'PUBLISH_CHECK_RUNNING');
});

test('publish: only the newest run of a check counts (a rerun that passed)', () => {
  const g = green();
  g.checkRuns.push({ name: 'check (windows-latest)', status: 'completed', conclusion: 'failure', started_at: '2026-12-04T09:00:00Z', check_suite: { id: 100 } });
  assert.equal(code(g), 'PUBLISH_GO');
  g.checkRuns.push({ name: 'check (windows-latest)', status: 'completed', conclusion: 'failure', started_at: '2026-12-04T11:00:00Z', check_suite: { id: 100 } });
  assert.equal(code(g), 'PUBLISH_CHECK_FAILED');
});

test('publish: a missing check or workflow publishes nothing; only the main push\'s own runs count', () => {
  const g = green();
  g.checkRuns = g.checkRuns.filter(c => c.name !== 'check (windows-latest)');
  assert.equal(code(g), 'PUBLISH_CHECK_MISSING');
  for (const change of [{ event: 'pull_request' }, { head_sha: 'c'.repeat(40) }, { head_branch: 'wip/C-038' }, { event: 'schedule' }]) {
    const w = green();
    Object.assign(w.workflowRuns[0], change);
    assert.equal(code(w), 'PUBLISH_CHECK_MISSING', JSON.stringify(change));
  }
  const none = green(); none.checkRuns = []; none.workflowRuns = [];
  assert.equal(code(none), 'PUBLISH_CHECK_MISSING');
  // A pull request's (or the weekly pin check's) suite on the same commit: its check runs do not count, red or green.
  const pr = green();
  pr.workflowRuns.push({ path: WF, event: 'pull_request', head_branch: 'wip/x', head_sha: SHA, status: 'completed', conclusion: 'failure', check_suite_id: 555, run_number: 99 });
  pr.checkRuns.push({ name: 'check (windows-latest)', status: 'completed', conclusion: 'failure', started_at: '2026-12-04T13:00:00Z', check_suite: { id: 555 } });
  pr.workflowRuns.push({ path: '.github/workflows/pins.yml', event: 'schedule', head_branch: 'main', head_sha: SHA, status: 'completed', conclusion: 'failure', check_suite_id: 556, run_number: 4 });
  pr.checkRuns.push({ name: 'pins', status: 'completed', conclusion: 'failure', started_at: '2026-12-04T13:00:00Z', check_suite: { id: 556 } });
  assert.equal(code(pr), 'PUBLISH_GO');
});

test('publish: the publishing workflow\'s own runs and check runs are not checks of the build', () => {
  const g = green();
  g.workflowRuns.push({ path: publish.PUBLISH_WORKFLOW, event: 'workflow_run', head_branch: 'main', head_sha: SHA, status: 'in_progress', conclusion: null, check_suite_id: 777, run_number: 3 });
  g.checkRuns.push({ name: 'decide', status: 'in_progress', conclusion: null, started_at: '2026-12-04T12:00:00Z', check_suite: { id: 777 } });
  assert.equal(code(g), 'PUBLISH_GO');
  g.checkRuns.push({ name: 'other', status: 'in_progress', conclusion: null, started_at: '2026-12-04T12:00:00Z', check_suite: { id: 778 } });
  assert.equal(code(g), 'PUBLISH_CHECK_RUNNING', 'a check run of any other suite still counts');
});

test('publish: a workflow path with an @refs suffix is the same workflow', () => {
  const g = green();
  g.workflowRuns[0].path = WF + '@refs/heads/main';
  assert.equal(code(g), 'PUBLISH_GO', 'check.yml@refs/... is check.yml');
  g.workflowRuns.push({ path: publish.PUBLISH_WORKFLOW + '@refs/heads/main', event: 'workflow_run', head_branch: 'main', head_sha: SHA, status: 'in_progress', conclusion: null, check_suite_id: 777, run_number: 3 });
  g.checkRuns.push({ name: 'decide', status: 'in_progress', conclusion: null, started_at: '2026-12-04T12:00:00Z', check_suite: { id: 777 } });
  assert.equal(code(g), 'PUBLISH_GO', 'publish.yml@refs/... is still the publishing workflow');
  assert.equal(publish.workflowPath('.github/workflows/publish.yml@refs/heads/main'), publish.PUBLISH_WORKFLOW);
  assert.equal(publish.workflowPath(WF), WF);
});

test('publish: only a push to main on this repository, and only main\'s current head', () => {
  for (const change of [{ repository: 'someone/courier' }, { branch: 'wip/C-038' }, { branch: 'master' }, { name: 'pull_request' }, { name: 'workflow_dispatch' }]) {
    const g = green(); Object.assign(g.event, change);
    assert.equal(code(g), 'PUBLISH_NOT_MAIN_PUSH', JSON.stringify(change));
  }
  const g = green(); g.mainHead = 'd'.repeat(40);
  assert.equal(code(g), 'PUBLISH_NOT_HEAD');
  const upper = green(); upper.event.sha = upper.mainHead = 'B'.repeat(40);
  assert.equal(code(upper), 'PUBLISH_NOT_HEAD');
});

test('publish: never twice for one build, never once a newer build is out, never on a tag that already exists', () => {
  const g = green();
  g.releases = [own(55), own(57)];
  assert.equal(code(g), 'PUBLISH_ALREADY');
  g.releases = [own(58, { draft: true })];
  assert.equal(code(g), 'PUBLISH_NEWER_EXISTS');
  // A revert is a higher version (U1a): the next count publishes over a bad one.
  g.releases = [own(56)];
  assert.equal(code(g), 'PUBLISH_GO');
  g.releases = [{ tag_name: 'v9.9.9' }, { tag_name: 'courier-0.1.0-build.9999-x' }, { tag_name: 'courier-0.1.0-build.099' },
    { tag_name: 'engine-0.1.0-build.99' }, own(56)];
  assert.equal(code(g), 'PUBLISH_GO', 'releases this job did not make are not builds');
  const t = green(); t.tagExists = true;
  assert.equal(code(t), 'PUBLISH_TAG_EXISTS');
});

test('publish: nothing is published unless updates.md says format 1 is agreed', () => {
  const g = green(); g.agreed = false;
  assert.equal(code(g), 'PUBLISH_FORMAT_NOT_AGREED');
  assert.equal(publish.formatAgreed('**Status: format 1, proposed.**'), false);
  assert.equal(publish.formatAgreed('**Status: format 1, agreed (Dec 4, 2026).**'), true);
  assert.equal(publish.formatAgreed(fs.readFileSync(path.join(ROOT, 'docs', 'contract', 'updates.md'), 'utf8')), true);
});

test('publish: broken inputs are refused, never a go', () => {
  assert.equal(code(undefined), 'PUBLISH_INPUT_INVALID');
  for (const key of ['checkRuns', 'workflowRuns', 'releases']) { const g = green(); g[key] = null; assert.equal(code(g), 'PUBLISH_INPUT_INVALID', key); }
  for (const [key, v] of [['buildCount', 0], ['tagExists', undefined]]) { const g = green(); g[key] = v; assert.equal(code(g), 'PUBLISH_INPUT_INVALID', key); }
});

test('publish: the newest 5 of this job\'s releases are kept; never another\'s', () => {
  const releases = [own(1), own(7), { tag_name: 'v1.0.0', draft: false }, own(3), own(6), own(2), own(5), own(4), { tag_name: 'courier-notes' },
    { tag_name: 'engine-0.1.0-build.1' }];
  assert.deepEqual(publish.releasesToRemove(releases), ['courier-0.1.0-build.2', 'courier-0.1.0-build.1']);
  assert.deepEqual(publish.releasesToRemove(releases.slice(0, 3)), []);
  const drafts = [own(10, { draft: true }), own(9), own(8, { draft: true })];
  assert.deepEqual(publish.releasesToRemove(drafts), ['courier-0.1.0-build.8'], 'a newer draft is a publish under way; an older one a leftover');
  assert.throws(() => publish.releasesToRemove(null), /PUBLISH_INPUT_INVALID/);
});

test('publish: this repository\'s first builds are newer than every build of the private repository', () => {
  // Its commit count started again, so only the package version puts them above 0.1.0-build.N (I5).
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  assert.equal(up.isNewer(publish.releaseVersion(pkg, 1), '0.1.0-build.999999999'), true);
});

test('publish: the version is the package version and the first-parent count of main, as M2 writes it', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  const version = publish.releaseVersion(pkg, 42);
  assert.equal(version, pkg + '-build.42');
  assert.ok(up.VERSION_RE.test(version));
  assert.equal(publish.releaseTag(version), 'courier-' + version);
  assert.equal(publish.ownBuild({ tag_name: publish.releaseTag(version) }), 42);
  for (const [v, n] of [['1.4', 1], ['1.4.1-rc', 1], ['01.2.3', 1], ['1.4.1', 0], ['1.4.1', 1.5], ['1.4.1', -3], ['1.4.1', 1e9], [141, 1]]) {
    assert.throws(() => publish.releaseVersion(v, n), /PUBLISH_(VERSION|COUNT)_INVALID/, String(v) + ' ' + n);
  }
});

// The workflows that run on main pushes, read from .github/workflows/ (no YAML library; a Windows checkout has CRLF).
const workflowText = f => fs.readFileSync(path.join(ROOT, '.github', 'workflows', f), 'utf8').replace(/\r\n/g, '\n');
function mainPushWorkflows() {
  return fs.readdirSync(path.join(ROOT, '.github', 'workflows')).filter(f => /\.ya?ml$/.test(f)).map(f => ({ f, text: workflowText(f) }))
    .filter(({ text }) => {
      const on = /^on:\n((?:[ \t]+.*\n|\n)*)/m.exec(text);
      const push = on && /^ {2}push:\n((?: {4,}.*\n)*)/m.exec(on[1]);
      if (!push) return /^on: *\[?[^\n]*\bpush\b/m.test(text);
      const branches = /^ {4}branches: \[(.*)\]$/m.exec(push[1]);
      return !branches || /(^|[\s,'"])main(['",\s]|$)/.test(branches[1]);
    });
}

test('publish: the expected workflows are exactly those that run on every main push, with no path filter', () => {
  const found = mainPushWorkflows();
  assert.deepEqual(found.map(({ f }) => '.github/workflows/' + f).filter(f => f !== publish.PUBLISH_WORKFLOW).sort(), [...publish.EXPECTED_WORKFLOWS].sort());
  for (const { f, text } of found) assert.doesNotMatch(/^ {2}push:\n((?: {4,}.*\n)*)/m.exec(text)[1], /paths(-ignore)?:/, f);
  // Each expected check is the check job of check.yml on one of its matrix systems.
  const ci = workflowText('check.yml');
  // Every job of check.yml is one of the expected checks: a new job there fails here until EXPECTED_CHECKS names it.
  const jobs = /^jobs:\n((?:[ \t]+.*\n|\n)*)/m.exec(ci)[1].match(/^ {2}[\w-]+:$/gm).map(j => j.trim().slice(0, -1));
  assert.deepEqual(jobs, ['check']);
  assert.ok(publish.EXPECTED_CHECKS.every(c => jobs.includes(c.replace(/ \(.*\)$/, ''))));
  const os = /os: \[(.*)\]/.exec(ci)[1].split(',').map(s => s.trim());
  assert.deepEqual([...publish.EXPECTED_CHECKS].sort(), os.map(o => 'check (' + o + ')').sort());
});

test('publish: the publishing workflow is active, runs after the check and only its release job can write', () => {
  const wf = workflowText(path.basename(publish.PUBLISH_WORKFLOW));
  const active = workflowText('check.yml');
  assert.match(active, /^name: check$/m);
  assert.match(active, /^permissions:\n  contents: read$/m);
  assert.doesNotMatch(active, /contents: write|workflow_run:|secrets\.|gh release|upload-artifact/);
  assert.match(wf, /^ {2}workflow_run:\n {4}workflows: \[check\]\n {4}types: \[completed\]\n {4}branches: \[main\]$/m);
  assert.doesNotMatch(wf, /^ {2}(push|pull_request|pull_request_target):/m);
  assert.match(wf, /if: github\.event\.workflow_run\.event == 'push' && github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
  assert.match(wf, /cancel-in-progress: false/);
  // Jobs, in order, and what each may do: only `release` writes, and it never runs the judged commit's code.
  const jobs = {};
  const body = /^jobs:\n([\s\S]*)$/m.exec(wf)[1];
  const names = body.match(/^ {2}[\w-]+:$/gm).map(j => j.trim().slice(0, -1));
  assert.deepEqual(names, ['decide', 'build', 'release']);
  names.forEach((n, i) => { const a = body.indexOf('  ' + n + ':\n'), b = i + 1 < names.length ? body.indexOf('  ' + names[i + 1] + ':\n') : body.length; jobs[n] = body.slice(a, b); });
  assert.match(wf, /^permissions:\n {2}contents: read\n(?! )/m, 'the workflow grants only read');
  const perms = t => /^ {4}permissions:\n((?: {6}.*\n)*)/m.exec(t)[1].trim().split(/\n\s*/).sort();
  assert.deepEqual(perms(jobs.decide), ['actions: read', 'checks: read', 'contents: read']);
  assert.deepEqual(perms(jobs.build), ['contents: read']);
  assert.deepEqual(perms(jobs.release), ['contents: write']);
  assert.equal((wf.match(/contents: write/g) || []).length, 1);
  // Every checkout keeps no credentials; decide and release check out main, only build checks out the judged commit.
  const checkouts = wf.match(/uses: actions\/checkout@v4\n {8}with:\n((?: {10}.*\n)*)/g);
  assert.equal(checkouts.length, 3);
  for (const c of checkouts) assert.match(c, /persist-credentials: false/);
  assert.match(jobs.decide, /ref: main\n {10}fetch-depth: 0/, 'the whole history: a shallow count would name a wrong version');
  assert.match(jobs.release, /ref: main\n/);
  assert.match(jobs.build, /ref: \$\{\{ github\.event\.workflow_run\.head_sha \}\}/);
  assert.doesNotMatch(jobs.build, /GH_TOKEN|github\.token|gh (api|release)/, 'the build has no token to write with');
  assert.match(jobs.build, /upload-artifact@v4[\s\S]*name: release-parts/);
  assert.match(jobs.release, /download-artifact@v4[\s\S]*name: release-parts/);
  for (const j of ['build', 'release']) assert.match(jobs[j], /if: needs\.decide\.outputs\.go == 'true'/, j);
  // The same pinned Node as check.yml and the package.
  const pin = JSON.parse(fs.readFileSync(path.join(ROOT, 'packaging', 'node-pin.json'), 'utf8'));
  for (const m of wf.match(/node-version: (\S+)/g)) assert.equal(m, 'node-version: ' + pin.version.slice(1));
  // A draft by id, read back, then live and latest by id, read back; a failed run removes its own draft by id; old
  // releases removed only from prune's list, by id, and their tags.
  for (const s of ['-F draft=true -F prerelease=false', '--jq .id', 'releases/$id/assets?name=', 'verify --stage draft --id "$id"',
    '-X PATCH "repos/$REPO/releases/$ID" -F draft=false -F prerelease=false -f make_latest=true', 'verify --stage live --id "$ID"',
    "if: failure() && steps.create.outputs.id != ''", 'node tools/release.js cleanup --id "$ID"', 'gh api -X DELETE "repos/$REPO/releases/$ID"',
    'node tools/release.js prune', 'gh api -X DELETE "repos/$REPO/releases/$id"', 'gh api -X DELETE "repos/$REPO/git/refs/tags/$tag"']) assert.ok(jobs.release.includes(s), s);
  assert.ok(jobs.release.indexOf('verify --stage draft') < jobs.release.indexOf('-F draft=false'));
  assert.doesNotMatch(wf, /gh release /, 'nothing by tag: a draft has none');
});

// The command, with a stand-in for `gh api` and git.
function stubApi(inputs, { tags = [] } = {}) {
  return (apiPath, fields = {}) => {
    if (apiPath === 'repos/' + REPO + '/commits/main') return { sha: inputs.mainHead };
    if (apiPath === 'repos/' + REPO + '/commits/' + SHA + '/check-runs') return { total_count: inputs.checkRuns.length, check_runs: inputs.checkRuns };
    if (apiPath === 'repos/' + REPO + '/actions/runs' && fields.head_sha === SHA) return { total_count: inputs.workflowRuns.length, workflow_runs: inputs.workflowRuns };
    if (apiPath === 'repos/' + REPO + '/releases') return inputs.releases;
    if (apiPath.startsWith('repos/' + REPO + '/git/matching-refs/tags/')) {
      const want = apiPath.slice(('repos/' + REPO + '/git/matching-refs/tags/').length);
      return tags.filter(t => t.startsWith(want)).map(t => ({ ref: 'refs/tags/' + t }));
    }
    throw Error('unexpected ' + apiPath);
  };
}
const PKG = '9.8.7';
function gitAt({ shallow = false, files = {} } = {}) {
  const at = { 'package.json': JSON.stringify({ version: PKG }), 'docs/contract/updates.md': '**Status: format 1, agreed (x).** y', ...files };
  return args => {
    if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') return shallow ? 'true\n' : 'false\n';
    if (args[0] === 'rev-list' && args.includes('--first-parent') && args[args.length - 1] === SHA) return '57\n';
    if (args[0] === 'show' && args[1].startsWith(SHA + ':')) return at[args[1].slice(41)];
    throw Error('unexpected git ' + args.join(' '));
  };
}
const ARGS = ['decide', '--sha', SHA, '--event', 'push', '--branch', 'main', '--head-repo', REPO, '--repo', REPO];

test('release decide: the version and tag read at the commit itself; a tag already there is refused', () => {
  assert.deepEqual(cli.main(ARGS, { api: stubApi(green()), run: gitAt() }),
    { line: 'PUBLISH_GO version=' + PKG + '-build.57 tag=courier-' + PKG + '-build.57', exit: 0 });
  // matching-refs matches by prefix: build.570 is not build.57.
  assert.equal(cli.main(ARGS, { api: stubApi(green(), { tags: ['courier-' + PKG + '-build.570'] }), run: gitAt() }).exit, 0);
  assert.deepEqual(cli.main(ARGS, { api: stubApi(green(), { tags: ['courier-' + PKG + '-build.57'] }), run: gitAt() }), { line: 'PUBLISH_TAG_EXISTS', exit: 2 });
  assert.deepEqual(cli.main(ARGS, { api: stubApi(withCheck('check (ubuntu-latest)', { conclusion: 'failure' })), run: gitAt() }), { line: 'PUBLISH_CHECK_FAILED', exit: 2 });
  const fork = ARGS.slice(); fork[fork.indexOf('--head-repo') + 1] = 'someone/courier';
  assert.equal(cli.main(fork, { api: stubApi(green()), run: gitAt() }).line, 'PUBLISH_NOT_MAIN_PUSH');
  assert.equal(cli.main(ARGS, { api: stubApi(green()), run: gitAt({ files: { 'docs/contract/updates.md': '**Status: format 1, proposed' } }) }).line,
    'PUBLISH_FORMAT_NOT_AGREED');
  assert.throws(() => cli.main(ARGS, { api: stubApi(green()), run: gitAt({ files: { 'package.json': '{"version":"01.0.0"}' } }) }), /PUBLISH_VERSION_INVALID/);
});

test('release decide: a merge that changes nothing a machine gets is not released; when git can\'t tell, it is', () => {
  const before = 'c'.repeat(40), released = (extra = {}) => ({ ...own(50), target_commitish: before, ...extra });
  const at = (changed, releases = [released()]) => {
    const g = green(), run = gitAt(), asked = [];
    g.releases = releases;
    const line = cli.main(ARGS, { api: stubApi(g), run: a => { if (a[0] !== 'diff') return run(a); asked.push(a); if (changed === null) throw Error('unknown commit'); return changed; } }).line;
    return { line, asked };
  };
  const docs = at('');
  assert.equal(docs.line, 'PUBLISH_NOTHING_NEW');
  assert.deepEqual(docs.asked, [['diff', '--name-only', '--no-renames', before, SHA, '--', 'package.json', 'src', 'vendor', 'packaging']]);
  assert.match(at('src/core/hold.js\n').line, /^PUBLISH_GO /);
  assert.match(at(null).line, /^PUBLISH_GO /);
  // Only a live release of this job counts: a draft, another's or none means nothing has reached a machine yet.
  for (const releases of [[], [released({ draft: true })], [released({ tag_name: 'by-hand' })], [released({ target_commitish: 'main' })]]) {
    const r = at('', releases);
    assert.match(r.line, /^PUBLISH_GO /);
    assert.equal(r.asked.length, 0);
  }
});

test('release decide: a shallow checkout or a list read only in part is refused', () => {
  assert.throws(() => cli.main(ARGS, { api: stubApi(green()), run: gitAt({ shallow: true }) }), /PUBLISH_SHALLOW/);
  const api = stubApi(green());
  const partial = (p, f) => { const a = api(p, f); return p.endsWith('/check-runs') ? { ...a, total_count: 140 } : a; };
  assert.throws(() => cli.main(ARGS, { api: partial, run: gitAt() }), /PUBLISH_INPUT_INVALID/);
  const many = green(); many.releases = Array.from({ length: 100 }, (_, i) => own(i + 1));
  assert.throws(() => cli.main(ARGS, { api: stubApi(many), run: gitAt() }), /PUBLISH_INPUT_INVALID/);
  assert.throws(() => cli.main(['decide', '--sha', 'nope', '--repo', REPO], { api, run: gitAt() }), /PUBLISH_INPUT_INVALID/);
  assert.throws(() => cli.main(['publish'], {}), /RELEASE_USAGE/);
});

test('release prune names this job\'s releases to remove, by id and tag', () => {
  const g = green();
  g.releases = [own(1), own(2), own(3), own(4), own(5), own(6), own(7)];
  assert.deepEqual(cli.main(['prune', '--repo', REPO], { api: stubApi(g) }), { line: 'PUBLISH_PRUNE n=2 9002=courier-0.1.0-build.2,9001=courier-0.1.0-build.1', exit: 0 });
  // A leftover draft with the same tag as a kept release is removed by its own id, never the kept one's.
  g.releases = [own(1), own(2), own(3), own(4), own(5), own(6), { id: 1, tag_name: 'courier-0.1.0-build.6', draft: true }];
  assert.deepEqual(cli.main(['prune', '--repo', REPO], { api: stubApi(g) }), { line: 'PUBLISH_PRUNE n=2 1=courier-0.1.0-build.6,9001=courier-0.1.0-build.1', exit: 0 });
  g.releases = [own(1)];
  assert.deepEqual(cli.main(['prune', '--repo', REPO], { api: stubApi(g) }), { line: 'PUBLISH_PRUNE n=0', exit: 0 });
  g.releases = [own(1, { id: 'x' }), own(2), own(3)];
  assert.throws(() => cli.main(['prune', '--repo', REPO, '--keep', '1'], { api: stubApi(g) }), /PUBLISH_INPUT_INVALID/);
});

test('release cleanup names only this run\'s own draft, by id', () => {
  const run = (release, id = '77') => cli.main(['cleanup', '--id', id, '--repo', REPO], { api: p => {
    assert.equal(p, 'repos/' + REPO + '/releases/' + id);
    return release;
  } });
  assert.deepEqual(run({ id: 77, tag_name: 'courier-0.1.0-build.57', draft: true }), { line: 'RELEASE_CLEANUP id=77', exit: 0 });
  assert.equal(run({ id: 77, tag_name: 'courier-0.1.0-build.57', draft: false }).line, 'RELEASE_CLEANUP_NONE', 'a live release stays');
  assert.equal(run({ id: 77, tag_name: 'v1.0.0', draft: true }).line, 'RELEASE_CLEANUP_NONE', 'not this job\'s');
  assert.equal(run({ id: 78, tag_name: 'courier-0.1.0-build.57', draft: true }).line, 'RELEASE_CLEANUP_NONE', 'another release');
  for (const bad of ['', '0', '-1', '7a', 'courier-0.1.0-build.57']) assert.throws(() => run({}, bad), /RELEASE_USAGE/, bad);
  assert.throws(() => cli.main(['cleanup', '--repo', REPO], {}), /RELEASE_USAGE/);
});

// A made-up build: random bytes under the recommended name.
const V = '0.1.0-build.57';
function fakeBuild(bytes) {
  const dir = tmp('crb-'), file = path.join(dir, parts.buildName(V));
  fs.writeFileSync(file, crypto.randomBytes(bytes));
  return { dir, file };
}

test('release parts: the build cut into parts the courier\'s reader accepts (M1-M5), joined back to the same SHA-256', () => {
  const { dir, file } = fakeBuild(2500);
  const out = path.join(dir, 'release');
  const m = parts.splitBuild(file, out, { version: V, commit: SHA, partBytes: 1000 });
  assert.deepEqual(fs.readdirSync(out).sort(), [parts.partName(V, 1), parts.partName(V, 2), parts.partName(V, 3), up.MANIFEST_NAME].sort());
  assert.deepEqual(m.parts.map(p => p.bytes), [1000, 1000, 500]);
  assert.equal(m.parts[0].name, 'piraiders-courier-0.1.0-build.57-win-x64.zip.001');
  const bytes = fs.readFileSync(path.join(out, up.MANIFEST_NAME));
  const r = up.readManifest(bytes, parts.manifestValidator());
  assert.ok(r.ok);
  assert.deepEqual(r.manifest, m);
  assert.equal(m.pack, undefined, 'no pack until a courier pack format is agreed (U2)');
  assert.deepEqual(Object.keys(m).sort(), ['build', 'commit', 'format', 'formatVersion', 'partBytesMax', 'parts', 'version']);
  const joined = Buffer.concat(m.parts.map(p => fs.readFileSync(path.join(out, p.name))));
  assert.equal(sha256(joined), m.build.sha256);
  assert.equal(sha256(joined), sha256(fs.readFileSync(file)));
  for (const p of m.parts) assert.equal(sha256(fs.readFileSync(path.join(out, p.name))), p.sha256);
  // The default part size is the contract's 40,000,000 bytes: a small build is one part.
  const one = fakeBuild(10);
  assert.equal(parts.splitBuild(one.file, path.join(one.dir, 'r'), { version: V, commit: SHA }).partBytesMax, 40000000);
  // Nothing of the machine that built it: no path in the manifest.
  const text = bytes.toString('utf8');
  assert.doesNotMatch(text, /[\\/]/);
  assert.ok(!text.includes(path.basename(dir)), 'no folder name of the machine that built it');
});

test('release parts: a wrong version, commit, size, name or an existing folder writes nothing', () => {
  const { dir, file } = fakeBuild(100);
  const bad = [
    [{ version: '0.1.0', commit: SHA }, /RELEASE_VERSION_INVALID/], [{ version: '0.1.0-build.057', commit: SHA }, /RELEASE_VERSION_INVALID/],
    [{ version: V, commit: SHA.toUpperCase() }, /RELEASE_COMMIT_INVALID/], [{ version: V, commit: SHA, partBytes: 40000001 }, /RELEASE_PART_SIZE_INVALID/],
    [{ version: V, commit: SHA, partBytes: 1 }, /RELEASE_BUILD_TOO_LARGE/], [{ version: '0.1.0-build.58', commit: SHA }, /RELEASE_BUILD_INVALID/],
  ];
  for (const [opt, re] of bad) assert.throws(() => parts.splitBuild(file, path.join(dir, 'out'), opt), re, JSON.stringify(opt));
  assert.ok(!fs.existsSync(path.join(dir, 'out')));
  fs.mkdirSync(path.join(dir, 'there'));
  assert.throws(() => parts.splitBuild(file, path.join(dir, 'there'), { version: V, commit: SHA }), /RELEASE_OUTPUT_EXISTS/);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'there')), []);
  assert.throws(() => parts.manifestBytes({ format: up.RELEASE_FORMAT, formatVersion: 1 }), /RELEASE_MANIFEST_INVALID/);
});

test('release verify: by id, exactly the folder\'s files on its commit, then live, latest and tagged there', () => {
  const { dir, file } = fakeBuild(2500);
  const out = path.join(dir, 'release');
  const m = parts.splitBuild(file, out, { version: V, commit: SHA, partBytes: 1000 });
  const mFile = fs.readFileSync(path.join(out, up.MANIFEST_NAME));
  const tag = 'courier-' + V, ID = 4242;
  const assets = () => [{ name: up.MANIFEST_NAME, size: mFile.length, state: 'uploaded' }].concat(m.parts.map(p => ({ name: p.name, size: p.bytes, state: 'uploaded' })));
  const run = (release, { ref = { object: { type: 'commit', sha: SHA } }, latest = [ID], stage = 'draft', id = String(ID) } = {}) => {
    const answers = latest.slice(), waits = [];
    const result = cli.main(['verify', '--stage', stage, '--id', id, '--dir', out, '--repo', REPO], {
      sleep: ms => waits.push(ms),
      api: p => {
        if (p === 'repos/' + REPO + '/releases/' + id) return release;
        if (p === 'repos/' + REPO + '/git/ref/tags/' + tag) return ref;
        if (p === 'repos/' + REPO + '/releases/latest') return { id: answers.length > 1 ? answers.shift() : answers[0] };
        throw Error('unexpected ' + p);
      },
    });
    return Object.assign(result, { waits });
  };
  const draft = { id: ID, tag_name: tag, draft: true, prerelease: false, target_commitish: SHA, assets: assets() };
  assert.equal(run(draft).line, 'RELEASE_DRAFT_OK');
  assert.equal(run(draft).exit, 0);
  assert.equal(run({ ...draft, id: 1 }).line, 'RELEASE_NOT_FOUND');
  assert.equal(run({ ...draft, tag_name: 'courier-0.1.0-build.56' }).line, 'RELEASE_NOT_FOUND');
  assert.equal(run({ ...draft, target_commitish: 'main' }).line, 'RELEASE_COMMIT_MISMATCH', 'on the manifest\'s commit, never a branch');
  assert.equal(run({ ...draft, assets: assets().concat([{ name: 'notes.txt', size: 1, state: 'uploaded' }]) }).line, 'RELEASE_ASSETS_MISMATCH', 'nothing else');
  assert.equal(run({ ...draft, assets: assets().slice(1) }).line, 'RELEASE_ASSETS_MISMATCH', 'the manifest itself');
  assert.equal(run({ ...draft, assets: assets().map((a, i) => i === 2 ? { ...a, size: a.size - 1 } : a) }).line, 'RELEASE_ASSETS_MISMATCH');
  assert.equal(run({ ...draft, assets: assets().map((a, i) => i === 1 ? { ...a, state: 'starter' } : a) }).line, 'RELEASE_ASSETS_MISMATCH');
  // GitHub's digest, where it gives one, must be the file's SHA-256.
  const digests = assets().map(a => ({ ...a, digest: 'sha256:' + (a.name === up.MANIFEST_NAME ? sha256(mFile) : m.parts.find(p => p.name === a.name).sha256) }));
  assert.equal(run({ ...draft, assets: digests }).line, 'RELEASE_DRAFT_OK');
  assert.equal(run({ ...draft, assets: digests.map((a, i) => i === 0 ? { ...a, digest: 'sha256:' + 'f'.repeat(64) } : a) }).line, 'RELEASE_ASSETS_MISMATCH');
  assert.equal(run({ ...draft, assets: digests.map((a, i) => i === 3 ? { ...a, digest: 'sha256:' + m.parts[0].sha256 } : a) }).line, 'RELEASE_ASSETS_MISMATCH');
  assert.equal(run({ ...draft, draft: false }).line, 'RELEASE_NOT_DRAFT');
  const live = { ...draft, draft: false };
  assert.deepEqual(run(live, { stage: 'live' }), { line: 'RELEASE_LIVE_OK', exit: 0, waits: [] });
  assert.equal(run(draft, { stage: 'live' }).line, 'RELEASE_NOT_LIVE');
  assert.equal(run({ ...live, prerelease: true }, { stage: 'live' }).line, 'RELEASE_NOT_LIVE');
  assert.equal(run(live, { stage: 'live', ref: { object: { type: 'commit', sha: 'c'.repeat(40) } } }).line, 'RELEASE_TAG_MISMATCH');
  // /releases/latest can lag the edit: asked again, a few seconds apart, before it is an answer.
  assert.deepEqual(run(live, { stage: 'live', latest: [9056, 9056, ID] }), { line: 'RELEASE_LIVE_OK', exit: 0, waits: [3000, 3000] });
  assert.deepEqual(run(live, { stage: 'live', latest: [9056] }), { line: 'RELEASE_NOT_LATEST', exit: 1, waits: [3000, 3000, 3000, 3000] });
  assert.throws(() => run(draft, { stage: 'soon' }), /RELEASE_USAGE/);
  assert.throws(() => run(draft, { id: tag }), /RELEASE_USAGE/, 'by id, never by tag');
});

test('release parts: exactly 40,000,000 bytes is one part; one byte more is two', { timeout: 60000 }, () => {
  for (const [size, want] of [[40000000, [40000000]], [40000001, [40000000, 1]]]) {
    const dir = tmp('crp-'), file = path.join(dir, parts.buildName(V));
    fs.writeFileSync(file, ''); fs.truncateSync(file, size);
    try {
      const m = parts.splitBuild(file, path.join(dir, 'r'), { version: V, commit: SHA });
      assert.deepEqual(m.parts.map(p => p.bytes), want, String(size));
      assert.equal(m.build.bytes, size);
      assert.ok(up.readManifest(fs.readFileSync(path.join(dir, 'r', up.MANIFEST_NAME)), parts.manifestValidator()).ok);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('build: --version stamps the release version into the package\'s own package.json only; anything else stops it', { timeout: 60000 }, () => {
  const base = tmp('cbv-');
  const launcher = path.join(base, 'node-launcher');
  fs.writeFileSync(launcher, '#!/bin/sh\nexec "' + process.execPath + '" "$@"\n', { mode: 0o755 });
  const here = { version: process.version, platform: process.platform, arch: process.arch };
  const pin = Object.assign({ sha256: sha256(fs.readFileSync(launcher)) }, here);
  const node = process.platform === 'win32' ? process.execPath : launcher;
  const winPin = Object.assign({ sha256: sha256(fs.readFileSync(process.execPath)) }, here);
  const before = fs.readFileSync(path.join(ROOT, 'package.json'));
  const pkg = build({ out: path.join(base, 'out'), node, pin: process.platform === 'win32' ? winPin : pin, version: V });
  const app = path.join(pkg, 'program', 'app');
  assert.equal(JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8')).version, V);
  assert.deepEqual(fs.readFileSync(path.join(ROOT, 'package.json')), before, 'the repository\'s package.json is untouched');
  // What the courier's reports send as engineVersion (U6): the stamped version, as the installed copy reads it.
  const sent = require('child_process').execFileSync(process.execPath,
    ['-p', 'require(' + JSON.stringify(path.join(app, 'src', 'machine', 'reports.js')) + ').courierVersion()'], { encoding: 'utf8' }).trim();
  assert.equal(sent, V);
  for (const bad of ['0.1.0', '0.1.0-build.01', 'v0.1.0-build.1', 42]) {
    assert.throws(() => build({ out: path.join(base, 'no'), node, pin, version: bad }), /VERSION_INVALID/, String(bad));
  }
  assert.ok(!fs.existsSync(path.join(base, 'no')));
});
