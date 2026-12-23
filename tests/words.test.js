'use strict';
// C-029: his words (Dec 3, 2026). "Playback system", never "board", and "media" for what the Scheduler assigns, in
// everything he reads: the tray, the window, the guided setup, OPERATOR-CHECKLIST.md. A Daktronics button stays a
// button. Names of real things keep their spelling: the Drive folder `To Boards`, and the Scheduler's own screens as
// they are today (Library › Board; C-030: the pairing screen is Settings › General › Playback Systems now). Words only: keys, routes, codes and file names are not words.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const tray = require('../src/core/tray.js');
const rule = require('../src/core/setup.js');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// Names of real things he sees spelled this way elsewhere (a folder in Drive, the Scheduler's screens today).
const REAL_NAMES = ['To Boards', 'Library › Board'];
// Never shown: thrown inside the core and caught as a code.
const NOT_SHOWN = ['bad board key'];

// Every string in a piece of JavaScript ('…', "…", `…`), comments and regular expressions left out.
function strings(src) {
  const out = [], n = src.length;
  let i = 0, last = '';
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    if (c === '\'' || c === '"' || c === '`') {
      let j = i + 1, s = '';
      while (j < n && src[j] !== c) { if (src[j] === '\\') { s += src[j + 1]; j += 2; } else s += src[j++]; }
      out.push(s); i = j + 1; last = c; continue;
    }
    if (c === '/' && (last === '' || '(,=:[!&|?{};+-*%<>~^'.includes(last) || /\b(return|typeof|case)\s*$/.test(src.slice(Math.max(0, i - 12), i)))) {
      let j = i + 1, cls = false;
      while (j < n && src[j] !== '\n' && (cls || src[j] !== '/')) { if (src[j] === '\\') j++; else if (src[j] === '[') cls = true; else if (src[j] === ']') cls = false; j++; }
      i = j + 1; last = '/'; continue;
    }
    if (!/\s/.test(c)) last = c;
    i++;
  }
  return out;
}

// A string he could read that still says "board": it has words (a space) and the word is left once the real names are
// taken out. A key, a route or a class name has no space ("Board " in front of a key has one).
function oldWords(text) {
  let t = text.replace(/\$\{[^}]*\}/g, ' ');
  for (const name of REAL_NAMES) t = t.split(name).join(' ');
  return /\s/.test(text) && /board/i.test(t) && !NOT_SHOWN.includes(text);
}

function jsFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = dir + '/' + e.name;
    if (e.isDirectory()) out.push(...jsFiles(rel));
    else if (e.name.endsWith('.js')) out.push(rel);
  }
  return out.sort();
}

const html = read('src/app/ui/window.html');
const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
const pageText = html.replace(/<style>[\s\S]*?<\/style>/g, ' ').replace(/<script>[\s\S]*?<\/script>/g, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]*>/g, ' ');
const checklist = read('OPERATOR-CHECKLIST.md');

test('his words: the reader of strings finds the words it must judge (and skips comments and regular expressions)', () => {
  assert.deepEqual(strings('const a = \'one two\'; // \'in a comment\'\n/* "also" */ const r = /[\'"]x/.test(b) ? "it\\\'s" : `t ${k} u`; x = y / 2; z = \'end\';'),
    ['one two', 'it\'s', 't ${k} u', 'end']);
  assert.ok(strings(script).includes('Daktronics button'), 'the page\'s own words are read');
  assert.ok(strings(read('src/core/setup.js')).some(s => s.startsWith('That isn’t the PiRaiders folder')), 'the core\'s words are read');
  assert.equal(oldWords('Tick the boards this machine plays'), true);
  assert.equal(oldWords('Board '), true, 'a name built from a word and a key');
  assert.equal(oldWords('the scoreboard keeps playing'), true);
  assert.equal(oldWords('it has no “PiRaiders Broadcast Exchange › To Boards” inside'), false, 'the Drive folder keeps its name');
  assert.equal(oldWords('Changes here go to the Scheduler, which shows the same list in Library › Board'), false, 'the Scheduler\'s screen as it is today');
  assert.equal(oldWords('In the Scheduler: Settings › General › Places › Boards › this machine’s row'), true, 'C-030: the old pairing screen is not a real name any more');
  for (const key of ['boards', 'other_board', 'setup/boards', 'boardKey']) assert.equal(oldWords(key), false, key + ' is a key, not words');
});

test('his words: nothing he reads in the tray, the window or the guided setup says "board"', () => {
  const found = [];
  for (const rel of [...jsFiles('src'), ...jsFiles('packaging')]) for (const s of strings(read(rel))) if (oldWords(s)) found.push(rel + ': ' + s);
  for (const s of strings(script)) if (oldWords(s)) found.push('window.html: ' + s);
  for (const line of pageText.split('\n')) if (oldWords(line + ' ')) found.push('window.html: ' + line.trim());
  // The tray helper and the two .cmd files: no string reader for them, so the word may not appear outside a comment.
  for (const [rel, comment] of [['src/app/tray.ps1', /^\s*#/], ['packaging/Install.cmd', /^\s*rem\b/i], ['packaging/Uninstall.cmd', /^\s*rem\b/i]]) {
    for (const line of read(rel).split('\n')) if (!comment.test(line) && /board/i.test(line)) found.push(rel + ': ' + line.trim());
  }
  assert.deepEqual(found, []);
});

test('his words: the window, the guided setup and the practice run say "playback system"', () => {
  for (const words of [
    'No playback systems found yet. The Scheduler publishes them; Google Drive may take a minute to bring them here.',
    'No playback system’s list has been read on this machine yet. The buttons show once the courier has read its playback systems’ lists.',
    'No buttons on this playback system’s list yet.',
  ]) assert.ok(strings(script).includes(words), words);
  assert.equal(rule.START_WORDS.NO_BOARDS, 'Tick at least one playback system this machine serves (step 1).');
  assert.equal(tray.BUTTON_WORDS.BUTTON_TOO_MANY, 'A playback system holds at most 100 buttons here, so nothing was added.');
  assert.equal(tray.BUTTON_WORDS.BUTTON_NO_LIST, 'The courier hasn’t read this playback system’s list yet. Try again in a minute.');
  const sc = rule.setupScreen({ settings: null, settingsProblem: null, states: [], draft: null, done: false, found: [{ boardKey: 'BD0002', boardName: null }], rootOk: true, paired: null });
  assert.equal(sc.boardsHint, 'Tick the playback systems this machine serves (as its row in the Scheduler says):');
  assert.equal(sc.boards[0].name, 'Playback system BD0002 (its list can’t be read yet)');
  const p = rule.practiceScreen({ settings: null, items: [{ served: false, job: null, savedAs: null, size: 0, state: 'other_board' }], drives: [], folders: {}, nowMs: 0 });
  assert.deepEqual(p.lines, ['Nothing to copy right now.', 'Would skip 1 (other playback systems).']);
  const guide = strings(read('src/app/guide.js'));
  assert.ok(guide.includes('Tick at most 8 playback systems from the list.'));
  assert.ok(guide.includes('Set up this machine first: choose which machine it is, the PiRaiders folder and its playback systems.'));
});

test('his words: what the Scheduler assigns is "media"; a file in a folder is still a file', () => {
  assert.equal(rule.START_WORDS.STARTED, 'Delivering. The courier now keeps this machine’s media up to date by itself.');
  const page = strings(script);
  assert.ok(page.some(s => s.startsWith('Media that no job here covers is skipped.')), 'the Jobs screen\'s note');
  assert.ok(page.includes('Media waiting for a Daktronics button (each is on your to-do in the Scheduler, the name ready to copy):'), 'the Buttons screen');
  // C-030: the Buttons screen's note names the two places the Scheduler shows a Daktronics button's file today.
  assert.ok(page.some(s => s.endsWith('Changes here go to the Scheduler, which shows the same list in Library › Board (a sport’s set) and Settings › General › Playback Systems › Recurring media (the rest).')), 'the Buttons screen\'s note');
  for (const old of ['this machine’s files up to date', 'Anything a job doesn’t cover', 'Waiting for their Daktronics button']) {
    assert.ok(![...page, ...Object.values(rule.START_WORDS)].some(s => s.includes(old)), old);
  }
  // Counts of files to copy and a file that is open stay files: they are files in a folder on this machine.
  const p = rule.practiceScreen({ settings: null, items: [{ served: true, job: 'hype_videos', savedAs: 'a.mp4', size: 10, state: 'copy' }], drives: [], folders: {}, nowMs: 0 });
  assert.equal(p.lines[0], 'Would copy 1 file, 10 bytes.');
});

test('his words: a Daktronics button stays a button', () => {
  assert.equal(tray.MENU.find(m => m.id === 'buttons').label, 'Buttons…');
  const page = strings(script);
  for (const words of ['Daktronics button', '+ Add a button', 'Button name']) assert.ok(page.includes(words), words);
  assert.equal(tray.JOB_HINTS.game_night_stills, 'one picture per button');
  assert.ok(checklist.includes('Make a Daktronics button on the Arena laptop'));
  assert.ok(checklist.includes('**Buttons…**'));
});

test('his words: the checklist says "playback system", and "board" only in the names of real things', () => {
  let rest = checklist;
  for (const name of REAL_NAMES) rest = rest.split(name).join(' ');
  const left = rest.split('\n').filter(l => /board/i.test(l));
  assert.deepEqual(left, []);
  assert.ok(checklist.includes('tick the arena\'s playback system'));
  assert.ok(checklist.includes('"No playback systems found yet"'), 'quoted exactly as the window says it');
  assert.ok(/media list/.test(checklist), 'what the Scheduler publishes is media');
  // The Scheduler's screens are named as it shows them today (C-030: Playback Systems since its 2.226.0).
  assert.ok(checklist.includes('**Settings › General › Playback Systems**'));
  assert.ok(checklist.includes('Kind **Daktronics Playback**'), 'the row\'s Kind as the Scheduler names it since 2.237.0');
});
