#!/usr/bin/env node
// ADR: docs/adr/contract-fixtures.md
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

function check(root, engine) {
  const dir = path.join(root, 'vendor/engine'), pinFile = path.join(dir, 'PIN.json'), problems = [], changed = [];
  const pin = fs.existsSync(pinFile) ? JSON.parse(fs.readFileSync(pinFile, 'utf8')) : { files: {} };
  const files = pin.files || {};
  const onDisk = fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true })
    .filter(f => fs.statSync(path.join(dir, f)).isFile() && f !== 'PIN.json' && f !== 'README.md').map(f => f.split(path.sep).join('/')) : [];
  for (const f of onDisk) if (!files[f]) problems.push(f + ': not in PIN.json');
  for (const [f, p] of Object.entries(files)) {
    const local = path.join(dir, f);
    if (!fs.existsSync(local)) { problems.push(f + ': in PIN.json but missing'); continue; }
    if (sha(fs.readFileSync(local)) !== p.sha256) problems.push(f + ': changed since pinned (pin it again with its reason)');
    if (!p.from || !/^[0-9a-f]{40}$/.test(p.commit || '') || !/^[0-9a-f]{64}$/.test(p.originalSha256 || '')) problems.push(f + ': pin needs from, commit and originalSha256');
    if (engine && p.from) {
      const orig = path.join(engine, p.from);
      if (!fs.existsSync(orig)) changed.push(f + ': the Engine no longer has ' + p.from);
      else if (sha(fs.readFileSync(orig)) !== p.originalSha256) changed.push(f + ': the Engine changed ' + p.from);
    }
  }
  return { problems, changed, count: Object.keys(files).length };
}

module.exports = { check };

if (require.main === module) {
  const i = process.argv.indexOf('--engine');
  const r = check(path.join(__dirname, '..'), i > 0 ? process.argv[i + 1] : null);
  if (r.changed.length) console.log(r.changed.join('\n'));
  if (r.problems.length) { console.log(r.problems.join('\n')); process.exit(1); }
  console.log('pins: ok (' + r.count + ' files)' + (r.changed.length ? ', ' + r.changed.length + ' changed in the Engine' : ''));
  process.exit(r.changed.length && i > 0 ? 4 : 0);
}
