# Deck active state is pulled by snapshot and followed by absolute events

The deck knew its displayed profile and page only at runtime, and the host had no way to read them. The app now shows the deck's state in Device → Info as **Showing on deck**, separate from the editor's active profile, and follows changes live.

The wire contract adds `CMD_GET_ACTIVE_STATE` (`0x06`), `RESP_ACTIVE_STATE` (`0x83`) and the unsolicited `EVT_ACTIVE_STATE` (`0xA1`). The payload is `{ "profile": string, "page": number | null }`: `profile` is `""` when no profile is selected, and `page` is the displayed page id `0..255` or `null` when the deck is blank. Both fields are required; `profile` is never a page name. A long profile name streams the JSON with the M-bit set like the other list responses. `protocol_version` stays `1` and the host never gates the feature on the firmware version.

`EVT_ACTIVE_STATE` is an absolute snapshot, not a delta, emitted only when the effective state changes (host profile/page commands, internal `PAGE:`/`PROFILE:` actions, active-profile rename, deletes that reselect or blank the deck). Receivers apply it idempotently. It is never ACKed and can arrive before the ACK of the command that changed the state, so `UsbService` reassembles `0xA1` in its own M-bit accumulator and timer next to `0xA0`, independent of the single pending command; it never touches the pending command's stream. Disconnect and transport errors reset the accumulator. No retry loop or periodic polling is added.

`DeviceService.getActiveState()` sends `0x06`, expects `0x83` and validates the JSON through the shared pure parser in `shared/protocol.ts`. `DeckSnapshotService.snapshot()` reads it in the same connected read as info and both lists, tolerantly: a timeout, transport error, unsupported command or malformed/partial payload leaves `DeckSnapshot.active` `null` and logs one warning without failing the snapshot, inventory or plan. Offline snapshots carry `active: null` so a stale page is never presented as live. The `usb:event` channel carries `{ type: "active-state", active: ActiveState | null }`; no new invoke channel is added, existing `DeviceLock`/`assertIdle` gating applies, and `FirmwareSession`/the quit guard are unchanged.

The renderer's `deviceStore` holds the active state from the snapshot, updates it from `active-state` events only while connected, and clears it on disconnect. `deviceView.ts` owns the copy: one **Showing on deck** row with `<profile> · Page N` or **Blank**; the row is omitted when the state is unknown, failed or offline (no older-firmware fallback copy; host and firmware are updated together). `DeviceView.vue` only renders the projection.

Active state is runtime-only in the firmware and is not persisted across reboot or a firmware flash; after a flash the normal reconnect/snapshot path pulls the boot selection. Events can be lost on TX drop or link loss; the pull on connect/reconnect, Device Refresh, snapshot and after sync/firmware return heals that without sequence numbers.

## Consequences

- The active-state wire surface is one small additive command/event pair; inventory, plan, sync and `FirmwareSession` behavior do not depend on it.
- A failed active-state read can never break a snapshot or disable sync.
- Hardware acceptance of event timing, M-bit streaming from real firmware and flash/return refresh remains a separate hardware gate.
