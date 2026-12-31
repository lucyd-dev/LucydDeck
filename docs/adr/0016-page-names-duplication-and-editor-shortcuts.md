# Page names, duplication and editor shortcuts

## Page names

A page's identity stays its numeric file id (`<id>.json`, 0 to 255). The optional top-level `name` on a page JSON is a display name only: it is at most 40 Unicode codepoints, may repeat on several pages, and has no path or identity meaning. `shared/pages.ts` owns the one rule (`MAX_PAGE_NAME_LENGTH`, `normalizePageName`, `pageLabel(id, name?)`): non-strings and empty values are ignored without blocking the page, control and line characters become spaces, outer whitespace is trimmed, internal spaces stay, and excess is truncated to 40 codepoints. It is not an entity name; the profile/icon grammar does not apply.

`validatePageConfig` normalizes the name non-fatally and drops unknown or invalid names. `serializePageConfig` writes it only when set, in the fixed order before `buttons` (`{"name":"Focus","buttons":{...}}`), so unnamed pages stay byte-identical to the existing fixture. There is no migration: old pages without a name are neither rewritten nor re-synced and display `Page N`.

ADR-0010 still owns the one artifact. `createPageArtifact` includes the name in the canonical bytes and therefore in the CRC-32. Renaming a page changes its bytes and CRC, so it appears as Changed / Pages to send and uploads on the next sync; the firmware ignores the field, stores the file and reports the same CRC afterwards (In sync). There is no deck command and no firmware or wire change. This consequence is deliberate: keeping a local-only name would break ADR-0010's rule that the listed hash is the hash of the uploaded bytes.

Storage reads the name from the same artifact as the CRC (no second file read): `listPages`, `scanLibrary`, `scanReferences` (`pageName` on a hit), export and import carry it. `buildInventory`, Device, Review, delete/reference copy and the action picker show the local name where a local page is known and fall back to `Page N` for device-only or unreadable pages. Page identity everywhere, including the delete target, is still the numeric id; the name is display only.

Renaming happens only on the active page through `PageDocument.setPageName` and the `setPageName` intent: one undo step per typing burst (coalescence key `page:name` inside `COALESCE_WINDOW_MS`), undoable/redoable, on the same autosave, dirty and blocked-save path as key labels. The sidebar shows the active page's live name from `editor.page.name` and other pages' `PageMeta.name`; a non-active card selects its page first and then opens inline rename, so no write bypasses the open document.

## Duplicating a page

`StorageService.duplicatePage(profile, sourceId)` is the host use case behind `storage:duplicatePage` (`{profile, id}` to `PageMeta`, ADR-0015). It reads the source, checks only the page shape (`isPageConfig`), picks the smallest free id 0..255 with `nextPageId` (moved to `shared/pages.ts`) and writes the bytes unchanged under the new id. The copy therefore keeps keys, labels, colours, actions, icon references, the page name, unknown top-level fields and any invalid steps; a missing or unparsable source writes nothing, and a full profile reports the same 256-page error text as `createPage`.

The `duplicatePage` intent flushes the active page first. If the flush fails (invalid steps or a storage error), nothing is duplicated and the user is told to fix or save the page first. Then the host call runs, the page list refreshes, the copy loads from disk and opens, and the selection clears. Page create/duplicate/delete have no undo entries (consistent with ADR-0011); the copy starts with an empty history. Placement is the smallest free id, display keeps numeric id order — sorting is out of scope. Success copy is `Duplicated “<display name>”`, or `Duplicated Page N` when unnamed; errors use the existing storage messages.

## Editor shortcuts and multi-select

All board shortcuts go through `resolveEditorShortcut` and `BoardEditorView`. They act only when no input, textarea, select, contenteditable field, open dialog, menu, listbox or combobox owns the event, when no dialog is open, when the event is not `defaultPrevented`, and when the action is executable in the current state. `preventDefault` runs only for a handled action; `event.repeat` is ignored for Cut, Duplicate, New page and page switching. Inputs, dialogs and menus keep their native keys (this supersedes the "always Page N" sentence of ADR-0011 for page display; ADR-0011's per-page history and no device undo still stand).

- Cut (Ctrl/Cmd+X) copies occupied selected keys to the internal clipboard and clears them in one undo step; the selection stays.
- Delete/Backspace clears occupied selected keys in one undo step only when the selection has content; Escape clears only the selection (not undoable).
- Ctrl/Cmd+A selects all filled keys; Ctrl/Cmd+Arrow moves the occupied selection one cell when every target is on the board and free or inside the selection (one undo step, selection follows, blocked shows `Those keys do not fit there.`; no swap).
- Ctrl/Cmd+PageUp/PageDown switches pages in numeric id order with no wrap; Ctrl/Cmd+Shift+N creates a page with the existing toasts.
- The inspector bulk mode sets one label for all selected keys (`setLabel` / `PageDocument.setKeysLabel`, coalescence `bulk:…:label`). The bulk hint names label, colour, icon, clearing and the Ctrl+A / Esc / Ctrl+Arrow selection aids. Toolbar titles and sidebar tooltips show platform labels (`Ctrl` on Linux/Windows, `⌘`/`⇧⌘` on Mac).

ADR-0012 (document owns edits, session owns selection), ADR-0013 (views render projections), ADR-0015 (channel map/use cases) and ADR-0010 (artifact owns bytes) continue in force. ADR-0019 adds Settings → General before Appearance (window and startup) without changing the page/editor rules here.
