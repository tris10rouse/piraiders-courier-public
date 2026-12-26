'use strict';
// The worker: the process that does the courier's work, started and restarted by the watcher (src/app/watcher.js).
// It checks the jobs at start (C-010), keeps the tray icon and the window (C-009, src/app/ui.js) and opens the
// window on "show", and runs the delivery pass (C-022, src/machine/pass.js: lists, holds, the safe copy, reports)
// every 10 minutes and when a served board's list changes; the tray is redrawn after each pass. It ends when the
// watcher goes away, so a killed watcher never leaves a worker behind (the tray helper ends with it).
// Updates (C-039, src/machine/update.js): it writes its heartbeat (its version and pid, every 30 seconds: how the
// installer knows a new version started and stays up) and looks in Courier updates/ a minute after it starts, then every 5 minutes.
const path = require('path');
const settings = require('../machine/settings.js');
const { logger } = require('./log.js');
const { logFault } = require('../core/fault.js');
const { machineUi } = require('./ui.js');
const { createPlaylist } = require('../machine/playlist.js');
const { createPass } = require('../machine/pass.js');
const update = require('../machine/update.js');
const updateRule = require('../core/update.js');
const { courierVersion, STATE_DIR } = require('../machine/reports.js');
const { dpapiKeyStore } = require('../machine/keystore.js');

const dir = settings.settingsDir(process.env);
if (!dir) process.exit(2);
const log = logger(dir);
// Nothing should get here. When something does, the worker ends as it always has (the watcher starts a new one), but
// the log says why.
for (const event of ['uncaughtException', 'unhandledRejection']) process.on(event, e => { logFault(log, 'WORKER_CRASHED', e); process.exit(1); });

const loaded = settings.loadSettings(dir);
const states = settings.checkJobs(loaded.settings);
log('WORKER_START', states.filter(s => s.state === 'ok').length, states.filter(s => s.state !== 'ok' && s.state !== 'off').length);
if (loaded.problem) log(loaded.problem);

// The pairing key for checking update notes, read through DPAPI only when a note is there (made again after pairing).
let keyStore = null;
let ui = null;
// After each pass: the tray redrawn, and that pass's deliveries and failures as pop-ups on this screen (C-021).
const pass = createPass({ dir, log, onDone: last => {
  if (!ui) return;
  try { ui.refresh(); } catch { log('REFRESH_FAILED'); }
  try { ui.notify(last && last.news); if (last && last.alert) ui.alert(last.alert); } catch { log('POPUPS_FAILED'); }
} });
// On a TriCaster, once he sets it up: the copied media added to its players (its own minute timer, never the pass).
const playlist = createPlaylist({ dir, log, lists: pass.lists });
ui = machineUi({ dir, log, playlist, lists: pass.lists, exclusive: pass.exclusive, recordRestored: pass.recordRestored,
  notePending: pass.notePending, dropPending: pass.dropPending, resetRestored: pass.resetRestored, paused: pass.paused,
  lastDeliveryMs: pass.lastDeliveryMs, resume: () => { pass.trigger(); }, trouble: pass.trouble, checkedAtMs: pass.checkedAtMs, checking: pass.busy, version: courierVersion(),
  quietOff: pass.quietOff, quietFiles: pass.quietFiles, seasonShort: pass.seasonShort, lastSeason: pass.lastSeason, oldFiles: pass.oldFiles, clearOut: pass.clearOut,
  checkNow: () => { updater.look(); return pass.trigger(); }, onPaired: () => { keyStore = null; pass.forgetWriter(); },
  quietReports: fn => pass.withoutWriter(fn), buttons: pass.buttonsLive, buttonsProblem: pass.buttonsProblem, editButton: pass.editButton });
let uiReady = false, showAsked = false;
// Row C-019: the first worker the watcher starts opens the window on the guided setup while this machine isn't set up
// (a restarted worker doesn't, so a worker that keeps failing never opens a window each time).
const first = process.argv.includes('--first');
ui.start().then(() => {
  uiReady = true;
  if (showAsked) ui.show('jobs');
  else if (first && !ui.setupDone()) { log('SETUP_OPENED'); ui.show('setup'); }
}).catch(() => log('UI_FAILED'));
pass.start().catch(() => log('PASS_FAILED'));
playlist.start();

const version = courierVersion();
const beat = () => { try { update.writeHeartbeat(dir, version, Date.now()); } catch { log('HEARTBEAT_FAILED'); } };
beat();
setInterval(beat, update.heartbeatMs(process.env));
const updater = update.createUpdater({ dir, log, pass, running: version,
  readKey: () => { if (!keyStore) keyStore = dpapiKeyStore({ dir: path.join(dir, STATE_DIR) }); return keyStore.read(); } });
setTimeout(() => { updater.look(); }, 60 * 1000).unref();
setInterval(() => { updater.look(); }, updateRule.LOOK_MS).unref();

function end() {
  playlist.stop();
  Promise.all([ui.stop().catch(() => {}), pass.stop().catch(() => {})]).finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('message', m => {
  if (m && m.type === 'show') {
    log('SHOW_WINDOW');
    if (uiReady) ui.show('jobs'); else showAsked = true;
  }
  if (m && m.type === 'quit') end();
});
process.on('disconnect', end);
setInterval(() => {}, 60 * 60 * 1000);
