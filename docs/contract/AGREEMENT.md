# The agreement with the Scheduler and the Engine (row C-013)

**Status: 1.0, frozen (Dec 2, 2026).** Agreed against the Scheduler at `34d1f0b3d72a6ab07ef38d34d5d5203844791baf`
and the Engine at `5fd7c3524e30d6de21f5d00a8aec2024e4cac890` (its report, writer, JSON, fingerprint and schema files are
unchanged since `7505a8642b46`, the commit first read), reviewed for each side by a reviewer reading as that side's
builder, twice. The Scheduler's Q-038 and the Engine's Q-065 build to 1.0 and prove it with `fixtures/`. A real
mismatch found then is version 1.1, agreed the same way, never an edit to 1.0.

**How it was checked.** The other two queues won't reach their rows for days, so draft 0.1 was read against the code
that will produce and consume it (read-only clones; nothing was pushed to either repository):

- Scheduler `example/piraiders-scheduler` at `34d1f0b3d72a` (2.200.0): `docs/engine/R-176-engine-contract.md`
  (sections 3, 6, 8), `docs/engine/r176-schemas/report.schema.json`, `schema.json` (Boards, Board Buttons, Schools,
  Event Files, Engine Reports), `src/core/03-model.js` (keys), `src/core/26-event-files.js` (board work, Q-022 hype
  names), `src/core/28-sponsors.js` (Schools), `src/core/34-engine.js` (timing; report reading R1–R12),
  `gas/Feed.gs` (reading the leaves; the R5 journal), `docs/notes/events.md`.
- Engine `example/PiRaiders-Broadcast-Engine` at `7505a8642b46`: `scripts/lib/exchange-report.cjs`,
  `exchange-report-writer.cjs`, `exchange-json.cjs`, `exchange-fingerprints.cjs`, `report-schemas/` (its copy of
  `report.schema.json` is byte-identical to the Scheduler's apart from the title).

## The Scheduler

**Can produce or consume as written:** the `To Boards/<boardKey>/list.json` place and one whole write per list; Board
keys `BD`, button keys `BB`, Event Files keys `EF`, school keys `SC`, event keys `EV` (all `prefix + at least 4 digits`,
`03-model.js` `nextKey`); `size` and `md5Checksum` from Drive without reading the bytes, SHA-256 when it has one (up to 45 MiB,
`gas/Drive.gs`, as section 3.2 already does); `publishedAt` and window instants with `-05:00`/`-06:00` (section 6's round trip);
`schoolYear` as `2026-2027`; the rollover; each entry's events (`eventKeys`, draft 0.3) and `sendNow`; button names from Board Buttons › Label and file
names from Board Buttons › Name or the Q-022 steady name (`hypeSteadyName`); the report envelope, mode B signing over
JCS (`engineJcs`, `engineHmac`), the file name, R2's grace, R3, R5–R9 as written for version 1; reading version 1 and
version 2 side by side.

| # | Amendment (folded into draft 0.2) | Why | From |
|---|---|---|---|
| S1 | `fileKey` may be a Board Buttons key (`BB…`): a season button's own file | Hype videos sit on season buttons, which have a Drive ID and no Event Files row | `schema.json` Board Buttons; `26-event-files.js` Q-022 |
| S2 | `teamCode` 1 to 12 capitals or digits, never a device name (was 2 to 6) | Schools › Shorthand keeps up to 12 characters as typed; `PRN.png` (or CON, AUX, NUL, COM1–9, LPT1–9) can't exist on Windows | `28-sponsors.js` `schoolRow` |
| S3 | One file per button in a list: the earliest window not yet ended (P3) | Board files are per event (one Event Files row per event, `Button` a label); a week with two events using one button would otherwise be refused by L10 | `schema.json` Event Files; `26-event-files.js` `boardZipList` |
| S4 | L10: entries with the same saved name and the same bytes are one file, copied once, reported per `fileKey` | The same file on several events is one row on each | `schema.json` Event Files |
| S5 | Every `drivePath` segment is a name Windows holds as it is; only files under PiRaiders in his My Drive; each segment names one item in its folder (P4) | Drive allows `:` `?` `/` and duplicate names; Drive for desktop shows such files under other names (`name (1)`), so the courier would look for a file that isn't there. Real names do this ("Rowlett 10/15 hype") | contract 3.3; `docs/notes/events.md` |
| S6 | The publisher checks every entry before writing and leaves out one that fails (P1) | One bad entry made the whole list `SCHEMA_INVALID`, so a typo in one label would stop every file for that board | draft 0.1 L3 |
| S7 | Windows = the game (`eventStartsAt`–`eventEndsAt`); no end: end of the local day; no single start: the whole day (P6) | Events can have no end or an ambiguous time; the safe side of hard rule 1 is a longer hold | `34-engine.js` timing (`END_NOT_DEFINED`) |
| S8 | D1 against a bounded journal: newest 20 versions per (board, `fileKey`) with size, md5 and the first `listSequence` | The Sheet can't keep every list whole (2,000 entries, many writes a day); R5 already keeps the newest 20 generations | `gas/Feed.gs` `FEED_GENS_MAX_` |
| S9 | R1 refuses a lone surrogate; R10 and D3 per board; R12: `heartbeat` and `courier_heartbeat` each keep one row, `button_map` names never in Engine Reports | `engineParseStrict` lets an escaped half pair through and `engineUtf8` turns it into U+FFFD (the mac then differs from the Engine's); 8.6 bans names in the tab; the E5 replacement is by Kind | `34-engine.js` |
| S10 | A machine that serves boards is on his own account (same-account mode B); the PiRaiders folder is never shared for this | `drivePath` points anywhere under PiRaiders, which holds student data | contract 3.6, 0.4.2 |
| S11 | Girls' logos are not in version 1 | One `<teamCode>.png` per school; Schools › Girls Logo has no code of its own | `schema.json` Schools |

**For Q-038 to build (not contract changes):** a Playback machine row names the boards it serves and its installation
(decision D; a Sheet layout change); Engine Reports gains columns for the new kinds' keys and codes (8.6's rule kept);
reading a courier installation's leaf does not need the event feed to be on (its `feedId` is null); the leaves'
per-installation state in `Engine reports state.json` covers courier installations too.

## The Engine

**Can produce or consume as written:** the leaf and its `reports/` folder; E6/E7 (epoch recovery, installation id from
the leaf's name); a counter saved before each file; temp file then copy without replacing; the 14-day clean-up keeping
the newest; mode B with `k<n>`; `observedAt` with milliseconds and the PC's offset; the `heartbeat` kind unchanged; JCS
that already refuses a lone surrogate (`exchange-fingerprints.cjs` `text`); bounded JSON reading the board lists
(`exchange-json.cjs`: depth 32, safe integers, no duplicate key, no BOM, no lone surrogate), which is L1 as written.

| # | Amendment (folded into draft 0.2) | Why | From |
|---|---|---|---|
| E1 | The courier module writes through the Engine's one writer (one queue, one counter); a leaf may mix version 1 and 2 files | `claimCounter` reads and saves `counter.json` without a lock of its own; two writers on one state folder could reuse a number (`REPORT_NAME_TAKEN`) | `exchange-report-writer.cjs` |
| E2 | Version 2 files up to 131,072 bytes (version 1 stays 16,384) | The writer prints with 2 spaces; 100 buttons with the longest names is about 83,000 bytes, and even plain names pass 16,384 at about 55 buttons | `exchange-report.cjs` `MAX_REPORT_BYTES`, `buildReport` |
| E3 | The Engine with its courier module sends `courier_heartbeat` as well as `heartbeat`, both with its feed | Its jobs and boards have no other place; R12 keeps one row of each | `exchange-report-writer.cjs` heartbeat |
| E4 | A version 2 reader loads `board-list.schema.json` beside `report-2.schema.json` | The button and file names `$ref` it; the writer's gate loads its schema set by provenance hash | `exchange-report.cjs` `reportValidator` |
| E5 | `delivered`/`delivery_failed` once per board (D3) | One copy can serve two boards on one machine (a stadium scoreboard and its ribbon) | report-2.md D3 |
| E6 | `To Boards` is read on his own account only (S10) | 3.6's separate PC account sees only `To Engine`; videos under PiRaiders can't be shared to it | contract 3.6 |

**For Q-065 to build (not contract changes; the Engine review's E-a, at master):**
- `buildReport` is version 1 only: `KINDS` (`exchange-report.cjs:24`), `descriptorOf` throws for the new kinds (`:165`),
  the validator demands `/1` and loads `schemas[0]` only (`:108-113`), and the size is fixed at 16,384 (`:15`, `:183`).
  A version 2 builder beside it: the five kinds, `report-2.schema.json` with `board-list.schema.json`, 131,072 bytes.
- The writer throws unless `feedId` is a UUID and `epoch` an integer (`exchange-report-writer.cjs:46-47`) and its
  `memory()` matches on both (`:189`). The Engine keeps its feed; the copy this repository vendors for the standalone
  courier is a new pin, its change recorded: `feedId` and `epoch` null.
- The writer's saved memory keyed by module (E-b), one writer instance for both modules (E-c), and nothing version 2
  before a board list (E-f).
- The courier module's jobs in the machine file, and the copy of this repository's core (pinned, as this repository
  pins the Engine's exchange code).

## Draft 0.3: the two side reviews (Dec 2)

The orchestrator ran one reviewer reading as the Scheduler's builder and one as the Engine's, each against its own
code. Everything they confirmed is folded in:

| # | Change | Where | Proof |
|---|---|---|---|
| S-a | The colours file defined: written before the list into `To Boards/<boardKey>/`, team code → primary and secondary `#RRGGBB` (Schools › Primary/Secondary Colour), our two schools and this season's opponents at that board; its version rises on any change | board-list.md › The colours file; `colours.schema.json` | colours cases 01–03; the limit test (200 schools, team-code names) |
| S-b | File names: the "file it plays" column (Q-040), then the steady name, then Board Buttons › Name, never Drive's title; `suggestedFileName` = the label made file-safe plus the real extension, no `NN ` prefix; labels matched by `norm`, a tie by Event Types then the lowest Button Key; a slideshow button never sent | P2, P7 | publisher rules (the Scheduler's suite) |
| S-c | Every length in code points; lone surrogates checked per entry (P1) | P1 | the astral limit tests |
| S-d | `sha256` optional at any size (the Scheduler hashes up to 45 MiB, `gas/Drive.gs:447`); `size` and `md5` always checked | schema, L11 | board lists 20 (now applied), 28 |
| S-e | `tonight` gone: each entry's `eventKeys`; the courier works out the hold with its own clock; `sendNow` kept | schema, L8, L12 | board list 30; `datePrevious` dates a kept version by its own file's events (copy test) |
| S-f | Lists under the exchange lease and fence (4.2) with 4.6's recovery, so `listSequence` and `version` stay unique across years; Schools changes rewrite the lists | Publish order | (the Scheduler's suite) |
| S-g | `drivePath` carries his own folder and file names, which the Scheduler can't check; never logged by the courier, never in an Engine Reports row | Privacy | |
| S-h | Kind Board, Active only; an inactive board's last list has no files and its folder stays; a Hype Videos folder outside PiRaiders gets a warning, not silent gaps | Which boards; P4 | board list 29 |
| E-a | The Engine's build list completed (above) | For Q-065 | |
| E-b | The writer's memory keyed by module | report-2.md | |
| E-c | Never the standalone courier and the Engine on one machine; one writer inside the Engine | report-2.md | |
| E-d | The four version 1 kinds stay version 1; version 2 holds only the new kinds | schema (kind enum), R4 | report 07 now `SCHEMA_INVALID` |
| E-e | (changed in 1.0, item 2 below) | | |
| E-f | Nothing version 2 before a board list | report-2.md | |

## 1.0: the re-checks of draft 0.3 (Dec 2)

Both sides confirmed draft 0.3 apart from these five, folded in with the freeze:

| # | Change | Where | Proof |
|---|---|---|---|
| 1 | `courier_heartbeat` is exempt from E-f, and `courier.boards` may be empty, so a new machine, or one whose Drive folder is missing, is seen; "a list was received" is a flag per module in the writer's saved state, kept across restarts and not keyed only on `feedId`/`epoch` (`exchange-report-writer.cjs:189`) | report-2.md (E-f, D6); schema `boards` | report 35 |
| 2 | `buttonName` is free text as he typed it in Daktronics: 1 to 64 code points, no control characters, `/` `:` `\` allowed ("Rowlett 10/15 hype"); a label, never a path, never logged. One odd name never voids a whole `button_map` (undoes 0.3's E-e ban) | `$defs/buttonName`; Bounds; Privacy | board list 31 and report 34 now applied; the button-name test |
| 3 | The Scheduler does not count code points today (`boardFileSafe`, `fileText(...).slice(0, 120)` cut UTF-16 units, `26-event-files.js:969`, `:1022`): the publisher measures and truncates by code points and does not reuse `boardFileSafe` as it is | P1 | the astral limit tests |
| 4 | A board's windows are its events (Board = this board) plus the events where one of its season buttons fits by venue and Event Types (`seasonButtonsFor`, `26-event-files.js:1089`, `:1109`); a `BB…` entry's `eventKeys` are the events that button fits, an `EF…` entry's its own event | The list (`windows`, `eventKeys`) | board list 30 |
| 5 | The column is named: Board Buttons gains **File It Plays** (decision M; Q-040 builds it). An Event Files row with a blank `Button` takes the file's name as its label (`26-event-files.js:1097`) | P2, P7 | |

## Known limits (each side said so; nothing to build now)

- **A double-header with different files on one button:** by P3 the second game's file is published when the first
  game ends, which is the second game's start, so it arrives held; he presses **Send now** in the Scheduler. Rare;
  a change would be version 1.1.
- **Drive for desktop on the real machines** (placeholders, the drive letter, how long a big video takes to arrive)
  is tested on the arena laptop and the stadium PC (Kind Hardware rows), not here.

## Fixtures added or changed

1.0: board list 31 and report 34 now applied (button names as typed); report 35 (a heartbeat before any board).

Draft 0.3: board lists 20 (now applied), 28–31; reports 07 (now refused), 34; colours 01–03.

Draft 0.2: board lists 21 now refused (a colon in a path), 22 (names Windows holds), 23 (the same file on two events), 24–26 (team
codes), 27 (one button, two different files). Reports: 09 (signed names beyond ASCII), 19 (lone surrogate), 27 (a list
never published), 28 (a whole board over 16,384 bytes, printed as the Engine prints), 29 (over 131,072 bytes).

## 1.1, frozen (row C-024, Dec 2): the button check

**Status: 1.1, frozen (Dec 2, 2026).** Agreed against the Scheduler at `748c825b3c54f8baade691cac857a6bdf3bfcaf0` and the Engine at `fcb7510e4e3fe85dec027d0a94522ff642c5413e`, reviewed for each side by a reviewer reading as that side's builder (`AGREEMENT.md` › 1.1). The side reviews' five changes are folded in (below). 1.0 is not touched: every 1.0 document, schema and fixture is byte for byte as
frozen (`tests/contract.test.js` holds their SHA-256). Read against the Scheduler at
`748c825b3c54f8baade691cac857a6bdf3bfcaf0` and the Engine at `fcb7510e4e3fe85dec027d0a94522ff642c5413e` (read-only
clones; nothing pushed to either).

**What 1.1 is.** One new kind, `button_check` (`buttonCheck`: `boardKey`, `buttonCount`, `missingCount`,
`uncheckedCount`, `missing` button keys), written as a new report version, `piraiders-engine-report/3`, which holds
that kind only (as E-d), at most 16,384 bytes, with rules B1–B3 (`report-3.md`). Per board, written after the board's
first list: at start, on any change, and at least once every 24 hours.

**Why not a field in `courier_heartbeat`, as the row first said** (a back-end choice; what he sees is decision J's,
unchanged):

| Option | A 1.0 Scheduler | Why not |
|---|---|---|
| A field in `courier.boards` | `SCHEMA_INVALID` on every heartbeat (`engineCourierShape`, `34-engine.js`: `only(c, ['paused', 'boards', 'jobs'])` and the item's `only(x, ['boardKey', 'listSequence'])`) | the machine would look silent after 2 hours |
| The same field, sent only once the Scheduler reads 1.1 | as above, until then | nothing tells the courier what the Scheduler reads: board lists stay `/1`, and a field added to them makes every 1.0 courier refuse every list |
| A new kind in version 2 | `SCHEMA_INVALID` (its `needs` table has no such kind), after R2's 10 minutes | changes a frozen schema, whose title says "a change is piraiders-engine-report/3" |
| **Version 3 with the new kind only (chosen)** | `UNKNOWN_VERSION` at once (`engineReportCheck`, R1), set aside; the heartbeat is version 2 as before | |

**Proof against the Scheduler's 1.0 reader.** Each `fixtures/reports-1.1/` case read by its `Core.engineReportCheck`
(a scratch script using its `src/core` and its own test context, the way `tests/core/99-q038-courier.js` reads 1.0's
cases): cases 01–11, 14 and 16–18 `UNKNOWN_VERSION` with no wait; 12 (`button_check` written as version 2)
`SCHEMA_INVALID`; 13 (version 3 over 16,384 bytes) `UNREADABLE` (its code checks size before version; the 1.0 text
says `UNKNOWN_VERSION`; set aside either way); 15 (a 1.1 courier's heartbeat) `applied`. Set-aside rows are not shown
to him (no screen reads a set-aside result today), are trimmed first, and count for nothing in R8/R9.

### The Scheduler

**Can consume as written:** the envelope, signing, file name and leaf (unchanged); one row per (installation, board),
newest wins; keys in the tab (8.6 bans names, not keys); the board
check against `serves` as D5 does (`engineCourierUnpublished`).

**Must change (its Q-040 J, or a part before it):** R1's version list (`engineReportCheck`: `/3` beside `/1` and
`/2`, and its 16,384-byte limit, which today's size check before the version already gives); `engineReportShape` for
`/3` (`button_check` only, `buttonCheck` by hand, agreeing with Ajv on `report-3.schema.json`); B1 after the schema, as
`engineCourierTwice`; B2's served-board check in `engineCourierUnpublished` (an unknown button key is never a refusal); the row pinned
while newest in `engineReportPin` under `bc:<installationId>:<boardKey>` (`34-engine.js:1436-1441`, `:1481-1486`), the
three counts in Detail; the Health check reads it, unknown keys as "n buttons made on the machine". Mirror `report-3.md`, `report-3.schema.json` and `fixtures/reports-1.1/` into `docs/engine/courier/`; 1.0's
fixture 16 reads `SCHEMA_INVALID` to a 1.1 reader.

### The Engine

**Can produce as written:** one writer, one counter, one leaf for versions 1, 2 and 3 (E1, E-c); the file name
(`FILE_NAME`, `exchange-report.cjs:22`) and the 14-day clean-up don't look at the version; JCS and mode B unchanged.

**Must change (Q-065 or its follow-up), only if its courier module sends the check:** a version 3 builder beside
version 2's (`KINDS` and `REPORT_CONTRACT`, `exchange-report.cjs:14`, `:24`, are version 1 only today), validated
against `report-3.schema.json` (no `$ref` to other files), at most 16,384 bytes; the last check sent per board in the
module's saved memory (E-b), with when, for the daily resend. Until then the module sends no `button_check` and nothing else changes.

### The side reviews (Dec 2), folded in with the freeze

| # | Change | Where | Proof |
|---|---|---|---|
| 1 | Resend: each served board's check at start, on any change and at least once every 24 hours, since a check set aside once (`UNKNOWN_VERSION`, `NOT_PUBLISHED`, `UNREADABLE`) is never read again; `observedAt` is the check's time, no new field (open question 1) | B3 | report 1.1 case 18 |
| 2 | R12: the newest row per (installation, board) pinned, keyed `bc:<installationId>:<boardKey>` as `button_map`'s; board key and the three counts in Detail | R12 | (the Scheduler's suite) |
| 3 | An unknown button key is counted, never a refusal; shown as "n buttons made on the machine" (open question 2) | B2 | report 1.1 case 17 |
| 4 | E-f's gate proves nothing for `/3` (a 1.0 Scheduler publishes lists): a 1.0 Scheduler sets `/3` aside and the daily resend fills the Health check once it upgrades | Unchanged from version 2 | |
| 5 | The 10-minute wait applies to case 13 (oversized `/3`); no reader relies on the order of a `button_check` and a `button_map` after one edit | How a 1.0 Scheduler treats 1.1; B2 | |

## Courier updates, format 1 (row C-037, Dec 4)

**Status: format 1, agreed (Dec 4, 2026).** The release manifest (`piraiders-courier-release`) and the update note
(`piraiders-courier-update`) are a separate contract, `updates.md`, agreed with the Scheduler only (the Engine neither
writes nor reads them; its own formats are unchanged). What each side can do as written and what each builds is
`updates.md` § 7, read against the Scheduler at `2331aa28477b484fa65e625363ffa3c1eeafe036` and the Engine at `e99c41e4`.
The Scheduler's side is recorded in its `docs/engine/courier/` (first commit `cea12717`, "docs: courier updates, format
1, agreed"; copied again after this repository's review of pull request #56, with this section): the four parts copied
unchanged, its mirror note, and its pin (`tools/courier_pin.json`) re-pinned.
