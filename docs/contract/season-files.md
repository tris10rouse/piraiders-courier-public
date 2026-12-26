# Files stay for the season (contract 1.5)

**Status: 1.5 (Dec 26, 2026).** Changes what a courier does with the files it has put on a machine. The list's format, its
schema, its limits and every reading rule stay as they are, so any courier reads any list. Where `board-list.md` says that
the courier clears its Previous folders at the rollover or after the next event (decision H), this says what holds now.

- **K1. A file stays.** A file the courier delivered stays in its folder after its game, after it leaves the list, and
  when its button gets another file. The version a newer file replaces stays in Previous. Nothing goes by itself.
- **K2. The rollover.** A list with a later `schoolYear` than this machine's lists had before. A missing, unreadable,
  empty or older list is never one, and neither is an old list that is read late.
- **K3. After it.** The courier says once what last season left on the machine, and lists it first in "Clear out old
  files". A file goes only when the person at the machine ticks it and confirms. That screen offers only files the courier put there
  that are unchanged, that no list names and no button points at, and nothing at all while a game is on or a list is
  missing or over a day old.
- **K4. A full drive** deletes nothing. The courier says that there is no room, and clearing out stays the person's choice.
- **K5. A file to keep.** A file that a list names is never offered. To keep one on the machine past its last game or past
  the rollover, the Scheduler goes on listing it, with no `eventKeys` once no listed game uses it.
- **K6. Older couriers** clear Previous as `board-list.md` says until they are updated. `clearsPrevious` in the fixtures
  is still the answer to "is this list the rollover?".
