// ---------------------------------------------------------------------------
// Why a deck write or delete is blocked, shared by the Device store and views.
// ---------------------------------------------------------------------------

import { FIRMWARE_DECK_WRITE_BLOCKED } from "@shared/firmwarePresentation";

export interface DeviceWriteInput {
    firmwareInstalling: boolean;
    syncing: boolean;
    connected: boolean;
    stale: boolean;
}

/** Why no deck write may start right now, or `undefined` when it may. */
export function deckWriteBlockedReason(input: DeviceWriteInput): string | undefined {
    if (input.firmwareInstalling) {
        return FIRMWARE_DECK_WRITE_BLOCKED;
    }
    if (input.syncing) {
        return "Wait for the sync to finish";
    }
    return undefined;
}

/** Why a delete/remove may not start, or `undefined` when it may. */
export function deleteDisabledReason(input: DeviceWriteInput): string | undefined {
    const busy = deckWriteBlockedReason(input);
    if (busy !== undefined) {
        return busy;
    }
    if (!input.connected) {
        return "Connect the deck to delete files from the deck";
    }
    if (input.stale) {
        return "Reconnect and refresh before deleting files";
    }
    return undefined;
}
