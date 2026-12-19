# Engine reports version 2: `piraiders-engine-report/2`, 1.0, frozen (Dec 2, 2026)

**Status: 1.0, frozen (Dec 2, 2026).** Written by C-001 from his plan (decisions A, G, L, M); draft 0.2 folds in the amendments
from reading the Scheduler's and the Engine's code, draft 0.3 and 1.0 those from the side reviews (`AGREEMENT.md`, row
C-013). Version 1
(`piraiders-engine-report/1`, the Scheduler's `docs/engine/R-176-engine-contract.md` section 8, frozen at 1.0 on Dec 1)
is not changed: the Engine goes on writing version 1 and the Scheduler goes on reading it. **Version 2 holds only the
five new kinds (E-d)**: `prepared`, `preparation_failed`, `update_available` and `heartbeat` are always written as
version 1, and one of them in a version 2 file is `SCHEMA_INVALID`. Agreed with the Scheduler (Q-038) and the Engine (its courier-module row) before code depends on it; frozen
at 1.0 once all three pass `fixtures/` (row C-013). Schema: `report-2.schema.json` (it wins over this text).

## Unchanged from version 1

Where reports live (8.1: `From Engine/<installationId>/reports/`, one leaf per installation, made and shared by the
Scheduler); the file name `r<reportEpoch>-s<reportSequence, 10 digits>.json`; UTF-8, no BOM, no duplicate keys; written whole to a local temporary name and then copied in; never rewritten; the installation's own files
older than 14 days deleted, its newest always kept; the report epoch rules (E6); authority mode B (8.2: `auth` =
HMAC-SHA256 over JCS of the message without `auth`, `keyId` `k<n>`, re-pairing retires the old key at once); and the
envelope's fields and patterns.

**Size (E2).** A version 2 file is at most **131,072 bytes** (a version 1 file stays at most 16,384). A whole board's
`button_map` (100 buttons with the longest names) is up to about 83,000 bytes as the Engine prints it, so 16,384 could
not hold it. Strings hold no lone surrogate (half of a pair, escaped): RFC 8785 can't canonicalize one, so it would make
the `mac` ambiguous; the Engine's bounded JSON refuses it already (board-list.md L1 says the same).

**One installation, one sequence (E1, E-c).** One machine runs either the standalone courier app or the Engine with its
courier module, never both: two writers on one machine would race for one counter. Inside the Engine, its own reports
and the courier module's go through one writer instance: one queue, one counter, one leaf. A leaf may hold version 1
and version 2 files side by side; R7 to R9 order and check them together by (`reportEpoch`, `reportSequence`), whatever
their version. Which schema a file is checked against follows its `contractVersion`. The version 2 schema `$ref`s
`board-list.schema.json` (button and file names), so a reader loads both.

**What a restart remembers (E-b).** D3's "once per (board, file, version, code)" and the heartbeat's "whenever a field
changes" need state that survives a restart. The writer's saved memory holds each module's state separately, keyed by
module (the Engine's report hooks, the courier module), so neither overwrites the other.

**Nothing version 2 before a board list (E-f).** An installation writes no version 2 message except
`courier_heartbeat` until it has received at least one board list. Board lists are published only by a Scheduler that
reads version 2, so no `delivered`, `delivery_failed`, `no_space` or `button_map` can reach a Scheduler that would mark
it read without understanding it. `courier_heartbeat` is exempt so that a new machine, or one whose Drive folder is
missing, is still seen: an older Scheduler sets it aside harmlessly (`UNKNOWN_VERSION`) and the next heartbeat replaces
it. "A list was received" is a flag per module in the writer's saved state (E-b), set once and kept across restarts;
it is not keyed only on `feedId` and `epoch` (the courier module's state survives a feed change).

## The envelope

As version 1, with `contractVersion` `piraiders-engine-report/2`. Two changes, both needed by an installation that runs
only the courier (the arena laptop, the stadium Daktronics PC):

- `feedId` and `epoch` may both be **null**, meaning "not bound to an event feed". A courier installation sends null; the
  Engine (with its courier module) sends its feed as in version 1. No feed check (R4) applies to version 2.
- `observedAt` keeps version 1's pattern; its `format: date-time` is asserted (Ajv with formats, as the Scheduler runs
  it), so `2026-13-45T99:99:99Z` is `SCHEMA_INVALID`.
- `engineVersion` holds the courier's version on a courier installation (same pattern, e.g. `0.3.0`).
- A courier installation is on his own account (board-list.md, S10), so it is the 0.4.2 same-account installation:
  mode B, with the folder check that allows no other permission on the leaf. It reports whether or not the Scheduler's
  event feed is on.

A courier installation numbers its reports, signs them and cleans its leaf exactly as the Engine does: one sequence per
installation across all kinds. One machine is one installation: the Engine's courier module reports under the Engine's
own `installationId`.

## The new kinds

| `kind` | Carries | When it is written | The Scheduler shows |
|---|---|---|---|
| `delivered` | `delivery`: `boardKey`, `listSequence`, `fileKey`, `version`, `job`, and the `size` and `md5` checked on disk | after the swap of a file (hard rule 2), once per (boardKey, fileKey, version, job) | ticks **Copied to the drive** (decision L); the machine has that version |
| `delivery_failed` | `delivery` (no size, md5) and `deliveryFailure`: `code`, `willRetry` | on a failure, once per (boardKey, fileKey, version, code) until the outcome changes | the file in red with the reason; after 15 minutes undelivered, a Today › Needs you item |
| `no_space` | `space`: `job`, `neededBytes`, `freeBytes` | when a job's folder has too little room for what waits; again only when `neededBytes` changes | Today › Needs you: "No space on <machine>", needed and free |
| `button_map` | `buttonMap`: `boardKey` and the whole list of `buttons` (`buttonKey` or null, `buttonName`, `fileName`) | when he edits a button name or the file it plays in the courier (decision M) | the board's buttons updated, newest wins, with Undo |
| `courier_heartbeat` | `courier`: `paused`, `boards` (each served `boardKey` and the `listSequence` applied, or null), `jobs` (`job`, `state`, `waitingCount`, `folderFreeBytes`) | at start, whenever a field other than `folderFreeBytes` changes, and otherwise every 15 minutes. The Engine with its courier module sends it as well as its own `heartbeat`, which stays version 1 (E3, E-d) | "<machine> last heard <time>"; after 2 hours silent, a Needs you item; job problems and free space on the machine's row |

**Jobs** (closed): `hype_videos`, `game_night_stills`, `logos`, `school_colours` (PLAN › Jobs). Recordings up is not in
version 2.

**Job states** (closed): `off`; `ok`; `NO_FOLDER` (on with no folder); `FOLDER_MISSING`; `FOLDER_NOT_WRITABLE`.

**Delivery failure codes** (closed; the Scheduler's words for each are its own, no free text travels):

| Code | Meaning | `job` | `willRetry` |
|---|---|---|---|
| `SYNC_TIMEOUT` | the file in Drive for desktop still not matching `size`/`md5` 15 minutes after first sight (L11) | the job | true |
| `CHECKSUM_MISMATCH` | the copy made in the folder did not match; the temp file was deleted, the old file untouched | the job | true |
| `FOLDER_MISSING` | the job's folder, or the entry's place in Drive (L9), does not exist | the job | true |
| `FOLDER_NOT_WRITABLE` | the job's folder refuses writing | the job | true |
| `FILE_IN_USE` | the file to be replaced is open or playing (hard rule 1) | the job | true |
| `NO_SPACE` | not enough room for this file; nothing copied (a `no_space` message says how much) | the job | true |
| `SEVERAL_FILES` | a several-file button, or two files wanting one saved name (L10) | null | false |
| `NOT_TAKEN` | no job on this machine takes the entry (the Scheduler shows "no machine there takes it" only when no machine serving the board takes it) | null | false |
| `INTERNAL_ERROR` | anything else | the job | true |

## Ingestion: version 1's R1–R12, amended

- **R1.** Both `piraiders-engine-report/1` and `/2` are read; any other version is `UNKNOWN_VERSION`. Bytes over 131,072,
  a version 1 message over 16,384 bytes, or a lone surrogate in any string: `UNREADABLE` (the rest of version 1's R1
  stands).
- **R4.** Applies to version 1 only. Version 2's kinds carry no feed check; a version 1 kind in a version 2 file is
  `SCHEMA_INVALID` (E-d).
- **R5.** For the new kinds, read with D1 and D5 below (`NOT_PUBLISHED`).
- **R10.** A file's status per installation and board is the newest applied `delivered` or `delivery_failed` about its
  (`boardKey`, `fileKey`).
- **R12.** `courier_heartbeat` takes one row per installation, as `heartbeat` does, and the two never replace each other
  (an Engine with its courier module keeps one of each); E5's rule holds for both (an older one is not recorded at all).
  `no_space` takes one row per (installation, job), replaced by the newer. The Engine Reports tab keeps 8.6's rule: no
  names, no file names, no paths, no free text. A `button_map`'s names go to the board's buttons (Board Buttons), never
  into the tab; its row there carries the board key and the number of buttons only. The keys and codes of the new
  kinds (board, file, version, job, list sequence, delivery code) need columns of their own: a Sheet layout change.

Everything else in R1–R12 stands as written.

## New rules (D1–D6)

- **D1.** `delivery.boardKey` is a board the installation serves (its Playback machine row names it), and the
  Scheduler published (`boardKey`, `fileKey`, `version`) in a list for that board whose `listSequence` is at or below the
  delivery's, and has published a list for that board at or above the delivery's `listSequence`: else `NOT_PUBLISHED`.
  For `delivered`, `size` and `md5` equal the published ones: else `NOT_PUBLISHED`. The Scheduler keeps, per board and
  `fileKey`, its newest 20 published versions with their `size`, `md5` and the first `listSequence` that carried each
  (as R5 keeps a selection's newest 20 generations); a report about an older version is `NOT_PUBLISHED`.
- **D2.** A `delivered` about an older `version` than the one now published is shown as such ("Copied to the drive:
  version 3; version 4 published since") and does not tick the newer version.
- **D3.** Failures are sent once per (boardKey, fileKey, version, code) until the outcome changes; the Scheduler never
  counts repeats. A file one machine copies once for two boards it serves (the same logo) is reported once per board.
- **D4.** `no_space` is per job folder: `neededBytes` is everything waiting for that job (each file plus 10%, plus its
  Previous copy when on the same drive), `freeBytes` what the folder's drive has.
- **D5.** `buttonMap.boardKey` is a board the installation serves: else `NOT_PUBLISHED`. A `buttonKey` the board does not
  have is a button made on the machine; the Scheduler adds it (decision N still makes the to-do for anything new).
  At most 100 buttons; names bounded as in the board list.
- **D6.** `courier.boards` lists exactly the boards the installation serves (one it does not serve: `NOT_PUBLISHED`;
  none yet on a machine not set up, an empty list), each board and each job at most once (else `SCHEMA_INVALID`, a rule the schema can't express); a `listSequence` that stops rising while
  the Scheduler publishes is how a refused list shows (board-list.md, L1–L8).

## Privacy

The only names any report carries are a `button_map`'s button names and file names: bounded, and neither can hold a
path: a file name has no `\ / :`; a button name is a label as he typed it in Daktronics, never used as a path and
never logged. Every other field is a key, a number, a
checksum or a closed code. No report names a person (hard rule 3).
