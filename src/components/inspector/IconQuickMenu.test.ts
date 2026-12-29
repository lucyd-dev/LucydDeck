// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { defineComponent, h } from "vue";
import { createPinia, setActivePinia } from "pinia";

const mocks = vi.hoisted(() => ({
    iconsList: vi.fn(),
    iconsPreview: vi.fn(),
}));

vi.mock("@/ipc/client", () => ({
    iconsClient: { list: mocks.iconsList, preview: mocks.iconsPreview },
}));

import IconQuickMenu from "./IconQuickMenu.vue";
import { ICON_DRAG_TYPE } from "@/editor/dragTypes";
import { useIconStore } from "@/stores/iconStore";

interface FakeDataTransfer {
    effectAllowed: string;
    data: Map<string, string>;
    types: string[];
    setData: (type: string, value: string) => void;
    getData: (type: string) => string;
}

function dataTransfer(): FakeDataTransfer {
    const data = new Map<string, string>();
    return {
        effectAllowed: "",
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
}

function dragEvent(type: string, transfer: FakeDataTransfer): Event {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: transfer });
    return event;
}

const Host = defineComponent({
    setup() {
        return () =>
            h(
                IconQuickMenu,
                { selected: "" },
                {
                    trigger: ({ toggle }: { toggle: () => void }) =>
                        h(
                            "button",
                            {
                                class: "open-trigger",
                                type: "button",
                                onClick: toggle,
                            },
                            "Open",
                        ),
                },
            );
    },
});

let wrapper: VueWrapper | null = null;

describe("IconQuickMenu icon drag", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        mocks.iconsList.mockReset().mockResolvedValue({ ok: true, data: [] });
        mocks.iconsPreview.mockReset().mockResolvedValue({ ok: true, data: null });
        const icons = useIconStore();
        icons.icons = [{ name: "logo", hash: 123 }];
        icons.previews = { logo: "data:image/png;base64,AA" };
    });

    afterEach(() => {
        wrapper?.unmount();
        wrapper = null;
        document.body.innerHTML = "";
        document.body.classList.remove("icon-drag-active");
    });

    it("sets and clears the drag state so the narrow overlay lets drops reach the board", async () => {
        wrapper = mount(Host, { attachTo: document.body });
        await wrapper.find(".open-trigger").trigger("click");
        await flushPromises();
        const tile = document.body.querySelector<HTMLButtonElement>(".icon-tile__select");
        expect(tile).not.toBeNull();
        const transfer = dataTransfer();

        tile!.dispatchEvent(dragEvent("dragstart", transfer));
        await flushPromises();
        expect(transfer.getData(ICON_DRAG_TYPE)).toBe("logo");
        expect(document.body.classList.contains("icon-drag-active")).toBe(true);

        tile!.dispatchEvent(dragEvent("dragend", transfer));
        await flushPromises();
        expect(document.body.classList.contains("icon-drag-active")).toBe(false);
    });

    it("cleans up the drag state when the picker unmounts mid-drag", async () => {
        wrapper = mount(Host, { attachTo: document.body });
        await wrapper.find(".open-trigger").trigger("click");
        await flushPromises();
        const tile = document.body.querySelector<HTMLButtonElement>(".icon-tile__select");
        tile!.dispatchEvent(dragEvent("dragstart", dataTransfer()));
        await flushPromises();
        expect(document.body.classList.contains("icon-drag-active")).toBe(true);

        wrapper.unmount();
        wrapper = null;
        expect(document.body.classList.contains("icon-drag-active")).toBe(false);
    });

    it("uses menu semantics, roving focus and returns focus to the trigger on Escape", async () => {
        wrapper = mount(Host, { attachTo: document.body });
        const trigger = wrapper.find(".open-trigger");
        await trigger.trigger("click");
        await flushPromises();

        const panel = document.body.querySelector<HTMLElement>(".ui-menu__panel");
        expect(panel).not.toBeNull();
        const items = Array.from(panel!.querySelectorAll<HTMLElement>('[role="menuitem"]'));
        expect(items).toHaveLength(3);
        expect(document.activeElement).toBe(items[0]);

        const press = (key: string) => {
            (document.activeElement as HTMLElement).dispatchEvent(
                new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
            );
        };
        press("ArrowDown");
        expect(document.activeElement).toBe(items[1]);
        press("ArrowDown");
        expect(document.activeElement).toBe(items[2]);
        press("ArrowDown");
        expect(document.activeElement).toBe(items[0]);
        press("ArrowUp");
        expect(document.activeElement).toBe(items[2]);
        press("End");
        expect(document.activeElement).toBe(items[2]);
        press("Home");
        expect(document.activeElement).toBe(items[0]);

        press("Escape");
        await flushPromises();
        expect(document.body.querySelector(".ui-menu__panel")).toBeNull();
        expect(document.activeElement).toBe(trigger.element);
    });

    it("closes the menu after a drag ends so it does not stay open after a drop", async () => {
        wrapper = mount(Host, { attachTo: document.body });
        const trigger = wrapper.find(".open-trigger");
        await trigger.trigger("click");
        await flushPromises();
        const tile = document.body.querySelector<HTMLButtonElement>(".icon-tile__select");
        const transfer = dataTransfer();
        tile!.dispatchEvent(dragEvent("dragstart", transfer));
        tile!.dispatchEvent(dragEvent("dragend", transfer));
        await flushPromises();

        expect(document.body.querySelector(".ui-menu__panel")).toBeNull();
        expect(document.activeElement).toBe(trigger.element);
    });
});
