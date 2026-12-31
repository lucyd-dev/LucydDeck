import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import log from "electron-log/main";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveState, DeviceInfo } from "@shared/ipc";
import { ErrorCode } from "@shared/protocol";
import type { DeviceImageEntry, DeviceProfileEntry } from "@shared/protocol";
import { createPageArtifact } from "@shared/artifact";
import { crc32Upload } from "@shared/crc32";
import { DeckSnapshotService } from "./DeckSnapshotService";
import { DeviceLock } from "./DeviceLock";
import { StorageService } from "./StorageService";
import { UsbError } from "./UsbService";

vi.mock("electron-log/main", () => ({
    default: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
}));

function info(version = "1.0.0"): DeviceInfo {
    return {
        firmwareVersion: version,
        protocolVersion: "1",
        board: "esp32-s3",
        freeSpaceKb: 1024,
    };
}

function pageHash(profile: string, id: string, page: { buttons: Record<string, unknown> }): number {
    const result = createPageArtifact(profile, id, page as never);
    if (!result.ok) {
        throw new Error(result.errors.join("; "));
    }
    return result.artifact.crc32;
}

function deviceProfile(
    name: string,
    pages: Array<{ id: string | number; hash: number | null }>,
): DeviceProfileEntry {
    return {
        name,
        pages: pages.map((page) => ({
            id: page.id,
            filename: `${page.id}.json`,
            hash: page.hash,
        })),
    };
}

class MockDevice {
    info: DeviceInfo = info();
    activeState: ActiveState = { profile: "Default", page: "0" };
    profiles: DeviceProfileEntry[] = [];
    images: DeviceImageEntry[] = [];
    calls = { info: 0, profiles: 0, images: 0 };
    activeCalls = 0;
    failOn: "info" | "profiles" | "images" | "active" | null = null;

    async getDeviceInfo(): Promise<DeviceInfo> {
        this.calls.info++;
        if (this.failOn === "info") {
            throw new Error("boom:info");
        }
        return this.info;
    }

    async getActiveState(): Promise<ActiveState> {
        this.activeCalls++;
        if (this.failOn === "active") {
            throw new Error("boom:active");
        }
        return this.activeState;
    }

    async listProfiles(): Promise<DeviceProfileEntry[]> {
        this.calls.profiles++;
        if (this.failOn === "profiles") {
            throw new Error("boom:profiles");
        }
        return this.profiles;
    }

    async listImages(): Promise<DeviceImageEntry[]> {
        this.calls.images++;
        if (this.failOn === "images") {
            throw new Error("boom:images");
        }
        return this.images;
    }
}

describe("DeckSnapshotService", () => {
    let dataDir = "";
    let storage: StorageService;
    let device: MockDevice;
    let connected = true;

    beforeEach(() => {
        dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lucyddeck-snapshot-test-"));
        storage = new StorageService({ dataDir });
        storage.ensureLayout();
        device = new MockDevice();
        connected = true;
        vi.mocked(log.warn).mockClear();
    });

    afterEach(() => {
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    function service(
        options: { lock?: DeviceLock; pluginCommands?: () => readonly string[] } = {},
    ) {
        return new DeckSnapshotService({
            storage,
            device,
            isConnected: () => connected,
            ...options,
        });
    }

    it("reads info, profiles and images once plus one library scan and builds the plan", async () => {
        storage.createProfile("main");
        const page = { buttons: { "0": { label: "A", click: ["CMD:hello:greet"] } } };
        storage.savePage("main", "0", page as never);
        storage.savePage("main", "1", { buttons: {} });
        const png = Buffer.from([1, 2, 3]);
        fs.writeFileSync(path.join(storage.iconsDir(), "github.png"), png);
        device.profiles = [
            deviceProfile("main", [
                { id: 0, hash: pageHash("main", "0", page) },
                { id: 1, hash: 123 },
            ]),
        ];
        device.images = [
            { filename: "github.png", hash: crc32Upload(new Uint8Array(png)) },
            { filename: "stale.png", hash: 5 },
        ];

        const scan = vi.spyOn(storage, "scanLibrary");
        const loadArtifact = vi.spyOn(storage, "loadPageArtifact");
        const snapshot = service({ pluginCommands: () => ["hello:greet"] });

        const result = await snapshot.snapshot();

        expect(device.calls).toEqual({ info: 1, profiles: 1, images: 1 });
        expect(device.activeCalls).toBe(1);
        expect(scan).toHaveBeenCalledTimes(1);
        expect(loadArtifact).toHaveBeenCalledTimes(2);
        expect(result.info).toEqual(info());
        expect(result.active).toEqual({ profile: "Default", page: "0" });
        expect(typeof result.planId).toBe("string");
        expect(result.planId).not.toBe("");
        expect(result.plan).toEqual({
            profilesToCreate: [],
            profileRenames: [],
            profileRenameFallback: null,
            pagesToUpload: [{ profile: "main", id: "1" }],
            iconsToUpload: [],
            pagesToDelete: [],
            iconsToDelete: [{ name: "stale" }],
            profilesToDelete: [],
            missingIcons: [],
            missingPluginCommands: [],
            setActiveProfile: null,
        });
        expect(result.planError).toBeNull();
        const bundle = snapshot.planFor(result.planId!);
        expect(bundle).not.toBeNull();
        expect(bundle?.plan).toBe(result.plan);
        expect(bundle?.sources.page({ profile: "main", id: "1" })).not.toBeNull();
        expect("pageArtifacts" in result).toBe(false);
        expect("iconFiles" in result).toBe(false);
        expect(JSON.stringify(result)).not.toContain("pageArtifacts");
        expect(result.inventory.find((row) => row.key === "page:main:0")?.state).toBe("in-sync");
        expect(result.inventory.find((row) => row.key === "page:main:1")?.state).toBe(
            "out-of-sync",
        );
        // Building the plan caused no further device reads or library scans.
        expect(device.calls).toEqual({ info: 1, profiles: 1, images: 1 });
        expect(device.activeCalls).toBe(1);
        expect(scan).toHaveBeenCalledTimes(1);
    });

    it("carries local page names into the inventory without changing the plan or CRCs", async () => {
        storage.createProfile("main");
        const unnamed = { buttons: {} };
        const named = { name: "Focus", buttons: {} };
        storage.savePage("main", "0", unnamed);
        storage.savePage("main", "1", named);
        const namedHash = pageHash("main", "1", named);
        const unnamedHash = pageHash("main", "0", unnamed);
        device.profiles = [
            deviceProfile("main", [
                { id: 0, hash: unnamedHash },
                { id: 1, hash: namedHash },
            ]),
        ];

        const result = await service().snapshot();

        expect(result.plan?.pagesToUpload).toEqual([]);
        expect(result.inventory.find((row) => row.key === "page:main:0")).toMatchObject({
            name: "Page 1",
            state: "in-sync",
        });
        expect(result.inventory.find((row) => row.key === "page:main:1")).toMatchObject({
            name: "Focus",
            state: "in-sync",
        });
        expect(result.library.profiles[0]?.pages.find((page) => page.id === "1")).toMatchObject({
            name: "Focus",
            hash: namedHash,
        });
    });

    it("plans a renamed page for upload once its artifact CRC differs from the deck", async () => {
        storage.createProfile("main");
        const unnamed = { buttons: { "0": { label: "Home", click: [] } } };
        storage.savePage("main", "0", unnamed as never);
        const oldHash = pageHash("main", "0", unnamed);
        device.profiles = [deviceProfile("main", [{ id: 0, hash: oldHash }])];
        const before = await service().snapshot();
        expect(before.plan?.pagesToUpload).toEqual([]);
        expect(before.inventory.find((row) => row.key === "page:main:0")?.state).toBe("in-sync");

        const named = { name: "Focus", ...unnamed };
        storage.savePage("main", "0", named as never);
        const namedHash = pageHash("main", "0", named);
        expect(namedHash).not.toBe(oldHash);

        const after = await service().snapshot();
        expect(after.plan?.pagesToUpload).toEqual([{ profile: "main", id: "0" }]);
        expect(after.inventory.find((row) => row.key === "page:main:0")).toMatchObject({
            name: "Focus",
            state: "out-of-sync",
        });
    });

    it("discards and logs invalid deck entries one by one while keeping valid ones", async () => {
        storage.createProfile("main");
        storage.savePage("main", "0", { buttons: {} });
        device.profiles = [
            deviceProfile("../bad", [{ id: 0, hash: 1 }]),
            {
                name: "main",
                pages: [
                    { id: 999, filename: "999.json", hash: 2 },
                    { id: 0, filename: "0.json", hash: pageHash("main", "0", { buttons: {} }) },
                ],
            },
        ];
        device.images = [
            { filename: "", hash: 3 },
            { filename: "good.png", hash: 4 },
        ];

        const result = await service().snapshot();

        expect(result.device.profiles).toEqual([
            { name: "main", pages: [{ id: "0", hash: pageHash("main", "0", { buttons: {} }) }] },
        ]);
        expect(result.device.icons).toEqual([{ name: "good", hash: 4 }]);
        expect(result.plan).not.toBeNull();
        expect(result.planError).toBeNull();
        expect(vi.mocked(log.warn)).toHaveBeenCalledWith(
            expect.stringContaining('invalid deck profile "../bad"'),
        );
        expect(vi.mocked(log.warn)).toHaveBeenCalledWith(
            expect.stringContaining('invalid page of deck profile "main"'),
        );
        expect(vi.mocked(log.warn)).toHaveBeenCalledWith(
            expect.stringContaining("invalid deck icon"),
        );
    });

    it("fails the plan closed on an unreadable local page while keeping the inventory", async () => {
        storage.createProfile("main");
        fs.writeFileSync(path.join(dataDir, "profiles", "main", "0.json"), "{not json");
        device.profiles = [deviceProfile("main", [{ id: 0, hash: 77 }])];

        const result = await service().snapshot();

        expect(result.plan).toBeNull();
        expect(result.planId).toBeNull();
        expect(result.planError).toContain("Page main/0.json could not be read");
        expect(result.inventory.find((row) => row.key === "page:main:0")).toMatchObject({
            localHash: null,
            deviceHash: "77",
            state: "device-only",
        });
        expect(result.info).toEqual(info());
        expect(result.library.profiles.map((profile) => profile.name)).toEqual(["main"]);
    });

    it.each([
        {
            name: "sync",
            hold: (lock: DeviceLock) => lock.beginSync(),
            release: (lock: DeviceLock) => lock.endSync(),
        },
        {
            name: "update",
            hold: (lock: DeviceLock) => lock.beginUpdate(),
            release: (lock: DeviceLock) => lock.endUpdate(),
        },
    ])("rejects with DEVICE_BUSY while $name owns the deck", async ({ hold, release }) => {
        const lock = new DeviceLock();
        expect(hold(lock)).toBe(true);
        const scan = vi.spyOn(storage, "scanLibrary");

        await expect(service({ lock }).snapshot()).rejects.toMatchObject({
            code: "DEVICE_BUSY",
        });
        expect(device.calls).toEqual({ info: 0, profiles: 0, images: 0 });
        expect(device.activeCalls).toBe(0);
        expect(scan).not.toHaveBeenCalled();

        release(lock);
        await expect(service({ lock }).snapshot()).resolves.toMatchObject({ info: info() });
    });

    it("rejects and keeps the last good read when the lock is taken during the read", async () => {
        const lock = new DeviceLock();
        const snapshot = service({ lock });
        device.info = info("1.0.0");
        await snapshot.snapshot();

        device.info = info("2.0.0");
        const original = device.getDeviceInfo.bind(device);
        device.getDeviceInfo = async () => {
            const result = await original();
            expect(lock.beginSync()).toBe(true);
            return result;
        };

        await expect(snapshot.snapshot()).rejects.toMatchObject({
            code: "DEVICE_BUSY",
            holder: "sync",
        });

        lock.endSync();
        connected = false;
        const offline = await snapshot.snapshot();
        expect(offline.info).toEqual(info("1.0.0"));
    });

    it("keeps the last good deck read when a later snapshot fails", async () => {
        const snapshot = service();
        device.info = info("1.0.0");
        await snapshot.snapshot();

        device.info = info("2.0.0");
        device.failOn = "profiles";
        await expect(snapshot.snapshot()).rejects.toThrow(/boom:profiles/);

        connected = false;
        const offline = await snapshot.snapshot();
        expect(offline.info).toEqual(info("1.0.0"));
        expect(offline.plan).toBeNull();
        expect(offline.planId).toBeNull();
        expect(offline.planError).toBeTruthy();
    });

    it("keeps the last good deck read when the library scan fails overall", async () => {
        storage.createProfile("main");
        const snapshot = service();
        await snapshot.snapshot();

        const scan = vi.spyOn(storage, "scanLibrary").mockImplementationOnce(() => {
            throw new Error("EACCES");
        });
        await expect(snapshot.snapshot()).rejects.toThrow(/EACCES/);

        connected = false;
        const offline = await snapshot.snapshot();
        expect(offline.info).toEqual(info());
        expect(scan).toHaveBeenCalledTimes(2);
    });

    it("returns an empty view offline until one deck read succeeded in this process", async () => {
        connected = false;
        const scan = vi.spyOn(storage, "scanLibrary");
        const snapshot = service();

        const first = await snapshot.snapshot();
        expect(scan).toHaveBeenCalledTimes(1);
        expect(first).toMatchObject({
            info: null,
            inventory: [],
            plan: null,
            planId: null,
            device: { profiles: [], icons: [] },
        });
        expect(first.planError).toBeTruthy();

        connected = true;
        device.profiles = [deviceProfile("main", [{ id: 0, hash: 1 }])];
        await snapshot.snapshot();
        connected = false;
        const offline = await snapshot.snapshot();

        expect(offline.info).toEqual(info());
        expect(offline.inventory.find((row) => row.key === "profile:main")?.state).toBe(
            "device-only",
        );
        expect(offline.plan).toBeNull();
        expect(offline.planId).toBeNull();
        // A new process starts with no remembered deck read.
        const fresh = service();
        const second = await fresh.snapshot();
        expect(second.info).toBeNull();
        expect(second.inventory).toEqual([]);
    });

    it("rebuilds rows against the remembered deck read on an offline refresh", async () => {
        storage.createProfile("main");
        const snapshot = service();
        await snapshot.snapshot();

        storage.savePage("main", "2", { buttons: {} });
        connected = false;
        const offline = await snapshot.snapshot();

        expect(offline.device.profiles).toEqual([]);
        expect(offline.inventory.find((row) => row.key === "profile:main")?.state).toBe(
            "local-only",
        );
        expect(offline.inventory.find((row) => row.key === "page:main:2")?.state).toBe(
            "local-only",
        );
        expect(offline.plan).toBeNull();
    });
    it("keeps recent connected plans across a late offline answer and expires older ones", async () => {
        const snapshot = service();
        device.profiles = [];
        const live = await snapshot.snapshot();
        expect(live.planId).not.toBeNull();

        connected = false;
        const offline = await snapshot.snapshot();
        expect(offline.planId).toBeNull();
        expect(snapshot.planFor(live.planId!)).not.toBeNull();

        connected = true;
        const planIds = [live.planId!];
        for (let i = 0; i < 4; i++) {
            const next = await snapshot.snapshot();
            expect(next.planId).not.toBeNull();
            planIds.push(next.planId!);
        }
        // Five connected plans were built; the oldest is outside the four-plan window.
        expect(snapshot.planFor(planIds[0]!)).toBeNull();
        for (const planId of planIds.slice(1)) {
            expect(snapshot.planFor(planId)).not.toBeNull();
        }
    });

    it("drops a plan bundle when the execution completes", async () => {
        const snapshot = service();
        const result = await snapshot.snapshot();
        expect(result.planId).not.toBeNull();

        snapshot.completePlan(result.planId!);

        expect(snapshot.planFor(result.planId!)).toBeNull();
    });

    it("invalidates earlier plans when a connected snapshot fails closed", async () => {
        const snapshot = service();
        const first = await snapshot.snapshot();
        expect(first.planId).not.toBeNull();

        storage.createProfile("main");
        fs.writeFileSync(path.join(dataDir, "profiles", "main", "0.json"), "{not json");
        const failed = await snapshot.snapshot();

        expect(failed.plan).toBeNull();
        expect(failed.planId).toBeNull();
        expect(snapshot.planFor(first.planId!)).toBeNull();
    });

    it("keeps the active state additive to the snapshot and never changes the plan", async () => {
        storage.createProfile("main");
        device.profiles = [deviceProfile("main", [{ id: 0, hash: 1 }])];
        device.activeState = { profile: "Default", page: null };

        const result = await service().snapshot();

        expect(result.active).toEqual({ profile: "Default", page: null });
        expect(result.plan).not.toBeNull();
        expect(result.planError).toBeNull();
        expect(result.planId).not.toBeNull();
    });

    it("keeps the snapshot and plan when the active-state read fails", async () => {
        storage.createProfile("main");
        device.profiles = [deviceProfile("main", [{ id: 0, hash: 1 }])];
        device.failOn = "active";

        const result = await service().snapshot();

        expect(result.active).toBeNull();
        expect(result.info).toEqual(info());
        expect(result.device.profiles).toHaveLength(1);
        expect(result.inventory).toHaveLength(2);
        expect(result.plan).not.toBeNull();
        expect(result.planError).toBeNull();
        expect(result.planId).not.toBeNull();
        expect(vi.mocked(log.warn)).toHaveBeenCalledWith(
            expect.stringContaining("active state unavailable"),
        );
    });

    it("treats an absent active-state read as unknown", async () => {
        const snapshot = service();
        device.getActiveState = undefined as never;

        const result = await snapshot.snapshot();

        expect(result.active).toBeNull();
        expect(result.plan).not.toBeNull();
    });

    it("treats an unsupported active-state command as unknown without failing the snapshot", async () => {
        const snapshot = service();
        device.getActiveState = vi.fn(async () => {
            throw new UsbError(
                "GET_ACTIVE_STATE failed: unknown command",
                "ERR_UNKNOWN_COMMAND",
                ErrorCode.UnknownCommand,
            );
        });

        const result = await snapshot.snapshot();

        expect(result.active).toBeNull();
        expect(result.plan).not.toBeNull();
        expect(result.planError).toBeNull();
        expect(device.calls.info).toBe(1);
        expect(device.calls.profiles).toBe(1);
        expect(device.calls.images).toBe(1);
        expect(vi.mocked(log.warn)).toHaveBeenCalledWith(
            expect.stringContaining("active state unavailable"),
        );
    });

    it("returns active state null on an offline snapshot", async () => {
        const snapshot = service();
        device.activeState = { profile: "Default", page: "3" };
        const live = await snapshot.snapshot();
        expect(live.active).toEqual({ profile: "Default", page: "3" });

        connected = false;
        const offline = await snapshot.snapshot();
        expect(offline.active).toBeNull();
        expect(offline.plan).toBeNull();
    });

    it("logs a skipped legacy icon from the pure planner decision", async () => {
        storage.createProfile("main");
        fs.writeFileSync(path.join(storage.iconsDir(), "v1.2.png"), Buffer.from([1]));
        device.images = [];

        const result = await service().snapshot();

        expect(result.plan?.iconsToUpload).toEqual([]);
        expect(vi.mocked(log.warn)).toHaveBeenCalledWith(
            expect.stringContaining('icon "v1.2" cannot be created on the deck'),
        );
    });
});
