# Views render projections and call intents; decisions live in pure seams

After #34 the editor session already exposed readonly projections and intents, but the Device, Settings, Plugins and Inspector views still derived copy, grouping, blockers and delete flows themselves. The same delete-with-references decision existed in the device store, the plugin view and the device files view; firmware status, blocked reasons and dialog copy lived across the firmware store, two Device/Settings surfaces and the main-process quit guard; review rows and inspector rows had no tested projection.

Views now render only. Pure, framework-free projections and one delete flow own every derived label, count, warning, blocked reason, confirmation and outcome sentence:

- One `deleteWithReferences` flow (`src/device/deleteWithReferences.ts`, copy in `src/device/references.ts`) covers two-sided page/icon/profile deletes, plugin removal and the Device → Files deck-only remove. Stores inject scan, dialog, toast and IPC ports; the confirm-store confirmation and the plugin dialog are only presenters. Partial deletes, retries and aftermath/refresh rules stay in one place.
- `shared/firmwarePresentation.ts` owns firmware status, release copy, blocked reasons, confirmations, progress copy and the native quit-guard dialog text. `firmwareStore` exposes one `presentation` projection; Device → Firmware, Settings → Advanced, the Device header and `electron/main.ts` consume the same copy.
- `src/device/review.ts` exposes `reviewRows` (groups, rows, badge, warnings, footer, empty state); `src/device/deviceView.ts` and `src/device/deviceWrite.ts` expose the Device header, info and files projections plus device write blockers.
- `src/editor/inspectorProjection.ts` and `src/editor/pluginCommandProblem.ts` own Inspector selection/action copy and plugin advisories; `src/editor/editorDialogs.ts` owns the board/paste/move dialog copy. Views keep layout, focus, drag and local interaction state.
- `PageDocument` continues to own page thumbnails (#34); `DeckSidebar` still renders `editor.thumbnails` and has no preview loader or local delete state.

## Consequences

- Every projection and the delete flow are unit-tested with plain objects or fake ports; DOM tests cover the rendered copy and actions, and source guards keep IPC clients and duplicated delete/inventory copy out of views.
- User-facing copy and behaviour stay unchanged. Device-only removal still does not scan library references, the plugin removal keeps its own dialog, Settings → Advanced keeps its local-image flow, and firmware release updates stay in Device → Firmware with local images in Settings → Advanced.
- #36 (firmware session ownership) stays separate: only the shared presentation module changed for the renderer and quit guard.
- #37 transport thinning can build on the narrowed store/controller seams without moving view logic again.
