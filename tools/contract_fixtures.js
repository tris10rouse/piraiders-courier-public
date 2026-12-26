#!/usr/bin/env node
// ADR: docs/adr/contract-fixtures.md
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const C = o => JSON.parse(JSON.stringify(o));
const hex = (seed, n) => crypto.createHash('sha256').update(seed).digest('hex').slice(0, n);

function jcs(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(jcs).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + jcs(v[k])).join(',') + '}';
}

const KEYS = { k2: hex('piraiders-courier contract fixtures: k2', 64), k1: hex('piraiders-courier contract fixtures: k1 (retired)', 64) };
function sign(msg, keyId, secretHex) {
  const m = C(msg); delete m.auth;
  const mac = crypto.createHmac('sha256', Buffer.from(secretHex, 'hex')).update(Buffer.from(jcs(m), 'utf8')).digest('hex');
  return Object.assign(m, { auth: { alg: 'HMAC-SHA256', keyId, mac } });
}

const entry = (o) => Object.assign({ fileKey: 'EF0001', version: 1, kind: 'video', tags: [], button: null, suggestedFileName: null,
  teamCode: null, drivePath: 'x', size: 1, md5: hex('x', 32), sha256: null, eventKeys: [], sendNow: null }, o);
const LIST = {
  contractVersion: 'piraiders-board-list/1', boardKey: 'BD0001', boardName: 'East gym', schoolYear: '2026-2027',
  listSequence: 12, publishedAt: '2026-12-04T15:00:00-06:00',
  windows: [
    { eventKey: 'EV0101', start: '2026-12-04T18:00:00-06:00', end: '2026-12-04T21:30:00-06:00' },
    { eventKey: 'EV0102', start: '2026-12-08T17:30:00-06:00', end: '2026-12-08T21:00:00-06:00' }
  ],
  files: [
    entry({ fileKey: 'EF0012', version: 3, kind: 'video', tags: ['hype'], drivePath: 'Hype Videos/2026-2027/Opening hype.mp4',
      button: { buttonKey: 'BB0003', buttonName: 'Opening hype', fileName: 'hype-opening.mp4' },
      size: 734003200, md5: hex('EF0012 v3', 32), eventKeys: ['EV0101', 'EV0102'] }),
    entry({ fileKey: 'EF0015', version: 1, kind: 'video', tags: ['hype'], drivePath: 'Hype Videos/2026-2027/Senior night.mp4',
      suggestedFileName: 'hype-senior-night.mp4', size: 512000000, md5: hex('EF0015 v1', 32) }),
    entry({ fileKey: 'EF0021', version: 2, kind: 'picture', tags: ['still'], drivePath: 'Event Files/EV0101/Welcome.png',
      button: { buttonKey: 'BB0007', buttonName: 'Welcome still', fileName: 'welcome.png' },
      size: 2400000, md5: hex('EF0021 v2', 32), sha256: hex('EF0021 v2 sha', 64), eventKeys: ['EV0101'], sendNow: '2026-12-04T18:40:00-06:00' }),
    entry({ fileKey: 'SC0007', version: 1, kind: 'logo', tags: [], teamCode: 'ROW', drivePath: 'Logos/ROW.png',
      size: 88000, md5: hex('SC0007 v1', 32), sha256: hex('SC0007 v1 sha', 64) }),
    entry({ fileKey: 'BD0001-COLOURS', version: 5, kind: 'data', tags: ['colours'], drivePath: 'PiRaiders Broadcast Exchange/To Boards/BD0001/colours.json',
      suggestedFileName: 'colours.json', size: 1200, md5: hex('colours v5', 32), sha256: hex('colours v5 sha', 64) })
  ]
};
const json = o => JSON.stringify(o, null, 2) + '\n';
const lists = {};
const L = (name, doc, raw) => { lists[name] = raw !== undefined ? raw : json(doc); };
L('01-valid', LIST);
let x;
x = C(LIST); x.listSequence = 13; x.files[2].button.buttonKey = 'BB0003'; L('02-two-files-one-button', x);
x = C(LIST); x.listSequence = 13; x.files.push(entry({ fileKey: 'EF0030', version: 1, kind: 'picture', tags: ['still'], drivePath: 'Event Files/EV0102/Welcome.png',
  button: { buttonKey: 'BB0009', buttonName: 'Welcome still (2)', fileName: 'WELCOME.PNG' }, size: 2500000, md5: hex('EF0030', 32), sha256: hex('EF0030 sha', 64) }));
L('03-one-saved-name-twice', x);
x = C(LIST); x.contractVersion = 'piraiders-board-list/2'; L('04-unknown-version', x);
x = C(LIST); x.files[0].suggestedFileName = 'hype-opening-2.mp4'; L('05-button-and-suggested-name', x);
x = C(LIST); x.files[1].suggestedFileName = 'CON.mp4'; L('06-device-name', x);
x = C(LIST); x.files[1].drivePath = 'Hype Videos/../../Private/secret.mp4'; L('07-path-leaves-the-folder', x);
L('08-duplicate-key', null, json(LIST).replace('"boardName": "East gym",', '"boardName": "East gym",\n  "boardName": "West gym",'));
L('09-bom', null, '﻿' + json(LIST));
x = C(LIST); x.listSequence = 13; x.files[1].fileKey = 'EF0012'; L('10-file-key-twice', x);
x = C(LIST); x.listSequence = 13; x.windows[0].end = x.windows[0].start; L('11-window-ends-at-start', x);
L('12-board-key-not-the-folder', LIST);
x = C(LIST); x.listSequence = 11; L('13-stale', x);
x = C(LIST); x.files[1].version = 2; x.files[1].md5 = hex('EF0015 v2', 32); L('14-same-sequence-other-bytes', x);
x = C(LIST); x.listSequence = 40; x.schoolYear = '2027-2028'; x.windows = []; x.files = x.files.filter(f => f.kind === 'logo'); L('15-new-school-year', x);
x = C(LIST); x.files[3].drivePath = 'Logos/ROW.jpg'; L('16-logo-not-png', x);
x = C(LIST); x.files[0].button.fileName = 'hype-opening.'; L('17-trailing-dot', x);
x = C(LIST); x.listSequence = 13; x.files[1].suggestedFileName = null; L('18-video-with-no-name', x);
x = C(LIST); x.listSequence = 13; x.files.push(C(x.files[3])); x.files[5].fileKey = 'SC0008'; x.files[5].teamCode = 'row'; L('19-team-code-lower-case', x);
x = C(LIST); x.listSequence = 13; x.files[0].sha256 = hex('a big file', 64); L('20-hash-on-a-big-file', x);
x = C(LIST); x.listSequence = 13; x.files[1].drivePath = 'Hype Videos/Senior: Night?.mp4'; L('21-path-windows-cannot-hold', x);
x = C(LIST); x.listSequence = 13; x.files[1].drivePath = "Hype Videos/Rock & Roll's #1 hype – é \u{1F3C8}.mp4"; L('22-path-names-windows-holds', x);
x = C(LIST); x.listSequence = 13; x.files.push(Object.assign(C(x.files[2]), { fileKey: 'EF0031', eventKeys: ['EV0102'], sendNow: null, drivePath: 'Event Files/EV0102/Welcome.png' }));
L('23-same-file-on-two-events', x);
x = C(LIST); x.listSequence = 13; x.files[3].teamCode = 'ABCDEFGHIJKL'; L('24-team-code-twelve', x);
x = C(LIST); x.listSequence = 13; x.files[3].teamCode = 'ABCDEFGHIJKLM'; L('25-team-code-thirteen', x);
x = C(LIST); x.listSequence = 13; x.files[3].teamCode = 'PRN'; L('26-team-code-is-a-device-name', x);
x = C(LIST); x.listSequence = 13; x.files.push(Object.assign(C(x.files[2]), { fileKey: 'EF0031', version: 1, md5: hex('EF0031 v1', 32), sha256: hex('EF0031 v1 sha', 64) }));
L('27-same-button-other-bytes', x);
x = C(LIST); x.listSequence = 13; x.files[2].sha256 = null; L('28-no-hash-on-a-small-file', x);
x = C(LIST); x.listSequence = 13; x.windows = []; x.files = []; L('29-board-turned-off', x);
x = C(LIST); x.listSequence = 13; x.files[1].eventKeys = ['EV0199']; L('30-event-not-in-the-windows', x);
x = C(LIST); x.listSequence = 13; x.files[0].button.buttonName = 'Rowlett 10/15 hype: RTD'; L('31-button-name-with-a-slash', x);

const COURIER = '6a1f0b2c-7d3e-4f5a-9b6c-1d2e3f4a5b6c', ENGINE = '2b3c4d5e-6f70-4182-a3b4-c5d6e7f8a9b0';
const FEED = '7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f';
const base = (seq, o) => Object.assign({ contractVersion: 'piraiders-engine-report/2', messageId: uuid('m' + seq + JSON.stringify(o).length),
  installationId: COURIER, reportEpoch: 1, reportSequence: seq, observedAt: '2026-12-04T16:02:11.250-06:00', engineVersion: '0.1.0',
  feedId: null, epoch: null }, o);
function uuid(seed) {
  const h = hex('uuid ' + seed, 32).split('');
  h[12] = '4'; h[16] = '89ab'[parseInt(h[16], 16) % 4];
  const s = h.join('');
  return s.slice(0, 8) + '-' + s.slice(8, 12) + '-' + s.slice(12, 16) + '-' + s.slice(16, 20) + '-' + s.slice(20);
}
const name = m => 'r' + m.reportEpoch + '-s' + String(m.reportSequence).padStart(10, '0') + '.json';
const reports = {};
const R = (caseName, msg, opts = {}) => {
  const signed = opts.unsigned ? C(msg) : sign(msg, opts.keyId || 'k2', opts.secret || KEYS.k2);
  if (opts.after) opts.after(signed);
  let text = (opts.pretty ? JSON.stringify(signed, null, 2) : JSON.stringify(signed)) + '\n';
  if (opts.raw) text = opts.raw(text);
  reports[caseName] = { leaf: opts.leaf || signed.installationId, file: opts.file || name(signed), bytes: text };
};
const del = { boardKey: 'BD0001', listSequence: 12, fileKey: 'EF0012', version: 3, job: 'hype_videos' };
R('01-delivered', base(1, { kind: 'delivered', delivery: Object.assign(C(del), { size: 734003200, md5: hex('EF0012 v3', 32) }) }));
R('02-file-in-use', base(2, { kind: 'delivery_failed', delivery: C(del), deliveryFailure: { code: 'FILE_IN_USE', willRetry: true } }));
R('03-no-space', base(3, { kind: 'no_space', space: { job: 'hype_videos', neededBytes: 1371203520, freeBytes: 402653184 } }));
R('04-button-map', base(4, { kind: 'button_map', buttonMap: { boardKey: 'BD0001', buttons: [
  { buttonKey: 'BB0003', buttonName: 'Opening hype', fileName: 'hype-opening.mp4' },
  { buttonKey: null, buttonName: 'Senior night hype', fileName: 'hype-senior-night.mp4' }] } }));
R('05-courier-heartbeat', base(5, { kind: 'courier_heartbeat', courier: { paused: false, boards: [{ boardKey: 'BD0001', listSequence: 12 }], jobs: [
  { job: 'hype_videos', state: 'ok', waitingCount: 1, folderFreeBytes: 402653184 },
  { job: 'game_night_stills', state: 'ok', waitingCount: 0, folderFreeBytes: 402653184 },
  { job: 'logos', state: 'FOLDER_MISSING', waitingCount: 1, folderFreeBytes: null },
  { job: 'school_colours', state: 'off', waitingCount: 0, folderFreeBytes: null }] } }));
R('06-not-taken', base(6, { kind: 'delivery_failed', delivery: { boardKey: 'BD0001', listSequence: 12, fileKey: 'BD0001-COLOURS', version: 5, job: null },
  deliveryFailure: { code: 'NOT_TAKEN', willRetry: false } }));
const engineBase = (seq, o) => base(seq, Object.assign({ installationId: ENGINE, engineVersion: '0.9.4', feedId: FEED, epoch: 1 }, o));
R('07-engine-heartbeat-in-version-2', engineBase(7, { kind: 'heartbeat', engine: { catalogSequence: 5, rebindRequired: false, waitingCount: 0 } }));
R('08-engine-delivers-for-its-board', engineBase(8, { kind: 'delivered', delivery: { boardKey: 'BD0002', listSequence: 4, fileKey: 'SC0007',
  version: 1, job: 'logos', size: 88000, md5: hex('SC0007 v1', 32) } }));
R('10-version-1-kind-without-feed', base(10, { kind: 'heartbeat', engine: { catalogSequence: 5, rebindRequired: false, waitingCount: 0 } }));
R('11-not-taken-names-a-job', base(11, { kind: 'delivery_failed', delivery: Object.assign(C(del), { job: 'hype_videos' }),
  deliveryFailure: { code: 'NOT_TAKEN', willRetry: false } }));
R('12-free-text', base(12, { kind: 'delivery_failed', delivery: C(del), deliveryFailure: { code: 'FILE_IN_USE', willRetry: true, detail: 'locked by the scoreboard software' } }));
R('13-path-in-button-map', base(13, { kind: 'button_map', buttonMap: { boardKey: 'BD0001', buttons: [
  { buttonKey: 'BB0003', buttonName: 'Opening hype', fileName: 'Media/RTD/hype-opening.mp4' }] } }));
R('14-feed-without-epoch', base(14, { kind: 'delivered', feedId: FEED, delivery: Object.assign(C(del), { size: 734003200, md5: hex('EF0012 v3', 32) }) }));
R('15-failure-carries-size', base(15, { kind: 'delivery_failed', delivery: Object.assign(C(del), { size: 734003200 }), deliveryFailure: { code: 'SYNC_TIMEOUT', willRetry: true } }));
R('16-unknown-version', base(16, { contractVersion: 'piraiders-engine-report/3', kind: 'delivered', delivery: Object.assign(C(del), { size: 734003200, md5: hex('EF0012 v3', 32) }) }));
R('17-file-name-says-another-sequence', base(17, { kind: 'no_space', space: { job: 'logos', neededBytes: 96800, freeBytes: 0 } }), { file: 'r1-s0000000071.json' });
R('18-another-installations-leaf', base(18, { kind: 'no_space', space: { job: 'logos', neededBytes: 96800, freeBytes: 0 } }), { leaf: ENGINE });
R('20-delivered-other-md5', base(20, { kind: 'delivered', delivery: Object.assign(C(del), { size: 734003200, md5: hex('something else', 32) }) }));
R('21-board-not-served', base(21, { kind: 'delivered', delivery: { boardKey: 'BD0002', listSequence: 4, fileKey: 'SC0007', version: 1, job: 'logos', size: 88000, md5: hex('SC0007 v1', 32) } }));
R('22-version-never-published', base(22, { kind: 'delivery_failed', delivery: Object.assign(C(del), { version: 4 }), deliveryFailure: { code: 'CHECKSUM_MISMATCH', willRetry: true } }));
R('23-button-map-for-a-board-not-served', base(23, { kind: 'button_map', buttonMap: { boardKey: 'BD0002', buttons: [] } }));
R('24-job-twice-in-a-heartbeat', base(24, { kind: 'courier_heartbeat', courier: { paused: false, boards: [{ boardKey: 'BD0001', listSequence: 12 }], jobs: [
  { job: 'logos', state: 'ok', waitingCount: 0, folderFreeBytes: 1 }, { job: 'logos', state: 'off', waitingCount: 0, folderFreeBytes: null }] } }));
R('25-sync-timeout-not-retried', base(25, { kind: 'delivery_failed', delivery: C(del), deliveryFailure: { code: 'SYNC_TIMEOUT', willRetry: false } }));
R('26-impossible-time', base(26, { kind: 'no_space', observedAt: '2026-13-45T99:99:99Z', space: { job: 'logos', neededBytes: 96800, freeBytes: 0 } }));
R('09-button-map-names-beyond-ascii', base(9, { kind: 'button_map', buttonMap: { boardKey: 'BD0001', buttons: [
  { buttonKey: 'BB0003', buttonName: 'Él "Opening" hype \u{1F3C8}', fileName: 'hype-opening é \u{1F3C8}.mp4' },
  { buttonKey: null, buttonName: 'Señor night ½ hype', fileName: "Senior night – Rock & Roll's.mp4" }] } }));
R('19-lone-surrogate-in-a-name', base(19, { kind: 'button_map', buttonMap: { boardKey: 'BD0001', buttons: [
  { buttonKey: 'BB0003', buttonName: 'Opening hype SURROGATE', fileName: 'hype-opening.mp4' }] } }),
  { raw: t => t.replace('SURROGATE', '\\ud83c') });
R('27-list-never-published', base(27, { kind: 'delivered', delivery: Object.assign(C(del), { listSequence: 99, size: 734003200, md5: hex('EF0012 v3', 32) }) }));
const longButton = k => ({ buttonKey: 'BB' + String(1000 + k).padStart(8, '0'), buttonName: '\u{1F3C8}'.repeat(64), fileName: '\u{1F3C8}'.repeat(116) + '.mp4' });
R('28-a-hundred-long-names', base(28, { kind: 'button_map', buttonMap: { boardKey: 'BD0001', buttons: Array.from({ length: 100 }, (_, k) => longButton(k)) } }),
  { pretty: true });
R('29-over-131072-bytes', base(29, { kind: 'no_space', space: { job: 'logos', neededBytes: 96800, freeBytes: 0 } }),
  { raw: t => t.replace(/\n$/, ' '.repeat(131072 - Buffer.byteLength(t) + 1) + '\n') });
R('34-button-name-with-backslashes', base(34, { kind: 'button_map', buttonMap: { boardKey: 'BD0001', buttons: [
  { buttonKey: 'BB0003', buttonName: 'C:\\Media\\RTD', fileName: 'hype-opening.mp4' }] } }));
R('35-heartbeat-before-any-board', base(35, { kind: 'courier_heartbeat', courier: { paused: false, boards: [], jobs: [
  { job: 'hype_videos', state: 'NO_FOLDER', waitingCount: 0, folderFreeBytes: null }] } }));
R('30-wrong-mac', base(30, { kind: 'no_space', space: { job: 'logos', neededBytes: 96800, freeBytes: 0 } }),
  { after: m => { m.space.freeBytes = 1; } });
R('31-retired-key', base(31, { kind: 'no_space', space: { job: 'logos', neededBytes: 96800, freeBytes: 0 } }), { keyId: 'k1', secret: KEYS.k1 });
R('32-right-secret-old-key-id', base(32, { kind: 'no_space', space: { job: 'logos', neededBytes: 96800, freeBytes: 0 } }), { keyId: 'k1' });
R('33-unsigned', base(33, { kind: 'no_space', space: { job: 'logos', neededBytes: 96800, freeBytes: 0 } }), { unsigned: true });

// ADR: docs/adr/contract-fixtures.md
const reports11 = {};
const R11 = (caseName, msg, opts = {}) => {
  const signed = sign(msg, 'k2', KEYS.k2);
  if (opts.after) opts.after(signed);
  let text = (opts.pretty ? JSON.stringify(signed, null, 2) : JSON.stringify(signed)) + '\n';
  if (opts.raw) text = opts.raw(text);
  reports11[caseName] = { leaf: signed.installationId, file: name(signed), bytes: text };
};
const v3 = (seq, o) => base(seq, Object.assign({ contractVersion: 'piraiders-engine-report/3', kind: 'button_check' }, o));
const check = o => Object.assign({ boardKey: 'BD0001', buttonCount: 2, missingCount: 1, uncheckedCount: 0, missing: ['BB0003'] }, o);
R11('01-button-check', v3(101, { buttonCheck: check({}) }));
R11('02-every-file-there', v3(102, { buttonCheck: check({ missingCount: 0, missing: [] }) }));
R11('03-a-button-made-on-the-machine', v3(103, { buttonCheck: check({ buttonCount: 3, missingCount: 2 }) }));
R11('04-folder-cannot-be-read', v3(104, { buttonCheck: check({ missingCount: 0, uncheckedCount: 2, missing: [] }) }));
R11('05-engine-checks-its-board', v3(105, { installationId: ENGINE, engineVersion: '0.9.4', feedId: FEED, epoch: 1,
  buttonCheck: check({ boardKey: 'BD0002', buttonCount: 1, missingCount: 1, missing: ['BB0012'] }) }));
R11('06-more-keys-than-missing', v3(106, { buttonCheck: check({ missing: ['BB0003', 'BB0007'] }) }));
R11('07-more-than-it-has', v3(107, { buttonCheck: check({ missingCount: 2, uncheckedCount: 1, missing: ['BB0003', 'BB0007'] }) }));
R11('08-board-not-served', v3(108, { buttonCheck: check({ boardKey: 'BD0002' }) }));
R11('09-a-button-name', v3(109, { buttonCheck: check({ missing: ['Opening hype'] }) }));
R11('10-a-key-twice', v3(110, { buttonCheck: check({ missingCount: 2, missing: ['BB0003', 'BB0003'] }) }));
R11('11-heartbeat-in-version-3', v3(111, { kind: 'courier_heartbeat', courier: { paused: false, boards: [{ boardKey: 'BD0001', listSequence: 12 }], jobs: [] } }));
R11('12-button-check-in-version-2', base(112, { kind: 'button_check', buttonCheck: check({}) }));
R11('13-over-16384-bytes', v3(113, { buttonCheck: check({}) }), { raw: t => t.replace(/\n$/, ' '.repeat(16384 - Buffer.byteLength(t) + 1) + '\n') });
R11('14-wrong-mac', v3(114, { buttonCheck: check({}) }), { after: m => { m.buttonCheck.missingCount = 0; m.buttonCheck.missing = []; } });
R11('15-the-heartbeat-is-unchanged', base(115, { kind: 'courier_heartbeat', courier: { paused: false, boards: [{ boardKey: 'BD0001', listSequence: 12 }], jobs: [
  { job: 'hype_videos', state: 'ok', waitingCount: 0, folderFreeBytes: 402653184 }] } }));
R11('16-a-hundred-keys', v3(116, { buttonCheck: check({ buttonCount: 100, missingCount: 100,
  missing: Array.from({ length: 100 }, (_, k) => 'BB' + String(10000000 + k).padStart(8, '0')) }) }), { pretty: true });
R11('17-a-key-the-board-does-not-have', v3(117, { buttonCheck: check({ missingCount: 2, missing: ['BB0003', 'BB9999'] }) }));
R11('18-the-same-check-a-day-later', v3(118, { observedAt: '2026-12-05T16:02:11.250-06:00', buttonCheck: check({}) }));

const CONTEXT = {
  note: 'Made up. The Scheduler side of each report case: the installations, what each serves, the pairing key and what was published.',
  keys: { current: 'k2', secretHex: KEYS.k2, retired: [{ keyId: 'k1', secretHex: KEYS.k1 }] },
  installations: {
    [COURIER]: { kind: 'courier', boards: ['BD0001'] },
    [ENGINE]: { kind: 'engine', boards: ['BD0002'], feedId: FEED, epoch: 1 }
  },
  published: {
    BD0001: { 12: 'board-lists/01-valid/list.json' },
    BD0002: { 4: [{ fileKey: 'SC0007', version: 1, size: 88000, md5: hex('SC0007 v1', 32) }] }
  }
};

const COLOURS = { contractVersion: 'piraiders-board-colours/1', boardKey: 'BD0001', schoolYear: '2026-2027', schools: {
  WEHS: { primary: '#5B2C83', secondary: '#C0C0C0' }, WHS: { primary: '#0B2D6B', secondary: '#C8102E' }, ROW: { primary: '#1F4E9C', secondary: null } } };
const colours = { '01-valid': json(COLOURS) };
x = C(COLOURS); x.schools.ROW.primary = '#1f4e9c'; colours['02-lower-case-hex'] = json(x);
x = C(COLOURS); x.schools['row'] = x.schools.ROW; delete x.schools.ROW; colours['03-team-code-lower-case'] = json(x);

const SCHOOLS = { contractVersion: 'piraiders-board-schools/1', boardKey: 'BD0002', schoolYear: '2026-2027', schools: {
  NTH: { name: 'Northfield', mascot: 'Herons' }, RVB: { name: 'Riverbend', mascot: null } } };
const schoolNames = { '01-valid': json(SCHOOLS) };
x = C(SCHOOLS); x.schools.RVB.name = ''; schoolNames['02-empty-name'] = json(x);
x = C(SCHOOLS); x.schools.NTH.primary = '#1F4E9C'; schoolNames['03-a-colour'] = json(x);

function write(out) {
  for (const [n, text] of Object.entries(schoolNames)) {
    fs.mkdirSync(path.join(out, 'school-names', n), { recursive: true });
    fs.writeFileSync(path.join(out, 'school-names', n, 'schools.json'), text);
  }
  for (const [n, text] of Object.entries(colours)) {
    fs.mkdirSync(path.join(out, 'colours', n), { recursive: true });
    fs.writeFileSync(path.join(out, 'colours', n, 'colours.json'), text);
  }
  for (const [n, text] of Object.entries(lists)) {
    fs.mkdirSync(path.join(out, 'board-lists', n), { recursive: true });
    fs.writeFileSync(path.join(out, 'board-lists', n, 'list.json'), text);
  }
  for (const [n, r] of Object.entries(reports)) {
    fs.mkdirSync(path.join(out, 'reports', n, r.leaf), { recursive: true });
    fs.writeFileSync(path.join(out, 'reports', n, r.leaf, r.file), r.bytes);
  }
  fs.writeFileSync(path.join(out, 'reports', 'context.json'), json(CONTEXT));
  for (const [n, r] of Object.entries(reports11)) {
    fs.mkdirSync(path.join(out, 'reports-1.1', n, r.leaf), { recursive: true });
    fs.writeFileSync(path.join(out, 'reports-1.1', n, r.leaf, r.file), r.bytes);
  }
}

module.exports = { jcs, write, KEYS };
if (require.main === module) write(process.argv[2] || path.join(__dirname, '..', 'docs', 'contract', 'fixtures'));
