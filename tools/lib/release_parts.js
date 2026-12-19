'use strict';
// Row C-038: the Windows build cut into parts of at most 40,000,000 bytes with its release manifest
// (docs/contract/updates.md M1-M5, format 1, no pack: U2), and the check that a release carries exactly those files
// (U1: release-manifest.json and each file under exactly its manifest name, nothing else). The manifest is checked
// with the courier's own reader (src/core/update.js readManifest) and the contract's schema, so CI never publishes a
// manifest a courier machine or the Scheduler would refuse. Fixed codes only; no path is kept in the manifest.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const up = require('../../src/core/update.js');

const ROOT = path.join(__dirname, '..', '..');
const NM = path.join(ROOT, 'vendor', 'node_modules');
const SCHEMA = path.join(ROOT, 'src', 'core', 'contract', 'release-manifest.schema.json');
const PARTS_MAX = 99;
const CHUNK = 1 << 20;
const COMMIT = /^[0-9a-f]{40}$/;

function fail(code) { return Object.assign(Error(code), { code }); }

// release-manifest.schema.json through Ajv 2020 + formats, set up as src/machine/boardlist.js sets the board list's.
function manifestValidator() {
  const Ajv2020 = require(path.join(NM, 'ajv', 'dist', '2020')), addFormats = require(path.join(NM, 'ajv-formats'));
  const ajv = new Ajv2020({ strictSchema: true, strictTypes: false, strictTuples: false, allErrors: false, ownProperties: true,
    coerceTypes: false, useDefaults: false, removeAdditional: false, validateFormats: true });
  ajv.addKeyword({ keyword: 'x-contract', schemaType: 'string', valid: true });
  addFormats(ajv, { mode: 'full', formats: ['date-time'] });
  const validate = ajv.compile(JSON.parse(fs.readFileSync(SCHEMA, 'utf8')));
  return doc => validate(doc) === true;
}

// The recommended names (U1): the build, and its parts `….zip.001`, `….zip.002`, ….
const buildName = version => 'piraiders-courier-' + version + '-win-x64.zip';
const partName = (version, i) => buildName(version) + '.' + String(i).padStart(3, '0');

// The manifest's bytes as published: JSON, two-space indent, one final newline. Refused unless the courier's reader
// takes them (M1-M5).
function manifestBytes(manifest, valid = manifestValidator()) {
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  if (!up.readManifest(bytes, valid).ok) throw fail('RELEASE_MANIFEST_INVALID');
  return bytes;
}

/**
 * Cut `build` (the zipped `PiRaiders Courier` folder) into parts in a new folder `outDir` and write
 * release-manifest.json there → the manifest. The parts are the only other files in `outDir`.
 */
function splitBuild(build, outDir, { version, commit, partBytes = up.PART_BYTES_MAX } = {}) {
  if (typeof version !== 'string' || !up.VERSION_RE.test(version)) throw fail('RELEASE_VERSION_INVALID');
  if (typeof commit !== 'string' || !COMMIT.test(commit)) throw fail('RELEASE_COMMIT_INVALID');
  if (!Number.isSafeInteger(partBytes) || partBytes < 1 || partBytes > up.PART_BYTES_MAX) throw fail('RELEASE_PART_SIZE_INVALID');
  let stat;
  try { stat = fs.lstatSync(build); } catch { throw fail('RELEASE_BUILD_INVALID'); }
  if (!stat.isFile() || stat.size === 0 || path.basename(build) !== buildName(version)) throw fail('RELEASE_BUILD_INVALID');
  if (Math.ceil(stat.size / partBytes) > PARTS_MAX) throw fail('RELEASE_BUILD_TOO_LARGE');
  if (fs.existsSync(outDir)) throw fail('RELEASE_OUTPUT_EXISTS');
  const valid = manifestValidator();
  fs.mkdirSync(outDir, { recursive: true });
  const whole = crypto.createHash('sha256'), parts = [];
  const input = fs.openSync(build, 'r');
  const buffer = Buffer.allocUnsafe(Math.min(CHUNK, partBytes));
  try {
    let left = stat.size;
    while (left > 0) {
      const name = partName(version, parts.length + 1), size = Math.min(partBytes, left), hash = crypto.createHash('sha256');
      const output = fs.openSync(path.join(outDir, name), 'wx');
      try {
        for (let done = 0; done < size;) {
          const read = fs.readSync(input, buffer, 0, Math.min(buffer.length, size - done), null);
          if (read <= 0) throw fail('RELEASE_BUILD_INVALID');
          const chunk = buffer.subarray(0, read);
          hash.update(chunk); whole.update(chunk);
          fs.writeSync(output, chunk);
          done += read;
        }
      } finally { fs.closeSync(output); }
      parts.push({ name, bytes: size, sha256: hash.digest('hex') });
      left -= size;
    }
    const manifest = { format: up.RELEASE_FORMAT, formatVersion: 1, version, commit,
      build: { name: buildName(version), bytes: stat.size, sha256: whole.digest('hex') }, partBytesMax: partBytes, parts };
    fs.writeFileSync(path.join(outDir, up.MANIFEST_NAME), manifestBytes(manifest, valid), { flag: 'wx' });
    return manifest;
  } catch (error) {
    fs.rmSync(outDir, { recursive: true, force: true });
    throw error;
  } finally { fs.closeSync(input); }
}

/**
 * Whether a release's assets (GitHub's list: { name, size, state, digest }) are exactly the manifest's files (U1): the
 * manifest itself (`manifestFile`: { size, sha256 }) and every part at its size, all uploaded, nothing else. Where GitHub
 * gives an asset's `digest` (`sha256:<hex>`, on newer releases), it must be the file's SHA-256; an asset without one is
 * checked by size here and by SHA-256 on every machine and in the Scheduler (M3). → a fixed code.
 */
function assetsMatch(manifest, manifestFile, assets) {
  if (!Array.isArray(assets) || !manifestFile) return 'RELEASE_ASSETS_INVALID';
  const want = new Map([[up.MANIFEST_NAME, { bytes: manifestFile.size, sha256: manifestFile.sha256 }]]
    .concat(manifest.parts.map(p => [p.name, p])));
  if (assets.length !== want.size) return 'RELEASE_ASSETS_MISMATCH';
  for (const a of assets) {
    const w = a && want.get(a.name);
    if (!w || a.state !== 'uploaded' || w.bytes !== a.size) return 'RELEASE_ASSETS_MISMATCH';
    if (a.digest !== undefined && a.digest !== null && a.digest !== 'sha256:' + w.sha256) return 'RELEASE_ASSETS_MISMATCH';
    want.delete(a.name);
  }
  return want.size === 0 ? 'RELEASE_ASSETS_OK' : 'RELEASE_ASSETS_MISMATCH';
}

module.exports = { PARTS_MAX, buildName, partName, manifestValidator, manifestBytes, splitBuild, assetsMatch };
