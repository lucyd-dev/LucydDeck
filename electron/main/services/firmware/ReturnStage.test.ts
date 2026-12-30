import { describe, expect, it, vi } from "vitest";
import { FirmwareErrorCodes } from "@shared/firmware";
import type { DeviceInfo } from "@shared/ipc";
import { DEFAULT_RETURN_TIMEOUT_MS, ReturnStage } from "./ReturnStage";

const BOARD = "WAVESHARE_ESP32_S3_TOUCH_LCD_4_3";

function info(overrides: Partial<DeviceInfo> = {}): DeviceInfo {
    return {
        firmwareVersion: "0.4.0",
        protocolVersion: "1",
        board: BOARD,
        freeSpaceKb: 2048,
        ...overrides,
    };
}

function make(
    options: {
        connected?: boolean;
        connectSucceeds?: boolean;
        deviceInfo?: DeviceInfo | null;
        readCalls?: () => void;
    } = {},
) {
    let clock = 0;
    const usb = {
        connected: options.connected ?? true,
        connectCalls: 0,
        async connect(): Promise<void> {
            this.connectCalls++;
            if (options.connectSucceeds === false) {
                throw new Error("no deck");
            }
            this.connected = true;
        },
    };
    const read = vi.fn(async () => {
        options.readCalls?.();
        return options.deviceInfo === undefined ? info() : options.deviceInfo;
    });
    const sleep = vi.fn(async (ms: number) => {
        clock += ms;
    });
    const stage = new ReturnStage({
        usb,
        deckReader: { read },
        returnTimeoutMs: 1000,
        connectPollMs: 250,
        sleep,
        now: () => clock,
    });
    return { stage, usb, read, sleep };
}

describe("ReturnStage", () => {
    it("returns the deck version and board once it is connected", async () => {
        const { stage, usb, read } = make();
        await expect(stage.run()).resolves.toEqual({
            kind: "done",
            installedVersion: "0.4.0",
            board: BOARD,
            expectedMatched: false,
        });
        expect(usb.connectCalls).toBe(0);
        expect(read).toHaveBeenCalledTimes(1);
    });

    it("polls connect until the deck comes back", async () => {
        const { stage, usb, sleep } = make({ connected: false });
        usb.connect = async () => {
            usb.connectCalls++;
            if (usb.connectCalls < 3) {
                throw new Error("Bootloader still on the cable");
            }
            usb.connected = true;
        };
        await expect(stage.run()).resolves.toMatchObject({ kind: "done" });
        expect(usb.connectCalls).toBe(3);
        expect(sleep).toHaveBeenCalledTimes(2);
    });

    it("waits through a slow usbipd re-attach after the write", async () => {
        let clock = 0;
        const usb = {
            connected: false,
            async connect(): Promise<void> {
                if (clock >= 8100) {
                    usb.connected = true;
                    return;
                }
                throw new Error("usbipd has not re-attached the deck yet");
            },
        };
        const stage = new ReturnStage({
            usb,
            deckReader: { read: async () => info({ firmwareVersion: "v0.5.0" }) },
            sleep: async (ms) => {
                clock += ms;
            },
            now: () => clock,
        });

        await expect(stage.run()).resolves.toEqual({
            kind: "done",
            installedVersion: "v0.5.0",
            board: BOARD,
            expectedMatched: false,
        });
        expect(clock).toBeGreaterThanOrEqual(8100);
        expect(DEFAULT_RETURN_TIMEOUT_MS).toBeGreaterThan(8100);
    });

    it("still times out at the default wait when the deck never returns", async () => {
        let clock = 0;
        const usb = {
            connected: false,
            async connect(): Promise<void> {
                throw new Error("no deck");
            },
        };
        const stage = new ReturnStage({
            usb,
            deckReader: { read: async () => info() },
            sleep: async (ms) => {
                clock += ms;
            },
            now: () => clock,
        });

        await expect(stage.run()).resolves.toMatchObject({
            kind: "error",
            error: { code: FirmwareErrorCodes.NoReturn },
        });
        expect(clock).toBeGreaterThanOrEqual(DEFAULT_RETURN_TIMEOUT_MS);
    });

    it("times out with NoReturn and does not read the deck", async () => {
        const { stage, usb, read } = make({ connected: false, connectSucceeds: false });
        await expect(stage.run()).resolves.toEqual({
            kind: "error",
            error: {
                code: FirmwareErrorCodes.NoReturn,
                message:
                    "The deck did not come back. Unplug it, plug it back in, then check the version.",
            },
        });
        expect(usb.connectCalls).toBeGreaterThan(0);
        expect(read).not.toHaveBeenCalled();
    });

    it("reports NoVersion when the deck returns without a readable version", async () => {
        const missing = make({ deviceInfo: null });
        await expect(missing.stage.run()).resolves.toEqual({
            kind: "error",
            error: {
                code: FirmwareErrorCodes.NoVersion,
                message:
                    "The deck came back but the app could not read its firmware version. Replug it and try again.",
            },
        });

        const empty = make({ deviceInfo: info({ firmwareVersion: "" }) });
        await expect(empty.stage.run()).resolves.toMatchObject({
            kind: "error",
            error: { code: FirmwareErrorCodes.NoVersion },
        });
    });

    it("verifies the expected release version after a release update", async () => {
        const matched = make({ deviceInfo: info({ firmwareVersion: "v0.4.0" }) });
        await expect(matched.stage.run({ expectedVersion: "0.4.0" })).resolves.toEqual({
            kind: "done",
            installedVersion: "0.4.0",
            board: BOARD,
            expectedMatched: true,
        });
    });

    it("reports a version mismatch with the deck facts the session reconciles", async () => {
        const { stage } = make({ deviceInfo: info({ firmwareVersion: "0.3.0" }) });
        await expect(stage.run({ expectedVersion: "0.4.0" })).resolves.toEqual({
            kind: "error",
            error: {
                code: FirmwareErrorCodes.VersionMismatch,
                message:
                    "The deck came back on 0.3.0 instead of 0.4.0. Replug it, then check the version.",
            },
            deck: {
                installedVersion: "0.3.0",
                board: BOARD,
            },
        });

        const unreadable = make({ deviceInfo: info({ firmwareVersion: "dev build" }) });
        await expect(unreadable.stage.run({ expectedVersion: "0.4.0" })).resolves.toMatchObject({
            kind: "error",
            error: { code: FirmwareErrorCodes.VersionMismatch },
        });
    });
});
