'use strict';
// The worker's screen side (row C-009): the tray icon (src/app/trayhost.js), the window (src/app/window.js) and the
// opener (src/app/open.js), kept in step with the settings and the job check. refresh() reloads both and redraws
// the tray; it runs at start, after every change made in the window, and every 10 minutes.
// Row C-021: Pause until tomorrow is a click in the tray (src/machine/pause.js; a second click resumes and runs a pass
// at once), Recent deliveries is a screen, and each pass's news becomes pop-ups on this machine's own screen
// (notify(news), src/core/recent.js): names and folders go only to the pop-up, never to the log.
// Row C-020: the Buttons screen reads the pass's live look at the buttons and sends his edits to it.
const os = require('os');
const settings = require('../machine/settings.js');
const copy = require('../machine/copy.js');
const pauseStore = require('../machine/pause.js');
const recentStore = require('../machine/recent.js');
const recentRule = require('../core/recent.js');
const tray = require('../core/tray.js');
const { trayHost, defaultCommand } = require('./trayhost.js');
const { windowServer } = require('./window.js');
const { setupGuide } = require('./guide.js');
const setupStore = require('../machine/setup.js');
const open = require('./open.js');

const REFRESH_MS = 10 * 60 * 1000;

// dir: the courier's folder. trayCommand: null for no tray (off Windows). opener(url) -> bool.
function startUi({ dir, log, trayCommand, opener, check = s => settings.checkJobs(s), now = () => Date.now(), lists = () => [], exclusive = fn => fn(), recordRestored = null, notePending = null, dropPending = null, resetRestored = null, paused = () => null, lastDeliveryMs = null, resume = () => {}, checkNow = null, quietOff = null, quietFiles = () => 0, seasonShort = () => null, lastSeason = () => null, oldFiles = null, clearOut = null, trouble = () => null, checkedAtMs = () => null, checking = () => false, version = null, onPaired = () => {}, quietReports = fn => fn(), buttons = null, buttonsProblem = null, editButton = null, playlist = null, guideHooks = {}, picker = null, setTimer = setInterval, clearTimer = clearInterval }) {
  let asked = null;   // the check he asked for, while it runs
  const store = {
    load: () => settings.loadSettings(dir),
    save: s => settings.saveSettings(dir, s),
    check,
    // Previous lives in the courier's own folder (src/machine/copy.js).
    previous: () => copy.listPrevious(dir),
    restore: (id, folder, nowMs) => copy.restore({ courierDir: dir, id, folder, nowMs }),
    // The pass keeps a record it could not write and obeys it (C-022); without a pass, the file alone.
    // C-023: the record is written to restored.pending.json before the swap, saved after it, dropped if nothing changed.
    notePending: notePending || (rec => copy.notePending(dir, rec)),
    recordRestored: recordRestored || (async rec => { await copy.recordRestored(dir, rec); await copy.clearPending(dir, rec.job, rec.savedName); }),
    dropPending: dropPending || (rec => copy.clearPending(dir, rec.job, rec.savedName)),
    // Why the pass has paused deliveries, and his way out (C-023); without a pass, neither.
    paused,
    resetRestored,
    // The board lists last applied (the delivery pass, C-022), and its copy lock: a restore never runs beside a
    // delivery (they would share the temp file), and the pass reads the restored record inside the same lock.
    lists,
    exclusive,
    // His Pause until tomorrow and the last real copy, for the tray's second line and the Jobs screen (C-021).
    more: () => {
      const nowMs = now();
      let himPausedUntilMs = null;
      try { himPausedUntilMs = pauseStore.loadPause(dir, nowMs).untilMs; } catch { himPausedUntilMs = null; }
      let last = null;
      try { last = (lastDeliveryMs && lastDeliveryMs()) || lastSeen; } catch { last = lastSeen; }
      // Row C-019: nothing is delivered until the guided setup's Start delivering wrote setup.json.
      // C-034: the PiRaiders folder, for the Jobs screen's one line about Google Drive's setting (its path only).
      let setupDone = true, root = null;
      try { const su = setupStore.loadSetup(dir).setup; setupDone = !!su; root = su ? su.root : null; } catch { setupDone = false; }
      return { himPausedUntilMs, lastDeliveryMs: last, nowMs, setupDone, root, trouble: trouble(), quietFiles: quietFiles(), seasonShort: seasonShort(), lastSeason: lastSeason(), checkedAtMs: checkedAtMs(), checking: !!asked || checking(), version };
    },
    // The Buttons screen (row C-020): the pass's live look and his edits; without a pass, no Buttons routes.
    buttons: buttons || undefined,
    buttonsProblem: buttonsProblem || undefined,
    editButton: editButton || undefined,
    oldFiles: oldFiles || undefined,
    clearOut: clearOut || undefined,
    playlist: playlist || undefined,   // a TriCaster's playlist (src/machine/playlist.js)
    recent: async () => {
      const s = settings.loadSettings(dir).settings;
      return recentRule.recentScreen(tray.machineName(s && s.machineType), await recentStore.loadRecent(dir));
    },
  };
  let lastSeen = null;   // without a pass (tests): read from recent.json at start
  let host = null, last = null;

  function refresh() {
    const { settings: s, problem } = store.load();
    const states = store.check(s);
    const p = (() => { try { return store.paused(); } catch { return null; } })();
    const more = store.more();
    const view = tray.trayView(s, problem, states, p, more);
    const st = tray.trayState(s, problem, states, p, more);
    if (!last || last.colour !== st.colour || last.problems !== st.problems) log(st.colour === 'green' ? 'TRAY_GREEN' : st.colour === 'paused' ? 'TRAY_PAUSED' : 'TRAY_RED', st.problems);
    last = st;
    if (host) host.show(view);
    return view;
  }

  // The guided setup and the practice run (row C-019): a new key or a finished setup runs a pass at once.
  const guide = setupGuide({ dir, log, store, now, quiet: quietReports, onPaired: () => { try { onPaired(); } catch { /* next pass */ } try { resume(); } catch { /* next pass */ } },
    onStarted: () => { try { resume(); } catch { /* the pass's timer */ } }, ...guideHooks });

  const win = windowServer({
    store,
    guide,
    log,
    now,
    onChange: () => refresh(),
    checkNow: checkNow ? () => { lookNow().catch(() => log('CHECK_FAILED')); } : null,
    quietOff,
    // picker: tests only (no tray there); the real one is the tray helper's Windows folder picker.
    pickFolder: title => (picker ? picker(title) : host ? host.pickFolder(title) : Promise.resolve({ ok: false, code: 'NO_TRAY' })),
  });

  function show(screenId = 'jobs') {
    if (!win.port()) return false;
    const ok = opener(win.url(screenId));
    log(ok ? 'WINDOW_OPENED' : 'WINDOW_NO_OPENER');
    return ok;
  }

  // Pause until tomorrow: a click pauses until 5 am; a click while paused resumes now and runs a pass.
  function togglePause() {
    const nowMs = now();
    let until = null;
    try { until = pauseStore.loadPause(dir, nowMs).untilMs; } catch { until = null; }
    try {
      if (until !== null) { pauseStore.clearPause(dir); log('PAUSE_OFF'); try { resume(); } catch { /* the next pass carries on */ } }
      else { pauseStore.savePause(dir, pauseStore.nextResume(nowMs)); log('PAUSE_ON'); }
    } catch { log('PAUSE_FAILED'); }
    return refresh();
  }

  // Check now (the tray's menu and the window): a pass at once. The tray's press is always answered: by the pass's own
  // pop-ups when it delivered or failed something, else by one that says how things are.
  function lookNow() {
    if (!checkNow) return Promise.resolve(null);
    if (!asked) { log('CHECK_NOW'); asked = Promise.resolve().then(checkNow).finally(() => { asked = null; refresh(); }); refresh(); }
    return asked;
  }
  async function checkFromTray() {
    let last = null;
    try { last = await lookNow(); } catch { last = null; }
    if (!host || (last && ((last.news && last.news.length) || last.alert))) return;
    const { settings: s, problem } = store.load(), more = store.more();
    host.notify(tray.TITLE, tray.checkWords(tray.trayState(s, problem, store.check(s), store.paused(), more), last, more));
  }

  // Google Drive has stayed away since the courier started, or the season rolled over (the pass says each once).
  function alert(code) {
    const words = code === 'DRIVE_GONE' ? tray.TROUBLE_WORDS.DRIVE_GONE + ', so nothing new can arrive. Start it on this computer.' : code === 'SEASON_OVER' && lastSeason() ? tray.lastSeasonWords(lastSeason()) : null;
    return !!(host && words && host.notify(tray.TITLE, words));
  }

  // One pass's news as pop-ups (at most MAX_POPUPS; more is one that sums it up). Clicking one opens Recent deliveries.
  function notify(news) {
    if (!host || !Array.isArray(news) || !news.length) return 0;
    let folders = {};
    try {
      const s = store.load().settings;
      for (const id of Object.keys((s && s.jobs) || {})) if (typeof s.jobs[id].folder === 'string') folders[id] = s.jobs[id].folder;
    } catch { folders = {}; }
    const ups = recentRule.popups(news, folders);
    let sent = 0;
    for (const u of ups) if (host.notify(u.title, u.text)) sent++;
    log('POPUPS', sent);
    return sent;
  }

  if (trayCommand) {
    host = trayHost({
      command: trayCommand,
      log,
      onMenu: id => {
        if (id === 'pause') return togglePause();
        if (id === 'check') { checkFromTray().catch(() => log('CHECK_FAILED')); return undefined; }
        if (tray.READY.includes(id)) show(id);
      },
      onOpen: screen => show(screen === 'recent' ? 'recent' : 'jobs'),
    });
  }

  let timer = null;
  async function start() {
    await win.listen();
    try { lastSeen = recentRule.lastDeliveryMs(await recentStore.loadRecent(dir)); } catch { lastSeen = null; }
    refresh();
    if (host) host.start();
    timer = setTimer(() => { try { refresh(); } catch { log('REFRESH_FAILED'); } }, REFRESH_MS);
    if (timer && timer.unref) timer.unref();
  }

  async function stop() {
    if (timer) clearTimer(timer);
    if (host) host.stop();
    await win.close();
  }

  return { start, stop, show, refresh, togglePause, notify, alert, checkFromTray, window: win, tray: () => host, setupDone: () => guide.isDone() };
}

// What the real worker uses: the PowerShell tray and Edge on Windows; elsewhere neither (development).
function machineUi({ dir, log, env = process.env, platform = process.platform, lists, exclusive, recordRestored, notePending, dropPending, resetRestored, paused, lastDeliveryMs, resume, checkNow, quietOff, quietFiles, seasonShort, lastSeason, oldFiles, clearOut, trouble, checkedAtMs, checking, version, onPaired, quietReports, buttons, buttonsProblem, editButton, playlist }) {
  const noBrowser = env.COURIER_NO_BROWSER === '1';
  return startUi({
    dir,
    log,
    lists,
    exclusive,
    recordRestored,
    notePending,
    dropPending,
    resetRestored,
    paused,
    lastDeliveryMs,
    resume,
    checkNow,
    quietOff,
    quietFiles,
    seasonShort,
    lastSeason,
    oldFiles,
    clearOut,
    trouble,
    checkedAtMs,
    checking,
    version,
    onPaired,
    quietReports,
    buttons,
    buttonsProblem,
    editButton,
    playlist,
    trayCommand: platform === 'win32' ? defaultCommand(env) : null,
    opener: url => !noBrowser && open.openWindow(url, { platform, env, cwd: env.SystemRoot || os.homedir() }),
  });
}

module.exports = { startUi, machineUi, REFRESH_MS };
