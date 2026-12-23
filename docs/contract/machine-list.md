# A machine's own list (contract 1.3)

**Status: 1.3, agreed (Dec 23, 2026; 1.2 plus O7).** Adds to `board-list.md` 1.0; changes nothing in it, in its schema or in the
reports. A 1.0 courier reads such a list as it is.

A TriCaster (Kind Switcher) or a 3Play (Kind Replay) serves no scoreboard, so it can't read a scoreboard's list. It gets
a list of its own.

- **O1. Place and format.** `To Boards/<Board Key of its row>/list.json`, `piraiders-board-list/1`. `boardKey` is the
  machine's own row, `boardName` its name. Every rule of `board-list.md` (P1, P4, P6, L1 to L12) holds.
- **O2. When.** The Scheduler writes it only once the row is paired. Not in use any more, or of another Kind: a last list with no windows and
  no files, as S-h.
- **O3. What is on it.** Only the pictures and videos someone put on that machine for a game from today to 7 days on, and,
  on a game set to play on that machine, those put on no system. Nothing goes there by default. No logos, no colours file.
  `windows` has every game at the machine's venue in those days, with media here or not (1.3), so nothing is added to a player
  during any of them.
- **O4. Names.** `button` is always null; `suggestedFileName` is the media's name made file-safe, with its real
  extension. Several pictures under one name are separate files numbered in order (`Seniors 1.png`, `Seniors 2.png`).
  Two games with different files (or sets) under one name: the earlier game's go first, the next's after it ends (P3).
- **O5. Reports.** Its courier reports about its own key. The Scheduler accepts that key from that row's machine only.
- **O6. Updates.** Courier updates reach these rows as they reach a Daktronics Playback row.
- **O7. The player.** On a TriCaster's list (Kind Switcher) each picture and video carries one more tag, the player picked for
  it: `ddr1`, `ddr2`, `gfx1` or `gfx2`. Nothing picked: the default set on that row, which starts as `ddr1` for a video and
  `gfx1` for a picture. A courier that adds media
  to players uses it; with no such tag it uses `ddr1` for a video and `gfx1` for a picture. An older courier ignores it. A 3Play's list has none.

Before the first real delivery, check on each machine which folder its software reads, which file types it takes, and that
it is not disturbed while running. Until its folders are picked in Setup, the courier copies nothing.
