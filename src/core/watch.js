'use strict';
// The watcher's restart rule (docs/PLAN.md decision F, row C-010): when the worker exits, start it again after a
// short wait that grows while it keeps dying quickly, and starts small again once it has run a while.
// Pure: the times are passed in.

const DELAYS_MS = Object.freeze([1000, 2000, 5000, 10000, 30000, 60000]);
const RAN_LONG_ENOUGH_MS = 60000;

const startState = () => ({ quickExits: 0 });

// state: what the last exits left; startedMs/exitedMs: this worker's start and exit. Returns the new state and how
// long to wait before the next start. A worker that ran a minute or more counts as healthy: the next wait is the
// shortest again. The wait never goes past the last step, and the watcher never gives up (a show machine has nobody
// watching it; the Scheduler notices a machine silent for 2 hours).
function afterExit(state, startedMs, exitedMs) {
  const ran = exitedMs - startedMs;
  const quick = !(ran >= RAN_LONG_ENOUGH_MS);
  const quickExits = quick ? Math.min((state && state.quickExits) || 0, DELAYS_MS.length - 1) + 1 : 1;
  return { state: { quickExits: quick ? quickExits : 0 }, delayMs: DELAYS_MS[quickExits - 1] };
}

module.exports = { DELAYS_MS, RAN_LONG_ENOUGH_MS, startState, afterExit };
