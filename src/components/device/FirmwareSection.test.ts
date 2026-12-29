// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { FirmwareErrorCodes, idleFirmwareState } from "@shared/firmware";
import type { FirmwareState } from "@shared/firmware";
import { DeviceState } from "@shared/ipc";

const mocks = vi.hoisted(() => ({
    state: vi.fn(),
    check: vi.fn(),
    update: vi.fn(),
    cancel: vi.fn(),
    retry: vi.fn(),
    flashLocal: vi.fn(),
    pushToast: vi.fn(),
    setDeviceStatus: vi.fn(),
}));

vi.mock("@/ipc/client", () => ({
    firmwareClient: {
        state: mocks.state,
        check: mocks.check,
        update: mocks.update,
        flashLocal: mocks.flashLocal,
        retry: mocks.retry,
        cancel: mocks.cancel,
    },
    usbClient: {
        status: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
    },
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
    useAppStore: () => ({
        pushToast: mocks.pushToast,
        setDeviceStatus: mocks.setDeviceStatus,
    }),
}));

import FirmwareSection from "./FirmwareSection.vue";
import { useConfirmStore } from "@/stores/confirmStore";
import { useFirmwareStore } from "@/stores/firmwareStore";
import { useUsbStore } from "@/stores/usbStore";

const RELEASE = {
    version: "0.5.0",
    notesUrl: "https://example.test/notes",
    publishedAt: "2026-10-26T02:51:50.000Z",
};

function firmwareState(overrides: Partial<FirmwareState> = {}): FirmwareState {
    return {
        ...idleFirmwareState(),
        installedVersion: "0.4.0",
        board: "WAVESHARE_ESP32_S3_TOUCH_LCD_4_3",
        release: {
            status: "available",
            latest: RELEASE,
            error: null,
        },
        ...overrides,
    };
}

function findButton(root: ParentNode, text: string): HTMLButtonElement {
    const button = Array.from(root.querySelectorAll("button")).find(
        (item) => item.textContent?.trim() === text,
    );
    if (button === undefined) {
        throw new Error(`No button with text ${text}`);
    }
    return button;
}

let wrapper: VueWrapper | null = null;

describe("FirmwareSection", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        mocks.state.mockReset().mockResolvedValue({ ok: true, data: firmwareState() });
        mocks.check.mockReset().mockResolvedValue({ ok: true, data: firmwareState() });
        mocks.update.mockReset().mockResolvedValue({
            ok: true,
            data: firmwareState({
                phase: "done",
                installedVersion: RELEASE.version,
                release: { status: "up-to-date", latest: RELEASE, error: null },
            }),
        });
        mocks.cancel.mockReset().mockResolvedValue({ ok: true, data: firmwareState() });
        mocks.retry.mockReset().mockResolvedValue({
            ok: true,
            data: firmwareState({ phase: "done", installedVersion: RELEASE.version }),
        });
        mocks.flashLocal.mockReset();
        mocks.pushToast.mockReset();
        mocks.setDeviceStatus.mockReset();
        useUsbStore().setStatus({ state: DeviceState.Connected, label: "Connected" });
    });

    afterEach(() => {
        wrapper?.unmount();
        wrapper = null;
        document.body.innerHTML = "";
    });

    it("shows the deck firmware version and release, and checks on request", async () => {
        wrapper = mount(FirmwareSection, { attachTo: document.body });
        await flushPromises();

        const text = wrapper.text();
        expect(text).toContain("Deck firmware");
        expect(text).toContain("0.4.0");
        expect(text).toContain("Waveshare ESP32-S3 Touch LCD 4.3");
        expect(text).toContain("0.5.0");
        expect(text).toContain("Version 0.5.0 is available.");
        expect(text).not.toContain("Local firmware image");

        findButton(wrapper.element, "Check for updates").click();
        await flushPromises();
        expect(mocks.check).toHaveBeenCalledWith({});
    });

    it("asks for confirmation before installing the release update", async () => {
        wrapper = mount(FirmwareSection, { attachTo: document.body });
        await flushPromises();
        const confirm = useConfirmStore();
        const firmware = useFirmwareStore();

        findButton(wrapper.element, "Update to 0.5.0").click();
        await flushPromises();
        expect(confirm.request?.title).toBe("Update to firmware 0.5.0?");
        expect(confirm.request?.danger).toBe(true);
        expect(mocks.update).not.toHaveBeenCalled();

        confirm.answer(false);
        await flushPromises();
        expect(mocks.update).not.toHaveBeenCalled();

        findButton(wrapper.element, "Update to 0.5.0").click();
        await flushPromises();
        confirm.answer(true);
        await flushPromises();
        expect(mocks.update).toHaveBeenCalledTimes(1);
        expect(firmware.state.installedVersion).toBe("0.5.0");
    });

    it("explains why an update cannot start while the deck is disconnected", async () => {
        useUsbStore().setStatus({ state: DeviceState.Disconnected, label: "Disconnected" });
        wrapper = mount(FirmwareSection, { attachTo: document.body });
        await flushPromises();
        expect(wrapper.text()).toContain("Connect the deck to update its firmware.");
        const updateButton = findButton(wrapper.element, "Update to 0.5.0");
        expect(updateButton.disabled).toBe(true);
    });

    it("shows progress without connection prompts while writing with the deck briefly offline", async () => {
        mocks.state.mockResolvedValue({
            ok: true,
            data: firmwareState({ phase: "writing" }),
        });
        useUsbStore().setStatus({ state: DeviceState.Disconnected, label: "Disconnected" });
        wrapper = mount(FirmwareSection, { attachTo: document.body });
        await flushPromises();

        const text = wrapper.text();
        expect(wrapper.find('[role="progressbar"]').exists()).toBe(true);
        expect(text).toContain("Writing the firmware. Do not unplug the deck.");
        expect(text).toContain("Firmware update in progress.");
        expect(text).toContain("An update is running. Do not unplug the deck.");
        expect(text).not.toContain("Not connected");
        expect(text).not.toContain("Connect the deck to update its firmware.");
        expect(text).not.toContain("ready to flash");
        expect(text).not.toContain("Update to 0.5.0");
    });

    it("offers cancel during the handoff", async () => {
        mocks.state.mockResolvedValue({
            ok: true,
            data: firmwareState({ phase: "handoff" }),
        });
        wrapper = mount(FirmwareSection, { attachTo: document.body });
        await flushPromises();
        expect(wrapper.text()).toContain("An update is running. Do not unplug the deck.");

        findButton(wrapper.element, "Cancel").click();
        await flushPromises();
        expect(mocks.cancel).toHaveBeenCalled();
    });

    it("offers retry after a retryable write failure", async () => {
        mocks.state.mockResolvedValue({
            ok: true,
            data: firmwareState({
                phase: "error",
                error: {
                    code: FirmwareErrorCodes.Write,
                    message: "Could not write the firmware.",
                    retryable: true,
                },
            }),
        });
        wrapper = mount(FirmwareSection, { attachTo: document.body });
        await flushPromises();
        expect(wrapper.text()).toContain("Could not write the firmware.");

        findButton(wrapper.element, "Retry").click();
        await flushPromises();
        expect(mocks.retry).toHaveBeenCalled();
    });

    it("does not ask to connect while a deck is connected and the check is pending", async () => {
        mocks.state.mockResolvedValue({
            ok: true,
            data: firmwareState({
                release: { status: "no-deck", latest: null, error: null },
            }),
        });
        wrapper = mount(FirmwareSection, { attachTo: document.body });
        await flushPromises();

        expect(wrapper.text()).toContain(
            "Check for updates to see if a newer release is available.",
        );
        expect(wrapper.text()).not.toContain("Connect the deck to check for updates.");
        expect(wrapper.text()).not.toContain("Checking for a newer release…");
    });
});
