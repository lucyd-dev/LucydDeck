// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";

const mocks = vi.hoisted(() => ({
    savePage: vi.fn(),
    loadPage: vi.fn(),
    listPages: vi.fn(),
    listProfiles: vi.fn(),
    duplicatePage: vi.fn(),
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
        duplicatePage: mocks.duplicatePage,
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

function pressEvent(
    target: EventTarget,
    key: string,
    modifiers: KeyboardEventInit = {},
): KeyboardEvent {
    const event = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...modifiers,
    });
    target.dispatchEvent(event);
    return event;
}

function pressShortcut(target: EventTarget, key: string, modifiers: KeyboardEventInit = {}): void {
    pressEvent(target, key, modifiers);
}

async function setupPagesStore(
    files: Record<
        string,
        { name?: string; buttons: Record<string, { label?: string; click: string[] }> }
    >,
    pages: Array<{ id: string; mtimeMs?: number; name?: string }>,
) {
    mocks.listProfiles.mockResolvedValue({
        ok: true,
        data: [{ name: "main", isDefault: true }],
    });
    mocks.listPages.mockImplementation(async () => ({ ok: true, data: pages }));
    mocks.loadPage.mockImplementation(async (_profile: string, id: string) => ({
        ok: true,
        data: JSON.parse(JSON.stringify(files[id] ?? { buttons: {} })),
    }));
    mocks.savePage.mockImplementation(
        async (
            _profile: string,
            id: string,
            page: { buttons: Record<string, unknown>; name?: string },
        ) => {
            files[id] = JSON.parse(JSON.stringify(page));
            if (!pages.some((item) => item.id === id)) {
                pages.push({ id, mtimeMs: 5000 });
            }
            return { ok: true, data: undefined };
        },
    );
    const profile = useProfileStore();
    await profile.intents.init();
    return profile;
}

describe("BoardEditorView interactions", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        mocks.savePage.mockReset().mockResolvedValue({ ok: true, data: undefined });
        mocks.loadPage.mockReset().mockResolvedValue({ ok: true, data: { buttons: {} } });
        mocks.listPages.mockReset().mockResolvedValue({ ok: true, data: [] });
        mocks.listProfiles.mockReset().mockResolvedValue({ ok: true, data: [] });
        mocks.duplicatePage.mockReset();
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

    it("handles Delete, Backspace, Escape and Ctrl/Cmd+A only with a valid board state", async () => {
        const profile = await setupPagesStore(
            {
                "0": {
                    buttons: {
                        "0": { label: "A", click: [] },
                        "1": { label: "B", click: [] },
                        "2": { click: [] },
                    },
                },
            },
            [{ id: "0", mtimeMs: 1000 }],
        );
        wrapper = mount(BoardEditorView, { attachTo: document.body });

        // No selection: Delete, Backspace and Escape are not handled.
        expect(pressEvent(document.body, "Delete").defaultPrevented).toBe(false);
        expect(pressEvent(document.body, "Backspace").defaultPrevented).toBe(false);
        expect(pressEvent(document.body, "Escape").defaultPrevented).toBe(false);

        const selectAll = pressEvent(document.body, "a", { ctrlKey: true });
        await flushPromises();
        expect(selectAll.defaultPrevented).toBe(true);
        expect(profile.editor.selection.keys).toEqual(["0", "1"]);

        const away = pressEvent(document.body, "Escape");
        await flushPromises();
        expect(away.defaultPrevented).toBe(true);
        expect(profile.editor.selection.keys).toEqual([]);

        profile.intents.selectAllKeys();
        await flushPromises();
        const remove = pressEvent(document.body, "Delete");
        await flushPromises();
        expect(remove.defaultPrevented).toBe(true);
        expect(profile.editor.page.buttons["0"]).toBeUndefined();
        expect(profile.editor.page.buttons["1"]).toBeUndefined();

        profile.intents.undo();
        await flushPromises();
        expect(profile.editor.page.buttons["0"]?.label).toBe("A");
        profile.intents.selectAllKeys();
        const backspace = pressEvent(document.body, "Backspace");
        await flushPromises();
        expect(backspace.defaultPrevented).toBe(true);
        expect(profile.editor.page.buttons["0"]).toBeUndefined();
    });

    it("cuts with Ctrl+X and the toolbar button, keeping the selection", async () => {
        const profile = await setupStore();
        profile.intents.selectKey("0");
        wrapper = mount(BoardEditorView, { attachTo: document.body });
        const cut = findButton(wrapper.element, "Cut");
        expect(cut.disabled).toBe(false);
        expect(cut.title).toBe("Cut (Ctrl+X)");

        const event = pressEvent(document.body, "x", { ctrlKey: true });
        await flushPromises();
        expect(event.defaultPrevented).toBe(true);
        expect(profile.editor.selection.keys).toEqual(["0"]);
        expect(profile.editor.selection.canPaste).toBe(true);
        expect(profile.editor.page.buttons["0"]).toBeUndefined();
        expect(profile.editor.page.buttons["1"]?.label).toBe("Target");

        profile.intents.selectKey(null);
        await flushPromises();
        expect(findButton(wrapper.element, "Cut").disabled).toBe(true);
        expect(findButton(wrapper.element, "Clear").disabled).toBe(true);
    });

    it("moves the selection with Ctrl/Cmd+Arrow and warns when it does not fit", async () => {
        const profile = await setupPagesStore(
            {
                "0": {
                    buttons: {
                        "0": { label: "Source", click: [] },
                        "1": { label: "Target", click: [] },
                        "4": { label: "Edge", click: [] },
                        "5": { label: "Block", click: [] },
                    },
                },
            },
            [{ id: "0", mtimeMs: 1000 }],
        );
        profile.intents.addKeyToSelection("0");
        profile.intents.addKeyToSelection("1");
        wrapper = mount(BoardEditorView, { attachTo: document.body });

        const moved = pressEvent(document.body, "ArrowRight", { ctrlKey: true });
        await flushPromises();
        expect(moved.defaultPrevented).toBe(true);
        expect(profile.editor.page.buttons["1"]?.label).toBe("Source");
        expect(profile.editor.page.buttons["2"]?.label).toBe("Target");
        expect(profile.editor.selection.keys).toEqual(["1", "2"]);

        profile.intents.selectKey("4");
        await flushPromises();
        const blocked = pressEvent(document.body, "ArrowRight", { metaKey: true });
        await flushPromises();
        expect(blocked.defaultPrevented).toBe(true);
        expect(profile.editor.page.buttons["4"]?.label).toBe("Edge");
        expect(mocks.pushToast).toHaveBeenCalledWith("warning", "Those keys do not fit there.");
    });

    it("moves the selected group with Ctrl/Cmd+Arrow while a key button has focus", async () => {
        const profile = await setupPagesStore(
            {
                "0": {
                    buttons: {
                        "0": { label: "Source", click: [] },
                        "1": { label: "Target", click: [] },
                    },
                },
            },
            [{ id: "0", mtimeMs: 1000 }],
        );
        profile.intents.addKeyToSelection("0");
        profile.intents.addKeyToSelection("1");
        wrapper = mount(BoardEditorView, { attachTo: document.body });
        const keyButton = wrapper.find('[data-key-index="0"]').element as HTMLElement;
        keyButton.focus();
        expect(document.activeElement).toBe(keyButton);

        const moved = pressEvent(keyButton, "ArrowRight", { ctrlKey: true });
        await flushPromises();
        expect(moved.defaultPrevented).toBe(true);
        expect(profile.editor.page.buttons["1"]?.label).toBe("Source");
        expect(profile.editor.page.buttons["2"]?.label).toBe("Target");
        expect(profile.editor.selection.keys).toEqual(["1", "2"]);

        profile.intents.selectKey("1");
        await flushPromises();
        const focused = wrapper.find('[data-key-index="1"]').element as HTMLElement;
        focused.focus();
        await wrapper.find('[data-key-index="1"]').trigger("keydown", { key: "ArrowRight" });
        await flushPromises();
        expect(profile.editor.selection.keys).toEqual(["2"]);
        expect((document.activeElement as HTMLElement)?.dataset.keyIndex).toBe("2");
    });

    it("switches pages with Ctrl/Cmd+PageUp/PageDown without wrapping and creates a page", async () => {
        const profile = await setupPagesStore(
            {
                "0": { buttons: { "0": { label: "Zero", click: [] } } },
                "1": { buttons: { "0": { label: "One", click: [] } } },
            },
            [
                { id: "0", mtimeMs: 1000 },
                { id: "1", mtimeMs: 2000 },
            ],
        );
        wrapper = mount(BoardEditorView, { attachTo: document.body });

        expect(pressEvent(document.body, "PageUp", { ctrlKey: true }).defaultPrevented).toBe(false);
        const next = pressEvent(document.body, "PageDown", { ctrlKey: true });
        await flushPromises();
        expect(next.defaultPrevented).toBe(true);
        expect(profile.session.currentPageId).toBe("1");
        expect(profile.editor.page.buttons["0"]?.label).toBe("One");

        expect(pressEvent(document.body, "PageDown", { ctrlKey: true }).defaultPrevented).toBe(
            false,
        );
        const previous = pressEvent(document.body, "PageUp", { metaKey: true });
        await flushPromises();
        expect(previous.defaultPrevented).toBe(true);
        expect(profile.session.currentPageId).toBe("0");

        mocks.listPages.mockResolvedValue({
            ok: true,
            data: [
                { id: "0", mtimeMs: 1000 },
                { id: "1", mtimeMs: 2000 },
            ],
        });
        mocks.loadPage.mockImplementation(async () => ({
            ok: true,
            data: { buttons: {} },
        }));
        const created = pressEvent(document.body, "N", { ctrlKey: true, shiftKey: true });
        await flushPromises();
        expect(created.defaultPrevented).toBe(true);
        expect(mocks.savePage).toHaveBeenCalledWith("main", "2", { buttons: {} });
        expect(profile.session.currentPageId).toBe("2");
    });

    it("ignores held-key repeats for cut, duplicate, new page and page switching", async () => {
        const profile = await setupPagesStore(
            {
                "0": { buttons: { "0": { label: "A", click: [] } } },
                "1": { buttons: {} },
            },
            [
                { id: "0", mtimeMs: 1000 },
                { id: "1", mtimeMs: 2000 },
            ],
        );
        profile.intents.selectKey("0");
        wrapper = mount(BoardEditorView, { attachTo: document.body });

        expect(
            pressEvent(document.body, "x", { ctrlKey: true, repeat: true }).defaultPrevented,
        ).toBe(false);
        expect(
            pressEvent(document.body, "d", { ctrlKey: true, repeat: true }).defaultPrevented,
        ).toBe(false);
        expect(
            pressEvent(document.body, "PageDown", { ctrlKey: true, repeat: true }).defaultPrevented,
        ).toBe(false);
        expect(
            pressEvent(document.body, "n", { ctrlKey: true, shiftKey: true, repeat: true })
                .defaultPrevented,
        ).toBe(false);
        await flushPromises();
        expect(profile.editor.page.buttons["0"]?.label).toBe("A");
        expect(profile.editor.selection.canPaste).toBe(false);
        expect(profile.session.currentPageId).toBe("0");
        expect(mocks.duplicatePage).not.toHaveBeenCalled();
        expect(mocks.savePage).not.toHaveBeenCalledWith("main", "2", { buttons: {} });
    });

    it("leaves inputs, dialogs, menus, listboxes and comboboxes their native keys", async () => {
        const profile = await setupStore();
        wrapper = mount(BoardEditorView, { attachTo: document.body });
        const selectors = [
            "input",
            "[role='dialog']",
            "[role='alertdialog']",
            "[role='menu']",
            "[role='listbox']",
            "[role='combobox']",
        ];
        for (const selector of selectors) {
            const element = document.createElement(selector.startsWith("[role") ? "div" : selector);
            if (selector.startsWith("[role")) {
                const role = selector.match(/'([^']+)'/)?.[1] ?? "";
                element.setAttribute("role", role);
            }
            const child = document.createElement("button");
            element.appendChild(child);
            document.body.appendChild(element);
            const event = pressEvent(child, "a", { ctrlKey: true });
            expect(event.defaultPrevented, selector).toBe(false);
            expect(profile.editor.selection.keys).toEqual(["0"]);
            element.remove();
        }

        // An open dialog or alert dialog anywhere blocks board shortcuts even
        // when the target is body.
        for (const role of ["dialog", "alertdialog"]) {
            const dialog = document.createElement("div");
            dialog.setAttribute("role", role);
            document.body.appendChild(dialog);
            const blocked = pressEvent(document.body, "Delete");
            expect(blocked.defaultPrevented, role).toBe(false);
            expect(profile.editor.page.buttons["0"]?.label, role).toBe("Source");
            dialog.remove();
        }

        // A defaultPrevented event stays handled by its original handler.
        const preHandled = new KeyboardEvent("keydown", {
            key: "Delete",
            bubbles: true,
            cancelable: true,
        });
        preHandled.preventDefault();
        document.body.dispatchEvent(preHandled);
        expect(profile.editor.page.buttons["0"]?.label).toBe("Source");
    });
});
