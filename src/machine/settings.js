'use strict';
// The courier's settings file (%LOCALAPPDATA%\PiRaiders Courier\settings.json, which he never edits) and the job
// check at start: every job's folder is looked at, and anything wrong is a job state, never a crash (row C-004).
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const jobs = require('../core/jobs.js');

const APP_DIR = 'PiRaiders Courier';
const FILE = 'settings.json';
const randomSuffix = () => crypto.randomBytes(6).toString('hex');
const probeName = suffix => `.courier-write-check-${process.pid}-${suffix}.tmp`;

function settingsDir(env) {
  const base = env && env.LOCALAPPDATA;
  if (typeof base !== 'string' || !path.isAbsolute(base)) return null;
  return path.join(base, APP_DIR);
}

// Missing file: first start, nothing set up yet. A broken file is left alone (no overwrite) and reported.
function loadSettings(dir) {
  const fallback = code => ({ settings: jobs.defaultSettings(null), problem: code });
  if (!dir) return fallback('SETTINGS_UNREADABLE');
  let text;
  try { text = fs.readFileSync(path.join(dir, FILE), 'utf8'); } catch (e) {
    return e && e.code === 'ENOENT' ? fallback(null) : fallback('SETTINGS_UNREADABLE');
  }
  const r = jobs.parseSettings(text);
  return r.ok ? { settings: r.settings, problem: null } : fallback(r.code);
}

// Written whole: a temp file beside it, then renamed over it.
function saveSettings(dir, settings) {
  const text = jobs.serialiseSettings(settings);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, FILE + '.tmp');
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, path.join(dir, FILE));
}

// A settings file that doesn't read is never overwritten in place: the guided setup's machine choice (his press, row
// C-019) first sets it aside as `settings.json.damaged-<ms>` (never deleted), then writes fresh settings.
function setAsideSettings(dir, nowMs) {
  const from = path.join(dir, FILE);
  if (!fs.existsSync(from)) return false;
  fs.renameSync(from, path.join(dir, FILE + '.damaged-' + nowMs));
  return true;
}

// Can the courier write in this folder? A small file of its own is made and removed at once: Windows' access
// check does not see folder rights (ACLs), so trying is the only honest answer. The probe is made with 'wx' under a
// unique name, so a file already there is never truncated or removed; only the file this call made is deleted (C-016).
// A name already taken proves nothing: one retry with a new name, then the folder counts as not writable.
// A network folder (jobs.localFolder) is never touched: it counts as not writable (report 2's job states are closed).
function probeFolder(folder, fsi, suffix = randomSuffix, platform = process.platform) {
  if (typeof folder !== 'string' || !(platform === 'win32' ? path.win32 : path).isAbsolute(folder)) return { exists: false, writable: false };
  if (!jobs.localFolder(folder, platform)) return { exists: true, writable: false };
  try { if (!fsi.statSync(folder).isDirectory()) return { exists: false, writable: false }; } catch { return { exists: false, writable: false }; }
  for (let attempt = 0; attempt < 2; attempt++) {
    const p = path.join(folder, probeName(suffix()));
    try { fsi.writeFileSync(p, '', { flag: 'wx' }); } catch (e) {
      if (e && e.code === 'EEXIST') continue;
      return { exists: true, writable: false };
    }
    try { fsi.unlinkSync(p); } catch { /* left behind under its own unique name; no later check touches it */ }
    return { exists: true, writable: true };
  }
  return { exists: true, writable: false };
}

// [{ job, state }] for every job, in the jobs' order. Only ids and closed states: no path ever leaves here.
function checkJobs(settings, fsi = fs, suffix = randomSuffix, platform = process.platform) {
  return jobs.JOB_IDS.map(id => {
    const j = settings && settings.jobs && settings.jobs[id];
    let state;
    try {
      const needsProbe = j && j.on === true && j.folder !== null && j.folder !== undefined;
      state = jobs.jobState(j, needsProbe ? probeFolder(j.folder, fsi, suffix, platform) : null);
    } catch { state = j && j.on === true ? 'FOLDER_MISSING' : 'off'; }
    return { job: id, state };
  });
}

module.exports = { settingsDir, loadSettings, saveSettings, setAsideSettings, probeFolder, checkJobs, APP_DIR };
