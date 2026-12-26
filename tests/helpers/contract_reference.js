// Test-only reference for the contract fixtures (docs/contract/): a strict JSON reader, a small JSON Schema 2020-12
// checker for the keywords our schemas use, and reference readers for L1-L10 and R1/R3/R6/D1/D5/D6. Not shipped: the
// courier's own readers (C-003, C-007) must give the same results on the same fixtures. When C-002 brings Ajv, the
// schema half is checked by Ajv as well.
'use strict';
const crypto = require('crypto'), fs = require('fs'), path = require('path');

// ---------- strict JSON (L1 / R1) ----------
// Depth as the Engine's exchange-json.cjs counts it: the top value is 0, each value inside an object or array one more.
function strictParse(buf, maxBytes, maxDepth = 32) {
  if (buf.length > maxBytes) throw new Error('too big');
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) throw new Error('bom');
  const s = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  let i = 0;
  const ws = () => { while (' \t\n\r'.includes(s[i]) && i < s.length) i++; };
  const fail = m => { throw new Error(m + ' at ' + i); };
  function value(depth) {
    if (depth > maxDepth) fail('depth');
    ws();
    const c = s[i];
    if (c === '{') {
      i++; const o = {}; const seen = new Set(); ws();
      if (s[i] === '}') { i++; return o; }
      for (;;) {
        ws(); if (s[i] !== '"') fail('key');
        const k = str(); if (seen.has(k)) fail('duplicate key'); seen.add(k);
        ws(); if (s[i++] !== ':') fail(':');
        Object.defineProperty(o, k, { value: value(depth + 1), enumerable: true, writable: true, configurable: true });
        ws(); if (s[i] === ',') { i++; continue; } if (s[i] === '}') { i++; return o; } fail('object');
      }
    }
    if (c === '[') {
      i++; const a = []; ws();
      if (s[i] === ']') { i++; return a; }
      for (;;) { a.push(value(depth + 1)); ws(); if (s[i] === ',') { i++; continue; } if (s[i] === ']') { i++; return a; } fail('array'); }
    }
    if (c === '"') return str();
    const m = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/.exec(s.slice(i));
    if (m && m[0]) {
      if (m[2] || m[3]) fail('not an integer');
      const n = Number(m[0]); if (!Number.isSafeInteger(n)) fail('unsafe integer');
      i += m[0].length; return n;
    }
    for (const [w, v] of [['true', true], ['false', false], ['null', null]]) if (s.startsWith(w, i)) { i += w.length; return v; }
    fail('value');
  }
  function str() {
    const m = /^"(?:[^"\\\x00-\x1f]|\\["\\/bfnrt]|\\u[0-9a-fA-F]{4})*"/.exec(s.slice(i));
    if (!m) fail('string');
    i += m[0].length; const out = JSON.parse(m[0]);
    if (/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(out)) fail('lone surrogate');
    return out;
  }
  const v = value(0); ws(); if (i !== s.length) fail('trailing');
  return v;
}

// ---------- JSON Schema 2020-12, the keywords our schemas use ----------
const ANNOTATIONS = new Set(['$schema', '$id', 'title', 'description', 'x-contract', '$defs']);
const KNOWN = new Set(['$ref', 'type', 'const', 'enum', 'required', 'properties', 'additionalProperties', 'items', 'minItems',
  'maxItems', 'uniqueItems', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'not', 'allOf', 'anyOf', 'oneOf',
  'if', 'then', 'else', 'format', 'maxProperties', 'propertyNames']);
const typeOf = v => v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const canon = v => v === null || typeof v !== 'object' ? JSON.stringify(v) : Array.isArray(v) ? '[' + v.map(canon).join(',') + ']'
  : '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
const eq = (a, b) => canon(a) === canon(b);

// format is asserted (as Ajv with ajv-formats does); only date-time is used, any other format throws.
function dateTime(v, format) {
  if (format !== 'date-time') throw new Error('format not supported: ' + format);
  const m = /^([0-9]{4})-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])[Tt]([01][0-9]|2[0-3]):[0-5][0-9]:([0-5][0-9]|60)(\.[0-9]+)?([Zz]|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$/.exec(v);
  if (!m) return false;
  const days = new Date(Date.UTC(+m[1], +m[2], 0)).getUTCDate();
  return +m[3] <= days;
}

function makeValidator(schemas) { // schemas: { 'board-list.schema.json': {...}, ... }
  function resolve(ref, base) {
    const [file, frag] = ref.split('#');
    const doc = file ? schemas[file] : schemas[base];
    if (!doc) throw new Error('unknown schema ' + ref);
    let node = doc;
    for (const part of (frag || '').split('/').filter(Boolean)) node = node[part];
    if (node === undefined) throw new Error('bad ref ' + ref);
    return { node, base: file || base };
  }
  function ok(schema, v, base) {
    if (schema === true) return true;
    if (schema === false) return false;
    for (const k of Object.keys(schema)) if (!KNOWN.has(k) && !ANNOTATIONS.has(k)) throw new Error('keyword not supported: ' + k);
    if (schema.$ref) { const r = resolve(schema.$ref, base); if (!ok(r.node, v, r.base)) return false; }
    const t = typeOf(v);
    if (schema.type) { const ts = [].concat(schema.type); if (!ts.includes(t) && !(t === 'integer' && ts.includes('number'))) return false; }
    if ('const' in schema && !eq(schema.const, v)) return false;
    if (schema.enum && !schema.enum.some(e => eq(e, v))) return false;
    if (t === 'object') {
      for (const r of schema.required || []) if (!has(v, r)) return false;
      for (const [k, sub] of Object.entries(schema.properties || {})) if (has(v, k) && !ok(sub, v[k], base)) return false;
      if (schema.maxProperties !== undefined && Object.keys(v).length > schema.maxProperties) return false;
      if (schema.propertyNames !== undefined && !Object.keys(v).every(k => ok(schema.propertyNames, k, base))) return false;
      if ('additionalProperties' in schema) for (const k of Object.keys(v)) if (!has(schema.properties || {}, k) && !ok(schema.additionalProperties, v[k], base)) return false;
    }
    if (t === 'array') {
      if (schema.minItems !== undefined && v.length < schema.minItems) return false;
      if (schema.maxItems !== undefined && v.length > schema.maxItems) return false;
      if (schema.uniqueItems && new Set(v.map(canon)).size !== v.length) return false;
      if (schema.items && !v.every(x => ok(schema.items, x, base))) return false;
    }
    if (t === 'integer') {
      if (schema.minimum !== undefined && v < schema.minimum) return false;
      if (schema.maximum !== undefined && v > schema.maximum) return false;
    }
    if (t === 'string') {
      const n = [...v].length;
      if (schema.minLength !== undefined && n < schema.minLength) return false;
      if (schema.maxLength !== undefined && n > schema.maxLength) return false;
      if (schema.pattern && !new RegExp(schema.pattern, 'u').test(v)) return false;
      if (schema.format !== undefined && !dateTime(v, schema.format)) return false;
    }
    if (schema.not && ok(schema.not, v, base)) return false;
    if (schema.allOf && !schema.allOf.every(s => ok(s, v, base))) return false;
    if (schema.anyOf && !schema.anyOf.some(s => ok(s, v, base))) return false;
    if (schema.oneOf && schema.oneOf.filter(s => ok(s, v, base)).length !== 1) return false;
    if (schema.if !== undefined) {
      if (ok(schema.if, v, base)) { if (schema.then !== undefined && !ok(schema.then, v, base)) return false; }
      else if (schema.else !== undefined && !ok(schema.else, v, base)) return false;
    }
    return true;
  }
  return (file, v) => ok(schemas[file], v, file);
}

const CONTRACT = path.join(__dirname, '..', '..', 'docs', 'contract');
function loadSchemas() {
  const out = {};
  for (const f of ['board-list.schema.json', 'report-2.schema.json', 'colours.schema.json', 'report-3.schema.json', 'school-names.schema.json']) out[f] = JSON.parse(fs.readFileSync(path.join(CONTRACT, f), 'utf8'));
  return out;
}

// ---------- board lists: L1-L8, L10 ----------
function savedName(e) { return e.button ? e.button.fileName : e.suggestedFileName || (e.kind === 'logo' ? e.teamCode + '.png' : null); }

function readList(valid, bytes, folder, prior) {
  let doc;
  try { doc = strictParse(bytes, 1048576); } catch (e) { return { result: 'UNREADABLE' }; }
  if (!doc || typeof doc !== 'object' || doc.contractVersion !== 'piraiders-board-list/1') return { result: 'UNKNOWN_VERSION' };
  if (!valid('board-list.schema.json', doc)) return { result: 'SCHEMA_INVALID' };
  if (doc.boardKey !== folder) return { result: 'NAME_MISMATCH' };
  if (prior) {
    if (prior.bytes.equals(bytes)) return { result: 'ignored' };
    if (doc.listSequence < prior.listSequence) return { result: 'STALE' };
    if (doc.listSequence === prior.listSequence) return { result: 'LIST_CONFLICT' };
  }
  if (new Set(doc.files.map(f => f.fileKey)).size !== doc.files.length) return { result: 'DUPLICATE_FILE_KEY' };
  for (let k = 0; k < doc.windows.length; k++) {
    const w = doc.windows[k];
    if (Date.parse(w.end) <= Date.parse(w.start)) return { result: 'WINDOW_INVALID' };
    if (k > 0 && Date.parse(w.start) < Date.parse(doc.windows[k - 1].start)) return { result: 'WINDOW_INVALID' };
  }
  const events = new Set(doc.windows.map(w => w.eventKey));   // L8 (draft 0.3): an entry's events are the list's windows
  if (doc.files.some(f => f.eventKeys.some(k => !events.has(k)))) return { result: 'WINDOW_INVALID' };
  // L10 (draft 0.2): entries sharing a button or a saved name are one file only when they are the same bytes under the
  // same name (the same file on two events); otherwise each of them is a several-file button.
  const byButton = {}, byName = {};
  for (const e of doc.files) {
    if (e.button) (byButton[e.button.buttonKey] = byButton[e.button.buttonKey] || []).push(e);
    const n = e.kind + '/' + savedName(e).toLowerCase();
    (byName[n] = byName[n] || []).push(e);
  }
  const same = (a, b) => savedName(a) === savedName(b) && a.kind === b.kind && a.size === b.size && a.md5 === b.md5 &&
    (a.sha256 === null || b.sha256 === null || a.sha256 === b.sha256);
  const refused = new Set();
  for (const group of [...Object.values(byButton), ...Object.values(byName)]) {
    if (group.length > 1 && group.some(e => !same(e, group[0]))) group.forEach(e => refused.add(e.fileKey));
  }
  const entries = {};
  for (const e of doc.files) entries[e.fileKey] = refused.has(e.fileKey) ? { refused: 'SEVERAL_FILES' } : { savedAs: savedName(e) };
  return { result: 'applied', clearsPrevious: !!prior && prior.schoolYear !== doc.schoolYear, entries };
}

// ---------- reports: R1, R3, D1/D5, D6, R6 (version 2 holds only the new kinds, so R4 never applies) ----------
const MAX_REPORT_BYTES = 131072;
function jcs(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(jcs).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + jcs(v[k])).join(',') + '}';
}
function macOk(msg, ctx) {
  if (!msg.auth || msg.auth.keyId !== ctx.keys.current) return false;
  const m = Object.assign({}, msg); delete m.auth;
  const want = crypto.createHmac('sha256', Buffer.from(ctx.keys.secretHex, 'hex')).update(Buffer.from(jcs(m), 'utf8')).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(want), Buffer.from(String(msg.auth.mac).padEnd(64).slice(0, 64)));
}
// D1 (draft 0.2): the Scheduler keeps, per board and fileKey, the versions it published with their size, md5 and the
// first listSequence that carried each. A delivery names one when that version was first published at or below the
// delivery's listSequence, and that listSequence is not above the board's highest published one.
function publishedEntry(ctx, boardKey, d) {
  const lists = ctx.published[boardKey] || {}, seqs = Object.keys(lists).map(Number);
  if (!seqs.length || d.listSequence > Math.max(...seqs)) return null;
  for (const s of seqs.sort((a, b) => a - b)) {
    if (s > d.listSequence) break;
    const p = lists[s], files = typeof p === 'string' ? JSON.parse(fs.readFileSync(path.join(CONTRACT, 'fixtures', p), 'utf8')).files : p;
    const e = files.find(x => x.fileKey === d.fileKey && x.version === d.version);
    if (e) return e;
  }
  return null;
}
function readReport(valid, bytes, leaf, fileName, ctx) {
  let msg;
  try { msg = strictParse(bytes, MAX_REPORT_BYTES); } catch (e) { return 'UNREADABLE'; }   // R1 (draft 0.2: 131,072 for version 2)
  if (!msg || typeof msg !== 'object' || msg.contractVersion !== 'piraiders-engine-report/2') return 'UNKNOWN_VERSION';
  if (!valid('report-2.schema.json', msg)) return 'SCHEMA_INVALID';
  const want = 'r' + msg.reportEpoch + '-s' + String(msg.reportSequence).padStart(10, '0') + '.json';
  if (fileName !== want || msg.installationId !== leaf) return 'NAME_MISMATCH';
  const inst = ctx.installations[msg.installationId];
  if (msg.delivery) {
    const d = msg.delivery;
    if (!inst.boards.includes(d.boardKey)) return 'NOT_PUBLISHED';
    const e = publishedEntry(ctx, d.boardKey, d);
    if (!e) return 'NOT_PUBLISHED';
    if (msg.kind === 'delivered' && (e.size !== d.size || e.md5 !== d.md5)) return 'NOT_PUBLISHED';
  }
  if (msg.buttonMap && !inst.boards.includes(msg.buttonMap.boardKey)) return 'NOT_PUBLISHED';
  if (msg.courier) {
    const b = msg.courier.boards.map(x => x.boardKey), j = msg.courier.jobs.map(x => x.job);
    if (new Set(b).size !== b.length || new Set(j).size !== j.length) return 'SCHEMA_INVALID';  // D6
    if (b.some(k => !inst.boards.includes(k))) return 'NOT_PUBLISHED';
  }
  if (!macOk(msg, ctx)) return 'NOT_AUTHORIZED';
  return 'applied';
}

// Contract 1.1 (C-024, report-3.md): a reader of versions 2 and 3. Version 2 is read exactly as readReport (the 1.0
// reader) reads it; version 3 holds button_check only, at most 16,384 bytes, with B1 (counts) and B2 (served board).
const MAX_REPORT_3_BYTES = 16384;
function readReport11(valid, bytes, leaf, fileName, ctx) {
  let msg;
  try { msg = strictParse(bytes, MAX_REPORT_BYTES); } catch (e) { return 'UNREADABLE'; }
  if (!msg || typeof msg !== 'object' || msg.contractVersion !== 'piraiders-engine-report/3') return readReport(valid, bytes, leaf, fileName, ctx);
  if (bytes.length > MAX_REPORT_3_BYTES) return 'UNREADABLE';
  if (!valid('report-3.schema.json', msg)) return 'SCHEMA_INVALID';
  const c = msg.buttonCheck;
  if (c.missingCount + c.uncheckedCount > c.buttonCount || c.missing.length > c.missingCount) return 'SCHEMA_INVALID';  // B1
  const want = 'r' + msg.reportEpoch + '-s' + String(msg.reportSequence).padStart(10, '0') + '.json';
  if (fileName !== want || msg.installationId !== leaf) return 'NAME_MISMATCH';
  if (!ctx.installations[msg.installationId].boards.includes(c.boardKey)) return 'NOT_PUBLISHED';  // B2
  if (!macOk(msg, ctx)) return 'NOT_AUTHORIZED';
  return 'applied';
}

module.exports = { MAX_REPORT_BYTES, MAX_REPORT_3_BYTES, strictParse, makeValidator, loadSchemas, readList, readReport, readReport11, jcs, CONTRACT };
