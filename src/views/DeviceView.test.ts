// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { idleFirmwareState } from "@shared/firmware";
import { DeviceState } from "@shared/ipc";
import { emptyDiffPlan } from "@shared/sync";
import type { DeckSnapshot, InventoryRow } from "@shared/deckSnapshot";

const mocks = vi.hoisted(() => ({
    listeners: new Map<string, Array<(payload: unknown) => void>>(),
    snapshot: vi.fn(),
    firmwareState: vi.fn(),
    firmwareCheck: vi.fn(),
    firmwareUpdate: vi.fn(),
    deleteFile: vi.fn(),
    pushToast: vi.fn(),
    setDeviceStatus: vi.fn(),
}));

vi.mock("@/ipc/client", () => ({
    storageClient: {
        listProfiles: vi.fn(async () => ({ ok: true, data: [] })),
        listPages: vi.fn(async () => ({ ok: true, data: [] })),
        loadPage: vi.fn(),
        savePage: vi.fn(),
        scanReferences: vi.fn(),
    },
    iconsClient: {
        list: vi.fn(async () => ({ ok: true, data: [] })),
        preview: vi.fn(),
    },
    deleteClient: { page: vi.fn(), icon: vi.fn(), profile: vi.fn() },
    syncClient: { execute: vi.fn() },
    usbClient: {
        status: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
        deleteFile: mocks.deleteFile,
    },
    deckClient: { snapshot: mocks.snapshot },
    firmwareClient: {
        state: mocks.firmwareState,
        check: mocks.firmwareCheck,
        update: mocks.firmwareUpdate,
        flashLocal: vi.fn(),
        retry: vi.fn(),
        cancel: vi.fn(),
    },
}));
vi.mock("@/ipc/events", () => ({
    on: (channel: string, handler: (payload: unknown) => void) => {
        const list = mocks.listeners.get(channel) ?? [];
        list.push(handler);
        mocks.listeners.set(channel, list);
        return list.length;
    },
    eventChannels: {
        toast: "toast",
        usb: "usb",
        syncProgress: "sync:progress",
        plugin: "plugin",
        firmwareState: "firmware:state",
        flashProgress: "flash:progress",
    },
}));
vi.mock("@/stores/appStore", () => ({
    useAppStore: () => ({
        pushToast: mocks.pushToast,
        setDeviceStatus: mocks.setDeviceStatus,
    }),
}));

import DeviceView from "./DeviceView.vue";
import { useConfirmStore } from "@/stores/confirmStore";
import { useDeviceStore } from "@/stores/deviceStore";
import { useUsbStore } from "@/stores/usbStore";

const ICON_ROW: InventoryRow = {
    key: "icon:github",
    kind: "icon",
    name: "github",
    state: "in-sync",
    localHash: "1",
    deviceHash: "1",
};

function snapshot(overrides: Partial<DeckSnapshot> = {}): DeckSnapshot {
    return {
        info: null,
        device: { profiles: [], icons: [] },
        library: { profiles: [], icons: [] },
        inventory: [],
        plan: emptyDiffPlan(),
        planError: null,
        planId: null,
        ...overrides,
    };
}

function emit(channel: string, payload: unknown): void {
    for (const listener of [...(mocks.listeners.get(channel) ?? [])]) {
        listener(payload);
    }
}

async function mountAt(section: string) {
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: "/device", component: DeviceView }],
    });
    await router.push(`/device?section=${section}`);
    await router.isReady();
    const wrapper = mount(DeviceView, { global: { plugins: [router] } });
    await flushPromises();
    await flushPromises();
    return wrapper;
}

describe("DeviceView sections and copy", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        mocks.listeners.clear();
        mocks.snapshot.mockReset().mockResolvedValue({ ok: true, data: snapshot() });
        mocks.firmwareState.mockReset().mockResolvedValue({
            ok: true,
            data: idleFirmwareState(),
        });
        mocks.firmwareCheck.mockReset().mockResolvedValue({
            ok: true,
            data: idleFirmwareState(),
        });
        mocks.firmwareUpdate.mockReset();
        mocks.deleteFile.mockReset().mockResolvedValue({ ok: true, data: undefined });
        mocks.pushToast.mockReset();
        mocks.setDeviceStatus.mockReset();
    });

    it("keeps the #32 plan error visible in Review", async () => {
        mocks.snapshot.mockResolvedValue({
            ok: true,
            data: snapshot({
                plan: null,
                planError: "Page main/0.json could not be read: invalid JSON",
            }),
        });
        const wrapper = await mountAt("review");
        expect(wrapper.text()).toContain("Review unavailable");
        expect(wrapper.text()).toContain("Page main/0.json could not be read: invalid JSON");
        expect(wrapper.text()).not.toContain("operation(s)");
        wrapper.unmount();
    });

    it("renders the Firmware section inside Device", async () => {
        mocks.firmwareState.mockResolvedValue({
            ok: true,
            data: {
                ...idleFirmwareState(),
                installedVersion: "0.4.0",
                board: "WAVESHARE_ESP32_S3_TOUCH_LCD_4_3",
                release: {
                    status: "available",
                    latest: {
                        version: "0.5.0",
                        notesUrl: "https://example.test/notes",
                        publishedAt: null,
                    },
                    error: null,
                },
            },
        });
        const wrapper = await mountAt("firmware");
        expect(wrapper.text()).toContain("Deck firmware");
        expect(wrapper.text()).toContain("Deck firmware version");
        expect(wrapper.text()).toContain("0.4.0");
        expect(wrapper.text()).toContain("Firmware update");
        expect(wrapper.text()).toContain("Update to 0.5.0");
        expect(wrapper.text()).not.toContain("Local firmware image");
        wrapper.unmount();
    });

    it("shows firmware version and deck model without protocol details", async () => {
        mocks.snapshot.mockResolvedValue({
            ok: true,
            data: snapshot({
                info: {
                    firmwareVersion: "0.4.0",
                    protocolVersion: "1",
                    board: "WAVESHARE_ESP32_S3_TOUCH_LCD_4_3",
                    freeSpaceKb: 2048,
                },
            }),
        });
        const wrapper = await mountAt("info");
        expect(wrapper.text()).toContain("Deck firmware version");
        expect(wrapper.text()).toContain("Deck model");
        expect(wrapper.text()).toContain("Waveshare ESP32-S3 Touch LCD 4.3");
        expect(wrapper.text()).not.toContain("Protocol");
        wrapper.unmount();
    });

    it("renders the active profile and page in Device → Info", async () => {
        mocks.snapshot.mockResolvedValue({
            ok: true,
            data: snapshot({
                info: {
                    firmwareVersion: "0.4.0",
                    protocolVersion: "1",
                    board: "WAVESHARE_ESP32_S3_TOUCH_LCD_4_3",
                    freeSpaceKb: 2048,
                },
                active: { profile: "Default", page: "2" },
            }),
        });
        useUsbStore().setStatus({ state: DeviceState.Connected, label: "Connected" });
        const wrapper = await mountAt("info");
        expect(wrapper.text()).toContain("Showing on deck");
        expect(wrapper.text()).toContain("Default · Page 3");
        wrapper.unmount();
    });

    it("recovers the active state and clears the stale banner after a flash ends", async () => {
        const info = {
            firmwareVersion: "0.4.0",
            protocolVersion: "1",
            board: "WAVESHARE_ESP32_S3_TOUCH_LCD_4_3",
            freeSpaceKb: 2048,
        };
        const usb = useUsbStore();
        usb.setStatus({ state: DeviceState.Connected, label: "Connected" });
        mocks.snapshot.mockResolvedValue({
            ok: true,
            data: snapshot({
                info,
                inventory: [ICON_ROW],
                active: { profile: "Default", page: "0" },
            }),
        });
        const wrapper = await mountAt("info");
        expect(wrapper.text()).toContain("Showing on deck");
        expect(wrapper.text()).toContain("Default · Page 1");

        // The deck returns from the bootloader while the firmware lock is held,
        // so the reconnect refresh is refused as busy.
        emit("firmware:state", { ...idleFirmwareState(), phase: "returning" });
        await flushPromises();
        usb.setStatus({ state: DeviceState.Disconnected, label: "Disconnected" });
        await flushPromises();
        mocks.snapshot.mockResolvedValueOnce({
            ok: false,
            code: "DEVICE_BUSY",
            error: "A firmware operation is already running. Wait for it to finish.",
        });
        usb.setStatus({ state: DeviceState.Connected, label: "Connected" });
        await flushPromises();
        await flushPromises();
        expect(mocks.snapshot).toHaveBeenCalledTimes(2);
        expect(wrapper.text()).toContain("The deck disconnected. Showing the last files");
        expect(wrapper.text()).not.toContain("Showing on deck");

        // Still inside the running operation: no extra refresh.
        emit("firmware:state", { ...idleFirmwareState(), phase: "writing" });
        await flushPromises();
        expect(mocks.snapshot).toHaveBeenCalledTimes(2);

        mocks.snapshot.mockResolvedValueOnce({
            ok: true,
            data: snapshot({
                info,
                inventory: [ICON_ROW],
                active: { profile: "Default", page: "1" },
            }),
        });
        emit("firmware:state", {
            ...idleFirmwareState(),
            phase: "done",
            installedVersion: "0.4.0",
        });
        await flushPromises();
        await flushPromises();

        expect(mocks.snapshot).toHaveBeenCalledTimes(3);
        expect(wrapper.text()).toContain("Showing on deck");
        expect(wrapper.text()).toContain("Default · Page 2");
        expect(wrapper.text()).not.toContain("The deck disconnected. Showing the last files");
        wrapper.unmount();
    });

    it("uses user-facing copy for the deck files comparison", async () => {
        mocks.snapshot.mockResolvedValue({
            ok: true,
            data: snapshot({ inventory: [ICON_ROW] }),
        });
        const wrapper = await mountAt("files");
        const text = wrapper.text();
        expect(text).toContain("Files on the deck");
        expect(text).toContain("Library copy");
        expect(text).toContain("Deck copy");
        expect(text).toContain("only in library");
        expect(text).toContain("only on deck");
        expect(text).not.toContain("Inventory");
        expect(text).not.toContain("CRC32");
        wrapper.unmount();
    });

    it("renders Review groups, warnings and footer from reviewRows", async () => {
        mocks.snapshot.mockResolvedValue({
            ok: true,
            data: snapshot({
                inventory: [ICON_ROW],
                plan: {
                    ...emptyDiffPlan(),
                    profilesToCreate: ["work"],
                    profileRenames: [{ from: "old", to: "new" }],
                    pagesToUpload: [{ profile: "main", id: "0" }],
                    iconsToUpload: [{ name: "github" }],
                    pagesToDelete: [{ profile: "gaming", id: "3" }],
                    profilesToDelete: ["stale"],
                    profileRenameFallback: "Ambiguous rename fallback.",
                    missingIcons: [{ name: "camera" }],
                    missingPluginCommands: ["hello:greet"],
                    setActiveProfile: "work",
                },
            }),
        });
        const wrapper = await mountAt("review");
        const text = wrapper.text();
        expect(text).toContain("Profiles to create");
        expect(text).toContain("work");
        expect(text).toContain("old → new");
        expect(text).toContain("Pages to send");
        expect(text).toContain("main / Page 1");
        expect(text).toContain("Icons to send");
        expect(text).toContain("Files and profiles to remove");
        expect(text).toContain("gaming / Page 4");
        expect(text).toContain("Profile “stale”");
        expect(text).toContain("Ambiguous rename fallback.");
        expect(text).toContain(
            "Missing icons: camera. Add them in Deck before syncing the pages that use them.",
        );
        expect(text).toContain("Some steps on your pages belong to a plugin that is not installed");
        expect(text).toContain("1 item already matches and stay untouched.");
        expect(text).toContain("2 items that are only on the deck are removed by this sync.");
        expect(text).toContain("5 changes");
        expect(text).toContain("The deck profile is renamed in place, so its pages stay intact.");
        expect(text).toContain("The deck switches to profile");
        expect(text).toContain("work");
        wrapper.unmount();
    });

    it("renders inventory states, summary badges and the device-only note", async () => {
        const rows: InventoryRow[] = [
            {
                key: "profile:main",
                kind: "profile",
                name: "main",
                state: "in-sync",
                localHash: "1",
                deviceHash: "1",
            },
            {
                key: "page:main:0",
                kind: "page",
                name: "Page 1",
                profile: "main",
                pageId: "0",
                state: "out-of-sync",
                localHash: "2",
                deviceHash: "3",
            },
            {
                key: "icon:stale",
                kind: "icon",
                name: "stale",
                state: "device-only",
                localHash: null,
                deviceHash: "4",
            },
        ];
        mocks.snapshot.mockResolvedValue({
            ok: true,
            data: snapshot({
                inventory: rows,
                library: { profiles: [{ name: "main", pages: [] }], icons: [] },
            }),
        });
        const wrapper = await mountAt("files");
        const text = wrapper.text();
        expect(text).toContain("In sync");
        expect(text).toContain("Changed");
        expect(text).toContain("Only on deck");
        expect(text).toContain("1 only on deck");
        expect(text).toContain("1 changed");
        expect(text).toContain("1 file exists only on the deck.");
        expect(wrapper.find('button[aria-label="Delete stale from deck"]').exists()).toBe(true);
        wrapper.unmount();
    });

    it("confirms a deck-only file remove from Device → Files with the shared copy", async () => {
        const row: InventoryRow = {
            key: "icon:stale",
            kind: "icon",
            name: "stale",
            state: "device-only",
            localHash: null,
            deviceHash: "1",
        };
        mocks.snapshot.mockResolvedValue({ ok: true, data: snapshot({ inventory: [row] }) });
        const router = createRouter({
            history: createMemoryHistory(),
            routes: [{ path: "/device", component: DeviceView }],
        });
        await router.push("/device?section=files");
        await router.isReady();
        const wrapper = mount(DeviceView, { global: { plugins: [router] } });
        await flushPromises();
        await flushPromises();
        const usb = useUsbStore();
        usb.setStatus({ state: DeviceState.Connected, label: "Connected" });
        await flushPromises();
        await flushPromises();
        const ask = vi.spyOn(useConfirmStore(), "ask").mockResolvedValue(true);
        const deleteButton = wrapper.find('button[aria-label="Delete stale from deck"]');
        expect(deleteButton.exists()).toBe(true);
        await deleteButton.trigger("click");
        await flushPromises();

        expect(ask).toHaveBeenCalledWith({
            title: "Delete from deck",
            message: 'Delete "stale" from the deck? Your library is not changed.',
            confirmLabel: "Delete from deck",
            danger: true,
        });
        expect(mocks.deleteFile).toHaveBeenCalledWith({ kind: "icon", name: "stale" });
        expect(useDeviceStore().deletingKey).toBeNull();
        wrapper.unmount();
    });

    it("shows local page names and the Page N fallback with delete labels", async () => {
        const rows: InventoryRow[] = [
            {
                key: "profile:main",
                kind: "profile",
                name: "main",
                state: "in-sync",
                localHash: "1",
                deviceHash: "1",
            },
            {
                key: "page:main:0",
                kind: "page",
                name: "Focus",
                profile: "main",
                pageId: "0",
                state: "out-of-sync",
                localHash: "2",
                deviceHash: "3",
            },
            {
                key: "page:main:4",
                kind: "page",
                name: "Page 5",
                profile: "main",
                pageId: "4",
                state: "device-only",
                localHash: null,
                deviceHash: "4",
            },
        ];
        mocks.snapshot.mockResolvedValue({
            ok: true,
            data: snapshot({
                inventory: rows,
                library: {
                    profiles: [{ name: "main", pages: [{ id: "0", name: "Focus", hash: 2 }] }],
                    icons: [],
                },
                plan: {
                    ...emptyDiffPlan(),
                    pagesToUpload: [{ profile: "main", id: "0" }],
                },
            }),
        });
        const wrapper = await mountAt("files");
        const text = wrapper.text();
        expect(text).toContain("Focus");
        expect(text).toContain("Page 5");
        expect(wrapper.find('button[aria-label="Delete Page 5 from deck"]').exists()).toBe(true);
        wrapper.unmount();

        const reviewWrapper = await mountAt("review");
        expect(reviewWrapper.text()).toContain("main / Focus");
        reviewWrapper.unmount();
    });

    it("shows a loading state before the first deck information arrives", async () => {
        let resolveSnapshot: (value: { ok: true; data: DeckSnapshot }) => void = () => {};
        mocks.snapshot.mockReturnValueOnce(
            new Promise((resolve) => {
                resolveSnapshot = resolve;
            }),
        );
        const router = createRouter({
            history: createMemoryHistory(),
            routes: [{ path: "/device", component: DeviceView }],
        });
        await router.push("/device?section=info");
        await router.isReady();
        const wrapper = mount(DeviceView, { global: { plugins: [router] } });
        await flushPromises();

        expect(wrapper.text()).toContain("Loading deck information…");
        expect(wrapper.text()).not.toContain("No deck information yet");

        resolveSnapshot({
            ok: true,
            data: snapshot({
                info: {
                    firmwareVersion: "0.4.0",
                    protocolVersion: "1",
                    board: "WAVESHARE_ESP32_S3_TOUCH_LCD_4_3",
                    freeSpaceKb: 2048,
                },
            }),
        });
        await flushPromises();
        await flushPromises();
        expect(wrapper.text()).not.toContain("Loading deck information…");
        expect(wrapper.text()).toContain("Deck firmware version");
        wrapper.unmount();
    });
});
