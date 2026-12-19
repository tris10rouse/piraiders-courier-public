'use strict';
// Game-time holds and Send now (hard rule 1, decision G, board-list.md L12, row C-006). Pure: no file system, no
// clock (nowMs is the courier's own clock, passed in).
//
// An entry is held while nowMs is inside one of its eventKeys' windows, from that window's start until its end
// (start included, end not), unless he pressed Send now for it (sendNow set). Every other entry copies any time.
// A file that is open or playing is never replaced, even with Send now: that is the copy's own check (FILE_IN_USE,
// src/machine/copy.js), not this one.

const ms = iso => Date.parse(iso);

// list: an applied board list ({ windows }); entry: one of its files ({ eventKeys, sendNow }).
// Returns { held, sendNow, untilMs }:
//   held     true while the file waits for the game to end (the pass reports it as waiting, so the Scheduler
//            shows Send now)
//   sendNow  true when Send now lifted a hold that would otherwise apply
//   untilMs  when held: the end of the game, or of the last of touching or overlapping games that use the file
//            (a double-header, one hold); null when not held, or when an event is not among the windows
// Send now lifts only the hold it was pressed in: its instant must fall inside the current hold, from its first
// game's start up to its last game's end. One pressed in an earlier game, between games or before this game's start
// is ignored, so it never lifts a later game's hold (review of #23).
// An eventKey the list's windows don't name can't be timed, so the file is held and Send now can't lift it (the
// safe side); L8 refuses such a list before it is ever applied.
function holdState(list, entry, nowMs) {
  if (!Number.isSafeInteger(nowMs)) throw new Error('bad time');
  const byEvent = new Map(list.windows.map(w => [w.eventKey, { start: ms(w.start), end: ms(w.end) }]));
  const spans = [];
  let unknown = false;
  for (const k of entry.eventKeys) {
    const w = byEvent.get(k);
    if (w) spans.push({ ...w }); else unknown = true;
  }
  if (unknown) return { held: true, sendNow: false, untilMs: null };
  // Merge this file's windows into holds: touching or overlapping windows are one hold.
  spans.sort((a, b) => a.start - b.start);
  const holds = [];
  for (const w of spans) {
    const last = holds[holds.length - 1];
    if (last && w.start <= last.end) last.end = Math.max(last.end, w.end); else holds.push(w);
  }
  const hold = holds.find(h => h.start <= nowMs && nowMs < h.end);
  if (!hold) return { held: false, sendNow: false, untilMs: null };
  const pressed = entry.sendNow === null || entry.sendNow === undefined ? NaN : ms(entry.sendNow);
  if (hold.start <= pressed && pressed < hold.end) return { held: false, sendNow: true, untilMs: null };
  return { held: true, sendNow: false, untilMs: hold.end };
}

module.exports = { holdState };
