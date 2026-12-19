# Courier updates: the release parts and the update note (row C-037)

**Status: format 1, agreed (Dec 4, 2026).** Both formats below, and the rules around them, are agreed by the courier
(this repository, row C-037) and by the Scheduler (its mirror in `docs/engine/courier/`, read against the Scheduler at
`2331aa28477b484fa65e625363ffa3c1eeafe036`; its row Q-095 builds its side; the agreement is § 7). A change to either
format is a new `formatVersion`, never an edit of format 1. Nothing here changes a frozen contract: the board lists and
report versions 2 and 3 stay byte for byte as they are.

His words (chat, Dec 4, 2026): "I'm realizing I'm going to need to be able to push updates to the courier the same way I
do for the NDI Engine." So this is the Engine's way (Scheduler `docs/engine/Q-079-engine-updates.md`, Engine
`docs/design/RELEASE_PARTS.md`, both agreed Dec 4), with two differences: its own format names, so neither side can
mistake one product's release or note for the other's, and the Scheduler reads this private repository's releases with a
read-only GitHub key he makes once (his decision for the Engine, Engine Q-105, mark 2: "when the code goes private the
Scheduler signs in with a GitHub key").

Schemas: `release-manifest.schema.json` (`piraiders-courier-release/1`) and `update-note.schema.json`
(`piraiders-courier-update/1`). Fixtures: `fixtures/updates/` (§ 6). The courier's reader is `src/core/update.js`.

## 1. Where a release lives (U1)

- **U1.** The courier repository publishes each green build of `main` as a GitHub release (row C-038): not a draft, not
  a prerelease, marked latest, tagged `courier-<version>`. It carries `release-manifest.json` and each file under exactly
  its manifest `name`, and nothing else. The version is `<package.json version>-build.<first-parent commit count on
  main>`, for example `0.1.0-build.42`, so a newer build always has the larger count. Recommended names (not required by
  the format): the build `piraiders-courier-<version>-win-x64.zip`, its parts `….zip.001`, `….zip.002`, ….
- **How the Scheduler reads it.** The repository is private, so not through the web download links the Engine's
  releases use. With his key (fine-grained, this one repository, Contents: read only), through GitHub's REST API:
  `GET https://api.github.com/repos/example/piraiders-courier/releases/latest`; a release whose `tag_name` is not
  `courier-` + its manifest's `version` is not this job's and is not copied. Each file is the release asset of exactly
  that `name`, fetched in two steps:
  1. `GET https://api.github.com/repos/example/piraiders-courier/releases/assets/<asset id>` with
     `Accept: application/octet-stream`, the key in `Authorization`, and `followRedirects: false`. The answer is a
     redirect (302) to a short-lived signed download link in its `Location` header.
  2. That `Location` is fetched only if it is `https://` on one of GitHub's download hosts,
     `objects.githubusercontent.com` or `release-assets.githubusercontent.com` (anything else: the copy is dropped, one
     plain line on the row), and **with no `Authorization` header**.
- **The key** is sent only to `api.github.com`. It is stored server-side only (Script Properties); it never reaches the
  page, a log, the Sheet, the Change Log or the preview. The signed download link is never logged or stored either (it
  is used once, at once). A key that fails gives the row one plain line, never the key or GitHub's answer.
- **Mid-copy.** If a newer release replaces this one while the Scheduler copies, a file's download fails or its SHA-256
  differs; the copy is dropped and the manifest read again (as Q-079 § 1).
- **Never backwards (U1a).** `/releases/latest` is the newest release by date, so CI finishing out of order could serve an
  older build. The Scheduler never copies, notes or replaces a folder with a version lower than the newest it has already
  copied (by I5's order), and never writes a note for a version lower than the newest it has noted for that machine. The
  courier, for its part, applies I5 to every ready note. A bad release is therefore reverted by **publishing a higher
  version** (a revert commit on `main`, which CI publishes as the next build), never by deleting a release or pointing
  back at an old one. The Scheduler may also check that the tag `courier-<version>` points at the manifest's `commit`
  (`GET …/git/ref/tags/courier-<version>`); a mismatch drops the copy.

## 2. Release manifest format 1: `piraiders-courier-release` (M1-M5)

The Engine's manifest format 1, key for key, with its own `format`:

```json
{
  "format": "piraiders-courier-release",
  "formatVersion": 1,
  "version": "0.1.0-build.42",
  "commit": "<40 lowercase hex: the main commit built>",
  "build": { "name": "piraiders-courier-0.1.0-build.42-win-x64.zip", "bytes": 92000000, "sha256": "<64 hex>" },
  "partBytesMax": 40000000,
  "parts": [
    { "name": "piraiders-courier-0.1.0-build.42-win-x64.zip.001", "bytes": 40000000, "sha256": "<64 hex>" },
    { "name": "piraiders-courier-0.1.0-build.42-win-x64.zip.003", "bytes": 12000000, "sha256": "<64 hex>" }
  ]
}
```

- **M1.** At most 65,536 bytes, refused unread above that; UTF-8 without a byte order mark, no key twice, integers only
  and only safe ones, no lone surrogate, depth at most 32 (the board list's L1).
- **M2.** The schema: exactly these keys, `pack` the only optional one; no free text anywhere. `format` and
  `formatVersion` as above. `version` (and `pack.appliesTo`): always **`X.Y.Z-build.N`**, X, Y and Z 0 to 999999, N 1 to
  999999999, with no leading zeros (`01.2.3`, `1.0.0` without `-build.N` and `-build.042` are refused); so at most 36
  characters and always a valid `engineVersion` in a report (U6). `commit`: 40 lowercase hex. Every `name`: 1 to 128 letters, digits, `.`, `_`, `-`, starting with a letter or
  digit, not ending in a dot (no folder, no drive); not a Windows device name with or without an extension (`CON`,
  `PRN`, `AUX`, `NUL`, `COM0`-`COM9`, `LPT0`-`LPT9`), not `release-manifest.json`, and not starting `complete-` (a note's
  name), in any letter case. `partBytesMax` 1 to 40,000,000; 1 to 99 parts; every size at least 1; SHA-256s are 64
  lowercase hex.
- **M3.** Every part is at most `partBytesMax`, and the parts' bytes add up to `build.bytes`. The build is the parts
  joined in the listed order; its SHA-256 is `build.sha256` (checked when it is joined, C-039).
- **M4.** The build's name, the parts' names and the pack's name are all different, ignoring case.
- **M5.** A `pack` never applies to its own `version`.

**Against the Engine's format 1:** the same keys, limits and checks, plus one the Scheduler's reader already makes
(`engineUpdName`: no name starting `complete-`), a narrower version (always `X.Y.Z-build.N`, so the order is plain
numbers and it fits the report), the build's name in M4, and M5 (a pack for its own version could only be a mistake).

**The pack (U2).** The field's shape is the Engine's, so one reader and one copy rule serve both products. The courier
has no pack format yet: its releases carry **no `pack`** until a pack format is agreed (a new row; the note's `kind`
`pack` then needs no new format, only this paragraph's change as format 2). Until then the Scheduler, given a manifest
without `pack`, copies the full parts (as `engineUpdPick` already does). For the courier the Scheduler **always copies the
full parts and never writes a note of kind `pack`, whatever the manifest holds**; the courier ignores a note of kind
`pack` (N8). The courier build is small (its own Node and the courier), so the full parts are a few files at most.

## 3. In Drive (U3)

`PiRaiders › PiRaiders Broadcast Exchange › Courier updates › <version>/`, beside `Engine updates`, `To Engine`,
`From Engine` and `To Boards`. The Scheduler writes; the courier machines read it through Drive for desktop (they are on
his own account, board-list.md S10). The courier reads nothing in `Engine updates/` and the Engine nothing here.

| File | What |
|---|---|
| `release-manifest.json` | the manifest exactly as published (its bytes; the note's `manifestSha256` is their SHA-256) |
| the parts | the full build, each checked (size, then SHA-256) before it is saved under its name |
| `complete-<installationId>.json` | one note per paired courier machine (§ 4), written **last** |

What is kept and what moves to `PiRaiders › Old exchange files (safe to delete)` is Q-079 § 2's rule (`engineUpdKeep`):
the newest version copied as a full build stays; older version folders, and a half-copied folder of a version that was
replaced, move; nothing is deleted. The courier keeps the version before on its own disk (I6), so one build in Drive is
enough.

## 4. The update note format 1: `piraiders-courier-update` (N1-N8)

A version is complete for a machine only when its note is there. One note per paired courier machine (a Daktronics
Playback row with a paired courier in Settings › Playback Systems), signed with **that machine's pairing key** exactly as
the machine signs its reports (mode B, report-2.md):

```json
{
  "format": "piraiders-courier-update",
  "formatVersion": 1,
  "installationId": "<the machine's lowercase UUID v4, its From Engine folder>",
  "version": "0.1.0-build.42",
  "commit": "<the manifest's commit>",
  "kind": "full",
  "buildSha256": "<the manifest's build.sha256>",
  "manifestSha256": "<SHA-256 of release-manifest.json's bytes in this folder>",
  "appliesTo": null,
  "mode": "fast",
  "now": false,
  "completedAt": "2026-12-04T14:05:00Z",
  "auth": { "alg": "HMAC-SHA256", "keyId": "k1", "mac": "<64 lowercase hex>" }
}
```

`mac` = lowercase hex HMAC-SHA256(the machine's 32-byte secret, UTF-8 of JCS(the note without `auth`)). `kind` is
`full` (`appliesTo` null) or `pack` (`appliesTo` the version it applies to). `mode` is his switch on the machine's row:
`fast` (Fast, testing) or `safe` (Safe, game season). `now` is `true` while he has pressed **Update now** and the
machine has not yet reported that version. The Scheduler rewrites a note (new `completedAt` and `mac`) when he changes the
mode, presses Update now, or the machine's key changes (Pair again).

The courier opens only its own note, `complete-<its installationId>.json`, in each version folder, and reads it in this
order; the first rule that fails gives the note's one fixed code, written to the log (a code and nothing else, hard
rule 3), and the note is ignored:

| Rule | Check | Code |
|---|---|---|
| N1 | at most 4,096 bytes; the strict JSON of M1 | `UPDATE_UNREADABLE` |
| N2 | an object with `format` `piraiders-courier-update` and `formatVersion` 1 (an Engine note is not the courier's) | `UPDATE_UNKNOWN_FORMAT` |
| N3 | the schema: exactly the keys, `mode` the only optional one; `kind` `full` with `appliesTo` null, `pack` with a version; `completedAt` a real date-time with `Z` or an offset, seconds with 0 to 3 fractional digits (`14:05:00Z`, `14:05:00.123-06:00`); `mode`, when there, 1 to 16 characters of text. **No `mode`, or any value but exactly `fast` (case-sensitive: `Fast` is Safe), means Safe.** | `UPDATE_SCHEMA_INVALID` |
| N4 | `installationId` is this machine's | `UPDATE_NOT_MINE` |
| N5 | the folder's name is the note's `version` | `UPDATE_NAME_MISMATCH` |
| N6 | `auth.keyId` is the key the machine holds now and the mac checks (a retired key never does) | `UPDATE_NOT_AUTHORIZED` |
| N7 | `release-manifest.json` beside it is a good manifest (M1-M5), its bytes' SHA-256 is `manifestSha256`, and its `version`, `commit` and `build.sha256` are the note's | `UPDATE_MANIFEST_MISMATCH` |
| N8 | `kind` is `full` (no courier pack format yet, U2) | `UPDATE_KIND_UNSUPPORTED` |

A note that passes is **ready**: version, Fast or Safe, and Update now. Installing it then needs every part (size and
SHA-256, M3) and the joined build's SHA-256 to match the manifest (C-039, with the Engine's fixed codes
`RELEASE_PART_MISSING`, `RELEASE_PART_MISMATCH`, `RELEASE_BUILD_MISMATCH`), and I1-I7 to allow it.

## 5. When the courier may install (I1-I7)

Hard rule 1 wins in both modes and on Update now. Each of I1-I3 is checked before an install starts; an install that
can't start now waits and is tried again, it is never forced. Neither Fast nor Update now lifts any of I1-I3.

- **I1.** never while a copy is running: the courier finishes the copy (or the copy fails) first, and starts no new copy
  until the install has finished or gone back.
- **I2.** never in a hold, and never on lists it can't trust:
  - **The hold:** from 2 hours before the start of any window in the newest applied board list of any board this machine
    serves until 60 minutes after that window's end (games run long). The 2 hours are the Engine's rule in Q-079 § 3,
    "never within 2 hours of a game", so he has one rule for both machines. Send now never lifts this: it is for one file,
    not the courier itself.
  - **Fresh lists:** every board this machine serves has had its `list.json` read from Drive (applied, or the same bytes
    seen again) within the last 24 hours. A board whose list could not be read in that time (Drive for desktop stopped,
    the folder missing, the list refused) means no install until it is read again. Lists are not rewritten when nothing
    changes, so a list's `publishedAt` is no measure of freshness; the read is.
  - **No list yet:** a machine with boards to serve but no applied list for one of them does not install (it may already
    play files put there by hand, and it can't see a game coming). A machine that serves no board at all (just
    installed, not set up yet) has nothing to protect and may install.
- **I3.** never while a file it handles is open or playing: the same open-file test the copy uses (hard rule 1), on every
  file the courier has put in this machine's play folders.
- **I4.** Fast: at the first moment I1-I3 allow, within a few minutes of the note (the courier looks in `Courier
  updates/` at least every 5 minutes). Safe: between 1:00 and 5:00 am on the machine's clock, at most one a night.
  `now` (Update now): at the first moment I1-I3 allow, in either mode.
- **I5.** only a version newer than the one running, by number: X, then Y, then Z, then N (`0.1.0-build.100` is newer
  than `0.1.0-build.99`; `versionCompare` in `src/core/update.js`). An older or equal version is never installed from a
  note. This applies to every ready note, including after going back (I6): the version gone back to is the one running,
  so an older note is still ignored, and the version that failed is never tried again.
- **I6.** the version before is kept: the new build goes into a new folder beside the running one (the swap
  `packaging/install.js` does, `program.new`/`program.old`), with the running courier stopped first. If the new one does
  not start (no worker heartbeat within 5 minutes), the courier goes back to the version before by itself and does not
  try that version again; a newer one is tried as usual. Going back is itself an install of the version before: while
  any courier is running (the new one started and then failed later, or the old one is still up because the swap did not
  finish), it waits for I1-I3 like any install. When no courier is running (the new one never started), nothing is
  copying or holding a file, and it goes back at once. Settings, the pairing key, the report state and the Previous
  folder are outside the program folder and are never touched. Per-user, no administrator rights, nothing system-wide
  (hard rule 4).
- **I7.** every step logs one fixed code and counts, never a path or a version's free text.

**Known limits:** a machine that is off overnight installs in Safe mode only when he presses Update now (or switches it
to Fast). A version that went back stays the machine's reported version, so a pressed Update now stays marked on the row
(`now` stays true) until a newer version installs or he clears it, as on Engine rows (Q-079). Drive for desktop showing
an old copy of a list without any sign is not something the courier can see; the 24-hour read and the 2 hours before a
game are the margin.

## 6. How he sees the version (U6) and the fixtures

**U6.** Every version 2 and 3 report already carries `engineVersion`, signed, and on a courier installation it is the
courier's version (report-2.md › The envelope). Format 1's version is at most 36 characters of the report's pattern, so
the installed release's version (`0.1.0-build.42`) goes there as it is: the build stamps it (C-038) and the courier's
reports send it (`courierVersion()`, C-039). **No new report version is needed.** The Scheduler keeps the newest
applied report's `engineVersion` per machine and words the row as Q-079 § 5 and its Q-095 say. Going back (I6) is not
reported: the row shows the version the machine reports, which tells him the same a few minutes later (as Q-079 § 5).

**Fixtures** (`fixtures/updates/`, everything made up; inputs written by `node tools/update_fixtures.js`, each
`expected.json` by hand): `context.json` is the machine (a made-up installation id, current key `k3`, retired `k2`).
`manifests/<case>/release-manifest.json` with `valid`; `notes/<case>/<folder>/` holds a version folder (its manifest and
this machine's note) with `result` (and, when ready, `mode` and `now`).

| Manifest cases | | Note cases | |
|---|---|---|---|
| 01, 02, 03, 28 | valid: three parts; with a pack; every limit at once (a 36-character version, 65,536 bytes); 99 parts | 01-05 | ready: Fast; Safe with Update now; no mode (Safe); an unknown mode (Safe); 4,096 bytes |
| 04, 05, 06 | the Engine's format; format 2; an extra key | 06, 07 | `UPDATE_UNREADABLE` |
| 07, 08, 09 | parts not adding up; a part over `partBytesMax`; `partBytesMax` over 40,000,000 | 08, 09 | `UPDATE_UNKNOWN_FORMAT` (an Engine note; format 2) |
| 10, 20, 32, 33 | a name twice ignoring case; the pack named as a part; the build named as a part; the build named as the pack | 10-14, 24 | `UPDATE_SCHEMA_INVALID` |
| 11-14, 24 | a device name; `release-manifest.json`; `complete-…`; a folder; a trailing dot | 15 | `UPDATE_NOT_MINE` |
| 15, 16, 29-31, 34 | versions: a space; a 10-digit build number; `01.2.3-build.1`; `1.0.0`; `-build.042`; `-rc.1` | 16 | `UPDATE_NAME_MISMATCH` |
| 18, 19, 25, 27 | 100 parts; none; a pack missing a key; a pack for its own version | 17, 18, 26 | `UPDATE_NOT_AUTHORIZED` (a retired key; changed after signing; another key id) |
| 21, 22, 23 | over 65,536 bytes; a byte order mark; a key twice | 19-21, 23, 25, 27 | `UPDATE_MANIFEST_MISMATCH` |
| 17, 26 | a commit or a SHA-256 in capitals | 22 | `UPDATE_KIND_UNSUPPORTED` |

## 7. The agreement

Read against the Scheduler at `2331aa28477b484fa65e625363ffa3c1eeafe036`: `docs/engine/Q-079-engine-updates.md`,
`src/core/34-engine.js` (`ENGINE_UPD`, `engineUpdName`, `engineReleaseOk`, `engineUpdPick`, `engineUpdKeep`,
`engineUpdDue`, `engineUpdNote`, `engineUpdNoteSame`), its row Q-095; and the Engine's `docs/design/RELEASE_PARTS.md`
and `scripts/lib/release-parts.cjs` (`VERSION`, `safeName`, `validManifest`) at `e99c41e4`.

**The Scheduler can produce or consume as written:** the copy, check, keep and move rules and the timing of Q-079
(`engineUpdPick`, `engineUpdKeep`, `engineUpdDue`), the note's members and its signing (`engineUpdNote` makes exactly
N3's shape, `mode` always written), the note's name (`engineUpdNoteName`), and `engineVerCmp`, which already orders `X.Y.Z-build.N` as I5 does (the
build numbers as numbers).

**The Scheduler builds (its Q-095), a courier twin of Q-079's Engine updates:**
- **The reader:** `engineReleaseOk` and `engineUpdNote` with the format names as parameters (or courier twins):
  `piraiders-courier-release` and `piraiders-courier-update`, never the Engine's; the version always `X.Y.Z-build.N` (no
  leading zeros); the build's name in M4; M5. The manifest is read with `engineParseStrict` in place of `JSON.parse`
  (M1: `gas/EngineUpdates.gs` reads the Engine's with `JSON.parse`, which takes a key twice). Proved with a scratch run of
  its `engineReleaseOk` (the format name swapped) on every `fixtures/updates/manifests/` case at 7c6096e: it agreed on
  all but the version cap, M5 and the key twice; the tighter version and M4's build name (cases 16, 29-34) are new since.
- **Its own state,** not the Engine's: a Script Property of its own (not `PR_ENGINE_UPD`, nor its busy and Update now
  marks), and the `Courier updates` folder (not `Engine updates`). The two never share a version folder, a note or a mark.
- **Which rows:** the **Daktronics Playback** rows in Settings › Playback Systems that are paired (their courier is this
  standalone courier). NDI Playback Engine rows are not courier rows: their courier is the Engine's courier module, which
  is updated with the Engine (Q-079). Each note is signed with that row's machine key.
- **His switch** on each such row: Updates: Fast (testing) / Safe (game season), its own Settings row (for example
  `Courier Updates: <board key>`); **blank means Fast**, as on Engine rows (he is testing now). **Update now** as on
  Engine rows, with the same known limit: a version that went back leaves the mark set (I6, Known limits).
- **Packs:** always the full parts for the courier, never a note of kind `pack`, whatever the manifest holds (U2).
- **Never backwards:** U1a (no copy, note or folder for a version lower than the newest copied or noted).
- **The key:** U1's two-step fetch and its handling, exactly (followRedirects false, the `Location` host check, no
  `Authorization` on the second fetch, nothing of the key or the link logged or stored outside Script Properties).
- **The row's version** from the newest applied report's `engineVersion` (U6), worded as Q-079 § 5.
- **Its suite** reads every `fixtures/updates/` case with its own reader: each manifest's `valid`, and each note signed as
  `context.json` says.

**The courier builds:** C-038 publishes (U1, M1-M5, no pack; a revert is a higher version); C-039 reads (N1-N8, this
repository's `src/core/update.js` is the reference, `versionCompare` for I5), installs (I1-I7) and reports the version
(U6).

**Not in format 1:** a report of an install that went back (a new report version, agreed first, if he wants it shown);
a courier pack format.
