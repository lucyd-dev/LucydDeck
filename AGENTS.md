# LucydDeck

The desktop host for the LucydDeck, an ESP32-S3 stream deck. Vue 3 renderer, Electron main process, and firmware in a separate repository (`lucyd-dev/LucydDeck-firmware`).

## Agent skills

### Issue tracker

GitHub Issues in this repo and in `lucyd-dev/LucydDeck-firmware`, so a host ticket and the firmware change it waits on share one system. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical roles, unmodified. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` at the root, ADRs in `docs/adr/`. See `docs/agents/domain.md`.

Spec body checklist: `docs/agents/spec.md`. Review standards: `CODING_STANDARDS.md`.

Plugin author docs: start at `docs/plugin-development.md`; the reference is `docs/plugin-api.md`.

Deck and UI test loop: `docs/agents/hardware-test.md`; the CDP driver is `scripts/cdp.mjs`. Tray, background, autostart and single-instance pass: `docs/agents/tray-test.md`.

## Workstreams

All four are done; the tracker holds their closed specs.

1. **Firmware targets and delete.**
2. **UI finish.**
3. **Plugin integration.**
4. **Firmware updater.**

The next workstream writes its own spec in the tracker.

## Environment

- Development and agent work: the main checkout in WSL.
- Windows build check: a separate Windows clone. Sync it with git and do not develop features there. The Windows host pass, including the deck handover from usbipd, is in `docs/agents/windows-test.md`.
- Firmware: the firmware checkout in WSL, built and flashed with PlatformIO over usbipd. A Windows clone is a fallback, not the working copy. Setup is in `docs/wsl-usb.md`.
- A fresh worktree: `scripts/worktree-setup.sh`. It links the main checkout's `node_modules`, installs without rewriting `package-lock.json`, and points git at the commit-message hook.
- The renderer never imports `node-hid`, `sharp` or `electron`.
- Deck and UI testing: `docs/agents/hardware-test.md`. Use the main checkout's Electron binary if a worktree has no `node_modules/electron/dist`.
- Tray/background testing: `docs/agents/tray-test.md`. Isolate both `LUCYD_DECK_DATA_DIR` and `XDG_CONFIG_HOME`/login items; the single-instance lock follows Electron's userData folder, not the data dir, so use a separate `--user-data-dir` or stop other instances.
- Plugin author docs: `docs/plugin-development.md` and `docs/plugin-api.md`.
- Review standards: `CODING_STANDARDS.md`. Spec body: `docs/agents/spec.md`.

## Code map

- `shared/`: wire, schema, action grammar, entity names, the page artifact and device identity (`artifact.ts`, `identity.ts`), sync planner, delete result, firmware release policy, tray presentation (`trayPresentation.ts`), IPC contract (`ipc.ts` holds the one channel map that derives channel constants, request/response maps and typed clients). Unit tested.
- `electron/main/services/`: `StorageService` (page use cases, save policy and storage notices), `UsbService`, `FileTransfer`, `DeviceLock`, `DeviceService`, `ImagePipelineService` (icon use cases and its instance CRC cache), `DeckService` (direct deck use cases, uploads, delete-file, snapshot and sync hand-off), `SettingsService`, `DeckSnapshotService`, `SyncExecutor`, `DeleteService`, `ReleaseSource`.
- `electron/main/services/firmware/`: `FirmwareSession` (`state`, `check`, `start`, `cancel`, `retry`) owns one firmware operation and its deck lock/cancel scope; `ReleaseStage`, `ImageStage`, `FlashSession` and `ReturnStage` sit behind it. `shared/firmwarePresentation.ts` supplies the shared status projection/transition to the renderer and the quit guard.
- `electron/main/services/flash/`: the esptool adapter, USB port fingerprint, ROM-port locator and quit guard for local firmware flashes.
- `electron/main/desktop/`: `TrayController` (tray creation/fallback, live menu/tooltip/status, one-time hint, destroy), `WindowController` (the one window, bounds, show/hide/flush), `QuitCoordinator` (close rule, before-quit/will-quit/window-all-closed, QuitGuard, parallel plugin/USB cleanup), `Autostart` (Linux XDG `.desktop`/Windows login item via ports), `startup` (single-instance lock, `--hidden`), `desktopAssets`/`appIcon`/`trayIcon` (generic public/resources path resolution) and Electron adapters. `shared/trayPresentation.ts` owns tray copy and close/hidden decisions; `public/tray.png`, `public/icon.png` and `public/icon.ico` are shipped via `extraResources`.
- `electron/main/ipc/register.ts`: channel-to-use-case map and the error envelope only; `envelope.ts` is the pure envelope, `bridgeEvents.ts`/`broadcast.ts` wire service events. `electron/preload.ts` exposes unchanged `window.lucyd`. `src/ipc/client.ts` derives clients from the channel map.
- `src/`: Vue 3 renderer, Pinia stores, router, `AppShell`, board, inspector and views. `src/editor/pageDocument.ts` is the page document seam (clone/validate, history, one write loop, external changes, thumbnails); `src/stores/profileStore.ts` is the session store exposing readonly `session`/`editor` projections and documented `intents` only. `src/device/deleteWithReferences.ts` is the one delete/remove flow with reference notes; `src/device/review.ts`, `src/device/deviceView.ts`, `src/device/deviceWrite.ts`, `src/editor/inspectorProjection.ts` and `src/editor/editorDialogs.ts` own the renderer's view projections and copy; `shared/firmwarePresentation.ts` owns the shared firmware status projection/transition, blocked reasons, confirmations and quit-guard copy for renderer and main.
- `scripts/cdp.mjs`: drives the running renderer over CDP for UI checks.

The wire, the opcodes and the firmware gaps are in `docs/protocol.md`. The firmware source and its `wiki/` live in the firmware repository.

## House rules

1. Conventional Commits on every commit.
2. No push, pull request or GitHub mutation without explicit user confirmation.
3. Ask for a review of the working tree before a large commit.
4. `npm run lint`, `npm run typecheck`, `npm run test` and `npm run build` green before a pull request. Vitest covers every pure module and service.
5. Spec questions go to the firmware wiki, not to memory.
6. Vocabulary lives in `GLOSSARY.md`.
7. Review standards live in `CODING_STANDARDS.md`; UI copy, prototypes and docs are part of review.
8. Prototypes live on `prototype/<name>` branches, never on `main`; CI rejects a tracked `prototype/`.
