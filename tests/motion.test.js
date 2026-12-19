'use strict';
// C-036: his words (Dec 4, 2026): "Let's remove the consideration for 'anyone who turns motion off' from all aspects
// of the code and rules. I'm the only one who uses the app." The window moves the same whatever the computer's
// reduce-motion setting is, so no rule in src/ asks for it.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');

const ROOT = path.join(__dirname, '..');

function files(dir) {
  const out = [];
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...files(rel));
    else out.push(rel);
  }
  return out;
}

test('his words: nothing in src/ asks for the computer\'s reduce-motion setting', () => {
  const all = files('src');
  assert.ok(all.some(f => f.endsWith('window.html')), 'the walk reaches the window');
  const hits = all.filter(f => /prefers-reduced-motion/i.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  assert.deepEqual(hits, []);
});

test('his words: the Saved fade in the window\'s header still fades', () => {
  const html = fs.readFileSync(path.join(ROOT, 'src/app/ui/window.html'), 'utf8');
  assert.match(html, /header \.saved \{[^}]*transition: opacity/);
});
