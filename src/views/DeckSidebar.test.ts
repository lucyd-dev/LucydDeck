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
    duplicatePage: vi.fn(),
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
        duplicatePage: mocks.duplicatePage,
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
import { AUTOSAVE_DELAY_MS, COALESCE_WINDOW_MS } from "@/editor/pageDocument";
import { useProfileStore } from "@/stores/profileStore";

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

let wrapper: VueWrapper | null = null;

describe("DeckSidebar thumbnails", () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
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
        vi.clearAllTimers();
        vi.useRealTimers();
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

    it("shows page names, the live active name and rename/duplicate actions", async () => {
        mocks.listPages.mockResolvedValue({
            ok: true,
            data: [
                { id: "0", name: "Focus", mtimeMs: 1000 },
                { id: "1", mtimeMs: 2000 },
            ],
        });
        mocks.loadPage.mockImplementation(async (_profile: string, id: string) => ({
            ok: true,
            data:
                id === "0"
                    ? { name: "Focus", buttons: {} }
                    : { buttons: { "0": { backgroundColor: "#112233", click: [] } } },
        }));
        const profile = useProfileStore();
        await profile.intents.init();
        wrapper = mount(DeckSidebar);
        await flushPromises();

        expect(wrapper.findAll(".page-card__name").map((node) => node.text())).toEqual([
            "Focus",
            "Page 2",
        ]);
        expect(wrapper.find('button[aria-label="Rename Focus"]').exists()).toBe(true);
        expect(wrapper.find('button[aria-label="Duplicate Focus"]').exists()).toBe(true);
        expect(wrapper.find('button[aria-label="Delete Focus"]').exists()).toBe(true);
        expect(wrapper.find('button[aria-label="Rename Page 2"]').exists()).toBe(true);

        profile.intents.setPageName("Live");
        await flushPromises();
        expect(wrapper.findAll(".page-card__name")[0]!.text()).toBe("Live");
        expect(wrapper.find('button[aria-label="Delete Live"]').exists()).toBe(true);
    });

    it("renames inline with Enter, Blur, Escape, empty and 40 characters", async () => {
        mocks.listPages.mockResolvedValue({
            ok: true,
            data: [{ id: "0", name: "Focus", mtimeMs: 1000 }],
        });
        mocks.loadPage.mockResolvedValue({
            ok: true,
            data: { name: "Focus", buttons: {} },
        });
        const profile = useProfileStore();
        await profile.intents.init();
        wrapper = mount(DeckSidebar, { attachTo: document.body });
        await flushPromises();

        await wrapper.find('button[aria-label="Rename Focus"]').trigger("click");
        await flushPromises();
        const input = wrapper.find<HTMLInputElement>("[data-rename-input]");
        expect(input.exists()).toBe(true);
        expect(input.element.value).toBe("Focus");
        expect(input.attributes("maxlength")).toBeUndefined();
        expect(input.element.closest("button")).toBeNull();
        expect(document.activeElement).toBe(input.element);

        await input.setValue("  Media  Room  ");
        expect(profile.editor.page.name).toBe("Media  Room");
        await input.trigger("keydown", { key: "Enter" });
        expect(wrapper.find("[data-rename-input]").exists()).toBe(false);
        expect(wrapper.find(".page-card__name").text()).toBe("Media  Room");

        await wrapper.find('button[aria-label="Rename Media  Room"]').trigger("click");
        await flushPromises();
        const escaped = wrapper.find<HTMLInputElement>("[data-rename-input]");
        await escaped.setValue("Temporary");
        expect(profile.editor.page.name).toBe("Temporary");
        await escaped.trigger("keydown", { key: "Escape" });
        expect(profile.editor.page.name).toBe("Media  Room");
        expect(wrapper.find("[data-rename-input]").exists()).toBe(false);

        await wrapper.find('button[aria-label="Rename Media  Room"]').trigger("click");
        await flushPromises();
        const long = wrapper.find<HTMLInputElement>("[data-rename-input]");
        await long.setValue("x".repeat(60));
        expect(profile.editor.page.name).toBe("x".repeat(40));
        await long.trigger("blur");
        expect(wrapper.find(".page-card__name").text()).toBe("x".repeat(40));

        await wrapper.find(`button[aria-label="Rename ${"x".repeat(40)}"]`).trigger("click");
        await flushPromises();
        const empty = wrapper.find<HTMLInputElement>("[data-rename-input]");
        await empty.setValue("   ");
        expect(profile.editor.page.name).toBeUndefined();
        await empty.trigger("keydown", { key: "Enter" });
        expect(wrapper.find(".page-card__name").text()).toBe("Page 1");
    });

    it("limits inline rename to 40 Unicode codepoints", async () => {
        mocks.listPages.mockResolvedValue({
            ok: true,
            data: [{ id: "0", name: "Focus", mtimeMs: 1000 }],
        });
        mocks.loadPage.mockResolvedValue({
            ok: true,
            data: { name: "Focus", buttons: {} },
        });
        const profile = useProfileStore();
        await profile.intents.init();
        wrapper = mount(DeckSidebar, { attachTo: document.body });
        await flushPromises();

        await wrapper.find('button[aria-label="Rename Focus"]').trigger("click");
        await flushPromises();
        const input = wrapper.find<HTMLInputElement>("[data-rename-input]");
        await input.setValue("🎨".repeat(45));
        expect(profile.editor.page.name).toBe("🎨".repeat(40));
        expect(input.element.value).toBe("🎨".repeat(40));
    });

    it("cancels inline rename cleanly within and after the coalescing window", async () => {
        mocks.listPages.mockResolvedValue({
            ok: true,
            data: [{ id: "0", name: "Focus", mtimeMs: 1000 }],
        });
        mocks.loadPage.mockResolvedValue({
            ok: true,
            data: { name: "Focus", buttons: {} },
        });
        const profile = useProfileStore();
        await profile.intents.init();
        wrapper = mount(DeckSidebar, { attachTo: document.body });
        await flushPromises();

        await wrapper.find('button[aria-label="Rename Focus"]').trigger("click");
        await flushPromises();
        const input = wrapper.find<HTMLInputElement>("[data-rename-input]");
        await input.setValue("Temporary");
        await input.trigger("keydown", { key: "Escape" });
        expect(profile.editor.page.name).toBe("Focus");
        expect(profile.editor.save.dirty).toBe(false);
        expect(profile.editor.history.canUndo).toBe(false);
        expect(profile.editor.history.canRedo).toBe(false);
        await vi.advanceTimersByTimeAsync(COALESCE_WINDOW_MS + AUTOSAVE_DELAY_MS + 100);
        expect(mocks.savePage).not.toHaveBeenCalled();

        await wrapper.find('button[aria-label="Rename Focus"]').trigger("click");
        await flushPromises();
        const late = wrapper.find<HTMLInputElement>("[data-rename-input]");
        await late.setValue("Discarded");
        await vi.advanceTimersByTimeAsync(COALESCE_WINDOW_MS + 1);
        await late.trigger("keydown", { key: "Escape" });
        expect(profile.editor.page.name).toBe("Focus");
        expect(profile.editor.save.dirty).toBe(false);
        expect(profile.editor.history.canUndo).toBe(false);
        expect(profile.editor.history.canRedo).toBe(false);
        await vi.advanceTimersByTimeAsync(2000);
        expect(mocks.savePage).not.toHaveBeenCalled();

        await wrapper.find('button[aria-label="Rename Focus"]').trigger("click");
        await flushPromises();
        const first = wrapper.find<HTMLInputElement>("[data-rename-input]");
        await first.setValue("Media");
        await first.trigger("keydown", { key: "Enter" });
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS + 100);
        expect(mocks.savePage).toHaveBeenCalledTimes(1);

        await wrapper.find('button[aria-label="Rename Media"]').trigger("click");
        await flushPromises();
        const second = wrapper.find<HTMLInputElement>("[data-rename-input]");
        await second.setValue("Room");
        await second.trigger("keydown", { key: "Enter" });
        profile.intents.undo();
        expect(profile.editor.page.name).toBe("Media");
        profile.intents.undo();
        expect(profile.editor.page.name).toBe("Focus");
    });

    it("selects another page before opening its inline rename", async () => {
        const profile = useProfileStore();
        await profile.intents.init();
        wrapper = mount(DeckSidebar);
        await flushPromises();
        expect(profile.session.currentPageId).toBe("0");

        await wrapper.find('button[aria-label="Rename Page 2"]').trigger("click");
        await flushPromises();
        expect(profile.session.currentPageId).toBe("1");
        expect(wrapper.find("[data-rename-input]").exists()).toBe(true);
        // The rename input belongs to the now-active page 1.
        expect(profile.editor.page.name).toBeUndefined();
    });

    it("duplicates a page and reports the source display name", async () => {
        mocks.listPages.mockResolvedValue({
            ok: true,
            data: [{ id: "0", name: "Focus", mtimeMs: 1000 }],
        });
        mocks.loadPage.mockImplementation(async (_profile: string, id: string) => ({
            ok: true,
            data: id === "2" ? { name: "Focus", buttons: {} } : { name: "Focus", buttons: {} },
        }));
        const profile = useProfileStore();
        await profile.intents.init();
        wrapper = mount(DeckSidebar);
        await flushPromises();

        mocks.duplicatePage.mockResolvedValue({
            ok: true,
            data: { id: "2", name: "Focus", mtimeMs: 9000 },
        });
        mocks.listPages.mockResolvedValue({
            ok: true,
            data: [
                { id: "0", name: "Focus", mtimeMs: 1000 },
                { id: "2", name: "Focus", mtimeMs: 9000 },
            ],
        });
        await wrapper.find('button[aria-label="Duplicate Focus"]').trigger("click");
        await flushPromises();
        await flushPromises();

        expect(mocks.duplicatePage).toHaveBeenCalledWith("main", "0");
        expect(profile.session.currentPageId).toBe("2");
        expect(mocks.pushToast).toHaveBeenCalledWith("success", "Duplicated “Focus”");
    });

    it("shows the new page shortcut in the sidebar tooltip", async () => {
        const profile = useProfileStore();
        await profile.intents.init();
        wrapper = mount(DeckSidebar);
        await flushPromises();
        await wrapper.find(".sidebar__section-head .ui-tooltip").trigger("mouseenter");
        const bubble = wrapper.find(".ui-tooltip__bubble");
        expect(bubble.exists()).toBe(true);
        expect(bubble.text()).toBe("New page (Ctrl+Shift+N)");
    });
});
