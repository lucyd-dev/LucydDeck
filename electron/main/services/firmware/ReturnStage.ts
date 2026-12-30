// ---------------------------------------------------------------------------
// Wait for the deck to return from the bootloader and verify its version.
// Returns deck facts; the session owns state and release reconciliation.
// ---------------------------------------------------------------------------

import { FirmwareErrorCodes } from "@shared/firmware";
import type { FirmwareErrorInfo } from "@shared/firmware";
import { normalizeVersion } from "@shared/firmwareRelease";
import type { DeckInfoReader } from "./DeckInfoReader";
import type { DeckInfo, FirmwareUsbClient } from "./types";

/**
 * How long the deck has to bring its app interface back after the write resets
 * it. usbipd can take several seconds to auto-attach the re-enumerated device;
 * a timeout in the low seconds turns a successful write into a false NoReturn.
 */
export const DEFAULT_RETURN_TIMEOUT_MS = 20_000;

export interface ReturnStageOptions {
    usb: Pick<FirmwareUsbClient, "connected" | "connect">;
    deckReader: Pick<DeckInfoReader, "read">;
    returnTimeoutMs?: number;
    connectPollMs?: number;
    sleep: (ms: number) => Promise<void>;
    now: () => number;
}

export type ReturnOutcome =
    | {
          kind: "done";
          installedVersion: string;
          board: string | null;
          expectedMatched: boolean;
      }
    | {
          kind: "error";
          error: FirmwareErrorInfo;
          deck?: DeckInfo;
      };

export class ReturnStage {
    private readonly usb: Pick<FirmwareUsbClient, "connected" | "connect">;
    private readonly deckReader: Pick<DeckInfoReader, "read">;
    private readonly returnTimeoutMs: number;
    private readonly connectPollMs: number;
    private readonly sleep: (ms: number) => Promise<void>;
    private readonly now: () => number;

    constructor(options: ReturnStageOptions) {
        this.usb = options.usb;
        this.deckReader = options.deckReader;
        this.returnTimeoutMs = options.returnTimeoutMs ?? DEFAULT_RETURN_TIMEOUT_MS;
        this.connectPollMs = options.connectPollMs ?? 250;
        this.sleep = options.sleep;
        this.now = options.now;
    }

    async run(input: { expectedVersion?: string } = {}): Promise<ReturnOutcome> {
        if (!(await this.waitForDeck())) {
            return {
                kind: "error",
                error: {
                    code: FirmwareErrorCodes.NoReturn,
                    message:
                        "The deck did not come back. Unplug it, plug it back in, then check the version.",
                },
            };
        }

        const info = await this.deckReader.read();
        if (info === null || info.firmwareVersion === "") {
            return {
                kind: "error",
                error: {
                    code: FirmwareErrorCodes.NoVersion,
                    message:
                        "The deck came back but the app could not read its firmware version. Replug it and try again.",
                },
            };
        }

        if (input.expectedVersion !== undefined) {
            const expected = normalizeVersion(input.expectedVersion);
            const actual = normalizeVersion(info.firmwareVersion);
            if (expected === null || actual === null || actual !== expected) {
                return {
                    kind: "error",
                    error: {
                        code: FirmwareErrorCodes.VersionMismatch,
                        message: `The deck came back on ${info.firmwareVersion} instead of ${input.expectedVersion}. Replug it, then check the version.`,
                    },
                    deck: {
                        installedVersion: info.firmwareVersion,
                        board: info.board || null,
                    },
                };
            }
            return {
                kind: "done",
                installedVersion: actual,
                board: info.board || null,
                expectedMatched: true,
            };
        }

        return {
            kind: "done",
            installedVersion: info.firmwareVersion,
            board: info.board || null,
            expectedMatched: false,
        };
    }

    private async waitForDeck(): Promise<boolean> {
        const deadline = this.now() + this.returnTimeoutMs;
        while (this.now() <= deadline) {
            if (this.usb.connected) {
                return true;
            }
            try {
                await this.usb.connect();
            } catch {
                // The bootloader is still on the cable; try again shortly.
            }
            if (this.usb.connected) {
                return true;
            }
            await this.sleep(this.connectPollMs);
        }
        return this.usb.connected;
    }
}
