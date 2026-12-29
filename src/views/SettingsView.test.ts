// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { nextTick } from "vue";
import { idleFirmwareState } from "@shared/firmware";
import type { FirmwareState } from "@shared/firmware";
import { useFirmwareStore } from "@/stores/firmwareStore";

const mocks = vi.hoisted(() => ({
    firmwareState: vi.fn(),
    firmwareCancel: vi.fn(),
    firmwareRetry: vi.fn(),
}));

vi.mock("@/ipc/client", () => ({
    settingsClient: {
        get: vi.fn(),
        set: vi.fn(),
        revealDataFolder: vi.fn(),
        openLogsFolder: vi.fn(),
    },
    firmwareClient: {
        state: mocks.firmwareState,
        check: vi.fn(),
        update: vi.fn(),
        flashLocal: vi.fn(),
        retry: mocks.firmwareRetry,
        cancel: mocks.firmwareCancel,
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
        mocks.firmwareState.mockReset().mockResolvedValue({ ok: true, data: idleFirmwareState() });
        mocks.firmwareCancel.mockReset().mockResolvedValue({ ok: true, data: idleFirmwareState() });
        mocks.firmwareRetry.mockReset().mockResolvedValue({ ok: true, data: idleFirmwareState() });
    });

    afterEach(() => {
        document.body.innerHTML = "";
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

    it("renders progress and cancel for a running local flash in Advanced", async () => {
        const image = {
            path: "/tmp/fw.bin",
            name: "fw.bin",
            size: 4096,
            address: 0x10000,
        };
        const writingState: FirmwareState = {
            ...idleFirmwareState(),
            phase: "writing",
            image,
            installedVersion: "0.4.0",
        };
        mocks.firmwareState.mockResolvedValue({ ok: true, data: writingState });
        const wrapper = await mountAt("advanced");
        const firmware = useFirmwareStore();
        firmware.progress = { percent: 42, writtenBytes: 42, totalBytes: 100 };
        await nextTick();

        expect(wrapper.find('[role="progressbar"]').exists()).toBe(true);
        expect(wrapper.text()).toContain("42%");
        expect(wrapper.text()).toContain("Writing the firmware. Do not unplug the deck.");
        expect(wrapper.text()).toContain("An update is running. Do not unplug the deck.");
        expect(wrapper.text()).toContain("fw.bin");

        firmware.state = { ...writingState, phase: "handoff" };
        await nextTick();
        const cancel = wrapper.findAll("button").find((button) => button.text() === "Cancel");
        expect(cancel).toBeDefined();
        await cancel!.trigger("click");
        await flushPromises();
        expect(mocks.firmwareCancel).toHaveBeenCalled();
        wrapper.unmount();
    });
});
