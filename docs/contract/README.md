# The courier's contracts

**1.0, frozen (Dec 2, 2026).** Agreed against the Scheduler and the Engine (row C-013); a change is a new version, never an
edit. Draft 0.2 folded
in what reading the Scheduler's and the Engine's code showed, draft 0.3 and 1.0 what the side reviews found: `AGREEMENT.md` lists, for each side, what it can produce or
consume as written and each amendment with its reason and source file.

| Contract | Text | Schema |
|---|---|---|
| Board lists `piraiders-board-list/1` (`To Boards/<boardKey>/list.json`) | `board-list.md` (P1–P7, L1–L12; the colours file) | `board-list.schema.json`, `colours.schema.json` |
| A TriCaster's or 3Play's own list (contract 1.3; the same schema, agreed with the Scheduler, whose copy is `docs/engine/courier/machine-list.md`) | `machine-list.md` (O1–O7) | `board-list.schema.json` |
| The whole season on every list (contract 1.4; the same schema, the Scheduler's copy is `docs/engine/courier/season-list.md`) | `season-list.md` (N1–N6) | `board-list.schema.json` |
| The schools' names for an Engine `piraiders-board-schools/1` (contract 1.5; the Scheduler's copy is `docs/engine/courier/school-names.md`) | `school-names.md` (H1–H5) | `school-names.schema.json` |
| Files stay on the machine for the season (contract 1.6; the same schema) | `season-files.md` (K1–K6) | `board-list.schema.json` |
| The files marked to stay on the machine `piraiders-stay/1` (contract 1.7) | `stay.md` (Y1–Y6) | none: its members are in the text |
| Which machine a pairing code is for `piraiders-paired/1` (`From Engine/paired.json`, Dec 30, 2026) | the Scheduler's `docs/engine/R-176-engine-contract.md` 8.2, "Which PC a code is for"; read by `src/core/paired.js` | none: its members are in the text |
| Engine reports version 2 `piraiders-engine-report/2` | `report-2.md` (R1–R12 amended, D1–D6) | `report-2.schema.json` |
| Engine reports version 3 `piraiders-engine-report/3` (contract 1.1, frozen) | `report-3.md` (`button_check` only; B1–B3) | `report-3.schema.json` |
| Courier updates: release manifest `piraiders-courier-release/1` and the update note `piraiders-courier-update/1` (format 1, agreed (Dec 4, 2026); row C-037) | `updates.md` (U1-U6, M1-M5, N1-N8, I1-I7; its agreement is its § 7) | `release-manifest.schema.json`, `update-note.schema.json` |
| The agreement with the Scheduler and the Engine | `AGREEMENT.md` (S1–S11, E1–E6; draft 0.3: S-a–S-h, E-a–E-f; 1.1) | |

Version 1 of the reports stays frozen in the Scheduler (`docs/engine/R-176-engine-contract.md` section 8). Agreed with
the Scheduler (its row Q-038 mirrors this in its `docs/engine/`) and the Engine (its courier-module row) before code
depends on it; frozen at 1.0 on Dec 2. The Scheduler (Q-038) and the Engine (Q-065) build to 1.0 and prove it with
`fixtures/`; a real mismatch found then is version 1.1, agreed the same way. After that a change is a new version.

## Fixtures

`fixtures/` (everything made up): `board-lists/<case>/list.json` and `reports/<case>/<installationId>/<file>` are written
by `node tools/contract_fixtures.js` (with `colours/<case>/colours.json` and `school-names/<case>/schools.json`; reports compact, except 28 printed as the Engine prints); each `expected.json` is written by hand from the text and says why. Reports are
signed in mode B with `reports/context.json`'s made-up key `k2` (`k1` retired). A repository passes the fixtures when its
own reader gives every case's `result` (a colours case: `valid`; and, for an applied list, `clearsPrevious` and each entry's `savedAs` or
`refused`). `tests/contract.test.js` checks them here with a test-only reference reader.

`fixtures/from-scheduler/<case>/list.json` (C-032) are not this repository's: the Scheduler's own publisher wrote them
from its made-up test data (`node tools/scheduler_lists.js write <scheduler checkout>`); `SOURCE.json` records the
Scheduler commit and each list's SHA-256, and `tools/check.sh` fails when one no longer matches.
`tests/scheduler_lists.test.js` reads each with the courier's real reader and plans it with the pass's own decisions.

| Board list cases | | Report cases | |
|---|---|---|---|
| 01 | applied: every kind of entry | 01–06, 34, 35 | applied: each new kind; a button name with backslashes; a heartbeat before any board |
| 02, 03, 27 | several-file button / one saved name twice (L10) | 07, 08 | the Engine in version 2 (07: a version 1 kind, SCHEMA_INVALID) |
| 04 | UNKNOWN_VERSION (L2) | 09, 28 | applied: names beyond ASCII; a whole board over 16,384 bytes |
| 05–07, 16–19, 21, 25, 26 | SCHEMA_INVALID (L3; 21: a colon, 25–26: team codes) | 10–15, 24–26 | SCHEMA_INVALID (24: D6) |
| 08, 09 | UNREADABLE (L1) | 16 | UNKNOWN_VERSION (R1) |
| 10 | DUPLICATE_FILE_KEY (L7) | 17, 18 | NAME_MISMATCH (R3) |
| 11, 30 | WINDOW_INVALID (L8; 30: an entry's event not in the windows) | 19, 29 | UNREADABLE (R1: lone surrogate; over 131,072 bytes) |
| 12 | NAME_MISMATCH (L5) | 20–23, 27 | NOT_PUBLISHED (D1, D5) |
| 13, 14 | STALE, LIST_CONFLICT (L6) | 30–33 | NOT_AUTHORIZED (R6) |
| 15 | the rollover clears Previous (decision H) | | |
| 20, 22–24, 28, 29, 31 | applied: sha256 on a big file and none on a small one; names Windows holds; the same file on two events (L10); a 12-character team code; a board turned off; a button name with a slash and a colon | | |

Colours cases (`colours.schema.json`): 01 valid; 02 lower-case hex and 03 a lower-case team code, not valid.

School names cases (`school-names.schema.json`, contract 1.5): 01 valid; 02 an empty name and 03 a colour in the file, not valid.

## Contract 1.1, frozen (row C-024)

**1.1, frozen (Dec 2, 2026).** Agreed against the Scheduler at `748c825b3c54f8baade691cac857a6bdf3bfcaf0` and the Engine at `fcb7510e4e3fe85dec027d0a94522ff642c5413e`, reviewed for each side by a reviewer reading as that side's builder (`AGREEMENT.md` › 1.1). His decision J's Health check needs each machine's button pointer checks.
1.1 adds `report-3.md` and `report-3.schema.json` (one new kind, `button_check`, as `piraiders-engine-report/3`) and
changes nothing above: every 1.0 document, schema and fixture is byte for byte as frozen (a test holds the hashes).
A 1.0 Scheduler sets a version 3 file aside as `UNKNOWN_VERSION`; the heartbeat is unchanged. Why a new version and not
a heartbeat field: `report-3.md`. Its fixtures are `fixtures/reports-1.1/` (the same `reports/context.json`); each
`expected.json` gives `result` (a 1.1 reader) and `result1_0` (a 1.0 reader).

| Report 1.1 cases | |
|---|---|
| 01–05, 16–18 | applied (17: a key the board doesn't have, counted; 18: the same check resent a day later): a check, every file there, a button made on the machine, a folder that can't be read, the Engine's module, 100 keys printed as the Engine prints |
| 06, 07 | SCHEMA_INVALID by B1 (more keys than missing; counts over the buttons) |
| 09–12 | SCHEMA_INVALID (a name where a key goes; a key twice; a heartbeat in version 3; a button check in version 2) |
| 08 | NOT_PUBLISHED (B2) |
| 13 | UNREADABLE (over 16,384 bytes) |
| 14 | NOT_AUTHORIZED |
| 15 | applied by both readers: a 1.1 courier's heartbeat is a 1.0 heartbeat |

## Courier updates, format 1 (row C-037)

**Format 1, agreed (Dec 4, 2026)** with the Scheduler (its mirror in `docs/engine/courier/`; its row Q-095). Not part of
1.0 or 1.1, and changes nothing in them. Fixtures: `fixtures/updates/` (inputs by `node tools/update_fixtures.js`,
`expected.json` by hand), read by the courier's reader `src/core/update.js` in `tests/updates.test.js`; the cases are
listed in `updates.md` § 6.
