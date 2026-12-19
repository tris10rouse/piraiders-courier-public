'use strict';
// Recent deliveries on this machine (row C-021): `recent.json` in the courier's own folder, the newest 50 deliveries
// and failures (src/core/recent.js) for his window. Names are kept here and shown only on this machine; never in a
// log or a report. A missing or damaged file starts again empty: it is only his list of what happened.
const fs = require('fs'), fsp = fs.promises, path = require('path');
const rule = require('../core/recent.js');

const FILE = 'recent.json';

async function loadRecent(courierDir) {
  try { return rule.check(JSON.parse(await fsp.readFile(path.join(courierDir, FILE), 'utf8'))) || rule.empty(); } catch { return rule.empty(); }
}

// Written whole: a temp file beside it, then renamed over it.
async function saveRecent(courierDir, state) {
  if (!rule.check(state)) throw new Error('RECENT_INVALID');
  await fsp.mkdir(courierDir, { recursive: true });
  const tmp = path.join(courierDir, FILE + '.tmp');
  await fsp.writeFile(tmp, JSON.stringify(state) + '\n');
  await fsp.rename(tmp, path.join(courierDir, FILE));
}

module.exports = { loadRecent, saveRecent, FILE };
