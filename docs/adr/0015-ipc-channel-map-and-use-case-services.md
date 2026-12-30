# A channel map owns the wire contract; services own the use cases

`electron/main/ipc/register.ts` was a pass-through for most channels, but it also hid page validation and canonicalisation, the dropped-action warning toast, icon path validation, image data-URL decoding, a process-global `iconHashCache`, deck write locking, upload lookups, sync plan hand-off and error-toast policy. `src/ipc/client.ts` hand-spelled every wrapper against `shared/ipc.ts`, so an envelope or channel change touched several files and most channels had no handler shape test.

`shared/ipc.ts` now declares one `channelMap`. Each channel entry owns its wire name, the request builder used by the typed renderer client and its response data type; `channels`, `RequestMap`, `ResponseDataMap`, `ResponseMap` and the `createClient(group)` wrappers in `src/ipc/client.ts` derive from that map. Adding a channel is one channel-map entry plus its main-process use case. The unusual `firmware:getState` / client `state()` pair is an explicit `clientMethod` alias on its spec rather than a hand-written wrapper. Channel names, payloads, event channels and the public `window.lucyd` bridge (`invoke`, `on`, `off` in `electron/preload.ts`) stay unchanged.

`electron/main/ipc/register.ts` maps each channel to a use case that returns response data or throws. `register()` owns only the success/error envelope (`electron/main/ipc/envelope.ts`) and the failure log line. Service event bridging moved to `bridgeEvents.ts`; `broadcastEvent` lives in `broadcast.ts`.

The use cases live behind their services:

- `StorageService.savePageFromEditor()` validates, canonicalises, warns about dropped actions and writes; `StorageService` also owns the storage error-toast policy through an injected `ToastNotifier` port.
- `ImagePipelineService` owns icon listing with an **instance** `iconHashCache` (no module state), preview, icon bytes, path validation/picker import and data-URL import (decode, temp crop file, cleanup). The native picker is an injected dialog port wired in `main.ts`.
- `DeckService` owns direct deck use cases: connection change guard (updates only), write-locked profile/page/icon commands, page-artifact and icon uploads, device-file delete, snapshot and reviewed-plan execution/stale handling. It holds the existing `DeviceLock` policy that used to sit in the adapter.
- `SettingsService` owns the settings snapshot, partial update and data/logs folder opening via injected version and `shell.openPath` ports.
- `PluginService` owns the plugin use-case error-toast policy through the same `ToastNotifier` port.
- `DeleteService`, `SyncExecutor`, `DeckSnapshotService` and `FirmwareSession` keep their existing ownership.

Error toasts are emitted by services (through the notifier wired to `app:toast` in `main.ts`), not by the adapter; the visible copy and when a toast appears stay the same. Each channel has a shape test (`channelShape.test.ts`) and the envelope has its own pure test (`envelope.test.ts`).

## Consequences

- Services can be tested directly for page save, icon import/cache and deck lock/upload/sync behaviour without going through Electron IPC.
- `register.ts` has no filesystem, dialog, shell, lock, plan or toast policy; a source guard keeps it that way.
- Shells and renderer stores keep the same client method names and request signatures because `createClient` derives them from the channel map.
- A new channel needs one `channelMap` entry, one use case in `register.ts`, and its shape/use-case tests.
- The public wire and `window.lucyd` surface are unchanged; no visible UI copy or flow changes.
