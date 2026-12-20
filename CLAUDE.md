# PiRaiders Courier · Node 22.23.5

Find locations with `node tools/find.cjs --defs holdState gameOn` (substitute names). Pass one symbol without --defs for usage and tests, or path:line for context.

Iterate with `node tools/dev.cjs --quick` on the diff or pass paths for primary tests only. Filter one test file with `--match="literal text"`. Add a regression. Run `node tools/dev.cjs --full` before app handoff. Report failures and skips.

Read DEPLOYMENT.md for releases and updates. Use temporary folders. Preserve exact fixtures and pins. Verify Windows separately. No live shares or signing keys. Keep private history, exports, student data, credentials and logs out.
