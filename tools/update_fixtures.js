#!/usr/bin/env node
// Writes the input files of the update fixtures (docs/contract/fixtures/updates/, row C-037): made-up release manifests
// and made-up, signed update notes. Every value is invented (no real build, key or machine). Each case's expected.json
// is written by hand from docs/contract/updates.md and is never touched here.
// Usage: node tools/update_fixtures.js [outDir]   (default: docs/contract/fixtures/updates)
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const C = o => JSON.parse(JSON.stringify(o));
const hex = (seed, n) => crypto.createHash('sha256').update(seed).digest('hex').slice(0, n);
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

function jcs(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(jcs).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + jcs(v[k])).join(',') + '}';
}

const KEYS = { k3: hex('piraiders-courier update fixtures: k3', 64), k2: hex('piraiders-courier update fixtures: k2 (retired)', 64) };
const OWN = '6f1c2b8e-4a3d-4e5f-9a7b-1c2d3e4f5a6b', OTHER = '0b9d8c7e-6f5a-4b3c-8d2e-1f0a9b8c7d6e';
const CONTEXT = { installationId: OWN, keyId: 'k3', secretHex: KEYS.k3, retired: [{ keyId: 'k2', secretHex: KEYS.k2 }] };

function sign(note, keyId = 'k3', secretHex = KEYS.k3) {
  const n = C(note); delete n.auth;
  const mac = crypto.createHmac('sha256', Buffer.from(secretHex, 'hex')).update(Buffer.from(jcs(n), 'utf8')).digest('hex');
  return Object.assign(n, { auth: { alg: 'HMAC-SHA256', keyId, mac } });
}

// ---------- manifests ----------
const V = '0.1.0-build.42';
const part = (k, bytes) => ({ name: 'piraiders-courier-' + V + '-win-x64.zip.00' + k, bytes, sha256: hex('part ' + k, 64) });
const MANIFEST = {
  format: 'piraiders-courier-release', formatVersion: 1, version: V, commit: hex('commit 42', 40),
  build: { name: 'piraiders-courier-' + V + '-win-x64.zip', bytes: 92000000, sha256: hex('build 42', 64) },
  partBytesMax: 40000000,
  parts: [part(1, 40000000), part(2, 40000000), part(3, 12000000)]
};
const print = o => Buffer.from(JSON.stringify(o, null, 2) + '\n', 'utf8');
const padTo = (buf, n) => Buffer.concat([buf, Buffer.alloc(n - buf.length, 0x20)]);
const M = (f) => { const m = C(MANIFEST); f && f(m); return print(m); };
const PACK = { name: 'piraiders-courier-' + V + '-update-from-0.1.0-build.41.zip', bytes: 812345, sha256: hex('pack 42', 64),
  appliesTo: '0.1.0-build.41', appliesToBuildSha256: hex('build 41', 64) };

const manifests = {
  '01-full': M(),
  '02-with-pack': M(m => { m.pack = C(PACK); }),
  '03-at-every-limit': padTo(M(m => {
    m.version = '999999.999999.999999-build.999999999';                          // 36 characters, the most
    m.build.name = 'b' + 'x'.repeat(126) + 'z';                                   // 128 characters
    m.partBytesMax = 40000000;
    m.parts = [{ name: 'P'.repeat(128), bytes: 40000000, sha256: hex('limit 1', 64) }, { name: 'q_-.' + 'r'.repeat(124), bytes: 1, sha256: hex('limit 2', 64) }];
    m.build.bytes = 40000001;
  }), 65536),
  '04-the-engines-format': M(m => { m.format = 'piraiders-engine-release'; }),
  '05-format-version-2': M(m => { m.formatVersion = 2; }),
  '06-an-extra-key': M(m => { m.notes = 'x'; }),
  '07-parts-do-not-add-up': M(m => { m.build.bytes = 92000001; }),
  '08-a-part-over-part-bytes-max': M(m => { m.partBytesMax = 30000000; }),
  '09-part-bytes-max-over-40000000': M(m => { m.partBytesMax = 40000001; }),
  '10-two-parts-one-name-ignoring-case': M(m => { m.parts[1].name = m.parts[0].name.toUpperCase(); }),
  '11-a-device-name': M(m => { m.parts[2].name = 'com1.zip'; }),
  '12-named-release-manifest': M(m => { m.parts[2].name = 'Release-Manifest.json'; }),
  '13-named-like-a-note': M(m => { m.parts[2].name = 'Complete-' + OWN + '.json'; }),
  '14-a-folder-in-a-name': M(m => { m.parts[2].name = 'build/part.003'; }),
  '15-a-version-with-a-space': M(m => { m.version = '0.1.0 build 42'; }),
  '16-a-build-number-of-10-digits': M(m => { m.version = '0.1.0-build.1234567890'; }),
  '17-a-commit-in-capitals': M(m => { m.commit = m.commit.toUpperCase(); }),
  '18-100-parts': M(m => { m.parts = Array.from({ length: 100 }, (_, k) => ({ name: 'p.' + String(k + 1).padStart(3, '0'), bytes: 1, sha256: hex('p' + k, 64) })); m.build.bytes = 100; }),
  '19-no-parts': M(m => { m.parts = []; }),
  '20-the-pack-named-as-a-part': M(m => { m.pack = Object.assign(C(PACK), { name: m.parts[0].name }); }),
  '21-over-65536-bytes': padTo(M(), 65537),
  '22-a-byte-order-mark': Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), M()]),
  '23-a-key-twice': Buffer.from(M().toString('utf8').replace('"formatVersion": 1,', '"formatVersion": 1,\n  "formatVersion": 1,'), 'utf8'),
  '24-a-name-ending-in-a-dot': M(m => { m.parts[2].name = 'part3.'; }),
  '25-a-pack-without-its-build-sha256': M(m => { m.pack = C(PACK); delete m.pack.appliesToBuildSha256; }),
  '26-a-sha256-in-capitals': M(m => { m.parts[0].sha256 = m.parts[0].sha256.toUpperCase(); }),
  '27-a-pack-for-its-own-version': M(m => { m.pack = Object.assign(C(PACK), { appliesTo: V }); }),
  '29-a-leading-zero': M(m => { m.version = '01.2.3-build.1'; }),
  '30-no-build-number': M(m => { m.version = '1.0.0'; }),
  '31-a-build-number-with-a-leading-zero': M(m => { m.version = '0.1.0-build.042'; }),
  '32-the-build-named-as-a-part': M(m => { m.build.name = m.parts[1].name.toUpperCase(); }),
  '33-the-build-named-as-the-pack': M(m => { m.pack = C(PACK); m.build.name = PACK.name; }),
  '34-a-version-not-ending-in-a-build-number': M(m => { m.version = '0.1.0-rc.1'; }),
  '28-the-whole-build-of-99-parts': M(m => { m.parts = Array.from({ length: 99 }, (_, k) => ({ name: 'p.' + String(k + 1).padStart(3, '0'), bytes: 1, sha256: hex('p' + k, 64) })); m.build.bytes = 99; })
};

// ---------- notes ----------
// One version folder per case: its manifest and this machine's note. `folder` is the folder's name.
const GOOD = print(MANIFEST);
// A key given as undefined is left out (case 03: no mode).
const note = (o = {}) => { const n = Object.assign({
  format: 'piraiders-courier-update', formatVersion: 1, installationId: OWN, version: V, commit: MANIFEST.commit, kind: 'full',
  buildSha256: MANIFEST.build.sha256, manifestSha256: sha(GOOD), appliesTo: null, mode: 'fast', now: false,
  completedAt: '2026-12-04T14:05:00Z'
}, o); for (const k of Object.keys(n)) if (n[k] === undefined) delete n[k]; return n; };
const N = (o, opts = {}) => ({ folder: opts.folder || V, manifest: opts.manifest || GOOD,
  note: opts.raw ? opts.raw : print(sign(note(o), opts.keyId, opts.secret)) });
const signedThen = (o, change) => { const n = sign(note(o)); change(n); return print(n); };
const v43 = M(m => { m.version = '0.1.0-build.43'; });

const notes = {
  '01-fast': N(),
  '02-safe-and-update-now': N({ mode: 'safe', now: true }),
  '03-no-mode-is-safe': N({ mode: undefined }),
  '04-an-unknown-mode-is-safe': N({ mode: 'later' }),
  '05-at-4096-bytes': { folder: V, manifest: GOOD, note: padTo(print(sign(note())), 4096) },
  '06-over-4096-bytes': { folder: V, manifest: GOOD, note: padTo(print(sign(note())), 4097) },
  '07-a-key-twice': { folder: V, manifest: GOOD, note: Buffer.from(print(sign(note())).toString('utf8').replace('"now": false,', '"now": false,\n  "now": true,'), 'utf8') },
  '08-an-engine-note': N({ format: 'piraiders-engine-update' }),
  '09-format-version-2': N({ formatVersion: 2 }),
  '10-an-extra-key': N({ note: 'x' }),
  '11-full-with-applies-to': N({ appliesTo: '0.1.0-build.41' }),
  '12-a-date-that-does-not-exist': N({ completedAt: '2026-02-30T14:05:00Z' }),
  '13-an-installation-id-in-capitals': N({ installationId: OWN.toUpperCase() }),
  '14-a-mode-that-is-not-text': N({ mode: 5 }),
  '15-another-machines-note': N({ installationId: OTHER }),
  '16-folder-is-not-the-version': N({}, { folder: '0.1.0-build.41' }),
  '17-a-retired-key': N({}, { keyId: 'k2', secret: KEYS.k2 }),
  '18-changed-after-signing': N({}, { raw: signedThen({ mode: 'safe' }, n => { n.mode = 'fast'; }) }),
  '19-not-the-manifest-in-the-folder': N({ manifestSha256: hex('another manifest', 64) }),
  '20-not-the-build-the-manifest-names': N({ buildSha256: hex('build 42 other', 64) }),
  '21-an-engine-manifest-in-the-folder': (() => { const m = M(x => { x.format = 'piraiders-engine-release'; }); return N({ manifestSha256: sha(m) }, { manifest: m }); })(),
  '22-a-pack': N({ kind: 'pack', appliesTo: '0.1.0-build.41' }),
  '23-a-manifest-of-another-version': N({ manifestSha256: sha(v43) }, { manifest: v43 }),
  '24-a-pack-without-applies-to': N({ kind: 'pack' }),
  '25-no-manifest-in-the-folder': Object.assign(N(), { manifest: null }),
  '26-the-right-secret-under-another-key-id': N({}, { keyId: 'k2', secret: KEYS.k3 }),
  '27-not-the-commit-the-manifest-names': N({ commit: hex('commit 41', 40) })
};

function write(out) {
  const put = (p, b) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, b); };
  put(path.join(out, 'context.json'), print(CONTEXT));
  for (const [c, b] of Object.entries(manifests)) put(path.join(out, 'manifests', c, 'release-manifest.json'), b);
  for (const [c, x] of Object.entries(notes)) {
    const dir = path.join(out, 'notes', c, x.folder);
    if (x.manifest) put(path.join(dir, 'release-manifest.json'), x.manifest);
    put(path.join(dir, 'complete-' + OWN + '.json'), x.note);
  }
}

if (require.main === module) write(process.argv[2] || path.join(__dirname, '..', 'docs', 'contract', 'fixtures', 'updates'));
module.exports = { write, jcs, sign, KEYS, OWN, OTHER, CONTEXT, MANIFEST };
