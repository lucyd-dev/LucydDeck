// ---------------------------------------------------------------------------
// One handoff-to-write flash attempt and the retained write used by Retry.
// Owns the bootloader port kept after a retryable write failure; no release,
// image-file, return or deck-lock handling.
// ---------------------------------------------------------------------------

import { FirmwareErrorCodes } from "@shared/firmware";
import type { FirmwareErrorInfo } from "@shared/firmware";
import { DeviceResponse, ErrorCode, HostCommand } from "@shared/protocol";
import { isFirmwareError } from "../usb/FirmwareError";
import type { FirmwareFlasher } from "../flash/EsptoolFlasher";
import { portMatchesFingerprint } from "../flash/PortFingerprint";
import type { DeckUsbFingerprint, SerialPortInfoLike } from "../flash/PortFingerprint";
import type { RomPortLocator } from "../flash/RomPortLocator";
import { mapFlasherError } from "./errors";
import { silentFirmwareLogger } from "./logger";
import type { FirmwareLogger } from "./logger";
import type {
    CancelScope,
    FirmwareTransferClient,
    FirmwareUsbClient,
    FlashObserver,
    LoadedImage,
} from "./types";

const HANDOFF_FAILED_MESSAGE = "The deck did not restart for the update. Replug it and try again.";
const TRANSFER_CANCEL_FAILED_MESSAGE =
    "The app could not stop a file transfer still open on the deck. Unplug the deck, plug it back in, then try again.";
const USB_PORT_UNKNOWN_MESSAGE =
    "The app could not recognise the deck's USB port. Replug it and try again.";
const PORT_NOT_FOUND_MESSAGE =
    "The app could not reach the deck's bootloader mode. Unplug the deck, plug it back in, and try again.";

/** A write that failed after the handoff, ready to try again on the same port. */
interface RetainedWrite {
    image: LoadedImage;
    port: SerialPortInfoLike;
    fingerprint: DeckUsbFingerprint;
    expectedVersion?: string;
}

export interface FlashSessionOptions {
    usb: FirmwareUsbClient;
    flasher: FirmwareFlasher;
    locator: Pick<RomPortLocator, "fingerprintFor" | "find" | "waitFor">;
    transfer?: Pick<FirmwareTransferClient, "cancelOpen">;
    hidDropTimeoutMs?: number;
    platform?: NodeJS.Platform;
    sleep: (ms: number) => Promise<void>;
    now: () => number;
    log?: FirmwareLogger;
}

export interface FlashRunInput {
    image: LoadedImage;
    expectedVersion?: string;
    cancel: CancelScope;
    observer: FlashObserver;
}

export interface FlashRetryInput {
    cancel: CancelScope;
    observer: FlashObserver;
}

export type FlashWriteOutcome =
    | { kind: "written"; image: LoadedImage; expectedVersion?: string }
    | { kind: "error"; error: FirmwareErrorInfo };

export type FlashRunOutcome = FlashWriteOutcome | { kind: "cancelled"; handedOff: boolean };

export type FlashRetryOutcome = FlashWriteOutcome | { kind: "cancelled" } | { kind: "no-retained" };

export class FlashSession {
    private readonly usb: FirmwareUsbClient;
    private readonly flasher: FirmwareFlasher;
    private readonly locator: Pick<RomPortLocator, "fingerprintFor" | "find" | "waitFor">;
    private readonly transfer: Pick<FirmwareTransferClient, "cancelOpen"> | undefined;
    private readonly hidDropTimeoutMs: number;
    private readonly platform: NodeJS.Platform;
    private readonly sleep: (ms: number) => Promise<void>;
    private readonly now: () => number;
    private readonly log: FirmwareLogger;

    /** The write to repeat on Retry, kept only while its error is retryable. */
    private retained: RetainedWrite | null = null;

    constructor(options: FlashSessionOptions) {
        this.usb = options.usb;
        this.flasher = options.flasher;
        this.locator = options.locator;
        this.transfer = options.transfer;
        this.hidDropTimeoutMs = options.hidDropTimeoutMs ?? 5000;
        this.platform = options.platform ?? process.platform;
        this.sleep = options.sleep;
        this.now = options.now;
        this.log = options.log ?? silentFirmwareLogger;
    }

    hasRetained(): boolean {
        return this.retained !== null;
    }

    clearRetained(): void {
        this.retained = null;
    }

    async run(input: FlashRunInput): Promise<FlashRunOutcome> {
        const { image, expectedVersion, cancel, observer } = input;
        if (cancel.cancelled) {
            return { kind: "cancelled", handedOff: false };
        }
        if (!this.usb.connected) {
            return {
                kind: "error",
                error: {
                    code: FirmwareErrorCodes.NotConnected,
                    message: "Connect the deck, then try again.",
                },
            };
        }
        const hid = this.usb.hidFingerprint();
        if (hid === null) {
            return {
                kind: "error",
                error: { code: FirmwareErrorCodes.Handoff, message: USB_PORT_UNKNOWN_MESSAGE },
            };
        }
        let fingerprint: DeckUsbFingerprint;
        try {
            fingerprint = await this.locator.fingerprintFor(hid);
        } catch (error) {
            this.log.error(`[firmware] could not record the deck's USB ports: ${String(error)}`);
            return {
                kind: "error",
                error: { code: FirmwareErrorCodes.Handoff, message: USB_PORT_UNKNOWN_MESSAGE },
            };
        }
        // A transfer the deck still holds must not be open when `0x05` arrives:
        // cancelling it first keeps the bootloader handoff unambiguous.
        const transferError = await this.cancelOpenTransfer();
        if (transferError !== null) {
            return { kind: "error", error: transferError };
        }
        if (cancel.cancelled) {
            return { kind: "cancelled", handedOff: false };
        }
        const handoffError = await this.handoff(observer);
        if (handoffError !== null) {
            return { kind: "error", error: handoffError };
        }
        if (cancel.cancelled) {
            return { kind: "cancelled", handedOff: true };
        }
        const drop = await Promise.race([
            this.waitForHidDrop(),
            cancel.waitForCancel().then(() => "cancelled" as const),
        ]);
        if (drop === "cancelled") {
            return { kind: "cancelled", handedOff: true };
        }
        if (drop !== "dropped") {
            return {
                kind: "error",
                error: {
                    code: FirmwareErrorCodes.Handoff,
                    message:
                        drop === "unknown"
                            ? "The app could not check the deck's USB port. Replug it and try again."
                            : HANDOFF_FAILED_MESSAGE,
                },
            };
        }
        const port = await this.locate(fingerprint, cancel, observer);
        if (cancel.cancelled) {
            return { kind: "cancelled", handedOff: true };
        }
        if (port === null) {
            return {
                kind: "error",
                error: { code: FirmwareErrorCodes.PortNotFound, message: PORT_NOT_FOUND_MESSAGE },
            };
        }
        return this.write(image, port, expectedVersion, fingerprint, observer);
    }

    async retry(input: FlashRetryInput): Promise<FlashRetryOutcome> {
        const retained = this.retained;
        if (retained === null) {
            return { kind: "no-retained" };
        }
        let present: SerialPortInfoLike | null = null;
        try {
            present = await this.locator.find(retained.fingerprint);
        } catch (error) {
            this.log.warn(`[firmware] could not re-check the bootloader port: ${String(error)}`);
        }
        if (input.cancel.cancelled) {
            this.retained = null;
            return { kind: "cancelled" };
        }
        if (
            present === null ||
            present.path !== retained.port.path ||
            !portMatchesFingerprint(retained.fingerprint, present)
        ) {
            this.retained = null;
            return {
                kind: "error",
                error: {
                    code: FirmwareErrorCodes.PortNotFound,
                    message:
                        "The deck's bootloader port changed. Unplug the deck, plug it back in, then Retry.",
                },
            };
        }
        return this.write(
            retained.image,
            retained.port,
            retained.expectedVersion,
            retained.fingerprint,
            input.observer,
        );
    }

    /** Cancel an open transfer so no `CMD_FILE_*` frame races the handoff. */
    private async cancelOpenTransfer(): Promise<FirmwareErrorInfo | null> {
        if (this.transfer === undefined) {
            return null;
        }
        try {
            await this.transfer.cancelOpen();
            return null;
        } catch (error) {
            this.log.error(`[firmware] could not cancel the open transfer: ${String(error)}`);
            return {
                code: FirmwareErrorCodes.Handoff,
                message: TRANSFER_CANCEL_FAILED_MESSAGE,
            };
        }
    }

    private async handoff(observer: FlashObserver): Promise<FirmwareErrorInfo | null> {
        observer.enter("handoff");
        try {
            await this.usb.command(
                HostCommand.EnterBootloader,
                new Uint8Array(),
                DeviceResponse.Ack,
            );
        } catch (error) {
            if (isFirmwareError(error, ErrorCode.UnknownCommand)) {
                return {
                    code: FirmwareErrorCodes.FirmwareTooOld,
                    message:
                        "This deck's firmware is too old to update from the app. Do the one-time bootstrap flash with PlatformIO, then try again.",
                };
            }
            if (this.usb.connected) {
                this.log.error(`[firmware] handoff failed: ${String(error)}`);
                return { code: FirmwareErrorCodes.Handoff, message: HANDOFF_FAILED_MESSAGE };
            }
            // The interface went away before the ack arrived; the restart began.
            this.log.warn(`[firmware] handoff ack lost as the deck restarted: ${String(error)}`);
        }
        // Close our HID handle now: the deck is restarting either way, and a
        // closed handle makes the interface drop unambiguous.
        await this.usb.disconnect().catch(() => undefined);
        return null;
    }

    /**
     * Wait for the app's HID interface to leave the bus. Only then can a serial
     * port carrying the same serial number be the bootloader rather than the
     * running app's own CDC interface.
     */
    private async waitForHidDrop(): Promise<"dropped" | "timeout" | "unknown"> {
        const deadline = this.now() + this.hidDropTimeoutMs;
        let unknown = false;
        while (this.now() <= deadline) {
            let present: boolean | null;
            try {
                present = await this.usb.hidPresent();
            } catch (error) {
                this.log.warn(`[firmware] could not check the HID interface: ${String(error)}`);
                present = null;
            }
            if (present === false) {
                return "dropped";
            }
            if (present === null) {
                unknown = true;
            }
            await this.sleep(100);
        }
        this.log.warn(
            "[firmware] the deck's HID interface did not drop before the bootloader port search",
        );
        return unknown ? "unknown" : "timeout";
    }

    private async locate(
        fingerprint: DeckUsbFingerprint,
        cancel: CancelScope,
        observer: FlashObserver,
    ): Promise<SerialPortInfoLike | null> {
        observer.enter("locating");
        let port: SerialPortInfoLike | null;
        try {
            port = await Promise.race([
                this.locator.waitFor(fingerprint, cancel),
                cancel.waitForCancel().then(() => null),
            ]);
        } catch (error) {
            this.log.error(`[firmware] could not look for the bootloader port: ${String(error)}`);
            port = null;
        }
        return port;
    }

    private async write(
        image: LoadedImage,
        port: SerialPortInfoLike,
        expectedVersion: string | undefined,
        fingerprint: DeckUsbFingerprint,
        observer: FlashObserver,
    ): Promise<FlashWriteOutcome> {
        observer.enter("writing");
        this.retained = { image, port, fingerprint, expectedVersion };
        try {
            await this.flasher.flash(port, image.bytes, {
                address: image.info.address,
                onProgress: (written, total) => {
                    const percent =
                        total <= 0 ? 0 : Math.min(100, Math.round((written / total) * 100));
                    observer.progress(percent, written, total);
                },
            });
        } catch (error) {
            this.log.error(`[firmware] write failed: ${String(error)}`);
            const [code, message] = mapFlasherError(error, this.platform);
            return { kind: "error", error: { code, message, retryable: true } };
        }
        this.retained = null;
        return {
            kind: "written",
            image,
            ...(expectedVersion === undefined ? {} : { expectedVersion }),
        };
    }
}
