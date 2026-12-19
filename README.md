# PiRaiders Courier

Courier copies broadcast media from a shared folder to Windows playback machines. It checks the media list, respects game holds and produces status reports.

## Check the source

Use Node 22.23.5 and run `npm run check`. The repository includes the pinned runtime dependencies in `vendor/`. The check runs the application tests and verifies the Engine pins and sample media lists. Some Windows cases skip on Linux.

The read-only GitHub workflow runs the same checks on Linux and Windows. Windows also builds an isolated package, splits the ZIP and verifies its manifest. See [Deployment](DEPLOYMENT.md) for the release tools, private handoff and recovery steps.

## Scope

This development copy includes the app, packaging source, exchange contracts, test vectors, release checks and vendored dependencies. Keys in the test vectors are public examples. Never reuse them to sign real files. The original coordination tools, private queue, live service configuration and release binaries are excluded. Historical references in source comments may point to omitted documents.

Use isolated test folders. Never connect a review build to a live media share or production playback system. Third-party notices remain with their respective files. No new license is granted for the project.
