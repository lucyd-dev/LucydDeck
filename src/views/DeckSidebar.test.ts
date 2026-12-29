// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import type { PageConfig } from "@shared/types";

const mocks = vi.hoisted(() => ({
    savePage: vi.fn(),
    loadPage: vi.fn(),
    listPages: vi.fn(),
    listProfiles: vi.fn(),
    deletePage: vi.fn(),
    pushToast: vi.fn(),
    toggleInspector: vi.fn(),
}));

vi.mock("@/ipc/client", () => ({
    storageClient: {
        savePage: mocks.savePage,
        loadPage: mocks.loadPage,
        listPages: mocks.listPages,
        listProfiles: mocks.listProfiles,
    },
}));
vi.mock("@/ipc/events", () => ({
    on: () => 0,
    eventChannels: { toast: "toast", usb: "usb" },
}));
vi.mock("@/stores/appStore", () => ({
    useAppStore: () => ({
        narrow: false,
        inspectorOpen: false,
        toggleInspector: mocks.toggleInspector,
        pushToast: mocks.pushToast,
    }),
}));
vi.mock("@/stores/deviceStore", () => ({
    useDeviceStore: () => ({
        deckWriteBlockedReason: undefined,
        deletingPageId: null,
        deletePage: mocks.deletePage,
        profileDeleteBlockedReason: () => undefined,
    }),
}));

import DeckSidebar from "./DeckSidebar.vue";
import { useProfileStore } from "@/stores/profileStore";

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

let wrapper: VueWrapper | null = null;

describe("DeckSidebar thumbnails", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        setActivePinia(createPinia());
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [{ name: "main", isDefault: true }],
        });
        mocks.listPages.mockResolvedValue({
            ok: true,
            data: [
                { id: "0", mtimeMs: 1000 },
                { id: "1", mtimeMs: 2000 },
            ],
        });
        const files: Record<string, PageConfig> = {
            "main/0": { buttons: { "0": { backgroundColor: "#112233", click: [] } } },
            "main/1": { buttons: { "1": { backgroundColor: "#445566", click: [] } } },
        };
        mocks.loadPage.mockImplementation(async (profile: string, id: string) => ({
            ok: true,
            data: clone(files[`${profile}/${id}`] ?? { buttons: {} }),
        }));
        mocks.savePage.mockImplementation(async (profile: string, id: string, page: PageConfig) => {
            files[`${profile}/${id}`] = clone(page);
            return { ok: true, data: undefined };
        });
    });

    afterEach(() => {
        wrapper?.unmount();
        wrapper = null;
        document.body.innerHTML = "";
    });

    it("renders thumbnails from the document, keeps the open page live and reuses previews", async () => {
        const profile = useProfileStore();
        await profile.intents.init();
        wrapper = mount(DeckSidebar);
        await flushPromises();

        const cards = wrapper.findAll(".page-card");
        expect(cards).toHaveLength(2);
        const first = cards[0]!;
        const second = cards[1]!;
        expect(first.findAll(".page-thumb__cell")).toHaveLength(15);
        expect(first.findAll(".page-thumb__cell")[0]!.attributes("style")).toContain("#112233");
        expect(second.findAll(".page-thumb__cell")[1]!.attributes("style")).toContain("#445566");

        profile.intents.selectKey("0");
        profile.intents.setBackgroundColor("#abcdef");
        await flushPromises();
        expect(first.findAll(".page-thumb__cell")[0]!.attributes("style")).toContain("#abcdef");
        expect(second.findAll(".page-thumb__cell")[1]!.attributes("style")).toContain("#445566");

        const pageZeroLoads = mocks.loadPage.mock.calls.filter((call) => call[1] === "0").length;
        await second.find(".page-card__select").trigger("click");
        await flushPromises();
        expect(profile.session.currentPageId).toBe("1");
        expect(mocks.loadPage.mock.calls.filter((call) => call[1] === "0").length).toBe(
            pageZeroLoads,
        );
        expect(
            wrapper.findAll(".page-card")[1]!.findAll(".page-thumb__cell")[1]!.attributes("style"),
        ).toContain("#445566");
    });

    it("delegates page deletion to the device intent", async () => {
        const profile = useProfileStore();
        await profile.intents.init();
        wrapper = mount(DeckSidebar);
        await flushPromises();
        const deleteButton = wrapper.find('button[aria-label="Delete Page 1"]');
        expect(deleteButton.exists()).toBe(true);
        await deleteButton.trigger("click");
        expect(mocks.deletePage).toHaveBeenCalledWith("0");
    });
});
