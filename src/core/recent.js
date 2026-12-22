'use strict';
// Recent deliveries and the pop-ups (row C-021, the deck's slide 6): what the delivery pass did with each file, kept
// for his own window and told once on his own screen. Pure: no file system, no clock (nowMs is passed in). The file
// is src/machine/recent.js; the pass hands its outcomes in (src/machine/pass.js).
//
// What counts: a real copy (DELIVERED, never "already there") and a failure of a file one of this machine's jobs
// takes. A failure is told once until its outcome changes (another code or version, or a delivery between), as the
// delivery_failed report is (report-2.md): the same failure every 10 minutes is not news. Refusals no job takes
// (NOT_TAKEN, SEVERAL_FILES) are never his on this machine and are left out.
//
// Names (the saved file name, the Daktronics button name) live only here, in the courier's own folder, his window and
// his pop-ups: never in a log or a report (hard rule 3).
const jobs = require('./jobs.js');

const RECENT_VERSION = 1;
const MAX_ITEMS = 50;
const MAX_LAST = 4000;
const MAX_POPUPS = 3;          // more news than this in one pass: one pop-up that sums it up
const POPUP_MAX = 250;         // Windows cuts a balloon's text near 255 characters
const NAME_MAX = 120;
const TITLE = 'PiRaiders Courier';

// Why a file couldn't be delivered, in his words (report-2's closed delivery_failed codes; any other: the last one).
// DRIVE_FOLDER_MISSING is this machine's own: the report says FOLDER_MISSING for both places, his window says which.
const FAIL_WORDS = Object.freeze({
  SYNC_TIMEOUT: 'Drive hasn’t finished syncing it. It keeps trying.',
  CHECKSUM_MISMATCH: 'The copy in Drive doesn’t match the Scheduler’s list. It keeps trying.',
  FOLDER_MISSING: 'The job’s folder on this computer is gone.',
  DRIVE_FOLDER_MISSING: 'Its folder in Google Drive is missing or was renamed.',
  FOLDER_NOT_WRITABLE: 'The courier can’t write in the job’s folder.',
  FILE_IN_USE: 'The file there now is open or playing. It tries again by itself.',
  NO_SPACE: 'There isn’t enough free space. Nothing was copied.',
  INTERNAL_ERROR: 'Something went wrong. It tries again.',
});
const failWords = code => FAIL_WORDS[code] || FAIL_WORDS.INTERNAL_ERROR;

const key = (job, savedName) => job + '/' + String(savedName).toLowerCase();   // Windows: names compare without case
const sig = o => (o.ok ? 'D' : 'F:' + o.code) + '/' + o.fileKey + '/' + o.version;

const empty = () => ({ recentVersion: RECENT_VERSION, items: [], last: {} });
const nat = v => Number.isSafeInteger(v) && v >= 0;
const name = v => typeof v === 'string' && v.length > 0 && v.length <= NAME_MAX && !/[\u0000-\u001f\u007f]/.test(v);

// recent.json checked whole: anything else is a fresh start (it is only his list of what happened).
function check(v) {
  if (!v || typeof v !== 'object' || v.recentVersion !== RECENT_VERSION || !Array.isArray(v.items) || v.items.length > MAX_ITEMS ||
    !v.last || typeof v.last !== 'object' || Array.isArray(v.last) || Object.keys(v.last).length > MAX_LAST) return null;
  for (const i of v.items) {
    if (!i || typeof i !== 'object' || !nat(i.atMs) || typeof i.ok !== 'boolean' || !jobs.JOB_IDS.includes(i.job) || !name(i.savedName) ||
      !(i.buttonName === null || name(i.buttonName)) || !(i.size === null || nat(i.size)) || !(i.version === null || nat(i.version)) ||
      typeof i.fileKey !== 'string' || i.fileKey.length > 40 || typeof i.code !== 'string' || !/^[A-Z_]{1,40}$/.test(i.code)) return null;
  }
  for (const s of Object.values(v.last)) if (typeof s !== 'string' || s.length > 120) return null;
  return v;
}

// outcomes: [{ ok, code, job, savedName, buttonName, fileKey, version, size }] from one pass, in its order.
// keep: the job/saved-name keys still on this pass's lists (a key gone from every list is forgotten).
// Returns { state, news } (news in the pass's order).
function addOutcomes(state, outcomes, nowMs, keep = null) {
  const st = check(state) ? state : empty();
  const last = { ...st.last };
  const news = [];
  for (const o of outcomes) {
    if (!o || !jobs.JOB_IDS.includes(o.job) || !name(o.savedName)) continue;
    if (o.ok && o.code !== 'DELIVERED') continue;
    const k = key(o.job, o.savedName), s = sig(o);
    if (!o.ok && last[k] === s) continue;
    last[k] = s;
    news.push({ atMs: nowMs, ok: !!o.ok, code: o.ok ? 'DELIVERED' : String(o.code || 'INTERNAL_ERROR'), job: o.job, savedName: o.savedName,
      buttonName: name(o.buttonName) ? o.buttonName : null, fileKey: String(o.fileKey).slice(0, 40),
      version: nat(o.version) ? o.version : null, size: o.ok && nat(o.size) ? o.size : null });
  }
  if (keep) for (const k of Object.keys(last)) if (!keep.has(k)) delete last[k];
  const keys = Object.keys(last);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_LAST))) delete last[k];
  const items = news.slice().reverse().concat(st.items).slice(0, MAX_ITEMS);
  return { state: { recentVersion: RECENT_VERSION, items, last }, news };
}

// When the last real copy was made, or null (the tray's "last delivery 4:10 pm").
function lastDeliveryMs(state) {
  const st = check(state) ? state : empty();
  const d = st.items.find(i => i.ok);
  return d ? d.atMs : null;
}

// 3,100,000,000 -> "3.1 GB" (decimal units, as Windows Explorer's neighbours and the deck say them).
function sizeWords(bytes) {
  if (!nat(bytes)) return '';
  const units = [['GB', 1e9], ['MB', 1e6], ['KB', 1e3]];
  for (const [u, n] of units) {
    if (bytes >= n) { const v = bytes / n; return (v >= 100 ? Math.round(v) : Math.round(v * 10) / 10) + ' ' + u; }
  }
  return bytes + ' bytes';
}

const label = i => i.buttonName || i.savedName;

// The Recent deliveries screen: newest first, each in his words (the page shows the time in this machine's own time).
function recentScreen(machine, state) {
  const st = check(state) ? state : empty();
  return {
    machine,
    items: st.items.map(i => ({
      atMs: i.atMs, ok: i.ok, job: jobs.JOBS.find(j => j.id === i.job).name, label: label(i), savedName: i.savedName,
      words: i.ok ? 'Delivered' + (i.size !== null ? ' (' + sizeWords(i.size) + ')' : '') : 'Couldn’t deliver: ' + failWords(i.code),
    })),
  };
}

const clip = (t, max = POPUP_MAX) => (t.length <= max ? t : t.slice(0, max - 1) + '…');

// The pop-ups for one pass's news: one each, or a single one that sums up when there are more than MAX_POPUPS.
// folders: { job: folder } from the settings (the deck's pop-up says where it went; his screen only).
function popups(news, folders = {}) {
  if (!news.length) return [];
  if (news.length > MAX_POPUPS) {
    const ok = news.filter(n => n.ok).length, bad = news.length - ok;
    const parts = [];
    if (ok) parts.push('Delivered ' + ok + (ok === 1 ? ' file' : ' files'));
    if (bad) parts.push(bad + (bad === 1 ? ' file' : ' files') + ' couldn’t be delivered');
    return [{ title: TITLE, text: clip(parts.join('; ') + '. Click to see Recent deliveries.') }];
  }
  return news.map(n => {
    const where = typeof folders[n.job] === 'string' ? '\n' + folders[n.job] : '';
    const text = n.ok
      ? 'Delivered: ' + label(n) + (n.size !== null ? ' (' + sizeWords(n.size) + ')' : '') + where
      : 'Couldn’t deliver ' + label(n) + ': ' + failWords(n.code);
    return { title: TITLE, text: clip(text) };
  });
}

module.exports = { addOutcomes, lastDeliveryMs, recentScreen, popups, sizeWords, failWords, check, empty, FAIL_WORDS,
  MAX_ITEMS, MAX_POPUPS, RECENT_VERSION };
