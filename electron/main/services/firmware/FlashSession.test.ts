import { describe, expect, it, vi } from "vitest";
import { APP_SLOT_ADDRESS, FirmwareErrorCodes } from "@shared/firmware";
import { ErrorCode, HostCommand } from "@shared/protocol";
import type { HidDescriptorLike } from "@shared/protocol";
import type { FirmwareFlasher, FlashImageOptions } from "../flash/EsptoolFlasher";
import type { DeckUsbFingerprint, SerialPortInfoLike } from "../flash/PortFingerprint";
import { createCancelScope } from "./CancelScope";
import { FlashSession } from "./FlashSession";
import type {
    CancelScope,
    FirmwareTransferClient,
    FirmwareUsbClient,
    FlashObserver,
    LoadedImage,
} from "./types";

const PORT: SerialPortInfoLike = {
    path: "/dev/ttyACM1",
    serialNumber: "80:65:99:A5:03:8C",
};
const IMAGE: LoadedImage = {
    info: {
        path: "/tmp/fw.bin",
        name: "fw.bin",
        size: 4096,
        address: APP_SLOT_ADDRESS,
    },
    bytes: new Uint8Array(4096),
};

class FakeUsb implements FirmwareUsbClient {
    connected = true;
    readonly calls: HostCommand[] = [];
    readonly order: string[];
    scanCalls = 0;
    commandError: Error | null = null;
    disconnectCalls = 0;
    connectCalls = 0;
    connectSucceeds = true;
    hidPresentCalls = 0;
    hidPresentResults: Array<boolean | null> = [];
    hidError: Error | null = null;
    deferCommand = false;
    private finishCommand: (() => void) | null = null;
    deferConnect = false;
    private finishConnect: (() => void) | null = null;
    hid: HidDescriptorLike = {
        vendorId: 0x303a,
        productId: 0x1001,
        path: "/dev/hidraw0",
        serialNumber: "806599A5038C",
        product: "LucydDeck",
    };

    constructor(order: string[] = []) {
        this.order = order;
    }

    hidFingerprint(): HidDescriptorLike | null {
        if (this.hidError !== null) {
            throw this.hidError;
        }
        return this.hid;
    }

    async hidPresent(): Promise<boolean | null> {
        this.order.push("hid");
        this.hidPresentCalls++;
        const next = this.hidPresentResults.shift();
        return next === undefined ? this.connected : next;
    }

    command(opcode: HostCommand): Promise<Uint8Array> {
        this.order.push("handoff");
        this.calls.push(opcode);
        if (this.commandError !== null) {
            return Promise.reject(this.commandError);
        }
        if (!this.deferCommand) {
            return Promise.resolve(new Uint8Array());
        }
        return new Promise((resolve) => {
            this.finishCommand = () => resolve(new Uint8Array());
        });
    }

    finishHandoff(): void {
        this.finishCommand?.();
        this.finishCommand = null;
    }

    resumeScanning(): void {
        this.scanCalls++;
    }

    async disconnect(): Promise<void> {
        this.disconnectCalls++;
        this.connected = false;
        this.order.push("disconnect");
    }

    async connect(): Promise<void> {
        this.connectCalls++;
        if (!this.connectSucceeds) {
            throw new Error("no deck");
        }
        if (this.deferConnect) {
            await new Promise<void>((resolve) => {
                this.finishConnect = () => {
                    this.connected = true;
                    resolve();
                };
            });
            return;
        }
        this.connected = true;
    }

    releaseConnect(): void {
        this.finishConnect?.();
        this.finishConnect = null;
    }
}

interface FlashCall {
    port: SerialPortInfoLike;
    size: number;
    address: number;
    bytes: Uint8Array;
}

class FakeFlasher implements FirmwareFlasher {
    readonly calls: FlashCall[] = [];
    failOnce: Error | null = null;
    defer = false;
    private release: (() => void) | null = null;

    flash(port: SerialPortInfoLike, image: Uint8Array, options: FlashImageOptions): Promise<void> {
        this.calls.push({ port, size: image.length, address: options.address, bytes: image });
        if (this.failOnce !== null) {
            const failure = this.failOnce;
            this.failOnce = null;
            return Promise.reject(failure);
        }
        if (!this.defer) {
            options.onProgress(0, image.length);
            options.onProgress(Math.floor(image.length / 2), image.length);
            options.onProgress(image.length, image.length);
            return Promise.resolve();
        }
        return new Promise<void>((resolve) => {
            this.release = () => {
                options.onProgress(image.length, image.length);
                resolve();
            };
        });
    }

    finish(): void {
        this.release?.();
        this.release = null;
    }
}

class FakeTransfer implements FirmwareTransferClient {
    calls = 0;
    fail: Error | null = null;
    onCancel: (() => void) | null = null;

    constructor(private readonly order: string[] = []) {}

    async cancelOpen(): Promise<void> {
        this.calls++;
        this.order.push("cancel-transfer");
        this.onCancel?.();
        if (this.fail !== null) {
            throw this.fail;
        }
    }
}

class FakeLocator {
    port: SerialPortInfoLike | null = PORT;
    findPort: SerialPortInfoLike | null = { ...PORT, usbPath: "1-2" };
    waitCalls = 0;
    findCalls = 0;
    waitError: Error | null = null;
    findError: Error | null = null;
    fingerprintError: Error | null = null;
    fingerprintCalls = 0;
    defer = false;
    private finishWait: (() => void) | null = null;
    readonly order: string[];

    fingerprint: DeckUsbFingerprint = {
        serialNumber: "806599A5038C",
        usbPath: "1-2",
        product: "LucydDeck",
        bootloaderVendorId: 0x303a,
        bootloaderProductId: 0x1001,
        preHandoffPaths: [],
    };

    constructor(order: string[] = []) {
        this.order = order;
    }

    async fingerprintFor(): Promise<DeckUsbFingerprint> {
        this.fingerprintCalls++;
        this.order.push("fingerprint");
        if (this.fingerprintError !== null) {
            throw this.fingerprintError;
        }
        return this.fingerprint;
    }

    async find(): Promise<SerialPortInfoLike | null> {
        this.findCalls++;
        if (this.findError !== null) {
            throw this.findError;
        }
        return this.findPort;
    }

    async waitFor(): Promise<SerialPortInfoLike | null> {
        this.waitCalls++;
        this.order.push("locate");
        if (this.waitError !== null) {
            throw this.waitError;
        }
        if (!this.defer) {
            return this.port;
        }
        return new Promise((resolve) => {
            this.finishWait = () => resolve(this.port);
        });
    }

    finish(): void {
        this.finishWait?.();
        this.finishWait = null;
    }
}

function observer(): FlashObserver & {
    phases: string[];
    progressEvents: Array<{ percent: number; written?: number; total?: number }>;
} {
    const phases: string[] = [];
    const progressEvents: Array<{ percent: number; written?: number; total?: number }> = [];
    return {
        phases,
        progressEvents,
        enter: (phase, percent = 0) => {
            phases.push(phase);
            progressEvents.push({ percent });
        },
        progress: (percent, written, total) => {
            progressEvents.push({
                percent,
                ...(written === undefined ? {} : { written }),
                ...(total === undefined ? {} : { total }),
            });
        },
    };
}

function make(overrides: { order?: string[]; platform?: NodeJS.Platform } = {}) {
    const order = overrides.order ?? [];
    const usb = new FakeUsb(order);
    const flasher = new FakeFlasher();
    const locator = new FakeLocator(order);
    const transfer = new FakeTransfer(order);
    let clock = 0;
    const session = new FlashSession({
        usb,
        flasher,
        locator,
        transfer,
        ...(overrides.platform === undefined ? {} : { platform: overrides.platform }),
        sleep: async (ms) => {
            clock += ms;
        },
        now: () => {
            clock += 10;
            return clock;
        },
    });
    const cancel = createCancelScope();
    return { session, usb, flasher, locator, transfer, cancel, order };
}

function runInput(cancel: CancelScope, overrides: Partial<{ expectedVersion: string }> = {}) {
    return {
        image: IMAGE,
        cancel,
        observer: observer(),
        ...overrides,
    };
}

describe("FlashSession handoff and write", () => {
    it("hands off, waits for HID drop, locates and writes the app slot", async () => {
        const order: string[] = [];
        const { session, usb, flasher, locator } = make({ order });
        usb.hidPresentResults = [true, false];
        const input = runInput(createCancelScope());

        const outcome = await session.run(input);

        expect(outcome).toEqual({ kind: "written", image: IMAGE });
        expect(usb.calls).toEqual([HostCommand.EnterBootloader]);
        expect(usb.disconnectCalls).toBe(1);
        expect(locator.waitCalls).toBe(1);
        expect(flasher.calls).toHaveLength(1);
        expect(flasher.calls[0]).toMatchObject({
            port: PORT,
            size: 4096,
            address: APP_SLOT_ADDRESS,
        });
        expect(input.observer.phases).toEqual(["handoff", "locating", "writing"]);
        expect(input.observer.progressEvents).toContainEqual({
            percent: 50,
            written: 2048,
            total: 4096,
        });
        expect(order.indexOf("fingerprint")).toBeLessThan(order.indexOf("handoff"));
        expect(order.indexOf("cancel-transfer")).toBeLessThan(order.indexOf("handoff"));
        const afterDisconnect = order.slice(order.indexOf("disconnect"));
        expect(afterDisconnect).toEqual(["disconnect", "hid", "hid", "locate"]);
    });

    it("keeps the expected version in the written outcome", async () => {
        const { session } = make();
        await expect(
            session.run(runInput(createCancelScope(), { expectedVersion: "0.4.0" })),
        ).resolves.toEqual({ kind: "written", image: IMAGE, expectedVersion: "0.4.0" });
    });

    it("refuses a disconnected deck before fingerprinting or handoff", async () => {
        const { session, usb, flasher, locator } = make();
        usb.connected = false;
        const outcome = await session.run(runInput(createCancelScope()));
        expect(outcome).toMatchObject({
            kind: "error",
            error: { code: FirmwareErrorCodes.NotConnected },
        });
        expect(locator.fingerprintCalls).toBe(0);
        expect(usb.calls).toHaveLength(0);
        expect(flasher.calls).toHaveLength(0);
    });

    it("stops before handoff when the USB fingerprint is unknown or unreadable", async () => {
        const missing = make();
        missing.usb.hid = null as never;
        await expect(missing.session.run(runInput(createCancelScope()))).resolves.toMatchObject({
            kind: "error",
            error: {
                code: FirmwareErrorCodes.Handoff,
                message:
                    "The app could not recognise the deck's USB port. Replug it and try again.",
            },
        });
        expect(missing.usb.calls).toHaveLength(0);

        const failed = make();
        failed.locator.fingerprintError = new Error("serialport list failed");
        await expect(failed.session.run(runInput(createCancelScope()))).resolves.toMatchObject({
            kind: "error",
            error: { code: FirmwareErrorCodes.Handoff },
        });
        expect(failed.usb.calls).toHaveLength(0);
        expect(failed.flasher.calls).toHaveLength(0);
    });

    it("lets unexpected USB descriptor errors propagate to the session", async () => {
        const { session, usb, flasher } = make();
        usb.hidError = new Error("HID descriptor read failed at /dev/hidraw0");
        await expect(session.run(runInput(createCancelScope()))).rejects.toThrow(
            "HID descriptor read failed",
        );
        expect(flasher.calls).toHaveLength(0);
    });

    it("does not hand off when the open transfer cannot be cancelled", async () => {
        const { session, usb, flasher, transfer } = make();
        transfer.fail = new Error("cancel timed out");

        const outcome = await session.run(runInput(createCancelScope()));

        expect(outcome).toMatchObject({
            kind: "error",
            error: { code: FirmwareErrorCodes.Handoff },
        });
        if (outcome.kind === "error") {
            expect(outcome.error.message).toContain("Unplug the deck, plug it back in");
            expect(outcome.error.message).not.toContain("cancel timed out");
        }
        expect(usb.calls).toHaveLength(0);
        expect(flasher.calls).toHaveLength(0);
    });

    it("names the bootstrap flash when the firmware is too old", async () => {
        const { session, usb, flasher } = make();
        usb.commandError = Object.assign(new Error("unknown command"), {
            firmwareCode: ErrorCode.UnknownCommand,
        });
        const outcome = await session.run(runInput(createCancelScope()));
        expect(outcome).toMatchObject({
            kind: "error",
            error: { code: FirmwareErrorCodes.FirmwareTooOld },
        });
        if (outcome.kind === "error") {
            expect(outcome.error.message).toContain("one-time bootstrap");
            expect(outcome.error.message).toContain("PlatformIO");
        }
        expect(usb.disconnectCalls).toBe(0);
        expect(flasher.calls).toHaveLength(0);
    });

    it("reports a failed handoff while the deck is still connected", async () => {
        const { session, usb } = make();
        usb.commandError = new Error("USB write failed");
        await expect(session.run(runInput(createCancelScope()))).resolves.toMatchObject({
            kind: "error",
            error: {
                code: FirmwareErrorCodes.Handoff,
                message: "The deck did not restart for the update. Replug it and try again.",
            },
        });
    });

    it("continues when the HID interface disappears before the handoff ack", async () => {
        const { session, usb, flasher } = make();
        usb.commandError = new Error("device gone");
        usb.connected = true;
        // The ack error sees the deck leave; mimic by rejecting after disconnect state.
        const original = usb.command.bind(usb);
        usb.command = async () => {
            usb.connected = false;
            return original(HostCommand.EnterBootloader);
        };
        const outcome = await session.run(runInput(createCancelScope()));
        expect(outcome).toMatchObject({ kind: "written" });
        expect(flasher.calls).toHaveLength(1);
    });

    it("stops when HID never drops and distinguishes an unknown interface", async () => {
        const timedOut = make();
        timedOut.usb.hidPresentResults = Array.from({ length: 1000 }, () => true);
        await expect(timedOut.session.run(runInput(createCancelScope()))).resolves.toMatchObject({
            kind: "error",
            error: {
                code: FirmwareErrorCodes.Handoff,
                message: "The deck did not restart for the update. Replug it and try again.",
            },
        });
        expect(timedOut.locator.waitCalls).toBe(0);
        expect(timedOut.flasher.calls).toHaveLength(0);

        const unknown = make();
        unknown.usb.hidPresentResults = Array.from({ length: 1000 }, () => null);
        await expect(unknown.session.run(runInput(createCancelScope()))).resolves.toMatchObject({
            kind: "error",
            error: {
                code: FirmwareErrorCodes.Handoff,
                message: "The app could not check the deck's USB port. Replug it and try again.",
            },
        });
    });

    it("stops when the bootloader port does not appear or listing fails", async () => {
        const missing = make();
        missing.locator.port = null;
        await expect(missing.session.run(runInput(createCancelScope()))).resolves.toMatchObject({
            kind: "error",
            error: {
                code: FirmwareErrorCodes.PortNotFound,
                message:
                    "The app could not reach the deck's bootloader mode. Unplug the deck, plug it back in, and try again.",
            },
        });
        expect(missing.flasher.calls).toHaveLength(0);

        const failed = make();
        failed.locator.waitError = new Error("serialport: cannot list ports");
        await expect(failed.session.run(runInput(createCancelScope()))).resolves.toMatchObject({
            kind: "error",
            error: { code: FirmwareErrorCodes.PortNotFound },
        });
    });
});

describe("FlashSession cancellation", () => {
    it("cancels before the handoff without touching the deck", async () => {
        const { session, usb, flasher } = make();
        const cancel = createCancelScope();
        cancel.cancel();
        await expect(session.run(runInput(cancel))).resolves.toEqual({
            kind: "cancelled",
            handedOff: false,
        });
        expect(usb.calls).toHaveLength(0);
        expect(flasher.calls).toHaveLength(0);
    });

    it("cancels a handoff before the write starts", async () => {
        const { session, usb, flasher } = make();
        usb.deferCommand = true;
        const cancel = createCancelScope();
        const flash = session.run(runInput(cancel));
        await vi.waitFor(() => expect(usb.calls).toHaveLength(1));
        cancel.cancel();
        usb.finishHandoff();
        await expect(flash).resolves.toEqual({ kind: "cancelled", handedOff: true });
        expect(flasher.calls).toHaveLength(0);
    });

    it("cancels during open-transfer cancellation before the handoff", async () => {
        const { session, usb, flasher, transfer } = make();
        const cancel = createCancelScope();
        transfer.onCancel = () => cancel.cancel();

        await expect(session.run(runInput(cancel))).resolves.toEqual({
            kind: "cancelled",
            handedOff: false,
        });
        expect(usb.calls).toHaveLength(0);
        expect(flasher.calls).toHaveLength(0);
    });

    it("cancels the bootloader port search without writing", async () => {
        const { session, flasher, locator } = make();
        locator.defer = true;
        const cancel = createCancelScope();
        const flash = session.run(runInput(cancel));
        await vi.waitFor(() => expect(locator.waitCalls).toBe(1));
        cancel.cancel();
        locator.finish();
        await expect(flash).resolves.toEqual({ kind: "cancelled", handedOff: true });
        expect(flasher.calls).toHaveLength(0);
    });
});

describe("FlashSession write errors and retained Retry", () => {
    it.each([
        ["permission denied", "linux", FirmwareErrorCodes.PortPermission, "99-lucyddeck.rules"],
        ["Access is denied", "win32", FirmwareErrorCodes.PortPermission, "Close any program"],
        ["Resource busy", "linux", FirmwareErrorCodes.PortBusy, "Another program is using"],
        [
            "Failed to connect to ESP32-S3",
            "linux",
            FirmwareErrorCodes.Loader,
            "bootloader mode did not answer",
        ],
        [
            "Failed to write to target Flash after seq 42",
            "linux",
            FirmwareErrorCodes.Write,
            "did not finish writing",
        ],
    ] as const)(
        "maps %s to %s with retryable and never leaks raw text",
        async (message, platform, code, copy) => {
            const { session, flasher } = make({ platform });
            flasher.failOnce = new Error(message);
            const outcome = await session.run(runInput(createCancelScope()));
            expect(outcome).toMatchObject({
                kind: "error",
                error: { code, retryable: true },
            });
            if (outcome.kind === "error") {
                expect(outcome.error.message).toContain(copy);
                expect(outcome.error.message).not.toContain(message);
            }
            expect(session.hasRetained()).toBe(true);
        },
    );

    it("retries the retained write on the same bootloader port without a second handoff", async () => {
        const { session, usb, flasher, locator } = make();
        flasher.failOnce = new Error("Resource busy");
        const failed = await session.run(
            runInput(createCancelScope(), { expectedVersion: "0.4.0" }),
        );
        expect(failed).toMatchObject({
            kind: "error",
            error: { code: FirmwareErrorCodes.PortBusy, retryable: true },
        });
        expect(usb.calls).toEqual([HostCommand.EnterBootloader]);
        expect(locator.waitCalls).toBe(1);

        const retried = await session.retry({ cancel: createCancelScope(), observer: observer() });

        expect(retried).toEqual({
            kind: "written",
            image: IMAGE,
            expectedVersion: "0.4.0",
        });
        expect(usb.calls).toEqual([HostCommand.EnterBootloader]);
        expect(locator.waitCalls).toBe(1);
        expect(flasher.calls).toHaveLength(2);
        expect(flasher.calls[1].port).toBe(PORT);
        expect(session.hasRetained()).toBe(false);
    });

    it("drops Retry when the retained port no longer matches the deck", async () => {
        const { session, usb, flasher, locator } = make();
        flasher.failOnce = new Error("Resource busy");
        await session.run(runInput(createCancelScope()));
        locator.findPort = { ...PORT, serialNumber: "AAAAAAAAAAAA", usbPath: "1-2" };

        const outcome = await session.retry({
            cancel: createCancelScope(),
            observer: observer(),
        });

        expect(outcome).toEqual({
            kind: "error",
            error: {
                code: FirmwareErrorCodes.PortNotFound,
                message:
                    "The deck's bootloader port changed. Unplug the deck, plug it back in, then Retry.",
            },
        });
        expect(usb.calls).toEqual([HostCommand.EnterBootloader]);
        expect(locator.findCalls).toBe(1);
        expect(flasher.calls).toHaveLength(1);
        expect(session.hasRetained()).toBe(false);

        await expect(
            session.retry({ cancel: createCancelScope(), observer: observer() }),
        ).resolves.toEqual({ kind: "no-retained" });
        expect(locator.findCalls).toBe(1);
    });

    it("returns cancelled from Retry when the operation is cancelled during port recheck", async () => {
        const { session, flasher, locator } = make();
        flasher.failOnce = new Error("Resource busy");
        await session.run(runInput(createCancelScope()));
        const cancel = createCancelScope();
        locator.find = async () => {
            locator.findCalls++;
            cancel.cancel();
            return locator.findPort;
        };

        await expect(session.retry({ cancel, observer: observer() })).resolves.toEqual({
            kind: "cancelled",
        });
        expect(flasher.calls).toHaveLength(1);
        expect(session.hasRetained()).toBe(false);
    });

    it("returns no-retained when Retry has nothing to write", async () => {
        const { session, flasher } = make();
        await expect(
            session.retry({ cancel: createCancelScope(), observer: observer() }),
        ).resolves.toEqual({ kind: "no-retained" });
        expect(flasher.calls).toHaveLength(0);
    });

    it("clears retention after a successful write and on explicit clear", async () => {
        const first = make();
        first.flasher.failOnce = new Error("Resource busy");
        await first.session.run(runInput(createCancelScope()));
        expect(first.session.hasRetained()).toBe(true);
        first.session.clearRetained();
        expect(first.session.hasRetained()).toBe(false);

        const second = make();
        await second.session.run(runInput(createCancelScope()));
        expect(second.session.hasRetained()).toBe(false);
    });

    it("keeps writing progress bytes and ignores a cancel during the write", async () => {
        const { session, flasher } = make();
        flasher.defer = true;
        const cancel = createCancelScope();
        const input = runInput(cancel);
        const running = session.run(input);
        await vi.waitFor(() => expect(flasher.calls).toHaveLength(1));
        await vi.waitFor(() => expect(input.observer.phases).toContain("writing"));
        cancel.cancel();
        flasher.finish();
        await expect(running).resolves.toMatchObject({ kind: "written" });
    });
});
