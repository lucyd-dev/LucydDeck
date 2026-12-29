// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";

const mocks = vi.hoisted(() => ({
    pushToast: vi.fn(),
    deleteProfile: vi.fn(),
    selectProfile: vi.fn(),
    setDefaultProfile: vi.fn(),
    createProfile: vi.fn(),
    renameProfile: vi.fn(),
    exportProfile: vi.fn(),
    importProfile: vi.fn(),
    deckWriteBlockedReason: undefined as string | undefined,
    profileDeleteBlockedReason: vi.fn(() => undefined as string | undefined),
}));

vi.mock("@/stores/profileStore", () => ({
    useProfileStore: () => ({
        session: {
            activeProfile: "main",
            profiles: [
                { name: "main", isDefault: true },
                { name: "work", isDefault: false },
            ],
        },
        intents: {
            selectProfile: mocks.selectProfile,
            setDefaultProfile: mocks.setDefaultProfile,
            createProfile: mocks.createProfile,
            renameProfile: mocks.renameProfile,
            exportProfile: mocks.exportProfile,
            importProfile: mocks.importProfile,
        },
    }),
}));
vi.mock("@/stores/deviceStore", () => ({
    useDeviceStore: () => ({
        get deckWriteBlockedReason() {
            return mocks.deckWriteBlockedReason;
        },
        profileDeleteBlockedReason: mocks.profileDeleteBlockedReason,
        deleteProfile: mocks.deleteProfile,
    }),
}));
vi.mock("@/stores/appStore", () => ({
    useAppStore: () => ({ pushToast: mocks.pushToast }),
}));

import ProfileMenu from "./ProfileMenu.vue";

let wrapper: VueWrapper | null = null;

describe("ProfileMenu", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.clearAllMocks();
        mocks.deckWriteBlockedReason = undefined;
        mocks.profileDeleteBlockedReason.mockReturnValue(undefined);
    });

    it("calls the device delete intent for a profile without its own dialog", async () => {
        wrapper = mount(ProfileMenu, { attachTo: document.body });
        await wrapper.find(".profile-menu__trigger").trigger("click");
        const rows = wrapper.findAll(".profile-menu__row");
        expect(rows).toHaveLength(2);
        const more = rows[1]!.find(".profile-menu__more");
        await more.trigger("click");
        const deleteButton = rows[1]!
            .findAll("button")
            .find((button) => button.text().includes("Delete profile"));
        expect(deleteButton).toBeDefined();
        await deleteButton!.trigger("click");
        await flushPromises();

        expect(mocks.deleteProfile).toHaveBeenCalledWith("work");
        expect(mocks.pushToast).not.toHaveBeenCalled();
    });

    it("shows the deck-write blocker and disables profile changes", async () => {
        mocks.deckWriteBlockedReason = "Wait for the sync to finish";
        wrapper = mount(ProfileMenu, { attachTo: document.body });
        await wrapper.find(".profile-menu__trigger").trigger("click");
        expect(wrapper.text()).toContain(
            "Profile changes are unavailable. Wait for the sync to finish.",
        );
        const profileButton = wrapper.find(".profile-menu__item");
        expect((profileButton.element as HTMLButtonElement).disabled).toBe(true);
    });
});
