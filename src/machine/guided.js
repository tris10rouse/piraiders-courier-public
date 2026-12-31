'use strict';
// The guided setup's file side and the practice run (row C-019; the decisions are src/core/setup.js).
//   setup.draft.json  what steps 1 and 2 chose before Start delivering ({ draftVersion: 1, root, boards,
//                     installationId }); Start delivering turns it into setup.json (src/machine/setup.js) and removes it.
//                     Once set up, changes go to setup.json itself.
//   the PiRaiders folder  checked by finding "PiRaiders Broadcast Exchange/To Boards" inside it; its boards are the
//                     folders there whose name is a board key, named by their list's boardName (board-list.md, "How a
//                     machine finds its boards")
//   pairing           the key (its number travels in the code) goes to the DPAPI key store
//                     (src/machine/keystore.js) and nowhere else: never a file, a log, an answer or the draft. The installation id is the name of this machine's
//                     folder in "From Engine" (report-2 E7): the one the code was made for (src/core/paired.js), else a fresh one
//                     (src/core/setup.js pickLeaf)
//   practice run      every list read, each entry decided as a pass would, nothing copied or written
// Codes and counts only leave here for the log; names, folders and sizes go only to his window.
const fs = require('fs'), fsp = fs.promises, path = require('path');
const rule = require('../core/setup.js');
const jobs = require('../core/jobs.js');
const core = require('../core/boardlist.js');
const restoreRule = require('../core/restore.js');
const { holdState } = require('../core/hold.js');
const machine = require('./boardlist.js');
const store = require('./store.js');
const setupStore = require('./setup.js');
const copy = require('./copy.js');
const { decodePairingCode } = require('../../vendor/engine/exchange-report.cjs');
const { readPairingCode } = require('../core/pairing-code.js');
const { dpapiKeyStore } = require('./keystore.js');
const { STATE_DIR } = require('./reports.js');
const paired = require('../core/paired.js');

const DRAFT = 'setup.draft.json';
const MAX_DRAFT = 16384;
const REPORT_FILE = /^r[0-9]{1,6}-s[0-9]{10}\.json$/;

function loadDraft(dir) {
  let text;
  try { text = store.readSync(path.join(dir, DRAFT)); } catch { return rule.emptyDraft(); }
  if (Buffer.byteLength(text) > MAX_DRAFT) return rule.emptyDraft();
  try { return rule.checkDraft(JSON.parse(text)) || rule.emptyDraft(); } catch { return rule.emptyDraft(); }
}
function saveDraft(dir, draft) {
  const d = rule.checkDraft(draft);
  if (!d) throw new Error('DRAFT_INVALID');
  store.writeSync(path.join(dir, DRAFT), JSON.stringify(d, null, 2) + '\n');
}

// What the setup screen works on: setup.json once set up (done), else the draft (also while setup.json doesn't read:
// problem, and the steps are gone through again).
function currentPlan(dir, platform = process.platform) {
  const { setup, problem } = setupStore.loadSetup(dir, platform);
  if (!setup) return { done: false, plan: loadDraft(dir), problem };
  if (setup) return { done: true, plan: { draftVersion: rule.DRAFT_VERSION, root: setup.root, boards: setup.boards, installationId: setup.installationId } };
  return { done: false, plan: loadDraft(dir) };
}
// A change from a setup step, saved where currentPlan read it. fn(plan) changes it in place.
function changePlan(dir, fn, platform = process.platform) {
  const { done, plan } = currentPlan(dir, platform);
  fn(plan);
  if (done) setupStore.saveSetup(dir, { setupVersion: setupStore.SETUP_VERSION, root: plan.root, boards: plan.boards, installationId: plan.installationId }, platform);
  else saveDraft(dir, plan);
  return plan;
}

const exchange = root => setupStore.exchangeDir(root);
function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }

// The PiRaiders folder must be absolute, on this computer as Windows sees it (Drive for desktop has its own letter),
// and hold "PiRaiders Broadcast Exchange/To Boards".
function rootShape(root, platform = process.platform) {
  if (typeof root !== 'string' || root.length > 400 || /[\u0000-\u001f\u007f]/.test(root)) return false;
  return jobs.localFolder(root, platform);
}
const rootOk = (root, platform = process.platform) => rootShape(root, platform) && isDir(path.join(exchange(root), 'To Boards'));

// [{ boardKey, boardName|null }] for every board folder under To Boards (at most MAX_FOUND, in key order).
async function boardKeys(root) {
  if (!root) return [];
  let names;
  try { names = await fsp.readdir(path.join(exchange(root), 'To Boards')); } catch { return []; }
  return names.filter(n => core.BOARD_KEY_RE.test(n)).sort().slice(0, rule.MAX_FOUND);
}
async function findBoards(root, { valid, read = machine.readBoardList } = {}) {
  const keys = await boardKeys(root);
  const out = [];
  for (const boardKey of keys) {
    let boardName = null;
    try {
      const r = await read({ root, boardKey, prior: null, valid });
      if (r.result === 'applied' && typeof r.doc.boardName === 'string') boardName = r.doc.boardName;
    } catch { boardName = null; }
    out.push({ boardKey, boardName });
  }
  return out;
}

// [{ name, used, madeMs }] for the folders in "From Engine" (used: a report is already in its reports/; madeMs: when
// the folder was made, as this computer sees it: its creation time, else its change time).
// current: this machine's own folder (C-034). While it is there, only it is looked at: the other folders in From
// Engine (the Engine's, other machines') are listed only while this machine has no folder of its own (pairing), and
// then by name only, never a file in them opened.
async function findLeaves(root, current = null) {
  if (typeof current === 'string' && rule.UUID_V4.test(current) && isDir(path.join(exchange(root), 'From Engine', current))) {
    return [{ name: current, used: true, madeMs: null }];
  }
  let ents;
  try { ents = await fsp.readdir(path.join(exchange(root), 'From Engine'), { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of ents) {
    if (!e.isDirectory() || !rule.UUID_V4.test(e.name)) continue;
    let used = false;
    try { used = (await fsp.readdir(path.join(exchange(root), 'From Engine', e.name, 'reports'))).some(n => REPORT_FILE.test(n)); } catch { used = false; }
    let madeMs = null;
    try { const st = await fsp.stat(path.join(exchange(root), 'From Engine', e.name)); madeMs = Math.round(st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs); } catch { madeMs = null; }
    out.push({ name: e.name, used, madeMs });
  }
  return out;
}

// The folder is claimed at once: the courier's first courier_heartbeat (no boards yet, report-2 E-f lets it go before
// any list) is written into it with the new key, so no other machine can take it as fresh. The writer is closed after;
// the delivery pass makes its own (one writer at a time: the caller drops the pass's writer before and after).
async function claimLeaf({ dir, root, installationId, keyStore, states }) {
  const { createReports } = require('./reports.js');
  const decide = require('../core/pass.js');
  const leaf = path.join(exchange(root), 'From Engine', installationId);
  const writer = createReports({ leaf, dir, trusted: { keyStore } });
  try {
    const a = await writer.courierHeartbeat(decide.heartbeat({ boards: [], applied: {}, states: states || [], waiting: {}, free: {} }));
    return !!(a && a.ok);
  } catch { return false; } finally { try { await writer.close(); } catch { /* closed */ } }
}

// The Scheduler's list of paired machines, read whole; null when it isn't there or doesn't read.
async function readPaired(root) {
  if (!root) return null;
  const file = path.join(exchange(root), 'From Engine', paired.FILE);
  try {
    const st = await fsp.lstat(file);
    return st.isFile() && st.size <= paired.MAX_BYTES ? paired.parsePaired(await fsp.readFile(file, 'utf8')) : null;
  } catch { return null; }
}
// The fresh folders a code the list doesn't know can be for: never one the list already names, which has a code of its own
// (taken by the wrong machine otherwise, while the list is behind).
async function openLeaves(root, current, systems) {
  const listed = new Set((systems || []).map(s => s.installationId));
  return (await findLeaves(root, current)).filter(l => l.name === current || !listed.has(l.name));
}
// The folder a code belongs in. The list says it: its own folder, also one with reports in it (this machine was set up
// again), and never another machine's while this one is still paired as itself. Without that list, or with a code it doesn't
// know yet: pickLeaf, as before. done: this machine is set up (setup.json), not going through the steps.
async function leafFor({ root, current, chosen, keyId, secret, done }) {
  const systems = await readPaired(root), made = paired.systemOfCode(systems, { keyId, secret });
  if (!made) {
    const leaf = rule.pickLeaf(await openLeaves(root, current, systems), current, chosen), own = leaf.ok && (systems || []).find(s => s.installationId === leaf.installationId);
    // A code from before Pair again…: the list has a newer key number for this folder.
    return own && Number(keyId.slice(1)) < Number(own.keyId.slice(1)) ? { ok: false, code: 'REPORT_PAIRING_CODE_INVALID' } : leaf;
  }
  if (done && current && made.installationId !== current && systems.some(s => s.installationId === current)) return { ok: false, code: 'CODE_OTHER' };
  if (!isDir(path.join(exchange(root), 'From Engine', made.installationId))) return { ok: false, code: 'NO_LEAF' };
  return { ok: true, installationId: made.installationId, boardKey: made.boardKey };
}

// Pairing. code is his typing, and keyId too with a code from an older Scheduler (otherwise empty). The code is
// decoded to the 32 key bytes, which go only to the key store (wiped from memory after). chosen: the folder he chose when several are fresh. Answers { ok, code, keyId?,
// installationId? }: never the code or the key.
async function pair({ dir, root, current, done = false, chosen = null, keyId = '', code, keyStore, states, claim = claimLeaf }) {
  const typedId = typeof keyId === 'string' && keyId.trim() ? keyId.trim().toLowerCase() : null;
  const got = readPairingCode(code, typedId && rule.KEY_ID.test(typedId) ? typedId : null);
  if (!got.ok) return { ok: false, code: got.code === 'REPORT_PAIRING_KEY_NEEDED' && typedId ? 'BAD_KEY_NUMBER' : got.code };
  const id = got.keyId;
  const secret = decodePairingCode(got.code);
  try {
    if (!root || !rootOk(root)) return { ok: false, code: 'NO_ROOT' };
    if (chosen !== null && (typeof chosen !== 'string' || !rule.UUID_V4.test(chosen))) return { ok: false, code: 'CHOICE_GONE' };
    const leaf = await leafFor({ root, current, chosen, keyId: id, secret, done });
    if (!leaf.ok) return leaf;
    const stateDir = path.join(dir, STATE_DIR);
    fs.mkdirSync(stateDir, { recursive: true });
    const keys = keyStore || dpapiKeyStore({ dir: stateDir });
    try { await keys.write({ keyId: id, secret: Buffer.from(secret) }); } catch (e) {
      return { ok: false, code: e && (e.code === 'KEY_STORE_UNAVAILABLE' || e.code === 'KEY_STORE_FAILED') ? e.code : 'KEY_STORE_FAILED' };
    }
    if (!(await claim({ dir, root, installationId: leaf.installationId, keyStore: keys, states }))) return { ok: false, code: 'CLAIM_FAILED' };
    return { ok: true, code: 'PAIRED', keyId: id, installationId: leaf.installationId, boardKey: leaf.boardKey || null };
  } finally { secret.fill(0); }
}

// { keyId } when a key is kept (read without unprotecting it: the key number is not secret), else null.
function pairedKey(dir) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, STATE_DIR, 'pairing.dpapi.json'), 'utf8'));
    return v && typeof v.keyId === 'string' && rule.KEY_ID.test(v.keyId) ? { keyId: v.keyId } : null;
  } catch { return null; }
}

// Start delivering: the draft becomes setup.json, then the draft goes. Answers a code (STARTED or why not).
// A setup.json that doesn't read is never overwritten in place: it is set aside as `setup.json.damaged-<ms>` first.
function start(dir, { settings, settingsProblem, states }, platform = process.platform, nowMs = Date.now()) {
  const { done, plan } = currentPlan(dir, platform);
  if (done) return 'STARTED';
  const block = rule.startBlock({ settings, settingsProblem, draft: plan, states });
  if (block) return block;
  if (!rootOk(plan.root, platform)) return 'NO_ROOT';
  if (setupStore.loadSetup(dir, platform).problem) fs.renameSync(path.join(dir, setupStore.FILE), path.join(dir, setupStore.FILE + '.damaged-' + nowMs));
  setupStore.saveSetup(dir, { setupVersion: setupStore.SETUP_VERSION, root: plan.root, boards: plan.boards, installationId: plan.installationId }, platform);
  try { fs.unlinkSync(path.join(dir, DRAFT)); } catch { /* setup.json wins over a draft left behind */ }
  return 'STARTED';
}

// ---- the practice run ----

async function sameOnDisk(folder, savedAs, e) {
  try {
    const real = copy.inFolder(folder, savedAs);
    if (!real) return false;
    const st = await fsp.stat(real);
    if (st.size !== e.size) return false;
    const h = await copy.hashes(real);
    return h.md5 === e.md5 && (!e.sha256 || h.sha256 === e.sha256);
  } catch { return false; }
}
async function synced(root, e) {
  try { return (await fsp.stat(path.join(root, ...e.drivePath.split('/')))).size === e.size; } catch { return false; }
}

// What a pass would do now with every entry of every list under To Boards. plan: { root, boards }; states: checkJobs'.
// hooks: { freeBytes(folder), dev(folder) } (tests). Nothing is copied, written or reported.
async function practice({ dir, plan, settings, states, valid, nowMs, read = machine.readBoardList, hooks = {} }) {
  const freeOf = hooks.freeBytes || copy.freeBytes;
  const devOf = hooks.dev || (f => fs.statSync(f).dev);
  const served = [], items = [];
  for (const boardKey of await boardKeys(plan.root)) {
    let r;
    try { r = await read({ root: plan.root, boardKey, prior: null, valid }); } catch { r = { result: 'NO_LIST' }; }
    if (r.result !== 'applied') continue;
    if (!plan.boards.includes(boardKey)) { for (let k = 0; k < r.doc.files.length; k++) items.push({ served: false, job: null, savedAs: null, size: 0, state: 'other_board' }); continue; }
    served.push({ boardKey, doc: r.doc, entries: r.entries });
  }
  const jobOf = e => jobs.jobFor(e, settings);
  const cross = core.crossBoardSeveral(served, jobOf);
  let restored = null;
  try { restored = (await copy.loadRestoredAll(dir)).file; } catch { restored = null; }
  const seen = new Set();
  for (const b of served) {
    for (const e of b.doc.files) {
      const got = b.entries[e.fileKey];
      if (!got || got.refused || cross.has(b.boardKey + '/' + e.fileKey)) { items.push({ served: true, job: null, savedAs: null, size: 0, state: 'refused' }); continue; }
      // C-034: an entry in the Engine's part of the exchange is never opened, as in a pass (FOLDER_MISSING there).
      if (!core.ownPlace(e.drivePath)) { items.push({ served: true, job: null, savedAs: null, size: 0, state: 'outside' }); continue; }
      const job = jobOf(e);
      if (!job) { items.push({ served: true, job: null, savedAs: null, size: 0, state: 'not_taken' }); continue; }
      const k = job + '/' + got.savedAs.toLowerCase();
      if (seen.has(k)) continue;   // the same file for another board: one copy
      seen.add(k);
      const item = { served: true, job, savedAs: got.savedAs, size: e.size };
      const st = (states.find(s => s.job === job) || {}).state;
      const rec = restored ? restoreRule.findRestored(restored, job, got.savedAs) : null;
      const folder = settings.jobs[job].folder;
      if (st !== 'ok') item.state = 'job_problem';
      else if (rec && restoreRule.restoreHolds(rec, e)) item.state = 'restored';
      else if (await sameOnDisk(folder, got.savedAs, e)) item.state = 'there';
      else if (!(await synced(plan.root, e))) item.state = 'drive';
      else if (holdState(b.doc, e, nowMs).held) item.state = 'game';
      else item.state = 'copy';
      items.push(item);
    }
  }
  // Hard rule 1 across boards, as the pass: a saved name a game holds on any served board waits on all of them.
  for (const it of items) {
    if (it.state !== 'copy') continue;
    const held = served.some(b => b.doc.files.some(e => {
      const got = b.entries[e.fileKey];
      return got && got.savedAs && jobOf(e) === it.job && got.savedAs.toLowerCase() === it.savedAs.toLowerCase() && holdState(b.doc, e, nowMs).held;
    }));
    if (held) it.state = 'game';
  }
  const folders = {}, drives = [];
  for (const id of jobs.JOB_IDS) if (settings.jobs[id].on && typeof settings.jobs[id].folder === 'string') folders[id] = settings.jobs[id].folder;
  for (const id of new Set(items.filter(i => i.state === 'copy').map(i => i.job))) {
    let dev = null, free = null;
    try { dev = devOf(folders[id]); free = freeOf(folders[id]); } catch { dev = 'job:' + id; free = null; }
    const d = drives.find(x => x.dev === dev);
    if (d) d.jobs.push(id); else drives.push({ dev, jobs: [id], freeBytes: Number.isSafeInteger(free) ? free : null });
  }
  return { items, drives: drives.map(d => ({ jobs: d.jobs, freeBytes: d.freeBytes })), folders };
}

module.exports = { loadDraft, saveDraft, currentPlan, changePlan, rootOk, findBoards, findLeaves, openLeaves, readPaired, claimLeaf, pair, pairedKey, start, practice, DRAFT };
