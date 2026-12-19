'use strict';
// Pause until tomorrow (row C-021): his press in the tray stops every copy on this machine until 5 am (this machine's
// own time), then deliveries carry on by themselves; a second press resumes at once. `pause.json` in the courier's
// own folder keeps it across a restart. A file that doesn't read counts as not paused (logged by the caller).
const fs = require('fs'), path = require('path');

const FILE = 'pause.json';
const PAUSE_VERSION = 1;
const RESUME_HOUR = 5;
const MAX_PAUSE_MS = 25 * 3600e3;   // the next 5 am is never further than a day (and a DST hour) away

// The next 5:00 am in this machine's own time strictly after nowMs.
function nextResume(nowMs) {
  const d = new Date(nowMs);
  d.setHours(RESUME_HOUR, 0, 0, 0);
  if (d.getTime() <= nowMs) { d.setDate(d.getDate() + 1); d.setHours(RESUME_HOUR, 0, 0, 0); }
  return d.getTime();
}

// { untilMs } while paused now, else { untilMs: null }; problem: 'PAUSE_UNREADABLE' when the file is there but bad.
function loadPause(dir, nowMs) {
  let text;
  try { text = fs.readFileSync(path.join(dir, FILE), 'utf8'); } catch { return { untilMs: null, problem: null }; }
  let v = null;
  try { v = JSON.parse(text); } catch { v = null; }
  if (!v || v.pauseVersion !== PAUSE_VERSION || !Number.isSafeInteger(v.untilMs) || v.untilMs < 0) return { untilMs: null, problem: 'PAUSE_UNREADABLE' };
  // A clock moved back a long way must not leave the machine paused for days.
  if (v.untilMs <= nowMs || v.untilMs - nowMs > MAX_PAUSE_MS) return { untilMs: null, problem: null };
  return { untilMs: v.untilMs, problem: null };
}

function savePause(dir, untilMs) {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, FILE + '.tmp');
  fs.writeFileSync(tmp, JSON.stringify({ pauseVersion: PAUSE_VERSION, untilMs }) + '\n');
  fs.renameSync(tmp, path.join(dir, FILE));
}

function clearPause(dir) {
  try { fs.unlinkSync(path.join(dir, FILE)); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
}

module.exports = { nextResume, loadPause, savePause, clearPause, FILE, RESUME_HOUR };
