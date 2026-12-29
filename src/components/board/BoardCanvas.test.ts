// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import type { PageConfig } from "@shared/types";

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
}));
vi.mock("@/ipc/events", () => ({
    on: () => 0,
    eventChannels: { toast: "toast", usb: "usb", plugin: "plugin" },
}));
vi.mock("@/stores/appStore", () => ({
    useAppStore: () => ({ pushToast: mocks.pushToast }),
}));

import BoardCanvas from "./BoardCanvas.vue";
import { ICON_DRAG_TYPE, KEY_DRAG_TYPE } from "@/editor/dragTypes";
import { useConfirmStore } from "@/stores/confirmStore";
import { useProfileStore } from "@/stores/profileStore";

interface FakeDataTransfer {
    effectAllowed: string;
    dropEffect: string;
    types: string[];
    data: Map<string, string>;
    setData: (type: string, value: string) => void;
    getData: (type: string) => string;
}

function dataTransfer(): FakeDataTransfer {
    const data = new Map<string, string>();
    const transfer: FakeDataTransfer = {
        effectAllowed: "",
        dropEffect: "",
        data,
        get types() {
            return [...data.keys()];
        },
        setData(type, value) {
            data.set(type, value);
        },
        getData(type) {
            return data.get(type) ?? "";
        },
    };
    return transfer;
}

function dragEvent(type: string, transfer: FakeDataTransfer): Event {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: transfer });
    Object.defineProperty(event, "relatedTarget", { value: null });
    return event;
}

async function setup(board: PageConfig["buttons"]) {
    mocks.listProfiles.mockResolvedValue({
        ok: true,
        data: [{ name: "main", isDefault: true }],
    });
    mocks.listPages.mockResolvedValue({ ok: true, data: [{ id: "0", mtimeMs: 1000 }] });
    mocks.loadPage.mockResolvedValue({ ok: true, data: { buttons: board } });
    const profile = useProfileStore();
    await profile.intents.init();
    return profile;
}

describe("BoardCanvas interactions", () => {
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

    it("asks before swapping keys on an occupied drop target and keeps both on cancel", async () => {
        const profile = await setup({
            "0": { label: "A", click: [] },
            "1": { label: "B", click: [] },
        });
        profile.intents.selectKey("0");
        const wrapper = mount(BoardCanvas);
        const confirm = useConfirmStore();

        const transfer = dataTransfer();
        await wrapper.find('[data-key-index="0"]').trigger("dragstart", { dataTransfer: transfer });
        expect(transfer.getData(KEY_DRAG_TYPE)).toBe("0");
        const target = wrapper.find('[data-key-index="1"]');
        target.element.dispatchEvent(dragEvent("dragover", transfer));
        target.element.dispatchEvent(dragEvent("drop", transfer));
        await flushPromises();

        expect(confirm.request?.title).toBe("Swap keys?");
        expect(confirm.request?.confirmLabel).toBe("Swap");
        expect(confirm.request?.cancelLabel).toBe("Cancel");
        confirm.answer(false);
        await flushPromises();
        expect(profile.editor.page.buttons["0"]?.label).toBe("A");
        expect(profile.editor.page.buttons["1"]?.label).toBe("B");

        target.element.dispatchEvent(dragEvent("dragover", transfer));
        target.element.dispatchEvent(dragEvent("drop", transfer));
        await flushPromises();
        confirm.answer(true);
        await flushPromises();
        expect(profile.editor.page.buttons["0"]?.label).toBe("B");
        expect(profile.editor.page.buttons["1"]?.label).toBe("A");
    });

    it("moves a key straight onto a free key without a confirmation", async () => {
        const profile = await setup({
            "0": { label: "A", click: [] },
            "5": { click: [] },
        });
        profile.intents.selectKey("0");
        const wrapper = mount(BoardCanvas);
        const transfer = dataTransfer();
        await wrapper.find('[data-key-index="0"]').trigger("dragstart", { dataTransfer: transfer });
        const target = wrapper.find('[data-key-index="5"]');
        target.element.dispatchEvent(dragEvent("dragover", transfer));
        target.element.dispatchEvent(dragEvent("drop", transfer));
        await flushPromises();

        expect(useConfirmStore().request).toBeNull();
        expect(profile.editor.page.buttons["5"]?.label).toBe("A");
        expect(profile.editor.page.buttons["0"]).toBeUndefined();
    });

    it("asks before replacing the icon on an occupied key", async () => {
        const profile = await setup({
            "0": { label: "A", imageName: "old", click: [] },
            "1": { label: "Empty target", click: [] },
            "2": { click: [] },
        });
        const wrapper = mount(BoardCanvas);
        const confirm = useConfirmStore();

        const transfer = dataTransfer();
        transfer.setData(ICON_DRAG_TYPE, "new");
        const occupied = wrapper.find('[data-key-index="0"]');
        occupied.element.dispatchEvent(dragEvent("dragover", transfer));
        occupied.element.dispatchEvent(dragEvent("drop", transfer));
        await flushPromises();
        expect(confirm.request?.title).toBe("Change the icon on Key 1?");
        expect(confirm.request?.confirmLabel).toBe("Replace icon");
        expect(confirm.request?.returnFocus).toBe(occupied.element);
        confirm.answer(false);
        await flushPromises();
        expect(profile.editor.page.buttons["0"]?.imageName).toBe("old");

        occupied.element.dispatchEvent(dragEvent("dragover", transfer));
        occupied.element.dispatchEvent(dragEvent("drop", transfer));
        await flushPromises();
        confirm.answer(true);
        await flushPromises();
        expect(profile.editor.page.buttons["0"]?.imageName).toBe("new");
        expect(profile.editor.page.buttons["0"]?.label).toBe("A");

        const freeTransfer = dataTransfer();
        freeTransfer.setData(ICON_DRAG_TYPE, "new");
        const free = wrapper.find('[data-key-index="2"]');
        free.element.dispatchEvent(dragEvent("dragover", freeTransfer));
        free.element.dispatchEvent(dragEvent("drop", freeTransfer));
        await flushPromises();
        expect(useConfirmStore().request).toBeNull();
        expect(profile.editor.page.buttons["2"]?.imageName).toBe("new");
    });

    it("moves focus and selection with arrow keys and extends with shift", async () => {
        const profile = await setup({
            "0": { label: "A", click: [] },
            "1": { label: "B", click: [] },
            "2": { label: "C", click: [] },
        });
        profile.intents.selectKey("0");
        const wrapper = mount(BoardCanvas, { attachTo: document.body });
        const first = wrapper.find('[data-key-index="0"]');
        (first.element as HTMLElement).focus();
        await first.trigger("keydown", { key: "ArrowRight" });
        await flushPromises();
        expect(profile.editor.selection.keys).toEqual(["1"]);
        expect((document.activeElement as HTMLElement)?.dataset.keyIndex).toBe("1");

        const second = wrapper.find('[data-key-index="1"]');
        await second.trigger("keydown", { key: "ArrowRight", shiftKey: true });
        await flushPromises();
        expect(profile.editor.selection.keys).toEqual(["1", "2"]);
        expect((document.activeElement as HTMLElement)?.dataset.keyIndex).toBe("2");
        wrapper.unmount();
    });
});
