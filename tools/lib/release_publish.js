'use strict';
// Row C-038: whether CI publishes a release for a main commit, which of its own releases it removes so the newest 5 are
// kept, and the version and tag a release names (docs/contract/updates.md U1). Pure: the caller reads GitHub (read
// only) and git, and passes what it read in; nothing here writes. Every answer is one fixed code.
// The rules are the Engine's (its scripts/lib/release-publish.cjs at e99c41e, Q-113 with its review fixes), copied
// here and not into vendor/engine/ (this is build tooling, never shipped to a machine), with the courier's names:
// branch main, tag courier-<version>, its own workflows and checks, the agreement line of updates.md; and one rule
// more: a tag that already exists (made by hand, or left by a deleted release) is never reused.
const { VERSION_RE } = require('../../src/core/update.js');

// The workflows that run on every push to main; each must have run on the commit and passed. A test reads
// .github/workflows/ and fails when a workflow that runs on main pushes is added or removed without updating this list.
const EXPECTED_WORKFLOWS = Object.freeze(['.github/workflows/check.yml']);
// The check runs those workflows make on a main push; each must be there and have passed. A test checks each names a
// job of an expected workflow.
const EXPECTED_CHECKS = Object.freeze(['check (ubuntu-latest)', 'check (windows-latest)']);
// The publishing workflow itself: its own runs and check runs on the commit are not checks of the build.
const PUBLISH_WORKFLOW = '.github/workflows/publish.yml';
const BRANCH = 'main';
const KEEP = 5;
const TAG_PREFIX = 'courier-';
// This job's own releases only: courier-<X.Y.Z>-build.<count>, as M2 writes a version (no leading zeros).
const OWN_TAG = /^courier-(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})-build\.([1-9]\d{0,8})$/;
const PACKAGE_VERSION = /^(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$/;
const SHA = /^[0-9a-f]{40}$/;
const AGREED = /^\*\*Status: format 1, agreed\b/m;

const CODES = Object.freeze(['PUBLISH_GO', 'PUBLISH_NOT_MAIN_PUSH', 'PUBLISH_NOT_HEAD', 'PUBLISH_FORMAT_NOT_AGREED',
  'PUBLISH_CHECK_FAILED', 'PUBLISH_CHECK_RUNNING', 'PUBLISH_CHECK_MISSING', 'PUBLISH_ALREADY', 'PUBLISH_NEWER_EXISTS',
  'PUBLISH_TAG_EXISTS', 'PUBLISH_NOTHING_NEW', 'PUBLISH_INPUT_INVALID', 'PUBLISH_SHALLOW']);

// A workflow run's path, without the `@refs/...` suffix GitHub may add (a run of a workflow from a given ref).
function workflowPath(p) { return typeof p === 'string' ? p.replace(/@.*$/, '') : p; }

function fail(code) { return Object.assign(Error(code), { code }); }

// U1: `<package.json version>-build.<first-parent count of main commits>`, e.g. 0.1.0-build.42.
function releaseVersion(packageVersion, commitCount) {
  if (typeof packageVersion !== 'string' || !PACKAGE_VERSION.test(packageVersion)) throw fail('PUBLISH_VERSION_INVALID');
  if (!Number.isSafeInteger(commitCount) || commitCount < 1 || commitCount > 999999999) throw fail('PUBLISH_COUNT_INVALID');
  const version = packageVersion + '-build.' + commitCount;
  if (!VERSION_RE.test(version)) throw fail('PUBLISH_VERSION_INVALID');
  return version;
}
function releaseTag(version) { return TAG_PREFIX + version; }

// A release this job made → its build count, else null (never touched).
function ownBuild(release) {
  const m = release && typeof release.tag_name === 'string' ? OWN_TAG.exec(release.tag_name) : null;
  return m ? Number(m[1]) : null;
}

// Whether docs/contract/updates.md says format 1 is agreed.
function formatAgreed(documentText) { return typeof documentText === 'string' && AGREED.test(documentText); }

// Newest per key: check runs by name (newest start), workflow runs by path (highest run number, then attempt).
function newestBy(list, key, order) {
  const out = new Map();
  for (const item of list) {
    const k = key(item), had = out.get(k);
    if (!had || order(item) >= order(had)) out.set(k, item);
  }
  return [...out.values()];
}

/**
 * The publish decision for one commit → { publish, code }.
 * event: the finished workflow's { name, branch, repository, sha } (GitHub's workflow_run: event, head_branch,
 * head_repository.full_name, head_sha); repository: this repository; mainHead: main's current head;
 * checkRuns / workflowRuns: GitHub's lists for the commit; releases: this repository's releases;
 * buildCount: the commit's first-parent count of main commits; agreed: formatAgreed() of updates.md at the commit;
 * tagExists: whether the tag this build would name is already in the repository; shipped: false only when nothing a
 * machine gets has changed since the newest release (a merge of notes or tests never restarts a courier).
 */
function publishDecision({ event, repository, mainHead, checkRuns, workflowRuns, releases, buildCount, agreed, tagExists, shipped = true } = {}) {
  const answer = code => Object.freeze({ publish: code === 'PUBLISH_GO', code });
  if (!event || typeof repository !== 'string' || !Array.isArray(checkRuns) || !Array.isArray(workflowRuns) ||
      !Array.isArray(releases) || !Number.isSafeInteger(buildCount) || buildCount < 1 || typeof tagExists !== 'boolean') {
    return answer('PUBLISH_INPUT_INVALID');
  }
  // Only a push to main on this repository: a fork's branch named main also finishes workflows here.
  if (event.name !== 'push' || event.branch !== BRANCH || event.repository !== repository) return answer('PUBLISH_NOT_MAIN_PUSH');
  // Only main's current head: an older commit finishing late never becomes the newest release.
  if (typeof event.sha !== 'string' || !SHA.test(event.sha) || event.sha !== mainHead) return answer('PUBLISH_NOT_HEAD');
  if (agreed !== true) return answer('PUBLISH_FORMAT_NOT_AGREED');

  // A run of the main push: a branch pushed at the same commit, or a pull request on it, is not.
  const mainPush = w => w.event === 'push' && w.head_branch === BRANCH && w.head_sha === event.sha;
  const publishing = w => workflowPath(w.path) === PUBLISH_WORKFLOW;
  // Check runs of the publishing workflow and of any other workflow run that is not this main push are left out.
  const notOurs = new Set(workflowRuns.filter(w => w && (publishing(w) || !mainPush(w))).map(w => w.check_suite_id));
  const runs = newestBy(workflowRuns.filter(w => w && !publishing(w) && mainPush(w)),
    w => workflowPath(w.path), w => (w.run_number || 0) * 1000 + (w.run_attempt || 0));
  // A check run not started yet (a queued rerun) counts as the newest of its name.
  const checks = newestBy(checkRuns.filter(c => c && !(c.check_suite && notOurs.has(c.check_suite.id))),
    c => c.name, c => (c.started_at ? Date.parse(c.started_at) || 0 : Infinity));
  const finished = item => item.status === 'completed';
  // Red or cancelled anywhere (a check run, or a workflow that failed without one) publishes nothing.
  if (checks.some(c => finished(c) && c.conclusion !== 'success') || runs.some(w => finished(w) && w.conclusion !== 'success')) {
    return answer('PUBLISH_CHECK_FAILED');
  }
  if (checks.some(c => !finished(c)) || runs.some(w => !finished(w))) return answer('PUBLISH_CHECK_RUNNING');
  const paths = new Set(runs.map(w => workflowPath(w.path))), names = new Set(checks.map(c => c.name));
  if (EXPECTED_WORKFLOWS.some(p => !paths.has(p)) || EXPECTED_CHECKS.some(n => !names.has(n))) return answer('PUBLISH_CHECK_MISSING');

  const built = releases.map(ownBuild).filter(n => n !== null);
  if (built.includes(buildCount)) return answer('PUBLISH_ALREADY');
  if (built.some(n => n > buildCount)) return answer('PUBLISH_NEWER_EXISTS');
  // A tag with no release of this job (made by hand, or left behind) may point at another commit: never reused.
  if (tagExists) return answer('PUBLISH_TAG_EXISTS');
  if (shipped === false) return answer('PUBLISH_NOTHING_NEW');
  return answer('PUBLISH_GO');
}

// The commit the newest live release of this job was built from, or null.
function newestReleaseCommit(releases) {
  const live = releases.filter(r => ownBuild(r) !== null && r.draft === false).sort((a, b) => ownBuild(b) - ownBuild(a))[0];
  return live && SHA.test(live.target_commitish || '') ? live.target_commitish : null;
}

/**
 * Which of this job's own releases to remove → their tag names, newest first. Keeps the newest `keep` published ones
 * and any draft newer than all of them (a publish still under way); removes every other one of its own. A release it
 * did not make is never named.
 */
function releasesToRemove(releases, keep = KEEP) { return releaseObjectsToRemove(releases, keep).map(r => r.tag_name); }
// The same, as GitHub's release objects (the workflow removes each by its id: a draft has no tag yet).
function releaseObjectsToRemove(releases, keep = KEEP) {
  if (!Array.isArray(releases) || !Number.isSafeInteger(keep) || keep < 1) throw fail('PUBLISH_INPUT_INVALID');
  const own = releases.filter(r => ownBuild(r) !== null).sort((a, b) => ownBuild(b) - ownBuild(a));
  const kept = own.filter(r => !r.draft).slice(0, keep);
  const newestKept = kept.length ? ownBuild(kept[0]) : 0;
  return own.filter(r => !kept.includes(r) && !(r.draft && ownBuild(r) > newestKept));
}

module.exports = { workflowPath, EXPECTED_WORKFLOWS, EXPECTED_CHECKS, PUBLISH_WORKFLOW, BRANCH, KEEP, CODES, OWN_TAG, releaseVersion,
  releaseTag, ownBuild, formatAgreed, publishDecision, newestReleaseCommit, releasesToRemove, releaseObjectsToRemove };
