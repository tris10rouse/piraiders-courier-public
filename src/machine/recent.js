'use strict';
// Recent deliveries on this machine (row C-021): `recent.json` in the courier's own folder, the newest 50 deliveries
// and failures (src/core/recent.js) for his window. Names are kept here and shown only on this machine; never in a
// log or a report. A missing or damaged file starts again empty: it is only his list of what happened.
const path = require('path');
const rule = require('../core/recent.js');
const store = require('./store.js');

const FILE = 'recent.json';

async function loadRecent(courierDir) {
  try { return rule.check(JSON.parse(await store.read(path.join(courierDir, FILE)))) || rule.empty(); } catch { return rule.empty(); }
}

async function saveRecent(courierDir, state) {
  if (!rule.check(state)) throw new Error('RECENT_INVALID');
  await store.write(path.join(courierDir, FILE), JSON.stringify(state) + '\n');
}

module.exports = { loadRecent, saveRecent, FILE };
