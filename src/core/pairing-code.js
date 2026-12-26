'use strict';
// The Engine's scripts/lib/exchange-pairing-code.cjs reads the same code; keep the two alike.
// One pairing code to enter, with no key number beside it (contract 8.2, "One code"). The Scheduler shows 14 groups
// of 4: the 52 base32 characters of the 32 key bytes, then one group that carries the key's number and a check.
// The last group is 20 bits: the number n of keyId k<n> (14 bits, 1 to 9999), then the first 6 bits of
// SHA-256("piraiders-pairing/1:" + the 52 characters + ":" + keyId), which catches most typing mistakes.
// A 52-character code from an older Scheduler carries no number, so its key number is asked for.
const crypto = require('node:crypto');
const { decodePairingCode } = require('../../vendor/engine/exchange-report.cjs');
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const KEY_ID = /^k[0-9]{1,4}$/;
const no = code => Object.freeze({ ok: false, code });

/** code as typed, keyId only with a code from an older Scheduler → { ok: true, keyId, code (52 characters) } or
 * { ok: false, code: a fixed REPORT_PAIRING_* code }. Nothing in a refusal repeats what was typed. */
function readPairingCode(code, keyId = null) {
  if (typeof code !== 'string' || code.length > 256) return no('REPORT_PAIRING_CODE_INVALID');
  const text = code.replace(/[\s-]/g, '').toUpperCase(), body = text.slice(0, 52);
  try { decodePairingCode(body).fill(0); } catch { return no('REPORT_PAIRING_CODE_INVALID'); }
  if (text.length === 52) {
    if (keyId === null) return no('REPORT_PAIRING_KEY_NEEDED');
    return typeof keyId === 'string' && KEY_ID.test(keyId) ? Object.freeze({ ok: true, keyId, code: body }) : no('REPORT_PAIRING_CODE_INVALID');
  }
  if (text.length !== 56) return no('REPORT_PAIRING_CODE_INVALID');
  let bits = 0;
  for (const character of text.slice(52)) {
    const index = BASE32.indexOf(character);
    if (index < 0) return no('REPORT_PAIRING_CODE_INVALID');
    bits = bits * 32 + index;
  }
  const n = bits >> 6, id = 'k' + n;
  const check = crypto.createHash('sha256').update('piraiders-pairing/1:' + body + ':' + id).digest()[0] >> 2;
  return n >= 1 && n <= 9999 && check === (bits & 63) ? Object.freeze({ ok: true, keyId: id, code: body }) : no('REPORT_PAIRING_CODE_INVALID');
}
module.exports = { readPairingCode };
