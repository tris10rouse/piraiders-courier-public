# Courier packaging and deployment

This repository develops, checks and releases the courier. Courier handles media only. The generated lists under `docs/contract/fixtures/from-scheduler/` exercise holds, disabled playback systems and delivery timing. Never copy a Scheduler roster into Courier.

## Check a change

1. Use Node 22.23.5. Run `node --test tests/publish.test.js` when working on releases and `npm run check` for final verification. The release tests use simulated GitHub responses, including refused or stale commits, failed jobs, malformed parts, drafts and retention decisions.
2. On Windows x64 use the official runtime matching `packaging/node-pin.json`. The final step in `.github/workflows/check.yml` shows the exact PowerShell commands to build, compress, split and compare the package hash. Rerun that read-only workflow manually for a selected branch if needed.
3. Inspect the result of both jobs. The check's own package is a rehearsal: its build number is the workflow run's, and it is never published.

## How a release happens

Passing checks are the only gate. Merging to `main` is a release when it changes something the package holds. A merge of only notes, tests or tools publishes nothing (`PUBLISH_NOTHING_NEW`), so no machine restarts for it:

1. `check` passes on Linux and Windows for the push to `main`.
2. `.github/workflows/publish.yml` asks `tools/release.js decide` whether that commit is still main's head, fully checked and not published yet. It builds on Windows without a write token, makes a draft release, reads the parts and manifest back, then publishes it as the latest release, tagged `courier-<version>`. The newest five are kept.
3. The Scheduler copies the newest release into Drive for each paired machine, without a key. The machine installs it at a safe moment. See [the update contract](docs/contract/updates.md).

The version is the one in `package.json` plus `-build.<commits on main>`. Machines only install a higher version, so never lower `package.json`'s version or rewrite main's history. It starts at 0.2.0 here because the earlier private repository published 0.1.0 builds with higher build numbers.

Never put credentials, signing keys, media, lists from a live share or anything about a school in this repository. The package holds only `src/`, `vendor/`, `packaging/` and `package.json`, and it is public.

## If something goes wrong

- A publish that fails removes its own draft. Fix the cause and merge, or rerun the failed run.
- To withdraw a bad build, revert it on `main`. That publishes a higher version. Never delete a release or point back at an old one.
- A build that doesn't start goes back to the version before by itself (I6). Holds and open files always win, and nothing forces an update during a game.
