'use strict';
// Adds the media this TriCaster was sent to the player picked in the Scheduler (rules and the one command: src/core/playlist.js). Off
// until he sets it up and the test passes. It runs beside the delivery pass, never inside it, so a TriCaster that is
// slow or off never holds up a copy. Only this machine is ever asked (127.0.0.1): the courier runs on the TriCaster.
// `playlist.json` in the courier's folder: his choices, the password as Windows' DPAPI protects it, and the clips
// already asked for in each session. Logs get codes and counts only.
const fs = require('fs'), path = require('path'), http = require('http'), crypto = require('crypto');
const rule = require('../core/playlist.js');
const settingsStore = require('./settings.js');
const pauseStore = require('./pause.js');
const copy = require('./copy.js');
const { powershell } = require('./keystore.js');

const FILE = 'playlist.json', REPORT = 'TriCaster playlist report.txt';
const HOST = '127.0.0.1', PORT = 80, TIMEOUT_MS = 4000, MAX_ANSWER = 4 * 1024 * 1024, MAX_FILE = 1024 * 1024;
// Looked at every minute; once a look has an answer that won't change by itself soon, the TriCaster is left alone this
// long, unless other clips are wanted.
const LOOK_MS = 60 * 1000, REST_MS = 5 * 60 * 1000;
const CONFIRM_TRIES = 4, CONFIRM_MS = 500;

const fault = code => Object.assign(new Error(code), { code });
const md5 = s => crypto.createHash('md5').update(s, 'utf8').digest('hex');

// No file yet, or a damaged one, is off. A file that can't be read right now throws, so it is never written over.
function loadConfig(dir) {
  let text;
  try { text = fs.readFileSync(path.join(dir, FILE), 'utf8'); } catch (e) { if (e && e.code === 'ENOENT') return rule.emptyConfig(); throw fault('STORE_FAILED'); }
  if (text.length > MAX_FILE) return rule.emptyConfig();
  try { return rule.checkConfig(JSON.parse(text)) || rule.emptyConfig(); } catch { return rule.emptyConfig(); }
}
function saveConfig(dir, config) {
  if (!rule.checkConfig(config)) throw fault('INTERNAL_ERROR');
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, FILE + '.tmp');
  fs.writeFileSync(tmp, JSON.stringify(config) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, path.join(dir, FILE));
}

function once({ port, method, at, headers, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: HOST, port, method, path: at, headers, agent: false }, res => {
      const parts = [];
      let size = 0;
      res.on('data', d => { size += d.length; if (size > MAX_ANSWER) { req.destroy(); reject(fault('NOT_UNDERSTOOD')); } else parts.push(d); });
      res.on('end', () => { clearTimeout(timer); resolve({ status: res.statusCode, challenge: String(res.headers['www-authenticate'] || ''), text: Buffer.concat(parts).toString('utf8') }); });
      res.on('error', () => { clearTimeout(timer); reject(fault('NOT_ANSWERING')); });
    });
    const timer = setTimeout(() => { req.destroy(); reject(fault('NOT_ANSWERING')); }, TIMEOUT_MS);
    req.on('error', () => { clearTimeout(timer); reject(fault('NOT_ANSWERING')); });
    req.end(body);
  });
}

// The answer to a 401: digest when it is offered (the guide recommends it), else basic. Never leaves this machine.
function authorise(challenge, { user, password }, method, at) {
  const d = /\bdigest\s+(.*)$/i.exec(challenge);
  if (d) {
    const part = k => { const m = new RegExp('(?:^|[\\s,])' + k + '=(?:"([^"]*)"|([^\\s,]+))', 'i').exec(d[1]); return m ? m[1] ?? m[2] : null; };
    const realm = part('realm'), nonce = part('nonce'), opaque = part('opaque'), qop = part('qop'), alg = part('algorithm');
    if (realm !== null && nonce !== null && (!alg || /^md5$/i.test(alg)) && (!qop || qop.split(',').some(q => q.trim().toLowerCase() === 'auth'))) {
      const ha1 = md5(`${user}:${realm}:${password}`), ha2 = md5(`${method}:${at}`), nc = '00000001', cnonce = crypto.randomBytes(8).toString('hex');
      const response = qop ? md5(`${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`) : md5(`${ha1}:${nonce}:${ha2}`);
      return `Digest username="${user}", realm="${realm}", nonce="${nonce}", uri="${at}", response="${response}"` +
        (alg ? ', algorithm=MD5' : '') + (opaque !== null ? `, opaque="${opaque}"` : '') + (qop ? `, qop=auth, nc=${nc}, cnonce="${cnonce}"` : '');
    }
  }
  if (/\bbasic\b/i.test(challenge)) return 'Basic ' + Buffer.from(`${user}:${password}`, 'utf8').toString('base64');
  throw fault('NOT_UNDERSTOOD');
}

function client({ port, login }) {
  async function ask(method, at, body = null) {
    const headers = body === null ? {} : { 'Content-Type': 'text/xml', 'Content-Length': Buffer.byteLength(body) };
    let r = await once({ port, method, at, headers, body });
    if (r.status === 401) r = await once({ port, method, at, headers: { ...headers, Authorization: authorise(r.challenge, login, method, at) }, body });
    if (r.status === 401 || r.status === 403) throw fault('PASSWORD');
    if (r.status < 200 || r.status > 299) throw fault('NOT_UNDERSTOOD');
    return r.text;
  }
  return {
    async session() {
      const live = (await ask('GET', '/v1/live')).replace(/<[^>]*>/g, '').trim().toUpperCase();
      if (live !== 'TRUE' && live !== 'FALSE') throw fault('NOT_UNDERSTOOD');
      if (live === 'FALSE') throw fault('NO_SESSION');
      const v = rule.readVersion(await ask('GET', '/version'));
      if (!v || !v.session) throw fault('NOT_UNDERSTOOD');
      return v;
    },
    // Throws unless that player is off program and preview, and not playing.
    async clear(player) {
      const t = rule.readTally(await ask('GET', '/v1/dictionary?key=tally'), player);
      if (t !== 'clear') throw fault({ on_air: 'ON_AIR', no_player: 'NO_PLAYER' }[t] || 'NOT_UNDERSTOOD');
      const playing = rule.isPlaying(await ask('GET', '/v1/dictionary?key=shortcut_states'), player);
      if (playing !== false) throw fault(playing ? 'ON_AIR' : 'NOT_UNDERSTOOD');
    },
    async count(file) {
      const got = rule.countClip(await ask('GET', '/v1/dictionary?key=ddr_playlist'), file);
      if (got === null) throw fault('NOT_UNDERSTOOD');
      return got;
    },
    add: (player, file, preset) => ask('POST', '/v1/shortcut', rule.addCommand(player, file, preset)),
    report: async () => (await ask('GET', '/v1/dictionary?key=ddr_playlist')) + '\n\n' + rule.openPresets(await ask('GET', '/v1/dictionary?key=shortcut_states')) + '\n',
  };
}

// lists() → the lists the pass last applied. run, port, wait: tests only.
function createPlaylist({ dir, log = () => {}, now = () => Date.now(), lists = () => [], run = powershell(process.env), port = PORT,
  wait = t => new Promise(r => setTimeout(r, t)), loadSettings = () => settingsStore.loadSettings(dir) }) {
  let status = null, told = null, chain = Promise.resolve(), login = null, changing = 0, rest = { until: 0, files: '' }, timer = null;
  const inTurn = fn => { const p = chain.then(fn); chain = p.then(() => {}, () => {}); return p; };
  const mine = () => { const { settings, problem } = loadSettings(); return !problem && settings && settings.machineType === 'tricaster' ? settings : null; };
  const connect = async config => {
    // Read through DPAPI once, then kept in memory. ('p' in front: DPAPI's answer is never empty, even for no password.)
    if (!login || login.from !== config.protected) {
      try { login = { from: config.protected, password: Buffer.from(await run('unprotect', config.protected), 'base64').toString('utf8').slice(1) }; } catch { login = null; throw fault('KEY_STORE_FAILED'); }
    }
    return client({ port, login: { user: config.user, password: login.password } });
  };
  const set = code => { status = code; if (code !== told) log('PLAYLIST_' + code); told = code; return code; };
  const paused = () => { try { return pauseStore.loadPause(dir, now()).untilMs !== null; } catch { return false; } };
  // Looked at again right before every command: a game may have come near, or he pressed Pause or Switch off.
  const holdAll = () => { if (changing || !mine()) throw fault('STOPPED'); if (rule.nearGame(lists(), now())) throw fault('NEAR_GAME'); if (paused()) throw fault('PAUSED'); };

  // The media that is on this machine, whole, in its job's folder: [{ player, file }].
  async function copied(settings) {
    const want = rule.wanted(lists(), settings, now()), out = [];
    for (const w of want) {
      try {
        const folder = settings.jobs[w.job].folder, file = folder && copy.inFolder(folder, w.savedName);
        if (!file || (await fs.promises.stat(file)).size !== w.size) continue;
        const h = await copy.knownHashes(file);   // the pass reads every listed file; this never reads one again
        if (h && h.md5 === w.md5) out.push({ player: w.player, file });
      } catch { /* not copied yet */ }
    }
    return { files: out, all: want.length };
  }

  // One file to its player. Answers true when it was added, 'MOVED' when it waits for him to take it out of its old player.
  async function addOne(tc, session, { player, file }) {
    let config = loadConfig(dir);
    const place = rule.placeOf(config, player), preset = config.presets[player];
    if (config.stopped.includes(player) || rule.isTried(config, session, place, file)) return false;
    // In the courier's own preset only what it put there itself counts: he may have copied the same file to his own.
    const seen = await tc.count(file), before = preset === null ? seen : 0;
    // Already in a player: never a second copy. Put there by the courier before he changed his pick, it waits; else it's his own.
    if (before && rule.triedElsewhere(config, session, player, file)) return 'MOVED';
    if (before) { saveConfig(dir, rule.markTried(config, session, 'own', file)); return false; }
    config = rule.markTried(config, session, place, file);
    await tc.clear(player);
    holdAll();
    // Written down first, so a stop or a lost answer never adds it twice.
    saveConfig(dir, config);
    let there = false;
    try {
      await tc.add(player, file, preset);
      for (let i = 0; i < CONFIRM_TRIES && !there; i++) { await wait(CONFIRM_MS); there = await tc.count(file) > (preset === null ? 0 : seen); }
    } catch { there = false; }
    if (!there) { saveConfig(dir, { ...config, stopped: config.stopped.concat(player) }); log('PLAYLIST_UNCONFIRMED'); }
    return there;
  }

  async function look() {
    const settings = mine();
    let config;
    try { config = loadConfig(dir); } catch { return settings ? set('STORE_FAILED') : null; }
    if (!settings || !config.on) return null;
    let moved = false, added = 0, wants = '';
    const rested = code => { rest = { until: now() + REST_MS, files: wants }; return set(code); };
    try {
      holdAll();
      const { files, all } = await copied(settings);
      if (!files.length) return set(all ? 'READY' : 'NO_CLIPS');
      wants = files.map(f => f.player + f.file).join('|');
      if (now() < rest.until && rest.files === wants) return status;
      const tc = await connect(config), { session } = await tc.session();
      const waits = {};   // player -> why nothing more goes to it in this look
      for (const f of files) {
        if (waits[f.player]) continue;
        try { const r = await addOne(tc, session, f); if (r === 'MOVED') moved = true; else if (r) added++; } catch (e) {
          if (!e || (e.code !== 'ON_AIR' && e.code !== 'NO_PLAYER')) throw e;
          waits[f.player] = e.code;
        }
      }
      const why = Object.values(waits);
      if (why.includes('ON_AIR')) return set('ON_AIR');
      return rested(why.length ? 'NO_PLAYER' : moved ? 'MOVED' : files.length < all ? 'READY' : 'ADDED');
    } catch (e) {
      if (e && e.code === 'STOPPED') return null;
      const code = rule.WORDS[e && e.code] ? e.code : 'INTERNAL_ERROR';
      return code === 'NEAR_GAME' || code === 'PAUSED' ? set(code) : rested(code);
    } finally { if (added) log('PLAYLIST_CLIPS', added); }
  }

  const screen = () => {
    if (!mine()) return null;
    try { const c = loadConfig(dir); return rule.playlistScreen('TriCaster', c, status, { leftOver: rule.leftOver(c, lists(), now()), report: fs.existsSync(path.join(dir, REPORT)) ? path.join(dir, REPORT) : null }); } catch { return { ...rule.playlistScreen('TriCaster', rule.emptyConfig(), null), status: rule.words('STORE_FAILED') }; }
  };
  // A change stops a look that is under way before its next command, and never leaves half a change behind.
  const change = fn => { changing++; return inTurn(fn).catch(e => answer(false, rule.WORDS[e && e.code] ? e.code : 'INTERNAL_ERROR')).finally(() => { changing--; }); };
  const answer = (ok, code, said) => ({ ok, code, words: said || rule.words(code), screen: screen() });

  // Save and test: only reads from the TriCaster. New choices leave it off until he switches it on.
  async function save({ user, password, presets }) {
    const old = loadConfig(dir), picked = presets || old.presets;
    if (!mine() || !rule.goodPresets(picked) || !rule.goodUser(user) || !(password === null ? old.protected !== null && old.user === user : rule.goodPassword(password))) return answer(false, 'BAD_INPUT');
    let kept = old.protected;
    if (password !== null) { try { kept = await run('protect', Buffer.from('p' + password, 'utf8').toString('base64')); } catch { return answer(false, 'KEY_STORE_FAILED'); } }
    const same = old.on && old.user === user && password === null && JSON.stringify(old.presets) === JSON.stringify(picked);
    let config = { ...old, presets: picked, on: false, tested: false, user, protected: kept, stopped: [] }, product = null, code = null;
    const lacks = [];
    try {
      const tc = await connect(config);
      product = await tc.session();
      // On air is fine: nothing is added now.
      for (const p of Object.keys(rule.PLAYERS)) { try { await tc.clear(p); } catch (e) { if (e.code === 'NO_PLAYER') lacks.push(rule.PLAYERS[p]); else if (e.code !== 'ON_AIR') throw e; } }
      // Kept in the courier's own folder for him to send: its layout isn't documented (issue #17). It has his clips' names and paths, so it is never logged.
      const text = await tc.report();
      try { fs.writeFileSync(path.join(dir, REPORT), text, { mode: 0o600 }); } catch { log('PLAYLIST_REPORT_FAILED'); }
      await tc.count('courier-test');
    } catch (e) { code = rule.WORDS[e && e.code] ? e.code : 'INTERNAL_ERROR'; }
    config = { ...config, tested: code === null, on: code === null && same };
    saveConfig(dir, config);
    status = null; told = null; rest = { until: 0, files: '' };
    log(code === null ? 'PLAYLIST_TEST_OK' : 'PLAYLIST_TEST_FAILED');
    return code === null ? answer(true, 'TESTED', `Connected to ${product.product}, session “${product.session}”. Nothing was added.` + (lacks.length ? ` It has no ${lacks.join(' or ')}.` : '') + (same ? '' : ' Switch it on when you’re ready.')) : answer(false, code);
  }
  async function turn(on) {
    const config = loadConfig(dir);
    if (on && (!mine() || !config.tested)) return answer(false, 'NOT_TESTED');
    saveConfig(dir, { ...config, on });
    status = null; told = null; rest = { until: 0, files: '' };
    log(on ? 'PLAYLIST_ON' : 'PLAYLIST_OFF');
    return answer(true, on ? 'READY' : 'OFF');
  }

  function start() { timer = setInterval(() => { inTurn(look).catch(() => log('PLAYLIST_INTERNAL_ERROR')); }, LOOK_MS); timer.unref(); }
  function stop() { clearInterval(timer); }

  return { start, stop, look: () => inTurn(look), save: v => change(() => save(v)), turn: on => change(() => turn(on)), screen };
}

module.exports = { createPlaylist, loadConfig, saveConfig, authorise, FILE, REST_MS };
