// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { idleFirmwareState } from "@shared/firmware";

vi.mock("@/ipc/client", () => ({
    settingsClient: {
        get: vi.fn(),
        set: vi.fn(),
        revealDataFolder: vi.fn(),
        openLogsFolder: vi.fn(),
    },
    firmwareClient: {
        state: vi.fn(async () => ({ ok: true, data: idleFirmwareState() })),
        check: vi.fn(),
        update: vi.fn(),
        flashLocal: vi.fn(),
        retry: vi.fn(),
        cancel: vi.fn(),
    },
    usbClient: { status: vi.fn(), connect: vi.fn(), disconnect: vi.fn() },
    syncClient: { execute: vi.fn() },
}));
vi.mock("@/ipc/events", () => ({
    on: () => 0,
    eventChannels: {
        usb: "usb",
        syncProgress: "sync:progress",
        firmwareState: "firmware:state",
        flashProgress: "flash:progress",
    },
}));
vi.mock("@/stores/appStore", () => ({
    useAppStore: () => ({ pushToast: vi.fn(), setDeviceStatus: vi.fn() }),
}));

import SettingsView from "./SettingsView.vue";

async function mountAt(section: string) {
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: "/settings", component: SettingsView }],
    });
    await router.push(`/settings?section=${section}`);
    await router.isReady();
    const wrapper = mount(SettingsView, { global: { plugins: [router] } });
    await flushPromises();
    return wrapper;
}

describe("SettingsView sections", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
    });

    it("keeps the local firmware image in Advanced", async () => {
        const wrapper = await mountAt("advanced");
        expect(wrapper.text()).toContain("Local firmware image");
        expect(wrapper.text()).toContain("Flash local image…");
        expect(wrapper.text()).not.toContain("Firmware update");
        expect(wrapper.text()).not.toContain("Deck firmware");
        wrapper.unmount();
    });

    it("no longer has a Firmware section and falls back for its old link", async () => {
        const wrapper = await mountAt("firmware");
        expect(wrapper.text()).toContain("Theme");
        expect(wrapper.text()).not.toContain("Deck firmware");
        expect(wrapper.text()).not.toContain("Firmware update");
        wrapper.unmount();
    });
});
