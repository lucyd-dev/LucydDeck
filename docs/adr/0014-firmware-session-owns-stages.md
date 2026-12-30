# A firmware session owns stages behind five entry points

`FirmwareService` was a 1,196-line god object holding release policy, manifest download and verification, the HID handoff, serial-port location, the esptool write, the return poll, retry, cancellation, copy and the quit signal. Ten public methods and six mutable fields shared one test surface, and `electron/main.ts` read `state.phase === "handoff"` to arm the quit guard and `isBusy()` to block quitting.

`FirmwareSession` now exposes only `state`, `check`, `start`, `cancel` and `retry` (`electron/main/services/firmware/FirmwareSession.ts`). `state()` refreshes the deck when connected and recovers stale errors like the old `refreshDeckInfo`; `check()` is release check; `start()` starts a release update or selects/confirms a local image; `cancel()` and `retry()` keep their meanings. The six IPC channels and payloads do not change: `firmware:update` and `firmware:flashLocal` both map to `start()` with a discriminated request.

Behind the session sit four stages with narrow ports and tests that do not build the whole machine:

- `ReleaseStage` owns the one eligible pending release, check policy, silent/manual failures, release reconciliation and download/staging cleanup.
- `ImageStage` validates local `.bin` files and staged downloads against the app-slot bound; it is stateless.
- `FlashSession` owns one handoff-to-write attempt, HID-drop and loader-port timeouts, progress, flasher error mapping and the retained bootloader write used by Retry. Retry writes again on the recorded port without a second handoff.
- `ReturnStage` polls for the deck's return, reads its version and classifies `NoReturn`, `NoVersion`, `VersionMismatch` or `done`.

The session owns the one `FirmwareState`, `DeviceLock` acquisition for updates and confirmed local flashes, the per-operation cancel scope and event delivery (`onState`, `onProgress`, `onTransition`). `shared/firmwarePresentation.ts` exposes one pure status projection (`firmwareStatus` / `firmwareStatusChange`) used by `presentFirmware` and therefore Settings and the renderer, and by the main process/quit guard; this builds on the single presentation surface from ADR-0013. `QuitGuard` follows the published transition into the flash-owning busy status instead of a phase string: entering busy arms the guard once per flash (including a Retry write), busy status blocks quitting, and leaving busy unblocks it.

## Consequences

- Stage tests supply only the ports they need (image filesystem, release source, USB/flasher/locator, or return clock); Retry, cancel and timeout have direct transition tests.
- `shared/firmware.ts`, `FirmwareState`, IPC payloads, preload and all visible copy stay unchanged. ADR-0008's handoff, ROM-bootloader and app-slot rules are asserted, not changed.
- `electron/main.ts` has no firmware phase comparison or `isBusy()` call; the quit guard's blocking state comes from the shared status transition and its dialog copy from `quitDuringFlashDialog()`.
- `DeviceLock`, `PortFingerprint`, `RomPortLocator`, `EsptoolFlasher`, `SerialPortAdapter` and `ReleaseSource` remain the healthy seams they were; #37 can thin the IPC transport without moving firmware policy.
