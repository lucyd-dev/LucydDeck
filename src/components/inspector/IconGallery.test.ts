// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";

const mocks = vi.hoisted(() => ({
    iconsList: vi.fn(),
    iconsPreview: vi.fn(),
    deleteIcon: vi.fn(),
}));

vi.mock("@/ipc/client", () => ({
    iconsClient: { list: mocks.iconsList, preview: mocks.iconsPreview },
}));
vi.mock("@/stores/deviceStore", () => ({
    useDeviceStore: () => ({
        deckWriteBlockedReason: undefined,
        deleteIcon: mocks.deleteIcon,
    }),
}));

import IconGallery from "./IconGallery.vue";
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

let wrapper: VueWrapper | null = null;

describe("IconGallery icon drag", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        mocks.iconsList.mockReset().mockResolvedValue({ ok: true, data: [] });
        mocks.iconsPreview.mockReset().mockResolvedValue({ ok: true, data: null });
        mocks.deleteIcon.mockReset();
        const icons = useIconStore();
        icons.icons = [{ name: "logo", hash: 123 }];
        icons.previews = { logo: "data:image/png;base64,AA" };
    });

    afterEach(() => {
        wrapper?.unmount();
        wrapper = null;
        document.body.innerHTML = "";
        document.body.classList.remove("icon-drag-active", "ui-dialog-open");
    });

    it("makes the dialog pass through while dragging an icon to the board", async () => {
        wrapper = mount(IconGallery, {
            props: { selected: "" },
            attachTo: document.body,
        });
        const tile = document.body.querySelector<HTMLButtonElement>(".icon-tile__select");
        expect(tile).not.toBeNull();
        const transfer = dataTransfer();

        tile!.dispatchEvent(dragEvent("dragstart", transfer));
        await flushPromises();

        expect(transfer.getData(ICON_DRAG_TYPE)).toBe("logo");
        expect(document.body.classList.contains("icon-drag-active")).toBe(true);
        expect(
            document.body
                .querySelector(".ui-dialog")
                ?.classList.contains("ui-dialog--pass-through"),
        ).toBe(true);

        tile!.dispatchEvent(dragEvent("dragend", transfer));
        await flushPromises();
        expect(document.body.classList.contains("icon-drag-active")).toBe(false);
        expect(
            document.body
                .querySelector(".ui-dialog")
                ?.classList.contains("ui-dialog--pass-through"),
        ).toBe(false);
    });

    it("cleans up the drag state if the gallery closes mid-drag", async () => {
        wrapper = mount(IconGallery, {
            props: { selected: "" },
            attachTo: document.body,
        });
        const tile = document.body.querySelector<HTMLButtonElement>(".icon-tile__select");
        tile!.dispatchEvent(dragEvent("dragstart", dataTransfer()));
        await flushPromises();
        expect(document.body.classList.contains("icon-drag-active")).toBe(true);

        wrapper.unmount();
        wrapper = null;
        expect(document.body.classList.contains("icon-drag-active")).toBe(false);
    });

    it("returns focus to the browse trigger when the gallery closes with Escape", async () => {
        const trigger = document.createElement("button");
        document.body.appendChild(trigger);
        trigger.focus();
        const gallery = mount(IconGallery, {
            props: { selected: "", returnFocus: trigger },
            attachTo: document.body,
        });
        await flushPromises();
        const panel = document.body.querySelector<HTMLElement>(".ui-dialog__panel");
        panel!.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
        expect(gallery.emitted("close")).toHaveLength(1);
        gallery.unmount();
        expect(document.activeElement).toBe(trigger);
    });
});
