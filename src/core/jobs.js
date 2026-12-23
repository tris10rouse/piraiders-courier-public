'use strict';
// The built-in jobs (docs/PLAN.md decision E and › Jobs): which board-list entries each job takes, the name each
// entry is saved under, the default jobs per machine type, the settings file's shape, and a job's state.
// Pure: no file system, no clock. The folder check itself is src/machine/settings.js.

const hasTag = (e, t) => Array.isArray(e.tags) && e.tags.includes(t);

// Ids are the report contract's closed list (docs/contract/report-2.md › Jobs); names are what he sees. C-035 (his
// words, Dec 3, 2026): the videos job takes every video on its playback system's list, tagged hype or not; the
// Daktronics button is the check (decisions M and N). Its id stays hype_videos: an id is not a name.
const JOBS = Object.freeze([
  { id: 'hype_videos', name: 'Videos', takes: e => e.kind === 'video' },
  { id: 'game_night_stills', name: 'Game-night stills', takes: e => e.kind === 'picture' },
  { id: 'logos', name: 'Logos', takes: e => e.kind === 'logo' },
  { id: 'school_colours', name: 'School colours', takes: e => e.kind === 'data' && hasTag(e, 'colours') },
]);
const JOB_IDS = Object.freeze(JOBS.map(j => j.id));
const JOB_STATES = Object.freeze(['off', 'ok', 'NO_FOLDER', 'FOLDER_MISSING', 'FOLDER_NOT_WRITABLE']);

// Jobs on by default for each kind of machine (row C-004). null: not set up yet, everything off.
const MACHINE_TYPES = Object.freeze({
  arena_laptop: ['hype_videos', 'game_night_stills', 'logos'],
  stadium_daktronics_pc: ['hype_videos', 'game_night_stills', 'logos', 'school_colours'],
  tricaster: ['hype_videos', 'game_night_stills'],
  replay: ['hype_videos', 'game_night_stills'],
});
// Machines with a list of their own (docs/contract/machine-list.md): what is on it plays from the folder, with no buttons.
const OWN_LIST = Object.freeze(['tricaster', 'replay']);
const ownList = type => OWN_LIST.includes(type);

const SETTINGS_VERSION = 1;
const SETTINGS_MAX_BYTES = 65536;
const FOLDER_MAX = 400;

function defaultSettings(machineType) {
  if (machineType !== null && !Object.prototype.hasOwnProperty.call(MACHINE_TYPES, machineType)) throw new Error('unknown machine type');
  const on = machineType ? MACHINE_TYPES[machineType] : [];
  const jobs = {};
  for (const id of JOB_IDS) jobs[id] = { on: on.includes(id), folder: null };
  return { settingsVersion: SETTINGS_VERSION, machineType, jobs };
}

// The job on this machine that takes the entry, or null (skipped: NOT_TAKEN). A job that is on but has no folder
// still takes its entries; they wait on the job problem instead of looking untaken.
function jobFor(entry, settings) {
  if (!entry || typeof entry !== 'object' || !settings || !settings.jobs) return null;
  for (const j of JOBS) if (j.takes(entry) && settings.jobs[j.id] && settings.jobs[j.id].on === true) return j.id;
  return null;
}

// board-list.md › "The name a file is saved under".
function savedName(entry) {
  if (entry.button && entry.button.fileName) return entry.button.fileName;
  if (entry.suggestedFileName) return entry.suggestedFileName;
  if (entry.kind === 'logo' && entry.teamCode) return entry.teamCode + '.png';
  return null;
}

// C-034: Google Drive for desktop's two settings, as far as the PiRaiders folder's own path tells them. Mirror files
// keeps a real copy of every file of My Drive in a folder, by default "My Drive" in the user's own folder
// (C:\Users\<name>\My Drive\...): 'mirror'. Stream files shows My Drive at the top of its own drive letter
// (G:\My Drive\...), but Mirror can be moved to a drive's top too, so that is not told apart: null, as for any other
// path (the window then says nothing rather than guess). How the arena laptop really looks is C-011's.
function driveSetting(root, platform) {
  if (platform !== 'win32' || typeof root !== 'string') return null;
  return /^[A-Za-z]:\\Users\\[^\\]+\\My Drive(\\|$)/i.test(root) ? 'mirror' : null;
}

// A job's folder must be on this machine: copying over the network during a game is what the courier exists to
// avoid. On Windows: a drive letter and a backslash (D:\Arena), never a UNC path (\\server\share), a device or
// long path (\\?\..., \\.\...) or a path without a drive; forward slashes are refused too. A mapped network drive
// letter can't be told apart here (C-011 looks at the arena laptop's drives). Elsewhere (tests, development): an
// absolute path not starting with //.
function localFolder(f, platform) {
  if (typeof f !== 'string' || !f) return false;
  if (platform === 'win32') return /^[A-Za-z]:\\/.test(f) && !f.includes('/');
  return f.startsWith('/') && !f.startsWith('//');
}

// probe: { exists, writable } from the folder check, or null when there was nothing to check.
function jobState(job, probe) {
  if (!job || job.on !== true) return 'off';
  if (job.folder === null || job.folder === undefined) return 'NO_FOLDER';
  if (!probe || !probe.exists) return 'FOLDER_MISSING';
  if (!probe.writable) return 'FOLDER_NOT_WRITABLE';
  return 'ok';
}

const problems = states => states.filter(s => s.state !== 'ok' && s.state !== 'off');

const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const goodFolder = f => f === null || (typeof f === 'string' && f.length >= 1 && f.length <= FOLDER_MAX && !/[\u0000-\u001f\u007f]/.test(f));

// Returns the checked settings (jobs missing from the file are off), or null.
function checkSettings(s) {
  if (!isPlain(s)) return null;
  const keys = Object.keys(s).sort().join();
  if (keys !== 'jobs,machineType,settingsVersion' || s.settingsVersion !== SETTINGS_VERSION) return null;
  if (s.machineType !== null && !Object.prototype.hasOwnProperty.call(MACHINE_TYPES, s.machineType)) return null;
  if (!isPlain(s.jobs) || Object.keys(s.jobs).some(k => !JOB_IDS.includes(k))) return null;
  const out = defaultSettings(null);
  out.machineType = s.machineType;
  for (const [id, j] of Object.entries(s.jobs)) {
    if (!isPlain(j) || Object.keys(j).sort().join() !== 'folder,on' || typeof j.on !== 'boolean' || !goodFolder(j.folder)) return null;
    out.jobs[id] = { on: j.on, folder: j.folder };
  }
  return out;
}

function parseSettings(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > SETTINGS_MAX_BYTES) return { ok: false, code: 'SETTINGS_UNREADABLE' };
  let v;
  try { v = JSON.parse(text); } catch { return { ok: false, code: 'SETTINGS_UNREADABLE' }; }
  const s = checkSettings(v);
  return s ? { ok: true, settings: s } : { ok: false, code: 'SETTINGS_INVALID' };
}

function serialiseSettings(settings) {
  const s = checkSettings(settings);
  if (!s) throw new Error('SETTINGS_INVALID');
  return JSON.stringify(s, null, 2) + '\n';
}

module.exports = {
  JOBS, JOB_IDS, JOB_STATES, MACHINE_TYPES, ownList, SETTINGS_VERSION,
  defaultSettings, localFolder, driveSetting, jobFor, savedName, jobState, problems, parseSettings, serialiseSettings,
};
