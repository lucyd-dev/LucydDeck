import { describe, expect, it } from "vitest";
import { deckWriteBlockedReason, deleteDisabledReason } from "./deviceWrite";

describe("device write blockers", () => {
    it("prioritises firmware, then sync, then connection and stale state", () => {
        expect(
            deckWriteBlockedReason({
                firmwareInstalling: true,
                syncing: true,
                connected: true,
                stale: false,
            }),
        ).toBe("Wait for the firmware update to finish");
        expect(
            deckWriteBlockedReason({
                firmwareInstalling: false,
                syncing: true,
                connected: false,
                stale: true,
            }),
        ).toBe("Wait for the sync to finish");
        expect(
            deckWriteBlockedReason({
                firmwareInstalling: false,
                syncing: false,
                connected: false,
                stale: false,
            }),
        ).toBeUndefined();
    });

    it("explains why a delete is unavailable", () => {
        expect(
            deleteDisabledReason({
                firmwareInstalling: false,
                syncing: true,
                connected: true,
                stale: false,
            }),
        ).toBe("Wait for the sync to finish");
        expect(
            deleteDisabledReason({
                firmwareInstalling: false,
                syncing: false,
                connected: false,
                stale: false,
            }),
        ).toBe("Connect the deck to delete files from the deck");
        expect(
            deleteDisabledReason({
                firmwareInstalling: false,
                syncing: false,
                connected: true,
                stale: true,
            }),
        ).toBe("Reconnect and refresh before deleting files");
        expect(
            deleteDisabledReason({
                firmwareInstalling: false,
                syncing: false,
                connected: true,
                stale: false,
            }),
        ).toBeUndefined();
    });
});
