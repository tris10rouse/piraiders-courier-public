# Files marked to stay (contract 1.7)

**Status: 1.7 (Dec 26, 2026).** One more file beside a board's list. The list's format, its schema and every reading rule
stay as they are. A courier installed before this never opens it.

- **Y1. Place.** `To Boards/<boardKey>/stay.json`, beside that board's `list.json`, for every board that has a list.
- **Y2. Format.** UTF-8 JSON by the byte rules of L1, exactly these members: `contractVersion` (`piraiders-stay/1`),
  `boardKey`, `staySequence` (a whole number from 1, higher at each change) and `files`, at most 2,000 of `{ "md5": … }`,
  the lower-case MD5 of a file marked to stay.
- **Y3. What a mark means.** Clear out old files never offers a file with that content, in a job's folder or in Previous,
  also after a rollover. It copies nothing, holds nothing and changes nothing in the list.
- **Y4. The Scheduler** keeps naming a marked file after its game, after the rollover and when the file has left Drive, until the
  mark is taken off. A mark follows the content: a new version of the file is marked by its new MD5 as well, and the old
  one stays named.
- **Y5. The courier** keeps the last good file it read. One that is missing, broken, for another board or not newer takes no
  mark away. One that is there but was never read stops all clearing out until it can be read.
- **Y6. No file at all**, from an older Scheduler, means that nothing is marked.
