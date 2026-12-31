import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { channels } from "@shared/ipc";
import { idleFirmwareState } from "@shared/firmware";
import { crc32Upload } from "@shared/crc32";
import { createPageArtifact, type PageArtifact } from "@shared/artifact";
import { DeckSnapshotService } from "../services/DeckSnapshotService";
import { DeckService } from "../services/DeckService";
import { DeleteService } from "../services/DeleteService";
import { DeviceLock, deviceBusyMessage } from "../services/DeviceLock";
import { ImagePipelineService } from "../services/ImagePipelineService";
import { SettingsService } from "../services/SettingsService";
import { FirmwareSessionController } from "../services/firmware/FirmwareSession";
import { StorageService } from "../services/StorageService";
import { SyncExecutor } from "../services/SyncExecutor";
import { registerIpcHandlers } from "./register";

const mocks = vi.hoisted(() => ({
    handlers: new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>(),
}));

vi.mock("electron", () => ({
    app: { getVersion: () => "0.0.0" },
    BrowserWindow: { getAllWindows: () => [] },
    dialog: { showOpenDialog: vi.fn() },
    ipcMain: {
        handle: (
            channel: string,
            handler: (event: unknown, payload: unknown) => Promise<unknown>,
        ) => {
            mocks.handlers.set(channel, handler);
        },
    },
    shell: { openPath: vi.fn() },
}));

vi.mock("electron-log/main", () => ({
    default: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
}));

async function invoke(channel: string, payload: unknown): Promise<unknown> {
    const handler = mocks.handlers.get(channel);
    if (handler === undefined) {
        throw new Error(`No handler registered for ${channel}`);
    }
    return handler(undefined, payload);
}

describe("IPC deck ownership guards", () => {
    let dataDir = "";
    let storage: StorageService;
    let lock: DeviceLock;
    let device: {
        getDeviceInfo: ReturnType<typeof vi.fn>;
        listProfiles: ReturnType<typeof vi.fn>;
        listImages: ReturnType<typeof vi.fn>;
        createProfile: ReturnType<typeof vi.fn>;
        renameProfile: ReturnType<typeof vi.fn>;
        setActiveProfile: ReturnType<typeof vi.fn>;
        setActivePage: ReturnType<typeof vi.fn>;
        uploadPage: ReturnType<typeof vi.fn>;
        uploadIcon: ReturnType<typeof vi.fn>;
        deletePage: ReturnType<typeof vi.fn>;
        deleteIcon: ReturnType<typeof vi.fn>;
        deleteProfile: ReturnType<typeof vi.fn>;
    };
    let firmware: FirmwareSessionController;
    let usb: {
        connected: boolean;
        onEvent: () => () => void;
        connectWithScanning: ReturnType<typeof vi.fn>;
        disconnect: ReturnType<typeof vi.fn>;
    };

    beforeEach(() => {
        mocks.handlers.clear();
        dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lucyddeck-ipc-test-"));
        storage = new StorageService({ dataDir });
        storage.ensureLayout();
        storage.createProfile("main");
        fs.writeFileSync(path.join(storage.iconsDir(), "github.png"), "png");
        lock = new DeviceLock();
        device = {
            getDeviceInfo: vi.fn(async () => ({
                firmwareVersion: "1.0.0",
                protocolVersion: "1",
                board: "esp32-s3",
                freeSpaceKb: 1024,
            })),
            listProfiles: vi.fn(async () => []),
            listImages: vi.fn(async () => []),
            createProfile: vi.fn(async () => undefined),
            renameProfile: vi.fn(async () => undefined),
            setActiveProfile: vi.fn(async () => undefined),
            setActivePage: vi.fn(async () => undefined),
            uploadPage: vi.fn(async () => undefined),
            uploadIcon: vi.fn(async () => undefined),
            deletePage: vi.fn(async () => "deleted"),
            deleteIcon: vi.fn(async () => "deleted"),
            deleteProfile: vi.fn(async () => "deleted"),
        };
        usb = {
            connected: true,
            onEvent: () => () => undefined,
            connectWithScanning: vi.fn(async () => undefined),
            disconnect: vi.fn(async () => undefined),
        };

        const sync = new SyncExecutor(
            device as never,
            { onEvent: () => () => undefined },
            { lock },
        );
        const snapshot = new DeckSnapshotService({
            storage,
            device: device as never,
            isConnected: () => usb.connected,
            lock,
        });
        firmware = new FirmwareSessionController({
            usb: { resumeScanning: vi.fn(), connected: true } as never,
            device: {} as never,
            flasher: {} as never,
            locator: {} as never,
            releaseSource: {} as never,
            pickImage: async () => null,
            lock,
        });
        const deletes = new DeleteService({
            storage,
            device: device as never,
            lock,
            isConnected: () => usb.connected,
        });
        const imagePipeline = new ImagePipelineService(storage);
        const deck = new DeckService({
            storage,
            icons: imagePipeline,
            usb: usb as never,
            device: device as never,
            snapshot,
            sync,
            lock,
        });
        const settings = new SettingsService({
            storage,
            version: () => "0.0.0",
            openPath: async () => "",
            autostart: { setEnabled: vi.fn() },
            trayAvailable: () => true,
        });

        registerIpcHandlers({
            storage,
            imagePipeline,
            deck,
            settings,
            firmware,
            deletes,
            plugins: { onEvent: () => () => undefined } as never,
            commands: {} as never,
        });
    });

    afterEach(() => {
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it("refuses deck writes and a sync while an update owns the deck", async () => {
        const snapshot = await invoke(channels.deck.snapshot, undefined);
        const planId = (snapshot as { ok: true; data: { planId: string } }).data.planId;
        lock.beginUpdate();

        const write = await invoke(channels.usb.setActiveProfile, { name: "main" });
        expect(write).toMatchObject({ ok: false, code: "DEVICE_BUSY" });
        expect(device.setActiveProfile).not.toHaveBeenCalled();

        const sync = await invoke(channels.sync.execute, { planId });
        expect(sync).toMatchObject({ ok: false, code: "DEVICE_BUSY" });

        lock.endUpdate();
        const allowed = await invoke(channels.usb.setActiveProfile, { name: "main" });
        expect(allowed).toEqual({ ok: true, data: undefined });
        expect(device.setActiveProfile).toHaveBeenCalledWith("main");
    });

    it("maps the six firmware channels to the session's five methods", async () => {
        const state = { ...idleFirmwareState(), installedVersion: "1.0.0" };
        const stateSpy = vi.spyOn(firmware, "state").mockResolvedValue(state);
        const checkSpy = vi.spyOn(firmware, "check").mockResolvedValue(state);
        const startSpy = vi.spyOn(firmware, "start").mockResolvedValue(state);
        const retrySpy = vi.spyOn(firmware, "retry").mockResolvedValue(state);
        const cancelSpy = vi.spyOn(firmware, "cancel").mockResolvedValue(state);

        await expect(invoke(channels.firmware.getState, undefined)).resolves.toEqual({
            ok: true,
            data: state,
        });
        await expect(invoke(channels.firmware.check, { silent: true })).resolves.toEqual({
            ok: true,
            data: state,
        });
        await expect(invoke(channels.firmware.update, undefined)).resolves.toEqual({
            ok: true,
            data: state,
        });
        await expect(
            invoke(channels.firmware.flashLocal, { path: "/tmp/fw.bin" }),
        ).resolves.toEqual({ ok: true, data: state });
        await expect(
            invoke(channels.firmware.flashLocal, { kind: "release", path: "/tmp/fw.bin" }),
        ).resolves.toEqual({ ok: true, data: state });
        await expect(invoke(channels.firmware.retry, undefined)).resolves.toEqual({
            ok: true,
            data: state,
        });
        await expect(invoke(channels.firmware.cancel, undefined)).resolves.toEqual({
            ok: true,
            data: state,
        });

        expect(stateSpy).toHaveBeenCalledTimes(1);
        expect(checkSpy).toHaveBeenCalledWith({ silent: true });
        expect(startSpy).toHaveBeenNthCalledWith(1, { kind: "release" });
        expect(startSpy).toHaveBeenNthCalledWith(2, { kind: "local", path: "/tmp/fw.bin" });
        expect(startSpy).toHaveBeenNthCalledWith(3, { kind: "local", path: "/tmp/fw.bin" });
        expect(retrySpy).toHaveBeenCalledTimes(1);
        expect(cancelSpy).toHaveBeenCalledTimes(1);
    });

    it("refuses an update while a sync owns the deck", async () => {
        lock.beginSync();

        const update = await invoke(channels.firmware.update, undefined);

        expect(update).toMatchObject({
            ok: true,
            data: {
                phase: "error",
                error: { code: "FIRMWARE_BUSY" },
            },
        });
        const data = (update as { data: { error: { message: string } } }).data;
        expect(data.error.message).toContain("sync");
        expect(lock.syncing).toBe(true);

        lock.endSync();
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
    ];

    interface DeckWrite {
        name: string;
        channel: string;
        payload: unknown;
        method:
            | "createProfile"
            | "renameProfile"
            | "setActiveProfile"
            | "setActivePage"
            | "uploadPage"
            | "uploadIcon"
            | "deletePage"
            | "deleteIcon";
    }

    /** Every mutating channel except the three delete owners. */
    const deckWrites: DeckWrite[] = [
        {
            name: "profile create",
            channel: channels.usb.createProfile,
            payload: { name: "second" },
            method: "createProfile",
        },
        {
            name: "profile rename",
            channel: channels.usb.renameProfile,
            payload: { oldName: "main", newName: "renamed" },
            method: "renameProfile",
        },
        {
            name: "profile activation",
            channel: channels.usb.setActiveProfile,
            payload: { name: "main" },
            method: "setActiveProfile",
        },
        {
            name: "active-page switch",
            channel: channels.usb.setActivePage,
            payload: { id: "0" },
            method: "setActivePage",
        },
        {
            name: "page upload",
            channel: channels.usb.uploadPage,
            payload: { profile: "main", id: "0" },
            method: "uploadPage",
        },
        {
            name: "icon upload",
            channel: channels.usb.uploadIcon,
            payload: { name: "github" },
            method: "uploadIcon",
        },
        {
            name: "device page delete",
            channel: channels.usb.deleteFile,
            payload: { kind: "page", profile: "main", id: "0" },
            method: "deletePage",
        },
        {
            name: "device icon delete",
            channel: channels.usb.deleteFile,
            payload: { kind: "icon", name: "github" },
            method: "deleteIcon",
        },
    ];

    const deckWriteCases = holders.flatMap((holder) =>
        deckWrites.map((write) => ({
            ...write,
            holderName: holder.name,
            activity: holder.activity,
            hold: holder.hold,
            release: holder.release,
        })),
    );

    it.each(deckWriteCases)(
        "refuses $name with DEVICE_BUSY while $holderName owns the deck",
        async ({ activity, channel, payload, method, hold, release }) => {
            expect(hold(lock)).toBe(true);

            const refused = await invoke(channel, payload);

            expect(refused).toMatchObject({ ok: false, code: "DEVICE_BUSY" });
            expect((refused as { error: string }).error).toBe(deviceBusyMessage(activity));
            expect(device[method]).not.toHaveBeenCalled();

            release(lock);
            const allowed = await invoke(channel, payload);
            expect(allowed).toEqual({ ok: true, data: undefined });
            expect(device[method]).toHaveBeenCalled();
            expect(lock.busy).toBe(false);
        },
    );

    it("does not register a separate sync:reconcile channel", () => {
        expect(mocks.handlers.has("sync:reconcile")).toBe(false);
    });

    it("returns one deck snapshot", async () => {
        const result = await invoke(channels.deck.snapshot, undefined);

        expect(result).toMatchObject({
            ok: true,
            data: {
                info: {
                    firmwareVersion: "1.0.0",
                    protocolVersion: "1",
                    board: "esp32-s3",
                    freeSpaceKb: 1024,
                },
                inventory: expect.any(Array),
                plan: expect.any(Object),
                planError: null,
                planId: expect.any(String),
            },
        });
        expect(device.getDeviceInfo).toHaveBeenCalledTimes(1);
        expect(device.listProfiles).toHaveBeenCalledTimes(1);
        expect(device.listImages).toHaveBeenCalledTimes(1);
    });

    it.each(holders)(
        "refuses deck:snapshot with DEVICE_BUSY while $name owns the deck",
        async ({ activity, hold, release }) => {
            expect(hold(lock)).toBe(true);

            const refused = await invoke(channels.deck.snapshot, undefined);

            expect(refused).toEqual({
                ok: false,
                code: "DEVICE_BUSY",
                error: deviceBusyMessage(activity),
            });
            expect(device.getDeviceInfo).not.toHaveBeenCalled();
            expect(device.listProfiles).not.toHaveBeenCalled();
            expect(device.listImages).not.toHaveBeenCalled();

            release(lock);
            const allowed = await invoke(channels.deck.snapshot, undefined);
            expect(allowed).toMatchObject({ ok: true });
            expect(lock.busy).toBe(false);
        },
    );

    it("allows connect and disconnect while a sync owns the deck", async () => {
        expect(lock.beginSync()).toBe(true);

        await expect(invoke(channels.usb.connect, undefined)).resolves.toEqual({
            ok: true,
            data: undefined,
        });
        await expect(invoke(channels.usb.disconnect, undefined)).resolves.toEqual({
            ok: true,
            data: undefined,
        });

        expect(usb.connectWithScanning).toHaveBeenCalledOnce();
        expect(usb.disconnect).toHaveBeenCalledOnce();
        expect(lock.syncing).toBe(true);

        lock.endSync();
    });

    // The connection guard predates the write lock: a connect would grab the
    // port a flash is holding, so it waits for the update to finish.
    it("makes a connection change wait for a firmware update", async () => {
        expect(lock.beginUpdate()).toBe(true);

        const connect = await invoke(channels.usb.connect, undefined);
        const disconnect = await invoke(channels.usb.disconnect, undefined);

        expect(connect).toMatchObject({ ok: false, code: "DEVICE_BUSY" });
        expect(disconnect).toMatchObject({ ok: false, code: "DEVICE_BUSY" });
        expect(usb.connectWithScanning).not.toHaveBeenCalled();
        expect(usb.disconnect).not.toHaveBeenCalled();

        lock.endUpdate();
    });

    it("holds the write lock for the whole device command", async () => {
        let writingDuringCall = false;
        device.uploadPage.mockImplementationOnce(async () => {
            writingDuringCall = lock.writing;
        });

        await invoke(channels.usb.uploadPage, { profile: "main", id: "0" });

        expect(writingDuringCall).toBe(true);
        expect(lock.busy).toBe(false);
    });

    it("uploads the stored page as one page artifact", async () => {
        storage.savePage("main", "0", { buttons: { "0": { label: "Hi", click: [] } } });

        const result = await invoke(channels.usb.uploadPage, { profile: "main", id: "0" });

        expect(result).toEqual({ ok: true, data: undefined });
        const artifact = device.uploadPage.mock.calls[0][0] as PageArtifact;
        expect(artifact.identity.identity).toBe("main/0");
        expect(new TextDecoder().decode(artifact.bytes)).toBe(
            '{"buttons":{"0":{"click":[],"label":"Hi"}}}',
        );
        expect(artifact.crc32).toBe(crc32Upload(artifact.bytes));
    });

    it("refuses an invalid page before it reaches the deck", async () => {
        fs.writeFileSync(path.join(dataDir, "profiles", "main", "0.json"), '{"buttons":{"99":{}}}');

        const result = await invoke(channels.usb.uploadPage, { profile: "main", id: "0" });

        expect(result).toMatchObject({ ok: false });
        expect(device.uploadPage).not.toHaveBeenCalled();
    });

    it("releases the write lock after a failed write so the next write works", async () => {
        device.setActivePage.mockRejectedValueOnce(new Error("USB write failed"));

        const failed = await invoke(channels.usb.setActivePage, { id: "0" });

        expect(failed).toMatchObject({ ok: false, error: "USB write failed" });
        expect(lock.busy).toBe(false);

        const next = await invoke(channels.usb.setActiveProfile, { name: "main" });
        expect(next).toEqual({ ok: true, data: undefined });
        expect(device.setActiveProfile).toHaveBeenCalledWith("main");
        expect(lock.busy).toBe(false);
    });

    it("releases the write lock when a write refuses before it sends anything", async () => {
        const failed = await invoke(channels.usb.uploadIcon, { name: "missing" });

        expect(failed).toMatchObject({ ok: false });
        expect(lock.busy).toBe(false);

        const next = await invoke(channels.usb.setActiveProfile, { name: "main" });
        expect(next).toEqual({ ok: true, data: undefined });
    });

    it("refuses a sync while a direct write owns the deck", async () => {
        const snapshot = await invoke(channels.deck.snapshot, undefined);
        const planId = (snapshot as { ok: true; data: { planId: string } }).data.planId;
        expect(lock.beginWrite()).toBe(true);

        const refused = await invoke(channels.sync.execute, { planId });

        expect(refused).toMatchObject({ ok: false, code: "DEVICE_BUSY" });
        expect((refused as { error: string }).error).toBe(deviceBusyMessage("write"));

        lock.endWrite();
        const allowed = await invoke(channels.sync.execute, { planId });
        expect(allowed).toMatchObject({ ok: true });
        expect(lock.busy).toBe(false);
    });

    it("executes the exact snapshot plan and keeps its source artifacts in main", async () => {
        storage.savePage("main", "0", { buttons: { "0": { label: "Hi", click: [] } } });
        const snapshot = await invoke(channels.deck.snapshot, undefined);
        const data = (
            snapshot as { ok: true; data: { planId: string; plan: { pagesToUpload: unknown[] } } }
        ).data;
        expect(data.plan.pagesToUpload).toEqual([{ profile: "main", id: "0" }]);

        const executed = await invoke(channels.sync.execute, { planId: data.planId });

        expect(executed).toMatchObject({
            ok: true,
            data: { uploadedPages: [{ profile: "main", id: "0" }] },
        });
        expect(device.uploadPage).toHaveBeenCalledTimes(1);
        expect(device.uploadPage.mock.calls[0][0]).toMatchObject({
            identity: { profile: "main", pageId: "0" },
        });
    });

    it("executes with the scanned artifact and icon bytes after the library changes", async () => {
        const page = { buttons: { "0": { label: "Snapshot", click: [] } } };
        storage.savePage("main", "0", page);
        const png = Buffer.from([1, 2, 3]);
        const iconPath = path.join(storage.iconsDir(), "github.png");
        fs.writeFileSync(iconPath, png);
        const expected = createPageArtifact("main", "0", page);
        if (!expected.ok) {
            throw new Error(expected.errors.join("; "));
        }
        const scan = vi.spyOn(storage, "scanLibrary");
        const loadArtifact = vi.spyOn(storage, "loadPageArtifact");

        const snapshot = await invoke(channels.deck.snapshot, undefined);
        const data = (
            snapshot as {
                ok: true;
                data: {
                    planId: string;
                    plan: {
                        pagesToUpload: unknown[];
                        iconsToUpload: unknown[];
                    };
                };
            }
        ).data;
        expect(data.plan.pagesToUpload).toEqual([{ profile: "main", id: "0" }]);
        expect(data.plan.iconsToUpload).toEqual([{ name: "github" }]);
        expect(scan).toHaveBeenCalledTimes(1);
        expect(loadArtifact).toHaveBeenCalledTimes(1);

        storage.savePage("main", "0", {
            buttons: { "0": { label: "Changed after snapshot", click: [] } },
        });
        fs.rmSync(iconPath);

        const executed = await invoke(channels.sync.execute, { planId: data.planId });

        expect(executed).toMatchObject({
            ok: true,
            data: {
                uploadedPages: [{ profile: "main", id: "0" }],
                uploadedIcons: [{ name: "github" }],
            },
        });
        expect(scan).toHaveBeenCalledTimes(1);
        expect(loadArtifact).toHaveBeenCalledTimes(1);
        const uploadedPage = device.uploadPage.mock.calls[0][0] as PageArtifact;
        expect(uploadedPage.bytes).toEqual(expected.artifact.bytes);
        expect(uploadedPage.crc32).toBe(expected.artifact.crc32);
        expect(device.uploadIcon).toHaveBeenCalledTimes(1);
        expect(device.uploadIcon.mock.calls[0][0]).toBe("github");
        expect(Array.from(device.uploadIcon.mock.calls[0][1] as Uint8Array)).toEqual([1, 2, 3]);
    });

    it("keeps a plan after a failed execute and consumes it after success", async () => {
        storage.savePage("main", "0", { buttons: {} });
        const snapshot = await invoke(channels.deck.snapshot, undefined);
        const planId = (snapshot as { ok: true; data: { planId: string } }).data.planId;
        device.createProfile.mockRejectedValueOnce(new Error("boom"));

        const failed = await invoke(channels.sync.execute, { planId });
        expect(failed).toMatchObject({ ok: false, error: "boom" });
        expect(device.createProfile).toHaveBeenCalledTimes(1);

        const retried = await invoke(channels.sync.execute, { planId });
        expect(retried).toMatchObject({ ok: true });
        expect(device.createProfile).toHaveBeenCalledTimes(2);

        const replay = await invoke(channels.sync.execute, { planId });
        expect(replay).toMatchObject({ ok: false, code: "SYNC_PLAN_STALE" });
        expect(device.createProfile).toHaveBeenCalledTimes(2);
    });

    it("refuses a plan evicted by newer snapshots when sync:execute runs", async () => {
        const first = await invoke(channels.deck.snapshot, undefined);
        const firstPlanId = (first as { ok: true; data: { planId: string } }).data.planId;
        for (let i = 0; i < 4; i++) {
            await invoke(channels.deck.snapshot, undefined);
        }

        const result = await invoke(channels.sync.execute, { planId: firstPlanId });

        expect(result).toMatchObject({
            ok: false,
            code: "SYNC_PLAN_STALE",
            error: "This sync plan is out of date. Refresh the deck and review it again.",
        });
        expect(device.createProfile).not.toHaveBeenCalled();
        expect(device.uploadPage).not.toHaveBeenCalled();
    });

    it("refuses a stale plan id without touching the deck", async () => {
        const result = await invoke(channels.sync.execute, { planId: "plan-old" });

        expect(result).toMatchObject({
            ok: false,
            code: "SYNC_PLAN_STALE",
            error: "This sync plan is out of date. Refresh the deck and review it again.",
        });
        expect(device.uploadPage).not.toHaveBeenCalled();
        expect(device.createProfile).not.toHaveBeenCalled();
    });

    it("reports a missing Device → Files file as an error and releases the lock", async () => {
        device.deleteIcon.mockRejectedValueOnce(new Error("File not found"));

        const refused = await invoke(channels.usb.deleteFile, { kind: "icon", name: "gone" });

        expect(refused).toMatchObject({ ok: false, error: "File not found" });
        expect(device.deleteIcon).toHaveBeenCalledWith("gone", { allowMissing: false });
        expect(lock.busy).toBe(false);
    });

    it.each(holders)(
        "refuses a page delete with DEVICE_BUSY while a $name owns the deck",
        async ({ hold, release }) => {
            expect(hold(lock)).toBe(true);

            const refused = await invoke(channels.delete.page, { profile: "main", id: "0" });

            expect(refused).toMatchObject({ ok: false, code: "DEVICE_BUSY" });
            expect(device.deletePage).not.toHaveBeenCalled();

            release(lock);
            const allowed = await invoke(channels.delete.page, { profile: "main", id: "0" });

            expect(allowed).toEqual({
                ok: true,
                data: {
                    deck: { status: "deleted" },
                    library: { status: "deleted" },
                    remaining: "none",
                },
            });
            expect(device.deletePage).toHaveBeenCalledWith("main", "0", { allowMissing: true });
        },
    );

    it.each(holders)(
        "refuses an icon delete with DEVICE_BUSY while a $name owns the deck",
        async ({ hold, release }) => {
            expect(hold(lock)).toBe(true);

            const refused = await invoke(channels.delete.icon, { name: "github" });

            expect(refused).toMatchObject({ ok: false, code: "DEVICE_BUSY" });
            expect(device.deleteIcon).not.toHaveBeenCalled();
            expect(fs.existsSync(path.join(storage.iconsDir(), "github.png"))).toBe(true);

            release(lock);
            const allowed = await invoke(channels.delete.icon, { name: "github" });

            expect(allowed).toEqual({
                ok: true,
                data: {
                    deck: { status: "deleted" },
                    library: { status: "deleted" },
                    remaining: "none",
                },
            });
            expect(device.deleteIcon).toHaveBeenCalledWith("github", { allowMissing: true });
        },
    );

    it.each(holders)(
        "refuses a profile delete with DEVICE_BUSY while a $name owns the deck",
        async ({ hold, release }) => {
            expect(hold(lock)).toBe(true);

            const refused = await invoke(channels.delete.profile, { name: "main" });

            expect(refused).toMatchObject({ ok: false, code: "DEVICE_BUSY" });
            expect(device.deleteProfile).not.toHaveBeenCalled();
            expect(fs.existsSync(path.join(dataDir, "profiles", "main"))).toBe(true);

            release(lock);
            const allowed = await invoke(channels.delete.profile, { name: "main" });

            expect(allowed).toEqual({
                ok: true,
                data: {
                    deck: { status: "deleted" },
                    library: { status: "deleted" },
                    remaining: "none",
                },
            });
            expect(device.deleteProfile).toHaveBeenCalledWith("main", { allowMissing: true });
            expect(fs.existsSync(path.join(dataDir, "profiles", "main"))).toBe(false);
        },
    );

    it("makes a chip connect keep scanning", async () => {
        const result = await invoke(channels.usb.connect, undefined);

        expect(result).toEqual({ ok: true, data: undefined });
        expect(usb.connectWithScanning).toHaveBeenCalledOnce();
    });
});
