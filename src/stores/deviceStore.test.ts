import { beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { DeviceState } from "@shared/ipc";
import { idleFirmwareState } from "@shared/firmware";
import { emptyDiffPlan } from "@shared/sync";
import type { SyncResult } from "@shared/sync";
import type { DeleteResult } from "@shared/delete";
import type { InventoryRow } from "@/device/inventory";

const mocks = vi.hoisted(() => ({
    usbListeners: [] as Array<(payload: unknown) => void>,
    firmwareListeners: [] as Array<(payload: unknown) => void>,
    deleteFile: vi.fn(),
    deletePageRequest: vi.fn(),
    deleteIconRequest: vi.fn(),
    deleteProfileRequest: vi.fn(),
    snapshot: vi.fn(),
    listProfiles: vi.fn(),
    listPages: vi.fn(),
    loadPage: vi.fn(),
    savePage: vi.fn(),
    scanReferences: vi.fn(),
    iconList: vi.fn(),
    syncExecute: vi.fn(),
}));

vi.mock("@/ipc/client", () => ({
    storageClient: {
        listProfiles: mocks.listProfiles,
        listPages: mocks.listPages,
        loadPage: mocks.loadPage,
        savePage: mocks.savePage,
        scanReferences: mocks.scanReferences,
    },
    deleteClient: {
        page: mocks.deletePageRequest,
        icon: mocks.deleteIconRequest,
        profile: mocks.deleteProfileRequest,
    },
    iconsClient: {
        list: mocks.iconList,
    },
    syncClient: {
        execute: mocks.syncExecute,
    },
    usbClient: {
        deleteFile: mocks.deleteFile,
        status: vi.fn(async () => ({
            ok: true,
            data: { state: DeviceState.Disconnected, label: "Disconnected" },
        })),
        connect: vi.fn(),
        disconnect: vi.fn(),
    },
    deckClient: {
        snapshot: mocks.snapshot,
    },
    firmwareClient: {
        state: vi.fn(async () => ({ ok: true, data: idleFirmwareState() })),
        check: vi.fn(async () => ({ ok: true, data: idleFirmwareState() })),
        update: vi.fn(),
        flashLocal: vi.fn(),
        retry: vi.fn(),
        cancel: vi.fn(),
    },
}));

vi.mock("@/ipc/events", () => ({
    on: (channel: string, handler: (payload: unknown) => void) => {
        if (channel === "usb") {
            mocks.usbListeners.push(handler);
        }
        if (channel === "firmware:state") {
            mocks.firmwareListeners.push(handler);
        }
        return 1;
    },
    eventChannels: {
        toast: "toast",
        usb: "usb",
        syncProgress: "sync:progress",
        firmwareState: "firmware:state",
        flashProgress: "flash:progress",
    },
}));

function emitUsb(payload: unknown): void {
    for (const listener of [...mocks.usbListeners]) {
        listener(payload);
    }
}

function emitFirmware(payload: unknown): void {
    for (const listener of [...mocks.firmwareListeners]) {
        listener(payload);
    }
}

import { useDeviceStore } from "./deviceStore";
import { useProfileStore } from "./profileStore";
import { useUsbStore } from "./usbStore";
import { useConfirmStore } from "./confirmStore";
import { useFirmwareStore } from "./firmwareStore";
import { useAppStore } from "./appStore";
import { useIconStore } from "./iconStore";
import type { DeckSnapshot } from "@shared/deckSnapshot";

function makeSnapshot(overrides: Partial<DeckSnapshot> = {}): DeckSnapshot {
    return {
        info: null,
        device: { profiles: [], icons: [] },
        library: { profiles: [], icons: [] },
        inventory: [],
        plan: emptyDiffPlan(),
        planError: null,
        planId: "plan-1",
        ...overrides,
    };
}

function okSnapshot(overrides: Partial<DeckSnapshot> = {}) {
    return { ok: true as const, data: makeSnapshot(overrides) };
}

async function setup(): Promise<{
    store: ReturnType<typeof useDeviceStore>;
    usb: ReturnType<typeof useUsbStore>;
}> {
    mocks.usbListeners.length = 0;
    mocks.firmwareListeners.length = 0;
    const store = useDeviceStore();
    const usb = useUsbStore();
    usb.status = { state: DeviceState.Connected, label: "Connected" };

    mocks.listProfiles.mockResolvedValue({
        ok: true,
        data: [{ name: "main", isDefault: true }],
    });
    mocks.listPages.mockResolvedValue({ ok: true, data: [{ id: "0", mtimeMs: 1 }] });
    mocks.loadPage.mockResolvedValue({ ok: true, data: { buttons: {} } });
    const profile = useProfileStore();
    await profile.intents.init();
    // Match the old per-test storage defaults after seeding the editor.
    mocks.listProfiles.mockResolvedValue({
        ok: true,
        data: [{ name: "main", isDefault: true }],
    });
    mocks.listPages.mockResolvedValue({ ok: true, data: [] });
    mocks.loadPage.mockResolvedValue({ ok: true, data: { buttons: {} } });
    mocks.listProfiles.mockClear();
    mocks.listPages.mockClear();
    mocks.loadPage.mockClear();
    mocks.savePage.mockClear();
    return { store, usb };
}

describe("deviceStore two-sided delete", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.clearAllMocks();
        mocks.scanReferences.mockResolvedValue({
            ok: true,
            data: { hits: [], partial: false },
        });
        mocks.deleteFile.mockResolvedValue({ ok: true, data: undefined });
        mocks.deletePageRequest.mockResolvedValue({ ok: true, data: deletedBoth() });
        mocks.deleteIconRequest.mockResolvedValue({ ok: true, data: deletedBoth() });
        mocks.deleteProfileRequest.mockResolvedValue({ ok: true, data: deletedBoth() });
        mocks.snapshot.mockResolvedValue(okSnapshot());
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [{ name: "main", isDefault: true }],
        });
        mocks.listPages.mockResolvedValue({ ok: true, data: [] });
        mocks.loadPage.mockResolvedValue({ ok: true, data: { buttons: {} } });
        mocks.savePage.mockResolvedValue({ ok: true, data: undefined });
        mocks.iconList.mockResolvedValue({ ok: true, data: [] });
    });

    function deletedBoth(): DeleteResult {
        return {
            deck: { status: "deleted" },
            library: { status: "deleted" },
            remaining: "none",
        };
    }

    it("confirms once, asks for one delete and applies the aftermath on success", async () => {
        const { store } = await setup();
        const profile = useProfileStore();
        const confirm = useConfirmStore();
        const ask = vi.spyOn(confirm, "ask").mockResolvedValue(true);
        const toast = vi.spyOn(useAppStore(), "pushToast");

        await expect(store.deletePage("0")).resolves.toBe(true);

        expect(ask).toHaveBeenCalledTimes(1);
        expect(mocks.deletePageRequest).toHaveBeenCalledTimes(1);
        expect(mocks.deletePageRequest).toHaveBeenCalledWith("main", "0");
        expect(mocks.deleteFile).not.toHaveBeenCalled();
        expect(mocks.scanReferences).toHaveBeenCalledWith({
            kind: "page",
            profile: "main",
            id: "0",
        });
        expect(toast).toHaveBeenCalledWith("success", "Deleted page 1");
        // The library copy went, so the editor moves off the deleted page.
        expect(profile.session.currentPageId).toBeNull();
        expect(mocks.snapshot).toHaveBeenCalledTimes(1);
    });

    it("uses a named page in the delete prompt and toast while keeping its id", async () => {
        const { store } = await setup();
        const profile = useProfileStore();
        const confirm = useConfirmStore();
        const ask = vi.spyOn(confirm, "ask").mockResolvedValue(true);
        const toast = vi.spyOn(useAppStore(), "pushToast");
        profile.intents.setPageName("Focus");

        await expect(store.deletePage("0")).resolves.toBe(true);

        expect(ask).toHaveBeenCalledWith(
            expect.objectContaining({
                message:
                    "Focus is deleted from the library and from the deck. This cannot be undone.",
            }),
        );
        expect(mocks.scanReferences).toHaveBeenCalledWith({
            kind: "page",
            profile: "main",
            id: "0",
        });
        expect(mocks.deletePageRequest).toHaveBeenCalledWith("main", "0");
        expect(toast).toHaveBeenCalledWith("success", "Deleted Focus");
    });

    it("keeps the page and its editor state when the deck delete fails", async () => {
        const { store } = await setup();
        const profile = useProfileStore();
        vi.spyOn(useConfirmStore(), "ask").mockResolvedValue(true);
        const toast = vi.spyOn(useAppStore(), "pushToast");
        mocks.deletePageRequest.mockResolvedValue({
            ok: true,
            data: {
                deck: { status: "failed", error: "deck refused" },
                library: { status: "skipped" },
                remaining: "both",
            },
        });

        await expect(store.deletePage("0")).resolves.toBe(false);

        expect(toast).toHaveBeenCalledWith(
            "error",
            "Could not delete page 1 from the deck: deck refused. Nothing was deleted.",
        );
        expect(profile.session.currentPageId).toBe("0");
        expect(mocks.listPages).not.toHaveBeenCalled();
        expect(mocks.snapshot).not.toHaveBeenCalled();
    });

    it("reports a library copy that stayed and keeps the page open", async () => {
        const { store } = await setup();
        const profile = useProfileStore();
        vi.spyOn(useConfirmStore(), "ask").mockResolvedValue(true);
        const toast = vi.spyOn(useAppStore(), "pushToast");
        mocks.deletePageRequest.mockResolvedValue({
            ok: true,
            data: {
                deck: { status: "deleted" },
                library: { status: "failed", error: "no permission" },
                remaining: "library",
            },
        });

        await expect(store.deletePage("0")).resolves.toBe(false);

        expect(toast).toHaveBeenCalledWith(
            "warning",
            "Deleted page 1 from the deck, but the library copy could not be deleted. It is still in the library.",
        );
        expect(profile.session.currentPageId).toBe("0");
        expect(profile.session.pages).toHaveLength(1);
        // The deck copy went, so the inventory refreshes; the editor stays put.
        expect(mocks.snapshot).toHaveBeenCalledTimes(1);
    });

    it("removes only the library copy when the deck is disconnected", async () => {
        const { store, usb } = await setup();
        usb.status = { state: DeviceState.Disconnected, label: "Disconnected" };
        const confirm = useConfirmStore();
        const ask = vi.spyOn(confirm, "ask").mockResolvedValue(true);
        const toast = vi.spyOn(useAppStore(), "pushToast");
        mocks.deletePageRequest.mockResolvedValue({
            ok: true,
            data: {
                deck: { status: "skipped" },
                library: { status: "deleted" },
                remaining: "deck",
            },
        });

        await expect(store.deletePage("0")).resolves.toBe(true);

        expect(ask.mock.calls[0]?.[0].message).toContain(
            "The deck is disconnected, so its copy stays",
        );
        expect(mocks.deletePageRequest).toHaveBeenCalledWith("main", "0");
        expect(toast).toHaveBeenCalledWith(
            "warning",
            "Deleted page 1 from the library. The deck copy stays, and the next sync removes it.",
        );
    });

    it("reports a refused delete when the deck is held by another operation", async () => {
        const { store } = await setup();
        vi.spyOn(useConfirmStore(), "ask").mockResolvedValue(true);
        const toast = vi.spyOn(useAppStore(), "pushToast");
        mocks.deletePageRequest.mockResolvedValue({
            ok: false,
            code: "DEVICE_BUSY",
            error: "A sync is running. Wait for it to finish, then try again.",
        });

        await expect(store.deletePage("0")).resolves.toBe(false);

        expect(toast).toHaveBeenCalledWith(
            "error",
            "A sync is running. Wait for it to finish, then try again.",
        );
    });

    it("settles a pending autosave before the delete", async () => {
        const { store } = await setup();
        const profile = useProfileStore();
        vi.spyOn(useConfirmStore(), "ask").mockResolvedValue(true);
        profile.intents.selectKey("0");
        profile.intents.setLabel("A");
        const order: string[] = [];
        mocks.savePage.mockImplementation(async () => {
            order.push("save");
            return { ok: true, data: undefined };
        });
        mocks.deletePageRequest.mockImplementation(async () => {
            order.push("delete");
            return { ok: true, data: deletedBoth() };
        });

        await store.deletePage("0");

        expect(order).toEqual(["save", "delete"]);
    });

    it("is disabled while a sync owns the deck and shows the reason", async () => {
        const { store, usb } = await setup();
        const confirm = useConfirmStore();
        const ask = vi.spyOn(confirm, "ask");
        const toast = vi.spyOn(useAppStore(), "pushToast");
        usb.syncing = true;

        expect(store.deleteDisabledReason).toBe("Wait for the sync to finish");
        expect(store.deckWriteBlockedReason).toBe("Wait for the sync to finish");
        await expect(store.deletePage("0")).resolves.toBe(false);

        expect(ask).not.toHaveBeenCalled();
        expect(mocks.deletePageRequest).not.toHaveBeenCalled();
        expect(toast).toHaveBeenCalledWith("warning", "Wait for the sync to finish");
    });

    it("is disabled while a firmware update owns the deck", async () => {
        const { store } = await setup();
        const firmware = useFirmwareStore();
        firmware.state = { ...idleFirmwareState(), phase: "writing" };

        expect(store.canDelete).toBe(false);
        expect(store.deckWriteBlockedReason).toBe("Wait for the firmware update to finish");
    });

    function seedIcon(): ReturnType<typeof useIconStore> {
        const icons = useIconStore();
        icons.icons = [{ name: "github", hash: 1 }];
        icons.previews.github = "data:image/png;base64,x";
        icons.recent = ["github", "work"];
        return icons;
    }

    it("confirms once, asks for one icon delete and clears the library state", async () => {
        const { store } = await setup();
        const icons = seedIcon();
        const confirm = useConfirmStore();
        const ask = vi.spyOn(confirm, "ask").mockResolvedValue(true);
        const toast = vi.spyOn(useAppStore(), "pushToast");

        await expect(store.deleteIcon("github")).resolves.toBe(true);

        expect(ask).toHaveBeenCalledTimes(1);
        expect(mocks.deleteIconRequest).toHaveBeenCalledTimes(1);
        expect(mocks.deleteIconRequest).toHaveBeenCalledWith("github");
        expect(mocks.deleteFile).not.toHaveBeenCalled();
        expect(mocks.scanReferences).toHaveBeenCalledWith({ kind: "icon", name: "github" });
        expect(toast).toHaveBeenCalledWith("success", "Deleted icon “github”");
        expect(icons.previews.github).toBeUndefined();
        expect(icons.recent).not.toContain("github");
        expect(mocks.snapshot).toHaveBeenCalledTimes(1);
    });

    it("keeps the icon, its preview and its recent entry when the deck delete fails", async () => {
        const { store } = await setup();
        const icons = seedIcon();
        vi.spyOn(useConfirmStore(), "ask").mockResolvedValue(true);
        const toast = vi.spyOn(useAppStore(), "pushToast");
        mocks.deleteIconRequest.mockResolvedValue({
            ok: true,
            data: {
                deck: { status: "failed", error: "deck refused" },
                library: { status: "skipped" },
                remaining: "both",
            },
        });

        await expect(store.deleteIcon("github")).resolves.toBe(false);

        expect(toast).toHaveBeenCalledWith(
            "error",
            "Could not delete icon “github” from the deck: deck refused. Nothing was deleted.",
        );
        expect(icons.icons).toHaveLength(1);
        expect(icons.previews.github).toBe("data:image/png;base64,x");
        expect(icons.recent).toContain("github");
        expect(mocks.iconList).not.toHaveBeenCalled();
        expect(mocks.snapshot).not.toHaveBeenCalled();
    });

    it("reports a library copy that stayed and leaves the icon visible", async () => {
        const { store } = await setup();
        const icons = seedIcon();
        vi.spyOn(useConfirmStore(), "ask").mockResolvedValue(true);
        const toast = vi.spyOn(useAppStore(), "pushToast");
        mocks.deleteIconRequest.mockResolvedValue({
            ok: true,
            data: {
                deck: { status: "deleted" },
                library: { status: "failed", error: "no permission" },
                remaining: "library",
            },
        });

        await expect(store.deleteIcon("github")).resolves.toBe(false);

        expect(toast).toHaveBeenCalledWith(
            "warning",
            "Deleted icon “github” from the deck, but the library copy could not be deleted. It is still in the library.",
        );
        expect(icons.icons).toHaveLength(1);
        expect(icons.previews.github).toBe("data:image/png;base64,x");
        expect(icons.recent).toContain("github");
        // The deck copy went, so the inventory refreshes; the icon stays visible.
        expect(mocks.snapshot).toHaveBeenCalledTimes(1);
    });

    it("removes only the library icon when the deck is disconnected", async () => {
        const { store, usb } = await setup();
        const icons = seedIcon();
        usb.status = { state: DeviceState.Disconnected, label: "Disconnected" };
        const ask = vi.spyOn(useConfirmStore(), "ask").mockResolvedValue(true);
        const toast = vi.spyOn(useAppStore(), "pushToast");
        mocks.deleteIconRequest.mockResolvedValue({
            ok: true,
            data: {
                deck: { status: "skipped" },
                library: { status: "deleted" },
                remaining: "deck",
            },
        });

        await expect(store.deleteIcon("github")).resolves.toBe(true);

        expect(ask.mock.calls[0]?.[0].message).toContain(
            "The deck is disconnected, so its copy stays",
        );
        expect(mocks.deleteIconRequest).toHaveBeenCalledWith("github");
        expect(toast).toHaveBeenCalledWith(
            "warning",
            "Deleted icon “github” from the library. The deck copy stays, and the next sync removes it.",
        );
        expect(icons.previews.github).toBeUndefined();
        expect(icons.recent).not.toContain("github");
    });

    it("keeps the in-use warning and the partial-scan note in the confirmation", async () => {
        const { store } = await setup();
        seedIcon();
        const ask = vi.spyOn(useConfirmStore(), "ask").mockResolvedValue(false);
        mocks.scanReferences.mockResolvedValue({
            ok: true,
            data: {
                hits: [{ profile: "main", pageId: "0" }],
                partial: true,
            },
        });

        await expect(store.deleteIcon("github")).resolves.toBe(false);

        const message = ask.mock.calls[0]?.[0].message ?? "";
        expect(message).toContain("1 page still uses this icon: main / Page 1.");
        expect(message).toContain("Some pages could not be read");
        expect(mocks.deleteIconRequest).not.toHaveBeenCalled();
    });

    it("is disabled while a sync owns the deck and shows the reason", async () => {
        const { store, usb } = await setup();
        seedIcon();
        const ask = vi.spyOn(useConfirmStore(), "ask");
        const toast = vi.spyOn(useAppStore(), "pushToast");
        usb.syncing = true;

        expect(store.deckWriteBlockedReason).toBe("Wait for the sync to finish");
        await expect(store.deleteIcon("github")).resolves.toBe(false);

        expect(ask).not.toHaveBeenCalled();
        expect(mocks.deleteIconRequest).not.toHaveBeenCalled();
        expect(toast).toHaveBeenCalledWith("warning", "Wait for the sync to finish");
    });

    it("is disabled while a firmware update owns the deck", async () => {
        const { store } = await setup();
        seedIcon();
        const firmware = useFirmwareStore();
        firmware.state = { ...idleFirmwareState(), phase: "writing" };

        await expect(store.deleteIcon("github")).resolves.toBe(false);

        expect(store.deckWriteBlockedReason).toBe("Wait for the firmware update to finish");
        expect(mocks.deleteIconRequest).not.toHaveBeenCalled();
    });

    async function seedProfiles(): Promise<ReturnType<typeof useProfileStore>> {
        const profile = useProfileStore();
        mocks.listProfiles
            .mockResolvedValueOnce({
                ok: true,
                data: [
                    { name: "Default", isDefault: true },
                    { name: "Gaming Room", isDefault: false },
                ],
            })
            .mockResolvedValue({
                ok: true,
                data: [{ name: "Default", isDefault: true }],
            });
        mocks.listPages.mockResolvedValue({ ok: true, data: [{ id: "0", mtimeMs: 5000 }] });
        mocks.loadPage.mockResolvedValue({ ok: true, data: { buttons: {} } });
        await profile.intents.init();
        await profile.intents.selectProfile("Gaming Room");
        mocks.listProfiles.mockClear();
        mocks.listPages.mockClear();
        mocks.loadPage.mockClear();
        mocks.savePage.mockClear();
        return profile;
    }

    it("confirms once, asks for one profile delete and moves off a deleted active profile", async () => {
        const { store } = await setup();
        const profile = await seedProfiles();
        const confirm = useConfirmStore();
        const ask = vi.spyOn(confirm, "ask").mockResolvedValue(true);
        const toast = vi.spyOn(useAppStore(), "pushToast");

        await expect(store.deleteProfile("Gaming Room")).resolves.toBe(true);

        expect(ask).toHaveBeenCalledTimes(1);
        expect(ask.mock.calls[0]?.[0].message).toContain(
            "Profile “Gaming Room” and all its pages are deleted from the library and from the deck.",
        );
        expect(mocks.deleteProfileRequest).toHaveBeenCalledTimes(1);
        expect(mocks.deleteProfileRequest).toHaveBeenCalledWith("Gaming Room");
        expect(mocks.scanReferences).toHaveBeenCalledWith({
            kind: "profile",
            name: "Gaming Room",
        });
        expect(toast).toHaveBeenCalledWith("success", "Deleted profile “Gaming Room”");
        expect(profile.session.activeProfile).toBe("Default");
        expect(mocks.loadPage).toHaveBeenCalledWith("Default", "0");
    });

    it("keeps the profile and its editor state when the deck delete fails", async () => {
        const { store } = await setup();
        const profile = await seedProfiles();
        vi.spyOn(useConfirmStore(), "ask").mockResolvedValue(true);
        const toast = vi.spyOn(useAppStore(), "pushToast");
        mocks.deleteProfileRequest.mockResolvedValue({
            ok: true,
            data: {
                deck: { status: "failed", error: "deck refused" },
                library: { status: "skipped" },
                remaining: "both",
            },
        });

        await expect(store.deleteProfile("Gaming Room")).resolves.toBe(false);

        expect(toast).toHaveBeenCalledWith(
            "error",
            "Could not delete profile “Gaming Room” from the deck: deck refused. Nothing was deleted.",
        );
        expect(profile.session.activeProfile).toBe("Gaming Room");
        expect(profile.session.profiles.some((item) => item.name === "Gaming Room")).toBe(true);
        expect(mocks.listProfiles).not.toHaveBeenCalled();
        expect(mocks.snapshot).not.toHaveBeenCalled();
    });

    it("reports a library profile that stayed and leaves the active profile open", async () => {
        const { store } = await setup();
        const profile = await seedProfiles();
        vi.spyOn(useConfirmStore(), "ask").mockResolvedValue(true);
        const toast = vi.spyOn(useAppStore(), "pushToast");
        mocks.deleteProfileRequest.mockResolvedValue({
            ok: true,
            data: {
                deck: { status: "deleted" },
                library: { status: "failed", error: "no permission" },
                remaining: "library",
            },
        });

        await expect(store.deleteProfile("Gaming Room")).resolves.toBe(false);

        expect(toast).toHaveBeenCalledWith(
            "warning",
            "Deleted profile “Gaming Room” from the deck, but the library copy could not be deleted. It is still in the library.",
        );
        expect(profile.session.activeProfile).toBe("Gaming Room");
        expect(profile.session.profiles.some((item) => item.name === "Gaming Room")).toBe(true);
        // The deck copy went, so the inventory refreshes; the profile stays put.
        expect(mocks.snapshot).toHaveBeenCalledTimes(1);
    });

    it("removes only the library profile when the deck is disconnected", async () => {
        const { store, usb } = await setup();
        const profile = await seedProfiles();
        usb.status = { state: DeviceState.Disconnected, label: "Disconnected" };
        const ask = vi.spyOn(useConfirmStore(), "ask").mockResolvedValue(true);
        const toast = vi.spyOn(useAppStore(), "pushToast");
        mocks.deleteProfileRequest.mockResolvedValue({
            ok: true,
            data: {
                deck: { status: "skipped" },
                library: { status: "deleted" },
                remaining: "deck",
            },
        });

        await expect(store.deleteProfile("Gaming Room")).resolves.toBe(true);

        expect(ask.mock.calls[0]?.[0].message).toContain(
            "The deck is disconnected, so its copy stays",
        );
        expect(toast).toHaveBeenCalledWith(
            "warning",
            "Deleted profile “Gaming Room” from the library. The deck copy stays, and the next sync removes it.",
        );
        expect(profile.session.activeProfile).toBe("Default");
    });

    it("does not confirm a profile delete while a sync owns the deck", async () => {
        const { store, usb } = await setup();
        await seedProfiles();
        const ask = vi.spyOn(useConfirmStore(), "ask");
        const toast = vi.spyOn(useAppStore(), "pushToast");
        usb.syncing = true;

        await expect(store.deleteProfile("Gaming Room")).resolves.toBe(false);

        expect(ask).not.toHaveBeenCalled();
        expect(mocks.deleteProfileRequest).not.toHaveBeenCalled();
        expect(toast).toHaveBeenCalledWith("warning", "Wait for the sync to finish");
    });

    it("does not confirm a profile delete while a firmware update owns the deck", async () => {
        const { store } = await setup();
        await seedProfiles();
        const firmware = useFirmwareStore();
        firmware.state = { ...idleFirmwareState(), phase: "writing" };
        const ask = vi.spyOn(useConfirmStore(), "ask");

        expect(store.profileDeleteBlockedReason("Gaming Room")).toBe(
            "Wait for the firmware update to finish",
        );
        await expect(store.deleteProfile("Gaming Room")).resolves.toBe(false);

        expect(ask).not.toHaveBeenCalled();
        expect(mocks.deleteProfileRequest).not.toHaveBeenCalled();
    });

    it("does not delete the only remaining profile", async () => {
        const { store } = await setup();
        const ask = vi.spyOn(useConfirmStore(), "ask");

        await expect(store.deleteProfile("main")).resolves.toBe(false);

        expect(ask).not.toHaveBeenCalled();
        expect(mocks.deleteProfileRequest).not.toHaveBeenCalled();
    });

    it("does nothing when the confirmation is declined", async () => {
        const { store } = await setup();
        vi.spyOn(useConfirmStore(), "ask").mockResolvedValue(false);

        await expect(store.deletePage("0")).resolves.toBe(false);

        expect(mocks.deletePageRequest).not.toHaveBeenCalled();
    });
});

describe("deviceStore sync reading", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.clearAllMocks();
        mocks.snapshot.mockResolvedValue(okSnapshot());
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [{ name: "main", isDefault: true }],
        });
        mocks.listPages.mockResolvedValue({ ok: true, data: [] });
        mocks.iconList.mockResolvedValue({ ok: true, data: [] });
    });

    function syncResult(overrides: Partial<SyncResult> = {}): SyncResult {
        return {
            createdProfiles: [],
            renamedProfiles: [],
            uploadedPages: [],
            uploadedIcons: [],
            removedPages: [],
            removedIcons: [],
            removedProfiles: [],
            activeProfile: null,
            ...overrides,
        };
    }

    it("runs the current plan explicitly and refreshes afterwards", async () => {
        const { store } = await setup();
        const usb = useUsbStore();
        const execute = vi
            .spyOn(usb, "executePlan")
            .mockResolvedValue(syncResult({ uploadedPages: [{ profile: "main", id: "0" }] }));
        const plan = {
            ...emptyDiffPlan(),
            pagesToUpload: [{ profile: "main", id: "0" }],
        };
        store.snapshot = makeSnapshot({ plan, planId: "plan-7" });

        const order: string[] = [];
        execute.mockImplementation(async () => {
            order.push("execute");
            return syncResult({ uploadedPages: [{ profile: "main", id: "0" }] });
        });
        mocks.snapshot.mockImplementation(async () => {
            order.push("snapshot");
            return okSnapshot();
        });

        await expect(store.syncNow()).resolves.toBe(true);

        expect(execute).toHaveBeenCalledWith("plan-7");
        expect(mocks.snapshot).toHaveBeenCalledTimes(1);
        expect(order).toEqual(["execute", "snapshot"]);
    });

    it("refuses to run when the reading says In sync", async () => {
        const { store } = await setup();
        const usb = useUsbStore();
        const execute = vi.spyOn(usb, "executePlan");
        store.snapshot = makeSnapshot({ plan: emptyDiffPlan() });

        expect(store.syncAction.label).toBe("In sync");
        await expect(store.syncNow()).resolves.toBe(false);
        expect(execute).not.toHaveBeenCalled();
    });

    it("refuses to sync while a firmware update owns the deck", async () => {
        const { store } = await setup();
        const usb = useUsbStore();
        const firmware = useFirmwareStore();
        const execute = vi.spyOn(usb, "executePlan");
        firmware.state = { ...idleFirmwareState(), phase: "writing" };
        store.snapshot = makeSnapshot({
            plan: {
                ...emptyDiffPlan(),
                pagesToUpload: [{ profile: "main", id: "0" }],
            },
        });

        expect(store.syncAction).toEqual({
            label: "Updating firmware",
            hint: "Wait for the firmware update to finish before syncing",
            disabled: true,
        });
        await expect(store.syncNow()).resolves.toBe(false);
        expect(execute).not.toHaveBeenCalled();
    });

    it("asks before a sync removes a deck profile", async () => {
        const { store } = await setup();
        const usb = useUsbStore();
        const execute = vi.spyOn(usb, "executePlan").mockResolvedValue(syncResult());
        const ask = vi.spyOn(useConfirmStore(), "ask").mockResolvedValue(true);
        const plan = {
            ...emptyDiffPlan(),
            pagesToDelete: [{ profile: "main", id: "9" }],
            profilesToDelete: ["stale"],
        };
        store.snapshot = makeSnapshot({ plan, planId: "plan-9" });

        await expect(store.syncNow()).resolves.toBe(true);

        expect(ask).toHaveBeenCalledTimes(1);
        expect(ask.mock.calls[0]?.[0]).toMatchObject({
            title: "Remove a deck profile",
            danger: true,
        });
        expect(ask.mock.calls[0]?.[0].message).toContain("“stale”");
        expect(execute).toHaveBeenCalledWith("plan-9");
    });

    it("toasts a stale plan and does not refresh when the plan expired during sync", async () => {
        const { store, usb } = await setup();
        const toast = vi.spyOn(useAppStore(), "pushToast");
        const message = "This sync plan is out of date. Refresh the deck and review it again.";
        const before = makeSnapshot({
            plan: { ...emptyDiffPlan(), pagesToUpload: [{ profile: "main", id: "0" }] },
            planId: "plan-stale",
        });
        store.snapshot = before;
        mocks.syncExecute.mockResolvedValueOnce({
            ok: false,
            code: "SYNC_PLAN_STALE",
            error: message,
        });

        await expect(store.syncNow()).resolves.toBe(false);

        expect(mocks.syncExecute).toHaveBeenCalledWith("plan-stale");
        expect(toast).toHaveBeenCalledWith("error", message);
        expect(usb.syncing).toBe(false);
        expect(usb.syncProgress).toBeNull();
        expect(mocks.snapshot).not.toHaveBeenCalled();
        expect(store.snapshot).toBe(before);
    });

    it("refuses a plan when the snapshot has no plan id", async () => {
        const { store } = await setup();
        const usb = useUsbStore();
        const execute = vi.spyOn(usb, "executePlan");
        store.snapshot = makeSnapshot({
            plan: { ...emptyDiffPlan(), pagesToUpload: [{ profile: "main", id: "0" }] },
            planId: null,
        });

        await expect(store.syncNow()).resolves.toBe(false);
        expect(execute).not.toHaveBeenCalled();
    });

    it("runs nothing when the profile removal is declined", async () => {
        const { store } = await setup();
        const usb = useUsbStore();
        const execute = vi.spyOn(usb, "executePlan");
        vi.spyOn(useConfirmStore(), "ask").mockResolvedValue(false);
        store.snapshot = makeSnapshot({
            plan: { ...emptyDiffPlan(), profilesToDelete: ["stale"] },
        });

        await expect(store.syncNow()).resolves.toBe(false);

        expect(execute).not.toHaveBeenCalled();
        expect(mocks.snapshot).not.toHaveBeenCalled();
    });

    it("does not ask when only pages and icons are removed", async () => {
        const { store } = await setup();
        const usb = useUsbStore();
        vi.spyOn(usb, "executePlan").mockResolvedValue(syncResult());
        const ask = vi.spyOn(useConfirmStore(), "ask");
        const plan = {
            ...emptyDiffPlan(),
            pagesToDelete: [{ profile: "main", id: "9" }],
            iconsToDelete: [{ name: "old" }],
        };
        store.snapshot = makeSnapshot({ plan });

        await expect(store.syncNow()).resolves.toBe(true);

        expect(ask).not.toHaveBeenCalled();
    });
});

describe("deviceStore snapshot ref", () => {
    const row: InventoryRow = {
        key: "icon:github",
        kind: "icon",
        name: "github",
        state: "in-sync",
        localHash: "1",
        deviceHash: "1",
    };
    const deviceInfo = {
        firmwareVersion: "2.0.0",
        protocolVersion: "1",
        board: "esp32-s3",
        freeSpaceKb: 2048,
    };

    beforeEach(() => {
        setActivePinia(createPinia());
        vi.clearAllMocks();
        mocks.snapshot.mockResolvedValue(okSnapshot());
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [{ name: "main", isDefault: true }],
        });
        mocks.listPages.mockResolvedValue({ ok: true, data: [] });
        mocks.iconList.mockResolvedValue({ ok: true, data: [] });
    });

    it("replaces one snapshot ref from exactly one snapshot request", async () => {
        const { store } = await setup();
        const next = makeSnapshot({
            info: deviceInfo,
            inventory: [row],
            plan: { ...emptyDiffPlan(), pagesToUpload: [{ profile: "main", id: "0" }] },
        });
        mocks.snapshot.mockResolvedValue({ ok: true, data: next });

        await store.refresh();

        expect(mocks.snapshot).toHaveBeenCalledTimes(1);
        expect(store.snapshot).toBe(next);
        expect(store.info).toEqual(deviceInfo);
        expect(store.inventory).toEqual([row]);
        expect(store.plan?.pagesToUpload).toEqual([{ profile: "main", id: "0" }]);
        expect(store.planError).toBeNull();
        expect(store.stale).toBe(false);
        expect(mocks.listProfiles).not.toHaveBeenCalled();
        expect(mocks.listPages).not.toHaveBeenCalled();
        expect(mocks.iconList).not.toHaveBeenCalled();
    });

    it("keeps the last accepted snapshot when a refresh fails", async () => {
        const { store } = await setup();
        const first = makeSnapshot({ info: deviceInfo, inventory: [row] });
        mocks.snapshot.mockResolvedValueOnce({ ok: true, data: first });
        await store.refresh();
        const toast = vi.spyOn(useAppStore(), "pushToast");

        mocks.snapshot.mockResolvedValueOnce({
            ok: false,
            code: "DEVICE_BUSY",
            error: "A sync is running. Wait for it to finish, then try again.",
        });
        await store.refresh();

        expect(store.snapshot).toBe(first);
        expect(store.info).toEqual(deviceInfo);
        expect(store.inventory).toEqual([row]);
        expect(store.stale).toBe(true);
        expect(toast).toHaveBeenCalledWith(
            "error",
            "A sync is running. Wait for it to finish, then try again.",
        );
    });

    it("marks an offline snapshot stale and not syncable", async () => {
        const { store, usb } = await setup();
        const first = makeSnapshot({ info: deviceInfo, inventory: [row] });
        mocks.snapshot.mockResolvedValueOnce({ ok: true, data: first });
        await store.refresh();

        usb.status = { state: DeviceState.Disconnected, label: "Disconnected" };
        const offline = makeSnapshot({
            info: deviceInfo,
            inventory: [row],
            plan: null,
            planError: "The deck is disconnected; reconnect and refresh before syncing.",
        });
        mocks.snapshot.mockResolvedValueOnce({ ok: true, data: offline });

        await store.refresh();

        expect(mocks.snapshot).toHaveBeenCalledTimes(2);
        expect(store.snapshot).toBe(offline);
        expect(store.info).toEqual(deviceInfo);
        expect(store.inventory).toEqual([row]);
        expect(store.plan).toBeNull();
        expect(store.planError).toContain("disconnected");
        expect(store.stale).toBe(true);
        expect(store.syncAction.disabled).toBe(true);
        expect(store.syncAction.hint).toContain("Connect the deck");
    });

    it("shows a failed plan explicitly and disables sync", async () => {
        const { store } = await setup();
        const usb = useUsbStore();
        const execute = vi.spyOn(usb, "executePlan");
        const error = "Page main/0.json could not be read: invalid JSON";
        const failed = makeSnapshot({ plan: null, planError: error });
        mocks.snapshot.mockResolvedValueOnce({ ok: true, data: failed });

        await store.refresh();

        expect(store.plan).toBeNull();
        expect(store.planError).toBe(error);
        expect(store.syncAction).toEqual({ label: "Sync", hint: error, disabled: true });
        await expect(store.syncNow()).resolves.toBe(false);
        expect(execute).not.toHaveBeenCalled();
    });

    it("discards a late offline answer after reconnect", async () => {
        const { store, usb } = await setup();
        usb.status = { state: DeviceState.Disconnected, label: "Disconnected" };
        let resolveOffline: (value: ReturnType<typeof okSnapshot>) => void = () => undefined;
        mocks.snapshot.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveOffline = resolve;
                }),
        );
        const offlineRefresh = store.refresh();

        usb.status = { state: DeviceState.Connected, label: "Connected" };
        const live = makeSnapshot({ info: deviceInfo, inventory: [row] });
        mocks.snapshot.mockResolvedValueOnce({ ok: true, data: live });
        await store.refresh();

        resolveOffline(
            okSnapshot({
                inventory: [],
                plan: null,
                planError: "The deck is disconnected; reconnect and refresh before syncing.",
            }),
        );
        await offlineRefresh;

        expect(store.snapshot).toBe(live);
        expect(store.info).toEqual(deviceInfo);
        expect(store.inventory).toEqual([row]);
        expect(store.stale).toBe(false);
        expect(store.loading).toBe(false);
    });

    it("discards a live result that arrives after the deck disconnected", async () => {
        const { store, usb } = await setup();
        const first = makeSnapshot({ info: deviceInfo, inventory: [row] });
        mocks.snapshot.mockResolvedValueOnce({ ok: true, data: first });
        await store.refresh();

        let resolveRequest: (value: ReturnType<typeof okSnapshot>) => void = () => undefined;
        mocks.snapshot.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveRequest = resolve;
                }),
        );
        const pending = store.refresh();
        usb.status = { state: DeviceState.Disconnected, label: "Disconnected" };
        resolveRequest(okSnapshot({ info: deviceInfo, inventory: [row] }));

        await pending;

        expect(store.snapshot).toBe(first);
        expect(store.stale).toBe(true);
    });
});

describe("deviceStore active state", () => {
    const deviceInfo = {
        firmwareVersion: "2.0.0",
        protocolVersion: "1",
        board: "esp32-s3",
        freeSpaceKb: 2048,
    };
    const row: InventoryRow = {
        key: "icon:github",
        kind: "icon",
        name: "github",
        state: "in-sync",
        localHash: "1",
        deviceHash: "1",
    };

    beforeEach(() => {
        setActivePinia(createPinia());
        vi.clearAllMocks();
        mocks.snapshot.mockResolvedValue(okSnapshot());
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [{ name: "main", isDefault: true }],
        });
        mocks.listPages.mockResolvedValue({ ok: true, data: [] });
        mocks.iconList.mockResolvedValue({ ok: true, data: [] });
    });

    it("holds the active state from the snapshot", async () => {
        const { store } = await setup();
        mocks.snapshot.mockResolvedValueOnce(
            okSnapshot({
                info: deviceInfo,
                active: { profile: "Default", page: "0" },
            }),
        );

        await store.refresh();

        expect(store.active).toEqual({ profile: "Default", page: "0" });
    });

    it("updates live from an active-state event while connected", async () => {
        const { store } = await setup();
        mocks.snapshot.mockResolvedValueOnce(
            okSnapshot({ info: deviceInfo, active: { profile: "Default", page: "0" } }),
        );
        await store.refresh();

        emitUsb({
            type: "active-state",
            active: { profile: "Gaming Room", page: "4" },
        });

        expect(store.active).toEqual({ profile: "Gaming Room", page: "4" });
        expect(mocks.snapshot).toHaveBeenCalledTimes(1);

        emitUsb({ type: "active-state", active: null });
        expect(store.active).toBeNull();
    });

    it("clears the active state when the deck disconnects and ignores late events", async () => {
        const { store, usb } = await setup();
        mocks.snapshot.mockResolvedValueOnce(
            okSnapshot({
                info: deviceInfo,
                inventory: [row],
                active: { profile: "Default", page: "0" },
            }),
        );
        await store.refresh();
        expect(store.active).toEqual({ profile: "Default", page: "0" });

        usb.status = { state: DeviceState.Disconnected, label: "Disconnected" };
        await nextTick();

        expect(store.active).toBeNull();
        expect(store.stale).toBe(true);

        emitUsb({ type: "active-state", active: { profile: "Default", page: "2" } });
        expect(store.active).toBeNull();
    });

    it("clears the active state when a snapshot refresh fails while connected", async () => {
        const { store } = await setup();
        mocks.snapshot.mockResolvedValueOnce(
            okSnapshot({
                info: deviceInfo,
                inventory: [row],
                active: { profile: "Default", page: "0" },
            }),
        );
        await store.refresh();
        expect(store.active).toEqual({ profile: "Default", page: "0" });

        mocks.snapshot.mockResolvedValueOnce({
            ok: false,
            code: "DEVICE_BUSY",
            error: "A sync is running. Wait for it to finish, then try again.",
        });
        await store.refresh();

        expect(store.active).toBeNull();
        expect(store.stale).toBe(true);
    });

    it("pulls the fresh active state again after a reconnect", async () => {
        const { store, usb } = await setup();
        mocks.snapshot.mockResolvedValueOnce(
            okSnapshot({ info: deviceInfo, active: { profile: "Default", page: "0" } }),
        );
        await store.refresh();

        usb.status = { state: DeviceState.Disconnected, label: "Disconnected" };
        await nextTick();
        expect(store.active).toBeNull();

        usb.status = { state: DeviceState.Connected, label: "Connected" };
        mocks.snapshot.mockResolvedValueOnce(
            okSnapshot({ info: deviceInfo, active: { profile: "Default", page: "1" } }),
        );
        await store.refresh();

        expect(store.active).toEqual({ profile: "Default", page: "1" });
        expect(store.stale).toBe(false);
    });

    it("refreshes after a firmware operation ends following a refused reconnect snapshot", async () => {
        const { store, usb } = await setup();
        mocks.snapshot.mockResolvedValueOnce(
            okSnapshot({
                info: deviceInfo,
                inventory: [row],
                active: { profile: "Default", page: "0" },
            }),
        );
        await store.refresh();
        expect(store.active).toEqual({ profile: "Default", page: "0" });

        // The deck drops for the flash and returns while the lock is held.
        usb.status = { state: DeviceState.Disconnected, label: "Disconnected" };
        await nextTick();
        emitFirmware({ ...idleFirmwareState(), phase: "returning" });
        await nextTick();

        usb.status = { state: DeviceState.Connected, label: "Connected" };
        mocks.snapshot.mockResolvedValueOnce({
            ok: false,
            code: "DEVICE_BUSY",
            error: "A firmware operation is already running. Wait for it to finish.",
        });
        await store.refresh();
        expect(store.active).toBeNull();
        expect(store.stale).toBe(true);
        expect(mocks.snapshot).toHaveBeenCalledTimes(2);

        // Phase changes within the running operation never trigger a refresh.
        emitFirmware({ ...idleFirmwareState(), phase: "writing" });
        await nextTick();
        emitFirmware({ ...idleFirmwareState(), phase: "returning" });
        await nextTick();
        expect(mocks.snapshot).toHaveBeenCalledTimes(2);

        const fresh = makeSnapshot({
            info: deviceInfo,
            inventory: [row],
            active: { profile: "Default", page: "1" },
        });
        mocks.snapshot.mockResolvedValueOnce({ ok: true, data: fresh });
        emitFirmware({ ...idleFirmwareState(), phase: "done", installedVersion: "0.4.0" });
        await nextTick();
        await nextTick();

        expect(mocks.snapshot).toHaveBeenCalledTimes(3);
        expect(store.snapshot).toBe(fresh);
        expect(store.active).toEqual({ profile: "Default", page: "1" });
        expect(store.stale).toBe(false);
    });

    it("does not refresh for a firmware error before the deck was owned", async () => {
        const { store } = await setup();
        mocks.snapshot.mockResolvedValueOnce(
            okSnapshot({
                info: deviceInfo,
                inventory: [row],
                active: { profile: "Default", page: "0" },
            }),
        );
        await store.refresh();

        emitFirmware({ ...idleFirmwareState(), phase: "ready" });
        await nextTick();
        emitFirmware({
            ...idleFirmwareState(),
            phase: "error",
            error: { code: "FIRMWARE_BUSY", message: "A sync is running." },
        });
        await nextTick();

        expect(mocks.snapshot).toHaveBeenCalledTimes(1);
        expect(store.active).toEqual({ profile: "Default", page: "0" });
    });

    it("does not show an offline snapshot's cleared active state as live", async () => {
        const { store, usb } = await setup();
        usb.status = { state: DeviceState.Disconnected, label: "Disconnected" };
        mocks.snapshot.mockResolvedValueOnce(
            okSnapshot({
                info: deviceInfo,
                inventory: [row],
                active: null,
                plan: null,
                planError: "offline",
            }),
        );

        await store.refresh();

        expect(store.active).toBeNull();
        expect(store.stale).toBe(true);
    });
});

describe("deviceStore Device → Files delete", () => {
    const deviceOnlyIcon: InventoryRow = {
        key: "icon:stale",
        kind: "icon",
        name: "stale",
        state: "device-only",
        localHash: null,
        deviceHash: "1",
    };

    beforeEach(() => {
        setActivePinia(createPinia());
        vi.clearAllMocks();
        mocks.deleteFile.mockResolvedValue({ ok: true, data: undefined });
        mocks.snapshot.mockResolvedValue(okSnapshot());
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [{ name: "main", isDefault: true }],
        });
        mocks.listPages.mockResolvedValue({ ok: true, data: [] });
        mocks.iconList.mockResolvedValue({ ok: true, data: [] });
    });

    it("is disabled while a sync owns the deck", async () => {
        const { store, usb } = await setup();
        usb.syncing = true;

        await expect(store.remove(deviceOnlyIcon)).resolves.toBe(false);

        expect(store.deleteDisabledReason).toBe("Wait for the sync to finish");
        expect(mocks.deleteFile).not.toHaveBeenCalled();
    });

    it("is disabled while a firmware update owns the deck", async () => {
        const { store } = await setup();
        const firmware = useFirmwareStore();
        firmware.state = { ...idleFirmwareState(), phase: "writing" };

        await expect(store.remove(deviceOnlyIcon)).resolves.toBe(false);

        expect(store.deleteDisabledReason).toBe("Wait for the firmware update to finish");
        expect(mocks.deleteFile).not.toHaveBeenCalled();
    });

    it("confirms a deck-only file remove with the shared copy", async () => {
        const { store } = await setup();
        const ask = vi.spyOn(useConfirmStore(), "ask").mockResolvedValue(true);
        vi.spyOn(useAppStore(), "pushToast");

        await expect(store.remove(deviceOnlyIcon)).resolves.toBe(true);

        expect(ask).toHaveBeenCalledWith({
            title: "Delete from deck",
            message: 'Delete "stale" from the deck? Your library is not changed.',
            confirmLabel: "Delete from deck",
            danger: true,
        });
        expect(mocks.deleteFile).toHaveBeenCalledWith({ kind: "icon", name: "stale" });
        expect(mocks.scanReferences).not.toHaveBeenCalled();
    });

    it("does not remove a deck-only file when the confirmation is declined", async () => {
        const { store } = await setup();
        vi.spyOn(useConfirmStore(), "ask").mockResolvedValue(false);

        await expect(store.remove(deviceOnlyIcon)).resolves.toBe(false);

        expect(mocks.deleteFile).not.toHaveBeenCalled();
        expect(mocks.snapshot).not.toHaveBeenCalled();
    });

    it("reports a missing deck file as an error", async () => {
        const { store } = await setup();
        vi.spyOn(useConfirmStore(), "ask").mockResolvedValue(true);
        const toast = vi.spyOn(useAppStore(), "pushToast");
        mocks.deleteFile.mockResolvedValue({ ok: false, error: "File not found" });

        await expect(store.remove(deviceOnlyIcon)).resolves.toBe(false);

        expect(toast).toHaveBeenCalledWith("error", "File not found");
    });
});
