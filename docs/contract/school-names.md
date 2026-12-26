# The schools' names for an Engine (contract 1.5)

**Status: 1.5, agreed (Dec 26, 2026).** One more file on the lists an NDI Playback Engine reads. The list's format, its
schema and every reading rule stay as they are, and so does the colours file, so a courier or an Engine installed before
this reads such a list as it is.

`To Boards/<boardKey>/schools.json`, written by the Scheduler (whole, one write) before the list that points at it.
Schema: `school-names.schema.json` (`piraiders-board-schools/1`).

```json
{ "contractVersion": "piraiders-board-schools/1", "boardKey": "BD0002", "schoolYear": "2026-2027",
  "schools": { "NTH": { "name": "Northfield", "mascot": "Herons" }, "RVB": { "name": "Riverbend", "mascot": null } } }
```

- **H1. The file.** `schools` maps a team code (as a logo's `teamCode`) to Schools › School and Mascot. `mascot` is null
  when it is not set. A school with no name is left out, never given its code as a name. At most 200 schools.
- **H2. Which lists.** Only a list that carries every school's logo for an Engine, and for the same schools.
- **H3. Its entry.** A `data` entry with `fileKey` `<boardKey>-SCHOOLS`, tags `colours` and `schools`, saved as
  `schools-<boardKey>.json`: one PC may read several lists into one folder, and two different files under one saved name are
  both refused (L10). The tag `colours` gives it to the job `school_colours`, so no job and no report changes. Its `version`
  goes up whenever its bytes change.
- **H4. Reading.** The Engine takes names and mascots from this file before any other place. A code and a logo's file name are never shown as a
  school's name: with no name here or in a game's graphics, the Engine says that the school has no name.
- **H5. Older Engines** copy the file beside `colours.json` and leave it alone: they read only `piraiders-board-colours/1`. So does a
  courier whose list an Engine also reads.
