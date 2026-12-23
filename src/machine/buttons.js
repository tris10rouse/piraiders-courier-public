'use strict';
// Daktronics buttons on this machine (row C-008): `buttons.json` in the courier's own folder holds his edits not yet
// confirmed by a list (src/core/buttons.js), and `realFiles` lists what is really in a job's folder, for the pointer
// checks and for picking the file a button plays. Names stay here, in his window and in the button_map report; never
// in a log. A missing buttons.json is no edit. One that doesn't read or isn't valid is never taken as empty silently:
// it is set aside as `buttons.json.damaged-<ms>` (never deleted) and the load answers its problem code
// (BUTTONS_UNREADABLE, BUTTONS_INVALID) for the log and his window; the list is then what the machine has.
const fs = require('fs'), fsp = fs.promises, path = require('path');
const rule = require('../core/buttons.js');
const store = require('./store.js');
const { TEMP_SUFFIX, OLD_SUFFIX } = require('../core/copy.js');

const FILE = 'buttons.json';
const MAX_BYTES = 1048576;
const MAX_FILES = 5000;

// Returns { state, problem, setAside }: setAside is the damaged file's new name, or null.
async function loadButtons(courierDir, nowMs) {
  const file = path.join(courierDir, FILE);
  let text;
  try {
    const st = await fsp.stat(file);
    if (st.size > MAX_BYTES) throw Object.assign(new Error('big'), { code: 'BIG' });
    text = await store.read(file);
  } catch (e) {
    if (e && e.code === 'ENOENT') return { state: rule.empty(), problem: null, setAside: null };
    return setAside(courierDir, 'BUTTONS_UNREADABLE', nowMs);
  }
  let v;
  try { v = JSON.parse(text); } catch { return setAside(courierDir, 'BUTTONS_UNREADABLE', nowMs); }
  const state = rule.check(v);
  return state ? { state, problem: null, setAside: null } : setAside(courierDir, 'BUTTONS_INVALID', nowMs);
}
async function setAside(courierDir, problem, nowMs) {
  if (!Number.isSafeInteger(nowMs)) throw new Error('bad time');
  const name = FILE + '.damaged-' + nowMs;
  await fsp.rename(path.join(courierDir, FILE), path.join(courierDir, name));
  return { state: rule.empty(), problem, setAside: name };
}

// hooks.beforeRename (tests): runs between the temp file's flush and its rename.
async function saveButtons(courierDir, state, hooks = {}) {
  if (!rule.check(state)) throw new Error('BUTTONS_INVALID');
  await store.write(path.join(courierDir, FILE), JSON.stringify(state) + '\n', { beforeRename: hooks.beforeRename });
}

// The files a Daktronics button could play in this folder: regular files only (no folder, no link), never the safe
// copy's own temp files, only names a board list could carry. null when the folder can't be read.
async function realFiles(folder) {
  if (typeof folder !== 'string' || !folder) return null;
  let items;
  try { items = await fsp.readdir(folder, { withFileTypes: true }); } catch { return null; }
  const out = [];
  for (const d of items) {
    if (!d.isFile() || d.name.endsWith(TEMP_SUFFIX) || d.name.endsWith(OLD_SUFFIX) || !rule.goodFile(d.name)) continue;
    out.push(d.name);
    if (out.length >= MAX_FILES) break;
  }
  return out.sort((a, b) => a.localeCompare(b));
}

module.exports = { loadButtons, saveButtons, realFiles, FILE };
