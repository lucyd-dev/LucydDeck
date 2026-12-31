// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import type { PluginMeta } from "@shared/ipc";

const mocks = vi.hoisted(() => ({
    pushToast: vi.fn(),
    scanReferences: vi.fn(),
    pluginList: vi.fn(),
    pluginLogs: vi.fn(),
    pluginRemove: vi.fn(),
}));

vi.mock("@/ipc/client", () => ({
    pluginsClient: {
        list: mocks.pluginList,
        inspect: vi.fn(),
        install: vi.fn(),
        setEnabled: vi.fn(),
        restart: vi.fn(),
        remove: mocks.pluginRemove,
        getConfig: vi.fn(),
        setConfig: vi.fn(),
        logs: mocks.pluginLogs,
        invoke: vi.fn(),
    },
    storageClient: {
        scanReferences: mocks.scanReferences,
    },
}));
vi.mock("@/ipc/events", () => ({
    on: () => 0,
    eventChannels: { plugin: "plugin:event", toast: "toast" },
}));
vi.mock("@/stores/appStore", () => ({
    useAppStore: () => ({ pushToast: mocks.pushToast }),
}));

import PluginsView from "./PluginsView.vue";
import { usePluginStore } from "@/stores/pluginStore";

function meta(overrides: Partial<PluginMeta> = {}): PluginMeta {
    return {
        handle: "hello",
        name: "Hello",
        description: "Example",
        version: "1.0.0",
        apiVersion: 1,
        iconDataUrl: null,
        enabled: true,
        status: "running",
        error: null,
        commands: [{ name: "greet", title: "Say hello" }],
        hasConfig: true,
        ...overrides,
    };
}

let wrapper: VueWrapper | null = null;

describe("PluginsView removal dialog", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.clearAllMocks();
        mocks.pluginList.mockResolvedValue({ ok: true, data: [meta()] });
        mocks.scanReferences.mockResolvedValue({
            ok: true,
            data: { hits: [{ profile: "main", pageId: "0" }], partial: false },
        });
        mocks.pluginRemove.mockResolvedValue({ ok: true, data: null });
        mocks.pluginLogs.mockResolvedValue({
            ok: true,
            data: { handle: "hello", entries: [], dropped: 0 },
        });
    });

    afterEach(() => {
        wrapper?.unmount();
        wrapper = null;
        document.body.innerHTML = "";
    });

    it("renders the removal dialog from the store projection and closes on success", async () => {
        wrapper = mount(PluginsView, { attachTo: document.body });
        await flushPromises();

        const remove = wrapper.find('button[aria-label="Remove Hello"]');
        expect(remove.exists()).toBe(true);
        await remove.trigger("click");
        await flushPromises();

        const dialog = document.body.querySelector<HTMLElement>(".ui-dialog__panel");
        expect(dialog?.textContent).toContain("Remove Hello?");
        expect(dialog?.textContent).toContain(
            "This plugin and its configuration will be removed. This cannot be undone.",
        );
        expect(dialog?.textContent).toContain(
            "1 page still runs this plugin's commands: main / Page 1.",
        );

        const confirm = Array.from(dialog!.querySelectorAll("button")).find(
            (button) => button.textContent?.trim() === "Remove",
        );
        confirm!.click();
        await flushPromises();

        expect(mocks.pluginRemove).toHaveBeenCalledWith("hello");
        expect(document.body.querySelector(".ui-dialog__panel")).toBeNull();
        expect(mocks.pushToast).toHaveBeenCalledWith("success", "Removed Hello");
    });

    it("opens the log dialog from the card and returns focus to Logs on Escape", async () => {
        wrapper = mount(PluginsView, { attachTo: document.body });
        await flushPromises();

        const triggers = wrapper
            .findAll("button")
            .filter((button) => button.text().trim() === "Logs");
        expect(triggers).toHaveLength(1);
        triggers[0]!.element.focus();
        await triggers[0]!.trigger("click");
        await flushPromises();

        expect(mocks.pluginLogs).toHaveBeenCalledWith("hello");
        const panel = document.body.querySelector<HTMLElement>(".ui-dialog__panel")!;
        expect(panel.textContent).toContain("Hello logs");
        expect(panel.textContent).toContain("Messages from this plugin in this session.");
        expect(document.activeElement).toBe(
            panel.querySelector('input[type="search"][aria-label="Search logs"]'),
        );

        panel.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
        await flushPromises();
        expect(document.body.querySelector(".ui-dialog__panel")).toBeNull();
        expect(document.activeElement).toBe(triggers[0]!.element);
    });

    it("closes the log dialog and clears its entries when the plugin is removed", async () => {
        wrapper = mount(PluginsView, { attachTo: document.body });
        await flushPromises();
        const logsButton = wrapper
            .findAll("button")
            .find((button) => button.text().trim() === "Logs")!;
        await logsButton.trigger("click");
        await flushPromises();
        expect(document.body.textContent).toContain("Hello logs");

        mocks.pluginList.mockResolvedValue({ ok: true, data: [] });
        await wrapper.find('button[aria-label="Remove Hello"]').trigger("click");
        await flushPromises();
        const confirm = Array.from(document.body.querySelectorAll("button")).find(
            (button) => button.textContent?.trim() === "Remove",
        );
        confirm!.click();
        await flushPromises();

        expect(mocks.pluginRemove).toHaveBeenCalledWith("hello");
        expect(document.body.textContent).not.toContain("Hello logs");
        expect(usePluginStore().logEntries.hello).toBeUndefined();

        mocks.pluginList.mockResolvedValue({ ok: true, data: [meta()] });
        await usePluginStore().refresh();
        await flushPromises();
        expect(document.body.textContent).not.toContain("Hello logs");
    });

    it("offers Logs on stopped, failed and disabled plugin cards", async () => {
        mocks.pluginList.mockResolvedValue({
            ok: true,
            data: [
                meta({ handle: "off", name: "Off", enabled: false, status: "stopped" }),
                meta({ handle: "bad", name: "Bad", status: "failed", error: "boom" }),
                meta({ handle: "on", name: "On", status: "running" }),
            ],
        });
        wrapper = mount(PluginsView, { attachTo: document.body });
        await flushPromises();

        const logsButtons = wrapper
            .findAll("button")
            .filter((button) => button.text().trim() === "Logs");
        expect(logsButtons).toHaveLength(3);
    });

    it("keeps the dialog open with its notes after a failed removal", async () => {
        mocks.pluginRemove.mockResolvedValue({ ok: false, error: "still running" });
        wrapper = mount(PluginsView, { attachTo: document.body });
        await flushPromises();

        await wrapper.find('button[aria-label="Remove Hello"]').trigger("click");
        await flushPromises();
        const dialog = document.body.querySelector<HTMLElement>(".ui-dialog__panel")!;
        const confirm = Array.from(dialog.querySelectorAll("button")).find(
            (button) => button.textContent?.trim() === "Remove",
        )!;
        confirm.click();
        await flushPromises();

        expect(usePluginStore().removal?.notes).toEqual([
            "1 page still runs this plugin's commands: main / Page 1.",
        ]);
        expect(document.body.querySelector(".ui-dialog__panel")?.textContent).toContain(
            "Remove Hello?",
        );
        expect(mocks.pushToast).toHaveBeenCalledWith("error", "still running");
    });
});
