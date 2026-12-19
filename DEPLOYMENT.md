# Courier packaging and deployment

Use this repo for development, packaging rehearsals and testing the release logic. Courier handles media only. The generated lists under `docs/contract/fixtures/from-scheduler/` exercise holds, disabled playback systems and delivery timing. Never copy a Scheduler roster into Courier.

## Check a change

1. Use Node 22.23.5. Run `node --test tests/publish.test.js` when working on releases and `npm run check` for final verification. The release tests use simulated GitHub responses, including refused or stale commits, failed jobs, malformed parts, drafts and retention decisions.
2. On Windows x64 use the official runtime matching `packaging/node-pin.json`. The final step in `.github/workflows/check.yml` shows the exact PowerShell commands to build, compress, split and compare the package hash. Rerun that read-only workflow manually for a selected branch if needed.
3. Inspect the result of both jobs. The build number in the public workflow is temporary. It is independent of the production sequence. No public job uploads or installs the ZIP.

## Release handoff

Record the reviewed source commit, file changes, test results and any compatibility changes. Apply only reviewed changes in the private release repository. Keep its pins, release numbering, credentials and write permissions there. Resolve differences explicitly and rerun its full checks. Any change to a release tool or workflow needs review before privileged execution.

`docs/deployment/publish.yml.example` preserves the sequence for the private maintainer. It is inert here. Do not enable it in this repository. The private workflow checks the current main revision, uses `tools/release.js decide`, builds without release credentials, creates a draft, verifies parts and the manifest, then publishes and verifies the tagged version. The real version and build must come from the private workflow.

If a rehearsal fails, stop and fix the failed step. For an approved private rollout, confirm game holds and keep the previous working version available. If startup fails, follow the rollback procedure in [the update contract](docs/contract/updates.md). Never force an update during a game.
