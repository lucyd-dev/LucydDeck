import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPageArtifact, type PageArtifact } from "@shared/artifact";
import type { SyncProgressPayload, TransferProgressEvent } from "@shared/ipc";
import { type DiffPlan, emptyDiffPlan } from "@shared/sync";
import { DeviceLock, DeviceLockError } from "./DeviceLock";
import type { SyncSources } from "./LibrarySnapshot";
import { SyncExecutor } from "./SyncExecutor";
import type { SyncDeviceClient, SyncTransferClient } from "./SyncExecutor";

vi.mock("electron-log/main", () => ({
    default: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
}));

function artifact(profile = "main", id = "0"): PageArtifact {
    const result = createPageArtifact(profile, id, {
        buttons: { "0": { label: "A", click: [] } },
    });
    if (!result.ok) {
        throw new Error(result.errors.join("; "));
    }
    return result.artifact;
}

class MockDevice implements SyncDeviceClient {
    calls: string[] = [];
    failOn: string | null = null;
    pageUploads: PageArtifact[] = [];
    iconUploads: Array<{
        name: string;
        bytes: Uint8Array;
        options?: { allowLegacyName?: boolean };
    }> = [];
    deleteCalls: Array<{
        kind: "page" | "icon";
        target: string;
        options?: { allowMissing?: boolean };
    }> = [];
    profileDeletes: Array<{ name: string; options?: { allowMissing?: boolean } }> = [];

    private check(op: string): void {
        if (this.failOn === op) {
            throw new Error(`boom:${op}`);
        }
    }

    async createProfile(name: string): Promise<void> {
        this.check("createProfile");
        this.calls.push(`create:${name}`);
    }

    async renameProfile(from: string, to: string): Promise<void> {
        this.check("renameProfile");
        this.calls.push(`rename:${from}->${to}`);
    }

    async setActiveProfile(name: string): Promise<void> {
        this.check("setActiveProfile");
        this.calls.push(`active:${name}`);
    }

    async uploadPage(page: PageArtifact): Promise<void> {
        this.check("uploadPage");
        this.pageUploads.push(page);
        this.calls.push(`page:${page.identity.profile}/${page.identity.pageId}`);
    }

    async uploadIcon(
        name: string,
        bytes: Uint8Array,
        options?: { allowLegacyName?: boolean },
    ): Promise<void> {
        this.check("uploadIcon");
        this.iconUploads.push({ name, bytes, options });
        this.calls.push(`icon:${name}`);
    }

    async deletePage(
        profile: string,
        id: string | number,
        options?: { allowMissing?: boolean },
    ): Promise<void> {
        this.check("deletePage");
        this.calls.push(`del:page:${profile}/${id}`);
        this.deleteCalls.push({ kind: "page", target: `${profile}/${id}`, options });
    }

    async deleteIcon(name: string, options?: { allowMissing?: boolean }): Promise<void> {
        this.check("deleteIcon");
        this.calls.push(`del:icon:${name}`);
        this.deleteCalls.push({ kind: "icon", target: name, options });
    }

    async deleteProfile(name: string, options?: { allowMissing?: boolean }): Promise<void> {
        this.check("deleteProfile");
        this.calls.push(`del:profile:${name}`);
        this.profileDeletes.push({ name, options });
    }
}

class MockTransfer implements SyncTransferClient {
    private readonly listeners = new Set<(event: TransferProgressEvent) => void>();

    onEvent(listener: (event: TransferProgressEvent) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    emit(event: TransferProgressEvent): void {
        for (const listener of [...this.listeners]) {
            listener(event);
        }
    }
}

function sources(
    input: {
        pages?: Record<string, PageArtifact>;
        icons?: Record<string, Uint8Array>;
    } = {},
): SyncSources {
    return {
        page: (ref) => input.pages?.[`${ref.profile}/${ref.id}`] ?? null,
        icon: (name) => input.icons?.[name] ?? null,
    };
}

function planWith(overrides: Partial<DiffPlan>): DiffPlan {
    return { ...emptyDiffPlan(), ...overrides };
}

describe("SyncExecutor", () => {
    let device: MockDevice;
    let transfer: MockTransfer;
    let progress: SyncProgressPayload[];
    let lock: DeviceLock;
    let executor: SyncExecutor;

    beforeEach(() => {
        device = new MockDevice();
        transfer = new MockTransfer();
        progress = [];
        lock = new DeviceLock();
        executor = new SyncExecutor(device, transfer, {
            lock,
            onProgress: (payload) => progress.push(payload),
        });
    });

    it("is a no-op for an empty plan and reports done", async () => {
        const result = await executor.execute(emptyDiffPlan(), sources());

        expect(device.calls).toEqual([]);
        expect(result).toEqual({
            createdProfiles: [],
            renamedProfiles: [],
            uploadedPages: [],
            uploadedIcons: [],
            removedPages: [],
            removedIcons: [],
            removedProfiles: [],
            activeProfile: null,
        });
        expect(progress.at(0)).toMatchObject({ phase: "prepare", total: 0 });
        expect(progress.at(-1)).toMatchObject({ phase: "done", percent: 100, completed: 0 });
        expect(lock.busy).toBe(false);
    });

    it("uploads the exact page artifact and icon bytes from the snapshot", async () => {
        const page = artifact("main", "0");
        const iconBytes = Uint8Array.from([9, 8, 7]);
        const plan = planWith({
            iconsToUpload: [{ name: "icon" }],
            pagesToUpload: [{ profile: "main", id: "0" }],
        });

        const result = await executor.execute(
            plan,
            sources({
                pages: { "main/0": page },
                icons: { icon: iconBytes },
            }),
        );

        expect(device.calls).toEqual(["icon:icon", "page:main/0"]);
        expect(device.iconUploads).toHaveLength(1);
        expect(device.iconUploads[0]).toMatchObject({ name: "icon", bytes: iconBytes });
        expect(device.iconUploads[0]?.options).toBeUndefined();
        expect(device.pageUploads).toEqual([page]);
        expect(device.pageUploads[0]).toBe(page);
        expect(result.uploadedIcons).toEqual([{ name: "icon" }]);
        expect(result.uploadedPages).toEqual([{ profile: "main", id: "0" }]);
    });

    it("uses the existing-name path only when the plan allowed a legacy icon", async () => {
        const plan = planWith({
            iconsToUpload: [{ name: "v1.2", allowLegacyName: true }],
        });

        await executor.execute(plan, sources({ icons: { "v1.2": Uint8Array.from([1]) } }));

        expect(device.iconUploads).toEqual([
            {
                name: "v1.2",
                bytes: Uint8Array.from([1]),
                options: { allowLegacyName: true },
            },
        ]);
    });

    it("runs operations in plan order: create, rename, upload, removals, active", async () => {
        const page = artifact("renamed", "0");
        const plan = planWith({
            profilesToCreate: ["new"],
            profileRenames: [{ from: "old", to: "renamed" }],
            iconsToUpload: [{ name: "pic" }],
            pagesToUpload: [{ profile: "renamed", id: "0" }],
            pagesToDelete: [{ profile: "renamed", id: "9" }],
            iconsToDelete: [{ name: "gone" }],
            profilesToDelete: ["stale"],
            setActiveProfile: "renamed",
        });

        const result = await executor.execute(
            plan,
            sources({ pages: { "renamed/0": page }, icons: { pic: Uint8Array.from([1]) } }),
        );

        expect(device.calls).toEqual([
            "create:new",
            "rename:old->renamed",
            "icon:pic",
            "page:renamed/0",
            "del:page:renamed/9",
            "del:icon:gone",
            "del:profile:stale",
            "active:renamed",
        ]);
        expect(device.deleteCalls.map((call) => call.options)).toEqual([
            { allowMissing: true },
            { allowMissing: true },
        ]);
        expect(device.profileDeletes).toEqual([{ name: "stale", options: { allowMissing: true } }]);
        expect(result).toMatchObject({
            createdProfiles: ["new"],
            renamedProfiles: [{ from: "old", to: "renamed" }],
            uploadedIcons: [{ name: "pic" }],
            uploadedPages: [{ profile: "renamed", id: "0" }],
            removedPages: [{ profile: "renamed", id: "9" }],
            removedIcons: [{ name: "gone" }],
            removedProfiles: ["stale"],
            activeProfile: "renamed",
        });
        expect(progress.at(0)?.total).toBe(8);
        expect(progress.at(-1)).toMatchObject({ phase: "done", percent: 100, completed: 8 });
    });

    it("refuses a missing page artifact as an invariant error before progress or deck calls", async () => {
        const plan = planWith({
            profilesToCreate: ["main"],
            pagesToUpload: [{ profile: "main", id: "0" }],
        });

        await expect(executor.execute(plan, sources())).rejects.toThrow(
            /page main\/0 has no artifact/,
        );
        expect(device.calls).toEqual([]);
        expect(progress).toEqual([]);
        expect(lock.busy).toBe(false);
    });

    it("refuses missing icon bytes as an invariant error before progress or deck calls", async () => {
        const plan = planWith({ iconsToUpload: [{ name: "pic" }] });

        await expect(executor.execute(plan, sources())).rejects.toThrow(/icon "pic" has no bytes/);
        expect(device.calls).toEqual([]);
        expect(lock.busy).toBe(false);
    });

    it("aborts on the first device error, emits aborted and releases the lock", async () => {
        const plan = planWith({
            profilesToCreate: ["main"],
            pagesToUpload: [{ profile: "main", id: "0" }],
        });
        device.failOn = "createProfile";

        await expect(
            executor.execute(plan, sources({ pages: { "main/0": artifact() } })),
        ).rejects.toThrow(/boom:createProfile/);

        expect(progress.at(-1)).toMatchObject({ phase: "aborted" });
        expect(lock.busy).toBe(false);
    });

    it.each([
        {
            name: "update",
            hold: (l: DeviceLock) => l.beginUpdate(),
            release: (l: DeviceLock) => l.endUpdate(),
        },
        {
            name: "direct write",
            hold: (l: DeviceLock) => l.beginWrite(),
            release: (l: DeviceLock) => l.endWrite(),
        },
    ])("refuses to run while a $name owns the deck", async ({ hold, release }) => {
        expect(hold(lock)).toBe(true);

        await expect(executor.execute(emptyDiffPlan(), sources())).rejects.toBeInstanceOf(
            DeviceLockError,
        );

        expect(device.calls).toEqual([]);
        expect(progress).toEqual([]);
        expect(lock.busy).toBe(true);
        release(lock);
    });

    it("holds the deck for the whole run and releases it after success", async () => {
        let lockedDuringCall = false;
        device.createProfile = async (name: string) => {
            lockedDuringCall = lock.syncing;
            device.calls.push(`create:${name}`);
        };
        const plan = planWith({ profilesToCreate: ["main"] });

        await executor.execute(plan, sources());

        expect(lockedDuringCall).toBe(true);
        expect(lock.busy).toBe(false);
    });

    it("reports transfer progress events during the run", async () => {
        device.uploadIcon = async (name: string) => {
            transfer.emit({
                type: "transfer-progress",
                phase: "chunk",
                targetType: 2,
                identity: name,
                sent: 1,
                total: 4,
                percent: 25,
            });
            device.calls.push(`icon:${name}`);
        };
        const plan = planWith({ iconsToUpload: [{ name: "pic" }] });

        await executor.execute(plan, sources({ icons: { pic: Uint8Array.from([1]) } }));

        expect(progress).toContainEqual(
            expect.objectContaining({
                phase: "transfer:chunk",
                percent: 25,
                current: "pic",
                message: "pic 25%",
            }),
        );
    });
});
