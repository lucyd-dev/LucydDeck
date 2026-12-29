import { describe, expect, it, vi } from "vitest";
import { APP_SLOT_ADDRESS, FirmwareErrorCodes, idleFirmwareState } from "@shared/firmware";
import type { FirmwareReleaseState } from "@shared/firmware";
import type { DeviceInfo } from "@shared/ipc";
import type { FirmwareBoardEntry, FirmwareManifest } from "@shared/firmwareRelease";
import { ReleaseSourceError } from "../ReleaseSource";
import type { FirmwareReleaseSource, LatestRelease } from "../ReleaseSource";
import { FirmwareFlashError } from "./errors";
import { ReleaseStage } from "./ReleaseStage";

vi.mock("electron-log/main", () => ({
    default: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
}));

const BOARD = "WAVESHARE_ESP32_S3_TOUCH_LCD_4_3";
const STAGED = "/tmp/lucyddeck-staged/LucydDeck-firmware-v0.4.0.bin";
const RELEASE_URL = "https://github.com/lucyd-dev/LucydDeck-firmware/releases/tag/v0.4.0";

function entry(overrides: Partial<FirmwareBoardEntry> = {}): FirmwareBoardEntry {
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

function manifest(
    overrides: Partial<FirmwareManifest> & { boards?: Record<string, FirmwareBoardEntry> } = {},
): FirmwareManifest {
    return {
        schemaVersion: 1,
        version: "0.4.0",
        releaseUrl: RELEASE_URL,
        ...overrides,
        boards: overrides.boards ?? { [BOARD]: entry() },
    };
}

class FakeReleaseSource implements FirmwareReleaseSource {
    latestResult: LatestRelease = {
        manifest: manifest(),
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
        return new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(abortError()), { once: true });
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

function info(overrides: Partial<DeviceInfo> = {}): DeviceInfo {
    return {
        firmwareVersion: "0.3.0",
        protocolVersion: "1",
        board: BOARD,
        freeSpaceKb: 2048,
        ...overrides,
    };
}

function makeStaged(overrides: { loadError?: Error } = {}) {
    const loadStaged = vi.fn((file: string, boardEntry: FirmwareBoardEntry) => {
        if (overrides.loadError !== undefined) {
            throw overrides.loadError;
        }
        return {
            info: {
                path: file,
                name: boardEntry.asset,
                size: boardEntry.size,
                address: boardEntry.address,
            },
            bytes: new Uint8Array(boardEntry.size),
        };
    });
    return { loadStaged };
}

function make() {
    const releaseSource = new FakeReleaseSource();
    const imageStage = makeStaged();
    const stage = new ReleaseStage({ releaseSource, imageStage });
    return { stage, releaseSource, imageStage };
}

function previousRelease(): FirmwareReleaseState {
    return idleFirmwareState().release;
}

describe("ReleaseStage check", () => {
    it("finds an available release for the deck's board and remembers it", async () => {
        const { stage, releaseSource } = make();
        const onDeck = vi.fn();

        const outcome = await stage.check({
            connected: true,
            silent: false,
            signal: new AbortController().signal,
            previous: previousRelease(),
            readDeckInfo: async () => info(),
            onDeck,
        });

        expect(releaseSource.latestCalls).toBe(1);
        expect(onDeck).toHaveBeenCalledWith({ installedVersion: "0.3.0", board: BOARD });
        expect(outcome).toEqual({
            kind: "checked",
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
        expect(stage.hasPending()).toBe(true);
    });

    it("reports no deck without reading a release", async () => {
        const { stage, releaseSource } = make();
        const readDeckInfo = vi.fn(async () => info());

        await expect(
            stage.check({
                connected: false,
                silent: false,
                signal: new AbortController().signal,
                previous: previousRelease(),
                readDeckInfo,
                onDeck: vi.fn(),
            }),
        ).resolves.toEqual({ kind: "no-deck" });
        expect(readDeckInfo).not.toHaveBeenCalled();
        expect(releaseSource.latestCalls).toBe(0);

        await expect(
            stage.check({
                connected: true,
                silent: false,
                signal: new AbortController().signal,
                previous: previousRelease(),
                readDeckInfo: async () => null,
                onDeck: vi.fn(),
            }),
        ).resolves.toEqual({ kind: "no-deck" });
        expect(releaseSource.latestCalls).toBe(0);
    });

    it.each([
        ["up-to-date", "0.4.0", {}],
        ["newer-installed", "0.5.0", {}],
        ["no-board", "0.3.0", { board: "" }],
        ["no-firmware", "0.3.0", { manifest: manifest({ boards: { OTHER: entry() } }) }],
        [
            "incompatible",
            "0.3.0",
            { manifest: manifest({ boards: { [BOARD]: entry({ chip: "esp32" }) } }) },
        ],
        ["unknown", "dev build", {}],
    ] as const)(
        "reports %s and does not keep a pending release",
        async (status, version, options) => {
            const { stage, releaseSource } = make();
            if ("manifest" in options) {
                releaseSource.latestResult = {
                    manifest: options.manifest as FirmwareManifest,
                    publishedAt: null,
                };
            }
            const deck = info({
                firmwareVersion: version,
                board: "board" in options ? String(options.board) : BOARD,
            });
            const outcome = await stage.check({
                connected: true,
                silent: false,
                signal: new AbortController().signal,
                previous: previousRelease(),
                readDeckInfo: async () => deck,
                onDeck: vi.fn(),
            });
            expect(outcome).toMatchObject({ kind: "checked", release: { status } });
            expect(stage.hasPending()).toBe(false);
        },
    );

    it("keeps a pending release and the previous state on a silent failure", async () => {
        const { stage, releaseSource } = make();
        const previous: FirmwareReleaseState = {
            status: "available",
            latest: { version: "0.4.0", notesUrl: RELEASE_URL, publishedAt: null },
            error: null,
        };
        await stage.check({
            connected: true,
            silent: false,
            signal: new AbortController().signal,
            previous,
            readDeckInfo: async () => info(),
            onDeck: vi.fn(),
        });
        releaseSource.latestError = new ReleaseSourceError("offline", "offline");

        const outcome = await stage.check({
            connected: true,
            silent: true,
            signal: new AbortController().signal,
            previous,
            readDeckInfo: async () => info(),
            onDeck: vi.fn(),
        });

        expect(outcome).toMatchObject({ kind: "failed", silent: true });
        expect(stage.hasPending()).toBe(true);
    });

    it("maps a manual failure and drops the pending release", async () => {
        const { stage, releaseSource } = make();
        releaseSource.latestError = new ReleaseSourceError("offline", "offline");

        const outcome = await stage.check({
            connected: true,
            silent: false,
            signal: new AbortController().signal,
            previous: previousRelease(),
            readDeckInfo: async () => info(),
            onDeck: vi.fn(),
        });

        expect(outcome).toEqual({
            kind: "failed",
            silent: false,
            error: {
                code: FirmwareErrorCodes.Download,
                message:
                    "Could not reach the firmware release server. Check your internet connection, then try again.",
            },
        });
        expect(stage.hasPending()).toBe(false);
    });

    it("aborts cleanly and does not call onDeck after an abort", async () => {
        const { stage, releaseSource } = make();
        const controller = new AbortController();
        const onDeck = vi.fn();
        const latest = stage.check({
            connected: true,
            silent: false,
            signal: controller.signal,
            previous: previousRelease(),
            readDeckInfo: async () => {
                controller.abort();
                return info();
            },
            onDeck,
        });
        await expect(latest).resolves.toEqual({ kind: "cancelled" });
        expect(onDeck).not.toHaveBeenCalled();
        expect(releaseSource.latestCalls).toBe(0);
    });

    it("aborts a hanging manifest read through the signal", async () => {
        const { stage, releaseSource } = make();
        const controller = new AbortController();
        releaseSource.deferLatest = true;
        const checking = stage.check({
            connected: true,
            silent: false,
            signal: controller.signal,
            previous: previousRelease(),
            readDeckInfo: async () => info(),
            onDeck: vi.fn(),
        });
        controller.abort();
        await expect(checking).resolves.toEqual({ kind: "cancelled" });
    });
});

describe("ReleaseStage update preparation", () => {
    async function available() {
        const context = make();
        await context.stage.check({
            connected: true,
            silent: false,
            signal: new AbortController().signal,
            previous: previousRelease(),
            readDeckInfo: async () => info(),
            onDeck: vi.fn(),
        });
        return context;
    }

    function input(overrides: Partial<Parameters<ReleaseStage["prepareUpdate"]>[0]> = {}) {
        return {
            releaseStatus: "available" as const,
            connected: true,
            signal: new AbortController().signal,
            readDeckInfo: async () => info(),
            isCancelled: () => false,
            onDeck: vi.fn(),
            onDownloading: vi.fn(),
            ...overrides,
        };
    }

    it("refuses an update that was never offered or is no longer available", async () => {
        const { stage, releaseSource } = make();
        await expect(stage.prepareUpdate(input())).resolves.toEqual({
            kind: "error",
            error: {
                code: FirmwareErrorCodes.NoUpdate,
                message: "There is no update available. Check for updates, then try again.",
            },
        });
        const offered = await available();
        await expect(
            offered.stage.prepareUpdate(input({ releaseStatus: "up-to-date" })),
        ).resolves.toMatchObject({ kind: "error", error: { code: FirmwareErrorCodes.NoUpdate } });
        expect(releaseSource.downloadCalls).toBe(0);
    });

    it("refuses a disconnected or unreadable deck before downloading", async () => {
        const offered = await available();
        await expect(
            offered.stage.prepareUpdate(input({ connected: false })),
        ).resolves.toMatchObject({
            kind: "error",
            error: {
                code: FirmwareErrorCodes.NotConnected,
                message: "Connect the deck, then try again.",
            },
        });
        await expect(
            offered.stage.prepareUpdate(input({ readDeckInfo: async () => null })),
        ).resolves.toMatchObject({
            kind: "error",
            error: {
                code: FirmwareErrorCodes.NotConnected,
                message: "The app could not read the deck. Replug it and try again.",
            },
        });
        expect(offered.releaseSource.downloadCalls).toBe(0);
    });

    it("stops when cancelled while re-reading the deck", async () => {
        const offered = await available();
        const onDeck = vi.fn();
        const outcome = await offered.stage.prepareUpdate(
            input({ isCancelled: () => true, onDeck }),
        );
        expect(outcome).toEqual({ kind: "cancelled-before-download" });
        expect(onDeck).not.toHaveBeenCalled();
        expect(offered.releaseSource.downloadCalls).toBe(0);
    });

    it("stops when the deck moved to the release version and clears the pending offer", async () => {
        const offered = await available();
        const outcome = await offered.stage.prepareUpdate(
            input({ readDeckInfo: async () => info({ firmwareVersion: "0.4.0" }) }),
        );
        expect(outcome).toEqual({ kind: "deck-changed", status: "up-to-date" });
        expect(offered.stage.hasPending()).toBe(false);
        expect(offered.releaseSource.downloadCalls).toBe(0);
    });

    it("downloads and validates the staged image, then removes the staged file", async () => {
        const offered = await available();
        const request = input();
        const outcome = await offered.stage.prepareUpdate(request);
        expect(outcome).toMatchObject({
            kind: "ready",
            expectedVersion: "0.4.0",
            image: { info: { path: STAGED, name: "LucydDeck-firmware-v0.4.0.bin" } },
        });
        expect(request.onDownloading).toHaveBeenCalledTimes(1);
        expect(request.onDeck).toHaveBeenCalledWith({
            installedVersion: "0.3.0",
            board: BOARD,
        });
        expect(offered.releaseSource.removed).toEqual([STAGED]);
    });

    it("maps a damaged download and cleans up when a staged file exists", async () => {
        const offered = await available();
        offered.releaseSource.downloadError = new ReleaseSourceError("bad sha", "checksum");
        const outcome = await offered.stage.prepareUpdate(input());
        expect(outcome).toMatchObject({
            kind: "error",
            error: {
                code: FirmwareErrorCodes.Checksum,
                message: "The downloaded firmware did not match the published release. Try again.",
            },
        });
        expect(offered.releaseSource.removed).toEqual([]);
        expect(offered.stage.hasPending()).toBe(true);
    });

    it("returns a cancelled download outcome and removes the staged file if one came back", async () => {
        const offered = await available();
        const controller = new AbortController();
        offered.releaseSource.deferDownload = true;
        const updating = offered.stage.prepareUpdate(
            input({ signal: controller.signal, readDeckInfo: async () => info() }),
        );
        await vi.waitFor(() =>
            expect(offered.stage.hasPending() && offered.releaseSource.downloadCalls).toBe(1),
        );
        controller.abort();
        await expect(updating).resolves.toEqual({ kind: "cancelled-download" });
        expect(offered.releaseSource.removed).toEqual([]);
    });

    it("maps staged image errors to their code and message", async () => {
        const releaseSource = new FakeReleaseSource();
        const imageStage = makeStaged({
            loadError: new FirmwareFlashError(
                "The downloaded update did not finish saving. Try again.",
                FirmwareErrorCodes.Checksum,
            ),
        });
        const stage = new ReleaseStage({ releaseSource, imageStage });
        await stage.check({
            connected: true,
            silent: false,
            signal: new AbortController().signal,
            previous: previousRelease(),
            readDeckInfo: async () => info(),
            onDeck: vi.fn(),
        });
        await expect(stage.prepareUpdate(input())).resolves.toEqual({
            kind: "error",
            error: {
                code: FirmwareErrorCodes.Checksum,
                message: "The downloaded update did not finish saving. Try again.",
            },
        });
        expect(releaseSource.removed).toEqual([STAGED]);
    });
});

describe("ReleaseStage reconcile", () => {
    it("re-evaluates the pending release when the deck version changes", async () => {
        const { stage } = make();
        await stage.check({
            connected: true,
            silent: false,
            signal: new AbortController().signal,
            previous: previousRelease(),
            readDeckInfo: async () => info(),
            onDeck: vi.fn(),
        });
        const release = await stage.check({
            connected: true,
            silent: false,
            signal: new AbortController().signal,
            previous: previousRelease(),
            readDeckInfo: async () => info(),
            onDeck: vi.fn(),
        });
        const current = release.kind === "checked" ? release.release : previousRelease();

        const kept = stage.reconcile({ installedVersion: "0.3.5", board: BOARD }, current);
        expect(kept.status).toBe("available");
        expect(stage.hasPending()).toBe(true);

        const updated = stage.reconcile({ installedVersion: "0.4.0", board: BOARD }, current);
        expect(updated).toEqual({ ...current, status: "up-to-date", error: null });
        expect(stage.hasPending()).toBe(false);

        expect(stage.reconcile({ installedVersion: "0.4.0", board: BOARD }, current)).toEqual(
            current,
        );
    });
});
