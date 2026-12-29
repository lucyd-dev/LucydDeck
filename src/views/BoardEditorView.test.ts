// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";

const mocks = vi.hoisted(() => ({
    savePage: vi.fn(),
    loadPage: vi.fn(),
    listPages: vi.fn(),
    listProfiles: vi.fn(),
    iconsList: vi.fn(),
    iconsPreview: vi.fn(),
    pushToast: vi.fn(),
}));

vi.mock("@/ipc/client", () => ({
    storageClient: {
        savePage: mocks.savePage,
        loadPage: mocks.loadPage,
        listPages: mocks.listPages,
        listProfiles: mocks.listProfiles,
    },
    iconsClient: { list: mocks.iconsList, preview: mocks.iconsPreview },
    usbClient: { status: vi.fn(), connect: vi.fn(), disconnect: vi.fn() },
    syncClient: { reconcile: vi.fn(), execute: vi.fn() },
}));
vi.mock("@/ipc/events", () => ({
    on: () => 0,
    eventChannels: {
        toast: "toast",
        usb: "usb",
        syncProgress: "sync:progress",
        plugin: "plugin",
        firmwareState: "firmware",
        flashProgress: "flash",
    },
}));
vi.mock("@/stores/appStore", () => ({
    useAppStore: () => ({ pushToast: mocks.pushToast, setDeviceStatus: vi.fn() }),
}));

import BoardEditorView from "./BoardEditorView.vue";
import { useConfirmStore } from "@/stores/confirmStore";
import { useProfileStore } from "@/stores/profileStore";

let wrapper: VueWrapper | null = null;

async function setupStore(buttons?: Record<string, { label?: string; click: string[] }>) {
    mocks.listProfiles.mockResolvedValue({
        ok: true,
        data: [{ name: "main", isDefault: true }],
    });
    mocks.listPages.mockResolvedValue({ ok: true, data: [{ id: "0", mtimeMs: 1000 }] });
    mocks.loadPage.mockResolvedValue({
        ok: true,
        data: {
            buttons: buttons ?? {
                "0": { label: "Source", click: [] },
                "1": { label: "Target", click: [] },
                "5": { click: [] },
            },
        },
    });
    const profile = useProfileStore();
    await profile.intents.init();
    profile.intents.selectKey("0");
    return profile;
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

function pressShortcut(target: EventTarget, key: string, modifiers: KeyboardEventInit = {}): void {
    target.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers }),
    );
}

describe("BoardEditorView interactions", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        mocks.savePage.mockReset().mockResolvedValue({ ok: true, data: undefined });
        mocks.loadPage.mockReset().mockResolvedValue({ ok: true, data: { buttons: {} } });
        mocks.listPages.mockReset().mockResolvedValue({ ok: true, data: [] });
        mocks.listProfiles.mockReset().mockResolvedValue({ ok: true, data: [] });
        mocks.iconsList.mockReset().mockResolvedValue({ ok: true, data: [] });
        mocks.iconsPreview.mockReset().mockResolvedValue({ ok: true, data: null });
        mocks.pushToast.mockReset();
    });

    afterEach(() => {
        wrapper?.unmount();
        wrapper = null;
        document.body.innerHTML = "";
    });

    it("shows the save status in the editor chrome without an inspector", async () => {
        const profile = await setupStore();
        wrapper = mount(BoardEditorView, { attachTo: document.body });
        expect(wrapper.find(".inspector-panel").exists()).toBe(false);
        expect(wrapper.find(".save-indicator").text()).toContain("Saved");

        profile.intents.setLabel("Changed");
        await flushPromises();
        expect(wrapper.find(".save-indicator").text()).toContain("Unsaved");

        await profile.intents.saveNow();
        await flushPromises();
        expect(wrapper.find(".save-indicator").text()).toContain("Saved");
    });

    it("keeps native shortcuts in inputs and dialogs while body shortcuts edit the page", async () => {
        const profile = await setupStore({
            "0": { label: "Initial", click: [] },
            "1": { label: "Target", click: [] },
            "5": { click: [] },
        });
        profile.intents.setLabel("Source");
        wrapper = mount(BoardEditorView, { attachTo: document.body });

        const input = document.createElement("input");
        document.body.appendChild(input);
        pressShortcut(input, "z", { ctrlKey: true });
        await flushPromises();
        expect(profile.editor.page.buttons["0"]?.label).toBe("Source");
        input.remove();

        const dialog = document.createElement("div");
        dialog.setAttribute("role", "dialog");
        const dialogButton = document.createElement("button");
        dialog.appendChild(dialogButton);
        document.body.appendChild(dialog);
        pressShortcut(dialogButton, "z", { ctrlKey: true });
        await flushPromises();
        expect(profile.editor.page.buttons["0"]?.label).toBe("Source");
        dialog.remove();

        pressShortcut(document.body, "z", { ctrlKey: true });
        await flushPromises();
        expect(profile.editor.page.buttons["0"]?.label).toBe("Initial");
    });

    it("moves or swaps a key from the toolbar dialog with an explicit swap", async () => {
        const profile = await setupStore();
        wrapper = mount(BoardEditorView, { attachTo: document.body });

        findButton(wrapper.element, "Move key").click();
        await flushPromises();
        const panel = document.body.querySelector<HTMLElement>(".ui-dialog__panel");
        expect(panel?.textContent).toContain("Move key 1");
        const select = panel!.querySelector<HTMLSelectElement>("select")!;
        select.value = "1";
        select.dispatchEvent(new Event("change", { bubbles: true }));
        await flushPromises();
        expect(findButton(panel!, "Swap keys")).toBeDefined();
        findButton(panel!, "Cancel").click();
        await flushPromises();
        expect(profile.editor.page.buttons["0"]?.label).toBe("Source");
        expect(profile.editor.page.buttons["1"]?.label).toBe("Target");

        findButton(wrapper.element, "Move key").click();
        await flushPromises();
        const swapPanel = document.body.querySelector<HTMLElement>(".ui-dialog__panel")!;
        const swapSelect = swapPanel.querySelector<HTMLSelectElement>("select")!;
        swapSelect.value = "1";
        swapSelect.dispatchEvent(new Event("change", { bubbles: true }));
        await flushPromises();
        findButton(swapPanel, "Swap keys").click();
        await flushPromises();
        expect(profile.editor.page.buttons["0"]?.label).toBe("Target");
        expect(profile.editor.page.buttons["1"]?.label).toBe("Source");

        findButton(wrapper.element, "Move key").click();
        await flushPromises();
        const movePanel = document.body.querySelector<HTMLElement>(".ui-dialog__panel")!;
        const moveSelect = movePanel.querySelector<HTMLSelectElement>("select")!;
        moveSelect.value = "5";
        moveSelect.dispatchEvent(new Event("change", { bubbles: true }));
        await flushPromises();
        findButton(movePanel, "Move key").click();
        await flushPromises();
        expect(profile.editor.page.buttons["1"]).toBeUndefined();
        expect(profile.editor.page.buttons["5"]?.label).toBe("Source");
    });

    it("asks before pasting over occupied keys from the toolbar and the shortcut", async () => {
        const profile = await setupStore();
        expect(profile.intents.copySelection()).toBe(true);
        profile.intents.selectKey("1");
        wrapper = mount(BoardEditorView, { attachTo: document.body });
        const confirm = useConfirmStore();

        findButton(wrapper.element, "Paste").click();
        await flushPromises();
        expect(confirm.request?.title).toBe("Replace keys with pasted content?");
        confirm.answer(false);
        await flushPromises();
        expect(profile.editor.page.buttons["1"]?.label).toBe("Target");

        pressShortcut(document.body, "v", { ctrlKey: true });
        await flushPromises();
        expect(confirm.request?.title).toBe("Replace keys with pasted content?");
        confirm.answer(true);
        await flushPromises();
        expect(profile.editor.page.buttons["1"]?.label).toBe("Source");
    });
});
