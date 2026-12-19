# Board lists: `piraiders-board-list/1`, 1.0, frozen (Dec 2, 2026)

**Status: 1.0, frozen (Dec 2, 2026).** Written by C-001 from his plan (docs/PLAN.md, decisions B, G, H, K, M, N); draft 0.2 folds
in the amendments from reading the Scheduler's and the Engine's code, draft 0.3 and 1.0 those from the side reviews
(`AGREEMENT.md`, row C-013). Agreed with the
Scheduler (its row Q-038 mirrors this in `docs/engine/`) and the Engine (its courier-module row) before code depends on
it; frozen at 1.0 on Dec 2 (row C-013). A change after that is `piraiders-board-list/2` (or 1.1, agreed the same way).
Schema: `board-list.schema.json` (JSON Schema 2020-12; where this text and the schema disagree, the schema wins).

## Where lists live and who writes them

- `PiRaiders Broadcast Exchange/To Boards/<boardKey>/list.json`, one per board (`Boards.Board Key`, e.g. `BD0001`). The
  Scheduler writes it on the feed's timed job whenever what that board needs changes, and at least once a day (so
  `windows` stays current). `To Engine/` is not changed by this. What "changes" covers: the board's buttons and board
  files, its events, and Schools (a logo, a Shorthand, a colour) (S-f).
- **Which boards (S-h).** Boards rows of Kind Board that are Active. When a board is made inactive, its last list is
  written with no windows and no files, and its folder stays (a machine still reading it copies nothing and reports
  nothing new).
- **Videos stay where they are.** An entry points at the file where it sits under the PiRaiders folder (`drivePath`)
  and gives Drive's own `size` and `md5Checksum` (`md5`). Apps Script never copies or hashes a large file. `sha256` is
  optional at any size (S-d): the Scheduler gives it when it has one (its own hashing stops at 45 MiB, and hashing
  means a download inside Apps Script's time limit), else null. The courier always checks `size` and `md5`, and
  `sha256` when given.
- **Publish order.** The list is written whole, in one Drive write, never edited in place. `listSequence` goes up by at
  least 1 with every write of that board's list and never repeats, also across school years; so does each file's
  `version`. Lists are published under the exchange's existing lease and fence (Scheduler contract 4.2), and both
  counters are recovered as 4.6 recovers the others (the maximum of every place that holds one), so a stale run or a
  restored Script Properties can never reuse a number (S-f). The Scheduler writes the files a list points at, and the
  board's `colours.json`, before the list.
- **Same account (S10).** A machine that serves boards is signed in to Drive for desktop with his own account (the
  account the Scheduler runs as), so it sees the PiRaiders folder as he does. The PiRaiders folder is never shared with
  another account to make a `drivePath` readable (it holds student data).
- **How a machine finds its boards.** A machine is paired on its Playback machine row in Settings › General › Places ›
  Boards (decision D), which names the boards it serves. In the courier's guided setup, "Which machine" shows each
  `To Boards/<boardKey>/list.json`'s `boardName`; he ticks the boards that row serves. The courier then reads only those
  lists. The Engine's courier module does the same from its machine file.

## What the Scheduler publishes (P1–P7)

- **P1. Every entry checked before it is written.** The publisher checks each entry against the schema and L5–L10
  before writing, lone surrogates in its names included (S-c). An entry that would fail is left out of the list (the
  Scheduler tells him in its own words), so one bad file never makes a machine refuse the whole list. A list that would
  still fail (a board name over 64 characters) is not written at all. Every length in this contract counts code points
  (as Ajv does), not UTF-16 units or bytes. The Scheduler does not count them today: `boardFileSafe` and
  `fileText(...).slice(0, 120)` cut UTF-16 units (`26-event-files.js:969`, `:1022`), which can cut a pair in half. The
  publisher measures and truncates by code points and does not reuse `boardFileSafe` as it is.
- **P2. Which file each kind comes from.** `fileKey` is the Scheduler's own key: `EF…` an Event Files row of Kind Board,
  `BB…` a season button's own file (Board Buttons, where the hype videos are), `SC…` a school's logo, `<boardKey>-COLOURS`
  the board's colours file. An Event Files row's `Button` is a label, not a key: when it equals the label of one of that
  board's Board Buttons rows (compared as the Scheduler's `norm` compares labels), the entry names that button. A row
  with a blank `Button` takes the file's name as its label, as the Scheduler's board work does
  (`26-event-files.js:1097`);
  otherwise it is a new button (`suggestedFileName`, decision N). Two Active buttons of one board with the same label:
  the one whose Event Types fit the event, and of those the lowest Button Key. An event's button with more than one
  Event Files row (a slideshow) is never sent to a board machine (decision K); it is left out (P1).
- **P3. One file per button (S3).** A Daktronics button plays one file name, so for each button the list carries only
  the file of the earliest window that has not ended (else the season file). The next event's file follows in the
  list written after that window ends. Two different files for one button in one list are a several-file button (L10).
- **P4. Only what a machine can find (S5).** Only files inside the PiRaiders folder in his My Drive are published; a
  file elsewhere (another account's, Shared with me, an https link) is left out (P1). Every segment of `drivePath` is
  a name Windows holds as it is (the schema says which), and each names exactly one item that is not in the trash in
  its folder: Drive allows two files with one name and Drive for desktop would show the second as `name (1)`
  (Scheduler contract 3.3), so such a file is left out until one is renamed or removed. A Google Docs, Sheets or Slides
  file has no `md5Checksum` and is never published. Example: "Rowlett 10/15 hype.mp4" is left out until renamed. When
  the Hype Videos folder itself is outside the PiRaiders folder (it is a free link in Settings), the Scheduler warns
  him that no video in it can reach a machine, rather than leaving each one out silently (S-h).
- **P5. Logos (S2, S11).** A logo is a school's main logo, a PNG file in Drive under the PiRaiders folder, published
  with its Shorthand in capitals as `teamCode`. A Shorthand that isn't 1 to 12 letters and digits, or is a Windows
  device name (CON, PRN, AUX, NUL, COM1–9, LPT1–9), is left out (P1). Girls' logos (Schools › Girls Logo) are not
  carried by version 1.
- **P6. Windows (S7).** A window is the game itself: the event's start and end as the Scheduler's Engine timing works
  them out (`eventStartsAt`, `eventEndsAt`, a sport-length end when no end is typed). An event with no end gets the
  end of its local day (23:59:59); one with no single start instant gets its whole local day. Holding longer is the
  safe side of hard rule 1; **Send now** still lifts it.
- **P7. File names (S-b).** `button.fileName` is, in order: Board Buttons' new **File It Plays** column (the
  Daktronics file name, decision M; Q-040 builds it); for a hype video, the Q-022 steady name (`hypeSteadyName`); else Board Buttons › Name. Never Drive's title as it
  is. `suggestedFileName` is the steady name for a hype video, else the label made file-safe by the rules of the
  Scheduler's `boardFileSafe(label, 60)` but measured and cut by code points (P1), plus the extension of the file's real type (`Opening hype.mp4`); no `NN `
  number in front, because that number moves when buttons are reordered and a Daktronics button needs a name that
  stays. A data file's name is fixed (`colours.json`).

## The list

| Field | Meaning |
|---|---|
| `contractVersion` | `piraiders-board-list/1` |
| `boardKey`, `boardName` | the board (`BD0001`) and its name as he sees it ("East gym"; 1 to 64 characters) |
| `schoolYear` | `2026-2027`. A higher list with another school year is the rollover: the courier clears its Previous folders (decision H) |
| `listSequence` | 1 … 9,999,999,999 (publish order above) |
| `publishedAt` | when the Scheduler wrote it (Central time, `-05:00` or `-06:00`); for logs only, never for ordering |
| `windows` | this board's game windows from the start of today to 7 days on: `eventKey`, `start`, `end` (decision G). Its events are those whose Board is this board, plus those where one of its season buttons fits by venue and Event Types (`seasonButtonsFor`, `26-event-files.js:1089`) |
| `files` | one entry per file this board's machines need, at most 2,000 |

Each entry:

| Field | Meaning |
|---|---|
| `fileKey` | stable key of the file in the Scheduler (`EF0012` for Event Files, `BB0004` for a season button's own file, `SC0007` for a school's logo, `BD0001-COLOURS` for a board's colours file; P2): two capitals, 4 to 8 digits, an optional `-` and up to 8 capitals or digits |
| `version` | goes up when the file's bytes change (a new Drive revision); the same bytes keep their version |
| `kind` | `video`, `picture`, `logo` or `data` |
| `tags` | up to 8 short lower-case words; `hype` marks a hype video (PLAN › Jobs) |
| `button` | `{ buttonKey, buttonName, fileName }`: the Daktronics button and the exact file name it plays (decision M), or null |
| `suggestedFileName` | for a file with no button yet: the name the Scheduler suggests for the new button (decision N); data files' name |
| `teamCode` | logos only: the school's Shorthand in capitals (`ROW`), 1 to 12 letters or digits, never a device name (P5); the logo is saved as `<teamCode>.png` |
| `drivePath` | where it sits under the PiRaiders folder, `/`-separated (`Hype Videos/2026-2027/senior-night.mp4`); each segment a name Windows holds as it is (P4) |
| `size`, `md5` | Drive's `size` and `md5Checksum` of that revision |
| `sha256` | when the Scheduler has it, at any size; else null |
| `eventKeys` | the events among `windows` that use this file (none: no event uses it in the next 7 days): for a season button's file (`BB…`), the events that button fits; for an Event Files row (`EF…`), its own event; for a logo or the colours file, the events whose opponent or home school it is or all of them (colours). The courier works out the hold from these windows and its own clock (L12) |
| `sendNow` | when he pressed **Send now** for it in the Scheduler, else null: the hold is lifted, an open file still is never touched |

Which fields go together (the schema enforces them): a `video` or `picture` has a `button` **or** a
`suggestedFileName`, never both; a `logo` has a `teamCode`, no button, no suggested name, and a `.png` path; a `data`
file has a `suggestedFileName` and no button; only logos have a `teamCode`. Gym boards only get stills and videos, never
a slideshow, so there is no slideshow kind (decision K).

**The name a file is saved under:** `button.fileName`, else `suggestedFileName`, else (logo) `<teamCode>.png`.

## The colours file (S-a)

`To Boards/<boardKey>/colours.json`, written by the Scheduler (whole, one write) before the list that points at it,
and carried in that list as a `data` entry (`fileKey` `<boardKey>-COLOURS`, tag `colours`, saved as `colours.json`).
Its `version` goes up whenever its bytes change. Schema: `colours.schema.json` (`piraiders-board-colours/1`).

```json
{ "contractVersion": "piraiders-board-colours/1", "boardKey": "BD0001", "schoolYear": "2026-2027",
  "schools": { "WEHS": { "primary": "#5B2C83", "secondary": "#C0C0C0" }, "ROW": { "primary": "#1F4E9C", "secondary": null } } }
```

- `schools` maps a team code (the school's Shorthand in capitals, as a logo's `teamCode`) to Schools › Primary Colour
  and Secondary Colour, `#RRGGBB` in capitals (the Scheduler's `colourHex`), null when not set. At most 200 schools.
- Which schools: both of ours (Wylie East, Wylie High) and every opponent of this school year's events at that board. A
  school with no usable Shorthand is left out (P1, P5).

## Bounds

| Item | Limit | Over it |
|---|---|---|
| `list.json` | 1,048,576 bytes; UTF-8, no BOM, no duplicate key, no lone surrogate, only safe integers, depth 32 as the Engine's bounded JSON counts it (the top value 0, each value inside an object or array one more) | `UNREADABLE` (L1) |
| entries | 2,000 | `SCHEMA_INVALID` |
| windows | 50 | `SCHEMA_INVALID` |
| names (`boardName`, `buttonName`) | 64 characters (code points), no control characters, no leading or trailing space; a `buttonName` is what he typed in Daktronics (`/`, `:` and `\` allowed: "Rowlett 10/15 hype"), a label never used as a path and never logged | `SCHEMA_INVALID` |
| `eventKeys` | 50 per entry, no repeats | `SCHEMA_INVALID` |
| file names | 120 characters; no `\ / : * ? " < > |` or control character; no leading space; no trailing dot or space; not CON, PRN, AUX, NUL, COM1–9 or LPT1–9 (any case, with or without an extension) | `SCHEMA_INVALID` |
| `drivePath` | 400 characters; relative; each segment as a file name above (so no empty, `.` or `..` segment, no backslash, colon or control character) | `SCHEMA_INVALID` |
| one file's size | 1 TiB | `SCHEMA_INVALID` |

## Reading rules (L1–L12)

The courier checks these in order; the first that fails decides. A refused list changes nothing: the courier keeps
working from the last list it applied for that board. List-level results are the courier's own (logged as codes,
shown in its window); they do not travel in reports, except through the heartbeat's `listSequence` (report-2.md, D6).

- **L1.** Over 1,048,576 bytes, not UTF-8, a BOM, a duplicate key, a non-integer number, an integer over 2^53−1, a lone
  surrogate or depth over 32 (as counted above): `UNREADABLE`.
- **L2.** A `contractVersion` other than `piraiders-board-list/1`: `UNKNOWN_VERSION`, at once.
- **L3.** Not schema-valid: `SCHEMA_INVALID`.
- **L4. Partial files.** An `UNREADABLE` or `SCHEMA_INVALID` list is retried on each pass and logged only 10 minutes after
  the courier first saw those bytes (Drive for desktop may still be syncing), as the Scheduler's R2 does.
- **L5.** `boardKey` must equal the folder's name: `NAME_MISMATCH`.
- **L6. Order.** Compared with the last list applied for that board: the same bytes are ignored; a lower `listSequence` is
  `STALE`; the same `listSequence` with other bytes is `LIST_CONFLICT`. Only a higher one is applied.
- **L7.** `fileKey` repeats in one list: `DUPLICATE_FILE_KEY` (the whole list is refused).
- **L8.** A window whose `end` is not after its `start`, windows not in order of `start`, or an entry's `eventKeys` naming
  an event that is not one of the windows: `WINDOW_INVALID` (the whole list is refused). Windows may touch or overlap
  (a double-header).
- **L9.** A `drivePath` with an empty, `.` or `..` segment, or one Windows can't hold, is refused with the whole list by L3. A grammatical path is
  then read with the Engine's safe read (no link, no shortcut, inside the root): an entry whose file is missing or
  leaves the PiRaiders folder that way is `FOLDER_MISSING` for that entry only, never read.
- **L10.** Saved names are compared case-insensitively (Windows). Two entries of one list that would be saved under the
  same name by the same kind of file, or two entries naming the same `buttonKey`, are one file when they have the same
  saved name, kind, `size`, `md5` and `sha256` (the same file on two events, P3): it is copied once and each entry is
  reported under its own `fileKey`. Otherwise they are a **several-file button**: each of them is refused
  (`delivery_failed` / `SEVERAL_FILES`, job null) and nothing is copied for them; the rest of the list is applied
  (decision K's last safety net). The same holds across two boards one machine serves when the same saved name
  in one job's folder would get different bytes (`md5`).
- **L11.** A file is the list's file only when its size equals `size`, its MD5 equals `md5`, and its SHA-256 equals
  `sha256` when given. Until then it is waiting (Drive syncing). After 15 minutes from first sight it is
  `delivery_failed` / `SYNC_TIMEOUT` with `willRetry: true`, sent once per (fileKey, version), and the courier keeps
  waiting. A Drive for desktop placeholder (not yet downloaded) never counts as the file.
- **L12. Holds.** An entry is held while the courier's own clock is inside one of its `eventKeys`' windows (from that
  window's `start` until its `end`), unless `sendNow` is set; a file that is open or playing is never replaced, even then (`FILE_IN_USE`, tried again on
  the next pass). Every other entry copies any time.

## Privacy

A list carries broadcast files only. Its names are `boardName`, `buttonName`, file names and `drivePath`, all his own:
`drivePath` holds his own folder and file names in Drive, which the Scheduler can't check for what they say (S-g). The
courier logs none of them (hard rule 3), and the Scheduler never writes them into an Engine Reports row.
