#!/usr/bin/env node
// Row C-032: board lists written by the Scheduler's own publisher, so the courier's tests read lists the Scheduler
// really writes, not only its own fixtures. Kept in docs/contract/fixtures/from-scheduler/, each with its SHA-256 and
// the Scheduler commit it came from in SOURCE.json (the way vendor/engine/PIN.json records the Engine's files).
//
//   node tools/scheduler_lists.js check                    every list matches its record (tools/check.sh runs this)
//   node tools/scheduler_lists.js write <scheduler dir>    writes the lists again from a clean Scheduler checkout
//   node tools/scheduler_lists.js compare <scheduler dir>  which lists that checkout would now write differently
//
// The lists come from Core.courierBoardList on the Scheduler's made-up test data (its tests/core/_engine.js base and
// the world of its tests/core/99-q044-board-lists.js, copied below), printed with Core.engineJson exactly as its
// gas/Feed.gs writes list.json. Every value is made up (hard rule 3). Nothing here runs in the courier itself.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { execFileSync } = require('child_process');

const DIR = path.join(__dirname, '..', 'docs', 'contract', 'fixtures', 'from-scheduler');
const SOURCE = 'SOURCE.json';
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

// The Scheduler's clock in each case (its suites' frozen day, Fri 9 Oct 2026, Central). The courier's test reads each
// list at the same instant.
const NOW_MS = Date.parse('2026-10-09T15:00:00Z');    // 10 am: before tonight's game
const GAME_MS = Date.parse('2026-10-10T01:00:00Z');   // 8 pm: inside tonight's game (7 to 10 pm)
const LATE_MS = Date.parse('2026-10-10T04:00:00Z');   // 11 pm: tonight's game is over
const CASES = [
  { name: '01-this-week', why: 'this week\'s windows, a still and a hype video on buttons, a new button\'s video, logos, the colours file', nowMs: NOW_MS },
  { name: '02-game-night-file-held', why: 'during tonight\'s game: the game-night still is held until the game ends', nowMs: GAME_MS },
  { name: '03-send-now', why: 'during tonight\'s game with Send now pressed for the game-night still', nowMs: GAME_MS, sendNow: true },
  { name: '04-after-the-game', why: 'after tonight\'s game: the next game\'s still takes the button', nowMs: LATE_MS },
  { name: '05-board-turned-off', why: 'the board turned off: an empty list', nowMs: NOW_MS, off: true },
];

function publisher(scheduler) {
  const E = require(path.join(scheduler, 'tests', 'core', '_engine.js'));
  const { C, localOf } = E;
  // Copied from the Scheduler's tests/core/99-q044-board-lists.js (world, DRIVE, drive, COLOURS).
  const world = () => {
    const db = E.base();
    db.Schools = []; C.schoolsSeed(db, '2026-10-01T09:00');
    const sc = k => db.Schools.find(s => s.School === k);
    sc('Princeton')['Logo Drive ID'] = 'DRV_LOGO_PRNC'; sc('Wylie High')['Logo Drive ID'] = 'DRV_LOGO_WHS'; sc('Wylie High')['Primary Colour'] = '#1f4e9c'; sc('Rowlett')['Logo Drive ID'] = 'DRV_LOGO_ROW';
    const ev = k => db.Events.find(e => e['Event Key'] === k);
    Object.assign(ev('EV9701'), { 'Event Date': '2026-10-09', 'Event Start': '19:00', 'Event End': '22:00' });
    Object.assign(ev('EV9702'), { 'Event Date': '2026-10-14', Board: 'BD0001', 'Event Start': '18:30', 'Event End': '', 'Away School': 'Rowlett' });
    Object.assign(ev('EV9704'), { 'Event Date': '2026-10-30', 'Event Start': '19:00' });
    db['Board Buttons'] = db['Board Buttons'].concat([
      C.boardButtonRow({ key: 'BB0010', board: 'BD0001', label: 'Welcome still', name: 'welcome.png', driveId: 'DRV_BB0010', types: 'Football' }),
      C.boardButtonRow({ key: 'BB0011', board: 'BD0001', label: 'Opening hype', name: 'Opening hype.mp4', driveId: 'DRV_BB0011', types: 'Football' })]);
    db['Event Files'] = (db['Event Files'] || []).filter(r => !/^EF97/.test(r['File Key'])).concat([
      E.fileRow('EF9801', 'EV9701', 'Welcome night 1.png', { Button: 'Welcome still' }), E.fileRow('EF9802', 'EV9702', 'Welcome night 2.png', { Button: 'welcome  STILL' }),
      E.fileRow('EF9803', 'EV9701', 'Senior 1.png', { Button: 'Senior Night' }), E.fileRow('EF9804', 'EV9701', 'Senior 2.png', { Button: 'Senior Night' }),
      E.fileRow('EF9805', 'EV9701', 'Band intro.mov', { Button: 'Band: intro / walk-on' }), E.fileRow('EF9806', 'EV9701', 'Elsewhere.png', { Button: 'Elsewhere' }),
      E.fileRow('EF9807', 'EV9701', 'Odd path.png', { Button: 'Odd path' }), E.fileRow('EF9808', 'EV9704', 'Later.png', { Button: 'Later' })]);
    return db;
  };
  const md = s => crypto.createHash('md5').update(s).digest('hex');
  const DRIVE = {
    DRV_EF9801_xxxxxx: { mime: 'image/png', name: 'Welcome night 1.png', path: 'Event Files/EV9701/Welcome night 1.png', size: 2400000 },
    DRV_EF9802_xxxxxx: { mime: 'image/png', name: 'Welcome night 2.png', path: 'Event Files/EV9702/Welcome night 2.png', size: 2500000 },
    DRV_EF9805_xxxxxx: { mime: 'video/quicktime', name: 'Band intro.mov', path: 'Event Files/EV9701/Band intro.mov', size: 90000000 },
    DRV_EF9806_xxxxxx: { why: 'not in the PiRaiders folder' },
    DRV_EF9807_xxxxxx: { mime: 'image/png', name: 'Odd path.png', path: 'Event Files/Rowlett 10:15/Odd path.png', size: 1000 },
    DRV_EF9808_xxxxxx: { mime: 'image/png', name: 'Later.png', path: 'Event Files/EV9704/Later.png', size: 1000 },
    DRV_BB0010: { mime: 'image/png', name: 'welcome.png', path: 'Board/welcome.png', size: 2000000, sha256: 'a'.repeat(64) },
    DRV_BB0011: { mime: 'video/mp4', name: 'Opening hype.mp4', path: 'Hype Videos/2026-2027/Opening hype.mp4', size: 734003200 },
    DRV_LOGO_PRNC: { mime: 'image/png', name: 'PRNC.png', path: 'Logos/Princeton.png', size: 88000 },
    DRV_LOGO_WHS: { mime: 'image/png', name: 'WHS.png', path: 'Logos/Wylie High.png', size: 77000 },
    DRV_LOGO_ROW: { mime: 'image/jpeg', name: 'ROW.jpg', path: 'Logos/ROW.jpg', size: 66000 },
  };
  const drive = id => { if (!DRIVE[id]) return { why: 'not found' }; const m = Object.assign({}, DRIVE[id]); if (!m.why && !m.md5) m.md5 = md(id + ':' + m.size); return m; };
  const COLOURS = { size: 300, md5: 'c'.repeat(32), sha256: 'd'.repeat(64), version: 1, drivePath: 'PiRaiders Broadcast Exchange/To Boards/BD0001/colours.json' };

  // One case's list.json bytes, as gas/Feed.gs writes them (its listSequence: the case's place in the run).
  return (c, seq) => {
    const db = world();
    if (c.off) db.Boards.find(b => b['Board Key'] === 'BD0001').Active = false;
    const until = '2026-10-09T22:00:00-05:00';
    const sendNow = c.sendNow ? { EF9801: { at: '2026-10-09T20:00:00-05:00', version: 1, until } } : {};
    const M = C.buildModel(db, { year: '2026-2027', now: localOf(c.nowMs).slice(0, 16) });
    const r = C.courierBoardList(M, 'BD0001', { localOf, nowMs: c.nowMs, listSequence: 1, drive, colours: COLOURS, versions: {}, journal: null, sendNow });
    if (!r.list) throw new Error(c.name + ': the Scheduler wrote no list (' + r.why + ')');
    return Buffer.from(C.engineJson(Object.assign({}, r.list, { listSequence: seq })), 'utf8');
  };
}

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();

function make(scheduler) {
  const one = publisher(path.resolve(scheduler));
  return CASES.map((c, i) => ({ c, bytes: one(c, i + 1) }));
}

function write(scheduler, out = DIR) {
  if (git(scheduler, 'status', '--porcelain')) throw new Error('the Scheduler checkout has changes: use a clean one');
  const commit = git(scheduler, 'rev-parse', 'HEAD');
  fs.rmSync(out, { recursive: true, force: true });
  const lists = {};
  for (const { c, bytes } of make(scheduler)) {
    fs.mkdirSync(path.join(out, c.name), { recursive: true });
    fs.writeFileSync(path.join(out, c.name, 'list.json'), bytes);
    lists[c.name] = { why: c.why, nowMs: c.nowMs, sha256: sha(bytes) };
  }
  const src = { scheduler: 'example/piraiders-scheduler', commit, made: 'node tools/scheduler_lists.js write <scheduler checkout>',
    note: 'Board lists written by the Scheduler\'s Core.courierBoardList from its made-up test data. nowMs: the Scheduler\'s clock when it wrote the list, and the courier\'s when its test reads it.', lists };
  fs.writeFileSync(path.join(out, SOURCE), JSON.stringify(src, null, 2) + '\n');
  return src;
}

// Every list on disk is recorded, every record is on disk, and each list's bytes match its SHA-256.
function check(dir = DIR) {
  const problems = [];
  const file = path.join(dir, SOURCE);
  if (!fs.existsSync(file)) return { problems: [SOURCE + ': missing'], count: 0 };
  const src = JSON.parse(fs.readFileSync(file, 'utf8'));
  const lists = src.lists || {};
  if (!/^[0-9a-f]{40}$/.test(src.commit || '')) problems.push(SOURCE + ': needs the Scheduler commit');
  const onDisk = fs.readdirSync(dir, { recursive: true }).map(f => f.split(path.sep).join('/'))
    .filter(f => fs.statSync(path.join(dir, f)).isFile() && f !== SOURCE);
  for (const f of onDisk) if (!/^[^/]+\/list\.json$/.test(f) || !lists[f.split('/')[0]]) problems.push(f + ': not in ' + SOURCE);
  for (const [name, rec] of Object.entries(lists)) {
    const p = path.join(dir, name, 'list.json');
    if (!fs.existsSync(p)) { problems.push(name + ': in ' + SOURCE + ' but missing'); continue; }
    if (sha(fs.readFileSync(p)) !== rec.sha256) problems.push(name + ': changed since copied (write it again from the Scheduler)');
    if (!Number.isSafeInteger(rec.nowMs)) problems.push(name + ': needs nowMs');
  }
  return { problems, count: Object.keys(lists).length, src };
}

// Which lists the given Scheduler checkout would now write differently from the copies.
function compare(scheduler, dir = DIR) {
  const src = JSON.parse(fs.readFileSync(path.join(dir, SOURCE), 'utf8'));
  return make(scheduler).filter(({ c, bytes }) => !src.lists[c.name] || src.lists[c.name].sha256 !== sha(bytes)).map(({ c }) => c.name);
}

module.exports = { check, write, compare, CASES, DIR, SOURCE };

if (require.main === module) {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'write' && arg) { const s = write(arg); console.log('scheduler lists: written (' + Object.keys(s.lists).length + ' lists, Scheduler ' + s.commit.slice(0, 12) + ')'); }
  else if (cmd === 'compare' && arg) { const d = compare(arg); console.log(d.length ? 'differ: ' + d.join(', ') : 'scheduler lists: the same'); process.exit(d.length ? 4 : 0); }
  else if (!cmd || cmd === 'check') {
    const r = check();
    if (r.problems.length) { console.log(r.problems.join('\n')); process.exit(1); }
    console.log('scheduler lists: ok (' + r.count + ' lists)');
  } else { console.log('usage: node tools/scheduler_lists.js check | write <scheduler dir> | compare <scheduler dir>'); process.exit(2); }
}
