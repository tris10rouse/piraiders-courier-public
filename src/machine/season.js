'use strict';
// The season on this machine (season.json, src/core/copy.js nextSeason): the school year of its lists, when the last
// rollover was seen, and whether he was told that last season's files can be cleared out. Only ever a label on
// Clear out old files…: a missing or damaged file is started again and says that nothing is from last season.
const path = require('path');
const plan = require('../core/copy.js');
const copy = require('./copy.js');
const store = require('./store.js');

const FILE = 'season.json', SEASON_VERSION = 1;
function check(v) {
  return v && typeof v === 'object' && v.seasonVersion === SEASON_VERSION && (v.schoolYear === null || plan.goodSchoolYear(v.schoolYear)) &&
    Number.isSafeInteger(v.sinceMs) && v.sinceMs >= 0 && typeof v.told === 'boolean' ? { schoolYear: v.schoolYear, sinceMs: v.sinceMs, told: v.told } : null;
}
// Null when there is none, or it is damaged; a file that can't be read right now throws, so it is never written over.
async function loadSeason(courierDir) {
  let text;
  try { text = await store.read(path.join(courierDir, FILE)); } catch (e) { if (e && e.code === 'ENOENT') return null; throw e; }
  try { return check(JSON.parse(text)); } catch { return null; }
}
const save = (courierDir, season) => store.write(path.join(courierDir, FILE), JSON.stringify({ seasonVersion: SEASON_VERSION, ...season }, null, 2) + '\n');

// docs: the lists applied on this machine. Asked at every pass; written only when something changed.
async function noteSeason(courierDir, docs, nowMs) {
  const was = await loadSeason(courierDir), { index } = await copy.loadIndex(courierDir);
  const next = plan.nextSeason(was, index ? index.schoolYear : null, docs.map(d => d.schoolYear), nowMs);
  if (JSON.stringify(next) !== JSON.stringify(was)) await save(courierDir, next);
  // An older courier put back on this machine clears every kept version when this year is behind its lists.
  await copy.setIndexYear(courierDir, next.schoolYear);
  return next;
}
async function noteTold(courierDir) {
  const season = await loadSeason(courierDir);
  if (season && !season.told) await save(courierDir, { ...season, told: true });
}

module.exports = { loadSeason, noteSeason, noteTold, FILE };
