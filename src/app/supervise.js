'use strict';
// Keeps one worker running for the watcher (row C-010). fork() starts a worker (a ChildProcess, or throws); when it
// exits, or never started (a spawn failure emits only 'error', never 'exit'), the next start waits as
// src/core/watch.js says. Each worker is counted gone once, whichever of 'error' and 'exit' comes first.
// An 'error' from a worker that did start (a failed send or kill) is not a death: its 'exit' says when it ends.
const watch = require('../core/watch.js');

function supervisor({ fork, log, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout }) {
  let worker = null, stopping = false, restarts = 0, timer = null, state = watch.startState();

  function start() {
    timer = null;
    if (stopping) return;
    const started = now();
    let child = null, gone = false;
    const onGone = (code, exitCode) => {
      if (gone) return;
      gone = true;
      if (worker === child) worker = null;
      if (stopping) return;
      const next = watch.afterExit(state, started, now());
      state = next.state;
      restarts++;
      log(code, exitCode, next.delayMs);
      timer = setTimer(start, next.delayMs);
    };
    try { child = fork(); } catch { child = null; }
    if (!child) return onGone('WORKER_SPAWN_FAILED', 0);
    worker = child;
    child.on('error', () => { if (!child.pid) onGone('WORKER_SPAWN_FAILED', 0); });
    child.on('exit', code => onGone('WORKER_EXIT', typeof code === 'number' && code >= 0 ? code : 0));
  }

  function send(msg) {
    if (worker) try { worker.send(msg); } catch { /* restarting */ }
  }

  // Ends the worker (quit, then kill after 3 s) and calls done once it has gone; no restart after this.
  function stop(done) {
    if (stopping) return;
    stopping = true;
    if (timer) { clearTimer(timer); timer = null; }
    if (!worker) return done();
    const w = worker;
    w.once('exit', () => done());
    send({ type: 'quit' });
    const t = setTimer(() => { try { w.kill(); } catch { /* gone */ } }, 3000);
    if (t && t.unref) t.unref();
  }

  const status = () => ({ workerPid: worker && worker.pid ? worker.pid : null, restarts, stopping });
  return { start, send, stop, status };
}

module.exports = { supervisor };
