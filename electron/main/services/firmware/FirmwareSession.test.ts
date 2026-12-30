import { describe, expect, it, vi } from "vitest";
import { APP_SLOT_ADDRESS, FirmwareErrorCodes, idleFirmwareState } from "@shared/firmware";
import type { FlashProgressPayload, FirmwareState } from "@shared/firmware";
import type { FirmwareBoardEntry, FirmwareManifest } from "@shared/firmwareRelease";
import type { DeviceInfo } from "@shared/ipc";
import { ErrorCode, HostCommand } from "@shared/protocol";
import type { HidDescriptorLike } from "@shared/protocol";
import { DeviceLock } from "../DeviceLock";
import type { FirmwareFlasher, FlashImageOptions } from "../flash/EsptoolFlasher";
import type { DeckUsbFingerprint, SerialPortInfoLike } from "../flash/PortFingerprint";
import { ReleaseSourceError } from "../ReleaseSource";
import type { FirmwareReleaseSource, LatestRelease } from "../ReleaseSource";
import { FirmwareSessionController } from "./FirmwareSession";
import type { FirmwareDeviceClient, FirmwareTransferClient, FirmwareUsbClient } from "./types";
import type { FirmwareStatusChange } from "@shared/firmwarePresentation";

vi.mock("electron-log/main", () => ({
    default: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
}));

const FILE = "/tmp/LucydDeck-firmware-v0.4.0.bin";
const PORT: SerialPortInfoLike = {
    path: "/dev/ttyACM1",
    serialNumber: "80:65:99:A5:03:8C",
};
const BOARD = "WAVESHARE_ESP32_S3_TOUCH_LCD_4_3";
const STAGED = "/tmp/lucyddeck-staged/LucydDeck-firmware-v0.4.0.bin";
const RELEASE_URL = "https://github.com/lucyd-dev/LucydDeck-firmware/releases/tag/v0.4.0";

class FakeUsb implements FirmwareUsbClient {
    connected = true;
    readonly calls: HostCommand[] = [];
    readonly order: string[];
    scanCalls = 0;
    commandError: Error | null = null;
    disconnectCalls = 0;
    connectCalls = 0;
    connectSucceeds = true;
    hidPresentResults: Array<boolean | null> = [];
    hidError: Error | null = null;
    deferCommand = false;
    private finishCommand: (() => void) | null = null;
    deferConnect = false;
    private finishConnect: (() => void) | null = null;
    returnAfterMs: number | undefined;
    now: (() => number) | undefined;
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
        if (this.returnAfterMs !== undefined && (this.now?.() ?? 0) < this.returnAfterMs) {
            throw new Error("no deck yet");
        }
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

class FakeDevice implements FirmwareDeviceClient {
    version = "0.4.0";
    board = BOARD;
    calls = 0;
    fail = false;
    deferInfo = false;
    private finishInfo: (() => void) | null = null;

    async getDeviceInfo(): Promise<DeviceInfo> {
        this.calls++;
        if (this.fail) {
            throw new Error("no device info");
        }
        if (this.deferInfo) {
            await new Promise<void>((resolve) => {
                this.finishInfo = resolve;
            });
        }
        return {
            firmwareVersion: this.version,
            protocolVersion: "1",
            board: this.board,
            freeSpaceKb: 2048,
        };
    }

    finish(): void {
        this.finishInfo?.();
        this.finishInfo = null;
    }
}

class FakeFlasher implements FirmwareFlasher {
    readonly calls: Array<{
        port: SerialPortInfoLike;
        size: number;
        address: number;
        bytes: Uint8Array;
    }> = [];
    failOnce: Error | null = null;
    defer = false;
    onFlash: (() => void) | null = null;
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
            this.onFlash?.();
            return Promise.resolve();
        }
        return new Promise<void>((resolve) => {
            this.release = () => {
                options.onProgress(image.length, image.length);
                this.onFlash?.();
                resolve();
            };
        });
    }

    finish(): void {
        this.release?.();
        this.release = null;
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
        preHandoffPorts: [],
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

function releaseEntry(overrides: Partial<FirmwareBoardEntry> = {}): FirmwareBoardEntry {
    return {
        asset: "LucydDeck-firmware-v0.4.0.bin",
        size: 4096,
        sha256: "a".repeat(64),
        chip: "esp32s3",
        address: APP_SLOT_ADDRESS,
        layout: "max_app_8MB",
        ...overrides,
    };
}

function releaseManifest(
    overrides: Partial<FirmwareManifest> & { boards?: Record<string, FirmwareBoardEntry> } = {},
): FirmwareManifest {
    return {
        schemaVersion: 1,
        version: "0.4.0",
        releaseUrl: RELEASE_URL,
        ...overrides,
        boards: overrides.boards ?? { [BOARD]: releaseEntry() },
    };
}

class FakeReleaseSource implements FirmwareReleaseSource {
    latestResult: LatestRelease = {
        manifest: releaseManifest(),
        publishedAt: "2026-10-26T02:51:50.000Z",
    };
    latestError: Error | null = null;
    downloadError: Error | null = null;
    downloadPath = STAGED;
    latestCalls = 0;
    downloadCalls = 0;
    readonly removed: string[] = [];
    deferLatest = false;
    deferDownload = false;
    private finishLatest: (() => void) | null = null;

    latest(signal?: AbortSignal): Promise<LatestRelease> {
        this.latestCalls++;
        if (this.latestError !== null) {
            return Promise.reject(this.latestError);
        }
        if (signal?.aborted === true) {
            return Promise.reject(abortError());
        }
        if (!this.deferLatest) {
            return Promise.resolve(this.latestResult);
        }
        return new Promise((resolve, reject) => {
            this.finishLatest = () => resolve(this.latestResult);
            signal?.addEventListener("abort", () => reject(abortError()), { once: true });
        });
    }

    finishLatestRelease(): void {
        this.finishLatest?.();
        this.finishLatest = null;
    }

    download(_entry: FirmwareBoardEntry, signal?: AbortSignal): Promise<string> {
        this.downloadCalls++;
        if (this.downloadError !== null) {
            return Promise.reject(this.downloadError);
        }
        if (signal?.aborted === true) {
            return Promise.reject(abortError());
        }
        if (!this.deferDownload) {
            return Promise.resolve(this.downloadPath);
        }
        return new Promise((resolve, reject) => {
            if (this.deferDownload) {
                signal?.addEventListener("abort", () => reject(abortError()), { once: true });
                // A cancelled download rejects; the test releases abort only.
                void resolve;
            }
        });
    }

    remove(file: string): void {
        this.removed.push(file);
    }
}

function abortError(): Error {
    const error = new Error("aborted");
    error.name = "AbortError";
    return error;
}

function make(
    overrides: {
        fileSize?: number;
        pick?: string | null;
        order?: string[];
        platform?: NodeJS.Platform;
        readFile?: (file: string) => Uint8Array;
        transfer?: FirmwareTransferClient;
        returnTimeoutMs?: number;
        returnAfterMs?: number;
    } = {},
) {
    const order = overrides.order ?? [];
    const usb = new FakeUsb(order);
    const device = new FakeDevice();
    const flasher = new FakeFlasher();
    const locator = new FakeLocator(order);
    const releaseSource = new FakeReleaseSource();
    const lock = new DeviceLock();
    const states: FirmwareState[] = [];
    const progress: FlashProgressPayload[] = [];
    const transitions: FirmwareStatusChange[] = [];
    const fileSize = overrides.fileSize ?? 4096;
    let clock = 0;
    usb.now = () => clock;
    usb.returnAfterMs = overrides.returnAfterMs;
    const service = new FirmwareSessionController({
        usb,
        device,
        flasher,
        locator,
        releaseSource,
        pickImage: async () => (overrides.pick === undefined ? FILE : overrides.pick),
        onState: (state) => states.push(state),
        onProgress: (event) => progress.push(event),
        onTransition: (change) => transitions.push(change),
        statFile: () => ({
            size: fileSize,
            isFile: () => true,
            isSymbolicLink: () => false,
        }),
        readFile: overrides.readFile ?? (() => new Uint8Array(fileSize)),
        platform: overrides.platform,
        lock,
        ...(overrides.transfer === undefined ? {} : { transfer: overrides.transfer }),
        ...(overrides.returnTimeoutMs === undefined
            ? {}
            : { returnTimeoutMs: overrides.returnTimeoutMs }),
        sleep: async (ms) => {
            clock += ms;
        },
        now: () => {
            clock += 10;
            return clock;
        },
    });
    const last = (): FirmwareState => states.at(-1) ?? idleFirmwareState();
    return {
        service,
        usb,
        device,
        flasher,
        locator,
        releaseSource,
        lock,
        states,
        progress,
        transitions,
        order,
        last,
    };
}

describe("FirmwareSession state refresh", () => {
    it("returns the snapshot without reading the deck while disconnected", async () => {
        const { service, usb, device, states } = make();
        usb.connected = false;
        await expect(service.state()).resolves.toMatchObject({ phase: "idle" });
        expect(device.calls).toBe(0);
        expect(states).toHaveLength(0);
    });

    it("reads deck version and board and clears recoverable errors", async () => {
        const recovered = make();
        recovered.usb.commandError = Object.assign(new Error("unknown command"), {
            firmwareCode: ErrorCode.UnknownCommand,
        });
        await recovered.service.start({
            kind: "local",
            path: FILE,
            confirmed: true,
        });
        expect(recovered.last()).toMatchObject({
            phase: "error",
            error: { code: FirmwareErrorCodes.FirmwareTooOld },
        });
        const kept = await recovered.service.state();
        expect(kept).toMatchObject({
            phase: "error",
            error: { code: FirmwareErrorCodes.FirmwareTooOld },
            installedVersion: "0.4.0",
        });

        const missingPort = make();
        missingPort.locator.port = null;
        await missingPort.service.start({ kind: "local", path: FILE, confirmed: true });
        expect(missingPort.last().error?.code).toBe(FirmwareErrorCodes.PortNotFound);
        missingPort.usb.connected = true;
        const idle = await missingPort.service.state();
        expect(idle).toMatchObject({ phase: "idle", error: null });
    });

    it("turns a NoReturn error into done when the deck is readable again", async () => {
        const { service, usb, device, states } = make();
        usb.connectSucceeds = false;
        await service.start({ kind: "local", path: FILE, confirmed: true });
        expect(states.at(-1)).toMatchObject({
            phase: "error",
            error: { code: FirmwareErrorCodes.NoReturn },
        });
        const before = states.length;

        usb.connected = true;
        const state = await service.state();

        expect(state).toMatchObject({
            phase: "done",
            installedVersion: device.version,
            error: null,
        });
        expect(states).toHaveLength(before);
    });

    it("clears the retained write on recovery", async () => {
        const { service, usb, flasher } = make();
        flasher.failOnce = new Error("Resource busy");
        await service.start({ kind: "local", path: FILE, confirmed: true });

        usb.connected = true;
        const state = await service.state();
        expect(state).toMatchObject({ phase: "idle", error: null });

        await service.retry();
        expect(flasher.calls).toHaveLength(1);
    });
});

describe("FirmwareSession release check", () => {
    it("finds an available release and exposes the release state", async () => {
        const { service, device, releaseSource } = make();
        device.version = "0.3.0";

        const state = await service.check();

        expect(releaseSource.latestCalls).toBe(1);
        expect(state).toMatchObject({
            installedVersion: "0.3.0",
            board: BOARD,
            release: {
                status: "available",
                latest: {
                    version: "0.4.0",
                    notesUrl: RELEASE_URL,
                    publishedAt: "2026-10-26T02:51:50.000Z",
                },
                error: null,
            },
        });
    });

    it("does not read a release without a connected deck", async () => {
        const { service, usb, releaseSource } = make();
        usb.connected = false;
        const state = await service.check();
        expect(state.release.status).toBe("no-deck");
        expect(releaseSource.latestCalls).toBe(0);
    });

    it("keeps a launch check silent and a manual failure visible", async () => {
        const silent = make();
        silent.releaseSource.latestError = new ReleaseSourceError("offline", "offline");
        const quiet = await silent.service.check({ silent: true });
        expect(quiet.release).toMatchObject({ status: "idle", error: null });

        const manual = make();
        manual.releaseSource.latestError = new ReleaseSourceError("offline", "offline");
        const visible = await manual.service.check();
        expect(visible.release.status).toBe("error");
        expect(visible.release.error).toMatchObject({ code: FirmwareErrorCodes.Download });
        expect(visible.release.error?.message).toContain("internet connection");
    });

    it("leaves a known update alone when a silent check fails", async () => {
        const { service, device, releaseSource } = make();
        device.version = "0.3.0";
        await service.check();
        releaseSource.latestError = new ReleaseSourceError("offline", "offline");

        const state = await service.check({ silent: true });

        expect(state.release).toMatchObject({ status: "available", error: null });
        expect(state.release.latest?.version).toBe("0.4.0");
    });

    it("cancels a check before its release is read and restores pending availability", async () => {
        const { service, releaseSource, states } = make();
        releaseSource.deferLatest = true;

        const checking = service.check();
        await vi.waitFor(() => expect(states.at(-1)?.release.status).toBe("checking"));
        const cancelled = await service.cancel();
        await checking;

        expect(cancelled.release.status).toBe("idle");
        expect(releaseSource.latestCalls).toBe(0);

        const withPending = make();
        withPending.device.version = "0.3.0";
        await withPending.service.check();
        withPending.releaseSource.deferLatest = true;
        const second = withPending.service.check();
        const cancelPending = await withPending.service.cancel();
        await second;
        expect(cancelPending.release.status).toBe("available");
        expect(cancelPending.release.error).toBeNull();
    });

    it("cancels a check cleanly when the manifest read is already deferred", async () => {
        const { service, releaseSource } = make();
        releaseSource.deferLatest = true;
        const checking = service.check();
        await vi.waitFor(() => expect(releaseSource.latestCalls).toBe(1));
        const cancelled = await service.cancel();
        releaseSource.finishLatestRelease();
        const state = await checking;
        expect(cancelled.release.status).toBe("idle");
        expect(state.phase).toBe("idle");
    });
});

describe("FirmwareSession release update", () => {
    it("downloads, flashes, verifies and removes the staged release with the expected events", async () => {
        const { service, device, flasher, usb, releaseSource, states, progress } = make();
        device.version = "0.3.0";
        await service.check();
        flasher.onFlash = () => {
            device.version = "0.4.0";
        };
        const before = states.length;

        const state = await service.start({ kind: "release" });

        expect(state).toMatchObject({
            phase: "done",
            installedVersion: "0.4.0",
            image: null,
            error: null,
            release: { status: "up-to-date" },
        });
        expect(states.slice(before).map((entry) => entry.phase)).toEqual([
            "downloading",
            "handoff",
            "locating",
            "writing",
            "returning",
            "done",
        ]);
        expect(releaseSource.downloadCalls).toBe(1);
        expect(usb.calls).toEqual([HostCommand.EnterBootloader]);
        expect(flasher.calls[0]).toMatchObject({ address: APP_SLOT_ADDRESS, size: 4096 });
        expect(releaseSource.removed).toEqual([STAGED]);
        expect(progress.at(-1)).toEqual({ percent: 100 });
    });

    it("offers nothing on a second check after the update", async () => {
        const { service, device, flasher } = make();
        device.version = "0.3.0";
        await service.check();
        flasher.onFlash = () => {
            device.version = "0.4.0";
        };
        await service.start({ kind: "release" });

        const checked = await service.check();
        const again = await service.start({ kind: "release" });

        expect(checked.release.status).toBe("up-to-date");
        expect(again.error).toMatchObject({ code: FirmwareErrorCodes.NoUpdate });
    });

    it("refuses an update that was never offered", async () => {
        const { service, flasher } = make();
        const state = await service.start({ kind: "release" });
        expect(state.error).toMatchObject({ code: FirmwareErrorCodes.NoUpdate });
        expect(flasher.calls).toHaveLength(0);
    });

    it("refuses an update while a sync or file transfer owns the deck and releases on success", async () => {
        const { service, device, lock, usb, releaseSource, flasher } = make();
        device.version = "0.3.0";
        await service.check();
        lock.beginSync();
        const busySync = await service.start({ kind: "release" });
        expect(busySync.error).toMatchObject({ code: FirmwareErrorCodes.Busy });
        expect(busySync.error?.message).toContain("sync");
        expect(releaseSource.downloadCalls).toBe(0);
        lock.endSync();

        lock.beginTransfer();
        const busyTransfer = await service.start({ kind: "release" });
        expect(busyTransfer.error?.message).toContain("file is being sent");
        lock.endTransfer();

        flasher.onFlash = () => {
            device.version = "0.4.0";
        };
        await service.start({ kind: "release" });
        expect(lock.busy).toBe(false);
        expect(usb.calls).toHaveLength(1);
    });

    it("releases the lock after failure and cancellation", async () => {
        const failed = make();
        failed.device.version = "0.3.0";
        await failed.service.check();
        failed.releaseSource.downloadError = new ReleaseSourceError("offline", "offline");
        await failed.service.start({ kind: "release" });
        expect(failed.lock.busy).toBe(false);

        const cancelled = make();
        cancelled.device.version = "0.3.0";
        await cancelled.service.check();
        cancelled.releaseSource.deferDownload = true;
        const running = cancelled.service.start({ kind: "release" });
        await vi.waitFor(() => expect(cancelled.last().phase).toBe("downloading"));
        await cancelled.service.cancel();
        await running;
        expect(cancelled.lock.busy).toBe(false);
    });

    it("re-reads the deck before flashing and stops when it is current", async () => {
        const { service, device, flasher, releaseSource } = make();
        device.version = "0.3.0";
        await service.check();
        device.version = "0.4.0";

        const state = await service.start({ kind: "release" });

        expect(state.release.status).toBe("up-to-date");
        expect(releaseSource.downloadCalls).toBe(0);
        expect(flasher.calls).toHaveLength(0);
    });

    it("reports a damaged download without touching the deck", async () => {
        const { service, device, usb, releaseSource } = make();
        device.version = "0.3.0";
        await service.check();
        releaseSource.downloadError = new ReleaseSourceError("bad sha", "checksum");

        const state = await service.start({ kind: "release" });

        expect(state.error).toMatchObject({ code: FirmwareErrorCodes.Checksum });
        expect(state.release.status).toBe("available");
        expect(usb.calls).toHaveLength(0);
        expect(releaseSource.removed).toEqual([]);
    });

    it("reports an unreadable deck before the update", async () => {
        const { service, device, flasher } = make();
        device.version = "0.3.0";
        await service.check();
        device.fail = true;

        const state = await service.start({ kind: "release" });

        expect(state.error).toMatchObject({ code: FirmwareErrorCodes.NotConnected });
        expect(state.error?.message).toContain("Replug it");
        expect(flasher.calls).toHaveLength(0);
    });

    it("cancels an update while the deck is re-read before the download", async () => {
        const { service, device, usb, releaseSource } = make();
        device.version = "0.3.0";
        await service.check();
        device.deferInfo = true;

        const updating = service.start({ kind: "release" });
        await vi.waitFor(() => expect(device.calls).toBe(2));
        await service.cancel();
        device.finish();
        const state = await updating;

        expect(state).toMatchObject({
            phase: "idle",
            error: null,
            release: { status: "available" },
        });
        expect(releaseSource.downloadCalls).toBe(0);
        expect(usb.calls).toHaveLength(0);
    });

    it("removes a download cancelled before the handoff", async () => {
        const { service, device, usb, releaseSource, last, states } = make();
        device.version = "0.3.0";
        await service.check();
        releaseSource.deferDownload = true;

        const running = service.start({ kind: "release" });
        await vi.waitFor(() => expect(last().phase).toBe("downloading"));
        await vi.waitFor(() => expect(releaseSource.downloadCalls).toBe(1));
        await service.cancel();
        await running;
        expect(states.at(-1)?.phase).toBe("idle");

        expect(usb.calls).toHaveLength(0);
        expect(releaseSource.downloadCalls).toBe(1);
        expect(releaseSource.removed).toEqual([]);
    });

    it("stops before handoff when cancelled while fingerprinting after the download", async () => {
        const { service, device, usb, flasher, locator, releaseSource, last } = make();
        device.version = "0.3.0";
        await service.check();
        let releaseFingerprint: (() => void) | null = null;
        locator.fingerprintFor = () =>
            new Promise((resolve) => {
                releaseFingerprint = () => resolve(locator.fingerprint);
            });

        const running = service.start({ kind: "release" });
        await vi.waitFor(() => expect(last().phase).toBe("downloading"));
        await vi.waitFor(() => expect(releaseFingerprint).not.toBeNull());
        const cancelled = await service.cancel();
        expect(cancelled.phase).toBe("idle");
        releaseFingerprint!();
        const state = await running;

        expect(usb.calls).toHaveLength(0);
        expect(flasher.calls).toHaveLength(0);
        expect(state).toMatchObject({ phase: "idle", error: null });
        expect(releaseSource.removed).toEqual([STAGED]);
    });

    it("stops before handoff when cancelled while cancelling an open transfer", async () => {
        let releaseTransfer: (() => void) | null = null;
        const { service, device, usb, flasher, last } = make({
            transfer: {
                cancelOpen: () =>
                    new Promise<void>((resolve) => {
                        releaseTransfer = resolve;
                    }),
            },
        });
        device.version = "0.3.0";
        await service.check();

        const running = service.start({ kind: "release" });
        await vi.waitFor(() => expect(last().phase).toBe("downloading"));
        await vi.waitFor(() => expect(releaseTransfer).not.toBeNull());
        const cancelled = await service.cancel();
        expect(cancelled.phase).toBe("idle");
        releaseTransfer!();
        const state = await running;

        expect(usb.calls).toHaveLength(0);
        expect(flasher.calls).toHaveLength(0);
        expect(state).toMatchObject({ phase: "idle", error: null });
    });

    it("reports a deck that comes back on the wrong version", async () => {
        const { service, device, releaseSource } = make();
        device.version = "0.3.0";
        await service.check();

        const state = await service.start({ kind: "release" });

        expect(state.error).toMatchObject({ code: FirmwareErrorCodes.VersionMismatch });
        expect(state.error?.message).toContain("0.3.0");
        expect(state.error?.message).toContain("0.4.0");
        expect(state.release.status).toBe("available");
        expect(releaseSource.removed).toEqual([STAGED]);
    });

    it("retries a failed release write without downloading or handing off again", async () => {
        const { service, device, flasher, usb, releaseSource } = make();
        device.version = "0.3.0";
        await service.check();
        flasher.failOnce = new Error("Resource busy");

        const failed = await service.start({ kind: "release" });

        expect(failed.error).toMatchObject({
            code: FirmwareErrorCodes.PortBusy,
            retryable: true,
        });
        expect(failed.release.status).toBe("available");
        expect(releaseSource.removed).toEqual([STAGED]);
        expect(usb.calls).toEqual([HostCommand.EnterBootloader]);

        flasher.onFlash = () => {
            device.version = "0.4.0";
        };
        const retried = await service.retry();

        expect(retried).toMatchObject({
            phase: "done",
            installedVersion: "0.4.0",
            error: null,
            release: { status: "up-to-date" },
        });
        expect(releaseSource.downloadCalls).toBe(1);
        expect(usb.calls).toEqual([HostCommand.EnterBootloader]);
        expect(flasher.calls).toHaveLength(2);
    });

    it("maps an unexpected flash error on the update path to the update sentence", async () => {
        const { service, device, usb, releaseSource } = make();
        device.version = "0.3.0";
        await service.check();
        usb.hidError = new Error("HID descriptor read failed at /dev/hidraw0");

        const state = await service.start({ kind: "release" });

        expect(state.error).toEqual({
            code: FirmwareErrorCodes.Failed,
            message: "The update could not be prepared. Try again.",
        });
        expect(releaseSource.removed).toEqual([STAGED]);
    });
});

describe("FirmwareSession local image flow", () => {
    it("selects a local image without starting a flash and clears it on cancel", async () => {
        const { service, states } = make();
        const ready = await service.start({ kind: "local" });
        expect(ready).toMatchObject({
            phase: "ready",
            image: {
                path: FILE,
                name: "LucydDeck-firmware-v0.4.0.bin",
                size: 4096,
                address: APP_SLOT_ADDRESS,
            },
        });
        expect(states.map((entry) => entry.phase)).toEqual(["ready"]);
        expect(await service.cancel()).toMatchObject({ phase: "idle", image: null, error: null });
    });

    it("leaves state alone when the picker is cancelled", async () => {
        const { service, states } = make({ pick: null });
        await expect(service.start({ kind: "local" })).resolves.toBeNull();
        expect(states).toHaveLength(0);
    });

    it("throws typed image errors from selection to the IPC adapter", async () => {
        const { service } = make({ fileSize: 0 });
        await expect(service.start({ kind: "local" })).rejects.toMatchObject({
            code: FirmwareErrorCodes.ImageRejected,
        });
        const { service: unreadable } = make({
            readFile: () => {
                throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
            },
        });
        await expect(unreadable.start({ kind: "local", path: FILE })).rejects.toThrow(
            "The app could not read that image. Choose it again.",
        );
    });

    it("flashes a confirmed image through the same handoff, write and return events", async () => {
        const { service, usb, flasher, locator, states, progress } = make();
        await service.start({ kind: "local" });

        const done = await service.start({ kind: "local", path: FILE, confirmed: true });

        expect(done).toMatchObject({
            phase: "done",
            installedVersion: "0.4.0",
            board: BOARD,
        });
        expect(states.map((entry) => entry.phase)).toEqual([
            "ready",
            "handoff",
            "locating",
            "writing",
            "returning",
            "done",
        ]);
        expect(usb.calls).toEqual([HostCommand.EnterBootloader]);
        expect(usb.disconnectCalls).toBe(1);
        expect(locator.waitCalls).toBe(1);
        expect(flasher.calls).toHaveLength(1);
        expect(progress).toContainEqual({ percent: 50, writtenBytes: 2048, totalBytes: 4096 });
    });

    it("recovers a selected image path when the confirmed request omits it", async () => {
        const { service, flasher } = make();
        await service.start({ kind: "local" });
        const done = await service.start({ kind: "local", confirmed: true });
        expect(done?.phase).toBe("done");
        expect(flasher.calls).toHaveLength(1);
    });

    it("reports a missing image before flashing", async () => {
        const { service, flasher } = make();
        const state = await service.start({ kind: "local", confirmed: true });
        expect(state).toMatchObject({
            phase: "error",
            error: { code: FirmwareErrorCodes.NoImage },
        });
        expect(flasher.calls).toHaveLength(0);
    });

    it("refuses a local flash while a sync owns the deck", async () => {
        const { service, lock, usb, flasher } = make();
        lock.beginSync();
        const state = await service.start({ kind: "local", path: FILE, confirmed: true });
        expect(state).toMatchObject({
            phase: "error",
            error: { code: FirmwareErrorCodes.Busy },
        });
        expect(state?.error?.message).toContain("sync");
        expect(usb.calls).toHaveLength(0);
        expect(flasher.calls).toHaveLength(0);
        lock.endSync();
    });

    it("reports a disconnected deck before handoff and resumes scanning on error", async () => {
        const { service, usb, flasher } = make();
        usb.connected = false;
        const state = await service.start({ kind: "local", path: FILE, confirmed: true });
        expect(state).toMatchObject({
            phase: "error",
            error: { code: FirmwareErrorCodes.NotConnected },
            image: { path: FILE },
        });
        expect(usb.calls).toHaveLength(0);
        expect(usb.scanCalls).toBe(1);
        expect(flasher.calls).toHaveLength(0);
    });

    it("maps unexpected USB failures on the local path to the local sentence", async () => {
        const { service, usb } = make();
        usb.hidError = new Error("HID descriptor read failed at /dev/hidraw0");
        const state = await service.start({ kind: "local", path: FILE, confirmed: true });
        expect(state?.error).toEqual({
            code: FirmwareErrorCodes.Failed,
            message: "The flash could not be prepared. Try again.",
        });
    });

    it("does not let cancel interrupt a running write or return", async () => {
        const { service, flasher } = make();
        flasher.defer = true;
        const flash = service.start({ kind: "local", path: FILE, confirmed: true });
        await vi.waitFor(() => expect(flasher.calls).toHaveLength(1));
        await vi.waitFor(async () => expect((await service.state()).phase).toBe("writing"));
        await expect(service.cancel()).resolves.toMatchObject({ phase: "writing" });
        flasher.finish();
        await expect(flash).resolves.toMatchObject({ phase: "done" });

        const returning = make();
        returning.usb.deferConnect = true;
        const second = returning.service.start({ kind: "local", path: FILE, confirmed: true });
        await vi.waitFor(async () => {
            expect(returning.states.at(-1)?.phase).toBe("returning");
        });
        await expect(returning.service.cancel()).resolves.toMatchObject({ phase: "returning" });
        returning.usb.releaseConnect();
        await expect(second).resolves.toMatchObject({ phase: "done" });
    });

    it("cancels a handoff and a bootloader port search with the bootloader copy", async () => {
        const handoff = make();
        handoff.usb.deferCommand = true;
        const flashing = handoff.service.start({ kind: "local", path: FILE, confirmed: true });
        await vi.waitFor(() => expect(handoff.usb.calls).toHaveLength(1));
        await handoff.service.cancel();
        handoff.usb.finishHandoff();
        const afterHandoff = await flashing;
        expect(afterHandoff).toMatchObject({
            phase: "error",
            error: { code: FirmwareErrorCodes.Cancelled },
        });
        expect(afterHandoff?.error?.message).toContain("bootloader mode");
        expect(afterHandoff?.error?.message).toContain("unplug it and plug it back in");
        expect(handoff.flasher.calls).toHaveLength(0);

        const locating = make();
        locating.locator.defer = true;
        const searching = locating.service.start({ kind: "local", path: FILE, confirmed: true });
        await vi.waitFor(() => expect(locating.locator.waitCalls).toBe(1));
        await locating.service.cancel();
        locating.locator.finish();
        expect(await searching).toMatchObject({
            phase: "error",
            error: { code: FirmwareErrorCodes.Cancelled },
        });
        expect(locating.flasher.calls).toHaveLength(0);
    });

    it("retries the retained write and clears the error while writing", async () => {
        const { service, flasher, usb } = make();
        flasher.failOnce = new Error("Resource busy");
        const failed = await service.start({ kind: "local", path: FILE, confirmed: true });
        expect(failed?.error).toMatchObject({
            code: FirmwareErrorCodes.PortBusy,
            retryable: true,
        });

        flasher.defer = true;
        const retrying = service.retry();
        await vi.waitFor(async () => expect((await service.state()).phase).toBe("writing"));
        expect((await service.state()).error).toBeNull();
        flasher.finish();
        const done = await retrying;
        expect(done.phase).toBe("done");
        expect(usb.calls).toEqual([HostCommand.EnterBootloader]);
        expect(flasher.calls).toHaveLength(2);
    });

    it("drops Retry when the deck comes back in app mode or has no retained write", async () => {
        const empty = make();
        await expect(empty.service.retry()).resolves.toMatchObject({ phase: "idle" });
        expect(empty.flasher.calls).toHaveLength(0);

        const { service, usb, flasher } = make();
        flasher.failOnce = new Error("Resource busy");
        await service.start({ kind: "local", path: FILE, confirmed: true });
        usb.connected = true;
        const state = await service.state();
        expect(state).toMatchObject({ phase: "idle", error: null });
        await service.retry();
        expect(flasher.calls).toHaveLength(1);
    });

    it("clears the retained write on cancel and refuses Retry after a dropped port", async () => {
        const cancelled = make();
        cancelled.flasher.failOnce = new Error("Resource busy");
        await cancelled.service.start({ kind: "local", path: FILE, confirmed: true });
        const idle = await cancelled.service.cancel();
        expect(idle).toMatchObject({ phase: "idle", error: null });
        await cancelled.service.retry();
        expect(cancelled.flasher.calls).toHaveLength(1);

        const changed = make();
        changed.flasher.failOnce = new Error("Resource busy");
        await changed.service.start({ kind: "local", path: FILE, confirmed: true });
        changed.locator.findPort = { ...PORT, serialNumber: "AAAAAAAAAAAA", usbPath: "1-2" };
        const state = await changed.service.retry();
        expect(state.error).toMatchObject({ code: FirmwareErrorCodes.PortNotFound });
        expect(state.error?.message).toContain("Unplug the deck, plug it back in, then Retry");
        await changed.service.retry();
        expect(changed.flasher.calls).toHaveLength(1);
    });
});

describe("FirmwareSession ownership and active operation", () => {
    it("keeps one active operation and refuses a second start, check, retry or selection", async () => {
        const { service, flasher, releaseSource, states } = make();
        flasher.defer = true;
        const running = service.start({ kind: "local", path: FILE, confirmed: true });
        await vi.waitFor(() => expect(states.at(-1)?.phase).toBe("writing"));

        const secondRelease = await service.start({ kind: "release" });
        const secondCheck = await service.check();
        const repeatedRetry = await service.retry();

        expect(secondRelease.phase).toBe("writing");
        expect(secondCheck.phase).toBe("writing");
        expect(repeatedRetry.phase).toBe("writing");
        expect(releaseSource.latestCalls).toBe(0);
        expect(releaseSource.downloadCalls).toBe(0);
        expect(flasher.calls).toHaveLength(1);
        await expect(service.start({ kind: "local" })).rejects.toMatchObject({
            code: FirmwareErrorCodes.Busy,
        });
        await expect(
            service.start({ kind: "local", path: FILE, confirmed: true }),
        ).rejects.toMatchObject({ code: FirmwareErrorCodes.Busy });

        flasher.finish();
        await expect(running).resolves.toMatchObject({ phase: "done" });
    });

    it("releases the deck lock after local flash success, failure and handoff cancel", async () => {
        const succeeded = make();
        const done = await succeeded.service.start({
            kind: "local",
            path: FILE,
            confirmed: true,
        });
        expect(done?.phase).toBe("done");
        expect(succeeded.lock.busy).toBe(false);

        const failed = make();
        failed.flasher.failOnce = new Error("Resource busy");
        const error = await failed.service.start({ kind: "local", path: FILE, confirmed: true });
        expect(error).toMatchObject({ phase: "error" });
        expect(failed.lock.busy).toBe(false);

        const cancelled = make();
        cancelled.usb.deferCommand = true;
        const running = cancelled.service.start({ kind: "local", path: FILE, confirmed: true });
        await vi.waitFor(() => expect(cancelled.usb.calls).toHaveLength(1));
        await cancelled.service.cancel();
        cancelled.usb.finishHandoff();
        await expect(running).resolves.toMatchObject({
            phase: "error",
            error: { code: FirmwareErrorCodes.Cancelled },
        });
        expect(cancelled.lock.busy).toBe(false);
    });

    it("waits longer than five seconds for the deck by default after a write", async () => {
        const { service, flasher } = make({ returnAfterMs: 8000 });
        const done = await service.start({ kind: "local", path: FILE, confirmed: true });
        expect(done).toMatchObject({
            phase: "done",
            installedVersion: "0.4.0",
            board: BOARD,
        });
        expect(flasher.calls).toHaveLength(1);
    });

    it("times out with NoReturn when an explicit return timeout is shorter", async () => {
        const { service } = make({ returnTimeoutMs: 3000, returnAfterMs: 8000 });
        const state = await service.start({ kind: "local", path: FILE, confirmed: true });
        expect(state).toMatchObject({
            phase: "error",
            error: { code: FirmwareErrorCodes.NoReturn },
        });
    });

    it("marks NoReturn non-retryable and makes Retry a no-op", async () => {
        const { service, usb, flasher, states } = make();
        usb.connectSucceeds = false;

        const state = await service.start({ kind: "local", path: FILE, confirmed: true });

        expect(state).toMatchObject({
            phase: "error",
            error: { code: FirmwareErrorCodes.NoReturn },
        });
        expect(state?.error?.retryable).toBeUndefined();
        const before = states.length;
        const retried = await service.retry();
        expect(retried).toMatchObject({
            phase: "error",
            error: { code: FirmwareErrorCodes.NoReturn },
        });
        expect(retried.error?.retryable).toBeUndefined();
        expect(flasher.calls).toHaveLength(1);
        expect(states).toHaveLength(before);
    });
});

describe("FirmwareSession status transitions", () => {
    it("publishes status changes that arm the quit guard only when entering busy", async () => {
        const { service, states, transitions } = make();
        await service.start({ kind: "local", path: FILE, confirmed: true });

        const phases = states.map((entry) => entry.phase);
        const armedIndexes = transitions
            .map((change, index) => (change.armsQuitGuard ? index : -1))
            .filter((index) => index >= 0);
        expect(phases[armedIndexes[0]!]).toBe("handoff");
        expect(armedIndexes).toHaveLength(1);
        expect(transitions.at(-1)).toMatchObject({
            blocksQuit: false,
            armsQuitGuard: false,
        });
        expect(transitions.some((change) => change.blocksQuit)).toBe(true);
    });

    it("re-arms the quit guard when Retry enters writing", async () => {
        const { service, flasher, transitions } = make();
        flasher.failOnce = new Error("Resource busy");
        await service.start({ kind: "local", path: FILE, confirmed: true });
        const before = transitions.length;
        await service.retry();
        const retryTransitions = transitions.slice(before);
        expect(retryTransitions[0]).toMatchObject({
            armsQuitGuard: true,
            blocksQuit: true,
        });
    });

    it("returns cloned state snapshots", async () => {
        const { service, usb } = make();
        usb.connected = false;
        const first = await service.state();
        first.installedVersion = "9.9.9";
        first.release.latest = {
            version: "9.9.9",
            notesUrl: "https://example.test",
            publishedAt: null,
        };
        const second = await service.state();
        expect(second.installedVersion).toBeNull();
        expect(second.release.latest).toBeNull();
    });
});
