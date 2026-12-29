// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { idleFirmwareState } from "@shared/firmware";
import { emptyDiffPlan } from "@shared/sync";
import type { DeckSnapshot, InventoryRow } from "@shared/deckSnapshot";

const mocks = vi.hoisted(() => ({
    snapshot: vi.fn(),
    firmwareState: vi.fn(),
    firmwareCheck: vi.fn(),
    firmwareUpdate: vi.fn(),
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
        deleteFile: vi.fn(),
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
    on: () => 0,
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
        mocks.snapshot.mockReset().mockResolvedValue({ ok: true, data: snapshot() });
        mocks.firmwareState.mockReset().mockResolvedValue({
            ok: true,
            data: idleFirmwareState(),
        });
        mocks.firmwareCheck.mockReset();
        mocks.firmwareUpdate.mockReset();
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
