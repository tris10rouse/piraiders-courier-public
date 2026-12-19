'use strict';
// The worker's side of the tray icon (row C-009). The icon itself is drawn by a small helper (src/app/tray.ps1,
// Windows' own PowerShell 5.1 with Windows Forms) that speaks JSON lines on stdin and stdout. This keeps the helper
// running (restarted with src/core/watch.js' back-off if it ends), sends it the latest view, and turns its lines into
// calls: onMenu(id), onOpen(), and the folder picker's answers. Tests pass their own helper command.
const cp = require('child_process'), os = require('os'), path = require('path');
const watch = require('../core/watch.js');
const tray = require('../core/tray.js');

const MAX_LINE = 8192;
const PICK_TIMEOUT_MS = 30 * 60 * 1000;
const SLOW_RETRY_MS = 10 * 60 * 1000;

// Windows' own PowerShell, by its full path (never PATH), with no profile, hidden, single-threaded for the dialogs.
function defaultCommand(env = process.env) {
  const root = env.SystemRoot || env.windir || 'C:\\Windows';
  return {
    file: path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', path.join(__dirname, 'tray.ps1')],
    cwd: root,
  };
}

function trayHost({ command, log, onMenu, onOpen, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout, spawn = cp.spawn }) {
  let child = null, stopped = false, timer = null, state = watch.startState(), view = null, ready = false;
  let nextReq = 1;
  const picks = new Map();

  function write(msg) {
    if (!child || !ready) return false;
    try { child.stdin.write(JSON.stringify(msg) + '\n'); return true; } catch { return false; }
  }

  function endPicks() {
    for (const [, p] of picks) { clearTimer(p.t); p.resolve({ ok: false, code: 'PICKER_GONE' }); }
    picks.clear();
  }

  function onLine(line) {
    let m = null;
    try { m = JSON.parse(line); } catch { m = null; }
    if (!m || typeof m !== 'object') return log('TRAY_BAD_LINE');
    if (m.type === 'ready') {
      ready = true;
      if (view) write(Object.assign({ type: 'view' }, view));
      return log('TRAY_READY');
    }
    if (m.type === 'menu' && tray.MENU_IDS.includes(m.id)) return onMenu(m.id);
    if (m.type === 'open') return onOpen(m.screen === 'recent' ? 'recent' : 'jobs');
    if (m.type === 'folder' && picks.has(m.req)) {
      const p = picks.get(m.req);
      picks.delete(m.req);
      clearTimer(p.t);
      const ok = typeof m.path === 'string' && m.path.length > 0;
      return p.resolve(ok ? { ok: true, folder: m.path } : { ok: false, code: 'CANCELLED' });
    }
    log('TRAY_BAD_LINE');
  }

  function start() {
    timer = null;
    if (stopped) return;
    const started = now();
    let gone = false, buf = '';
    ready = false;
    const c = command;
    let p = null;
    try { p = spawn(c.file, c.args, { cwd: c.cwd || os.homedir(), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }); } catch { p = null; }
    const onGone = code => {
      if (gone) return;
      gone = true;
      if (child === p) { child = null; ready = false; }
      endPicks();
      if (stopped) return;
      const next = watch.afterExit(state, started, now());
      state = next.state;
      // A helper that keeps failing (PowerShell blocked by policy, say) is tried every 10 minutes, not every minute.
      const delayMs = state.quickExits >= watch.DELAYS_MS.length ? SLOW_RETRY_MS : next.delayMs;
      log(code, delayMs);
      timer = setTimer(start, delayMs);
    };
    if (!p) return onGone('TRAY_SPAWN_FAILED');
    child = p;
    p.on('error', () => { if (!p.pid) onGone('TRAY_SPAWN_FAILED'); });
    p.on('exit', () => onGone('TRAY_EXIT'));
    p.stdin.on('error', () => { /* the helper went; 'exit' says so */ });
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
        if (line) onLine(line);
      }
      if (buf.length > MAX_LINE) { buf = ''; log('TRAY_BAD_LINE'); }
    });
  }

  // The newest view always wins; it is sent again whenever the helper (re)starts.
  function show(v) {
    view = v;
    write(Object.assign({ type: 'view' }, v));
  }

  function notify(title, text) { return write({ type: 'notify', title, text }); }

  // Resolves { ok: true, folder } or { ok: false, code: CANCELLED | PICKER_GONE | NO_TRAY | PICKER_TIMEOUT }.
  function pickFolder(title) {
    return new Promise(resolve => {
      const req = nextReq++;
      if (!write({ type: 'pickFolder', req, title })) return resolve({ ok: false, code: 'NO_TRAY' });
      const t = setTimer(() => { picks.delete(req); resolve({ ok: false, code: 'PICKER_TIMEOUT' }); }, PICK_TIMEOUT_MS);
      if (t && t.unref) t.unref();
      picks.set(req, { resolve, t });
    });
  }

  function stop() {
    stopped = true;
    if (timer) { clearTimer(timer); timer = null; }
    endPicks();
    if (child) { write({ type: 'quit' }); try { child.stdin.end(); } catch { /* gone */ } }
  }

  const status = () => ({ running: !!child, ready, pid: child && child.pid ? child.pid : null });
  return { start, show, notify, pickFolder, stop, status };
}

module.exports = { trayHost, defaultCommand, SLOW_RETRY_MS };
