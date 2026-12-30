// ---------------------------------------------------------------------------
// Firmware error mapping, kept pure and free of Electron, USB and adapter imports.
// ---------------------------------------------------------------------------

import { FirmwareErrorCodes } from "@shared/firmware";
import type { FirmwareErrorCode, FirmwareErrorInfo } from "@shared/firmware";

export class FirmwareFlashError extends Error {
    readonly code: FirmwareErrorCode;

    constructor(message: string, code: FirmwareErrorCode) {
        super(message);
        this.name = "FirmwareFlashError";
        this.code = code;
    }
}

const UDEV_RULE = "99-lucyddeck.rules";

/** Abort failures from fetch and timers, matched without the release adapter. */
export function isAbortError(error: unknown): boolean {
    if (typeof error !== "object" || error === null || !("name" in error)) {
        return false;
    }
    const name = String((error as { name: unknown }).name);
    return name === "AbortError" || name === "TimeoutError";
}

/** Read a ReleaseSourceError's reason structurally, without importing its adapter. */
function releaseSourceFailure(error: unknown): string | null {
    if (typeof error !== "object" || error === null) {
        return null;
    }
    if (!("name" in error) || String((error as { name: unknown }).name) !== "ReleaseSourceError") {
        return null;
    }
    if (!("reason" in error)) {
        return null;
    }
    const reason = (error as { reason: unknown }).reason;
    return typeof reason === "string" ? reason : null;
}

/** Turn a release source failure into one sentence and a next step. */
export function mapReleaseError(error: unknown): FirmwareErrorInfo {
    if (error instanceof FirmwareFlashError) {
        return { code: error.code, message: error.message };
    }
    const reason = releaseSourceFailure(error);
    if (reason !== null) {
        if (reason === "offline") {
            return {
                code: FirmwareErrorCodes.Download,
                message:
                    "Could not reach the firmware release server. Check your internet connection, then try again.",
            };
        }
        if (reason === "manifest" || reason === "response") {
            return {
                code: FirmwareErrorCodes.ReleaseUnreadable,
                message: "The latest firmware release could not be read. Try again later.",
            };
        }
        if (reason === "size" || reason === "checksum") {
            return {
                code: FirmwareErrorCodes.Checksum,
                message: "The downloaded firmware did not match the published release. Try again.",
            };
        }
        return {
            code: FirmwareErrorCodes.Download,
            message: "The downloaded update could not be saved. Try again.",
        };
    }
    return {
        code: FirmwareErrorCodes.Failed,
        message: "The update could not be prepared. Try again.",
    };
}

/** Turn an esptool/serial failure into one sentence and a next step. */
export function mapFlasherError(
    error: unknown,
    platform: NodeJS.Platform,
): [FirmwareErrorCode, string] {
    const message = error instanceof Error ? error.message : String(error);
    const lower = message.toLowerCase();
    if (
        lower.includes("permission denied") ||
        lower.includes("eacces") ||
        lower.includes("access is denied")
    ) {
        return [
            FirmwareErrorCodes.PortPermission,
            platform === "linux"
                ? `The app cannot open the deck's USB port. Install the udev rule ${UDEV_RULE}, then replug the deck.`
                : "The app cannot open the deck's USB port. Close any program using it, then replug the deck and try again.",
        ];
    }
    if (
        lower.includes("resource busy") ||
        lower.includes("ebusy") ||
        lower.includes("cannot open") ||
        lower.includes("could not open")
    ) {
        return [
            FirmwareErrorCodes.PortBusy,
            "Another program is using the deck's USB port. Close it, replug the deck, then try again.",
        ];
    }
    if (
        lower.includes("failed to connect") ||
        lower.includes("bootloader") ||
        lower.includes("rom loader") ||
        lower.includes("wrong boot mode")
    ) {
        return [
            FirmwareErrorCodes.Loader,
            "The deck's bootloader mode did not answer. Retry the write, or unplug the deck, plug it back in, and try again.",
        ];
    }
    return [
        FirmwareErrorCodes.Write,
        "The image did not finish writing. Retry the write, or replug the deck and try again.",
    ];
}
