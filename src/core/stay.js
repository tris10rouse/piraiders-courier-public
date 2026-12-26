'use strict';
// The files he marked in the Scheduler to stay on the machine (docs/contract/stay.md, piraiders-stay/1). Pure.
const { parseList, BOARD_KEY_RE } = require('./boardlist.js');

const CONTRACT = 'piraiders-stay/1', MAX_FILES = 2000;
const MD5 = /^[0-9a-f]{32}$/;
const only = (o, keys) => o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k));

// The file's bytes as { boardKey, staySequence, md5s: Set }, or null when it is anything else.
function readStay(bytes, boardKey) {
  const doc = parseList(bytes);
  if (!only(doc, ['contractVersion', 'boardKey', 'staySequence', 'files']) || doc.contractVersion !== CONTRACT) return null;
  if (!BOARD_KEY_RE.test(boardKey) || doc.boardKey !== boardKey || !Number.isSafeInteger(doc.staySequence) || doc.staySequence < 1) return null;
  if (!Array.isArray(doc.files) || doc.files.length > MAX_FILES || !doc.files.every(f => only(f, ['md5']) && typeof f.md5 === 'string' && MD5.test(f.md5))) return null;
  return { boardKey, staySequence: doc.staySequence, md5s: new Set(doc.files.map(f => f.md5)) };
}

module.exports = { CONTRACT, MAX_FILES, readStay };
