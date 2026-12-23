'use strict';
// Why something failed, in the log: codes, the courier's own source file and a line; never a path or a name.
const test = require('node:test'), assert = require('node:assert/strict');
const { causeOf, logFault } = require('../src/core/fault.js');
const { format, LINE } = require('../src/app/log.js');

const err = (o, stack = '') => Object.assign(new Error(o.message || ''), o, { stack });

test('fault: the code, and the first of the courier\'s own source lines', () => {
  const stack = "Error: EPERM: operation not permitted, rename 'C:\\Users\\Some Name\\x.mp4'\n    at async rename (node:internal/fs/promises:1:2)\n" +
    '    at async Object.deliver (C:\\Users\\Some Name\\AppData\\Local\\PiRaiders Courier\\program\\app\\src\\machine\\copy.js:271:9)\n    at async run (C:\\x\\src\\machine\\pass.js:3:1)';
  assert.deepEqual(causeOf(err({ code: 'EPERM' }, stack)), { why: 'EPERM', at: 'COPY', line: 271 });
  assert.deepEqual(causeOf(err({}, '    at f (/x/vendor/engine/exchange-report-writer.cjs:12:4)')), { why: 'ERROR', at: 'EXCHANGE_REPORT_WRITER', line: 12 });
  assert.equal(causeOf(new Error('PREVIOUS_INVALID')).why, 'PREVIOUS_INVALID');
  assert.equal(causeOf(new TypeError('x')).why, 'TYPEERROR');
  for (const e of [null, undefined, 'text', {}, { code: 5, message: 'C:\\a' }]) assert.deepEqual(causeOf(e), { why: 'UNKNOWN', at: null, line: 0 });
});

test('fault: what reaches the log is always a log line, with nothing from the message', () => {
  const lines = [], log = (c, ...n) => lines.push(format(0, c, n));
  logFault(log, 'PASS_FAILED', err({ code: 'E'.repeat(60), message: 'Secret Name.mp4' }, 'x\n at (C:\\src\\Secret Name\\other.js:1:1)\n at (C:\\src\\app\\ui.js:7:1)'));
  assert.equal(lines.length, 3);
  for (const l of lines) { assert.match(l, LINE); assert.ok(!/secret/i.test(l)); }
});
