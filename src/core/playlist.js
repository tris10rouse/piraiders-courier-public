'use strict';
// Adding clips to a TriCaster's players (DDR 1, DDR 2, GFX 1, GFX 2): what to add, when it is safe, the one command, and his words.
// Pure: no network, no file system, no clock (src/machine/playlist.js has those).
//
// Which player: the Scheduler says, as a tag on the file (docs/contract/machine-list.md O7). With none, a video goes to
// DDR 1 and a picture to GFX 1.
//
// The TriCaster takes commands over HTTP (Vizrt's Automation, Integration & Control guide, 8.3). The command here,
// <player>_add_to_playlist, is in the TriCaster's own shortcuts_cfg.xml (ddr1 to ddr4, gfx1, gfx2), not in that guide: `select` false "prevents the
// normal selection and potential play head change", no `index` means the end of the playlist. It is the only command
// this courier has: nothing here can play, switch, select, move or remove anything.
//
// A clip put at the end of a playlist that is playing through would play next, so nothing is added from half an hour
// before a game on this machine's list until it ends, nor while that player is on program or preview or playing.
const jobs = require('./jobs.js');

const CONFIG_VERSION = 1;
const PLAYERS = Object.freeze({ ddr1: 'DDR 1', ddr2: 'DDR 2', gfx1: 'GFX 1', gfx2: 'GFX 2' });
const isPlayer = v => typeof v === 'string' && Object.prototype.hasOwnProperty.call(PLAYERS, v);
const JOBS = Object.freeze(['hype_videos', 'game_night_stills']);
const BEFORE_GAME_MS = 30 * 60 * 1000;
const AHEAD_MS = 24 * 3600e3;          // clips for games that start within a day, not the whole week's
const MAX_SESSIONS = 10, MAX_TRIED = 500;

const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const line = (v, max) => typeof v === 'string' && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const goodUser = v => line(v, 64) && v.length >= 1 && !/[:"\\]/.test(v);
const goodPassword = v => line(v, 128);

const emptyConfig = () => ({ configVersion: CONFIG_VERSION, on: false, tested: false, user: null, protected: null, stopped: [], sessions: [] });
function checkConfig(v) {
  if (!isPlain(v) || Object.keys(v).sort().join() !== Object.keys(emptyConfig()).sort().join() || v.configVersion !== CONFIG_VERSION) return null;
  if (typeof v.on !== 'boolean' || typeof v.tested !== 'boolean') return null;
  if (!Array.isArray(v.stopped) || !v.stopped.every(isPlayer) || new Set(v.stopped).size !== v.stopped.length) return null;
  if (!(v.user === null || goodUser(v.user))) return null;
  if (!(v.protected === null || (typeof v.protected === 'string' && v.protected.length <= 4096 && /^[A-Za-z0-9+/]+={0,2}$/.test(v.protected)))) return null;
  if (v.on && (!v.tested || v.user === null || v.protected === null)) return null;
  if (!Array.isArray(v.sessions) || v.sessions.length > MAX_SESSIONS || !v.sessions.every(s => isPlain(s) && line(s.name, 300) &&
    Array.isArray(s.tried) && s.tried.length <= MAX_TRIED && s.tried.every(p => line(p, 720)))) return null;
  return v;
}

const triedIn = (config, session) => (config.sessions.find(s => s.name === session) || { tried: [] }).tried;
// A clip is asked for once per player in each TriCaster session, so one he takes out never comes back by itself.
const triedKey = (player, file) => player + '|' + file.toLowerCase();
// 'own': a file he put in a player himself, so the courier leaves it alone for the whole session, whatever is picked.
const isTried = (config, session, player, file) => [player, 'own'].some(p => triedIn(config, session).includes(triedKey(p, file)));
const triedElsewhere = (config, session, player, file) => Object.keys(PLAYERS).some(p => p !== player && isTried(config, session, p, file));
function markTried(config, session, player, file) {
  const mine = { name: session, tried: triedIn(config, session).concat(triedKey(player, file)).slice(-MAX_TRIED) };
  return { ...config, sessions: [mine, ...config.sessions.filter(s => s.name !== session)].slice(0, MAX_SESSIONS) };
}

const ms = iso => Date.parse(iso);
// A game on one of these lists is on, or starts within half an hour.
const nearGame = (docs, nowMs) => docs.some(d => d.windows.some(w => ms(w.start) - BEFORE_GAME_MS <= nowMs && nowMs < ms(w.end)));

const playerOf = e => (Array.isArray(e.tags) && e.tags.find(isPlayer)) || (e.kind === 'video' ? 'ddr1' : 'gfx1');
// The videos and pictures for games that start within a day, in the lists' order: [{ job, player, savedName, size, md5 }],
// one per saved name in a job's folder and player.
function wanted(docs, settings, nowMs) {
  const out = [], seen = new Set();
  for (const d of docs) {
    const soon = new Set(d.windows.filter(w => ms(w.end) > nowMs && ms(w.start) - nowMs <= AHEAD_MS).map(w => w.eventKey));
    for (const e of d.files) {
      const job = jobs.jobFor(e, settings);
      if (!JOBS.includes(job) || !e.eventKeys.some(k => soon.has(k))) continue;
      const name = jobs.savedName(e), player = playerOf(e), key = [job, player, String(name).toLowerCase()].join('|');
      if (!name || seen.has(key)) continue;
      seen.add(key);
      out.push({ job, player, savedName: name, size: e.size, md5: e.md5 });
    }
  }
  return out;
}

const xml = s => s.replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const unxml = s => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, c) => {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' }[c.toLowerCase()];
  if (named) return named;
  const n = /^#x/i.test(c) ? parseInt(c.slice(2), 16) : Number(c.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
});

function addCommand(player, file) {
  if (!isPlayer(player) || !line(file, 700) || !file) throw new Error('bad clip');
  return `<shortcut name="${player}_add_to_playlist"><entry key="filename" value="${xml(file)}"/><entry key="current" value="true"/><entry key="select" value="false"/></shortcut>`;
}

// ---- the TriCaster's answers ----

const tagText = (text, tag) => { const m = new RegExp('<' + tag + '>([^<]*)</' + tag + '>').exec(text); return m ? unxml(m[1]).trim() : null; };
// GET /version → { product, session }, or null when it isn't a TriCaster's answer.
function readVersion(text) {
  const product = tagText(text, 'product_name') || tagText(text, 'product_model'), session = tagText(text, 'session_name');
  return product && /<product_information/.test(text) && line(product, 100) && (session === null || line(session, 300)) ? { product, session } : null;
}
// GET /v1/dictionary?key=tally → 'clear', 'on_air' (on program or preview), 'no_player', or null when it can't be read.
function readTally(text, player) {
  if (!/<tally[\s>]/.test(text)) return null;
  const mine = (text.match(/<column\b[^>]*>/g) || []).filter(c => new RegExp('\\bname="' + player + '(_[a-z])?"', 'i').test(c));
  if (!mine.length) return 'no_player';
  const flags = mine.flatMap(c => ['on_pgm', 'on_prev'].map(k => (new RegExp('\\b' + k + '="(true|false)"', 'i').exec(c) || [])[1]));
  if (flags.some(f => !f)) return null;
  return flags.some(f => f.toLowerCase() === 'true') ? 'on_air' : 'clear';
}
// GET /v1/dictionary?key=shortcut_states → true when it says that player is playing. It may not list players at all, so only
// a plain yes counts (program and preview are the tally's); null when it isn't that answer.
function isPlaying(text, player) {
  if (!/<shortcut_states[\s/>]/.test(text)) return null;
  const mine = (text.match(/<shortcut_state\b[^>]*>/g) || []).filter(s => new RegExp('\\bname="' + player + '(_[a-z])?_play"', 'i').test(s));
  return mine.some(s => /\bvalue="(true|1)"/i.test(s));
}
// GET /v1/dictionary?key=ddr_playlist: its layout isn't documented, so this counts the whole values that are the
// clip's path or its file name, in any player. (Not its name alone: a playlist or another file may be called that.) null when it doesn't look like a playlist at all.
function countClip(text, file) {
  if (!/^\s*(<\?xml[^>]*>\s*)?</.test(text) || !/<[^>]*(ddr|gfx|playlist)/i.test(text) || /<html/i.test(text)) return null;
  const name = file.split(/[\\/]/).pop().toLowerCase();
  const values = [...text.matchAll(/"([^"]*)"|'([^']*)'|>([^<>]+)</g)].map(m => unxml(m[1] ?? m[2] ?? m[3]).trim().toLowerCase());
  return values.filter(v => v.split(/[\\/]/).pop() === name).length;
}

// ---- his words ----

const WORDS = Object.freeze({
  OFF: 'Off. Media is copied, and you add it to the players yourself.',
  READY: 'On. Media for the next game is added once it is copied.',
  NO_CLIPS: 'On. Nothing to add for a game in the next day.',
  ADDED: 'On. The media for the next game is in its players, or was already added once.',
  NEAR_GAME: 'On. A game is on or starts within half an hour, so nothing is added until it ends.',
  ON_AIR: 'On. A player is on program or preview or playing, so its media waits until it isn’t.',
  MOVED: 'On. A file whose player was changed is still in its old player. Take it out there, and the courier adds it to the new one.',
  STORE_FAILED: 'The courier couldn’t read its own settings file for this, so nothing was added or changed. It tries again by itself.',
  PAUSED: 'On, but deliveries are paused, so nothing is added.',
  NOT_ANSWERING: 'The TriCaster isn’t answering, so nothing is added. The courier tries again by itself.',
  NO_SESSION: 'No TriCaster session is open, so there is nowhere to add to yet.',
  PASSWORD: 'The TriCaster didn’t accept that user name and password.',
  NO_PLAYER: 'This TriCaster doesn’t have one of the players picked in the Scheduler. Pick another there.',
  NOT_UNDERSTOOD: 'The TriCaster’s answer wasn’t one the courier understands, so nothing is added.',
  UNCONFIRMED: 'The courier added a file but couldn’t see it there afterwards, so it stopped adding to that player. Add that file yourself if it isn’t there, then press Save and test to carry on.',
  KEY_STORE_FAILED: 'Windows couldn’t keep or read the password on this machine. Try again in a moment.',
  BAD_INPUT: 'Type the TriCaster’s user name and password.',
  NOT_TESTED: 'Press Save and test first.',
  INTERNAL_ERROR: 'That didn’t work, so nothing was added. Try again in a moment.',
});
const words = code => WORDS[code] || WORDS.INTERNAL_ERROR;

function playlistScreen(machine, config, code) {
  return { machine, on: config.on, tested: config.tested, user: config.user || 'admin', hasPassword: config.protected !== null,
    status: words(config.on ? code || 'READY' : 'OFF'),
    stopped: config.on && config.stopped.length ? config.stopped.map(p => PLAYERS[p]).join(', ') + ': ' + words('UNCONFIRMED') : null };
}

module.exports = { CONFIG_VERSION, PLAYERS, playerOf, BEFORE_GAME_MS, AHEAD_MS, emptyConfig, checkConfig, goodUser, goodPassword, isTried, triedElsewhere, markTried,
  nearGame, wanted, addCommand, readVersion, readTally, isPlaying, countClip, words, WORDS, playlistScreen };
