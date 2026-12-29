import { describe, expect, it } from "vitest";
import { FirmwareErrorCodes, idleFirmwareState } from "./firmware";
import type { FirmwareState } from "./firmware";
import {
    FIRMWARE_DECK_WRITE_BLOCKED,
    FIRMWARE_SYNC_BLOCKED_HINT,
    FIRMWARE_UPDATE_RUNNING_NOTE,
    firmwareBusyToast,
    firmwareStatus,
    firmwareStatusChange,
    firmwareUpdateBlockedReason,
    formatFirmwareReleaseDate,
    formatFirmwareSize,
    localFlashConfirmation,
    presentFirmware,
    quitDuringFlashDialog,
    updateFirmwareConfirmation,
} from "./firmwarePresentation";
import type { FirmwarePresentationInput } from "./firmwarePresentation";

const IMAGE = { path: "/tmp/fw.bin", name: "fw.bin", size: 4096, address: 0x10000 };
const RELEASE = {
    version: "0.5.0",
    notesUrl: "https://example.test/notes",
    publishedAt: "2026-10-26T02:51:50.000Z",
};

function input(overrides: Partial<FirmwarePresentationInput> = {}): FirmwarePresentationInput {
    return {
        state: idleFirmwareState(),
        progress: null,
        connected: true,
        syncing: false,
        transferring: false,
        picking: false,
        starting: false,
        ...overrides,
    };
}

function state(overrides: Partial<FirmwareState> = {}): FirmwareState {
    return {
        ...idleFirmwareState(),
        installedVersion: "0.4.0",
        board: "WAVESHARE_ESP32_S3_TOUCH_LCD_4_3",
        ...overrides,
    };
}

function releaseState(
    status: FirmwareState["release"]["status"],
    overrides: Partial<FirmwareState["release"]> = {},
): FirmwarePresentationInput {
    return input({
        state: state({
            release: {
                status,
                latest: status === "available" || status === "up-to-date" ? RELEASE : null,
                error: null,
                ...overrides,
            },
        }),
    });
}

describe("firmware presentation status and copy", () => {
    it("presents the deck card, version and model", () => {
        const view = presentFirmware(input({ state: state() }));
        expect(view.deck).toEqual({
            badgeLabel: "Connected",
            badgeTone: "success",
            connectionHint: null,
            installedVersion: "0.4.0",
            modelLabel: "Waveshare ESP32-S3 Touch LCD 4.3",
        });
        const offline = presentFirmware(input({ connected: false }));
        expect(offline.deck).toMatchObject({
            badgeLabel: "Not connected",
            badgeTone: "warning",
            connectionHint: "Connect the deck to read its firmware version.",
        });
        expect(offline.release.message).toBe("Check for the latest stable release.");
        expect(presentFirmware(releaseState("no-deck", { latest: null })).release.message).toBe(
            "Check for updates to see if a newer release is available.",
        );
        expect(
            presentFirmware({
                ...releaseState("no-deck", { latest: null }),
                connected: false,
            }).release.message,
        ).toBe("Connect the deck to check for updates.");
    });

    it("covers every release status message", () => {
        expect(presentFirmware(releaseState("checking")).release.message).toBe(
            "Checking for the latest release…",
        );
        expect(presentFirmware(releaseState("no-deck")).release.message).toBe(
            "Check for updates to see if a newer release is available.",
        );
        expect(presentFirmware(releaseState("available")).release.message).toBe(
            "Version 0.5.0 is available.",
        );
        expect(presentFirmware(releaseState("up-to-date")).release.message).toBe(
            "The deck is up to date.",
        );
        expect(presentFirmware(releaseState("newer-installed")).release.message).toBe(
            "The deck's firmware version is newer than the latest release.",
        );
        expect(presentFirmware(releaseState("no-board")).release.message).toBe(
            "The app could not read this deck's model, so no update is offered.",
        );
        expect(presentFirmware(releaseState("no-firmware")).release.message).toBe(
            "No firmware release is available for this deck.",
        );
        expect(presentFirmware(releaseState("incompatible")).release.message).toBe(
            "The latest firmware release is not available for this deck.",
        );
        expect(presentFirmware(releaseState("unknown")).release.message).toBe(
            "The deck's firmware version could not be read, so no update is offered.",
        );
        expect(presentFirmware(releaseState("error")).release.message).toBe(
            "The update check failed. Try again.",
        );
        expect(
            presentFirmware(
                releaseState("error", {
                    error: { code: FirmwareErrorCodes.Failed, message: "Server down." },
                }),
            ).release.message,
        ).toBe("Server down.");
        expect(presentFirmware(releaseState("idle")).release.message).toBe(
            "Check for the latest stable release.",
        );
    });

    it("presents the release badge, version, notes link and date", () => {
        const available = presentFirmware(releaseState("available"));
        expect(available.release).toMatchObject({
            badgeLabel: "Latest 0.5.0",
            badgeTone: "info",
            latestVersion: "0.5.0",
            notesUrl: "https://example.test/notes",
        });
        expect(available.release.publishedAtLabel).not.toBe("");
        expect(available.update).toMatchObject({
            available: true,
            checkLabel: "Check for updates",
            cancelLabel: "Cancel",
            buttonLabel: "Update to 0.5.0",
            actionNote: "Firmware 0.5.0 is ready to flash.",
            buttonDisabled: false,
            confirmation: updateFirmwareConfirmation("0.5.0"),
        });
        const failed = presentFirmware(releaseState("error"));
        expect(failed.release.badgeTone).toBe("error");
        expect(failed.release.badgeLabel).toBe("Latest release");
    });

    it("shows the update-in-progress status and suppresses normal prompts", () => {
        const view = presentFirmware(
            input({
                state: state({
                    phase: "writing",
                    release: { status: "available", latest: RELEASE, error: null },
                }),
                connected: false,
                progress: { percent: 42 },
            }),
        );
        expect(view.installing).toBe(true);
        expect(view.deck).toMatchObject({ badgeLabel: "Updating", badgeTone: "info" });
        expect(view.deck.connectionHint).toBeNull();
        expect(view.release.message).toBe("Firmware update in progress.");
        expect(view.update.actionNote).toBe(FIRMWARE_UPDATE_RUNNING_NOTE);
        expect(view.update.buttonDisabled).toBe(true);
        expect(view.progress).toMatchObject({
            visible: true,
            percent: 42,
            showPercent: true,
            showBar: true,
            barLabel: "Firmware write progress",
            stageKind: "busy",
            stageText: "Writing the firmware. Do not unplug the deck.",
            note: FIRMWARE_UPDATE_RUNNING_NOTE,
            canCancel: false,
            cancelLabel: "Cancel",
            canRetry: false,
            retryLabel: "Retry",
        });
    });

    it("shows the release check as active but not installing", () => {
        const view = presentFirmware(releaseState("checking"));
        expect(view.checking).toBe(true);
        expect(view.active).toBe(true);
        expect(view.installing).toBe(false);
        expect(view.stageLabel).toBe("Checking for the latest release…");
        expect(view.update).toMatchObject({
            canCheck: false,
            checkLoading: true,
            showCancel: true,
        });
    });

    it("keeps progress done/error stage copy and retry flags", () => {
        const done = presentFirmware(
            input({
                state: state({
                    phase: "done",
                    installedVersion: "0.5.0",
                }),
            }),
        );
        expect(done.progress).toMatchObject({
            visible: true,
            stageKind: "done",
            stageText: "Firmware written. The deck is on 0.5.0.",
            showBar: false,
            showPercent: false,
        });
        const noVersion = presentFirmware(
            input({ state: state({ phase: "done", installedVersion: null }) }),
        );
        expect(noVersion.progress.stageText).toBe(
            "Firmware written. The deck is on the new version.",
        );

        const failed = presentFirmware(
            input({
                state: state({
                    phase: "error",
                    error: {
                        code: FirmwareErrorCodes.Write,
                        message: "Could not write the firmware.",
                        retryable: true,
                    },
                }),
            }),
        );
        expect(failed.progress).toMatchObject({
            visible: true,
            stageKind: "error",
            stageText: "Could not write the firmware.",
            canRetry: true,
            canCancel: false,
        });
        expect(failed.canRetry).toBe(true);
        expect(failed.progress.retryDisabled).toBe(false);
    });
});

describe("firmware status projection and transitions", () => {
    it("derives busy, active, installing and cancel/retry flags once", () => {
        expect(firmwareStatus(idleFirmwareState())).toMatchObject({
            busy: false,
            active: false,
            installing: false,
            checking: false,
            updateAvailable: false,
            canRetry: false,
            canCancel: false,
            stageLabel: "",
        });
        expect(firmwareStatus(state({ phase: "writing" }))).toMatchObject({
            busy: true,
            active: true,
            installing: true,
            canCancel: false,
            stageLabel: "Writing the firmware. Do not unplug the deck.",
        });
        expect(
            firmwareStatus(
                state({
                    phase: "handoff",
                    error: { code: FirmwareErrorCodes.Write, message: "Retry.", retryable: true },
                }),
            ),
        ).toMatchObject({ busy: true, active: true, canRetry: true, canCancel: true });
        expect(
            firmwareStatus(state({ release: { ...state().release, status: "checking" } })),
        ).toMatchObject({
            busy: false,
            active: true,
            checking: true,
            installing: false,
            canCancel: true,
            stageLabel: "Checking for the latest release…",
        });
        expect(firmwareStatus(state({ phase: "downloading" }), { starting: true })).toMatchObject({
            busy: false,
            active: true,
            installing: true,
            canCancel: true,
        });
    });

    it("projects the shared blocked copy from the same status seam", () => {
        const status = firmwareStatus(
            state({ release: { ...state().release, status: "available", latest: RELEASE } }),
            { connected: false, syncing: true, transferring: true },
        );
        expect(status.blocked).toEqual({
            update: "Connect the deck to update its firmware.",
            localFlash: "Connect the deck to update its firmware.",
            busyToast: "Wait for the sync to finish before updating the firmware.",
            deckWrite: FIRMWARE_DECK_WRITE_BLOCKED,
            sync: FIRMWARE_SYNC_BLOCKED_HINT,
        });
        const running = firmwareStatus(state({ phase: "writing" }), {
            connected: true,
            syncing: false,
            transferring: false,
        });
        expect(running.blocked.update).toBe(FIRMWARE_UPDATE_RUNNING_NOTE);
        expect(running.blocked.localFlash).toBe(FIRMWARE_UPDATE_RUNNING_NOTE);
        expect(firmwareStatus(state({ phase: "ready" })).blocked).toEqual({
            update: undefined,
            localFlash: undefined,
            busyToast: undefined,
            deckWrite: FIRMWARE_DECK_WRITE_BLOCKED,
            sync: FIRMWARE_SYNC_BLOCKED_HINT,
        });
    });

    it("arms the quit guard on entering busy and blocks quit only while busy", () => {
        const ready = state({ phase: "ready" });
        const handoff = state({ phase: "handoff" });
        const writing = state({ phase: "writing" });
        const locating = state({ phase: "locating" });
        const done = state({ phase: "done" });

        const armed = firmwareStatusChange(ready, handoff);
        expect(armed.armsQuitGuard).toBe(true);
        expect(armed.blocksQuit).toBe(true);
        expect(armed.previous.busy).toBe(false);
        expect(armed.next.busy).toBe(true);

        const during = firmwareStatusChange(handoff, writing);
        expect(during.armsQuitGuard).toBe(false);
        expect(during.blocksQuit).toBe(true);

        expect(firmwareStatusChange(handoff, locating).armsQuitGuard).toBe(false);

        const settled = firmwareStatusChange(writing, done);
        expect(settled.armsQuitGuard).toBe(false);
        expect(settled.blocksQuit).toBe(false);
    });

    it("re-arms the quit guard when Retry enters writing from an error", () => {
        const failed = state({
            phase: "error",
            error: { code: FirmwareErrorCodes.Write, message: "Retry.", retryable: true },
        });
        const writing = state({ phase: "writing" });
        const change = firmwareStatusChange(failed, writing);
        expect(change.armsQuitGuard).toBe(true);
        expect(change.blocksQuit).toBe(true);
    });
});

describe("firmware blocked reasons and confirmations", () => {
    it("orders update blocked reasons: running, disconnected, sync, transfer", () => {
        expect(
            firmwareUpdateBlockedReason({
                installing: true,
                connected: false,
                syncing: true,
                transferring: true,
            }),
        ).toBe(FIRMWARE_UPDATE_RUNNING_NOTE);
        expect(
            firmwareUpdateBlockedReason({
                installing: false,
                connected: false,
                syncing: true,
                transferring: true,
            }),
        ).toBe("Connect the deck to update its firmware.");
        expect(
            firmwareUpdateBlockedReason({
                installing: false,
                connected: true,
                syncing: true,
                transferring: true,
            }),
        ).toBe("Wait for the sync to finish before updating the firmware.");
        expect(
            firmwareUpdateBlockedReason({
                installing: false,
                connected: true,
                syncing: false,
                transferring: true,
            }),
        ).toBe("Wait for the file transfer to finish before updating the firmware.");
        expect(
            firmwareUpdateBlockedReason({
                installing: false,
                connected: true,
                syncing: false,
                transferring: false,
            }),
        ).toBeUndefined();
    });

    it("presents the action note and disabled state for blocked updates", () => {
        const offline = presentFirmware(
            input({
                connected: false,
                state: state({ release: { status: "available", latest: RELEASE, error: null } }),
            }),
        );
        expect(offline.update.actionNote).toBe("Connect the deck to update its firmware.");
        expect(offline.update.buttonDisabled).toBe(true);
        const syncing = presentFirmware(
            input({
                syncing: true,
                state: state({ release: { status: "available", latest: RELEASE, error: null } }),
            }),
        );
        expect(syncing.update.actionNote).toBe(
            "Wait for the sync to finish before updating the firmware.",
        );
        expect(syncing.update.buttonDisabled).toBe(true);
    });

    it("presents local flash eligibility, label and confirmation copy", () => {
        const ready = presentFirmware(input({ state: state({ phase: "ready", image: IMAGE }) }));
        expect(ready.localFlash).toEqual({
            imageLabel: "fw.bin (0.00 MiB)",
            canChoose: true,
            loading: false,
        });
        expect(presentFirmware(input({ connected: false })).localFlash).toMatchObject({
            imageLabel: "No image selected",
            canChoose: false,
        });
        expect(presentFirmware(input({ syncing: true })).localFlash.blockedReason).toBe(
            "Wait for the sync to finish before updating the firmware.",
        );
        expect(presentFirmware(input({ picking: true })).localFlash.loading).toBe(true);
        expect(localFlashConfirmation({ ...IMAGE, size: 2 * 1024 * 1024 })).toEqual({
            title: "Flash local firmware?",
            message:
                "This writes fw.bin (2.00 MiB) to the deck. Profiles, pages, icons and the active page stay on the deck. Do not unplug the deck while it is writing.",
            confirmLabel: "Flash firmware",
            danger: true,
        });
    });

    it("keeps the shared blocked copy and busy toasts", () => {
        expect(FIRMWARE_SYNC_BLOCKED_HINT).toBe(
            "Wait for the firmware update to finish before syncing",
        );
        expect(FIRMWARE_DECK_WRITE_BLOCKED).toBe("Wait for the firmware update to finish");
        expect(firmwareBusyToast({ syncing: true, transferring: true })).toBe(
            "Wait for the sync to finish before updating the firmware.",
        );
        expect(firmwareBusyToast({ syncing: false, transferring: true })).toBe(
            "Wait for the file transfer to finish before updating the firmware.",
        );
        expect(firmwareBusyToast({ syncing: false, transferring: false })).toBeUndefined();
    });

    it("formats sizes and dates for the projection", () => {
        expect(formatFirmwareSize(1024 * 1024)).toBe("1.00 MiB");
        expect(formatFirmwareReleaseDate(null)).toBe("");
        expect(formatFirmwareReleaseDate("not a date")).toBe("");
        expect(formatFirmwareReleaseDate("2026-10-26T02:51:50.000Z")).not.toBe("");
    });

    it("owns the native quit-guard copy unchanged", () => {
        expect(quitDuringFlashDialog()).toEqual({
            title: "Firmware flash in progress",
            message: "A firmware flash is running right now.",
            detail: "Quitting now can leave the deck without a working firmware. Keep the app open until the flash finishes.",
            keepLabel: "Keep flashing",
            quitLabel: "Quit anyway",
        });
        expect(updateFirmwareConfirmation("0.5.0")).toEqual({
            title: "Update to firmware 0.5.0?",
            message:
                "This downloads firmware 0.5.0 and writes it to the deck. Profiles, pages, icons and the active page stay on the deck. Do not unplug the deck while the update runs.",
            confirmLabel: "Update firmware",
            danger: true,
        });
    });
});
