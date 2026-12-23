# The whole season (contract 1.4)

**Status: 1.4, agreed (Dec 23, 2026).** Changes which games and files a list carries, for every list (`board-list.md`,
`machine-list.md`). The format, the schema, its limits and every reading rule stay as they are, so a courier installed
before this reads such a list as it is. Where `board-list.md` or `machine-list.md` says "7 days", this says what holds now.

- **N1. The season.** `windows` and `files` cover every game from today to the end of the school year, not 7 days. Rules
  P1 to P7 and O1 to O7 hold. A Daktronics button plays one file name, so P3 still holds there: the next game's file for
  the same button comes once the game before it ends.
- **N2. 50 games.** `windows` still holds at most 50: the soonest. A file only a later game uses is listed with no
  `eventKeys` until that game is among the 50.
- **N3. A full list.** Over 2,000 files or 1 MiB, the latest games' files are left out until there is room. The season's
  own files, the logos and the colours file never are.
- **N4. Looking in Drive.** The Scheduler looks at every file for the coming 7 days each time. A later game's file is
  looked at every 6 hours, a few at a time, so a new season's list can take several runs to fill. A file that hasn't
  been looked at yet is not listed.
- **N5. Names on a machine's own list** (replaces O4's last sentence). Different media under one name at different games
  are all sent: the media added first keeps the plain name, another game's has its first game's day (`Runout Oct 14.mp4`; a second game that
  day, its time too: `Runout Oct 14 7pm.mp4`),
  another group's its group's name. A name stays the same when an earlier game ends.
- **N6. What the courier does with it.** Send now first, then the soonest game's files. A file no listed game needs in
  the next 7 days is copied only while the drive keeps 20 GB free after it, and never while a game is on. "Clear out old files" offers only
  what no list names, so a file for any listed game later this season is never offered.
