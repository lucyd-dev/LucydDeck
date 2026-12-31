# Navigation names its views; firmware lives in Device; editor history stays per page

The top-level views are Deck, Plugins, Device and Settings, each permanently visible with its name in the sidebar. Sidebar sections stay contextual to the active view and remain `?section=` links, so they are directly linkable and work with Back and Forward. Plugins shows one section, Installed plugins.

Firmware information, the release update and the current deck firmware live in the Device → Firmware section. A local firmware image stays a developer task under Settings → Advanced, so the normal Settings list keeps Appearance, Data, About and Advanced. Connect, Refresh and Sync remain global device actions in the Device header as ADR 0001 describes, and the sidebar update dot points at Device.

Pages keep their stored IDs when keys or pages are rearranged; sorting never renumbers a page. The editor supports dragging icons onto keys and dragging a key onto another key. Dragging a key onto an occupied key asks whether to Swap or Cancel and never replaces content silently. Copy, paste and duplicate act on keys; undo and redo cover every change to the open page's document, keep up to 100 entries per page, survive page switches, and never undo device actions. The save state is shown in the editor toolbar so closing the inspector does not hide whether the page is saved.

ADR-0019 extends the Settings list with a General section before Appearance (window and startup); the existing section criteria and linkable section queries stay the same.

## Consequences

- Page labels remain the one-based "Page N" display of stable page IDs; sorting or drag-and-drop does not renumber or migrate references.
- Leaving an input, textarea or dialog keeps its native editing shortcuts; the editor shortcuts only act on the board.
- Paste and duplicate are explicit edits and are undoable in one step; an occupied drop target still requires the Swap confirmation.
- Settings keeps an Advanced section for the local firmware image; Device owns the Firmware section for version and release updates.
