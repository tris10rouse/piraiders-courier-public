'use strict';
// What the tray icon and its menu say (row C-009, the deck's slide 6): green while every job that is on can do its
// work, red with the reason otherwise. Pure: built from the settings and the job states only (ids and closed states),
// so no folder, file name or path can reach the icon's tip. Windows cuts a tray tip at 63 characters.
const jobs = require('./jobs.js');
const restoreRule = require('./restore.js');

const TIP_MAX = 63;
const TITLE = 'PiRaiders Courier';

const MACHINE_NAMES = Object.freeze({
  arena_laptop: 'Arena laptop',
  stadium_daktronics_pc: 'Stadium Daktronics PC',
  tricaster: 'TriCaster',
  replay: '3Play',
});

// A job's problem in his words (the job's name goes in front).
const PROBLEM_WORDS = Object.freeze({
  NO_FOLDER: 'no folder chosen',
  FOLDER_MISSING: 'the folder is gone',
  FOLDER_NOT_WRITABLE: "can't write in the folder",
});

const SETTINGS_WORDS = Object.freeze({
  SETTINGS_UNREADABLE: "The settings can't be read",
  SETTINGS_INVALID: "The settings can't be read",
});

// Deliveries paused by the delivery pass (row C-023; src/machine/pass.js paused()): the tray's reason, and the window's
// one way out. The button keeps every file as it is on the machine now (a damaged list is set aside, never deleted).
const PAUSE_WORDS = Object.freeze({
  RESTORED_DAMAGED: 'Deliveries are paused: the courier’s restore list is damaged',
  RESTORE_PENDING: 'Deliveries are paused: a restore isn’t saved yet',
});
// What keeps files from arriving (src/core/pass.js troubleNow), short enough for the tray's tip. A job's name goes in front.
const TROUBLE_WORDS = Object.freeze({
  DRIVE_GONE: 'Google Drive isn’t running or signed in',
  LIST_UNREAD: 'a playback system’s list can’t be read',
  PASS_FAILED: 'the last check didn’t finish',
  NO_SPACE: 'not enough free space',
  FILE_IN_USE: 'a file is open, so it can’t be replaced',
  SYNC_TIMEOUT: 'Drive hasn’t finished syncing a file',
  CHECKSUM_MISMATCH: 'a file in Drive doesn’t match the list',
  DRIVE_FOLDER_MISSING: 'a file’s folder in Drive is missing',
  SEVERAL_FILES: 'two files want the same name',
  INTERNAL_ERROR: 'a file couldn’t be copied',
});
function troubleWords(t) {
  const words = TROUBLE_WORDS[t.code] || TROUBLE_WORDS.INTERNAL_ERROR;
  return (t.job ? jobName(t.job) + ': ' + words : words[0].toUpperCase() + words.slice(1)) + (t.count > 1 ? ` (and ${t.count - 1} more)` : '');
}
const PAUSE_BUTTON = 'Keep the files as they are now and carry on';
const PAUSE_EXPLAIN = 'Nothing on this machine changes. A file that differs from the Scheduler’s list now stays as it is until a newer version is published; everything else is delivered as usual.';

// The menu, in the deck's order. `ready` says which screens are built; the rest show greyed until their rows land
// (C-018 to C-021). Ids are what the helper sends back when one is clicked.
const MENU = Object.freeze([
  { id: 'check', label: 'Check now' },
  { id: 'jobs', label: 'Jobs and folders…' },
  { id: 'buttons', label: 'Buttons…' },
  { id: 'practice', label: 'Practice run' },
  { id: 'pause', label: 'Pause until tomorrow' },
  { id: 'restore', label: 'Restore a previous version…' },
  { id: 'cleanup', label: 'Clear out old files…' },
  { id: 'recent', label: 'Recent deliveries' },
]);
const READY = Object.freeze(['check', 'jobs', 'buttons', 'practice', 'pause', 'restore', 'cleanup', 'recent']);
// Pause until tomorrow (row C-021): the menu item says how to undo it while it holds.
const RESUME_LABEL = 'Resume deliveries now';
const MENU_IDS = Object.freeze(MENU.map(m => m.id));
// Screens the window can open on: the menu's, and the guided setup (row C-019).
const SCREEN_IDS = Object.freeze([...MENU_IDS.filter(id => id !== 'check' && id !== 'pause'), 'setup']);

const machineName = type => (type && MACHINE_NAMES[type]) || 'Not set up';
const jobName = id => (jobs.JOBS.find(j => j.id === id) || { name: id }).name;

function clip(text, max = TIP_MAX) {
  return text.length <= max ? text : text.slice(0, max - 1) + '…';
}

// "4:10 pm" in this machine's own time; another day: "yesterday 4:10 pm", "Tue 4:10 pm" (this week), else "Nov 20".
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function clockWords(ms, nowMs) {
  const d = new Date(ms), n = new Date(nowMs);
  const h = d.getHours(), m = d.getMinutes();
  const time = ((h + 11) % 12 + 1) + ':' + String(m).padStart(2, '0') + (h < 12 ? ' am' : ' pm');
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const daysAgo = Math.round((day(n) - day(d)) / 864e5);
  if (daysAgo <= 0) return time;
  if (daysAgo === 1) return 'yesterday ' + time;
  if (daysAgo < 7) return DAYS[d.getDay()] + ' ' + time;
  return MONTHS[d.getMonth()] + ' ' + d.getDate();
}
// "5 am": the hour he is paused until, in this machine's own time.
function hourWords(ms) {
  const h = new Date(ms).getHours(), m = new Date(ms).getMinutes();
  return ((h + 11) % 12 + 1) + (m ? ':' + String(m).padStart(2, '0') : '') + (h < 12 ? ' am' : ' pm');
}
const pausedWords = untilMs => 'Paused until ' + hourWords(untilMs);

// { colour: 'green'|'red'|'paused', reason: string|null, problems: n }.
// settingsProblem: loadSettings' code or null; states: checkJobs' [{ job, state }]; paused: the pass's pause code or null.
// more (C-021): { himPausedUntilMs, lastDeliveryMs, nowMs }: his Pause until tomorrow (a problem still shows red
// first), and the last real copy for the status line.
// more.trouble: what keeps files from arriving now, or null: red, after a job's own problem (Google Drive gone: before it).
// more.setupDone (row C-019): false while the guided setup hasn't reached Start delivering (no setup.json), so nothing
// is delivered yet: red, "Not set up yet", after a settings problem.
function trayState(settings, settingsProblem, states, paused = null, more = {}) {
  const st = problemState(settings, settingsProblem, states, paused, more);
  if (st.colour === 'green' && Number.isSafeInteger(more.himPausedUntilMs)) return { colour: 'paused', reason: pausedWords(more.himPausedUntilMs), problems: 0 };
  return st;
}
const runningWords = more => (Number.isSafeInteger(more.lastDeliveryMs)
  ? 'Running · last delivery ' + clockWords(more.lastDeliveryMs, Number.isSafeInteger(more.nowMs) ? more.nowMs : more.lastDeliveryMs)
  : 'Running');

function problemState(settings, settingsProblem, states, paused, more = {}) {
  const problems = jobs.problems(states || []);
  const pausedWords = (paused && PAUSE_WORDS[paused]) || null;
  const extra = pausedWords ? 1 : 0;
  if (settingsProblem && SETTINGS_WORDS[settingsProblem]) return { colour: 'red', reason: SETTINGS_WORDS[settingsProblem], problems: problems.length + 1 + extra };
  if (!settings || !settings.machineType || more.setupDone === false) return { colour: 'red', reason: 'Not set up yet', problems: 1 + extra };
  if (pausedWords) return { colour: 'red', reason: pausedWords, problems: problems.length + 1 };
  const trouble = more.trouble || null;
  // Without Google Drive nothing arrives for any job, so it is said before one job's own folder.
  if (trouble && trouble.code === 'DRIVE_GONE') return { colour: 'red', reason: troubleWords(trouble), problems: problems.length + 1 };
  if (!problems.length && trouble) return { colour: 'red', reason: troubleWords(trouble), problems: trouble.count };
  if (!problems.length) return { colour: 'green', reason: null, problems: 0 };
  const first = problems[0];
  const words = jobName(first.job) + ': ' + (PROBLEM_WORDS[first.state] || 'needs a look');
  const andMore = problems.length > 1 ? ` (and ${problems.length - 1} more)` : '';
  return { colour: 'red', reason: words + andMore, problems: problems.length };
}

// Everything the tray helper draws: icon colour, tip, the menu's two top lines and its items.
function trayView(settings, settingsProblem, states, paused = null, more = {}) {
  const st = trayState(settings, settingsProblem, states, paused, more);
  const status = st.colour === 'green' ? runningWords(more) : st.reason;
  const himPaused = Number.isSafeInteger(more.himPausedUntilMs);
  return {
    colour: st.colour,
    tip: clip(TITLE + ': ' + status),
    title: clip(TITLE + ' · ' + machineName(settings && settings.machineType), 80),
    status: clip(status, 80),
    items: MENU.map(m => ({ id: m.id, label: m.id === 'pause' && himPaused ? RESUME_LABEL : m.label, enabled: READY.includes(m.id) })),
  };
}

// The Jobs and folders screen (the deck's slide 7): every built-in job, on or off, its folder, what it saves as, and
// its problem in his words. Folders are shown here (his own window), never in a log, a report or the tray tip.
const JOB_HINTS = Object.freeze({
  hype_videos: 'one video per button',
  game_night_stills: 'one picture per button',
  logos: 'named by team code',
  school_colours: 'one small colours file',
});
// On a machine with its own list nothing plays from a button.
const OWN_HINTS = Object.freeze({ hype_videos: 'every video put on this machine', game_night_stills: 'every picture put on this machine' });
const STATE_WORDS = Object.freeze({
  ok: null,
  off: null,
  NO_FOLDER: 'No folder chosen yet',
  FOLDER_MISSING: 'The folder is gone',
  FOLDER_NOT_WRITABLE: "Can't write in this folder",
});

// C-034: one quiet line when the PiRaiders folder is a Mirror files copy (jobs.driveSetting); nothing when it can't be
// told. The courier works the same either way.
const DRIVE_WORDS = Object.freeze({
  stream: 'Google Drive on this computer should be set to Stream files, so only the media this machine plays is kept on it.',
  mirror: 'Google Drive here is set to Mirror files, so it keeps a copy of every file in your Drive on this computer. To keep only the media this machine plays, choose Stream files in Google Drive’s Preferences, then press Change… next to the PiRaiders folder in Set up this machine and choose it again. The courier works either way.',
});
const driveNote = (root, platform) => (jobs.driveSetting(root, platform) === 'mirror' ? DRIVE_WORDS.mirror : null);

// "Last checked 4:10 pm", or that it is looking now; null when not known (no pass yet, or not set up).
function checkedWords(more) {
  if (more.checking) return 'Checking now…';
  return Number.isSafeInteger(more.checkedAtMs) ? 'Last checked ' + clockWords(more.checkedAtMs, more.nowMs) : null;
}

// Clear out old files… (src/machine/cleanup.js): the screen, and what a press answers.
const CLEAN_WHY = Object.freeze({
  SETTINGS: 'The courier’s settings need attention first.',
  LISTS_OLD: 'The courier needs an up-to-date list for every playback system here before it can say what is old. Check that Google Drive is running, then press Check now.',
  GAME_ON: 'A game is on. Come back when it has ended.',
  NOT_KNOWN: 'The courier can’t tell which files are still wanted right now. Open Jobs and folders for the reason.',
  MARKS: 'The courier can’t read which files you marked in the Scheduler to stay, so nothing is offered. Check that Google Drive is running, then press Check now.',
  INTERNAL_ERROR: 'Something went wrong. Press Check now, then try again.',
});
const sizeWords = n => (n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e6 ? Math.round(n / 1e6) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB');
const lastSeasonWords = old => 'The season rolled over. ' + (old.files === 1 ? '1 file' : old.files + ' files') + ' from last season (' + sizeWords(old.bytes) + ') can go. Tick what to delete in Clear out old files.';
function cleanScreen(settings, got) {
  return { machine: machineName(settings && settings.machineType), why: got.code ? CLEAN_WHY[got.code] || CLEAN_WHY.INTERNAL_ERROR : null, more: got.more,
    stay: got.stay ? (got.stay === 1 ? '1 old file is' : got.stay + ' old files are') + ' marked in the Scheduler to stay on this computer, so ' + (got.stay === 1 ? 'it isn’t' : 'they aren’t') + ' listed.' : null,
    files: got.files.map(f => ({ id: f.id, savedName: f.savedName, job: jobName(f.job), bytes: f.size, size: sizeWords(f.size), datedMs: Math.round(f.mtimeMs), replaced: !!f.replacedAtMs, last: !!f.last })) };
}
function cleanWords(r) {
  if (r.code) return 'Nothing was deleted. ' + (CLEAN_WHY[r.code] || CLEAN_WHY.INTERNAL_ERROR);
  const files = n => n + (n === 1 ? ' file' : ' files');
  return [r.removed ? 'Deleted ' + files(r.removed) + ' (' + sizeWords(r.bytes) + ').' : 'Nothing was deleted.',
    r.open ? files(r.open) + ' stayed: open or playing right now.' : '',
    r.kept ? files(r.kept) + ' stayed: changed or needed again since the list was shown.' : ''].filter(Boolean).join(' ');
}

// The whole season doesn't fit (src/core/pass.js forLater). short: { files, bytes }.
const seasonWords = short => 'The whole season doesn’t fit on this machine. ' + (short.files === 1 ? '1 file for a later game (' : short.files + ' files for later games (') + sizeWords(short.bytes) +
  (short.files === 1 ? ') waits' : ') wait') + ', so 20 GB stays free. Media for the next 7 days still comes in. To make room, use Clear out old files.';

// What Check now answers, when the check brought nothing of its own to say. last: what the pass returned.
function checkWords(st, last, more) {
  if (last && last.paused && Number.isSafeInteger(more.himPausedUntilMs)) return pausedWords(more.himPausedUntilMs) + '. Nothing is copied until then.';
  if (st.colour === 'red') return st.reason + '.';
  if (more.seasonShort) return 'Checked. ' + seasonWords(more.seasonShort);
  if (last && last.waiting) return 'Checked. ' + last.waiting + (last.waiting === 1 ? ' file is' : ' files are') + ' waiting for Drive or for a game to end.';
  return 'Checked. Everything is up to date.';
}

function jobsScreen(settings, settingsProblem, states, paused = null, more = {}) {
  const st = trayState(settings, settingsProblem, states, paused, more);
  const byId = new Map((states || []).map(s => [s.job, s.state]));
  return {
    machine: machineName(settings && settings.machineType),
    status: st.colour === 'green' ? runningWords(more) : st.reason,
    colour: st.colour,
    checked: checkedWords(more),
    quiet: more.quietFiles > 0 ? (more.quietFiles === 1 ? '1 file waits' : more.quietFiles + ' files wait') + ' until the game ends, so nothing slows the show.' : null,
    season: more.seasonShort ? seasonWords(more.seasonShort) : null,
    lastSeason: more.lastSeason ? lastSeasonWords(more.lastSeason) : null,
    version: typeof more.version === 'string' ? more.version : null,
    paused: paused && PAUSE_WORDS[paused] ? { code: paused, words: PAUSE_WORDS[paused], button: PAUSE_BUTTON, explain: PAUSE_EXPLAIN } : null,
    driveNote: driveNote(more.root, more.platform),
    jobs: jobs.JOBS.map(j => {
      const cfg = (settings && settings.jobs && settings.jobs[j.id]) || { on: false, folder: null };
      const state = byId.get(j.id) || (cfg.on ? 'NO_FOLDER' : 'off');
      return { id: j.id, name: j.name, hint: (jobs.ownList(settings && settings.machineType) && OWN_HINTS[j.id]) || JOB_HINTS[j.id], on: cfg.on === true, folder: cfg.folder, state, problem: STATE_WORDS[state] || null };
    }),
  };
}

// The Restore a previous version… screen (row C-018): the versions kept in Previous, per job in the deck's order,
// newest first, each with when it was replaced (keptAtMs; the page shows his local day). A job whose folder can't
// take a file back says why instead of offering Restore. Built from the settings and listPrevious' result only.
const RESTORE_WHY = Object.freeze({
  JOB_OFF: 'This job is switched off',
  NO_FOLDER: 'No folder chosen yet',
  SETTINGS: "The settings can't be read",
});
const PREVIOUS_WORDS = Object.freeze({
  PREVIOUS_UNREADABLE: "The list of kept versions can't be read",
  PREVIOUS_INVALID: "The list of kept versions can't be read",
});

// Why a job can't take a version back right now (a code), or null.
function restoreBlock(settings, settingsProblem, job) {
  if (settingsProblem) return settingsProblem;
  const cfg = settings && settings.jobs && settings.jobs[job];
  if (!cfg || cfg.on !== true) return 'JOB_OFF';
  if (!cfg.folder) return 'NO_FOLDER';
  return null;
}

// Said in the confirm step when a game is on at a board that uses the file (or, when no list carries it, at any board
// this machine serves): the press is his, so it may go ahead (still never over an open file).
const GAME_ON_WORDS = 'A game is on: this changes the file right away.';

// What the page sends back with a Restore press: the kept version's checksum and when it was kept. Ids start again at
// 1 when a damaged Previous index is set aside, so an id alone could name another version than the one he saw.
const versionCheck = v => `${v.md5}.${v.keptAtMs}`;

// lists: the board lists last applied on this machine (C-022), for "a game is on" at the boards that carry the file.
function restoreScreen(settings, settingsProblem, listed, lists = [], nowMs = 0) {
  const versions = (listed && listed.versions) || [];
  const order = v => [-v.keptAtMs, -v.id];
  const newestFirst = (a, b) => { const x = order(a), y = order(b); return x[0] - y[0] || x[1] - y[1]; };
  return {
    machine: machineName(settings && settings.machineType),
    problem: (listed && listed.problem && (PREVIOUS_WORDS[listed.problem] || PREVIOUS_WORDS.PREVIOUS_UNREADABLE)) || null,
    jobs: jobs.JOBS.map(j => {
      const mine = versions.filter(v => v.job === j.id).sort(newestFirst);
      if (!mine.length) return null;
      const block = restoreBlock(settings, settingsProblem, j.id);
      return {
        id: j.id, name: j.name, canRestore: !block,
        why: block ? (RESTORE_WHY[block] || RESTORE_WHY.SETTINGS) : null,
        versions: mine.map(v => {
          const entry = restoreRule.listEntry(lists, settings, j.id, v.savedName);
          const on = restoreRule.gameOn(lists, entry ? entry.boards : null, nowMs);
          return { id: v.id, check: versionCheck(v), savedName: v.savedName, keptAtMs: v.keptAtMs, warning: on ? GAME_ON_WORDS : null };
        }),
      };
    }).filter(Boolean),
  };
}

// What a Restore press answers, in his words (the code itself is all the log keeps).
const RESTORE_WORDS = Object.freeze({
  RESTORED: 'Put back.',
  FILE_IN_USE: 'That file is open or playing right now, so nothing was changed. Try again once it has stopped.',
  NO_SPACE: 'There isn’t enough free space in that folder’s drive, so nothing was changed.',
  CHECKSUM_MISMATCH: 'The kept copy is damaged, so it was not put back. The file in the folder is unchanged.',
  FOLDER_MISSING: 'The job’s folder is gone, so nothing was put back.',
  FOLDER_NOT_WRITABLE: 'The courier can’t write in the job’s folder, so nothing was put back.',
  NOT_FOUND: 'That version isn’t kept any more.',
  CHANGED: 'The list changed, so nothing was put back. It has been refreshed: look again and choose.',
  NO_FOLDER: 'Choose this job’s folder first (Jobs and folders…).',
  JOB_OFF: 'Switch this job on first (Jobs and folders…).',
  FOLDER_REFUSED: 'The job’s folder isn’t on this computer, so nothing was put back.',
  BUSY: 'Another version is being put back. Try again in a moment.',
  BAD_NAME: 'That version can’t be put back.',
  INTERNAL_ERROR: 'Something went wrong, so nothing was changed.',
  SETTINGS_UNREADABLE: 'The courier’s settings need attention, so nothing was changed.',
  SETTINGS_INVALID: 'The courier’s settings need attention, so nothing was changed.',
  PENDING_FAILED: 'The courier couldn’t note the restore first, so nothing was changed.',
});
// What the "Keep the files as they are now" press answers.
const RESET_WORDS = Object.freeze({
  RESET: 'Done. Deliveries carry on; the files on this machine stay as they are.',
  INTERNAL_ERROR: 'That didn’t work, so deliveries are still paused. Try again in a moment.',
  SETTINGS_UNREADABLE: 'The courier’s settings need attention first, so nothing was changed.',
  SETTINGS_INVALID: 'The courier’s settings need attention first, so nothing was changed.',
});
const restoreWords = code => RESTORE_WORDS[code] || RESTORE_WORDS.INTERNAL_ERROR;

// The Buttons screen (row C-020, the deck's slide 9): for each board this machine serves, each Daktronics button's
// name, the file it plays and whether that file is in its job's folder; the files waiting for a button he makes from
// his to-do (decision N: no spare buttons, so there is never a "free" row); and whether his edits are synced with the
// Scheduler. Built from the pass's live look (src/machine/pass.js buttonsLive) and the settings only. Names and
// folders stay in his window.
const BUTTON_JOB_IDS = require('./buttons.js').BUTTON_JOBS;
const CHECK_WORDS = Object.freeze({ there: '✓ there', missing: '✗ not there', unknown: '? can’t check' });
const SYNC_WORDS = Object.freeze({
  synced: 'Synced with the Scheduler ✓',
  unsent: 'Your changes go to the Scheduler with the next report',
  waiting: 'Sent to the Scheduler: waiting for its next list to confirm',
});
const BUTTONS_PROBLEM_WORDS = Object.freeze({
  BUTTONS_UNREADABLE: 'Earlier button changes on this machine couldn’t be read, so the Scheduler’s list is shown. The damaged file was kept aside.',
  BUTTONS_INVALID: 'Earlier button changes on this machine couldn’t be read, so the Scheduler’s list is shown. The damaged file was kept aside.',
});
// Why a button job offers no files to pick from.
const PICK_WHY = Object.freeze({
  off: 'switched off on this machine',
  NO_FOLDER: 'no folder chosen yet',
  FOLDER_MISSING: 'its folder is gone',
  FOLDER_NOT_WRITABLE: 'its folder can’t be read',
});
const BUTTON_WORDS = Object.freeze({
  BUTTON_EDITED: 'Saved. It goes to the Scheduler with the next report.',
  BUTTON_FILE_NOT_THERE: 'That file isn’t in the folder now, so nothing was changed. The list has been refreshed: choose again.',
  BUTTON_BAD_NAME: 'A button name is 1 to 64 characters on one line, with no space at the start or end.',
  BUTTON_NOT_FOUND: 'That button isn’t on the list any more, so nothing was changed. The list has been refreshed.',
  BUTTON_NO_JOB: 'No job on this machine carries that button’s file, so it can’t be pointed here.',
  BUTTON_TOO_MANY: 'A playback system holds at most 100 buttons here, so nothing was added.',
  BUTTON_NO_LIST: 'The courier hasn’t read this playback system’s list yet. Try again in a minute.',
  BUTTONS_SAVE_FAILED: 'The courier couldn’t save that, so nothing was changed.',
  SETTINGS_UNREADABLE: 'The courier’s settings need attention, so nothing was changed.',
  SETTINGS_INVALID: 'The courier’s settings need attention, so nothing was changed.',
  INTERNAL_ERROR: 'That change couldn’t be made, so nothing was changed.',
});
const buttonWords = code => BUTTON_WORDS[code] || BUTTON_WORDS.INTERNAL_ERROR;

// live: { problem, boards: [boardView + boardName], files: { [job]: [names] | null } }; buttonsProblem: the pass's
// code for a buttons.json it set aside, or null; states: checkJobs' [{ job, state }].
function buttonsScreen(settings, settingsProblem, states, live, buttonsProblem = null) {
  const lv = live || { problem: null, boards: [], files: {} };
  const byId = new Map((states || []).map(s => [s.job, s.state]));
  const problem = settingsProblem || lv.problem;
  const picks = BUTTON_JOB_IDS.map(job => {
    const cfg = settings && settings.jobs && settings.jobs[job];
    const state = !cfg || cfg.on !== true ? 'off' : (byId.get(job) || 'NO_FOLDER');
    const files = lv.files && Array.isArray(lv.files[job]) && state === 'ok' ? lv.files[job] : null;
    return { job, name: jobName(job), files, why: files ? null : (PICK_WHY[state] || PICK_WHY.FOLDER_NOT_WRITABLE) };
  });
  const pickOf = job => picks.find(p => p.job === job) || null;
  return {
    machine: machineName(settings && settings.machineType),
    problem: problem ? (SETTINGS_WORDS[problem] || SETTINGS_WORDS.SETTINGS_UNREADABLE) : null,
    buttonsProblem: (buttonsProblem && BUTTONS_PROBLEM_WORDS[buttonsProblem]) || null,
    picks,
    noButtons: jobs.ownList(settings && settings.machineType),
    boards: (lv.boards || []).map(v => {
      const sync = v.synced && !v.unsent ? 'synced' : v.unsent ? 'unsent' : 'waiting';
      return {
        boardKey: v.boardKey,
        boardName: v.boardName,
        sync,
        syncWords: SYNC_WORDS[sync],
        buttons: v.buttons.map(b => {
          const pick = b.job ? pickOf(b.job) : null;
          return { ref: b.ref, buttonName: b.buttonName, fileName: b.fileName, job: b.job, jobName: b.job ? jobName(b.job) : null,
            check: b.pointer, checkWords: CHECK_WORDS[b.pointer] || CHECK_WORDS.unknown, edited: b.edited === true,
            canPoint: !!(pick && pick.files) };
        }),
        toMake: v.toMake.map(m => ({ fileName: m.fileName, jobName: m.job ? jobName(m.job) : null,
          check: m.pointer, checkWords: m.pointer === 'there' ? '✓ already there' : (CHECK_WORDS[m.pointer] || CHECK_WORDS.unknown) })),
      };
    }),
  };
}

module.exports = {
  clockWords, hourWords, pausedWords, RESUME_LABEL,
  PAUSE_WORDS, PAUSE_BUTTON, PAUSE_EXPLAIN, RESET_WORDS,
  buttonsScreen, buttonWords, BUTTON_WORDS, CHECK_WORDS, SYNC_WORDS, BUTTONS_PROBLEM_WORDS, BUTTON_JOB_IDS,
  restoreScreen, restoreBlock, versionCheck, restoreWords, RESTORE_WORDS, RESTORE_WHY, GAME_ON_WORDS,
  trayState, trayView, jobsScreen, troubleWords, TROUBLE_WORDS, checkedWords, checkWords, cleanScreen, cleanWords, lastSeasonWords, driveNote, DRIVE_WORDS, machineName, jobName, clip,
  MENU, MENU_IDS, SCREEN_IDS, READY, MACHINE_NAMES, PROBLEM_WORDS, JOB_HINTS, STATE_WORDS, TIP_MAX, TITLE,
};
