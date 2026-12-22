# PiRaiders Courier

Courier copies broadcast media from a shared folder to Windows playback machines. It checks the media list, respects game holds and produces status reports.

## Check the source

Use Node 22.23.5 and run `npm run check`. The repository includes the pinned runtime dependencies in `vendor/`. The check runs the application tests and verifies the Engine pins and sample media lists. Some Windows cases skip on Linux.

For product changes and pushes to main, the read-only GitHub workflow runs the same checks on Linux and Windows. Windows also builds an isolated package, splits the ZIP and verifies its manifest. A green push to main that changes the app is then published as a release. See [Deployment](DEPLOYMENT.md).

## Short development loop

| From the repo root | What you get |
| --- | --- |
| `node tools/find.cjs --in src/core/boardlist.js readList severalFiles` | Line numbers for multiple literal searches in one file. Use a directory like `docs/contract` to search several files. |
| `node tools/find.cjs --defs holdState gameOn` | Likely code definitions for up to 12 case-sensitive names in one scan. Shows up to three locations per name with counts for extras. |
| `node tools/find.cjs holdState` | Literal, case-insensitive matches grouped by likely definitions, usage and tests. Counts show truncation. |
| `node tools/find.cjs src/core/hold.js:12` | Up to 17 numbered lines. For long lines or omitted matches, open the original. |
| `node tools/find.cjs --files` | A source inventory. Use `git grep` for docs, vendor code and fixtures. |
| `node tools/dev.cjs --plan` | Checks selected from the merge base with local `origin/main`, including tracked, staged and untracked work. Fetch main first if stale. |
| `node tools/dev.cjs` | Run that plan with short output. Empty or uncertain diffs default to the full check. |
| `node tools/dev.cjs --quick src/core/hold.js` | Run the primary test suite for a known module during editing. Omit paths to use the current diff. Add `--plan` to preview. |
| `node tools/dev.cjs --quick tests/self_update.test.js --match="I2:"` | Run one file filtered by literal case-sensitive test name text. Fails if no test passes, including when all matches are skipped. |
| `node tools/dev.cjs src/app/tray.ps1` | Check only the named paths during an edit. Other changes are outside this run. |
| `node tools/dev.cjs --full` | Run `npm run check` with a compact result. |

Use `--quick` for early feedback only. It selects primary tests for known core and machine modules, including copying and game holds. Integration checks may be omitted. Unknown inputs still select the full suite. Without `--quick`, copying, game holds and updates select full validation. Run `--full` before handing off app changes. Failures include a bounded excerpt and a local temporary log. Keep raw logs private.

In pull requests, only isolated README or Claude guide edits, the two local tools and standalone test files can use shorter CI. The workflow checks the merged diff against its first parent. Product changes, unknown paths, missing bases, deletions, manual runs and main keep full validation.

With `--in`, quote each phrase separately. Search up to eight case-insensitive terms. The output groups consecutive lines and counts omitted matches after 96 lines per term in a single file, or 12 lines per file across four files for directories. Use `.` for all searchable sources and tracked project documentation. Open the relevant lines with Claude Code’s Read tool before editing. For a broad review, start with `git diff --stat` and use `git diff -U1 -- path` to inspect each relevant change.

## Scope

This development copy includes the app, packaging source, exchange contracts, test vectors, release checks and vendored dependencies. Keys in the test vectors are public examples. Never reuse them to sign real files. The original coordination tools, private queue and live service configuration are excluded. Release binaries are on the Releases page, not in the tree. Historical references in source comments may point to omitted documents.

Use isolated test folders. Never connect a review build to a live media share or production playback system. Third-party notices remain with their respective files. No new license is granted for the project.
