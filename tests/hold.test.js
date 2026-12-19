'use strict';
// C-006: game-time holds and Send now (decision G, board-list.md L12). An entry is held while the courier's own clock
// is inside one of its eventKeys' windows, from the window's start until its end, unless sendNow is set; every other
// entry copies any time. Pure: the list, the entry and nowMs.
const test = require('node:test'), assert = require('node:assert/strict');
const { holdState } = require('../src/core/hold.js');

const T = s => Date.parse(s);
const MIN = 60e3;
// A Friday game, 7:00 pm to 10:00 pm Central, and a Saturday one.
const list = {
  windows: [
    { eventKey: 'EV0001', start: '2026-12-04T19:00:00-06:00', end: '2026-12-04T22:00:00-06:00' },
    { eventKey: 'EV0002', start: '2026-12-05T13:00:00-06:00', end: '2026-12-05T16:00:00-06:00' },
  ],
};
const entry = (eventKeys, sendNow = null) => ({ fileKey: 'EF0012', version: 3, eventKeys, sendNow });
const START = T('2026-12-04T19:00:00-06:00'), END = T('2026-12-04T22:00:00-06:00');

test('hold: a file tonight uses copies until one minute before the game starts', () => {
  assert.deepEqual(holdState(list, entry(['EV0001']), START - MIN), { held: false, sendNow: false, untilMs: null });
});

test('hold: at the game\'s start it is held until the game\'s end', () => {
  assert.deepEqual(holdState(list, entry(['EV0001']), START), { held: true, sendNow: false, untilMs: END });
});

test('hold: one minute before the end it is still held', () => {
  assert.equal(holdState(list, entry(['EV0001']), END - MIN).held, true);
  assert.equal(holdState(list, entry(['EV0001']), END - 1).held, true);
});

test('hold: at the game\'s end it copies again', () => {
  assert.deepEqual(holdState(list, entry(['EV0001']), END), { held: false, sendNow: false, untilMs: null });
});

test('hold: a file no event uses copies any time, during a game too', () => {
  for (const now of [START - MIN, START, END - MIN, END])
    assert.deepEqual(holdState(list, entry([]), now), { held: false, sendNow: false, untilMs: null });
});

test('hold: a file used only by another night\'s game copies during tonight\'s game', () => {
  assert.equal(holdState(list, entry(['EV0002']), START + MIN).held, false);
});

test('hold: a file used by two games is held during each of them', () => {
  const e = entry(['EV0001', 'EV0002']);
  assert.equal(holdState(list, e, START).held, true);
  assert.equal(holdState(list, e, END).held, false);
  assert.deepEqual(holdState(list, e, T('2026-12-05T13:00:00-06:00')),
    { held: true, sendNow: false, untilMs: T('2026-12-05T16:00:00-06:00') });
});

test('hold: Send now lifts the hold during the game (an open file is still the copy\'s FILE_IN_USE)', () => {
  const now = '2026-12-04T19:30:00-06:00';
  assert.deepEqual(holdState(list, entry(['EV0001'], now), START + 30 * MIN), { held: false, sendNow: true, untilMs: null });
  assert.deepEqual(holdState(list, entry(['EV0001'], now), START), { held: false, sendNow: true, untilMs: null });
});

test('hold: Send now on a file outside any game changes nothing', () => {
  assert.deepEqual(holdState(list, entry(['EV0001'], '2026-12-03T10:00:00-06:00'), START - MIN),
    { held: false, sendNow: false, untilMs: null });
});

test('hold: a double-header (touching or overlapping windows) is held until the last one ends', () => {
  const dbl = { windows: [
    { eventKey: 'EV0001', start: '2026-12-04T17:00:00-06:00', end: '2026-12-04T19:00:00-06:00' },
    { eventKey: 'EV0002', start: '2026-12-04T19:00:00-06:00', end: '2026-12-04T21:00:00-06:00' },
    { eventKey: 'EV0003', start: '2026-12-04T20:30:00-06:00', end: '2026-12-04T22:30:00-06:00' },
  ] };
  const e = entry(['EV0001', 'EV0002', 'EV0003']);
  assert.deepEqual(holdState(dbl, e, T('2026-12-04T17:00:00-06:00')),
    { held: true, sendNow: false, untilMs: T('2026-12-04T22:30:00-06:00') });
  assert.equal(holdState(dbl, e, T('2026-12-04T19:00:00-06:00')).held, true);
  assert.equal(holdState(dbl, e, T('2026-12-04T22:30:00-06:00')).held, false);
  // Only its own events count: a file of the first game alone is free once that game ends.
  assert.equal(holdState(dbl, entry(['EV0001']), T('2026-12-04T19:00:00-06:00')).held, false);
  assert.deepEqual(holdState(dbl, entry(['EV0001', 'EV0002']), T('2026-12-04T18:00:00-06:00')).untilMs,
    T('2026-12-04T21:00:00-06:00'));
});

test('hold: the courier\'s own clock decides, across the change of offset (CDT to CST)', () => {
  const fall = { windows: [{ eventKey: 'EV0009', start: '2026-10-31T23:00:00-05:00', end: '2026-11-01T01:30:00-06:00' }] };
  const e = entry(['EV0009']);
  assert.equal(holdState(fall, e, Date.UTC(2026, 10, 1, 3, 59)).held, false);   // 22:59 CDT
  assert.equal(holdState(fall, e, Date.UTC(2026, 10, 1, 4, 0)).held, true);     // 23:00 CDT
  assert.equal(holdState(fall, e, Date.UTC(2026, 10, 1, 7, 29)).held, true);    // 01:29 CST
  assert.equal(holdState(fall, e, Date.UTC(2026, 10, 1, 7, 30)).held, false);   // 01:30 CST
});

test('hold: an event its list does not name holds the file (the safe side; L8 refuses such a list before this)', () => {
  assert.deepEqual(holdState(list, entry(['EV0404']), START - MIN), { held: true, sendNow: false, untilMs: null });
  // Send now can't be placed in a game the list doesn't time, so it lifts nothing.
  assert.deepEqual(holdState(list, entry(['EV0404'], '2026-12-04T18:00:00-06:00'), START - MIN),
    { held: true, sendNow: false, untilMs: null });
});

test('hold: a time that is not a whole number of milliseconds is refused', () => {
  for (const bad of [undefined, null, NaN, 1.5, '1', Infinity]) assert.throws(() => holdState(list, entry([]), bad), /bad time/);
});

test('hold: the contract\'s valid list (fixture 01) during its first game', () => {
  const fs = require('fs'), path = require('path');
  const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'contract', 'fixtures', 'board-lists', '01-valid', 'list.json'), 'utf8'));
  const now = T('2026-12-04T19:00:00-06:00');
  const got = Object.fromEntries(doc.files.map(f => [f.fileKey, holdState(doc, f, now)]));
  assert.deepEqual(got, {
    EF0012: { held: true, sendNow: false, untilMs: T('2026-12-04T21:30:00-06:00') },
    EF0015: { held: false, sendNow: false, untilMs: null },
    EF0021: { held: false, sendNow: true, untilMs: null },
    SC0007: { held: false, sendNow: false, untilMs: null },
    'BD0001-COLOURS': { held: false, sendNow: false, untilMs: null },
  });
});

// Review of #23: Send now lifts only the hold it was pressed in (from that hold's first start up to its end).
test('hold: a Send now from an earlier game leaves a later game\'s hold in place', () => {
  const e = entry(['EV0001', 'EV0002'], '2026-12-04T20:00:00-06:00');
  assert.equal(holdState(list, e, START + 30 * MIN).held, false);
  assert.deepEqual(holdState(list, e, T('2026-12-05T14:00:00-06:00')),
    { held: true, sendNow: false, untilMs: T('2026-12-05T16:00:00-06:00') });
  const week = { windows: [list.windows[0], { eventKey: 'EV0003', start: '2026-12-11T19:00:00-06:00', end: '2026-12-11T22:00:00-06:00' }] };
  assert.deepEqual(holdState(week, entry(['EV0001', 'EV0003'], '2026-12-04T20:00:00-06:00'), T('2026-12-11T20:00:00-06:00')),
    { held: true, sendNow: false, untilMs: T('2026-12-11T22:00:00-06:00') });
});

test('hold: a Send now from the gap between two games, or just before a game, leaves its hold in place', () => {
  const day = { windows: [
    { eventKey: 'EV0001', start: '2026-12-05T10:00:00-06:00', end: '2026-12-05T12:00:00-06:00' },
    { eventKey: 'EV0002', start: '2026-12-05T19:00:00-06:00', end: '2026-12-05T21:00:00-06:00' },
  ] };
  const at7 = T('2026-12-05T19:30:00-06:00'), end9 = T('2026-12-05T21:00:00-06:00');
  for (const pressed of ['2026-12-05T11:00:00-06:00', '2026-12-05T15:00:00-06:00', '2026-12-05T18:59:59-06:00', '2026-12-05T21:00:00-06:00'])
    assert.deepEqual(holdState(day, entry(['EV0001', 'EV0002'], pressed), at7), { held: true, sendNow: false, untilMs: end9 }, pressed);
  // Pressed at the start of that game: lifted.
  assert.deepEqual(holdState(day, entry(['EV0001', 'EV0002'], '2026-12-05T19:00:00-06:00'), at7), { held: false, sendNow: true, untilMs: null });
});

test('hold: a double-header is one hold, so a Send now in its first game lifts it through the second', () => {
  const dbl = { windows: [
    { eventKey: 'EV0001', start: '2026-12-04T17:00:00-06:00', end: '2026-12-04T19:00:00-06:00' },
    { eventKey: 'EV0002', start: '2026-12-04T19:00:00-06:00', end: '2026-12-04T21:00:00-06:00' },
  ] };
  assert.deepEqual(holdState(dbl, entry(['EV0001', 'EV0002'], '2026-12-04T17:30:00-06:00'), T('2026-12-04T20:00:00-06:00')),
    { held: false, sendNow: true, untilMs: null });
});
