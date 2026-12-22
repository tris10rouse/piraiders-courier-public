# PiRaiders Courier · Node 22.23.5

Find definitions with `node tools/find.cjs --defs holdState gameOn` or line numbers with `node tools/find.cjs --in src/core/boardlist.js readList severalFiles`. Use native Read with offset and limit before Edit. Re-read after external changes.

Iterate with `node tools/dev.cjs --quick` on the diff or pass paths for primary tests only. Filter one test file with `--match="literal text"`. Add a regression. Run `node tools/dev.cjs --full` before app handoff. Report failures and skips.

Read DEPLOYMENT.md for releases and updates. Use temporary folders. Preserve exact fixtures and pins. Verify Windows separately. No live shares or signing keys. Keep private history, exports, student data, credentials and logs out.

For new Courier work, honor explicit model and effort choices in the task or Project instructions. Otherwise default to Sonnet 5.6 Medium for scoped features, fixes, UI and tests. Other defaults are Sonnet Low for mechanical edits, Opus Low for cross-module diagnosis with a clear test, and Opus Medium for unsafe file operations, concurrency, rollback or release decisions. Within these defaults, risk takes priority. After one failed fix, hand a reproducible Sonnet blocker to Opus Medium once with the test and attempted fix. Exclude flaky checks and infrastructure failures. Keep one owner and all required checks.

Open work lives in GitHub Issues, and nowhere else. A direct request from the owner comes first. Otherwise list only ready titles with `gh api "repos/{owner}/{repo}/issues?labels=ready&assignee=none&per_page=30" --jq '.[]|"\(.number) \(.title)"'`, pick one and read only that issue. Assign it to the owner's login before starting, so no other session takes it, and unassign it if you stop. Put `Closes #N` in the PR. After it merges, move any issue on its “Unblocks” line from `blocked` to `ready` once nothing else blocks it. Leave `blocked` and `needs-owner` issues alone until then. File newly found work as one short issue without private details. Never add queue files, trackers or recurring backlog scans.
