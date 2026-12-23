'use strict';
// The courier's first process (docs/PLAN.md decision F, row C-010). The Startup folder shortcut runs
// `node.exe watcher.js --detach`: that copy starts the real watcher with no window and ends at once. The watcher
// becomes the one courier for this user (src/app/instance.js; a second start only asks the first to show its
// window), starts the worker and starts it again whenever it exits or fails to start (src/app/supervise.js).
// "quit" on the channel (the installer and uninstaller send it) stops the worker and the watcher.
const cp = require('child_process'), fs = require('fs'), path = require('path');
const settings = require('../machine/settings.js');
const { supervisor } = require('./supervise.js');
const instance = require('./instance.js');
const { logger } = require('./log.js');

const WORKER = path.join(__dirname, 'worker.js');

if (process.argv.includes('--detach')) {
  const args = process.argv.slice(1).filter(a => a !== '--detach');
  cp.spawn(process.execPath, args, { detached: true, windowsHide: true, stdio: 'ignore' }).unref();
  process.exit(0);
}

const dir = settings.settingsDir(process.env);
if (!dir) { console.log('NO_LOCALAPPDATA'); process.exit(2); }
fs.mkdirSync(dir, { recursive: true });
const log = logger(dir);

let shows = 0;
const sup = supervisor({
  log,
  // The first worker of this watcher gets --first: it may open the guided setup (row C-019); restarts never do.
  // More file threads than Node's 4: a read Google Drive never answers keeps one (src/machine/boardlist.js observeFile).
  fork: () => cp.fork(WORKER, sup && sup.status().restarts === 0 ? ['--first'] : [], { windowsHide: true, env: { ...process.env, UV_THREADPOOL_SIZE: '16' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }),
});

function stop(server) {
  if (sup.status().stopping) return;
  log('QUIT');
  sup.stop(() => server.close(() => process.exit(0)));
  setTimeout(() => process.exit(0), 6000).unref();
}

(async () => {
  let server = null;
  const got = await instance.serve(dir, cmd => {
    if (cmd === 'show') {
      shows++;
      log('SHOW');
      sup.send({ type: 'show' });
    }
    if (cmd === 'quit') setImmediate(() => stop(server));
    return Object.assign({ ok: true, watcherPid: process.pid, shows }, sup.status());
  });
  if (got.running) {
    await instance.ask(dir, 'show');
    console.log('ALREADY_RUNNING');
    process.exit(0);
  }
  server = got.server;
  log('WATCHER_START');
  console.log('STARTED');
  sup.start();
})().catch(() => { log('WATCHER_FAILED'); process.exit(1); });
