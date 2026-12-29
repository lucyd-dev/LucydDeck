// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";

const mocks = vi.hoisted(() => ({
    listProfiles: vi.fn(),
    listPages: vi.fn(),
    loadPage: vi.fn(),
    savePage: vi.fn(),
    iconsList: vi.fn(),
    iconsPreview: vi.fn(),
    pluginsList: vi.fn(),
    pushToast: vi.fn(),
}));

vi.mock("@/ipc/client", () => ({
    storageClient: {
        listProfiles: mocks.listProfiles,
        listPages: mocks.listPages,
        loadPage: mocks.loadPage,
        savePage: mocks.savePage,
    },
    iconsClient: { list: mocks.iconsList, preview: mocks.iconsPreview },
    pluginsClient: { list: mocks.pluginsList },
    usbClient: { status: vi.fn(), connect: vi.fn(), disconnect: vi.fn() },
    syncClient: { execute: vi.fn() },
}));
vi.mock("@/ipc/events", () => ({
    on: () => 0,
    eventChannels: {
        plugin: "plugin",
        toast: "toast",
        usb: "usb",
        syncProgress: "sync:progress",
        firmwareState: "firmware",
        flashProgress: "flash",
    },
}));
vi.mock("@/stores/appStore", () => ({
    useAppStore: () => ({ pushToast: mocks.pushToast }),
}));
vi.mock("@/stores/settingsStore", () => ({
    useSettingsStore: () => ({ theme: "dark", accent: "blue", version: "0.2.0" }),
}));

import InspectorPanel from "./InspectorPanel.vue";
import { useProfileStore } from "@/stores/profileStore";

let wrapper: VueWrapper | null = null;

async function seedProfile(): Promise<ReturnType<typeof useProfileStore>> {
    mocks.listProfiles.mockResolvedValue({
        ok: true,
        data: [{ name: "main", isDefault: true }],
    });
    mocks.listPages.mockResolvedValue({ ok: true, data: [{ id: "0", mtimeMs: 1000 }] });
    mocks.loadPage.mockResolvedValue({
        ok: true,
        data: {
            buttons: {
                "0": {
                    label: "One",
                    backgroundColor: "#112233",
                    imageName: "missing",
                    click: ["PAGE:1", "CMD:hello:greet"],
                },
                "1": { label: "Two", click: ["HID_KEY:CTRL+C"] },
            },
        },
    });
    const profile = useProfileStore();
    await profile.intents.init();
    profile.intents.selectKey("0");
    return profile;
}

describe("InspectorPanel projection rendering", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.clearAllMocks();
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [{ name: "main", isDefault: true }],
        });
        mocks.listPages.mockResolvedValue({ ok: true, data: [] });
        mocks.loadPage.mockResolvedValue({ ok: true, data: { buttons: {} } });
        mocks.savePage.mockResolvedValue({ ok: true, data: undefined });
        mocks.iconsList.mockResolvedValue({ ok: true, data: [] });
        mocks.iconsPreview.mockResolvedValue({ ok: true, data: null });
        mocks.pluginsList.mockResolvedValue({ ok: true, data: [] });
    });

    afterEach(() => {
        wrapper?.unmount();
        wrapper = null;
        document.body.innerHTML = "";
    });

    it("renders the key projection, step rows, advisories and missing icon state", async () => {
        await seedProfile();
        wrapper = mount(InspectorPanel);
        await flushPromises();
        await flushPromises();

        const title = wrapper.find<HTMLInputElement>(".key-head__title");
        expect(title.element.value).toBe("One");
        expect(title.attributes("placeholder")).toBe("Unnamed key");
        expect(wrapper.find(".action-section__bar").text()).toContain("Sequence");
        expect(wrapper.find(".action-section__bar").text()).toContain("2 steps");
        const items = wrapper.findAll(".sequence-item");
        expect(items).toHaveLength(2);
        expect(items[0]!.text()).toContain("Switch to page 2");
        expect(items[1]!.text()).toContain("Run hello · greet");
        expect(wrapper.find(".step-advisory").text()).toContain(
            "This action needs a plugin that is not installed.",
        );
        expect(wrapper.find(".key-head__preview-missing").attributes("title")).toBe(
            "Icon not found",
        );
        expect(wrapper.find(".panel-foot").text()).toContain("LucydDeck v0.2.0");
    });

    it("renders bulk copy and counts from the projection", async () => {
        const profile = await seedProfile();
        profile.intents.addKeyToSelection("1");
        wrapper = mount(InspectorPanel);
        await flushPromises();
        await flushPromises();

        expect(wrapper.find(".bulk__title").text()).toBe("2 keys selected");
        expect(wrapper.find(".bulk__meta").text()).toContain(
            "3 steps · Shift-click or Shift-arrow to select more keys",
        );
        expect(wrapper.find(".bulk__hint").text()).toBe(
            "Colour and icon changes apply to every selected key. Undo restores the whole apply.",
        );
    });

    it("renders the empty-state copy when no profile exists", async () => {
        setActivePinia(createPinia());
        wrapper = mount(InspectorPanel);
        await flushPromises();
        expect(wrapper.find(".inspector-panel__empty").text()).toContain(
            "Select a profile to start editing.",
        );
    });
});
