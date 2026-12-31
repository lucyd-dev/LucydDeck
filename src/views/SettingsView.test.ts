// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { nextTick } from "vue";
import { idleFirmwareState } from "@shared/firmware";
import type { FirmwareState } from "@shared/firmware";
import { DEFAULT_APP_SETTINGS } from "@shared/settings";
import type { AppSettings } from "@shared/settings";
import type { SettingsSnapshot } from "@shared/ipc";
import { useFirmwareStore } from "@/stores/firmwareStore";
import { useSettingsStore } from "@/stores/settingsStore";

const mocks = vi.hoisted(() => ({
    firmwareState: vi.fn(),
    firmwareCancel: vi.fn(),
    firmwareRetry: vi.fn(),
    settingsGet: vi.fn(),
    settingsSet: vi.fn(),
}));

vi.mock("@/ipc/client", () => ({
    settingsClient: {
        get: mocks.settingsGet,
        set: mocks.settingsSet,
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

function snapshot(overrides: Partial<AppSettings> = {}, trayAvailable = true): SettingsSnapshot {
    return {
        settings: { ...DEFAULT_APP_SETTINGS, ...overrides },
        dataDir: "/tmp/lucyd",
        logsDir: "/tmp/lucyd/logs",
        version: "0.4.0",
        repository: "https://example.test",
        license: "MIT",
        trayAvailable,
    };
}

async function mountAt(section: string) {
    await useSettingsStore().init();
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
        mocks.settingsGet.mockReset().mockResolvedValue({ ok: true, data: snapshot() });
        mocks.settingsSet.mockReset().mockResolvedValue({ ok: true, data: snapshot() });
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

    it("no longer has a Firmware section and falls back to General for its old link", async () => {
        const wrapper = await mountAt("firmware");
        expect(wrapper.text()).toContain("Window and startup");
        expect(wrapper.text()).not.toContain("Deck firmware");
        expect(wrapper.text()).not.toContain("Firmware update");
        wrapper.unmount();
    });

    it("renders General with start at sign-in on by default and no close-to-tray toggle", async () => {
        const wrapper = await mountAt("general");

        expect(wrapper.text()).toContain("Window and startup");
        expect(wrapper.text()).toContain("Start when I sign in");
        expect(wrapper.text()).toContain("Opens in the tray.");
        expect(wrapper.text()).toContain("Closing the window keeps LucydDeck running in the tray.");
        expect(wrapper.text()).not.toContain("Keep running in the tray when the window is closed");
        expect(wrapper.text()).not.toContain("Close to tray");
        const switches = wrapper.findAll('[role="switch"]');
        expect(switches).toHaveLength(1);
        expect(switches[0]!.attributes("aria-checked")).toBe("true");
        expect(switches[0]!.attributes("disabled")).toBeUndefined();
        wrapper.unmount();
    });

    it("persists the start at sign-in toggle", async () => {
        mocks.settingsSet.mockResolvedValue({
            ok: true,
            data: snapshot({ launchAtLogin: false }),
        });
        const wrapper = await mountAt("general");
        const toggle = wrapper.find('[role="switch"]');
        await toggle.trigger("click");
        await flushPromises();

        expect(mocks.settingsSet).toHaveBeenCalledWith({ launchAtLogin: false });
        expect(wrapper.find('[role="switch"]').attributes("aria-checked")).toBe("false");
        wrapper.unmount();
    });

    it("explains the no-tray fallback without removing the start at sign-in option", async () => {
        mocks.settingsGet.mockResolvedValue({
            ok: true,
            data: snapshot({}, false),
        });
        const wrapper = await mountAt("general");

        expect(wrapper.text()).toContain(
            "The tray isn't available on this desktop, so closing the window quits LucydDeck.",
        );
        expect(wrapper.text()).toContain("Opens the window when you sign in.");
        const switches = wrapper.findAll('[role="switch"]');
        expect(switches).toHaveLength(1);
        expect(switches[0]!.attributes("disabled")).toBeUndefined();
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
