import { describe, expect, it, vi } from "vitest";
import { createPageArtifact, type PageArtifact } from "@shared/artifact";
import type { DeckSnapshot } from "@shared/deckSnapshot";
import type { DeckDeleteStatus } from "@shared/delete";
import type { DeviceStatus, UsbDeleteFileRequest } from "@shared/ipc";
import type { DiffPlan, SyncResult } from "@shared/sync";
import type { SyncSources } from "./LibrarySnapshot";
import { DeckService, type DeckServiceOptions } from "./DeckService";
import { DeviceLock, DeviceLockError, deviceBusyMessage } from "./DeviceLock";
import { SyncPlanStaleError } from "./DeckSnapshotService";

vi.mock("electron-log/main", () => ({
    default: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
}));

function artifact(profile = "main", id = "0"): PageArtifact {
    const result = createPageArtifact(profile, id, { buttons: {} });
    if (!result.ok) {
        throw new Error(result.errors.join("; "));
    }
    return result.artifact;
}

function emptyPlan(): DiffPlan {
    return {
        profilesToCreate: [],
        profileRenames: [],
        profileRenameFallback: null,
        pagesToUpload: [],
        iconsToUpload: [],
        pagesToDelete: [],
        iconsToDelete: [],
        profilesToDelete: [],
        missingIcons: [],
        missingPluginCommands: [],
        setActiveProfile: null,
    };
}

function emptySources(): SyncSources {
    return {
        page: () => null,
        icon: () => null,
    };
}

function emptyResult(): SyncResult {
    return {
        createdProfiles: [],
        renamedProfiles: [],
        uploadedPages: [],
        uploadedIcons: [],
        removedPages: [],
        removedIcons: [],
        removedProfiles: [],
        activeProfile: null,
    };
}

function makeService(overrides: Partial<DeckServiceOptions> = {}) {
    const lock = new DeviceLock();
    const status: DeviceStatus = { state: "connected" as DeviceStatus["state"], label: "Deck" };
    const usb = {
        connected: true,
        status: vi.fn(() => status),
        connectWithScanning: vi.fn(async () => undefined),
        disconnect: vi.fn(async () => undefined),
    };
    const device = {
        createProfile: vi.fn(async () => undefined),
        renameProfile: vi.fn(async () => undefined),
        setActiveProfile: vi.fn(async () => undefined),
        setActivePage: vi.fn(async () => undefined),
        uploadPage: vi.fn(async () => undefined),
        uploadIcon: vi.fn(async () => undefined),
        deletePage: vi.fn(async () => "deleted" as DeckDeleteStatus),
        deleteIcon: vi.fn(async () => "deleted" as DeckDeleteStatus),
    };
    const snapshot = {
        snapshot: vi.fn(async () => ({ info: null }) as unknown as DeckSnapshot),
        planFor: vi.fn(),
        completePlan: vi.fn(),
    };
    const sync = { execute: vi.fn(async () => emptyResult()) };
    const storage = { loadPageArtifact: vi.fn(() => artifact()) };
    const icons = { iconBytes: vi.fn((): Uint8Array | null => Uint8Array.from([1, 2, 3])) };
    const service = new DeckService({
        storage,
        icons,
        usb,
        device,
        snapshot,
        sync,
        lock,
        ...overrides,
    });
    return { service, lock, usb, device, snapshot, sync, storage, icons, status };
}

describe("DeckService connection use cases", () => {
    it("returns the USB status", () => {
        const { service, status } = makeService();
        expect(service.status()).toEqual(status);
    });

    it("connects and disconnects through the USB service when no update owns the deck", async () => {
        const { service, usb } = makeService();
        await service.connect();
        await service.disconnect();
        expect(usb.connectWithScanning).toHaveBeenCalledOnce();
        expect(usb.disconnect).toHaveBeenCalledOnce();
    });

    it("keeps connect and disconnect outside the write guard while a sync runs", async () => {
        const { service, lock, usb } = makeService();
        expect(lock.beginSync()).toBe(true);
        await service.connect();
        await service.disconnect();
        expect(usb.connectWithScanning).toHaveBeenCalledOnce();
        expect(usb.disconnect).toHaveBeenCalledOnce();
        lock.endSync();
    });

    it("makes a connection change wait for a firmware update", async () => {
        const { service, lock, usb } = makeService();
        expect(lock.beginUpdate()).toBe(true);
        await expect(service.connect()).rejects.toMatchObject({ code: "DEVICE_BUSY" });
        await expect(service.disconnect()).rejects.toMatchObject({ code: "DEVICE_BUSY" });
        expect(usb.connectWithScanning).not.toHaveBeenCalled();
        expect(usb.disconnect).not.toHaveBeenCalled();
        lock.endUpdate();
    });
});

describe("DeckService direct writes", () => {
    const writes: Array<{
        name: string;
        method: keyof ReturnType<typeof makeService>["device"];
        run: (service: DeckService) => Promise<void>;
        expected: unknown[];
    }> = [
        {
            name: "profile create",
            method: "createProfile",
            run: (service) => service.createProfile("Gaming"),
            expected: ["Gaming"],
        },
        {
            name: "profile rename",
            method: "renameProfile",
            run: (service) => service.renameProfile("Gaming", "Retro"),
            expected: ["Gaming", "Retro"],
        },
        {
            name: "profile activation",
            method: "setActiveProfile",
            run: (service) => service.setActiveProfile("Gaming"),
            expected: ["Gaming"],
        },
        {
            name: "active-page switch",
            method: "setActivePage",
            run: (service) => service.setActivePage("3"),
            expected: ["3"],
        },
        {
            name: "page upload",
            method: "uploadPage",
            run: (service) => service.uploadPage("main", "0"),
            expected: [artifact()],
        },
        {
            name: "icon upload",
            method: "uploadIcon",
            run: (service) => service.uploadIcon("github.png"),
            expected: ["github", Uint8Array.from([1, 2, 3])],
        },
        {
            name: "device page delete",
            method: "deletePage",
            run: (service) => service.deleteFile({ kind: "page", profile: "main", id: "0" }),
            expected: ["main", "0", { allowMissing: false }],
        },
        {
            name: "device icon delete",
            method: "deleteIcon",
            run: (service) => service.deleteFile({ kind: "icon", name: "github" }),
            expected: ["github", { allowMissing: false }],
        },
    ];

    it.each(writes)("runs $name under the write lock and releases it", async (write) => {
        const { service, lock, device } = makeService();
        let writingDuringCall = false;
        const fallback = async () => undefined;
        vi.mocked(device[write.method] as unknown as (...args: unknown[]) => Promise<void>) //
            .mockImplementationOnce(async (...args: unknown[]) => {
                void args;
                writingDuringCall = lock.writing;
                return fallback();
            });

        await write.run(service);

        expect(writingDuringCall).toBe(true);
        expect(lock.busy).toBe(false);
        expect(device[write.method]).toHaveBeenCalledWith(...write.expected);
    });

    const holders = [
        {
            name: "sync",
            activity: "sync" as const,
            hold: (lock: DeviceLock) => lock.beginSync(),
            release: (lock: DeviceLock) => lock.endSync(),
        },
        {
            name: "update",
            activity: "update" as const,
            hold: (lock: DeviceLock) => lock.beginUpdate(),
            release: (lock: DeviceLock) => lock.endUpdate(),
        },
        {
            name: "write",
            activity: "write" as const,
            hold: (lock: DeviceLock) => lock.beginWrite(),
            release: (lock: DeviceLock) => lock.endWrite(),
        },
    ];

    it.each(holders.flatMap((holder) => writes.map((write) => ({ ...write, holder }))))(
        "refuses $name with DEVICE_BUSY while $holder.name owns the deck",
        async ({ holder, method, run }) => {
            const { service, lock, device } = makeService();
            expect(holder.hold(lock)).toBe(true);

            await expect(run(service)).rejects.toMatchObject({
                code: "DEVICE_BUSY",
                message: deviceBusyMessage(holder.activity),
            });
            expect(device[method]).not.toHaveBeenCalled();

            holder.release(lock);
            await run(service);
            expect(device[method]).toHaveBeenCalledOnce();
        },
    );

    it("releases the lock after a failed write", async () => {
        const { service, lock, device } = makeService();
        device.setActivePage.mockRejectedValueOnce(new Error("USB write failed"));

        await expect(service.setActivePage("3")).rejects.toThrow("USB write failed");
        expect(lock.busy).toBe(false);
        await service.setActiveProfile("main");
        expect(device.setActiveProfile).toHaveBeenCalledWith("main");
        expect(lock.busy).toBe(false);
    });

    it("releases the lock when an upload refuses before it sends anything", async () => {
        const { service, lock, device, icons } = makeService();
        icons.iconBytes.mockReturnValueOnce(null);

        await expect(service.uploadIcon("missing")).rejects.toThrow('Icon not found: "missing"');
        expect(device.uploadIcon).not.toHaveBeenCalled();
        expect(lock.busy).toBe(false);
    });

    it("refuses an invalid page artifact before it reaches the deck", async () => {
        const { service, lock, device, storage } = makeService();
        storage.loadPageArtifact.mockImplementationOnce(() => {
            throw new Error("Page main/0.json is invalid: bad");
        });

        await expect(service.uploadPage("main", "0")).rejects.toThrow("is invalid");
        expect(device.uploadPage).not.toHaveBeenCalled();
        expect(lock.busy).toBe(false);
    });

    it("refuses a device-file delete while disconnected", async () => {
        const { service, usb, device, lock } = makeService();
        usb.connected = false;
        const request: UsbDeleteFileRequest = { kind: "icon", name: "github" };

        await expect(service.deleteFile(request)).rejects.toThrow("Device is not connected");
        expect(device.deleteIcon).not.toHaveBeenCalled();
        expect(lock.busy).toBe(false);
    });

    it("passes allowMissing through to the device delete", async () => {
        const { service, device } = makeService();
        await service.deleteFile({
            kind: "page",
            profile: "main",
            id: "0",
            allowMissing: true,
        });
        expect(device.deletePage).toHaveBeenCalledWith("main", "0", { allowMissing: true });
    });
});

describe("DeckService snapshot and sync use cases", () => {
    it("delegates snapshot to the snapshot service", async () => {
        const { service, snapshot } = makeService();
        await service.snapshot();
        expect(snapshot.snapshot).toHaveBeenCalledOnce();
    });

    it("executes the reviewed plan bundle and consumes it after success", async () => {
        const { service, snapshot, sync } = makeService();
        const plan = emptyPlan();
        const sources = emptySources();
        const result = emptyResult();
        snapshot.planFor.mockReturnValue({ planId: "plan-1", plan, sources });
        sync.execute.mockResolvedValueOnce(result);

        await expect(service.executeSync("plan-1")).resolves.toBe(result);

        expect(snapshot.planFor).toHaveBeenCalledWith("plan-1");
        expect(sync.execute).toHaveBeenCalledWith(plan, sources);
        expect(snapshot.completePlan).toHaveBeenCalledWith("plan-1");
    });

    it("keeps the plan after a failed execution and refuses an unknown plan", async () => {
        const { service, snapshot, sync } = makeService();
        const bundle = { planId: "plan-1", plan: emptyPlan(), sources: emptySources() };
        snapshot.planFor.mockReturnValueOnce(bundle);
        sync.execute.mockRejectedValueOnce(new Error("boom"));

        await expect(service.executeSync("plan-1")).rejects.toThrow("boom");
        expect(snapshot.completePlan).not.toHaveBeenCalled();

        snapshot.planFor.mockReturnValueOnce(null);
        await expect(service.executeSync("plan-old")).rejects.toBeInstanceOf(SyncPlanStaleError);
        expect(sync.execute).toHaveBeenCalledTimes(1);
    });

    it("propagates a busy deck refusal from the sync executor", async () => {
        const { service, snapshot, sync } = makeService();
        snapshot.planFor.mockReturnValue({
            planId: "plan-1",
            plan: emptyPlan(),
            sources: emptySources(),
        });
        sync.execute.mockRejectedValueOnce(new DeviceLockError("sync"));

        await expect(service.executeSync("plan-1")).rejects.toMatchObject({
            code: "DEVICE_BUSY",
            holder: "sync",
        });
        expect(snapshot.completePlan).not.toHaveBeenCalled();
    });
});
