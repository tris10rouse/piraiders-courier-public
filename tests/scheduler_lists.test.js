'use strict';
// C-032: board lists the Scheduler's own publisher wrote (docs/contract/fixtures/from-scheduler/, tools/scheduler_lists.js),
// read by the courier's real reader (the safe read through Drive for desktop, the schema, L1-L10) and planned by the
// delivery pass's own decisions (the cross-board L10, the jobs, before and after the read, the game holds). The
// Scheduler tests its output against its copy of the contract; this is the other side: no list it writes may trip the
// courier.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const lists = require('../tools/scheduler_lists.js');
const core = require('../src/core/boardlist.js');
const machine = require('../src/machine/boardlist.js');
const jobs = require('../src/core/jobs.js');
const decide = require('../src/core/pass.js');

const valid = machine.makeListValidator();
const src = JSON.parse(fs.readFileSync(path.join(lists.DIR, lists.SOURCE), 'utf8'));
const bytesOf = name => fs.readFileSync(path.join(lists.DIR, name, 'list.json'));
const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'courier-sched-'));

// The list as Drive for desktop would show it, under a made-up PiRaiders folder; read by the machine side's reader.
async function readAsCourier(bytes, prior) {
  const root = tmpdir();
  try {
    const file = path.join(root, ...core.listRelative('BD0001').split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    return await machine.readBoardList({ root, boardKey: 'BD0001', prior, valid });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

// The delivery pass's decisions (src/machine/pass.js) for one applied list on one machine, every job's folder ready
// and every file in Drive read whole and matching: { [fileKey]: 'deliver' | 'deliver_send_now' | 'held' | <fail code> }.
function plan(applied, machineType, nowMs) {
  const settings = jobs.defaultSettings(machineType);
  const jobOf = e => jobs.jobFor(e, settings);
  const cross = core.crossBoardSeveral([applied], jobOf);
  const out = {};
  for (const e of applied.doc.files) {
    const got = applied.entries[e.fileKey];
    const refused = !got || !!got.refused || cross.has(applied.boardKey + '/' + e.fileKey);
    const job = refused ? null : jobOf(e);
    let step = decide.beforeRead({ refused, job, jobState: job ? 'ok' : null, restored: null }, e);
    if (step.action === 'read') step = decide.afterRead({ status: 'ready', code: null, send: false }, applied.doc, e, nowMs);
    out[e.fileKey] = step.action === 'fail' ? step.code : step.action === 'wait' ? (step.held ? 'held' : 'waiting')
      : step.sendNow ? 'deliver_send_now' : 'deliver';
  }
  return out;
}

// What each list must plan to on the stadium Daktronics PC (every job on). EF9805 is a game-night video for a new button
// with no hype tag: the Videos job takes every video (row C-035, his Dec 3 words), so it is planned like any other file.
const STADIUM = {
  '01-this-week': { EF9801: 'deliver', EF9805: 'deliver', BB0011: 'deliver', 'BD0001-COLOURS': 'deliver', SC0018: 'deliver', SC0019: 'deliver' },
  '02-game-night-file-held': { EF9801: 'held', EF9805: 'held', BB0011: 'held', 'BD0001-COLOURS': 'held', SC0018: 'held', SC0019: 'held' },
  '03-send-now': { EF9801: 'deliver_send_now', EF9805: 'held', BB0011: 'held', 'BD0001-COLOURS': 'held', SC0018: 'held', SC0019: 'held' },
  '04-after-the-game': { EF9802: 'deliver', BB0011: 'deliver', 'BD0001-COLOURS': 'deliver', SC0018: 'deliver', SC0019: 'deliver' },
  '05-board-turned-off': {},
};

test('scheduler lists: every copied list matches its record, from a recorded Scheduler commit', () => {
  const r = lists.check();
  assert.deepEqual(r.problems, []);
  assert.equal(r.count, lists.CASES.length);
  assert.match(src.commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(Object.keys(src.lists).sort(), Object.keys(STADIUM).sort(), 'each case has its planned outcome here');
});

test('scheduler lists: the check fails on a changed byte, a list not recorded and a recorded list missing', () => {
  const copy = () => { const d = tmpdir(); fs.cpSync(lists.DIR, d, { recursive: true }); return d; };
  const d1 = copy(), d2 = copy(), d3 = copy();
  try {
    const p = path.join(d1, '01-this-week', 'list.json');
    fs.writeFileSync(p, Buffer.concat([fs.readFileSync(p), Buffer.from(' ')]));
    assert.deepEqual(lists.check(d1).problems, ['01-this-week: changed since copied (write it again from the Scheduler)']);
    fs.mkdirSync(path.join(d2, '06-extra')); fs.writeFileSync(path.join(d2, '06-extra', 'list.json'), '{}');
    assert.deepEqual(lists.check(d2).problems, ['06-extra/list.json: not in SOURCE.json']);
    fs.rmSync(path.join(d3, '05-board-turned-off'), { recursive: true });
    assert.deepEqual(lists.check(d3).problems, ['05-board-turned-off: in SOURCE.json but missing']);
  } finally { for (const d of [d1, d2, d3]) fs.rmSync(d, { recursive: true, force: true }); }
});

for (const name of Object.keys(STADIUM)) {
  test('scheduler list ' + name + ': the courier\'s reader applies it with every entry named, and the pass plans it', async () => {
    const rec = src.lists[name], bytes = bytesOf(name);
    const r = await readAsCourier(bytes, null);
    assert.equal(r.result, 'applied');
    const applied = { boardKey: 'BD0001', doc: r.doc, entries: r.entries };
    for (const e of r.doc.files) assert.deepEqual(Object.keys(r.entries[e.fileKey]), ['savedAs'], e.fileKey + ' refused');
    for (const e of r.doc.files) assert.ok(r.entries[e.fileKey].savedAs, e.fileKey + ' has no saved name');
    assert.equal(core.crossBoardSeveral([applied], () => 'one_folder').size, 0, 'no two files under one name');
    assert.deepEqual(plan(applied, 'stadium_daktronics_pc', rec.nowMs), STADIUM[name]);
    // The arena laptop takes no colours file (decision E); everything else is as on the stadium PC.
    const arena = { ...STADIUM[name] };
    if (arena['BD0001-COLOURS']) arena['BD0001-COLOURS'] = 'NOT_TAKEN';
    assert.deepEqual(plan(applied, 'arena_laptop', rec.nowMs), arena);
  });
}

test('scheduler lists: one after another, as one board\'s lists arrive, each is applied over the last', async () => {
  let prior = null;
  for (const c of lists.CASES) {
    const bytes = bytesOf(c.name);
    const r = await readAsCourier(bytes, prior);
    assert.equal(r.result, 'applied', c.name);
    assert.equal(r.clearsPrevious, false, c.name);
    assert.equal((await readAsCourier(bytes, { bytes, listSequence: r.doc.listSequence, schoolYear: r.doc.schoolYear })).result, 'ignored', c.name + ' again');
    prior = { bytes, listSequence: r.doc.listSequence, schoolYear: r.doc.schoolYear };
  }
});
