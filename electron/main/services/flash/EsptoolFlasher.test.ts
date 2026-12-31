import { beforeEach, describe, expect, it, vi } from "vitest";
import { APP_SLOT_ADDRESS, FirmwareErrorCodes } from "@shared/firmware";
import { mapFlasherError } from "../firmware/errors";
import type { SerialPortAdapter } from "./SerialPortAdapter";

const mocks = vi.hoisted(() => {
    const state = {
        loaderOptions: [] as unknown[],
        mainCalls: [] as string[],
        writeCalls: [] as unknown[],
        regCalls: [] as number[][],
        mainBehaviors: [] as Array<() => Promise<void>>,
        chipName: "ESP32-S3",
        writeFlashError: null as Error | null,
        loaderCount: 0,
        disconnectCalls: 0,
    };
    const defaultMain = async () => undefined;
    return {
        state,
        defaultMain,
        transport: {
            disconnect: vi.fn(async () => {
                state.disconnectCalls += 1;
            }),
        },
    };
});

vi.mock("electron-log/main", () => ({
    default: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
}));

vi.mock("esptool-js", () => ({
    ESPLoader: class {
        chip: { CHIP_NAME: string };
        private readonly index: number;

        constructor(options: unknown) {
            this.index = mocks.state.loaderCount;
            mocks.state.loaderCount += 1;
            mocks.state.loaderOptions.push(options);
            this.chip = { CHIP_NAME: mocks.state.chipName };
        }

        main = async (mode: string): Promise<void> => {
            mocks.state.mainCalls.push(mode);
            const behavior = mocks.state.mainBehaviors[this.index] ?? mocks.defaultMain;
            await behavior();
        };

        writeFlash = async (options: {
            reportProgress?: (fileIndex: number, written: number, total: number) => void;
        }): Promise<void> => {
            mocks.state.writeCalls.push(options);
            if (mocks.state.writeFlashError !== null) {
                throw mocks.state.writeFlashError;
            }
            options.reportProgress?.(0, 0, 100);
            options.reportProgress?.(0, 50, 100);
            options.reportProgress?.(0, 100, 100);
        };

        writeReg = async (...args: number[]): Promise<void> => {
            mocks.state.regCalls.push(args);
        };
    },
    Transport: class {
        constructor() {
            // The transport wraps the adapter; tests only need disconnect.
        }

        disconnect = mocks.transport.disconnect;
    },
}));

import { EsptoolFlasher, FlasherError } from "./EsptoolFlasher";

const PORT = { path: "/dev/ttyACM1" };

function makeAdapters() {
    const adapters: Array<{ path: string; close: ReturnType<typeof vi.fn> }> = [];
    const createAdapter = (port: { path: string }) => {
        const adapter = { path: port.path, close: vi.fn(async () => undefined) };
        adapters.push(adapter);
        return adapter as unknown as SerialPortAdapter;
    };
    return { adapters, createAdapter };
}

function makeFlasher(
    options: ConstructorParameters<typeof EsptoolFlasher>[0] = {},
): EsptoolFlasher {
    return new EsptoolFlasher(options);
}

describe("EsptoolFlasher", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.state.loaderOptions.length = 0;
        mocks.state.mainCalls.length = 0;
        mocks.state.writeCalls.length = 0;
        mocks.state.regCalls.length = 0;
        mocks.state.mainBehaviors.length = 0;
        mocks.state.chipName = "ESP32-S3";
        mocks.state.writeFlashError = null;
        mocks.state.loaderCount = 0;
        mocks.state.disconnectCalls = 0;
    });

    it("writes one app image at 0x10000 without erase-all", async () => {
        const progress: number[] = [];
        const flasher = makeFlasher({ baudRate: 460800 });

        await flasher.flash(PORT, new Uint8Array([1, 2, 3]), {
            address: APP_SLOT_ADDRESS,
            onProgress: (written, total) => progress.push((written / total) * 100),
        });

        expect(mocks.state.mainCalls).toEqual(["no_reset"]);
        expect(mocks.state.writeCalls).toHaveLength(1);
        const options = mocks.state.writeCalls[0] as {
            fileArray: Array<{ address: number; data: Uint8Array }>;
            eraseAll: boolean;
            compress: boolean;
            flashMode: string;
            flashFreq: string;
            flashSize: string;
        };
        expect(options.fileArray).toEqual([
            { data: new Uint8Array([1, 2, 3]), address: APP_SLOT_ADDRESS },
        ]);
        expect(options.eraseAll).toBe(false);
        expect(options.flashMode).toBe("keep");
        expect(options.flashFreq).toBe("keep");
        expect(options.flashSize).toBe("keep");
        expect(progress).toEqual([0, 50, 100]);
    });

    it("clears the force-download flag and restarts through the RTC watchdog", async () => {
        const flasher = makeFlasher();
        await flasher.flash(PORT, new Uint8Array([1]), {
            address: APP_SLOT_ADDRESS,
            onProgress: () => undefined,
        });

        const addresses = mocks.state.regCalls.map((args) => args[0]);
        expect(addresses).toContain(0x6000812c);
        expect(addresses).toContain(0x600080b0);
        expect(addresses).toContain(0x60008098);
    });

    it("refuses an address outside the app slot before touching the deck", async () => {
        const flasher = makeFlasher();
        await expect(
            flasher.flash(PORT, new Uint8Array([1]), {
                address: 0x20000,
                onProgress: () => undefined,
            }),
        ).rejects.toBeInstanceOf(FlasherError);
        expect(mocks.state.loaderCount).toBe(0);
        expect(mocks.state.mainCalls).toHaveLength(0);
        expect(mocks.state.writeCalls).toHaveLength(0);
    });

    it("refuses a deck that is not an ESP32-S3 and closes the port", async () => {
        mocks.state.chipName = "ESP32-C3";
        const { adapters, createAdapter } = makeAdapters();
        const flasher = makeFlasher({ createAdapter });
        await expect(
            flasher.flash(PORT, new Uint8Array([1]), {
                address: APP_SLOT_ADDRESS,
                onProgress: () => undefined,
            }),
        ).rejects.toThrow("ESP32-C3");
        expect(mocks.state.writeCalls).toHaveLength(0);
        expect(adapters[0].close).toHaveBeenCalledTimes(1);
    });

    it("retries a hung connect with a fresh loader and then writes", async () => {
        const { adapters, createAdapter } = makeAdapters();
        mocks.state.mainBehaviors = [
            () => new Promise<void>(() => undefined),
            async () => undefined,
        ];
        const flasher = makeFlasher({
            createAdapter,
            connectAttempts: 2,
            connectTimeoutMs: 20,
            connectRetryDelayMs: 1,
        });
        const progress: number[] = [];

        await flasher.flash(PORT, new Uint8Array([1, 2, 3]), {
            address: APP_SLOT_ADDRESS,
            onProgress: (written, total) => progress.push((written / total) * 100),
        });

        expect(mocks.state.loaderOptions).toHaveLength(2);
        expect(mocks.state.mainCalls).toEqual(["no_reset", "no_reset"]);
        expect(mocks.state.writeCalls).toHaveLength(1);
        expect(progress).toEqual([0, 50, 100]);
        expect(adapters).toHaveLength(2);
        expect(adapters[0].close).toHaveBeenCalledTimes(1);
        expect(adapters[1].close).toHaveBeenCalledTimes(1);
        expect(mocks.state.disconnectCalls).toBe(2);
    });

    it("retries a failed connect with a fresh loader and then writes", async () => {
        const { adapters, createAdapter } = makeAdapters();
        mocks.state.mainBehaviors = [
            async () => {
                throw new Error("Failed to connect: sync timeout");
            },
            async () => undefined,
        ];
        const flasher = makeFlasher({
            createAdapter,
            connectAttempts: 2,
            connectTimeoutMs: 100,
            connectRetryDelayMs: 1,
        });

        await flasher.flash(PORT, new Uint8Array([4]), {
            address: APP_SLOT_ADDRESS,
            onProgress: () => undefined,
        });

        expect(mocks.state.loaderOptions).toHaveLength(2);
        expect(mocks.state.mainCalls).toEqual(["no_reset", "no_reset"]);
        expect(mocks.state.writeCalls).toHaveLength(1);
        expect(adapters).toHaveLength(2);
        expect(adapters[0].close).toHaveBeenCalledTimes(1);
        expect(adapters[1].close).toHaveBeenCalledTimes(1);
    });

    it("throws a mapped FlasherError when every connect attempt fails", async () => {
        const { adapters, createAdapter } = makeAdapters();
        mocks.state.mainBehaviors = [
            () => new Promise<void>(() => undefined),
            () => new Promise<void>(() => undefined),
            () => new Promise<void>(() => undefined),
        ];
        const flasher = makeFlasher({
            createAdapter,
            connectAttempts: 3,
            connectTimeoutMs: 10,
            connectRetryDelayMs: 1,
        });

        let thrown: unknown;
        try {
            await flasher.flash(PORT, new Uint8Array([1]), {
                address: APP_SLOT_ADDRESS,
                onProgress: () => undefined,
            });
        } catch (error) {
            thrown = error;
        }

        expect(thrown).toBeInstanceOf(FlasherError);
        expect((thrown as Error).message).toContain("Failed to connect");
        expect(mapFlasherError(thrown, "linux")[0]).toBe(FirmwareErrorCodes.Loader);
        expect(mocks.state.loaderOptions).toHaveLength(3);
        expect(mocks.state.writeCalls).toHaveLength(0);
        expect(adapters).toHaveLength(3);
        for (const adapter of adapters) {
            expect(adapter.close).toHaveBeenCalledTimes(1);
        }
        expect(mocks.state.disconnectCalls).toBe(3);
    });

    it("does not retry a write failure as a connect attempt", async () => {
        const { adapters, createAdapter } = makeAdapters();
        mocks.state.writeFlashError = new Error("Write failed");
        const flasher = makeFlasher({
            createAdapter,
            connectAttempts: 3,
            connectTimeoutMs: 100,
            connectRetryDelayMs: 1,
        });

        await expect(
            flasher.flash(PORT, new Uint8Array([1]), {
                address: APP_SLOT_ADDRESS,
                onProgress: () => undefined,
            }),
        ).rejects.toThrow("Write failed");

        expect(mocks.state.loaderCount).toBe(1);
        expect(mocks.state.mainCalls).toEqual(["no_reset"]);
        expect(mocks.state.writeCalls).toHaveLength(1);
        expect(mocks.state.regCalls).toHaveLength(0);
        expect(adapters).toHaveLength(1);
        expect(adapters[0].close).toHaveBeenCalledTimes(1);
    });

    it("swallows a late rejection from an abandoned connect attempt", async () => {
        const { createAdapter } = makeAdapters();
        mocks.state.mainBehaviors = [
            () =>
                new Promise<void>((_resolve, reject) => {
                    setTimeout(() => reject(new Error("late connect failure")), 25);
                }),
            async () => undefined,
        ];
        const flasher = makeFlasher({
            createAdapter,
            connectAttempts: 2,
            connectTimeoutMs: 5,
            connectRetryDelayMs: 1,
        });

        await flasher.flash(PORT, new Uint8Array([1]), {
            address: APP_SLOT_ADDRESS,
            onProgress: () => undefined,
        });
        await new Promise((resolve) => setTimeout(resolve, 40));
    });
});
