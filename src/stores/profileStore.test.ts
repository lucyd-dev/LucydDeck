import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { watch } from "vue";

const mocks = vi.hoisted(() => ({
    savePage: vi.fn(),
    loadPage: vi.fn(),
    listPages: vi.fn(),
    listProfiles: vi.fn(),
    createProfile: vi.fn(),
    renameProfile: vi.fn(),
    setDefaultProfile: vi.fn(),
    importProfile: vi.fn(),
}));

vi.mock("@/ipc/client", () => ({ storageClient: mocks }));
vi.mock("@/ipc/events", () => ({
    on: () => 0,
    eventChannels: { toast: "toast", usb: "usb" },
}));

import { useAppStore } from "./appStore";
import { AUTOSAVE_DELAY_MS, useProfileStore } from "./profileStore";
import type { PageConfig } from "@shared/types";

function setupStore(): ReturnType<typeof useProfileStore> {
    const store = useProfileStore();
    store.activeProfile = "main";
    store.pages = [
        { id: "0", mtimeMs: 1000 },
        { id: "1", mtimeMs: 2000 },
    ];
    store.currentPageId = "0";
    store.currentPageMtime = 1000;
    store.currentPage = { buttons: { "0": { click: [] } } };
    store.selectedKeys = [];
    store.selectKey("0");
    store.dirty = false;
    return store;
}

describe("profileStore autosave and history", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
        setActivePinia(createPinia());
        mocks.savePage.mockReset().mockResolvedValue({ ok: true, data: undefined });
        mocks.loadPage.mockReset().mockResolvedValue({
            ok: true,
            data: { buttons: {} } satisfies PageConfig,
        });
        mocks.listPages.mockReset().mockResolvedValue({
            ok: true,
            data: [
                { id: "0", mtimeMs: 1000 },
                { id: "1", mtimeMs: 2000 },
            ],
        });
        mocks.listProfiles.mockReset().mockResolvedValue({ ok: true, data: [] });
        mocks.createProfile.mockReset().mockResolvedValue({ ok: true, data: { name: "new" } });
        mocks.renameProfile.mockReset().mockResolvedValue({ ok: true, data: { name: "renamed" } });
        mocks.setDefaultProfile.mockReset().mockResolvedValue({ ok: true, data: undefined });
        mocks.importProfile.mockReset().mockResolvedValue({ ok: true, data: null });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("writes once per typing burst", async () => {
        const store = setupStore();

        store.setLabel("A");
        store.setLabel("AB");
        store.setLabel("ABC");
        await vi.advanceTimersByTimeAsync(399);
        expect(mocks.savePage).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        expect(mocks.savePage).toHaveBeenCalledTimes(1);
        const [profile, id, page] = mocks.savePage.mock.calls[0] as [string, string, PageConfig];
        expect(profile).toBe("main");
        expect(id).toBe("0");
        expect(page.buttons["0"]?.label).toBe("ABC");
        expect(store.saveState).toBe("saved");
    });

    it("undoes after a save and schedules another write", async () => {
        const store = setupStore();

        store.setLabel("A");
        await vi.advanceTimersByTimeAsync(400);
        expect(mocks.savePage).toHaveBeenCalledTimes(1);

        store.undo();
        await vi.advanceTimersByTimeAsync(400);
        expect(mocks.savePage).toHaveBeenCalledTimes(2);
        const [, , page] = mocks.savePage.mock.calls[1] as [string, string, PageConfig];
        expect(page.buttons["0"]?.label).toBeUndefined();
    });

    it("flushes a pending write before switching pages", async () => {
        const store = setupStore();

        store.setLabel("A");
        await store.selectPage("1");

        expect(mocks.savePage).toHaveBeenCalledTimes(1);
        expect(mocks.loadPage).toHaveBeenCalledWith("main", "1");
        expect(store.currentPageId).toBe("1");
    });

    it("blocks the write while a page has an invalid step", async () => {
        const store = setupStore();
        store.currentPage = { buttons: { "0": { click: ["HID_KEY:CTRL+FOO"] } } };
        store.selectKey("0");

        store.setLabel("A");
        await vi.advanceTimersByTimeAsync(400);

        expect(mocks.savePage).not.toHaveBeenCalled();
        expect(store.saveState).toBe("blocked");
        expect(store.dirty).toBe(true);
    });

    it("keeps a page with invalid steps in memory when switching away", async () => {
        const store = setupStore();
        store.currentPage = { buttons: { "0": { click: ["NOPE:x"] } } };
        store.selectKey("0");
        store.setLabel("A");

        await store.selectPage("1");
        expect(store.currentPageId).toBe("1");
        expect(mocks.savePage).not.toHaveBeenCalled();

        await store.selectPage("0");
        expect(store.currentPageId).toBe("0");
        expect(store.currentPage.buttons["0"]?.label).toBe("A");
        expect(store.dirty).toBe(true);
        expect(store.saveState).toBe("blocked");
    });

    it("records one history entry for a multi-key apply", () => {
        const store = setupStore();
        store.currentPage = { buttons: { "0": { click: [] }, "1": { click: [] } } };
        store.selectKey("0");
        store.selectKey("1", true);

        store.setSelectedBackgroundColor("#123456");
        expect(store.currentPage.buttons["0"]?.backgroundColor).toBe("#123456");
        expect(store.currentPage.buttons["1"]?.backgroundColor).toBe("#123456");

        store.undo();
        expect(store.currentPage.buttons["0"]?.backgroundColor).toBeUndefined();
        expect(store.currentPage.buttons["1"]?.backgroundColor).toBeUndefined();
    });

    it("does not report its own save as an external change", async () => {
        const store = setupStore();
        store.setLabel("A");
        await vi.advanceTimersByTimeAsync(400);

        await store.checkExternalChanges();
        expect(store.externalChange).toBeNull();
    });

    it("writes the in-memory page when keeping local over an external edit", async () => {
        const store = setupStore();
        mocks.listPages.mockResolvedValue({
            ok: true,
            data: [{ id: "0", mtimeMs: 9000 }],
        });
        await store.checkExternalChanges();
        expect(store.externalChange).not.toBeNull();

        store.keepLocalPage();
        await vi.advanceTimersByTimeAsync(0);
        expect(mocks.savePage).toHaveBeenCalledTimes(1);
    });

    it("opens the lowest remaining page after the open page's library copy went", async () => {
        const store = setupStore();
        mocks.listPages.mockResolvedValue({ ok: true, data: [{ id: "1", mtimeMs: 2000 }] });

        await store.applyPageDeleted("main", "0");

        expect(store.currentPageId).toBe("1");
        expect(mocks.loadPage).toHaveBeenLastCalledWith("main", "1");
    });

    it("leaves the editor empty when the last page is deleted", async () => {
        const store = setupStore();
        mocks.listPages.mockResolvedValue({ ok: true, data: [] });

        await store.applyPageDeleted("main", "0");

        expect(store.currentPageId).toBeNull();
        expect(store.currentPage).toEqual({ buttons: {} });
        expect(store.dirty).toBe(false);
    });

    it("keeps the open page when another one is deleted", async () => {
        const store = setupStore();

        await store.applyPageDeleted("main", "1");

        expect(store.currentPageId).toBe("0");
        expect(mocks.loadPage).not.toHaveBeenCalled();
    });

    it("does not autosave a deleted page back into the library", async () => {
        const store = setupStore();
        store.setLabel("A");

        await store.applyPageDeleted("main", "0");
        await vi.advanceTimersByTimeAsync(400);

        expect(mocks.savePage).not.toHaveBeenCalled();
    });

    it("leaves the editor alone when the delete belonged to another profile", async () => {
        const store = setupStore();

        await store.applyPageDeleted("work", "1");

        expect(store.currentPageId).toBe("0");
        expect(mocks.listPages).not.toHaveBeenCalled();
    });

    it("opens a newly created profile without carrying the previous page id", async () => {
        const store = setupStore();
        store.activeProfile = "Default";
        store.profiles = [
            { name: "Default", isDefault: true },
            { name: "Gaming Room", isDefault: false },
        ];
        store.currentPageId = "1";
        mocks.createProfile.mockResolvedValue({ ok: true, data: { name: "Gaming Room" } });
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [
                { name: "Default", isDefault: true },
                { name: "Gaming Room", isDefault: false },
            ],
        });
        mocks.listPages.mockResolvedValue({ ok: true, data: [{ id: "0", mtimeMs: 3000 }] });

        // The switch must be atomic: when the new profile becomes active, the
        // previous profile's page "1" is already gone.
        const switches: Array<{ profile: string; pageId: string | null }> = [];
        const stop = watch(
            () => store.activeProfile,
            () => switches.push({ profile: store.activeProfile, pageId: store.currentPageId }),
            { flush: "sync" },
        );
        expect(await store.createProfile("Gaming Room")).toBe(true);
        stop();

        expect(switches).toEqual([{ profile: "Gaming Room", pageId: null }]);
        expect(store.activeProfile).toBe("Gaming Room");
        expect(store.currentPageId).toBe("0");
        expect(mocks.loadPage).toHaveBeenCalledWith("Gaming Room", "0");
        expect(mocks.loadPage).not.toHaveBeenCalledWith("Gaming Room", "1");
        expect(useAppStore().toasts).toEqual([]);
    });

    it("opens the first page of a newly created profile", async () => {
        const store = useProfileStore();
        mocks.createProfile.mockResolvedValue({ ok: true, data: { name: "main" } });
        mocks.listProfiles
            .mockResolvedValueOnce({ ok: true, data: [{ name: "main", isDefault: false }] })
            .mockResolvedValue({ ok: true, data: [{ name: "main", isDefault: true }] });
        mocks.listPages.mockResolvedValue({ ok: true, data: [{ id: "0", mtimeMs: 1000 }] });

        expect(await store.createProfile("main")).toBe(true);

        expect(mocks.setDefaultProfile).toHaveBeenCalledWith("main");
        expect(store.activeProfile).toBe("main");
        expect(store.currentPageId).toBe("0");
        expect(mocks.loadPage).toHaveBeenCalledWith("main", "0");
    });

    it("reports a failed create and leaves the open profile alone", async () => {
        const store = setupStore();
        store.profiles = [{ name: "main", isDefault: true }];
        mocks.createProfile.mockResolvedValue({
            ok: false,
            error: 'Profile already exists: "main"',
        });

        expect(await store.createProfile("main")).toBe(false);

        expect(store.activeProfile).toBe("main");
        expect(mocks.loadPage).not.toHaveBeenCalled();
        expect(useAppStore().toasts).toContainEqual(
            expect.objectContaining({ level: "error", message: 'Profile already exists: "main"' }),
        );
    });

    it("opens a profile under the sanitized name the service returns", async () => {
        const store = setupStore();
        mocks.createProfile.mockResolvedValue({ ok: true, data: { name: "v12" } });
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [{ name: "v12", isDefault: false }],
        });
        mocks.listPages.mockResolvedValue({ ok: true, data: [{ id: "0", mtimeMs: 3000 }] });

        expect(await store.createProfile("v1.2")).toBe(true);

        expect(mocks.setDefaultProfile).toHaveBeenCalledWith("v12");
        expect(store.activeProfile).toBe("v12");
        expect(store.currentPageId).toBe("0");
        expect(mocks.loadPage).toHaveBeenCalledWith("v12", "0");
        expect(useAppStore().toasts).toContainEqual(
            expect.objectContaining({ level: "info", message: 'Profile name saved as "v12"' }),
        );
    });

    it("renames to the sanitized name the service returns", async () => {
        const store = setupStore();
        store.activeProfile = "v1.2";
        store.profiles = [{ name: "v1.2", isDefault: true }];
        mocks.renameProfile.mockResolvedValue({
            ok: true,
            data: { name: "Gaming Room" },
        });
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [{ name: "Gaming Room", isDefault: true }],
        });

        await store.renameProfile("v1.2", "Gaming: Room");

        expect(store.activeProfile).toBe("Gaming Room");
        expect(mocks.setDefaultProfile).toHaveBeenCalledWith("Gaming Room");
        expect(useAppStore().toasts).toContainEqual(
            expect.objectContaining({
                level: "info",
                message: 'Profile name saved as "Gaming Room"',
            }),
        );
    });

    it("falls back to the default profile when the active profile is deleted", async () => {
        const store = setupStore();
        store.activeProfile = "Gaming Room";
        store.profiles = [
            { name: "Default", isDefault: true },
            { name: "Gaming Room", isDefault: false },
        ];
        store.pages = [{ id: "0", mtimeMs: 3000 }];
        store.currentPageId = "0";
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [{ name: "Default", isDefault: true }],
        });
        mocks.listPages.mockResolvedValue({ ok: true, data: [{ id: "3", mtimeMs: 4000 }] });

        await store.settleProfileWrites("Gaming Room");
        await store.applyProfileDeleted("Gaming Room");

        expect(store.activeProfile).toBe("Default");
        expect(store.currentPageId).toBe("3");
        expect(mocks.loadPage).toHaveBeenCalledWith("Default", "3");
        expect(mocks.setDefaultProfile).not.toHaveBeenCalled();
    });

    it("promotes the next profile when the active default is deleted", async () => {
        const store = setupStore();
        store.activeProfile = "Default";
        store.profiles = [
            { name: "Default", isDefault: true },
            { name: "Gaming Room", isDefault: false },
        ];
        store.pages = [{ id: "0", mtimeMs: 3000 }];
        mocks.listProfiles
            .mockResolvedValueOnce({
                ok: true,
                data: [{ name: "Gaming Room", isDefault: false }],
            })
            .mockResolvedValue({
                ok: true,
                data: [{ name: "Gaming Room", isDefault: true }],
            });
        mocks.listPages.mockResolvedValue({ ok: true, data: [{ id: "0", mtimeMs: 5000 }] });

        await store.settleProfileWrites("Default");
        await store.applyProfileDeleted("Default");

        expect(mocks.setDefaultProfile).toHaveBeenCalledWith("Gaming Room");
        expect(store.activeProfile).toBe("Gaming Room");
        expect(store.defaultProfile).toBe("Gaming Room");
    });

    it("flushes pending edits before a profile delete and writes nothing afterwards", async () => {
        const store = setupStore();
        store.activeProfile = "Gaming Room";
        store.profiles = [
            { name: "Default", isDefault: true },
            { name: "Gaming Room", isDefault: false },
        ];
        store.pages = [{ id: "0", mtimeMs: 3000 }];
        store.currentPageId = "0";
        store.currentPage = { buttons: { "0": { click: [] } } };
        store.selectKey("0");
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [{ name: "Default", isDefault: true }],
        });
        mocks.listPages.mockResolvedValue({ ok: true, data: [{ id: "0", mtimeMs: 5000 }] });

        store.setLabel("A");
        await store.settleProfileWrites("Gaming Room");
        // One write settles the edit before the main process deletes.
        expect(mocks.savePage).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS + 100);
        expect(mocks.savePage).toHaveBeenCalledTimes(1);
        expect(store.activeProfile).toBe("Gaming Room");

        await store.applyProfileDeleted("Gaming Room");
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS + 100);

        expect(mocks.savePage).toHaveBeenCalledTimes(1);
        expect(store.activeProfile).toBe("Default");
        expect(store.dirty).toBe(false);
    });

    it("settles an in-flight save before the profile delete", async () => {
        const store = setupStore();
        store.activeProfile = "Gaming Room";
        store.profiles = [
            { name: "Default", isDefault: true },
            { name: "Gaming Room", isDefault: false },
        ];
        store.pages = [{ id: "0", mtimeMs: 3000 }];
        store.currentPageId = "0";
        store.currentPage = { buttons: { "0": { click: [] } } };
        store.selectKey("0");
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [{ name: "Default", isDefault: true }],
        });
        mocks.listPages.mockResolvedValue({ ok: true, data: [{ id: "0", mtimeMs: 5000 }] });

        let finishSave: (value: { ok: true; data: undefined }) => void = () => {};
        mocks.savePage.mockReturnValue(
            new Promise((resolve) => {
                finishSave = resolve;
            }),
        );

        store.setLabel("A");
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
        expect(mocks.savePage).toHaveBeenCalledTimes(1);

        let settled = false;
        const settling = store.settleProfileWrites("Gaming Room").then(() => {
            settled = true;
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(settled).toBe(false);

        finishSave({ ok: true, data: undefined });
        await settling;
        expect(settled).toBe(true);
        // The aftermath runs only after the main process reports the library
        // copy gone; settling alone leaves the profile open.
        expect(store.activeProfile).toBe("Gaming Room");

        await store.applyProfileDeleted("Gaming Room");
        expect(store.activeProfile).toBe("Default");
    });

    it("copies a key and pastes it at the selected key as one undo step", () => {
        const store = setupStore();
        store.currentPage = {
            buttons: {
                "0": { label: "Home", backgroundColor: "#123456", click: ["PAGE:1"] },
            },
        };
        store.selectKey("0");

        expect(store.copySelectedKeys()).toBe(true);
        expect(store.canPaste).toBe(true);

        store.selectKey("7");
        expect(store.pasteClipboard()).toBe(true);
        expect(store.currentPage.buttons["7"]).toEqual(store.currentPage.buttons["0"]);
        expect(store.currentPage.buttons["0"]?.label).toBe("Home");

        store.undo();
        expect(store.currentPage.buttons["7"]).toBeUndefined();
        expect(store.currentPage.buttons["0"]?.label).toBe("Home");
    });

    it("duplicates the selection into free keys, selects the copies and undoes once", () => {
        const store = setupStore();
        store.currentPage = {
            buttons: {
                "0": { label: "A", click: [] },
                "1": { label: "B", click: [] },
            },
        };
        store.selectKey("0");
        store.selectKey("1", true);

        expect(store.duplicateSelectedKeys()).toBe(true);
        expect(store.currentPage.buttons["2"]?.label).toBe("A");
        expect(store.currentPage.buttons["3"]?.label).toBe("B");
        expect(store.selectedKeys).toEqual(["2", "3"]);

        store.undo();
        expect(store.currentPage.buttons["2"]).toBeUndefined();
        expect(store.currentPage.buttons["3"]).toBeUndefined();
    });

    it("never overwrites an occupied key on a drop unless an explicit swap is chosen", () => {
        const store = setupStore();
        store.currentPage = {
            buttons: {
                "0": { label: "A", click: [] },
                "1": { label: "B", click: [] },
            },
        };
        store.selectKey("0");

        expect(store.moveKey("0", "1")).toBe(false);
        expect(store.currentPage.buttons["0"]?.label).toBe("A");
        expect(store.currentPage.buttons["1"]?.label).toBe("B");

        expect(store.moveKey("0", "1", true)).toBe(true);
        expect(store.currentPage.buttons["0"]?.label).toBe("B");
        expect(store.currentPage.buttons["1"]?.label).toBe("A");
        expect(store.selectedKeys).toEqual(["1"]);

        store.undo();
        expect(store.currentPage.buttons["0"]?.label).toBe("A");
        expect(store.currentPage.buttons["1"]?.label).toBe("B");
    });

    it("moves a whole key to a free key and selects its new position", () => {
        const store = setupStore();
        store.currentPage = {
            buttons: {
                "0": {
                    label: "Greet",
                    imageName: "hello",
                    backgroundColor: "#112233",
                    click: ["CMD:hello:greet"],
                },
            },
        };
        store.selectKey("0");

        expect(store.moveKey("0", "8")).toBe(true);
        expect(store.currentPage.buttons["0"]).toBeUndefined();
        expect(store.currentPage.buttons["8"]).toEqual({
            label: "Greet",
            imageName: "hello",
            backgroundColor: "#112233",
            click: ["CMD:hello:greet"],
        });
        expect(store.selectedKeys).toEqual(["8"]);
    });

    it("drops an icon onto one key with undo and selects that key", () => {
        const store = setupStore();
        store.currentPage = { buttons: {} };
        store.selectKey("3");

        expect(store.setImageNameOnKey("5", "logo.png")).toBe(true);
        expect(store.currentPage.buttons["5"]?.imageName).toBe("logo");
        expect(store.selectedKeys).toEqual(["5"]);
        expect(store.setImageNameOnKey("5", "logo")).toBe(false);

        store.undo();
        expect(store.currentPage.buttons["5"]?.imageName).toBeUndefined();
    });

    it("keeps a separate undo trail per page and restores it after switching back", async () => {
        const store = setupStore();
        const pages: Record<string, PageConfig> = {
            "0": { buttons: { "0": { click: [] } } },
            "1": { buttons: {} },
        };
        mocks.savePage.mockImplementation(
            async (_profile: string, id: string, page: PageConfig) => {
                pages[id] = JSON.parse(JSON.stringify(page)) as PageConfig;
                return { ok: true, data: undefined };
            },
        );
        mocks.loadPage.mockImplementation(async (_profile: string, id: string) => ({
            ok: true,
            data: JSON.parse(JSON.stringify(pages[id])) as PageConfig,
        }));
        store.currentPage = pages["0"]!;

        store.setLabel("Home");
        expect(store.canUndo).toBe(true);
        await store.selectPage("1");
        expect(store.currentPageId).toBe("1");
        expect(store.canUndo).toBe(false);

        store.undo();
        expect(store.currentPage.buttons["0"]).toBeUndefined();

        await store.selectPage("0");
        expect(store.currentPage.buttons["0"]?.label).toBe("Home");
        expect(store.canUndo).toBe(true);
        store.undo();
        expect(store.currentPage.buttons["0"]?.label).toBeUndefined();
    });

    it("tracks dirty, saving, saved and error states and offers a retry", async () => {
        const store = setupStore();
        let finish: (value: { ok: true; data: undefined }) => void = () => {};
        mocks.savePage.mockReturnValueOnce(
            new Promise((resolve) => {
                finish = resolve;
            }),
        );
        store.setLabel("A");
        expect(store.saveState).toBe("dirty");

        const saving = store.saveNow();
        await vi.advanceTimersByTimeAsync(0);
        expect(store.saveState).toBe("saving");
        finish({ ok: true, data: undefined });
        await saving;
        expect(store.saveState).toBe("saved");

        mocks.savePage.mockResolvedValueOnce({ ok: false, error: "disk full" });
        store.setLabel("B");
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
        expect(store.saveState).toBe("error");
        expect(store.dirty).toBe(true);
        const toast = useAppStore().toasts.find((item) => item.message === "disk full");
        expect(toast?.action?.label).toBe("Try again");

        mocks.savePage.mockResolvedValue({ ok: true, data: undefined });
        toast?.action?.run();
        await vi.advanceTimersByTimeAsync(0);
        expect(store.saveState).toBe("saved");
    });

    it("shows a persistent load error during init and clears it on retry", async () => {
        const store = useProfileStore();
        expect(store.initializing).toBe(true);
        mocks.listProfiles.mockResolvedValueOnce({ ok: false, error: "disk unavailable" });

        await store.initProfiles();
        expect(store.initializing).toBe(false);
        expect(store.loadError).toBe("disk unavailable");
        expect(useAppStore().toasts).toEqual([]);

        mocks.listProfiles.mockResolvedValue({ ok: true, data: [] });
        await store.initProfiles();
        expect(store.loadError).toBeNull();
        expect(store.profiles).toEqual([]);
    });

    it("adds keys to the selection without toggling them off", () => {
        const store = setupStore();
        store.selectKey("0");
        store.addKeyToSelection("2");
        store.addKeyToSelection("0");
        expect(store.selectedKeys).toEqual(["0", "2"]);
    });

    it("reports page loading while a page is read from storage", async () => {
        const store = setupStore();
        let finish: (value: { ok: true; data: PageConfig }) => void = () => {};
        mocks.loadPage.mockReturnValueOnce(
            new Promise((resolve) => {
                finish = resolve;
            }),
        );
        const loading = store.selectPage("1");
        await Promise.resolve();
        await Promise.resolve();
        expect(store.pageLoading).toBe(true);
        finish({ ok: true, data: { buttons: {} } });
        await loading;
        expect(store.pageLoading).toBe(false);
        expect(store.currentPageId).toBe("1");
    });

    it("records separate undo steps for two keys edited in the same coalescing window", () => {
        const store = setupStore();
        store.selectKey("0");
        store.setLabel("zero");
        store.selectKey("1");
        store.setLabel("one");
        store.selectKey("0");
        store.setLabel("zero again");

        store.undo();
        expect(store.currentPage.buttons["0"]?.label).toBe("zero");
        expect(store.currentPage.buttons["1"]?.label).toBe("one");
        store.undo();
        expect(store.currentPage.buttons["0"]?.label).toBe("zero");
        expect(store.currentPage.buttons["1"]?.label).toBeUndefined();
        store.undo();
        expect(store.currentPage.buttons["0"]?.label).toBeUndefined();
    });

    it("keeps step and bulk edits separate across different keys and selections", () => {
        const store = setupStore();
        store.currentPage = {
            buttons: {
                "0": { click: ["PAGE:1", "PAGE:2"], backgroundColor: undefined },
                "1": { click: ["PAGE:3", "PAGE:4"] },
                "2": { click: [] },
            },
        };
        store.selectKey("0");
        store.updateAction(0, "PAGE:5");
        store.selectKey("1");
        store.updateAction(0, "PAGE:6");
        store.undo();
        expect(store.currentPage.buttons["1"]?.click[0]).toBe("PAGE:3");
        expect(store.currentPage.buttons["0"]?.click[0]).toBe("PAGE:5");
        store.undo();
        expect(store.currentPage.buttons["0"]?.click[0]).toBe("PAGE:1");

        store.selectKey("0");
        store.selectKey("1", true);
        store.setSelectedBackgroundColor("#111111");
        store.selectKey("2");
        store.setSelectedBackgroundColor("#222222");
        store.undo();
        expect(store.currentPage.buttons["2"]?.backgroundColor).toBeUndefined();
        expect(store.currentPage.buttons["0"]?.backgroundColor).toBe("#111111");
        store.undo();
        expect(store.currentPage.buttons["0"]?.backgroundColor).toBeUndefined();
    });

    it("ignores a late page response after a quick double page switch", async () => {
        const store = setupStore();
        store.pages = [
            { id: "0", mtimeMs: 1000 },
            { id: "1", mtimeMs: 2000 },
            { id: "2", mtimeMs: 3000 },
        ];
        const pending = new Map<string, (value: { ok: true; data: PageConfig }) => void>();
        mocks.loadPage.mockImplementation(
            (_profile: string, id: string) =>
                new Promise((resolve) => {
                    pending.set(id, resolve);
                }),
        );
        const flush = async (): Promise<void> => {
            for (let index = 0; index < 5; index++) {
                await Promise.resolve();
            }
        };

        const first = store.selectPage("1");
        const second = store.selectPage("2");
        await flush();
        expect(pending.has("1")).toBe(true);
        expect(pending.has("2")).toBe(true);

        pending.get("2")!({ ok: true, data: { buttons: { "0": { label: "Two", click: [] } } } });
        await flush();
        pending.get("1")!({ ok: true, data: { buttons: { "0": { label: "One", click: [] } } } });
        await Promise.all([first, second]);

        expect(store.currentPageId).toBe("2");
        expect(store.currentPage.buttons["0"]?.label).toBe("Two");
    });

    it("ignores a stale page load after switching profiles A to B and back to A", async () => {
        const store = setupStore();
        store.profiles = [
            { name: "main", isDefault: true },
            { name: "other", isDefault: false },
        ];
        let resolveStale: ((value: { ok: true; data: PageConfig }) => void) | null = null;
        mocks.loadPage.mockImplementation((profile: string, id: string) => {
            if (profile === "main" && id === "1") {
                return new Promise((resolve) => {
                    resolveStale = resolve;
                });
            }
            if (profile === "other") {
                return Promise.resolve({
                    ok: true,
                    data: { buttons: { "0": { label: "Other", click: [] } } },
                });
            }
            return Promise.resolve({
                ok: true,
                data: { buttons: { "0": { label: "Main zero", click: [] } } },
            });
        });
        mocks.listPages.mockImplementation(async (profile: string) => ({
            ok: true,
            data:
                profile === "other"
                    ? [{ id: "0", mtimeMs: 3000 }]
                    : [
                          { id: "0", mtimeMs: 1000 },
                          { id: "1", mtimeMs: 2000 },
                      ],
        }));
        const flush = async (): Promise<void> => {
            for (let index = 0; index < 5; index++) {
                await Promise.resolve();
            }
        };

        const stale = store.loadPage("1");
        await flush();
        expect(resolveStale).not.toBeNull();
        await store.selectProfile("other");
        await store.selectProfile("main");
        resolveStale!({ ok: true, data: { buttons: { "0": { label: "Stale", click: [] } } } });
        await stale;

        expect(store.activeProfile).toBe("main");
        expect(store.currentPageId).toBe("0");
        expect(store.currentPage.buttons["0"]?.label).toBe("Main zero");
    });

    it("keeps an in-memory deferred page when a late disk load resolves", async () => {
        const store = setupStore();
        store.currentPage = {
            buttons: { "0": { label: "In memory", click: ["NOPE:x"] } },
        };
        let resolveSlow: ((value: { ok: true; data: PageConfig }) => void) | null = null;
        mocks.loadPage.mockImplementation((_profile: string, id: string) =>
            id === "1"
                ? new Promise((resolve) => {
                      resolveSlow = resolve;
                  })
                : Promise.resolve({ ok: true, data: { buttons: {} } }),
        );
        const flush = async (): Promise<void> => {
            for (let index = 0; index < 5; index++) {
                await Promise.resolve();
            }
        };
        store.dirty = true;

        const slow = store.selectPage("1");
        await flush();
        expect(resolveSlow).not.toBeNull();

        const back = store.loadPage("0");
        await back;
        expect(store.currentPageId).toBe("0");
        expect(store.currentPage.buttons["0"]?.label).toBe("In memory");

        resolveSlow!({ ok: true, data: { buttons: { "0": { label: "Page one", click: [] } } } });
        await slow;
        expect(store.currentPageId).toBe("0");
        expect(store.currentPage.buttons["0"]?.label).toBe("In memory");
    });

    it("deduplicates the selection when a moved key lands on a selected key", () => {
        const store = setupStore();
        store.currentPage = {
            buttons: {
                "0": { label: "A", click: [] },
                "10": { click: [] },
            },
        };
        store.selectKey("0");
        store.addKeyToSelection("10");
        expect(store.moveKey("0", "10")).toBe(true);
        expect(store.selectedKeys).toEqual(["10"]);
    });

    it("refuses to paste over occupied keys until overwrite is confirmed", () => {
        const store = setupStore();
        store.currentPage = {
            buttons: {
                "0": { label: "Source", click: [] },
                "1": { label: "Target", click: [] },
            },
        };
        store.selectKey("0");
        expect(store.copySelectedKeys()).toBe(true);
        store.selectKey("1");

        expect(store.pasteConflicts()).toEqual(["1"]);
        expect(store.pasteClipboard()).toBe(false);
        expect(store.currentPage.buttons["1"]?.label).toBe("Target");

        expect(store.pasteClipboard(true)).toBe(true);
        expect(store.currentPage.buttons["1"]?.label).toBe("Source");
        store.undo();
        expect(store.currentPage.buttons["1"]?.label).toBe("Target");
    });

    it("reports a partial duplicate and keeps valid selected keys after undo", () => {
        const store = setupStore();
        const buttons: PageConfig["buttons"] = {};
        for (let index = 0; index < 13; index++) {
            buttons[String(index)] = { label: `K${index}`, click: [] };
        }
        store.currentPage = { buttons };
        store.selectKey("0");
        store.addKeyToSelection("1");
        store.addKeyToSelection("2");

        expect(store.duplicateSelectedKeys()).toBe(true);
        expect(store.selectedKeys).toEqual(["13", "14"]);
        expect(useAppStore().toasts).toContainEqual(
            expect.objectContaining({
                level: "warning",
                message: "Copied 2 of 3 keys. There was no free key for the rest.",
            }),
        );

        store.undo();
        expect(store.currentPage.buttons["13"]).toBeUndefined();
        expect(store.currentPage.buttons["14"]).toBeUndefined();
        expect(store.selectedKeys).toEqual(["13", "14"]);
    });

    it("removes only invalid key positions from the selection after undo", () => {
        const store = setupStore();
        store.setLabel("Changed");
        store.selectedKeys = ["0", "99"];
        store.undo();
        expect(store.selectedKeys).toEqual(["0"]);
    });

    it("keeps the loaded board when a later profile refresh fails", async () => {
        const store = setupStore();
        mocks.listProfiles.mockResolvedValueOnce({ ok: false, error: "wireless hiccup" });

        expect(await store.refreshProfiles()).toBe(false);
        expect(store.loadError).toBeNull();
        expect(store.currentPageId).toBe("0");
        expect(store.currentPage.buttons["0"]).toBeDefined();
        const toast = useAppStore().toasts.find((item) => item.message === "wireless hiccup");
        expect(toast?.level).toBe("error");
        expect(toast?.action?.label).toBe("Try again");
    });

    it("keeps page history across a profile rename without clearing other profiles", async () => {
        const store = setupStore();
        store.activeProfile = "main";
        store.profiles = [
            { name: "main", isDefault: true },
            { name: "work", isDefault: false },
        ];
        const pagesByProfile: Record<string, Record<string, PageConfig>> = {
            main: { "0": { buttons: { "0": { click: [] } } } },
            work: { "0": { buttons: {} } },
        };
        mocks.listPages.mockImplementation(async (profile: string) => ({
            ok: true,
            data: Object.keys(pagesByProfile[profile] ?? {}).map((id) => ({
                id,
                mtimeMs: 1000,
            })),
        }));
        mocks.loadPage.mockImplementation(async (profile: string, id: string) => ({
            ok: true,
            data: JSON.parse(
                JSON.stringify(pagesByProfile[profile]?.[id] ?? { buttons: {} }),
            ) as PageConfig,
        }));
        mocks.savePage.mockImplementation(async (profile: string, id: string, page: PageConfig) => {
            pagesByProfile[profile] ??= {};
            pagesByProfile[profile]![id] = JSON.parse(JSON.stringify(page)) as PageConfig;
            return { ok: true, data: undefined };
        });
        store.setLabel("Main label");
        await store.selectProfile("work");
        store.selectKey("0");
        store.setLabel("Work label");
        expect(store.canUndo).toBe(true);

        mocks.renameProfile.mockResolvedValue({ ok: true, data: { name: "renamed" } });
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [
                { name: "main", isDefault: false },
                { name: "renamed", isDefault: true },
            ],
        });
        await store.renameProfile("work", "renamed");
        expect(store.activeProfile).toBe("renamed");
        expect(store.canUndo).toBe(true);
        store.undo();
        expect(store.currentPage.buttons["0"]?.label).toBeUndefined();

        await store.selectProfile("main");
        expect(store.canUndo).toBe(true);
    });

    it("keeps a deferred page when its profile is renamed", async () => {
        const store = setupStore();
        store.activeProfile = "work";
        store.profiles = [
            { name: "main", isDefault: true },
            { name: "work", isDefault: false },
        ];
        store.currentPage = {
            buttons: { "0": { label: "In memory", click: ["NOPE:x"] } },
        };
        store.dirty = true;
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [
                { name: "main", isDefault: true },
                { name: "renamed", isDefault: false },
            ],
        });
        mocks.listPages.mockResolvedValue({ ok: true, data: [{ id: "0", mtimeMs: 1000 }] });
        mocks.renameProfile.mockResolvedValue({ ok: true, data: { name: "renamed" } });

        await store.selectProfile("main");
        await store.renameProfile("work", "renamed");
        await store.selectProfile("renamed");

        expect(store.activeProfile).toBe("renamed");
        expect(store.currentPageId).toBe("0");
        expect(store.currentPage.buttons["0"]?.label).toBe("In memory");
        expect(store.saveState).toBe("blocked");
    });

    it("suppresses success toasts for default and import when the refresh fails", async () => {
        const store = setupStore();
        store.profiles = [{ name: "main", isDefault: true }];
        mocks.setDefaultProfile.mockResolvedValue({ ok: true, data: undefined });
        mocks.listProfiles.mockResolvedValueOnce({ ok: false, error: "list down" });
        await store.setDefaultProfile("main");
        expect(useAppStore().toasts).not.toContainEqual(
            expect.objectContaining({ level: "success" }),
        );
        expect(useAppStore().toasts).toContainEqual(
            expect.objectContaining({ level: "error", message: "list down" }),
        );

        useAppStore().toasts.splice(0);
        mocks.importProfile.mockResolvedValue({ ok: true, data: { name: "Imported" } });
        mocks.listProfiles.mockResolvedValueOnce({ ok: false, error: "still down" });
        await store.importProfile();
        expect(useAppStore().toasts).not.toContainEqual(
            expect.objectContaining({ level: "success" }),
        );
        expect(useAppStore().toasts).toContainEqual(
            expect.objectContaining({ level: "error", message: "still down" }),
        );
    });
});
