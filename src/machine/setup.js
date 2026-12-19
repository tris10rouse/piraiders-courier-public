'use strict';
// Where this machine's deliveries come from and its reports go (row C-022): `setup.json` in the courier's folder,
// which he never edits and the guided setup (C-019) writes:
//   { setupVersion: 1, root, boards, installationId }
//   root            the PiRaiders folder as Drive for desktop shows it (e.g. "G:\My Drive\PiRaiders"): every list and
//                   every entry's drivePath is read under it (src/machine/boardlist.js)
//   boards          the board keys this machine serves (its Playback machine row, decision D), at most 8
//   installationId  the leaf's name (report-2, E7), or null before it is paired: then nothing is reported
// No file (not set up yet) or a file that doesn't check out: null, and the delivery pass does nothing.
// Kept apart from settings.json, whose shape is frozen at settingsVersion 1 (src/core/jobs.js checkSettings).
const fs = require('fs'), path = require('path');
const { BOARD_KEY_RE, exchangePlace } = require('../core/boardlist.js');
const { isInstallationId } = require('../../vendor/engine/exchange-report.cjs');

const FILE = 'setup.json';
const SETUP_VERSION = 1;
const MAX_BYTES = 16384;

function checkSetup(v, platform = process.platform) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  if (Object.keys(v).sort().join() !== 'boards,installationId,root,setupVersion' || v.setupVersion !== SETUP_VERSION) return null;
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (typeof v.root !== 'string' || v.root.length > 400 || /[\u0000-\u001f]/.test(v.root) || !p.isAbsolute(v.root)) return null;
  if (platform === 'win32' && !/^[A-Za-z]:\\/.test(v.root)) return null;
  if (!Array.isArray(v.boards) || v.boards.length > 8 || new Set(v.boards).size !== v.boards.length ||
    !v.boards.every(b => typeof b === 'string' && BOARD_KEY_RE.test(b))) return null;
  if (!(v.installationId === null || isInstallationId(v.installationId))) return null;
  return { setupVersion: SETUP_VERSION, root: v.root, boards: v.boards.slice(), installationId: v.installationId };
}

// { setup, problem }: setup null when there is none (problem null) or it doesn't check out (SETUP_UNREADABLE,
// SETUP_INVALID: logged as a code; the file is left as it is).
function loadSetup(dir, platform = process.platform) {
  let text;
  try { text = fs.readFileSync(path.join(dir, FILE), 'utf8'); } catch (e) {
    return { setup: null, problem: e && e.code === 'ENOENT' ? null : 'SETUP_UNREADABLE' };
  }
  if (Buffer.byteLength(text) > MAX_BYTES) return { setup: null, problem: 'SETUP_UNREADABLE' };
  let v;
  try { v = JSON.parse(text); } catch { return { setup: null, problem: 'SETUP_UNREADABLE' }; }
  const s = checkSetup(v, platform);
  return s ? { setup: s, problem: null } : { setup: null, problem: 'SETUP_INVALID' };
}

function saveSetup(dir, setup, platform = process.platform) {
  const s = checkSetup(setup, platform);
  if (!s) throw new Error('SETUP_INVALID');
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, FILE + '.tmp');
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n');
  fs.renameSync(tmp, path.join(dir, FILE));
}

// The installation's leaf, `From Engine/<installationId>` beside `To Boards` (report-2, 8.1), or null.
const leafOf = setup => setup && setup.installationId ? path.join(exchangeDir(setup.root), 'From Engine', setup.installationId) : null;

// ADR: docs/adr/exchange-place.md
function exchangeOf(root) {
  if (typeof root !== 'string') return exchangePlace(() => false);
  return exchangePlace(place => { try { return fs.statSync(path.join(root, ...place.split('/'))).isDirectory(); } catch { return false; } });
}
const exchangeDir = root => path.join(root, ...exchangeOf(root).split('/'));

module.exports = { loadSetup, saveSetup, checkSetup, leafOf, exchangeOf, exchangeDir, FILE, SETUP_VERSION };
