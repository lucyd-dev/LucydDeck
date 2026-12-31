import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { watch } from "vue";
import type { PageConfig, PageMeta, ProfileMeta } from "@shared/types";

const mocks = vi.hoisted(() => ({
    savePage: vi.fn(),
    loadPage: vi.fn(),
    listPages: vi.fn(),
    listProfiles: vi.fn(),
    duplicatePage: vi.fn(),
    createProfile: vi.fn(),
    renameProfile: vi.fn(),
    setDefaultProfile: vi.fn(),
    importProfile: vi.fn(),
    exportProfile: vi.fn(),
}));

vi.mock("@/ipc/client", () => ({ storageClient: mocks }));
vi.mock("@/ipc/events", () => ({
    on: () => 0,
    eventChannels: { toast: "toast", usb: "usb" },
}));

import { COALESCE_WINDOW_MS } from "@/editor/pageDocument";
import { useAppStore } from "./appStore";
import { useProfileStore } from "./profileStore";

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

interface Fixture {
    store: ReturnType<typeof useProfileStore>;
    files: Record<string, PageConfig>;
    pagesByProfile: Record<string, PageMeta[]>;
}

function defaultFiles(): Record<string, PageConfig> {
    return {
        "main/0": { buttons: { "0": { click: [] } } },
        "main/1": { buttons: {} },
    };
}

async function seed(
    options: {
        files?: Record<string, PageConfig>;
        profiles?: ProfileMeta[];
        active?: string;
    } = {},
): Promise<Fixture> {
    const files = options.files ?? defaultFiles();
    const profiles = options.profiles ?? [{ name: "main", isDefault: true }];
    const pagesByProfile: Record<string, PageMeta[]> = {};
    let clock = 1000;
    for (const key of Object.keys(files)) {
        const separator = key.indexOf("/");
        const profile = key.slice(0, separator);
        const id = key.slice(separator + 1);
        (pagesByProfile[profile] ??= []).push({ id, mtimeMs: (clock += 1000) });
    }
    for (const list of Object.values(pagesByProfile)) {
        list.sort((a, b) => Number(a.id) - Number(b.id));
    }
    mocks.listProfiles.mockResolvedValue({ ok: true, data: profiles });
    mocks.listPages.mockImplementation(async (profile: string) => ({
        ok: true,
        data: clone(pagesByProfile[profile] ?? []),
    }));
    mocks.loadPage.mockImplementation(async (profile: string, id: string) => ({
        ok: true,
        data: clone(files[`${profile}/${id}`] ?? { buttons: {} }),
    }));
    mocks.savePage.mockImplementation(async (profile: string, id: string, page: PageConfig) => {
        files[`${profile}/${id}`] = clone(page);
        return { ok: true, data: undefined };
    });
    const store = useProfileStore();
    await store.intents.init();
    if (options.active !== undefined && store.session.activeProfile !== options.active) {
        await store.intents.selectProfile(options.active);
    }
    return { store, files, pagesByProfile };
}

describe("profileStore public surface and projections", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
    });

    it("exposes only session, editor and intents", async () => {
        const store = useProfileStore();
        const keys = Object.keys(store).filter(
            (key) => !key.startsWith("$") && !key.startsWith("_"),
        );
        expect(keys.sort()).toEqual(["editor", "intents", "session"]);
        const module = await import("./profileStore");
        expect(Object.keys(module)).toEqual(["useProfileStore"]);
    });

    it("returns readonly page and session projections", async () => {
        const { store } = await seed();
        expect(store.session.activeProfile).toBe("main");
        expect(store.session.currentPageId).toBe("0");
        expect(Object.isFrozen(store.editor)).toBe(true);
        expect(Object.isFrozen(store.editor.page)).toBe(true);
        expect(Object.isFrozen(store.editor.page.buttons)).toBe(true);
        expect(Object.isFrozen(store.editor.board)).toBe(true);
        expect(store.editor.board).toHaveLength(15);
        expect(Object.isFrozen(store.editor.board[0])).toBe(true);
        expect(Object.isFrozen(store.editor.selection)).toBe(true);
        expect(Object.isFrozen(store.editor.selection.keys)).toBe(true);
        expect(Object.isFrozen(store.editor.selection.pasteConflicts)).toBe(true);
        expect(Object.isFrozen(store.editor.selected)).toBe(true);
        expect(Object.isFrozen(store.editor.selected.steps)).toBe(true);
        expect(Object.isFrozen(store.editor.history)).toBe(true);
        expect(Object.isFrozen(store.editor.save)).toBe(true);
        expect(store.editor.board[0]?.occupied).toBe(false);
        expect(store.editor.save.state).toBe("saved");

        expect(Object.isFrozen(store.session)).toBe(true);
        expect(Object.isFrozen(store.session.profiles)).toBe(true);
        expect(Object.isFrozen(store.session.profiles[0])).toBe(true);
        expect(Object.isFrozen(store.session.pages[0])).toBe(true);
        expect(Object.isFrozen(store.editor.thumbnails)).toBe(true);
        const thumbnail = store.editor.thumbnails["0"];
        expect(thumbnail).toBeDefined();
        expect(Object.isFrozen(thumbnail)).toBe(true);
        expect(Object.isFrozen(thumbnail?.cells)).toBe(true);
        const profiles = store.session.profiles as ProfileMeta[];
        expect(() => profiles.push({ name: "mutated", isDefault: false })).toThrow();
    });
});

describe("profileStore session lifecycle", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        setActivePinia(createPinia());
        mocks.createProfile.mockResolvedValue({ ok: true, data: { name: "new" } });
        mocks.renameProfile.mockResolvedValue({ ok: true, data: { name: "renamed" } });
        mocks.setDefaultProfile.mockResolvedValue({ ok: true, data: undefined });
        mocks.importProfile.mockResolvedValue({ ok: true, data: null });
        mocks.exportProfile.mockResolvedValue({ ok: true, data: null });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("starts initializing, shows a persistent load error and clears it on retry", async () => {
        const store = useProfileStore();
        expect(store.session.initializing).toBe(true);
        mocks.listProfiles.mockResolvedValueOnce({ ok: false, error: "disk unavailable" });

        await store.intents.init();
        expect(store.session.initializing).toBe(false);
        expect(store.session.loadError).toBe("disk unavailable");
        expect(useAppStore().toasts).toEqual([]);

        mocks.listProfiles.mockResolvedValue({ ok: true, data: [] });
        await store.intents.init();
        expect(store.session.loadError).toBeNull();
        expect(store.session.profiles).toEqual([]);
        expect(store.session.hasProfile).toBe(false);
    });

    it("loads the default profile and its pages on init", async () => {
        const { store } = await seed({
            profiles: [
                { name: "Default", isDefault: true },
                { name: "Gaming Room", isDefault: false },
            ],
            files: {
                "Default/0": { buttons: { "0": { label: "Home", click: [] } } },
                "Gaming Room/0": { buttons: {} },
            },
        });
        expect(store.session.activeProfile).toBe("Default");
        expect(store.session.pages.map((page) => page.id)).toEqual(["0"]);
        expect(store.editor.page.buttons["0"]?.label).toBe("Home");
    });

    it("reports page loading while a page is read from storage", async () => {
        const { store } = await seed();
        let finish!: (value: { ok: true; data: PageConfig }) => void;
        mocks.loadPage.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finish = resolve;
                }),
        );
        const loading = store.intents.selectPage("1");
        await Promise.resolve();
        await Promise.resolve();
        expect(store.session.pageLoading).toBe(true);
        finish({ ok: true, data: { buttons: {} } });
        await loading;
        expect(store.session.pageLoading).toBe(false);
        expect(store.session.currentPageId).toBe("1");
    });

    it("ignores a late page response after a quick double page switch", async () => {
        const files: Record<string, PageConfig> = {
            "main/0": { buttons: {} },
            "main/1": { buttons: { "0": { label: "One", click: [] } } },
            "main/2": { buttons: { "0": { label: "Two", click: [] } } },
        };
        const { store } = await seed({ files });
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

        const first = store.intents.selectPage("1");
        const second = store.intents.selectPage("2");
        await flush();
        expect(pending.has("1")).toBe(true);
        expect(pending.has("2")).toBe(true);

        pending.get("2")!({ ok: true, data: clone(files["main/2"]!) });
        await flush();
        pending.get("1")!({ ok: true, data: clone(files["main/1"]!) });
        await Promise.all([first, second]);

        expect(store.session.currentPageId).toBe("2");
        expect(store.editor.page.buttons["0"]?.label).toBe("Two");
    });

    it("ignores a stale page load after switching profiles A to B and back to A", async () => {
        const files: Record<string, PageConfig> = {
            "main/0": { buttons: { "0": { label: "Main zero", click: [] } } },
            "main/1": { buttons: { "0": { label: "Stale", click: [] } } },
            "other/0": { buttons: { "0": { label: "Other", click: [] } } },
        };
        const { store } = await seed({
            files,
            profiles: [
                { name: "main", isDefault: true },
                { name: "other", isDefault: false },
            ],
        });
        let resolveStale!: (value: { ok: true; data: PageConfig }) => void;
        let staleCalls = 0;
        mocks.loadPage.mockImplementation((profile: string, id: string) => {
            if (profile === "main" && id === "1" && staleCalls++ === 0) {
                return new Promise((resolve) => {
                    resolveStale = resolve;
                });
            }
            return Promise.resolve({ ok: true, data: clone(files[`${profile}/${id}`]!) });
        });
        const flush = async (): Promise<void> => {
            for (let index = 0; index < 5; index++) {
                await Promise.resolve();
            }
        };

        const stale = store.intents.selectPage("1");
        await flush();
        await store.intents.selectProfile("other");
        await store.intents.selectProfile("main");
        resolveStale({ ok: true, data: { buttons: { "0": { label: "Stale", click: [] } } } });
        await stale;

        expect(store.session.activeProfile).toBe("main");
        expect(store.session.currentPageId).toBe("0");
        expect(store.editor.page.buttons["0"]?.label).toBe("Main zero");
    });

    it("switches pages after the document flushes pending edits (session integration)", async () => {
        vi.useFakeTimers();
        const { store } = await seed();
        store.intents.selectKey("0");
        store.intents.setLabel("A");
        await store.intents.selectPage("1");

        expect(mocks.savePage).toHaveBeenCalled();
        expect(store.session.currentPageId).toBe("1");
    });

    it("routes a deferred invalid page through the session (integration)", async () => {
        vi.useFakeTimers();
        const { store } = await seed({
            files: {
                "main/0": { buttons: { "0": { click: ["NOPE:x"] } } },
                "main/1": { buttons: {} },
            },
        });
        store.intents.selectKey("0");
        store.intents.setLabel("A");

        await store.intents.selectPage("1");
        expect(store.session.currentPageId).toBe("1");
        expect(mocks.savePage).not.toHaveBeenCalled();
        expect(useAppStore().toasts).toContainEqual(expect.objectContaining({ level: "warning" }));

        await store.intents.selectPage("0");
        expect(store.session.currentPageId).toBe("0");
        expect(store.editor.page.buttons["0"]?.label).toBe("A");
        expect(store.editor.save.dirty).toBe(true);
        expect(store.editor.save.state).toBe("blocked");
    });

    it("creates a page at the next free id and opens it", async () => {
        const { store } = await seed();
        await store.intents.createPage();
        expect(mocks.savePage).toHaveBeenCalledWith("main", "2", { buttons: {} });
        expect(store.session.currentPageId).toBe("2");
        expect(store.editor.page).toEqual({ buttons: {} });
    });

    it("warns when asked to create a page without a profile", async () => {
        mocks.listProfiles.mockResolvedValue({ ok: true, data: [] });
        const store = useProfileStore();
        await store.intents.init();
        await store.intents.createPage();
        expect(useAppStore().toasts).toContainEqual(
            expect.objectContaining({ level: "warning", message: "Select a profile first" }),
        );
    });

    it("opens a newly created profile without carrying the previous page id", async () => {
        const { store } = await seed({
            profiles: [{ name: "Default", isDefault: true }],
            files: { "Default/0": { buttons: {} }, "Default/1": { buttons: {} } },
        });
        await store.intents.selectPage("1");
        mocks.createProfile.mockResolvedValue({ ok: true, data: { name: "Gaming Room" } });
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [
                { name: "Default", isDefault: true },
                { name: "Gaming Room", isDefault: false },
            ],
        });
        mocks.listPages.mockImplementation(async (profile: string) => ({
            ok: true,
            data: profile === "Gaming Room" ? [{ id: "0", mtimeMs: 3000 }] : [],
        }));

        const switches: Array<{ profile: string; pageId: string | null }> = [];
        const stop = watch(
            () => store.session.activeProfile,
            () =>
                switches.push({
                    profile: store.session.activeProfile,
                    pageId: store.session.currentPageId,
                }),
            { flush: "sync" },
        );
        expect(await store.intents.createProfile("Gaming Room")).toBe(true);
        stop();

        expect(switches).toEqual([{ profile: "Gaming Room", pageId: null }]);
        expect(store.session.activeProfile).toBe("Gaming Room");
        expect(store.session.currentPageId).toBe("0");
        expect(useAppStore().toasts).toEqual([]);
    });

    it("opens the first page of a newly created profile and makes it the default", async () => {
        mocks.createProfile.mockResolvedValue({ ok: true, data: { name: "main" } });
        mocks.listProfiles
            .mockResolvedValueOnce({ ok: true, data: [{ name: "main", isDefault: false }] })
            .mockResolvedValue({ ok: true, data: [{ name: "main", isDefault: true }] });
        mocks.listPages.mockResolvedValue({ ok: true, data: [{ id: "0", mtimeMs: 1000 }] });
        mocks.loadPage.mockResolvedValue({ ok: true, data: { buttons: {} } });
        const store = useProfileStore();

        expect(await store.intents.createProfile("main")).toBe(true);
        expect(mocks.setDefaultProfile).toHaveBeenCalledWith("main");
        expect(store.session.activeProfile).toBe("main");
        expect(store.session.currentPageId).toBe("0");
    });

    it("reports a failed create and leaves the open profile alone", async () => {
        const { store } = await seed();
        mocks.createProfile.mockResolvedValue({
            ok: false,
            error: 'Profile already exists: "main"',
        });
        expect(await store.intents.createProfile("main")).toBe(false);
        expect(store.session.activeProfile).toBe("main");
        expect(useAppStore().toasts).toContainEqual(
            expect.objectContaining({ level: "error", message: 'Profile already exists: "main"' }),
        );
    });

    it("opens a profile under the sanitized name the service returns", async () => {
        const { store } = await seed();
        mocks.createProfile.mockResolvedValue({ ok: true, data: { name: "v12" } });
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [
                { name: "main", isDefault: true },
                { name: "v12", isDefault: false },
            ],
        });
        mocks.listPages.mockResolvedValue({ ok: true, data: [{ id: "0", mtimeMs: 3000 }] });
        mocks.loadPage.mockResolvedValue({ ok: true, data: { buttons: {} } });

        expect(await store.intents.createProfile("v1.2")).toBe(true);
        expect(store.session.activeProfile).toBe("v12");
        expect(useAppStore().toasts).toContainEqual(
            expect.objectContaining({ level: "info", message: 'Profile name saved as "v12"' }),
        );
    });

    it("renames to the sanitized name the service returns", async () => {
        const { store } = await seed({
            profiles: [{ name: "v1.2", isDefault: true }],
            files: { "v1.2/0": { buttons: {} } },
        });
        mocks.renameProfile.mockResolvedValue({ ok: true, data: { name: "Gaming Room" } });
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [{ name: "Gaming Room", isDefault: true }],
        });

        await store.intents.renameProfile("v1.2", "Gaming: Room");
        expect(store.session.activeProfile).toBe("Gaming Room");
        expect(mocks.setDefaultProfile).toHaveBeenCalledWith("Gaming Room");
        expect(useAppStore().toasts).toContainEqual(
            expect.objectContaining({
                level: "info",
                message: 'Profile name saved as "Gaming Room"',
            }),
        );
    });

    it("falls back to the default profile when the active profile is deleted", async () => {
        const { store } = await seed({
            profiles: [
                { name: "Default", isDefault: true },
                { name: "Gaming Room", isDefault: false },
            ],
            files: {
                "Default/3": { buttons: {} },
                "Gaming Room/0": { buttons: {} },
            },
            active: "Gaming Room",
        });
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [{ name: "Default", isDefault: true }],
        });
        mocks.listPages.mockImplementation(async (profile: string) => ({
            ok: true,
            data: profile === "Default" ? [{ id: "3", mtimeMs: 4000 }] : [],
        }));

        await store.intents.settleProfileWrites("Gaming Room");
        await store.intents.applyProfileDeleted("Gaming Room");

        expect(store.session.activeProfile).toBe("Default");
        expect(store.session.currentPageId).toBe("3");
        expect(mocks.setDefaultProfile).not.toHaveBeenCalled();
    });

    it("promotes the next profile when the active default is deleted", async () => {
        const { store } = await seed({
            profiles: [
                { name: "Default", isDefault: true },
                { name: "Gaming Room", isDefault: false },
            ],
            files: {
                "Default/0": { buttons: {} },
                "Gaming Room/0": { buttons: {} },
            },
        });
        mocks.listProfiles
            .mockResolvedValueOnce({
                ok: true,
                data: [{ name: "Gaming Room", isDefault: false }],
            })
            .mockResolvedValue({
                ok: true,
                data: [{ name: "Gaming Room", isDefault: true }],
            });

        await store.intents.applyProfileDeleted("Default");
        expect(mocks.setDefaultProfile).toHaveBeenCalledWith("Gaming Room");
        expect(store.session.activeProfile).toBe("Gaming Room");
        expect(store.session.defaultProfile).toBe("Gaming Room");
    });

    it("settles profile writes before delete and clears the active profile afterwards (integration)", async () => {
        vi.useFakeTimers();
        const { store } = await seed({
            profiles: [
                { name: "Default", isDefault: true },
                { name: "Gaming Room", isDefault: false },
            ],
            files: {
                "Default/0": { buttons: {} },
                "Gaming Room/0": { buttons: { "0": { click: [] } } },
            },
            active: "Gaming Room",
        });
        mocks.listProfiles.mockResolvedValue({
            ok: true,
            data: [{ name: "Default", isDefault: true }],
        });

        store.intents.selectKey("0");
        store.intents.setLabel("A");
        const savesBefore = mocks.savePage.mock.calls.length;
        await store.intents.settleProfileWrites("Gaming Room");
        expect(mocks.savePage).toHaveBeenCalledTimes(savesBefore + 1);
        await vi.advanceTimersByTimeAsync(500);
        expect(mocks.savePage).toHaveBeenCalledTimes(savesBefore + 1);

        await store.intents.applyProfileDeleted("Gaming Room");
        await vi.advanceTimersByTimeAsync(500);
        expect(mocks.savePage).toHaveBeenCalledTimes(savesBefore + 1);
        expect(store.session.activeProfile).toBe("Default");
        expect(store.editor.save.dirty).toBe(false);
    });

    it("applies page delete aftermaths: next page, empty editor, or untouched other page", async () => {
        const { store } = await seed({
            files: {
                "main/0": { buttons: { "0": { label: "Home", click: [] } } },
                "main/1": { buttons: { "0": { label: "One", click: [] } } },
                "main/2": { buttons: { "0": { label: "Two", click: [] } } },
            },
        });
        // Deleting another page leaves the open page alone.
        await store.intents.applyPageDeleted("main", "2");
        expect(store.session.currentPageId).toBe("0");

        // Deleting the open page opens the lowest remaining page from disk.
        mocks.listPages.mockResolvedValue({ ok: true, data: [{ id: "1", mtimeMs: 2000 }] });
        await store.intents.applyPageDeleted("main", "0");
        expect(store.session.currentPageId).toBe("1");
        expect(store.editor.page.buttons["0"]?.label).toBe("One");

        // Deleting the last page leaves the editor empty.
        mocks.listPages.mockResolvedValue({ ok: true, data: [] });
        await store.intents.applyPageDeleted("main", "1");
        expect(store.session.currentPageId).toBeNull();
        expect(store.editor.page).toEqual({ buttons: {} });
        expect(store.editor.save.dirty).toBe(false);
    });

    it("leaves the editor alone when the delete belonged to another profile", async () => {
        const { store } = await seed();
        const pagesBefore = mocks.listPages.mock.calls.length;
        await store.intents.applyPageDeleted("work", "1");
        expect(store.session.currentPageId).toBe("0");
        expect(mocks.listPages.mock.calls.length).toBe(pagesBefore);
    });

    it("keeps the loaded board when a later profile refresh fails and offers retry", async () => {
        const { store } = await seed();
        mocks.setDefaultProfile.mockResolvedValue({ ok: true, data: undefined });
        mocks.listProfiles.mockResolvedValueOnce({ ok: false, error: "wireless hiccup" });

        await store.intents.setDefaultProfile("main");
        expect(store.session.currentPageId).toBe("0");
        expect(store.editor.page.buttons["0"]).toBeDefined();
        const toast = useAppStore().toasts.find((item) => item.message === "wireless hiccup");
        expect(toast?.level).toBe("error");
        expect(toast?.action?.label).toBe("Try again");
    });

    it("suppresses success toasts for default and import when the refresh fails", async () => {
        const { store } = await seed();
        mocks.setDefaultProfile.mockResolvedValue({ ok: true, data: undefined });
        mocks.listProfiles.mockResolvedValueOnce({ ok: false, error: "list down" });
        await store.intents.setDefaultProfile("main");
        expect(useAppStore().toasts).not.toContainEqual(
            expect.objectContaining({ level: "success" }),
        );
        expect(useAppStore().toasts).toContainEqual(
            expect.objectContaining({ level: "error", message: "list down" }),
        );

        useAppStore().toasts.splice(0);
        mocks.importProfile.mockResolvedValue({ ok: true, data: { name: "Imported" } });
        mocks.listProfiles.mockResolvedValueOnce({ ok: false, error: "still down" });
        await store.intents.importProfile();
        expect(useAppStore().toasts).not.toContainEqual(
            expect.objectContaining({ level: "success" }),
        );
        expect(useAppStore().toasts).toContainEqual(
            expect.objectContaining({ level: "error", message: "still down" }),
        );
    });

    it("clears the selection on external reload only when a change proposal existed", async () => {
        const { store } = await seed();
        store.intents.selectKey("0");
        await store.intents.reloadExternalPage();
        expect(store.editor.selection.keys).toEqual(["0"]);

        mocks.listPages.mockResolvedValue({
            ok: true,
            data: [
                { id: "0", mtimeMs: 99000 },
                { id: "1", mtimeMs: 2000 },
            ],
        });
        await store.intents.checkExternalChanges();
        expect(store.editor.save.externalChange).not.toBeNull();
        await store.intents.reloadExternalPage();
        expect(store.editor.selection.keys).toEqual([]);
        expect(store.editor.save.externalChange).toBeNull();
    });

    it("exports a profile and reports the saved path", async () => {
        const { store } = await seed();
        mocks.exportProfile.mockResolvedValue({
            ok: true,
            data: { path: "/tmp/export" },
        });
        await store.intents.exportProfile("main");
        expect(useAppStore().toasts).toContainEqual(
            expect.objectContaining({
                level: "success",
                message: 'Exported "main" to /tmp/export',
            }),
        );
    });
});

describe("profileStore selection and editor intents", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        setActivePinia(createPinia());
        mocks.savePage.mockResolvedValue({ ok: true, data: undefined });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("adds keys to the selection without toggling them off", async () => {
        const { store } = await seed();
        store.intents.selectKey("0");
        store.intents.addKeyToSelection("2");
        store.intents.addKeyToSelection("0");
        expect(store.editor.selection.keys).toEqual(["0", "2"]);
        expect(store.editor.selection.isMulti).toBe(true);
    });

    it("copies, pastes with overwrite refusal and confirms, and undoes once", async () => {
        const { store } = await seed({
            files: {
                "main/0": {
                    buttons: {
                        "0": { label: "Source", click: [] },
                        "1": { label: "Target", click: [] },
                    },
                },
            },
        });
        store.intents.selectKey("0");
        expect(store.intents.copySelection()).toBe(true);
        expect(store.editor.selection.canPaste).toBe(true);
        store.intents.selectKey("1");
        expect(store.editor.selection.pasteConflicts).toEqual(["1"]);
        expect(store.intents.pasteSelection()).toBe(false);
        expect(store.editor.page.buttons["1"]?.label).toBe("Target");
        expect(store.intents.pasteSelection(true)).toBe(true);
        expect(store.editor.page.buttons["1"]?.label).toBe("Source");
        store.intents.undo();
        expect(store.editor.page.buttons["1"]?.label).toBe("Target");
    });

    it("pastes at the first free key when nothing is selected", async () => {
        const { store } = await seed({
            files: {
                "main/0": { buttons: { "0": { label: "Source", click: [] } } },
            },
        });
        store.intents.selectKey("0");
        store.intents.copySelection();
        store.intents.selectKey(null);
        expect(store.intents.pasteSelection()).toBe(true);
        expect(store.editor.page.buttons["1"]?.label).toBe("Source");
    });

    it("duplicates selection into free keys, selects copies, warns on partial and undoes once", async () => {
        const buttons: PageConfig["buttons"] = {};
        for (let index = 0; index < 13; index++) {
            buttons[String(index)] = { label: `K${index}`, click: [] };
        }
        const { store } = await seed({ files: { "main/0": { buttons } } });
        store.intents.selectKey("0");
        store.intents.addKeyToSelection("1");
        store.intents.addKeyToSelection("2");

        expect(store.intents.duplicateSelection()).toBe(true);
        expect(store.editor.selection.keys).toEqual(["13", "14"]);
        expect(useAppStore().toasts).toContainEqual(
            expect.objectContaining({
                level: "warning",
                message: "Copied 2 of 3 keys. There was no free key for the rest.",
            }),
        );
        store.intents.undo();
        expect(store.editor.page.buttons["13"]).toBeUndefined();
        expect(store.editor.page.buttons["14"]).toBeUndefined();
    });

    it("moves or swaps keys only when explicit and keeps selection in step", async () => {
        const { store } = await seed({
            files: {
                "main/0": {
                    buttons: {
                        "0": { label: "A", click: [] },
                        "1": { label: "B", click: [] },
                    },
                },
            },
        });
        store.intents.selectKey("0");
        expect(store.intents.moveKey("0", "1")).toBe(false);
        expect(store.editor.page.buttons["0"]?.label).toBe("A");
        expect(store.intents.moveKey("0", "1", true)).toBe(true);
        expect(store.editor.page.buttons["0"]?.label).toBe("B");
        expect(store.editor.page.buttons["1"]?.label).toBe("A");
        expect(store.editor.selection.keys).toEqual(["1"]);
        store.intents.undo();
        expect(store.editor.page.buttons["0"]?.label).toBe("A");
    });

    it("assigns an icon to a key, selects it, and refuses a no-op", async () => {
        const { store } = await seed({ files: { "main/0": { buttons: {} } } });
        store.intents.selectKey("3");
        expect(store.intents.assignIcon("5", "logo.png")).toBe(true);
        expect(store.editor.page.buttons["5"]?.imageName).toBe("logo");
        expect(store.editor.selection.keys).toEqual(["5"]);
        expect(store.intents.assignIcon("5", "logo")).toBe(false);
        store.intents.undo();
        expect(store.editor.page.buttons["5"]?.imageName).toBeUndefined();
    });

    it("sets labels, backgrounds, icons and clears keys through selection-aware intents", async () => {
        const { store } = await seed({
            files: {
                "main/0": {
                    buttons: { "0": { click: [] }, "1": { click: [] } },
                },
            },
        });
        store.intents.selectKey("0");
        store.intents.setLabel("Hello");
        store.intents.setBackgroundColor("#112233");
        store.intents.setImageName("foo.png");
        expect(store.editor.page.buttons["0"]).toEqual({
            click: [],
            label: "Hello",
            backgroundColor: "#112233",
            imageName: "foo",
        });

        store.intents.selectKey("1", true);
        store.intents.setBackgroundColor("#445566");
        store.intents.setImageName("bar");
        expect(store.editor.page.buttons["1"]?.backgroundColor).toBe("#445566");
        expect(store.editor.page.buttons["1"]?.imageName).toBe("bar");
        store.intents.setLabel("Shared");
        expect(store.editor.page.buttons["0"]?.label).toBe("Shared");
        expect(store.editor.page.buttons["1"]?.label).toBe("Shared");
        store.intents.setLabel("");
        expect(store.editor.page.buttons["0"]?.label).toBeUndefined();
        expect(store.editor.page.buttons["1"]?.label).toBeUndefined();

        store.intents.clearKeys();
        expect(store.editor.page.buttons["0"]).toBeUndefined();
        expect(store.editor.page.buttons["1"]).toBeUndefined();
    });

    it("cuts, clears selection, selects all filled keys and moves the selection", async () => {
        const { store } = await seed({
            files: {
                "main/0": {
                    buttons: {
                        "0": { label: "A", click: [] },
                        "1": { label: "B", click: [] },
                        "4": { click: [] },
                    },
                },
            },
        });
        expect(store.intents.selectAllKeys()).toBeUndefined();
        expect(store.editor.selection.keys).toEqual(["0", "1"]);
        expect(store.editor.selection.canCut).toBe(true);
        expect(store.editor.selection.canClear).toBe(true);

        expect(store.intents.cutSelection()).toBe(true);
        expect(store.editor.selection.keys).toEqual(["0", "1"]);
        expect(store.editor.selection.canPaste).toBe(true);
        expect(store.editor.page.buttons["0"]).toBeUndefined();
        expect(store.editor.page.buttons["1"]).toBeUndefined();
        store.intents.undo();
        expect(store.editor.page.buttons["0"]?.label).toBe("A");

        store.intents.selectAllKeys();
        expect(store.intents.moveSelection("right")).toBe(true);
        expect(store.editor.selection.keys).toEqual(["1", "2"]);
        expect(store.editor.page.buttons["1"]?.label).toBe("A");
        expect(store.editor.page.buttons["2"]?.label).toBe("B");

        expect(store.intents.moveSelection("right")).toBe(true);
        expect(store.editor.selection.keys).toEqual(["2", "3"]);
        expect(store.intents.moveSelection("up")).toBe(false);
        expect(store.editor.selection.keys).toEqual(["2", "3"]);
        expect(useAppStore().toasts).toContainEqual(
            expect.objectContaining({ level: "warning", message: "Those keys do not fit there." }),
        );

        store.intents.clearSelection();
        expect(store.editor.selection.keys).toEqual([]);
        expect(store.editor.selection.canCut).toBe(false);

        store.intents.selectAllKeys();
        store.intents.clearKeys();
        expect(store.editor.page.buttons["1"]).toBeUndefined();
        store.intents.selectAllKeys();
        expect(store.editor.selection.keys).toEqual([]);
    });

    it("renames the active page through the document intent", async () => {
        const { store } = await seed();
        store.intents.setPageName("  Focus  ");
        expect(store.editor.page.name).toBe("Focus");
        expect(store.editor.save.dirty).toBe(true);
        store.intents.setPageName("");
        expect(store.editor.page.name).toBeUndefined();
    });

    it("cancels and commits inline page-name bursts through intents", async () => {
        vi.useFakeTimers();
        const { store } = await seed({
            files: { "main/0": { name: "Focus", buttons: { "0": { click: [] } } } },
        });
        store.intents.beginPageNameEdit();
        store.intents.setPageName("Temporary");
        await vi.advanceTimersByTimeAsync(COALESCE_WINDOW_MS + 1);
        expect(mocks.savePage).not.toHaveBeenCalled();
        store.intents.cancelPageNameEdit();
        expect(store.editor.page.name).toBe("Focus");
        expect(store.editor.save.dirty).toBe(false);
        expect(store.editor.history.canUndo).toBe(false);
        expect(store.editor.history.canRedo).toBe(false);
        store.intents.undo();
        expect(store.editor.page.name).toBe("Focus");
        store.intents.redo();
        expect(store.editor.page.name).toBe("Focus");
        await vi.advanceTimersByTimeAsync(2000);
        expect(mocks.savePage).not.toHaveBeenCalled();

        store.intents.beginPageNameEdit();
        store.intents.setPageName("Media");
        store.intents.endPageNameEdit();
        store.intents.beginPageNameEdit();
        store.intents.setPageName("Room");
        store.intents.endPageNameEdit();
        store.intents.undo();
        expect(store.editor.page.name).toBe("Media");
        store.intents.undo();
        expect(store.editor.page.name).toBe("Focus");
    });

    it("duplicates the active page after flushing and opens the copy", async () => {
        const { store, files, pagesByProfile } = await seed({
            files: {
                "main/0": { name: "Focus", buttons: { "0": { label: "A", click: [] } } },
                "main/1": { buttons: {} },
            },
        });
        mocks.duplicatePage.mockImplementation(async (profile: string, sourceId: string) => {
            const source = files[`${profile}/${sourceId}`]!;
            const newId = "2";
            files[`${profile}/${newId}`] = clone(source);
            pagesByProfile[profile]!.push({ id: newId, name: source.name, mtimeMs: 9000 });
            return {
                ok: true,
                data: { id: newId, name: source.name, mtimeMs: 9000 },
            };
        });
        store.intents.selectKey("0");
        store.intents.setLabel("Changed");

        await expect(store.intents.duplicatePage()).resolves.toBe(true);

        expect(mocks.savePage).toHaveBeenCalled();
        expect(mocks.duplicatePage).toHaveBeenCalledWith("main", "0");
        expect(store.session.currentPageId).toBe("2");
        expect(store.editor.page.name).toBe("Focus");
        expect(store.editor.page.buttons["0"]?.label).toBe("Changed");
        expect(store.editor.selection.keys).toEqual([]);
        expect(store.editor.history.canUndo).toBe(false);
        expect(useAppStore().toasts).toContainEqual(
            expect.objectContaining({ level: "success", message: "Duplicated “Focus”" }),
        );
    });

    it("names an unnamed duplicate toast with its page label", async () => {
        const { store, files, pagesByProfile } = await seed({
            files: { "main/0": { buttons: {} } },
        });
        mocks.duplicatePage.mockImplementation(async (profile: string, sourceId: string) => {
            const newId = "1";
            files[`${profile}/${newId}`] = clone(files[`${profile}/${sourceId}`]!);
            pagesByProfile[profile]!.push({ id: newId, mtimeMs: 9000 });
            return { ok: true, data: { id: newId, mtimeMs: 9000 } };
        });
        await expect(store.intents.duplicatePage("0")).resolves.toBe(true);
        expect(useAppStore().toasts).toContainEqual(
            expect.objectContaining({ level: "success", message: "Duplicated Page 1" }),
        );
    });

    it("uses the live cleared name for the duplicate toast instead of stale metadata", async () => {
        const { store, files, pagesByProfile } = await seed({
            files: { "main/0": { name: "Focus", buttons: {} } },
        });
        pagesByProfile.main![0]!.name = "Focus";
        mocks.listPages.mockImplementation(async () => ({
            ok: true,
            data: clone(pagesByProfile.main ?? []),
        }));
        store.intents.setPageName("");
        mocks.duplicatePage.mockImplementation(async (profile: string, sourceId: string) => {
            const source = files[`${profile}/${sourceId}`]!;
            const newId = "1";
            files[`${profile}/${newId}`] = clone(source);
            pagesByProfile[profile]!.push({ id: newId, name: source.name, mtimeMs: 9000 });
            return { ok: true, data: { id: newId, name: source.name, mtimeMs: 9000 } };
        });
        await expect(store.intents.duplicatePage("0")).resolves.toBe(true);
        expect(useAppStore().toasts).toContainEqual(
            expect.objectContaining({ level: "success", message: "Duplicated Page 1" }),
        );
    });

    it("does not duplicate when the active page cannot be saved", async () => {
        const { store } = await seed({
            files: {
                "main/0": { buttons: { "0": { label: "A", click: ["NOPE:x"] } } },
            },
        });
        store.intents.selectKey("0");
        store.intents.setLabel("Broken");
        await expect(store.intents.duplicatePage()).resolves.toBe(false);
        expect(mocks.duplicatePage).not.toHaveBeenCalled();
        expect(store.session.currentPageId).toBe("0");
        expect(useAppStore().toasts).toContainEqual(expect.objectContaining({ level: "warning" }));
    });

    it("reports a host duplicate failure and leaves the page open", async () => {
        const { store } = await seed();
        mocks.duplicatePage.mockResolvedValue({
            ok: false,
            error: "This profile already has 256 pages, the maximum.",
        });
        await expect(store.intents.duplicatePage()).resolves.toBe(false);
        expect(store.session.currentPageId).toBe("0");
        expect(useAppStore().toasts).toContainEqual(
            expect.objectContaining({
                level: "error",
                message: "This profile already has 256 pages, the maximum.",
            }),
        );
    });

    it("adds, updates, moves and removes steps with coalescing and undo", async () => {
        const { store } = await seed({
            files: {
                "main/0": {
                    buttons: { "0": { click: ["PAGE:1", "PAGE:2"] } },
                },
            },
        });
        store.intents.selectKey("0");
        store.intents.addStep("PAGE:3", "append");
        expect(store.editor.selected.steps).toEqual(["PAGE:1", "PAGE:2", "PAGE:3"]);
        store.intents.updateStep(0, "PAGE:5");
        expect(store.editor.selected.steps[0]).toBe("PAGE:5");
        store.intents.moveStep(0, 2);
        expect(store.editor.selected.steps).toEqual(["PAGE:2", "PAGE:3", "PAGE:5"]);
        store.intents.removeStep(1);
        expect(store.editor.selected.steps).toEqual(["PAGE:2", "PAGE:5"]);
        store.intents.undo();
        expect(store.editor.selected.steps).toEqual(["PAGE:2", "PAGE:3", "PAGE:5"]);
    });

    it("turns a document save error into the retry toast (integration)", async () => {
        vi.useFakeTimers();
        const { store } = await seed();
        mocks.savePage.mockResolvedValueOnce({ ok: false, error: "disk full" });
        store.intents.selectKey("0");
        store.intents.setLabel("A");
        await vi.advanceTimersByTimeAsync(500);
        expect(store.editor.save.state).toBe("error");
        expect(store.editor.save.dirty).toBe(true);
        const toast = useAppStore().toasts.find((item) => item.message === "disk full");
        expect(toast?.action?.label).toBe("Try again");
        mocks.savePage.mockResolvedValue({ ok: true, data: undefined });
        toast?.action?.run();
        await vi.advanceTimersByTimeAsync(0);
        expect(store.editor.save.state).toBe("saved");
    });
});
