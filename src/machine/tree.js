'use strict';
// Program folders on disk (rows C-010, C-039): a plain recursive copy, and putting the version before back when an
// update was cut off between its two renames. Codes only, never a path (hard rule 3).
const fs = require('fs'), path = require('path');
const store = require('./store.js');

// A plain recursive copy (files and folders only). Not fs.cpSync: on Windows, Node 22's cpSync ended the process
// (0xC0000409, no message) when the folder path held non-ASCII letters (Windows CI, Dec 2, 2026).
function copyTree(from, to, keep = () => true) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (!keep(a)) continue;
    if (e.isDirectory()) copyTree(a, b, keep);
    else if (e.isFile()) fs.copyFileSync(a, b);
  }
}

// The same copy with every file flushed to the disk, a file at a time so the courier keeps answering: a power cut soon
// after an update must not leave a new version whose files are empty (nothing would start to go back to the old one).
async function copyTreeSafe(from, to) {
  await fs.promises.mkdir(to, { recursive: true });
  for (const e of await fs.promises.readdir(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) await copyTreeSafe(a, b);
    else if (e.isFile()) { await fs.promises.copyFile(a, b); await store.flushFile(b); }
  }
}

// An update renames `program` to `program.old`, then `program.new` to `program`. Cut off between the two (power lost,
// the process killed), there is no `program` and the version before is in `program.old`: it is put back. Start.cmd
// (the Startup shortcut's) does the same at sign-in. true when it put it back.
function restoreProgram(dir, rename = fs.renameSync) {
  const program = path.join(dir, 'program'), old = program + '.old';
  if (fs.existsSync(program) || !fs.existsSync(path.join(old, 'app'))) return false;
  rename(old, program);
  return true;
}

module.exports = { copyTree, copyTreeSafe, restoreProgram };
