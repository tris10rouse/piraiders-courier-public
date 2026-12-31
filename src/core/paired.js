'use strict';
// Which machine a typed pairing code is for (the Scheduler's contract 8.2, "Which PC a code is for"; the Engine's
// scripts/lib/paired-systems.cjs reads the same file, keep the two alike). The Scheduler keeps From Engine/paired.json:
// each paired playback system's folder and a check made with its key, which the key can't be worked out from. A file
// that is missing, damaged, unknown or not copied yet is null, and pairing goes on without it.
const crypto = require('node:crypto');
const { BOARD_KEY_RE } = require('./boardlist.js');
const VERSION = 'piraiders-paired/1', MAX_BYTES = 256 * 1024, MAX_SYSTEMS = 200;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const valid = s => !!s && typeof s === 'object' && !Array.isArray(s) &&
  ['installationId', 'boardKey', 'name', 'keyId', 'check'].every(k => typeof s[k] === 'string') && UUID_V4.test(s.installationId) && BOARD_KEY_RE.test(s.boardKey) &&
  /^k[0-9]{1,4}$/.test(s.keyId) && /^[0-9a-f]{64}$/.test(s.check);

/** The file's text → [{ installationId, boardKey, keyId, check }], or null. */
function parsePaired(text) {
  if (typeof text !== 'string' || text.length > MAX_BYTES) return null;
  let doc;
  try { doc = JSON.parse(text); } catch { return null; }
  if (!doc || typeof doc !== 'object' || doc.contractVersion !== VERSION || !Array.isArray(doc.systems) || doc.systems.length > MAX_SYSTEMS || !doc.systems.every(valid)) return null;
  if (new Set(doc.systems.map(s => s.installationId)).size !== doc.systems.length) return null;
  return doc.systems.map(({ installationId, boardKey, keyId, check }) => ({ installationId, boardKey, keyId, check }));
}
/** The entry a code (its key number and 32 key bytes) was made for, or null. */
function systemOfCode(systems, { keyId, secret }) {
  return (systems || []).find(s => s.keyId === keyId && crypto.timingSafeEqual(Buffer.from(s.check, 'hex'),
    crypto.createHmac('sha256', secret).update(VERSION + ':' + s.installationId + ':' + keyId, 'utf8').digest())) || null;
}
module.exports = { parsePaired, systemOfCode, MAX_BYTES, FILE: 'paired.json' };
