'use strict';
// The uninstaller's checks (row C-010), run by Uninstall.cmd with the installed Node:
//   node uninstall.js           stop the courier, remove its Startup shortcut; Uninstall.cmd then removes the folder
//   node uninstall.js --remove  also remove the folder here (not Windows: there the running node.exe is inside it)
// It removes only what the installer made: the courier's own folder (checked: the expected place, the installer's
// marker file in it) and the one shortcut named "PiRaiders Courier.lnk". Prints fixed codes only.
const fs = require('fs'), path = require('path');
const shortcut = require('./shortcut.js');
const { stopRunning, courierDir, MARKER } = require('./install.js');
const instance = require('../src/app/instance.js');

// dir: the folder this uninstaller sits in (…\PiRaiders Courier, from …\program\app\packaging).
async function uninstall({ dir, env = process.env, remove = false }) {
  const expected = courierDir(env), startup = shortcut.startupDir(env);
  if (!expected || !startup) return { ok: false, code: 'NO_PROFILE_FOLDER' };
  if (path.resolve(dir).toLowerCase() !== path.resolve(expected).toLowerCase() || !fs.existsSync(path.join(dir, MARKER)))
    return { ok: false, code: 'FOLDER_NOT_OURS' };
  if (!(await stopRunning(dir, instance))) return { ok: false, code: 'STILL_RUNNING' };
  fs.rmSync(path.join(startup, shortcut.NAME), { force: true });
  if (remove) fs.rmSync(dir, { recursive: true, force: true });
  return { ok: true, code: 'STOPPED' };
}

module.exports = { uninstall };

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.some(a => a !== '--remove')) { console.log('BAD_ARGUMENT'); process.exit(1); }
  const remove = args.includes('--remove');
  if (remove && process.platform === 'win32') { console.log('BAD_ARGUMENT'); process.exit(1); }
  uninstall({ dir: path.resolve(__dirname, '..', '..', '..'), remove })
    .then(r => { console.log(r.code); process.exit(r.ok ? 0 : 1); })
    .catch(() => { console.log('UNINSTALL_FAILED'); process.exit(1); });
}
