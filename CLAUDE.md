# PiRaiders Courier · Node 22.23.5

In this repo, start with `node tools/find.cjs holdState` (substitute your symbol or phrase). Pass a returned path:line for nearby code. Read only what the task needs.

Use `node tools/dev.cjs` for the current diff, or pass paths for one iteration. Add a focused regression. Before handoff run `node tools/dev.cjs --full` for app changes. Report failures and skips.

Read DEPLOYMENT.md for releases and updates. Use temporary folders. Preserve exact fixtures and pins. Verify Windows separately. No live shares or signing keys. Keep private history, exports, student data, credentials and logs out.

For new Courier work use Sonnet 5.6 Medium for scoped features, fixes, UI and tests. Use Sonnet Low for mechanical edits, Opus Low for cross-module diagnosis with a clear test, and Opus Medium for unsafe file operations, concurrency, rollback or release decisions. Risk takes priority. After one failed fix, hand a reproducible Sonnet blocker to Opus Medium once with the test and attempted fix. Exclude flaky checks and infrastructure failures. Keep one owner and all required checks.
