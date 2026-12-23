'use strict';
// One thing at a time: each fn starts once the one before has ended, whether that worked or not.
function createLock() {
  let chain = Promise.resolve();
  return fn => { const run = chain.then(() => fn()); chain = run.then(() => {}, () => {}); return run; };
}

module.exports = { createLock };
