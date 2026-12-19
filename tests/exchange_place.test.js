'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const core = require('../src/core/boardlist.js');
const machine = require('../src/machine/boardlist.js');
const setupStore = require('../src/machine/setup.js');
const guided = require('../src/machine/guided.js');
const updater = require('../src/machine/update.js');

const EX = 'PiRaiders Broadcast Exchange';
const LEAF = '6a1f0b2c-7d3e-4f5a-9b6c-1d2e3f4a5b6c';
const md5 = b => crypto.createHash('md5').update(b).digest('hex');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

function drive() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'courier-exchange-'));
  const root = path.join(base, 'My Drive', 'PiRaiders');
  fs.mkdirSync(root, { recursive: true });
  return root;
}
function publishList(root, place, boardKey) {
  const bytes = Buffer.from('made-up hype');
  fs.mkdirSync(path.join(root, 'Hype Videos'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Hype Videos', 'hype.mp4'), bytes);
  const doc = { contractVersion: 'piraiders-board-list/1', boardKey, boardName: 'East gym', schoolYear: '2026-2027', listSequence: 4,
    publishedAt: '2026-12-04T15:00:00-06:00', windows: [], files: [{ fileKey: 'EF0012', version: 1, kind: 'video', tags: ['hype'],
      button: { buttonKey: 'BB0003', buttonName: 'Opening hype', fileName: 'hype.mp4' }, suggestedFileName: null, teamCode: null,
      drivePath: 'Hype Videos/hype.mp4', size: bytes.length, md5: md5(bytes), sha256: sha(bytes), eventKeys: [], sendNow: null }] };
  const p = path.join(root, ...place.split('/'), 'To Boards', boardKey, 'list.json');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(doc));
}

test('core: AppData is looked at first, then the top; neither found means the top', () => {
  assert.deepEqual(core.EXCHANGE_PLACES, ['AppData/' + EX, EX]);
  assert.equal(core.exchangePlace(p => p === 'AppData/' + EX), 'AppData/' + EX);
  assert.equal(core.exchangePlace(() => true), 'AppData/' + EX);
  assert.equal(core.exchangePlace(p => p === EX), EX);
  assert.equal(core.exchangePlace(() => false), EX);
  assert.equal(core.listRelative('BD0001'), EX + '/To Boards/BD0001/list.json');
  assert.equal(core.listRelative('BD0001', 'AppData/' + EX), 'AppData/' + EX + '/To Boards/BD0001/list.json');
  assert.throws(() => core.listRelative('BD0001', 'Somewhere else'), /bad exchange place/);
  assert.throws(() => core.listRelative('../x', 'AppData/' + EX), /bad board key/);
});

test('core: in AppData only the exchange\'s To Boards is the list\'s own; the rest of AppData is never opened', () => {
  for (const p of ['AppData/' + EX + '/To Boards/BD0001/colours.json', 'appdata/piraiders broadcast exchange/to boards/BD0001/x.json'])
    assert.equal(core.ownPlace(p), true, p);
  for (const p of ['AppData/' + EX + '/From Engine/' + LEAF + '/reports/r1.json', 'AppData/' + EX + '/Courier updates/x.zip', 'AppData/' + EX + '/To Boards',
    'AppData/Data exports/x.csv', 'AppData/Bug reports/x.txt', 'appdata/x.mp4', 'AppData'])
    assert.equal(core.ownPlace(p), false, p);
  for (const p of ['Hype Videos/x.mp4', 'Persistent Library/AppData/x.mp4', 'AppData copy/x.mp4']) assert.equal(core.ownPlace(p), true, p);
});

test('machine: setup, lists, reports and updates are found in AppData, at the top, and after the folder moves', async () => {
  const root = drive();
  const setup = { setupVersion: 1, root, boards: ['BD0001'], installationId: LEAF };
  const valid = machine.makeListValidator();
  const check = async place => {
    const at = path.join(root, ...place.split('/'));
    assert.equal(setupStore.exchangeOf(root), place);
    assert.equal(guided.rootOk(root), true, 'setup takes the PiRaiders folder');
    assert.deepEqual((await guided.findBoards(root, { valid })).map(b => [b.boardKey, b.boardName]), [['BD0001', 'East gym']]);
    assert.equal((await machine.readBoardList({ root, boardKey: 'BD0001', valid })).result, 'applied');
    assert.equal(setupStore.leafOf(setup), path.join(at, 'From Engine', LEAF));
    assert.deepEqual((await guided.findLeaves(root)).map(l => l.name), [LEAF]);
    assert.deepEqual(await updater.listVersions(root), ['0.1.0-build.60']);
  };
  publishList(root, EX, 'BD0001');
  fs.mkdirSync(path.join(root, EX, 'From Engine', LEAF, 'reports'), { recursive: true });
  fs.mkdirSync(path.join(root, EX, 'Courier updates', '0.1.0-build.60'), { recursive: true });
  await check(EX);
  fs.mkdirSync(path.join(root, 'AppData'));
  fs.renameSync(path.join(root, EX), path.join(root, 'AppData', EX));
  await check('AppData/' + EX);
  fs.renameSync(path.join(root, 'AppData', EX), path.join(root, EX));
  await check(EX);
});

test('machine: a PiRaiders folder with an AppData but no exchange in it is still refused', () => {
  const root = drive();
  fs.mkdirSync(path.join(root, 'AppData', 'Bug reports'), { recursive: true });
  assert.equal(setupStore.exchangeOf(root), EX);
  assert.equal(guided.rootOk(root), false);
  assert.equal(setupStore.exchangeOf(null), EX);
});

test('core: the place holding To Boards wins; with neither holding it, the first place there; with none, the top', () => {
  const has = (...dirs) => p => dirs.includes(p);
  const A = 'AppData/' + EX, TB = '/To Boards';
  assert.equal(core.exchangePlace(has(A, A + TB, EX, EX + TB)), A);
  assert.equal(core.exchangePlace(has(A, EX, EX + TB)), EX);
  assert.equal(core.exchangePlace(has(A, A + TB, EX)), A);
  assert.equal(core.exchangePlace(has(A, EX)), A);
  assert.equal(core.exchangePlace(has(EX)), EX);
  assert.equal(core.exchangePlace(has()), EX);
});

test('machine: with the exchange in both places, the one holding To Boards is used (real folders)', async () => {
  const valid = machine.makeListValidator();
  const both = async (populated, shell) => {
    const root = drive();
    publishList(root, populated, 'BD0001');
    fs.mkdirSync(path.join(root, ...populated.split('/'), 'From Engine', LEAF, 'reports'), { recursive: true });
    fs.mkdirSync(path.join(root, ...populated.split('/'), 'Courier updates', '0.1.0-build.60'), { recursive: true });
    if (shell) fs.mkdirSync(path.join(root, ...shell.split('/'), 'From Engine'), { recursive: true });
    else publishList(root, populated === EX ? 'AppData/' + EX : EX, 'BD0001');
    const setup = { setupVersion: 1, root, boards: ['BD0001'], installationId: LEAF };
    assert.equal(setupStore.exchangeOf(root), populated);
    assert.equal(guided.rootOk(root), true);
    assert.deepEqual((await guided.findBoards(root, { valid })).map(b => b.boardKey), ['BD0001']);
    assert.equal((await machine.readBoardList({ root, boardKey: 'BD0001', valid })).result, 'applied');
    assert.equal(setupStore.leafOf(setup), path.join(root, ...populated.split('/'), 'From Engine', LEAF));
    assert.deepEqual((await guided.findLeaves(root)).map(l => l.name), [LEAF]);
    assert.deepEqual(await updater.listVersions(root), ['0.1.0-build.60']);
  };
  await both('AppData/' + EX, null);
  await both(EX, 'AppData/' + EX);
  await both('AppData/' + EX, EX);
});
