# A page document owns edits, saving and thumbnails; the store owns the session

`profileStore` was simultaneously the library session, the open page's working copy, undo history, the autosave loop, external-change detection, clipboard and thumbnail loader, and it returned 71 members that views and tests mutated directly. The document side now lives in `PageDocument` (`src/editor/pageDocument.ts`): it owns clone-and-validate, mutations with per-page history, dirty/revision with one dirty rule, the single debounced write loop, deferred pages with invalid steps, profile/page retirement, external-mtime tracking with reload/keep-local, and the thumbnail cache. It is framework-free, receives a storage port plus injectable timers/clock, and returns immutable projections; async failures and page listings are emitted as events that the session turns into toasts and session state.

The Pinia store is the editor session only: active profile and page, library listings, selection, clipboard, loading/error/onboarding state and toast policy. It exposes `{ session, editor, intents }`: readonly projections for views/tests and a documented intent list (`setLabel`, `addStep`, `undo`, `selectProfile`, `createPage`, delete aftermaths, and the other editor/session actions). `profileStore.ts` has one runtime export, `useProfileStore`; helper constants and types live in `src/editor/`. Views read projections such as `editor.board`, `editor.selected`, `editor.selection`, `editor.save` and `editor.thumbnails` and never mutate raw page buttons or store refs.

`DeckSidebar` no longer loads page previews itself. The document caches thumbnails for the profile's pages with one stale-safe loader while keeping the open page live from its working copy, and refreshes them through the same write loop and dirty rule. Every view/test write goes through an intent; `profileStore.guard.test.ts` guards the documented intent list and forbids raw writes in views, components and their tests.

## Consequences

- Autosave, write queueing, blocked invalid pages, retirement, external mtime/reload/keep-local and thumbnail caching are tested at the document seam with a fake storage port and timers, not through Pinia or mocked IPC.
- The session store returns three members instead of the earlier 56–71 fields; constants such as `AUTOSAVE_DELAY_MS`, `pageHistoryKey` and `nextPageId` moved to `src/editor/`.
- Validation at load preserves invalid action steps so the user can fix them; the save gate blocks them and canonicalisation happens only on valid writes.
- #35 consumes `editor.thumbnails` and the readonly projections for its view-decision moves; this change does not move the delete/firmware/review flows.
- Visible behaviour and UI copy stay unchanged.
