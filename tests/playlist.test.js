'use strict';
// Media added to a TriCaster's players (src/core/playlist.js, src/machine/playlist.js), against a made-up
// TriCaster on this machine that does digest sign-in and keeps a playlist. A real one is checked by hand (issue #17).
// Everything here is made up.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto');
const jobs = require('../src/core/jobs.js');
const rule = require('../src/core/playlist.js');
const settings = require('../src/machine/settings.js');
const copy = require('../src/machine/copy.js');
const pause = require('../src/machine/pause.js');
const { createPlaylist, loadConfig, FILE, REST_MS } = require('../src/machine/playlist.js');
const { startUi } = require('../src/app/ui.js');
const logfmt = require('../src/app/log.js');

const md5 = s => crypto.createHash('md5').update(s).digest('hex');
const GAME = Date.parse('2026-11-06T19:00:00-06:00'), HOUR = 3600e3, NOW = GAME - 5 * HOUR;
const PASSWORD = 'made-up & secret';

// ---- a made-up TriCaster ----

function tricaster({ auth = 'digest' } = {}) {
  const t = { players: ['input1', 'ddr1', 'ddr2', 'ddr2_a', 'ddr2_b', 'gfx1', 'gfx1_a', 'gfx2'], live: 'TRUE', session: 'Friday', playlist: [], presets: {}, showAll: true, onAir: '', playing: false, seen: [], commands: [], accept: true, silent: false, answers: {}, dropAdds: false };
  const row = n => `<column name="${n}" index="1" on_pgm="${t.onAir === n}" on_prev="${t.onAir === n + ':preview'}"/>`;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      if (t.silent) return;
      const h = req.headers.authorization || '';
      let ok = auth === 'none';
      if (auth === 'basic') ok = h === 'Basic ' + Buffer.from('admin:' + PASSWORD).toString('base64');
      if (auth === 'digest' && h.startsWith('Digest ')) {
        const p = k => (new RegExp('[ ,]' + k + '="?([^",]*)').exec(h) || [])[1];
        ok = p('uri') === req.url && p('response') === md5([md5(`admin:TC:${PASSWORD}`), 'n1', p('nc'), p('cnonce'), 'auth', md5(`${req.method}:${req.url}`)].join(':'));
      }
      if (!ok) { res.writeHead(401, { 'WWW-Authenticate': auth === 'basic' ? 'Basic realm="TC"' : 'Digest realm="TC", nonce="n1", qop="auth", algorithm=MD5' }); return res.end(); }
      t.seen.push(req.method + ' ' + req.url);
      if (t.answers[req.url] !== undefined) return res.end(t.answers[req.url]);
      if (req.url === '/v1/live') return res.end(t.live);
      if (req.url === '/version') return res.end(`<product_information><product_name>Made-up TriCaster</product_name><session_name>${t.session}</session_name></product_information>`);
      if (req.url === '/v1/dictionary?key=tally') return res.end('<tally>' + t.players.map(row).join('') + '</tally>');
      if (req.url === '/v1/dictionary?key=shortcut_states') return res.end(`<shortcut_states><shortcut_state name="ddr2_play" value="${t.playing}" type="" sender=""/></shortcut_states>`);
      if (req.url === '/v1/dictionary?key=ddr_playlist') return res.end('<ddr_playlist>' + t.playlist.concat(t.showAll ? Object.values(t.presets).flat() : []).map(p => `<clip path="${p}"/>`).join('') + '</ddr_playlist>');
      if (req.method === 'POST' && req.url === '/v1/shortcut') {
        t.commands.push(body);
        if (t.dropAdds) return req.destroy();
        const to = /key="playlists" value="(\d+)"/.exec(body), at = to ? (t.presets[to[1]] = t.presets[to[1]] || []) : t.playlist;
        if (t.accept) at.push(/key="filename" value="([^"]*)"/.exec(body)[1]);
        return res.end();
      }
      res.writeHead(404); res.end();
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    t.port = server.address().port;
    t.close = () => { server.closeAllConnections(); return new Promise(r => server.close(r)); };
    resolve(t);
  }));
}

const clip = (folder, name, text, eventKeys = ['EV0001'], o = {}) => {
  if (text !== null) fs.writeFileSync(path.join(folder, name), text);
  return { kind: 'video', tags: ['ddr2'], button: null, suggestedFileName: name, teamCode: null, size: Buffer.byteLength(text || 'x'), md5: md5(text || 'x'), eventKeys, ...o };
};

async function world(t, { type = 'tricaster', port } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'courier-playlist-')), dir = path.join(base, 'courier'), folder = path.join(base, 'Videos');
  fs.mkdirSync(folder, { recursive: true });
  const s = jobs.defaultSettings(type);
  s.jobs.hype_videos.folder = folder;
  settings.saveSettings(dir, s);
  const w = { dir, folder, now: NOW, lines: [], runs: [], port: port || t.port };
  w.doc = { windows: [{ eventKey: 'EV0001', start: new Date(GAME).toISOString(), end: new Date(GAME + 3 * HOUR).toISOString() }], files: [clip(folder, 'Opening & hype.mp4', 'one')] };
  w.known = async () => { for (const n of fs.readdirSync(folder)) await copy.hashes(path.join(folder, n)); };
  await w.known();
  w.opts = { dir, log: (c, ...n) => w.lines.push(logfmt.format(0, c, n)), now: () => w.now, lists: () => [w.doc], port: w.port, wait: async () => {},
    // DPAPI's stand-in: reversed, so the saved file never holds the password as typed.
    run: async (mode, b) => { w.runs.push(mode); return Buffer.from(Buffer.from(b, 'base64').reverse()).toString('base64'); } };
  w.p = createPlaylist(w.opts);
  w.ready = async () => { const r = await w.p.save({ user: 'admin', password: PASSWORD }); assert.equal(r.ok, true, r.words); await w.p.turn(true); };
  return w;
}

test('playlist: off until it is set up, tested and switched on; the test only reads', async () => {
  const t = await tricaster(), w = await world(t);
  assert.equal(await w.p.look(), null);
  assert.deepEqual([w.p.screen().on, w.p.screen().tested], [false, false]);
  assert.equal((await w.p.turn(true)).code, 'NOT_TESTED');
  const r = await w.p.save({ user: 'admin', password: PASSWORD });
  assert.deepEqual([r.ok, r.words], [true, 'Connected to Made-up TriCaster, session “Friday”. Nothing was added. Switch it on when you’re ready.']);
  assert.equal(await w.p.look(), null, 'still off');
  assert.ok(t.seen.every(x => x.startsWith('GET ')));
  assert.deepEqual(t.commands, []);
  await t.close();
});

test('playlist: a copied clip is added once, at the end, by the one command, and a clip he takes out stays out', async () => {
  const t = await tricaster(), w = await world(t);
  t.playlist.push('D:\\Mine\\Intro.mov');
  await w.ready();
  assert.equal(await w.p.look(), 'ADDED');
  const file = path.join(w.folder, 'Opening & hype.mp4');
  assert.deepEqual(t.commands, [rule.addCommand('ddr2', file)]);
  assert.match(t.commands[0], /^<shortcut name="ddr2_add_to_playlist"><entry key="filename" value="[^"]*Opening &#38; hype\.mp4"\/><entry key="current" value="true"\/><entry key="select" value="false"\/><\/shortcut>$/);
  assert.equal(t.playlist.length, 2);
  // Taken out: not added again, also after a restart. Another session's playlist gets it once.
  t.playlist.length = 0;
  w.now += REST_MS;
  assert.equal(await w.p.look(), 'ADDED');
  w.p = createPlaylist(w.opts);
  assert.equal(await w.p.look(), 'ADDED');
  assert.equal(t.commands.length, 1);
  t.session = 'Saturday'; w.now += REST_MS;
  await w.p.look();
  assert.equal(t.commands.length, 2);
  assert.deepEqual([...new Set(t.seen.filter(x => !x.startsWith('GET ')))], ['POST /v1/shortcut']);
  assert.ok(w.lines.every(l => logfmt.LINE.test(l)));
  await t.close();
});

test('playlist: a clip he already added is left alone; one not copied yet, wrong, or for a later game waits', async () => {
  const t = await tricaster(), w = await world(t);
  t.playlist.push('E:\\Elsewhere\\Opening &#38; hype.mp4');
  w.doc.windows.push({ eventKey: 'EV0002', start: new Date(GAME + 72 * HOUR).toISOString(), end: new Date(GAME + 75 * HOUR).toISOString() });
  w.doc.files.push(clip(w.folder, 'Not here.mp4', null), clip(w.folder, 'Later.mp4', 'later', ['EV0002']),
    clip(w.folder, 'Old.mp4', 'old', ['EV0001'], { md5: md5('new') }));
  await w.known();
  await w.ready();
  assert.equal(await w.p.look(), 'READY');
  assert.deepEqual(t.commands, []);
  fs.writeFileSync(path.join(w.folder, 'Not here.mp4'), 'x');
  await w.known();
  await w.p.look();
  assert.deepEqual(t.commands, [rule.addCommand('ddr2', path.join(w.folder, 'Not here.mp4'))]);
  await t.close();
});

test('playlist: nothing is asked or added around a game or while paused, nor added while the player is on air or playing', async () => {
  const t = await tricaster(), w = await world(t);
  await w.ready();
  const asked = t.seen.length;
  for (const at of [GAME - 30 * 60e3, GAME, GAME + 3 * HOUR - 1]) { w.now = at; assert.equal(await w.p.look(), 'NEAR_GAME'); }
  w.now = NOW;
  pause.savePause(w.dir, pause.nextResume(NOW));
  assert.equal(await w.p.look(), 'PAUSED');
  assert.equal(t.seen.length, asked, 'the TriCaster is not even asked');
  pause.clearPause(w.dir);
  for (const on of ['ddr2', 'ddr2_a', 'ddr2_b:preview']) { t.onAir = on; assert.equal(await w.p.look(), 'ON_AIR'); }
  t.onAir = 'ddr1'; t.playing = true;
  assert.equal(await w.p.look(), 'ON_AIR');
  assert.deepEqual(t.commands, []);
  t.playing = false;
  assert.equal(await w.p.look(), 'ADDED', 'another player on air does not matter');
  await t.close();
});

test('playlist: a game that comes near between two clips stops the second one', async () => {
  const t = await tricaster(), w = await world(t);
  w.doc.files.push(clip(w.folder, 'Second.mp4', 'two'));
  await w.known();
  await w.ready();
  w.opts.wait = async () => { w.now = GAME - 10 * 60e3; };
  w.p = createPlaylist(w.opts);
  assert.equal(await w.p.look(), 'NEAR_GAME');
  assert.equal(t.commands.length, 1);
  await t.close();
});

test('playlist: answers it does not understand, no session, no such player: nothing is added', async () => {
  const t = await tricaster(), w = await world(t);
  await w.ready();
  const bad = [['/v1/live', 'maybe', 'NOT_UNDERSTOOD'], ['/v1/live', 'FALSE', 'NO_SESSION'], ['/version', '<html>hi</html>', 'NOT_UNDERSTOOD'],
    ['/v1/dictionary?key=tally', '<tally><column name="ddr2" on_pgm="perhaps"/></tally>', 'NOT_UNDERSTOOD'], ['/v1/dictionary?key=tally', '<tally><column name="ddr1" on_pgm="false" on_prev="false"/></tally>', 'NO_PLAYER'],
    ['/v1/dictionary?key=ddr_playlist', '', 'NOT_UNDERSTOOD'], ['/v1/dictionary?key=shortcut_states', 'x', 'NOT_UNDERSTOOD']];
  for (const [url, text, code] of bad) { t.answers = { [url]: text }; w.now += REST_MS; assert.equal(await w.p.look(), code, url + text); }
  assert.deepEqual(t.commands, []);
  await t.close();
});

test('playlist: a file it cannot see afterwards, or a lost answer, stops that player only; the file is never sent twice', async () => {
  for (const how of ['accept', 'dropAdds']) {
    const t = await tricaster(), w = await world(t);
    w.doc.files.push(clip(w.folder, 'Second.mp4', 'two'), clip(w.folder, 'Ad.png', 'ad', ['EV0001'], { kind: 'picture', tags: ['still', 'gfx2'] }));
    settings.saveSettings(w.dir, (s => { s.jobs.game_night_stills.folder = w.folder; return s; })(settings.loadSettings(w.dir).settings));
    await w.known();
    await w.ready();
    t[how] = how === 'dropAdds';
    await w.p.look();
    w.now += REST_MS; await w.p.look();
    assert.deepEqual(t.commands.map(c => c.slice(16, 20)), ['ddr2', 'gfx2']);
    assert.match(w.p.screen().stopped, /^DDR 2, GFX 2: The courier added a file but couldn’t see it/);
    t.accept = true; t.dropAdds = false;
    await w.ready();
    assert.equal(await w.p.look(), 'ADDED');
    assert.deepEqual([t.commands.length, /Second/.test(t.commands[2]), w.p.screen().stopped], [3, true, null]);
    await t.close();
  }
});

test('playlist: each file goes to its player: the one picked in the Scheduler, else DDR 1 for a video and GFX 1 for a picture', async () => {
  const t = await tricaster(), w = await world(t), stills = path.join(w.folder, '..', 'Stills');
  fs.mkdirSync(stills);
  settings.saveSettings(w.dir, (s => { s.jobs.game_night_stills.folder = stills; return s; })(settings.loadSettings(w.dir).settings));
  const pic = (name, tags) => clip(stills, name, name, ['EV0001'], { kind: 'picture', tags });
  w.doc.files = [clip(w.folder, 'A.mp4', 'a', ['EV0001'], { tags: [] }), clip(w.folder, 'B.mp4', 'b', ['EV0001'], { tags: ['gfx1'] }), pic('C.png', ['still']), pic('D.png', ['still', 'gfx2']), pic('E.png', ['still', 'ddr2'])];
  await w.known();
  for (const f of fs.readdirSync(stills)) await copy.hashes(path.join(stills, f));
  await w.ready();
  t.onAir = 'gfx1_a';
  assert.equal(await w.p.look(), 'ON_AIR');
  const sent = () => t.commands.map(c => [/name="([a-z]+\d)_add/.exec(c)[1], /([A-Z])\.(mp4|png)/.exec(c)[1]].join());
  assert.deepEqual(sent(), ['ddr1,A', 'gfx2,D', 'ddr2,E'], 'only the player on air waits');
  t.onAir = '';
  assert.equal(await w.p.look(), 'ADDED');
  assert.deepEqual(sent().slice(3), ['gfx1,B', 'gfx1,C']);
  // Another player picked later: never a second copy; it goes there once he takes the old one out.
  w.doc.files[0].tags = ['ddr2'];
  assert.equal(await w.p.look(), 'MOVED');
  assert.equal(sent().length, 5);
  t.playlist = t.playlist.filter(p => !p.endsWith('A.mp4')); w.now += REST_MS;
  assert.equal(await w.p.look(), 'ADDED');
  assert.deepEqual(sent().slice(5), ['ddr2,A']);
  // One he put in himself stays his, whatever player is picked.
  w.doc.files.push(clip(w.folder, 'Own.mp4', 'own', ['EV0001'], { tags: ['ddr1'] })); t.playlist.push(path.join(w.folder, 'Own.mp4')); await w.known();
  await w.p.look();
  w.doc.files[5].tags = ['ddr2'];
  assert.equal(await w.p.look(), 'ADDED');
  assert.equal(sent().length, 6);
  // A TriCaster without GFX 2: the test says so and the others still work.
  t.players = t.players.filter(p => p !== 'gfx2');
  const r = await w.p.save({ user: 'admin', password: PASSWORD });
  assert.equal(r.words, 'Connected to Made-up TriCaster, session “Friday”. Nothing was added. It has no GFX 2. Switch it on when you’re ready.');
  await t.close();
});

test('playlist: a TriCaster that is off, or a wrong password, is said and tried again later, not at once', async () => {
  const t = await tricaster(), w = await world(t);
  await w.ready();
  const wrong = await w.p.save({ user: 'admin', password: 'no' });
  assert.deepEqual([wrong.ok, wrong.code, w.p.screen().on, w.p.screen().tested], [false, 'PASSWORD', false, false]);
  await w.ready();
  await t.close();
  assert.equal(await w.p.look(), 'NOT_ANSWERING');
  const again = await tricaster();
  w.opts.port = again.port;
  w.p = createPlaylist(w.opts);
  assert.equal(await w.p.look(), 'ADDED');
  const n = again.seen.length;
  w.now += 60e3; await w.p.look();
  assert.equal(again.seen.length, n, 'left alone for a while once nothing is waiting');
  await again.close();
});

test('playlist: basic sign-in and none work too; the password is kept protected and never shown', async () => {
  for (const auth of ['basic', 'none']) {
    const t = await tricaster({ auth }), w = await world(t);
    await w.ready();
    assert.equal(await w.p.look(), 'ADDED');
    const text = fs.readFileSync(path.join(w.dir, FILE), 'utf8') + JSON.stringify(w.p.screen()) + w.lines.join();
    for (const s of [PASSWORD, Buffer.from(PASSWORD).toString('base64'), Buffer.from('p' + PASSWORD).toString('base64')]) assert.ok(!text.includes(s));
    assert.equal(w.runs.filter(r => r === 'unprotect').length, 1, 'read once');
    // Same choices again, the saved password kept: it stays on.
    const r = await w.p.save({ user: 'admin', password: null });
    assert.deepEqual([r.ok, r.screen.on], [true, true]);
    assert.equal((await w.p.save({ user: 'other', password: null })).code, 'BAD_INPUT', 'a saved password is not used for another user');
    assert.equal((await w.p.save({ user: 'ad:min', password: 'x' })).code, 'BAD_INPUT');
    await t.close();
  }
});

test('playlist: Switch off stops a look under way; a playlist called like the file is not the file', async () => {
  const t = await tricaster(), w = await world(t);
  t.playlist.push('Opening &#38; hype');
  w.doc.files.push(clip(w.folder, 'Second.mp4', 'two'), clip(w.folder, 'Third.mp4', 'three'));
  await w.known();
  await w.ready();
  let off = null;
  w.opts.wait = async () => { off = off || w.p.turn(false); };
  w.p = createPlaylist(w.opts);
  assert.equal(await w.p.look(), null);
  assert.equal((await off).ok, true);
  assert.deepEqual([t.commands.length, loadConfig(w.dir).on], [1, false]);
  await t.close();
});

test('playlist: its file that cannot be read for a moment is never written over', async () => {
  const t = await tricaster(), w = await world(t), file = path.join(w.dir, FILE), read = fs.readFileSync;
  await w.ready(); await w.p.look();
  const before = read(file, 'utf8');
  t.playlist.length = 0; w.now += REST_MS;
  fs.readFileSync = (p, ...a) => { if (p === file) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return read(p, ...a); };
  try {
    assert.equal(await w.p.look(), 'STORE_FAILED');
    assert.equal((await w.p.turn(false)).code, 'STORE_FAILED');
    assert.equal((await w.p.save({ user: 'admin', password: 'x' })).code, 'STORE_FAILED');
    assert.match(w.p.screen().status, /^The courier couldn’t read/);
  } finally { fs.readFileSync = read; }
  assert.equal(read(file, 'utf8'), before);
  assert.equal(await w.p.look(), 'ADDED');
  assert.equal(t.commands.length, 1);
  await t.close();
});

test('playlist: with a preset of its own, clips go there only, also when he has the same file in his; one the TriCaster does not report stops it', async () => {
  const t = await tricaster(), w = await world(t), presets = { ...rule.noPresets(), ddr2: 7 };
  const file = path.join(w.folder, 'Opening & hype.mp4');
  t.playlist.push(file);
  for (const bad of [{ ddr2: 7 }, { ...presets, ddr1: 0 }, { ...presets, ddr1: 100 }, { ...presets, ddr1: '3' }, { ...presets, ddr1: 1.5 }]) assert.equal((await w.p.save({ user: 'admin', password: PASSWORD, presets: bad })).code, 'BAD_INPUT');
  assert.equal((await w.p.save({ user: 'admin', password: PASSWORD, presets })).ok, true);
  await w.p.turn(true);
  assert.equal(await w.p.look(), 'ADDED');
  assert.match(t.commands[0], /<entry key="playlists" value="7"\/><entry key="select" value="false"\/>/);
  assert.doesNotMatch(t.commands[0], /"current"/);
  assert.deepEqual([t.playlist.length, t.presets[7].length], [1, 1]);
  w.now += REST_MS; await w.p.look();
  assert.equal(t.commands.length, 1, 'once');
  // Another number needs another test before it is on again; the new preset gets the clip.
  const moved = await w.p.save({ user: 'admin', password: null, presets: { ...presets, ddr2: 8 } });
  assert.deepEqual([moved.ok, moved.screen.on, moved.screen.presets[1].preset], [true, false, 8]);
  t.showAll = false; await w.p.turn(true); await w.p.look();
  assert.match(w.p.screen().stopped, /^DDR 2: .*may only report the preset that is open/);
  await t.close();
});

test('playlist: a clip the courier put in its preset is not taken for his when another player is picked', async () => {
  const t = await tricaster(), w = await world(t);
  await w.p.save({ user: 'admin', password: PASSWORD, presets: { ...rule.noPresets(), ddr2: 7 } }); await w.p.turn(true);
  await w.p.look();
  w.doc.files[0].tags = ['ddr1'];
  assert.equal(await w.p.look(), 'MOVED');
  t.presets[7].length = 0; w.now += REST_MS;
  assert.equal(await w.p.look(), 'ADDED');
  assert.deepEqual([t.commands.length, t.playlist.length], [2, 1]);
  await t.close();
});

test('playlist: names what it added that no game still to come uses, and keeps the TriCaster’s report for him', async () => {
  const t = await tricaster(), w = await world(t);
  t.answers['/v1/dictionary?key=ddr_playlist'] = '<odd>its own layout</odd>';
  t.answers['/v1/dictionary?key=shortcut_states'] = '<shortcut_states><shortcut_state name="ddr1_select_preset" value="2"/><shortcut_state name="other" value="private"/></shortcut_states>';
  assert.equal((await w.p.save({ user: 'admin', password: PASSWORD })).code, 'NOT_UNDERSTOOD');
  const text = fs.readFileSync(w.p.screen().report, 'utf8');
  assert.match(text, /its own layout[\s\S]*ddr1_select_preset" value="2"/); assert.doesNotMatch(text, /private/);
  t.answers = {}; await w.ready(); await w.p.look();
  assert.equal(w.p.screen().leftOver, null);
  w.doc.windows.push({ eventKey: 'EV0002', start: new Date(GAME + 900 * HOUR).toISOString(), end: new Date(GAME + 903 * HOUR).toISOString() });
  w.doc.files[0].eventKeys.push('EV0002'); w.now = GAME + 4 * HOUR;
  assert.equal(w.p.screen().leftOver, null, 'a game later in the season uses it');
  w.doc.files[0].eventKeys.pop();
  assert.match(w.p.screen().leftOver, /opening & hype\.mp4 \(DDR 2\)\.$/);
  await t.close();
});

test('playlist: settings saved before presets are kept', async () => {
  const t = await tricaster(), w = await world(t);
  await w.ready();
  const f = path.join(w.dir, FILE), v = JSON.parse(fs.readFileSync(f, 'utf8')); delete v.presets; v.configVersion = 1;
  fs.writeFileSync(f, JSON.stringify(v));
  assert.deepEqual([loadConfig(w.dir).on, loadConfig(w.dir).presets], [true, rule.noPresets()]);
  assert.equal(await w.p.look(), 'ADDED');
  await t.close();
});

test('playlist: only a TriCaster has it, and a damaged file means off', async () => {
  const t = await tricaster();
  for (const type of ['replay', 'arena_laptop']) {
    const w = await world(t, { type });
    assert.equal(w.p.screen(), null);
    assert.equal((await w.p.save({ user: 'admin', password: 'x' })).ok, false);
    assert.equal(await w.p.look(), null);
  }
  const w = await world(t);
  await w.ready();
  fs.writeFileSync(path.join(w.dir, FILE), '{"on":true}');
  assert.equal(loadConfig(w.dir).on, false);
  assert.equal(await w.p.look(), null);
  assert.deepEqual(t.commands, []);
  await t.close();
});

test('playlist: the only command in the courier is the one that adds', () => {
  const src = ['core', 'machine'].map(d => fs.readFileSync(path.join(__dirname, '..', 'src', d, 'playlist.js'), 'utf8')).join('\n').replace(/^\s*\/\/.*$/gm, '');
  assert.deepEqual([...src.matchAll(/<shortcut name="([^"]*)"/g)].map(m => m[1]), ['${player}_add_to_playlist']);
  assert.equal((src.match(/'POST'/g) || []).length, 1);
  for (const bad of ['ddr5', 'ddr1_play', '', null, 'constructor']) assert.throws(() => rule.addCommand(bad, 'a.mp4'));
  assert.throws(() => rule.addCommand('ddr1', 'a\n.mp4'));
});

test('playlist: the window shows it on a TriCaster only, takes changes from its own page, and never sends the password back', async () => {
  const t = await tricaster(), w = await world(t), opened = [];
  const ui = startUi({ dir: w.dir, log: w.opts.log, trayCommand: null, opener: u => { opened.push(u); return true; }, now: () => w.now, playlist: w.p });
  await ui.start(); ui.show('jobs');
  const base = opened[0].split('#')[0], origin = new URL(base).origin;
  const post = (p, body, headers = { origin }) => fetch(base + 'api/' + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  assert.equal((await post('playlist/on', { on: true }, { origin: 'http://elsewhere.example' })).status, 403);
  assert.equal((await post('playlist/save', { user: 'admin' })).status, 400);
  const saved = await (await post('playlist/save', { user: 'admin', password: PASSWORD })).text();
  assert.ok(!saved.includes(PASSWORD));
  assert.deepEqual([JSON.parse(saved).ok, JSON.parse(saved).screen.playlist.hasPassword], [true, true]);
  assert.equal((await (await post('playlist/on', { on: true })).json()).screen.playlist.on, true);
  const s = settings.loadSettings(w.dir).settings;
  settings.saveSettings(w.dir, { ...s, machineType: 'replay' });
  assert.equal((await (await fetch(base + 'api/jobs')).json()).screen.playlist, undefined);
  await ui.stop(); await t.close();
});

test('playlist: Windows itself protects the password and gives it back', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
  const t = await tricaster(), w = await world(t);
  delete w.opts.run;
  w.p = createPlaylist(w.opts);
  await w.ready();
  assert.ok(!fs.readFileSync(path.join(w.dir, FILE), 'utf8').includes(Buffer.from('p' + PASSWORD).toString('base64')));
  w.p = createPlaylist(w.opts);
  assert.equal(await w.p.look(), 'ADDED');
  await t.close();
});
