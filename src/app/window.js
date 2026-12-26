'use strict';
// The courier's window (row C-009): a small page served on this machine only (127.0.0.1, a port Windows picks, and a
// fresh random key in every address), shown in an Edge app window (src/app/open.js). Closing that window only closes
// the page: the courier keeps running in the tray, and the tray or a second start opens it again.
// Requests must name the key, come to 127.0.0.1 by its port (no other host name), and a change must be a JSON POST
// from the page itself, so no web site the browser visits can read or change anything here.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const jobs = require('../core/jobs.js');
const tray = require('../core/tray.js');
const restoreRule = require('../core/restore.js');
const setupWords = require('../core/setup.js');
const { logFault } = require('../core/fault.js');

const PAGE = path.join(__dirname, 'ui', 'window.html');
const MAX_BODY = 1024;
const MAX_IDS_BODY = 32 * 1024;   // Clear out old files…: up to 500 ticked ids

// What the picker gave must be a folder on this machine that the settings file accepts (jobs.js: at most 400
// characters, no network location).
const goodFolder = (f, platform = process.platform) => typeof f === 'string' && f.length <= 400 &&
  !/[\u0000-\u001f\u007f]/.test(f) && jobs.localFolder(f, platform);

function sameKey(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// store: { load() -> { settings, problem }, save(settings), check(settings) -> states,
//          previous() -> Promise<listPrevious' result>, restore(id, folder, nowMs) -> Promise<restore's result>,
//          lists() -> the board lists last applied (C-022), recordRestored(record, nowMs) -> Promise,
//          exclusive(fn) -> fn run inside the delivery pass's copy lock (C-022),
//          notePending(record), dropPending(record) -> Promise: the record written before the swap and dropped when the
//          restore didn't happen (C-023), paused() -> the pass's pause code or null,
//          resetRestored() -> Promise<{ ok, code }>: "Keep the files as they are now and carry on" (C-023),
//          more() -> { himPausedUntilMs, lastDeliveryMs, nowMs }, recent() -> Promise<the Recent deliveries screen> (C-021),
//          buttons() -> Promise<the pass's buttonsLive()>, buttonsProblem() -> code or null,
//          editButton(boardKey, change) -> Promise<{ ok, ref } | { ok: false, code }> (C-020),
//          playlist -> src/machine/playlist.js, whose screen() is null unless this machine is a TriCaster }
// pickFolder(title) -> Promise<{ ok, folder } | { ok: false, code }>; onChange() after every save or restore.
// guide (row C-019, src/app/guide.js): the guided setup and the practice run; without it, neither route exists.
function windowServer({ platform = process.platform, store, guide = null, pickFolder, onChange = () => {}, checkNow = null, quietOff = null, log = () => {}, now = () => Date.now(), key = crypto.randomBytes(16).toString('hex') }) {
  let port = 0, restoring = false;
  const base = () => `http://127.0.0.1:${port}`;

  function screen() {
    const { settings, problem } = store.load();
    const sc = tray.jobsScreen(settings, problem, store.check(settings), paused(), { ...more(), platform });
    if (store.playlist) { const p = store.playlist.screen(); if (p) sc.playlist = p; }
    if (guide) { try { sc.setupNeeded = !guide.isDone(); } catch { sc.setupNeeded = false; } }
    return sc;
  }
  const more = () => { try { return (store.more && store.more()) || {}; } catch { return {}; } };
  const paused = () => { try { return (store.paused && store.paused()) || null; } catch { return null; } };

  function send(res, status, body, type = 'application/json; charset=utf-8') {
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    });
    res.end(text);
  }

  function readBody(req, max = MAX_BODY) {
    return new Promise(resolve => {
      let buf = '', over = false;
      req.setEncoding('utf8');
      req.on('data', d => { buf += d; if (buf.length > max) { over = true; req.destroy(); } });
      req.on('end', () => {
        if (over) return resolve(null);
        try { resolve(JSON.parse(buf || '{}')); } catch { resolve(null); }
      });
      req.on('error', () => resolve(null));
    });
  }

  // A settings file with a problem (unreadable, damaged, or from a newer courier) is never overwritten from here:
  // every change is refused with its code and the file stays as it is (src/machine/settings.js' promise).
  function change(fn) {
    const { settings, problem } = store.load();
    if (problem) return problem;
    fn(settings);
    store.save(settings);
    onChange();
    return null;
  }
  const refused = (res, code) => { log('CHANGE_REFUSED'); return send(res, 409, { ok: false, code, screen: screen() }); };

  const lists = () => { try { return (store.lists && store.lists()) || []; } catch { return []; } };
  async function cleanScreen() {
    let got;
    try { got = await store.oldFiles(); } catch { got = { code: 'INTERNAL_ERROR', files: [], more: 0 }; }
    return tray.cleanScreen(store.load().settings, got);
  }
  async function restoreScreen() {
    const { settings, problem } = store.load();
    return tray.restoreScreen(settings, problem, await store.previous(), lists(), now());
  }

  // Restore a previous version… (row C-018): the kept version goes back into its job's folder by the safe copy
  // (src/machine/copy.js restore: never over an open file). One at a time; the folder comes from the settings, never
  // from the page, and must still be a folder on this machine.
  async function restoreOne(res, id, check) {
    let job = null;
    const answer = async (status, ok, code) => {
      log(ok ? 'RESTORED' : 'RESTORE_REFUSED', ...(job === null ? [] : [jobs.JOB_IDS.indexOf(job)]));
      return send(res, status, { ok, code, words: tray.restoreWords(code), screen: await restoreScreen() });
    };
    if (restoring) return answer(200, false, 'BUSY');
    restoring = true;
    try {
      const { settings, problem } = store.load();
      if (problem) { log('CHANGE_REFUSED'); return send(res, 409, { ok: false, code: problem, words: tray.restoreWords(problem), screen: await restoreScreen() }); }
      const listed = await store.previous();
      const v = listed.versions.find(x => x.id === id);
      if (!v || !jobs.JOB_IDS.includes(v.job)) return answer(200, false, 'NOT_FOUND');
      job = v.job;
      if (check !== tray.versionCheck(v)) return answer(200, false, 'CHANGED');
      const block = tray.restoreBlock(settings, null, job);
      if (block) return answer(200, false, block);
      const folder = settings.jobs[job].folder;
      if (!goodFolder(folder, platform)) return answer(200, false, 'FOLDER_REFUSED');
      const at = now();
      // Which list version of the file was current as he restored: the restore sticks until a newer one (C-022).
      const rec = restoreRule.restoredRecord({ job, savedName: v.savedName, fileKey: v.fileKey, version: v.version,
        entry: restoreRule.listEntry(lists(), settings, job, v.savedName), nowMs: at });
      // The restore and its record together, inside the delivery pass's copy lock (C-022).
      const exclusive = store.exclusive || (fn => fn());
      // The record is written first (restored.pending.json, C-023), so a worker that stops before it is saved never
      // loses it; then the restore; then the record saved in restored.json (or dropped when nothing was restored).
      const r = await exclusive(async () => {
        if (store.notePending) {
          try { await store.notePending(rec); } catch { log('RESTORE_RECORD_FAILED', jobs.JOB_IDS.indexOf(job)); return { ok: false, code: 'PENDING_FAILED' }; }
        }
        const got = await store.restore(id, folder, at);
        if (got && got.ok && store.recordRestored) {
          try { await store.recordRestored(rec, at); } catch { log('RESTORE_RECORD_FAILED', jobs.JOB_IDS.indexOf(job)); }
        } else if (store.dropPending) {
          try { await store.dropPending(rec); } catch { log('RESTORE_RECORD_FAILED', jobs.JOB_IDS.indexOf(job)); }
        }
        return got;
      });
      const ok = !!(r && r.ok);
      if (ok) onChange();
      return answer(200, ok, ok ? 'RESTORED' : ((r && r.code) || 'INTERNAL_ERROR'));
    } finally { restoring = false; }
  }

  // The Buttons screen (row C-020): the pass's live look at each served board's buttons, in his words.
  async function buttonsScreen() {
    const { settings, problem } = store.load();
    let live = null, bp = null;
    try { live = await store.buttons(); } catch { live = null; }
    try { bp = (store.buttonsProblem && store.buttonsProblem()) || null; } catch { bp = null; }
    return tray.buttonsScreen(settings, problem, store.check(settings), live, bp);
  }
  // His edit: a button's name, the file it plays (one of its job folder's real files) or a button he made. The pass
  // checks it again (src/core/buttons.js edit) and logs BUTTON_EDITED or BUTTON_EDIT_REFUSED; names never reach a log.
  const str = (v, max) => typeof v === 'string' && v.length >= 1 && v.length <= max;
  function buttonChange(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    if (body.op === 'rename' && str(body.ref, 16) && str(body.buttonName, 200)) return { op: 'rename', ref: body.ref, buttonName: body.buttonName };
    if (body.op === 'point' && str(body.ref, 16) && str(body.fileName, 300)) return { op: 'point', ref: body.ref, fileName: body.fileName };
    if (body.op === 'add' && str(body.buttonName, 200) && str(body.fileName, 300) && str(body.job, 40)) {
      return { op: 'add', buttonName: body.buttonName, fileName: body.fileName, job: body.job };
    }
    return null;
  }
  async function editButton(req, res, boardKey) {
    const change = buttonChange(await readBody(req));
    if (!change) return send(res, 400, { ok: false, code: 'BAD_REQUEST' });
    let r;
    try { r = await store.editButton(boardKey, change); } catch { r = { ok: false, code: 'INTERNAL_ERROR' }; }
    const ok = !!(r && r.ok), code = ok ? 'BUTTON_EDITED' : ((r && r.code) || 'INTERNAL_ERROR');
    return send(res, 200, { ok, code, words: tray.buttonWords(code), screen: await buttonsScreen() });
  }

  // The guided setup's steps (row C-019). The pairing code is read from the body, handed to the guide, and never
  // logged or sent back.
  async function setupStep(req, res, step) {
    const body = await readBody(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { ok: false, code: 'BAD_REQUEST' });
    let r;
    if (step === 'machine') {
      if (typeof body.machineType !== 'string') return send(res, 400, { ok: false, code: 'BAD_REQUEST' });
      r = await guide.chooseMachine(body.machineType);
    } else if (step === 'root') {
      const got = await pickFolder('Choose the PiRaiders folder in Google Drive');
      if (!got.ok) return send(res, 200, { ok: false, code: got.code, words: null, screen: await guide.screen() });
      if (!goodFolder(got.folder, platform)) return send(res, 200, { ok: false, code: 'FOLDER_REFUSED', words: setupWords.ROOT_WORDS.FOLDER_REFUSED, screen: await guide.screen() });
      r = await guide.setRoot(got.folder);
    } else if (step === 'boards') {
      if (!Array.isArray(body.boards) || body.boards.length > 50) return send(res, 400, { ok: false, code: 'BAD_REQUEST' });
      r = await guide.setBoards(body.boards);
    } else if (step === 'pair') {
      if (body.keyId === undefined) body.keyId = '';  // only a code from an older Scheduler comes with one
      if (typeof body.keyId !== 'string' || typeof body.code !== 'string' || body.keyId.length > 16 || body.code.length > 256) return send(res, 400, { ok: false, code: 'BAD_REQUEST' });
      if (!(body.leaf === undefined || body.leaf === null || (typeof body.leaf === 'string' && body.leaf.length <= 36))) return send(res, 400, { ok: false, code: 'BAD_REQUEST' });
      r = await guide.pair(body.keyId, body.code, body.leaf || null);
    } else {
      r = await guide.start();
    }
    if (r && r.ok) onChange();
    return send(res, 200, r);
  }

  async function handle(req, res) {
    if (req.headers.host !== `127.0.0.1:${port}`) return send(res, 403, { ok: false, code: 'FORBIDDEN' });
    const url = new URL(req.url, base());
    const parts = url.pathname.split('/').filter(Boolean);
    if (!parts.length || !sameKey(parts[0], key)) return send(res, 404, { ok: false, code: 'NOT_FOUND' });
    const route = parts.slice(1).join('/');
    if (req.method === 'GET' && route === '') {
      return send(res, 200, fs.readFileSync(PAGE, 'utf8'), 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && route === 'api/jobs') return send(res, 200, { ok: true, screen: screen() });
    if (req.method === 'GET' && route === 'api/recent' && store.recent) return send(res, 200, { ok: true, screen: await store.recent() });
    if (req.method === 'GET' && route === 'api/restore' && store.previous) return send(res, 200, { ok: true, screen: await restoreScreen() });
    if (req.method === 'GET' && route === 'api/buttons' && store.buttons) return send(res, 200, { ok: true, screen: await buttonsScreen() });
    if (req.method === 'GET' && route === 'api/setup' && guide) return send(res, 200, { ok: true, screen: await guide.screen() });
    if (req.method === 'GET' && route === 'api/practice' && guide) return send(res, 200, { ok: true, screen: await guide.practice() });
    if (req.method === 'GET' && route === 'api/cleanup' && store.oldFiles) return send(res, 200, { ok: true, screen: await cleanScreen() });
    if (req.method !== 'POST') return send(res, 404, { ok: false, code: 'NOT_FOUND' });
    if (req.headers.origin !== base() || !/^application\/json\b/.test(req.headers['content-type'] || '')) {
      return send(res, 403, { ok: false, code: 'FORBIDDEN' });
    }
    if (route === 'api/cleanup/delete' && store.clearOut) {
      const body = await readBody(req, MAX_IDS_BODY);
      const ids = body && body.ids;
      if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every(x => typeof x === 'string' && /^[0-9a-f]{24}$/.test(x))) return send(res, 400, { ok: false, code: 'BAD_REQUEST' });
      let r;
      try { r = await store.clearOut(ids); } catch { r = { code: 'INTERNAL_ERROR', removed: 0, bytes: 0, open: 0, kept: 0 }; }
      return send(res, 200, { ok: r.removed > 0 && !r.code, words: tray.cleanWords(r), screen: await cleanScreen() });
    }
    if (route === 'api/check' && checkNow) {
      await readBody(req);
      checkNow();
      return send(res, 200, { ok: true, screen: screen() });
    }
    if (route === 'api/quiet/off' && quietOff) {
      await readBody(req);
      Promise.resolve(quietOff()).catch(() => log('CHECK_FAILED'));
      return send(res, 200, { ok: true, screen: screen() });
    }
    if (route === 'api/restored/reset' && store.resetRestored) {
      const body = await readBody(req);
      if (!body || typeof body !== 'object') return send(res, 400, { ok: false, code: 'BAD_REQUEST' });
      let r;
      try { r = await store.resetRestored(); } catch { r = { ok: false, code: 'INTERNAL_ERROR' }; }
      const code = (r && r.code) || 'INTERNAL_ERROR', ok = !!(r && r.ok);
      log(ok ? 'RESTORED_RESET_PRESSED' : 'RESTORED_RESET_REFUSED');
      onChange();
      return send(res, 200, { ok, code, words: tray.RESET_WORDS[code] || tray.RESET_WORDS.INTERNAL_ERROR, screen: screen() });
    }
    // A TriCaster's playlist: the password is read from the body, handed on, and never logged or sent back.
    if ((route === 'api/playlist/save' || route === 'api/playlist/on') && store.playlist) {
      const body = await readBody(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { ok: false, code: 'BAD_REQUEST' });
      let r;
      if (route === 'api/playlist/on') {
        if (typeof body.on !== 'boolean') return send(res, 400, { ok: false, code: 'BAD_REQUEST' });
        r = await store.playlist.turn(body.on);
      } else {
        if (typeof body.user !== 'string' || !(body.password === null || typeof body.password === 'string') || !(body.presets === undefined || (body.presets && typeof body.presets === 'object'))) return send(res, 400, { ok: false, code: 'BAD_REQUEST' });
        r = await store.playlist.save({ user: body.user, password: body.password, presets: body.presets });
      }
      return send(res, 200, { ok: r.ok, code: r.code, words: r.words, screen: screen() });
    }
    const sm = /^api\/setup\/(machine|root|boards|pair|start)$/.exec(route);
    if (sm && guide) return setupStep(req, res, sm[1]);
    const bm = /^api\/buttons\/(BD[0-9]{4,8})$/.exec(route);
    if (bm && store.editButton) return editButton(req, res, bm[1]);
    const rm = /^api\/restore\/([1-9]\d{0,8})$/.exec(route);
    if (rm && store.restore) {
      const body = await readBody(req);
      if (!body || typeof body !== 'object' || typeof body.check !== 'string' || body.check.length > 80) return send(res, 400, { ok: false, code: 'BAD_REQUEST' });
      return restoreOne(res, Number(rm[1]), body.check);
    }
    const m = /^api\/jobs\/([a-z_]+)\/(on|folder)$/.exec(route);
    if (!m || !jobs.JOB_IDS.includes(m[1])) return send(res, 404, { ok: false, code: 'NOT_FOUND' });
    const id = m[1];
    const body = await readBody(req);
    if (!body || typeof body !== 'object') return send(res, 400, { ok: false, code: 'BAD_REQUEST' });
    if (m[2] === 'on') {
      if (typeof body.on !== 'boolean') return send(res, 400, { ok: false, code: 'BAD_REQUEST' });
      const problem = change(s => { s.jobs[id].on = body.on; });
      if (problem) return refused(res, problem);
      log(body.on ? 'JOB_SWITCHED_ON' : 'JOB_SWITCHED_OFF', jobs.JOB_IDS.indexOf(id));
      return send(res, 200, { ok: true, screen: screen() });
    }
    const before = store.load().problem;
    if (before) return refused(res, before);
    const got = await pickFolder('Choose the folder for ' + tray.jobName(id));
    if (!got.ok) return send(res, 200, { ok: false, code: got.code, screen: screen() });
    if (!goodFolder(got.folder, platform)) {
      return send(res, 200, { ok: false, code: 'FOLDER_REFUSED', screen: screen() });
    }
    const problem = change(s => { s.jobs[id].folder = got.folder; });
    if (problem) return refused(res, problem);
    log('JOB_FOLDER_SET', jobs.JOB_IDS.indexOf(id));
    return send(res, 200, { ok: true, screen: screen() });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(e => { logFault(log, 'WINDOW_ERROR', e); try { send(res, 500, { ok: false, code: 'INTERNAL_ERROR' }); } catch { /* sent */ } });
  });

  function listen() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); port = server.address().port; resolve(port); });
    });
  }

  const url = screenId => `${base()}/${key}/#${tray.SCREEN_IDS.includes(screenId) ? screenId : 'jobs'}`;
  const close = () => new Promise(resolve => {
    server.close(() => resolve());
    if (server.closeAllConnections) server.closeAllConnections(); // Edge keeps its connection open
  });
  return { listen, url, close, port: () => port };
}

module.exports = { windowServer, goodFolder };
