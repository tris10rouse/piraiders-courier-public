# PiRaiders Courier · Node 22.23.5

Find definitions with `node tools/find.cjs --defs holdState gameOn` or line numbers with `node tools/find.cjs --in src/core/boardlist.js readList severalFiles`. Use native Read with offset and limit before Edit. Re-read after external changes.

Iterate with `node tools/dev.cjs --quick` on the diff or pass paths for primary tests only. Filter one test file with `--match="literal text"`. Add a regression. Run `node tools/dev.cjs --full` before app handoff. Report failures and skips.

Read DEPLOYMENT.md for releases and updates. Use temporary folders. Preserve exact fixtures and pins. Verify Windows separately. No live shares or signing keys. Keep private history, exports, student data, credentials and logs out.
