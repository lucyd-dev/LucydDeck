# Scan, plan and execute own one sync step each

A refresh used to mix reading the library, reading the deck, detecting renames, deciding removals and executing transfers in one service. A planner bug and an executor bug looked the same, and the library pages were hashed while scanning and read and hashed again while uploading. `StorageService.scanLibrary()` now builds one main-side library snapshot per refresh that carries the summary inventory, references, page artifacts (canonical bytes and CRC) and icon bytes with their hashes. Neither the planner nor the executor reads or hashes a page or icon again.

The planner is pure: `planSync(library, deck, policy)` in `shared/syncPlan.ts` returns `DiffPlan` and makes every decision (CRC comparison, renames and their fallback, removals, prune safety, legacy-icon policy, missing icons and plugin commands, active profile). It has no filesystem, Electron, logging, device or lock dependency, so its tests use plain objects. The removal policy lives in the policy too: an explicit sync plans removals (`"include"`), and a future background pass can plan `"skip"`. A legacy-name icon the planner allows carries its existing-name write flag in the plan, so the executor does not apply name policy.

`SyncExecutor` performs the plan verbatim with the page artifacts and icon bytes from the snapshot that built it. It has no storage, filesystem, name-policy or removal-policy dependency, and it decides nothing: it runs create, rename, page and icon transfers, removals and active-profile in the fixed order and reports progress. A missing source artifact is an invariant error, not a reason to skip an operation; it is detected before progress or any device call, so it throws without an `aborted` event.

`DeckSnapshotService` keeps the last accepted connected plan bundles (plan plus source artifacts) under opaque `planId`s and exposes the id in the snapshot. `sync:execute` accepts only `{ planId }`; the main process resolves the exact bundle Review rendered and runs it. If the library or deck moved on and the id is gone, the request is refused with "This sync plan is out of date. Refresh the deck and review it again." `sync:reconcile` and the second reconcile path are gone.

This amends ADR-0010's consequence that `executePlan` rebuilds the artifact at upload time: the upload uses the artifact from the scan that compared the plan. An edit or delete after the snapshot does not change the reviewed plan; the next refresh sees it and the old plan id becomes stale. ADR-0006's rename rule, prune safety and operation order are unchanged and now live in the pure planner and executor.

## Consequences

- The library is read and hashed once per refresh; pages send their scanned canonical bytes and CRC, icons their scanned bytes.
- Planner tests need no filesystem, fake deck, transfer or lock; prune safety and the rename rule each have a direct pure test.
- The Review renders the snapshot's plan and the executor runs the same main-side plan bundle; the renderer sends only the plan id.
- `sync:execute` rejects an unknown or expired `planId`, and `sync:reconcile` no longer exists.
- `DeckSnapshotService` retains up to four recent connected plan bundles for overlapping refreshes; a connected snapshot with a null plan clears earlier bundles, while an offline snapshot leaves them alone. A successful execution consumes its bundle, so replaying the same plan id is refused as stale; the plan is kept after a failed execution for retry. A plan older than the bounded window is also refused as stale, and the renderer closes that edge with its existing refresh-and-review message.
