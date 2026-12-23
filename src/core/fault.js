'use strict';
// Why something failed, fit for the log (hard rule 3: fixed codes and whole numbers only). From an error it keeps only
// its code (EPERM, ENOSPC, one of the courier's own, or the kind of error, TYPEERROR) and the courier's own source file
// and line. The message is never used unless it is itself one of the courier's codes: it can hold a path or a name.

const CODE = /^[A-Z][A-Z0-9_]{1,34}$/;
// Our own files only, by their folder in the program: the rest of the path (it holds the user's name) is dropped.
const FRAME = /[\\/](?:src[\\/](?:core|machine|app)|packaging|vendor[\\/]engine)[\\/]([A-Za-z0-9_.-]{1,60})\.c?js:(\d{1,6}):\d+\)?$/;

function causeOf(e) {
  const pick = [e && e.code, e && e.message, e && e.name && String(e.name).toUpperCase()].find(v => typeof v === 'string' && CODE.test(v));
  let at = null, line = 0;
  for (const l of String((e && e.stack) || '').split('\n')) {
    const m = FRAME.exec(l.trimEnd());
    if (m) { at = m[1].toUpperCase().replace(/[^A-Z0-9]/g, '_').slice(0, 30); line = Number(m[2]); break; }
  }
  return { why: pick || 'UNKNOWN', at, line };
}

function logCause(log, cause) {
  log('WHY_' + cause.why);
  if (cause.at) log('AT_' + cause.at, cause.line);
}
function logFault(log, code, e) { log(code); logCause(log, causeOf(e)); }

module.exports = { causeOf, logCause, logFault };
