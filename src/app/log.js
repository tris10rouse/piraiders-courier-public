'use strict';
// The courier's log (hard rule 3): `<UTC time> <CODE> [counts]`, fixed codes and whole numbers only, never a name or
// a path. One file in the courier's folder, `logs/courier.log`; at 256 KB it becomes `courier.log.1` (one kept).
const fs = require('fs'), path = require('path');

const MAX_BYTES = 256 * 1024;
const CODE = /^[A-Z][A-Z0-9_]{0,39}$/;
const LINE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z [A-Z][A-Z0-9_]{0,39}( \d{1,15})*$/;

function format(nowMs, code, counts) {
  if (!CODE.test(code)) throw new Error('log code');
  const nums = (counts || []).map(n => {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error('log count');
    return String(n);
  });
  return [new Date(nowMs).toISOString(), code, ...nums].join(' ');
}

// A logger that never throws: a log that can't be written must not stop the courier.
function logger(dir, now = () => Date.now()) {
  const file = path.join(dir, 'logs', 'courier.log');
  return (code, ...counts) => {
    let line;
    try { line = format(now(), code, counts); } catch { line = format(now(), 'LOG_BAD_LINE'); }
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try { if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, file + '.1'); } catch { /* no file yet */ }
      fs.appendFileSync(file, line + '\n');
    } catch { /* nowhere to write */ }
  };
}

module.exports = { format, logger, LINE, MAX_BYTES };
