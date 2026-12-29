// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import type { PluginMeta } from "@shared/ipc";

const mocks = vi.hoisted(() => ({
    pushToast: vi.fn(),
    scanReferences: vi.fn(),
    pluginList: vi.fn(),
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
