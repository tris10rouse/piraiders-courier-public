#!/usr/bin/env node
'use strict';
// Row C-038: the steps .github/workflows/publish.yml runs to publish a green build of main as a GitHub release
// (docs/contract/updates.md U1, M1-M5). `decide`, `cleanup` and `prune` read GitHub with `gh api` (read only) and git;
// `parts` cuts the zipped build and writes the manifest; `verify` reads the release back. None of them writes to
// GitHub: the workflow does that with `gh api`, by release id, only after these answer.
//   node tools/release.js decide --sha <sha> --event <name> --branch <name> --head-repo <owner/name> [--repo <owner/name>]
//   node tools/release.js parts --build <zip> --out <dir> --version <v> --commit <sha>
//   node tools/release.js verify --stage draft|live --id <release id> --dir <dir> [--repo <owner/name>]
//   node tools/release.js cleanup --id <release id> [--repo <owner/name>]
//   node tools/release.js prune [--keep 5] [--repo <owner/name>]
// Prints one line of fixed codes, counts, a version and tag names; never a path.
// decide: exit 0 publish (PUBLISH_GO version=<v> tag=<tag>), 2 do not (its code), 1 failed. verify: 0 matches, 1 not.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { execFileSync } = require('child_process');
const publish = require('./lib/release_publish.js');
const parts = require('./lib/release_parts.js');
const up = require('../src/core/update.js');
const { APP_PARTS } = require('../packaging/build.js');

const ROOT = path.resolve(__dirname, '..');
const REPO = /^[\w.-]+\/[\w.-]+$/;
const SHA = /^[0-9a-f]{40}$/;

function option(args, name) {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}
function ghApi(apiPath, fields = {}) {
  const args = ['api', '-X', 'GET', apiPath];
  for (const k of Object.keys(fields)) args.push('-f', k + '=' + fields[k]);
  return JSON.parse(execFileSync('gh', args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString());
}
function fail(code) { return Object.assign(Error(code), { code }); }
// One page of at most 100; a longer list is refused rather than read in part.
function listed(answer, key) {
  const list = key ? answer && answer[key] : answer;
  if (!Array.isArray(list) || list.length >= 100 || (key && answer.total_count !== list.length)) throw fail('PUBLISH_INPUT_INVALID');
  return list;
}
function repoOf(args) {
  const repo = option(args, '--repo') || process.env.GITHUB_REPOSITORY;
  if (typeof repo !== 'string' || !REPO.test(repo)) throw fail('PUBLISH_INPUT_INVALID');
  return repo;
}

/** What GitHub says about one commit → publishDecision()'s inputs (api injectable for tests). */
function readInputs({ repo, sha, api = ghApi }) {
  if (typeof repo !== 'string' || !REPO.test(repo) || typeof sha !== 'string' || !SHA.test(sha)) throw fail('PUBLISH_INPUT_INVALID');
  const base = 'repos/' + repo;
  return {
    repository: repo,
    mainHead: api(base + '/commits/' + publish.BRANCH).sha,
    checkRuns: listed(api(base + '/commits/' + sha + '/check-runs', { per_page: 100 }), 'check_runs'),
    workflowRuns: listed(api(base + '/actions/runs', { head_sha: sha, per_page: 100 }), 'workflow_runs'),
    releases: listed(api(base + '/releases', { per_page: 100 })),
  };
}
// Whether the tag is in the repository (matching-refs matches by prefix: only the exact ref counts).
function tagExists({ repo, tag, api = ghApi }) {
  const refs = api('repos/' + repo + '/git/matching-refs/tags/' + tag);
  if (!Array.isArray(refs)) throw fail('PUBLISH_INPUT_INVALID');
  return refs.some(r => r && r.ref === 'refs/tags/' + tag);
}

function git(args, cwd = ROOT) {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 }).toString();
}

// Whether anything the package holds (packaging/build.js APP_PARTS) differs between the newest release's commit and
// this one. When that can't be told, yes: a build too many is safer than a fix never sent.
function shippedChanged(from, sha, root, run) {
  if (!from) return true;
  try { return run(['diff', '--name-only', '--no-renames', from, sha, '--', ...APP_PARTS], root).trim() !== ''; } catch { return true; }
}

// Everything the decision reads from git is read at the commit itself, never from the working tree; a shallow
// checkout (its commit count would be wrong) is refused.
function decide(args, { api = ghApi, root = ROOT, run = git } = {}) {
  const sha = option(args, '--sha');
  const repo = option(args, '--repo') || process.env.GITHUB_REPOSITORY;
  const inputs = readInputs({ repo, sha, api });
  if (run(['rev-parse', '--is-shallow-repository'], root).trim() !== 'false') throw fail('PUBLISH_SHALLOW');
  const buildCount = Number(run(['rev-list', '--count', '--first-parent', sha], root).trim());
  const agreed = publish.formatAgreed(run(['show', sha + ':docs/contract/updates.md'], root));
  const event = { name: option(args, '--event'), branch: option(args, '--branch'), repository: option(args, '--head-repo'), sha };
  const first = publish.publishDecision({ ...inputs, event, buildCount, agreed, tagExists: false });
  if (!first.publish) return { line: first.code, exit: 2 };
  const version = publish.releaseVersion(JSON.parse(run(['show', sha + ':package.json'], root)).version, buildCount);
  const tag = publish.releaseTag(version);
  const result = publish.publishDecision({ ...inputs, event, buildCount, agreed, tagExists: tagExists({ repo, tag, api }),
    shipped: shippedChanged(publish.newestReleaseCommit(inputs.releases), sha, root, run) });
  if (!result.publish) return { line: result.code, exit: 2 };
  return { line: 'PUBLISH_GO version=' + version + ' tag=' + tag, exit: 0 };
}

function makeParts(args) {
  const build = option(args, '--build'), out = option(args, '--out');
  if (!build || !out) throw fail('RELEASE_USAGE');
  const m = parts.splitBuild(path.resolve(build), path.resolve(out), { version: option(args, '--version'), commit: option(args, '--commit') });
  return { line: 'RELEASE_PARTS n=' + m.parts.length + ' bytes=' + m.build.bytes, exit: 0 };
}

// A release id as GitHub gives it: a positive safe integer.
function releaseId(value) {
  const id = typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(id) || id < 1) throw fail('RELEASE_USAGE');
  return id;
}
function waitMs(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

// The release as GitHub has it, by its id (a draft has no tag, so never by tag), read back before it goes live (draft)
// and after (live): exactly the folder's files (U1), created on the manifest's commit, and once live not a draft nor a
// prerelease, its tag on that commit, and /releases/latest (asked again a few times: it can lag the edit just made).
function verify(args, { api = ghApi, sleep = waitMs, tries = 5, waitBetween = 3000 } = {}) {
  const repo = repoOf(args), stage = option(args, '--stage'), dir = option(args, '--dir');
  if ((stage !== 'draft' && stage !== 'live') || !dir) throw fail('RELEASE_USAGE');
  const id = releaseId(option(args, '--id'));
  const bytes = fs.readFileSync(path.join(path.resolve(dir), up.MANIFEST_NAME));
  const r = up.readManifest(bytes, parts.manifestValidator());
  if (!r.ok) return { line: 'RELEASE_MANIFEST_INVALID', exit: 1 };
  const tag = publish.releaseTag(r.manifest.version);
  const release = api('repos/' + repo + '/releases/' + id);
  if (!release || release.id !== id || release.tag_name !== tag) return { line: 'RELEASE_NOT_FOUND', exit: 1 };
  if (release.target_commitish !== r.manifest.commit) return { line: 'RELEASE_COMMIT_MISMATCH', exit: 1 };
  const assets = parts.assetsMatch(r.manifest, { size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') }, release.assets);
  if (assets !== 'RELEASE_ASSETS_OK') return { line: assets, exit: 1 };
  if (stage === 'draft') return release.draft === true ? { line: 'RELEASE_DRAFT_OK', exit: 0 } : { line: 'RELEASE_NOT_DRAFT', exit: 1 };
  if (release.draft !== false || release.prerelease !== false) return { line: 'RELEASE_NOT_LIVE', exit: 1 };
  const ref = api('repos/' + repo + '/git/ref/tags/' + tag);
  if (!ref || !ref.object || ref.object.type !== 'commit' || ref.object.sha !== r.manifest.commit) return { line: 'RELEASE_TAG_MISMATCH', exit: 1 };
  for (let i = 0; i < tries; i++) {
    if (i > 0) sleep(waitBetween);
    const latest = api('repos/' + repo + '/releases/latest');
    if (latest && latest.id === id) return { line: 'RELEASE_LIVE_OK', exit: 0 };
  }
  return { line: 'RELEASE_NOT_LATEST', exit: 1 };
}

// After a failed publish: whether the release this run created is still a draft of this job, so the workflow may
// delete it by id (a rerun of the commit can then publish). A live release, or one this job did not make, is never named.
function cleanup(args, { api = ghApi } = {}) {
  const repo = repoOf(args), id = releaseId(option(args, '--id'));
  const release = api('repos/' + repo + '/releases/' + id);
  const ours = release && release.id === id && release.draft === true && publish.ownBuild(release) !== null;
  return { line: ours ? 'RELEASE_CLEANUP id=' + id : 'RELEASE_CLEANUP_NONE', exit: 0 };
}

// This job's releases to remove, as `<id>=<tag>` (the workflow deletes each by id, then its tag if it has one).
function prune(args, { api = ghApi } = {}) {
  const repo = repoOf(args);
  const keep = option(args, '--keep') === undefined ? publish.KEEP : Number(option(args, '--keep'));
  const gone = publish.releaseObjectsToRemove(listed(api('repos/' + repo + '/releases', { per_page: 100 })), keep);
  if (gone.some(r => !Number.isSafeInteger(r.id) || r.id < 1)) throw fail('PUBLISH_INPUT_INVALID');
  return { line: 'PUBLISH_PRUNE n=' + gone.length + (gone.length ? ' ' + gone.map(r => r.id + '=' + r.tag_name).join(',') : ''), exit: 0 };
}

function main(args, trusted = {}) {
  if (args[0] === 'decide') return decide(args, trusted);
  if (args[0] === 'parts') return makeParts(args);
  if (args[0] === 'verify') return verify(args, trusted);
  if (args[0] === 'cleanup') return cleanup(args, trusted);
  if (args[0] === 'prune') return prune(args, trusted);
  throw fail('RELEASE_USAGE');
}

if (require.main === module) {
  try {
    const { line, exit } = main(process.argv.slice(2));
    process.stdout.write(line + '\n');
    process.exitCode = exit;
  } catch (error) {
    process.stdout.write((/^(PUBLISH|RELEASE)_[A-Z_]+$/.test(error.code || '') ? error.code : 'RELEASE_FAILED') + '\n');
    process.exitCode = 1;
  }
}

module.exports = { readInputs, tagExists, decide, verify, cleanup, prune, main };
