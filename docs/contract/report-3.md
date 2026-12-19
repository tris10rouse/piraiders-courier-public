# Engine reports version 3: `piraiders-engine-report/3` (contract 1.1)

**Status: 1.1, frozen (Dec 2, 2026).** Agreed against the Scheduler at `748c825b3c54f8baade691cac857a6bdf3bfcaf0` and the Engine at `fcb7510e4e3fe85dec027d0a94522ff642c5413e`, reviewed for each side by a reviewer reading as that side's builder (`AGREEMENT.md` › 1.1). A change is a new version, never an edit. Row C-024, from his decision J: **Library › Board › Health check**
shows, per machine, the Daktronics buttons whose file is missing. The courier checks every button's file on the
machine (C-008: there, missing, or can't tell), but contract 1.0 has no field for the results. Version 1.1 adds one
kind, `button_check`, in a new report version. Contract 1.0 is not changed: `report-2.md`, `report-2.schema.json`,
`board-list.md` and their fixtures stay exactly as frozen on Dec 2. Schema: `report-3.schema.json` (it wins over this
text).

## Why a new version, and not a field in `courier_heartbeat`

The row asked for the results in the heartbeat, read correctly by a 1.0 reader or sent only once the Scheduler reads
1.1. Neither holds for a heartbeat field:

- **A 1.0 reader refuses it.** `courierState` and each `courier.boards` item are `additionalProperties: false`; the
  Scheduler's 1.0 reader checks the same by hand (`engineCourierShape`, `src/core/34-engine.js`: "courier fields",
  "courier.boards item"). A heartbeat with one more field is `SCHEMA_INVALID`, set aside, so **every** heartbeat from
  that machine would be set aside: after 2 hours the machine shows as silent, the opposite of the truth.
- **The courier can't tell which Scheduler reads it.** Nothing a Scheduler publishes says what it reads (board lists
  stay `piraiders-board-list/1`, and a field added there would make every 1.0 courier refuse every list).
- **1.0 already says what a change is.** `report-2.schema.json`'s title: "a change is piraiders-engine-report/3". A
  new kind in version 2 would change a frozen schema.

So the results travel in their own message, `piraiders-engine-report/3`, and the heartbeat stays exactly as in 1.0.

**How a 1.0 Scheduler treats 1.1.** A `courier_heartbeat` from a 1.1 courier is byte for byte a 1.0 heartbeat
(version 2, unchanged) and is read as before. A `button_check` is version 3, which a 1.0 reader does not know: R1
sets it aside at once as `UNKNOWN_VERSION` (no wait: R2's 10-minute grace is for `UNREADABLE` and `SCHEMA_INVALID`, so
it applies to case 13, an oversized version 3 file, which its code calls `UNREADABLE`). A set-aside row shows him nothing, is trimmed first (R12), and counts for nothing in R8 or R9, so the reports around
it are read as before. Proof: the 1.1 fixtures, read by the Scheduler's own reader at `748c825b3c54`, get the answer
each `expected.json` gives for a 1.0 reader (`result1_0`), but case 13 (over 16,384 bytes: its code says `UNREADABLE`
where the 1.0 text says `UNKNOWN_VERSION`, after the 10-minute wait; set aside either way): `AGREEMENT.md` › 1.1. A
set-aside check is never read again, so the courier resends every board's check at least once a day (B3): once the
Scheduler reads 1.1, which is the same release as the Health check that shows them (its Q-040, decision J), the next
resend fills it.

**Version 3 holds only `button_check`** (as E-d): the five version 2 kinds stay version 2, the four version 1 kinds stay
version 1. Any other kind in a version 3 file is `SCHEMA_INVALID`.

## Unchanged from version 2

Everything in `report-2.md` but the size and the kinds: where reports live, the file name, UTF-8 with no BOM and no
duplicate keys, written whole then copied in, never rewritten, the 14-day clean-up, the report epoch (E6), mode B
signing over JCS with `k<n>`, one installation and one sequence across all versions (E1, E-c: R7 to R9 order and check
version 1, 2 and 3 files together by `reportEpoch`, `reportSequence`), what a restart remembers (E-b), the envelope
(`feedId` and `epoch` both null on a courier installation, the Engine's feed with its courier module), no lone
surrogate. A board's check is written only after that board's first list is applied (it has no buttons before), but
E-f's gate proves nothing here: a 1.0 Scheduler publishes lists too. A 1.0 Scheduler sets version 3 aside harmlessly,
and the daily resend (B3) fills the Health check once it upgrades.

**Size.** A version 3 file is at most **16,384 bytes**. The biggest `button_check` the schema allows (100 missing keys
of 10 characters, the largest numbers, printed with 2 spaces as the Engine prints) is about 3,000 bytes. 16,384 also
keeps a 1.0 Scheduler's answer `UNKNOWN_VERSION`: it treats any file over 16,384 bytes that is not version 2 as
`UNREADABLE` before it looks at the version.

## The new kind

| `kind` | Carries | When it is written | The Scheduler shows |
|---|---|---|---|
| `button_check` | `buttonCheck`: `boardKey`, `buttonCount`, `missingCount`, `uncheckedCount`, `missing` (button keys) | for each board it serves, once its first list is applied: at start, whenever one of the four values changes, and at least once every 24 hours (B3) | **Library › Board › Health check**: per machine, the buttons whose file is missing, by the Scheduler's own names for those keys (decision J) |

- **`buttonCount`**: the buttons the machine has for the board, exactly those a `button_map` for it would carry at that
  moment: the list's buttons with his edits, and the buttons he made on the machine (decision M), at most 100. A file
  waiting for a button to be made (decision N's to-do) is not a button yet and is not counted.
- **`missingCount`**: of those, the buttons whose file is not in the button's job folder.
- **`uncheckedCount`**: of those, the buttons that could not be checked: the job is off, has no folder, or its folder
  can't be read (the heartbeat's job state says which).
- **`missing`**: the button keys of the missing buttons that have one, in ascending order, each once. A button he made
  on the machine that no list has given a key yet travels as null in `button_map`; here it is in `missingCount` only.

## Ingestion: R1–R12 for version 3

- **R1.** A 1.1 reader reads `piraiders-engine-report/1`, `/2` and `/3`; any other version is `UNKNOWN_VERSION`. A
  version 3 message over 16,384 bytes is `UNREADABLE`. The one 1.0 fixture whose answer changes is report 16 (a
  `delivered` written as version 3): `UNKNOWN_VERSION` to a 1.0 reader, `SCHEMA_INVALID` to a 1.1 reader. Both set it
  aside.
- **R4.** Does not apply to version 3 (no feed check, as version 2).
- **R12.** `button_check` takes one row per (installation, board), newest wins; an older one is not recorded at all
  (E5). That row is pinned, never trimmed while it is the newest, keyed `bc:<installationId>:<boardKey>` as
  `button_map`'s is per board (else every machine's checks would share one key). The Engine Reports row carries the
  board key in its Board Key column and the three counts in Detail; the missing keys are keys, not names, so 8.6's
  rule allows them in the tab too (the Scheduler chooses where).

Everything else in R1–R12 and D1–D6 stands as written for version 2.

## New rules (B1–B3)

- **B1.** `missingCount + uncheckedCount` is at most `buttonCount`, and `missing` has at most `missingCount` keys: else
  `SCHEMA_INVALID` (a rule the schema can't express, as D6's).
- **B2.** `buttonCheck.boardKey` is a board the installation serves (its Playback machine row names it): else
  `NOT_PUBLISHED` (the daily resend brings it back once the board is on the row). A key in `missing` the board does
  not have (a button the Scheduler has not heard of yet) is counted, **never a reason to refuse** (a refusal is
  permanent); the Health check shows those as "n buttons made on the machine" until a `button_map` or a list names
  them. The writer sorts `missing`; a reader does not rely on the order. Nor does it rely on the order of a
  `button_check` and a `button_map` written after one edit: each is read on its own (the check may name a key the map
  has just added, or come first).
- **B3.** Written for a board only after that board's first list is applied, then: at start, whenever `buttonCount`,
  `missingCount`, `uncheckedCount` or `missing` differs from the last one sent for that board, and at least once every
  24 hours even when nothing changed (the heartbeat's timer pattern). A check set aside once (`UNKNOWN_VERSION` by a
  1.0 Scheduler, `NOT_PUBLISHED` before the board is on the machine's row, `UNREADABLE`) is never read again, so the
  resend is what brings an unchanged board back. What was last sent, and when, is kept per board in the writer's saved
  memory (E-b). `observedAt` is the check's time; there is no other time field.

## Who builds what (not contract text)

- **The courier** sends `button_check` from its pointer checks (C-008's `boardView`), through its vendored writer with a
  version 3 builder beside version 2's (a new pin, its reason recorded): row C-025.
- **The Scheduler** reads version 3 beside 1 and 2 (R1's version list, a 16,384-byte limit for it, the new part's
  shape, B1, B2, R12's row per board) and shows it in the Health check (Q-040, decision J).
- **The Engine** (Q-065 or its follow-up) gives its writer a version 3 builder for its courier module; until it has one
  the module writes no `button_check`, and nothing else in the Engine changes.

## Privacy

Keys and counts only: no button name, no file name, no path, no free text (hard rule 3). The names stay in
`button_map`, the one kind allowed to carry them.
