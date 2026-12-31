import { afterEach, describe, expect, it, vi } from "vitest";
import { reactive } from "vue";
import type { PageConfig, PageMeta } from "@shared/types";
import {
    AUTOSAVE_DELAY_MS,
    COALESCE_WINDOW_MS,
    HISTORY_LIMIT,
    PageDocument,
    PageDocumentHistory,
    cloneAndValidatePage,
    clonePageConfig,
    pageHistoryKey,
    thumbnailCells,
} from "./pageDocument";
import type { PageDocumentEvent, PageDocumentTimers, PageStoragePort } from "./pageDocument";

function page(label: string): PageConfig {
    return { buttons: { "0": { label, click: [] } } };
}

describe("PageDocumentHistory", () => {
    it("undoes and redoes a change", () => {
        const history = new PageDocumentHistory();
        const before = page("Home");
        history.record("page-0", before);

        expect(history.canUndo("page-0")).toBe(true);
        expect(history.undo("page-0", page("Media"))).toEqual(before);
        expect(history.canUndo("page-0")).toBe(false);
        expect(history.canRedo("page-0")).toBe(true);
        expect(history.redo("page-0", before)).toEqual(page("Media"));
    });

    it("returns null when there is nothing to undo or redo", () => {
        const history = new PageDocumentHistory();
        expect(history.undo("page-0", page("Home"))).toBeNull();
        expect(history.redo("page-0", page("Home"))).toBeNull();
    });

    it("copies a Vue reactive page without a DataCloneError", () => {
        const live = reactive(page("Home"));
        const copy = clonePageConfig(live);
        expect(copy).toEqual(page("Home"));

        copy.buttons["0"].label = "Changed";
        expect(live.buttons["0"].label).toBe("Home");
    });

    it("keeps snapshots independent of later edits", () => {
        const history = new PageDocumentHistory();
        const current = page("Home");
        history.record("page-0", current);
        current.buttons["0"].label = "Changed after record";

        expect(history.undo("page-0", current)).toEqual(page("Home"));
    });

    it("coalesces typing on one field into a single entry", () => {
        const history = new PageDocumentHistory();
        history.record("page-0", page("H"), { coalesce: "label", now: 1000 });
        history.record("page-0", page("Ho"), { coalesce: "label", now: 1000 + 100 });
        history.record("page-0", page("Hom"), { coalesce: "label", now: 1000 + 200 });

        expect(history.undo("page-0", page("Home"))).toEqual(page("H"));
        expect(history.canUndo("page-0")).toBe(false);
    });

    it("starts a new entry after the coalescing window or a different field", () => {
        const history = new PageDocumentHistory();

        history.record("page-0", page("H"), { coalesce: "label", now: 1000 });
        history.record("page-0", page("Ho"), {
            coalesce: "label",
            now: 1000 + COALESCE_WINDOW_MS + 1,
        });
        expect(history.undo("page-0", page("Hom"))).toEqual(page("Ho"));
        expect(history.canUndo("page-0")).toBe(true);

        const second = new PageDocumentHistory();
        second.record("page-0", page("H"), { coalesce: "label", now: 1000 });
        second.record("page-0", page("H"), { coalesce: "background", now: 1100 });
        expect(second.undo("page-0", page("Home"))).toEqual(page("H"));
        expect(second.canUndo("page-0")).toBe(true);
    });

    it("caps history at 100 entries", () => {
        const history = new PageDocumentHistory();
        for (let index = 0; index < HISTORY_LIMIT + 5; index++) {
            history.record("page-0", page(`step-${index}`), { now: index * 2000 });
        }
        let current = page("current");
        for (let index = 0; index < HISTORY_LIMIT; index++) {
            const previous = history.undo("page-0", current);
            expect(previous).not.toBeNull();
            current = previous!;
        }
        expect(history.undo("page-0", current)).toBeNull();
        expect(current.buttons["0"].label).toBe("step-5");
    });

    it("records one entry for a multi-key apply", () => {
        const history = new PageDocumentHistory();
        const before = {
            buttons: {
                "0": { click: [] },
                "1": { click: [] },
            },
        } satisfies PageConfig;
        history.record("page-0", before);

        const after = {
            buttons: {
                "0": { backgroundColor: "#123456", click: [] },
                "1": { backgroundColor: "#123456", click: [] },
            },
        } satisfies PageConfig;

        expect(history.undo("page-0", after)).toEqual(before);
    });

    it("keeps separate histories per page and survives a page switch", () => {
        const history = new PageDocumentHistory();
        history.record("page-0", page("Home"));
        history.record("page-1", page("Media"));

        expect(history.undo("page-1", page("Media changed"))).toEqual(page("Media"));
        expect(history.canUndo("page-0")).toBe(true);
        expect(history.undo("page-0", page("Home changed"))).toEqual(page("Home"));
    });

    it("clears one page or every page", () => {
        const history = new PageDocumentHistory();
        history.record("page-0", page("Home"));
        history.record("page-1", page("Media"));

        history.clear("page-0");
        expect(history.canUndo("page-0")).toBe(false);
        expect(history.canUndo("page-1")).toBe(true);

        history.clear();
        expect(history.canUndo("page-1")).toBe(false);
    });

    it("drops the redo stack when a new change lands after undo", () => {
        const history = new PageDocumentHistory();
        history.record("page-0", page("Home"));
        history.undo("page-0", page("Media"));
        history.record("page-0", page("Home"));
        expect(history.canRedo("page-0")).toBe(false);
    });

    it("breaks coalescing for a selection or page change", () => {
        const history = new PageDocumentHistory();
        history.record("page-0", page("H"), { coalesce: "key:0:label", now: 1000 });
        history.breakCoalescing("page-0");
        history.record("page-0", page("Ho"), { coalesce: "key:0:label", now: 1100 });
        expect(history.undo("page-0", page("Home"))).toEqual(page("Ho"));
        expect(history.canUndo("page-0")).toBe(true);
    });

    it("clears or renames one profile's histories without touching another", () => {
        const history = new PageDocumentHistory();
        history.record("main/0", page("Main 0"));
        history.record("main/1", page("Main 1"));
        history.record("work/0", page("Work 0"));

        history.renameProfile("main", "personal");
        expect(history.canUndo("main/0")).toBe(false);
        expect(history.canUndo("personal/0")).toBe(true);
        expect(history.undo("personal/1", page("Main 1 changed"))).toEqual(page("Main 1"));
        expect(history.canUndo("work/0")).toBe(true);

        history.clearProfile("personal");
        expect(history.canUndo("personal/0")).toBe(false);
        expect(history.canUndo("work/0")).toBe(true);
    });
});

function pageOf(buttons: PageConfig["buttons"]): PageConfig {
    return { buttons };
}

interface FakeStorage {
    port: PageStoragePort;
    pages: Map<string, PageConfig>;
    mtimes: Map<string, number>;
    loadPage: ReturnType<typeof vi.fn>;
    savePage: ReturnType<typeof vi.fn>;
    listPages: ReturnType<typeof vi.fn>;
    loadImpl: (
        profile: string,
        id: string,
    ) => Promise<{ ok: true; data: PageConfig } | { ok: false; error: string }>;
    saveImpl: (
        profile: string,
        id: string,
        value: PageConfig,
    ) => Promise<{ ok: true; data: undefined }>;
}

function fakeStorage(initial: Record<string, PageConfig> = {}): FakeStorage {
    const pages = new Map<string, PageConfig>();
    const mtimes = new Map<string, number>();
    let clock = 1000;
    for (const [key, value] of Object.entries(initial)) {
        pages.set(key, clonePageConfig(value));
        mtimes.set(key, (clock += 1000));
    }
    const loadImpl = async (profile: string, id: string) => {
        const key = pageHistoryKey(profile, id);
        const value = pages.get(key);
        if (value === undefined) {
            return { ok: false as const, error: `Page not found: "${profile}/${id}"` };
        }
        return { ok: true as const, data: clonePageConfig(value) };
    };
    const saveImpl = async (profile: string, id: string, value: PageConfig) => {
        const key = pageHistoryKey(profile, id);
        pages.set(key, clonePageConfig(value));
        mtimes.set(key, (clock += 1000));
        return { ok: true as const, data: undefined };
    };
    const loadPage = vi.fn(loadImpl);
    const savePage = vi.fn(saveImpl);
    const listPages = vi.fn(async (profile: string): Promise<{ ok: true; data: PageMeta[] }> => {
        const prefix = `${profile}/`;
        const data = [...pages.keys()]
            .filter((key) => key.startsWith(prefix))
            .map((key) => {
                const entry: PageMeta = {
                    id: key.slice(prefix.length),
                    mtimeMs: mtimes.get(key),
                };
                const name = pages.get(key)?.name;
                if (name !== undefined) {
                    entry.name = name;
                }
                return entry;
            })
            .sort((a, b) => Number(a.id) - Number(b.id));
        return { ok: true, data };
    });
    return {
        port: { loadPage, savePage, listPages },
        pages,
        mtimes,
        loadPage,
        savePage,
        listPages,
        loadImpl,
        saveImpl,
    };
}

function makeDocument(
    storage: FakeStorage,
    options: {
        autosaveDelayMs?: number;
        now?: () => number;
        timers?: PageDocumentTimers;
    } = {},
) {
    const events: PageDocumentEvent[] = [];
    const doc = new PageDocument({
        storage: storage.port,
        autosaveDelayMs: options.autosaveDelayMs ?? AUTOSAVE_DELAY_MS,
        now: options.now,
        timers: options.timers,
    });
    doc.subscribe((event) => events.push(event));
    return { doc, events };
}

function manualClock(start = 1000) {
    let now = start;
    let nextId = 1;
    const pending = new Map<number, { at: number; run: () => void }>();
    const timers: PageDocumentTimers = {
        setTimeout(run, ms) {
            const id = nextId++;
            pending.set(id, { at: now + ms, run });
            return id;
        },
        clearTimeout(handle) {
            pending.delete(handle as number);
        },
    };
    return {
        now: () => now,
        timers,
        advance(ms: number) {
            now += ms;
            for (;;) {
                let dueId: number | null = null;
                let dueAt = Infinity;
                for (const [id, entry] of pending) {
                    if (entry.at <= now && entry.at < dueAt) {
                        dueId = id;
                        dueAt = entry.at;
                    }
                }
                if (dueId === null) {
                    return;
                }
                const entry = pending.get(dueId)!;
                pending.delete(dueId);
                entry.run();
            }
        },
        pendingCount: () => pending.size,
    };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

async function open(doc: PageDocument, profile: string, id: string): Promise<void> {
    const result = await doc.loadPage(profile, id);
    expect(result.ok).toBe(true);
}

afterEach(() => {
    vi.useRealTimers();
});

describe("cloneAndValidatePage and thumbnails", () => {
    it("keeps invalid action steps so the user can fix them", () => {
        const result = cloneAndValidatePage({
            buttons: { "0": { click: ["HID_KEY:CTRL+FOO"], label: "Broken" } },
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.page.buttons["0"]?.click).toEqual(["HID_KEY:CTRL+FOO"]);
        }
    });

    it("rejects structural page errors instead of silently repairing them", () => {
        expect(cloneAndValidatePage(null).ok).toBe(false);
        expect(cloneAndValidatePage({ buttons: [] }).ok).toBe(false);
        expect(cloneAndValidatePage({ buttons: { "15": { click: [] } } }).ok).toBe(false);
        expect(cloneAndValidatePage({ buttons: { "0": { click: "nope" } } }).ok).toBe(false);
        expect(cloneAndValidatePage({ buttons: { "0": { click: [], label: 42 } } }).ok).toBe(false);
    });

    it("maps the 15 key background colours into a thumbnail", () => {
        const cells = thumbnailCells(
            pageOf({
                "0": { backgroundColor: "#112233", click: [] },
                "7": { backgroundColor: "#445566", click: [] },
            }),
        );
        expect(cells).toHaveLength(15);
        expect(cells[0]).toBe("#112233");
        expect(cells[7]).toBe("#445566");
        expect(cells[1]).toBeUndefined();
    });
});

describe("PageDocument editing and dirty rules", () => {
    it("clones, validates and records one undo step per edit", async () => {
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { click: [] } }),
        });
        const { doc } = makeDocument(storage);
        await open(doc, "main", "0");

        expect(doc.setKeyLabel("0", "Home")).toBe(true);
        expect(doc.setKeyLabel("0", "Home")).toBe(false);
        expect(doc.dirty).toBe(true);
        expect(doc.projection().canUndo).toBe(true);
        expect(doc.projection().page.buttons["0"]?.label).toBe("Home");
        expect(storage.pages.get("main/0")?.buttons["0"]?.label).toBeUndefined();

        expect(doc.undo()).toBe(true);
        expect(doc.projection().page.buttons["0"]?.label).toBeUndefined();
        expect(doc.projection().canRedo).toBe(true);
        expect(doc.redo()).toBe(true);
        expect(doc.projection().page.buttons["0"]?.label).toBe("Home");
    });

    it("keeps one undo step for a multi-key background apply", async () => {
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { click: [] }, "1": { click: [] } }),
        });
        const { doc } = makeDocument(storage);
        await open(doc, "main", "0");

        doc.setKeysBackground(["0", "1"], "#123456", "bulk:0,1:background");
        expect(doc.projection().page.buttons["0"]?.backgroundColor).toBe("#123456");
        expect(doc.projection().page.buttons["1"]?.backgroundColor).toBe("#123456");
        doc.undo();
        expect(doc.projection().page.buttons["0"]?.backgroundColor).toBeUndefined();
        expect(doc.projection().page.buttons["1"]?.backgroundColor).toBeUndefined();
    });

    it("coalesces typing per key and field but not across keys or after selection breaks", async () => {
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { click: [] }, "1": { click: [] } }),
        });
        const { doc } = makeDocument(storage);
        await open(doc, "main", "0");

        doc.setKeyLabel("0", "H");
        doc.setKeyLabel("0", "Ho");
        doc.setKeyLabel("0", "Hom");
        doc.breakCoalescing();
        doc.setKeyLabel("0", "Home");
        doc.setKeyLabel("1", "Other");

        doc.undo();
        expect(doc.projection().page.buttons["0"]?.label).toBe("Home");
        expect(doc.projection().page.buttons["1"]?.label).toBeUndefined();
        doc.undo();
        expect(doc.projection().page.buttons["0"]?.label).toBe("Hom");
        expect(doc.projection().page.buttons["1"]?.label).toBeUndefined();
        doc.undo();
        expect(doc.projection().page.buttons["0"]?.label).toBeUndefined();
    });

    it("does not expose mutable page projections or raw buttons", async () => {
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { label: "A", click: [] } }),
        });
        const { doc } = makeDocument(storage);
        doc.syncLibraryPages("main", [{ id: "0", mtimeMs: storage.mtimes.get("main/0") }]);
        await open(doc, "main", "0");
        const projection = doc.projection();
        expect(Object.isFrozen(projection)).toBe(true);
        expect(Object.isFrozen(projection.page)).toBe(true);
        expect(Object.isFrozen(projection.thumbnails)).toBe(true);
        const thumbnail = projection.thumbnails["0"];
        expect(thumbnail).toBeDefined();
        if (thumbnail !== undefined) {
            expect(Object.isFrozen(thumbnail)).toBe(true);
            expect(Object.isFrozen(thumbnail.cells)).toBe(true);
        }
        expect(() => {
            (projection.page.buttons["0"] as { label?: string }).label = "Changed";
        }).toThrow();
        expect(doc.projection().page.buttons["0"]?.label).toBe("A");
    });

    it("keeps per-page history across switches and defers pages with invalid steps", async () => {
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { click: [] } }),
            "main/1": pageOf({ "0": { click: ["NOPE:x"] } }),
        });
        const { doc } = makeDocument(storage);
        await open(doc, "main", "0");
        doc.setKeyLabel("0", "Home");

        // Page 1 is invalid and cannot be saved; leaving it keeps its working copy.
        const left0 = await doc.leaveCurrentPage();
        expect(left0).toEqual({ ok: true, deferred: false });
        await open(doc, "main", "1");
        expect(doc.invalidStepCount).toBe(1);
        const savesBeforeInvalid = storage.savePage.mock.calls.length;
        doc.setKeyLabel("0", "Broken label");
        expect(storage.savePage).toHaveBeenCalledTimes(savesBeforeInvalid);
        expect(doc.projection().saveState).toBe("blocked");

        const left1 = await doc.leaveCurrentPage();
        expect(left1).toEqual({ ok: true, deferred: true });
        expect(storage.savePage).toHaveBeenCalledTimes(savesBeforeInvalid);

        await open(doc, "main", "0");
        expect(doc.projection().page.buttons["0"]?.label).toBe("Home");
        expect(doc.projection().canUndo).toBe(true);

        await open(doc, "main", "1");
        expect(doc.projection().page.buttons["0"]?.label).toBe("Broken label");
        expect(doc.projection().saveState).toBe("blocked");
        expect(doc.dirty).toBe(true);
    });

    it("moves page history and deferred pages when a profile is renamed", async () => {
        const storage = fakeStorage({
            "work/0": pageOf({ "0": { click: ["NOPE:x"] } }),
        });
        const { doc } = makeDocument(storage);
        await open(doc, "work", "0");
        doc.setKeyLabel("0", "In memory");
        await doc.leaveCurrentPage();

        doc.renameProfile("work", "renamed");
        const original = storage.pages.get("work/0")!;
        storage.pages.delete("work/0");
        storage.pages.set("renamed/0", pageOf({ "0": { click: [] } }));
        const oldLoad = await doc.loadPage("work", "0");
        expect(oldLoad.ok).toBe(false);
        doc.syncLibraryPages("renamed", [{ id: "0", mtimeMs: 1000 }]);
        await open(doc, "renamed", "0");
        expect(doc.projection().page.buttons["0"]?.label).toBe("In memory");
        expect(doc.projection().saveState).toBe("blocked");
        expect(original.buttons["0"]?.label).toBeUndefined();
    });
});

describe("PageDocument page name, bulk label and selection operations", () => {
    it("normalizes and coalesces a page name into one undo step", async () => {
        const storage = fakeStorage({ "main/0": pageOf({ "0": { click: [] } }) });
        const clock = manualClock(1000);
        const { doc } = makeDocument(storage, {
            now: clock.now,
            timers: clock.timers,
            autosaveDelayMs: 400,
        });
        await open(doc, "main", "0");

        expect(doc.setPageName("  Focus\nRoom  ")).toBe(true);
        expect(doc.projection().page.name).toBe("Focus Room");
        clock.advance(100);
        expect(doc.setPageName("Focus Room")).toBe(false);
        // Typing inside the coalescing window shares one undo entry.
        expect(doc.setPageName("Focus Room!")).toBe(true);
        doc.undo();
        expect(doc.projection().page.name).toBeUndefined();
        doc.redo();
        expect(doc.projection().page.name).toBe("Focus Room!");

        clock.advance(COALESCE_WINDOW_MS + 1);
        expect(doc.setPageName("Focus")).toBe(true);
        clock.advance(COALESCE_WINDOW_MS + 1);
        expect(doc.setPageName("x".repeat(50))).toBe(true);
        expect(doc.projection().page.name).toBe("x".repeat(40));

        doc.undo();
        expect(doc.projection().page.name).toBe("Focus");
        doc.undo();
        expect(doc.projection().page.name).toBe("Focus Room!");
        doc.undo();
        expect(doc.projection().page.name).toBeUndefined();
        expect(doc.projection().page.buttons["0"]).toBeDefined();
        doc.redo();
        expect(doc.projection().page.name).toBe("Focus Room!");
    });

    it("cancels an inline page-name burst without history, dirty or save traces", async () => {
        const storage = fakeStorage({
            "main/0": { name: "Focus", buttons: { "0": { click: [] } } },
        });
        const clock = manualClock(1000);
        const { doc } = makeDocument(storage, {
            now: clock.now,
            timers: clock.timers,
            autosaveDelayMs: 400,
        });
        await open(doc, "main", "0");

        expect(doc.beginPageNameEdit()).toBe(true);
        expect(doc.setPageName("Temporary")).toBe(true);
        expect(doc.dirty).toBe(true);
        clock.advance(100);
        expect(doc.setPageName("Temp")).toBe(true);
        clock.advance(COALESCE_WINDOW_MS + 1);
        expect(doc.setPageName("Discarded")).toBe(true);
        expect(doc.projection().page.name).toBe("Discarded");
        expect(storage.savePage).not.toHaveBeenCalled();

        expect(doc.cancelPageNameEdit()).toBe(true);
        expect(doc.projection().page.name).toBe("Focus");
        expect(doc.dirty).toBe(false);
        expect(doc.projection().canUndo).toBe(false);
        expect(doc.projection().canRedo).toBe(false);
        expect(clock.pendingCount()).toBe(0);
        expect(doc.undo()).toBe(false);
        expect(doc.redo()).toBe(false);
        expect(doc.projection().page.name).toBe("Focus");

        clock.advance(2000);
        await tick();
        expect(storage.savePage).not.toHaveBeenCalled();
        expect(doc.projection().page.name).toBe("Focus");
    });

    it("restores earlier history and redo state after cancelling an inline rename", async () => {
        const storage = fakeStorage({
            "main/0": { name: "Focus", buttons: { "0": { click: [] } } },
        });
        const clock = manualClock(1000);
        const { doc } = makeDocument(storage, {
            now: clock.now,
            timers: clock.timers,
            autosaveDelayMs: 400,
        });
        await open(doc, "main", "0");

        expect(doc.setPageName("Media")).toBe(true);
        doc.breakCoalescing();
        doc.undo();
        expect(doc.projection().page.name).toBe("Focus");
        expect(doc.projection().canRedo).toBe(true);

        expect(doc.beginPageNameEdit()).toBe(true);
        doc.setPageName("Temporary");
        expect(doc.cancelPageNameEdit()).toBe(true);
        expect(doc.projection().page.name).toBe("Focus");
        expect(doc.projection().canUndo).toBe(false);
        expect(doc.projection().canRedo).toBe(true);
        expect(doc.dirty).toBe(true);
        expect(doc.redo()).toBe(true);
        expect(doc.projection().page.name).toBe("Media");
    });

    it("commits an inline rename as one undo entry and breaks coalescing", async () => {
        const storage = fakeStorage({
            "main/0": { name: "Focus", buttons: { "0": { click: [] } } },
        });
        const clock = manualClock(1000);
        const { doc } = makeDocument(storage, {
            now: clock.now,
            timers: clock.timers,
            autosaveDelayMs: 400,
        });
        await open(doc, "main", "0");

        expect(doc.beginPageNameEdit()).toBe(true);
        doc.setPageName("M");
        clock.advance(100);
        doc.setPageName("Media");
        doc.endPageNameEdit();
        expect(doc.dirty).toBe(true);
        clock.advance(399);
        expect(storage.savePage).not.toHaveBeenCalled();
        clock.advance(1);
        await tick();
        expect(storage.savePage).toHaveBeenCalledTimes(1);
        expect(storage.pages.get("main/0")?.name).toBe("Media");

        doc.beginPageNameEdit();
        doc.setPageName("Room");
        doc.endPageNameEdit();
        doc.undo();
        expect(doc.projection().page.name).toBe("Media");
        doc.undo();
        expect(doc.projection().page.name).toBe("Focus");
        doc.redo();
        expect(doc.projection().page.name).toBe("Media");
    });

    it("removes the name when cleared and saves the name with the page", async () => {
        const storage = fakeStorage({
            "main/0": { name: "Focus", buttons: { "0": { click: [] } } },
        });
        const { doc } = makeDocument(storage);
        await open(doc, "main", "0");
        expect(doc.projection().page.name).toBe("Focus");

        expect(doc.setPageName("Media")).toBe(true);
        expect(await doc.saveNow()).toBe(true);
        expect(storage.pages.get("main/0")?.name).toBe("Media");
        expect(storage.savePage.mock.calls[0]?.[2]).toEqual({
            name: "Media",
            buttons: {},
        });

        expect(doc.setPageName("   ")).toBe(true);
        expect(doc.projection().page.name).toBeUndefined();
        expect("name" in doc.projection().page).toBe(false);
        await doc.saveNow();
        const saved = storage.pages.get("main/0")!;
        expect("name" in saved).toBe(false);
    });

    it("blocks saving a renamed page while invalid action steps remain", async () => {
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { click: ["NOPE:x"] } }),
        });
        const { doc } = makeDocument(storage);
        await open(doc, "main", "0");
        expect(doc.setPageName("Broken")).toBe(true);
        expect(doc.projection().saveState).toBe("blocked");
        expect(await doc.flushPending()).toBe(false);
        expect(storage.savePage).not.toHaveBeenCalled();
    });

    it("sets labels on every selected key in one coalesced undo step", async () => {
        const storage = fakeStorage({
            "main/0": pageOf({
                "0": { click: [] },
                "1": { label: "Old", click: [] },
            }),
        });
        const clock = manualClock(1000);
        const { doc } = makeDocument(storage, {
            now: clock.now,
            timers: clock.timers,
            autosaveDelayMs: 400,
        });
        await open(doc, "main", "0");

        expect(doc.setKeysLabel(["0", "1"], "Bulk", "bulk:0,1:label")).toBe(true);
        clock.advance(100);
        expect(doc.setKeysLabel(["0", "1"], "Bulk 2", "bulk:0,1:label")).toBe(true);
        expect(doc.projection().page.buttons["0"]?.label).toBe("Bulk 2");
        expect(doc.projection().page.buttons["1"]?.label).toBe("Bulk 2");
        expect(doc.setKeysLabel(["0", "1"], "Bulk 2", "bulk:0,1:label")).toBe(false);

        doc.undo();
        expect(doc.projection().page.buttons["0"]?.label).toBeUndefined();
        expect(doc.projection().page.buttons["1"]?.label).toBe("Old");

        expect(doc.setKeysLabel(["0", "1"], "", "bulk:0,1:label")).toBe(true);
        expect(doc.projection().page.buttons["1"]?.label).toBeUndefined();
        expect(doc.projection().page.buttons["0"]).toEqual({ click: [] });
    });

    it("cuts, clears and moves selected keys with one undo step each", async () => {
        const storage = fakeStorage({
            "main/0": pageOf({
                "0": { label: "A", click: [] },
                "5": { label: "B", click: [] },
            }),
        });
        const { doc } = makeDocument(storage);
        await open(doc, "main", "0");

        const clipboard = doc.cutKeys(["0", "5"]);
        expect(clipboard?.cells).toHaveLength(2);
        expect(doc.projection().page.buttons["0"]).toBeUndefined();
        expect(doc.projection().page.buttons["5"]).toBeUndefined();
        doc.undo();
        expect(doc.projection().page.buttons["0"]?.label).toBe("A");
        expect(doc.projection().page.buttons["5"]?.label).toBe("B");

        expect(doc.moveKeys(["0", "5"], "right")).toEqual(["1", "6"]);
        expect(doc.projection().page.buttons["1"]?.label).toBe("A");
        expect(doc.projection().page.buttons["6"]?.label).toBe("B");
        expect(doc.moveKeys(["1", "6"], "right")).toEqual(["2", "7"]);
        expect(doc.moveKeys(["6"], "down")).toBeNull();
        doc.undo();
        doc.undo();
        expect(doc.projection().page.buttons["0"]?.label).toBe("A");
        expect(doc.projection().page.buttons["5"]?.label).toBe("B");
        expect(doc.clearKeys(["0"])).toBe(true);
        expect(doc.projection().page.buttons["0"]).toBeUndefined();
    });

    it("starts a prepared new page with an empty history", async () => {
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { label: "A", click: [] } }),
            "main/1": pageOf({ "0": { label: "Copy", click: [] } }),
        });
        const { doc } = makeDocument(storage);
        await open(doc, "main", "0");
        doc.setKeyLabel("0", "Changed");
        await open(doc, "main", "1");
        doc.prepareNewPage("main", "1");
        await open(doc, "main", "1");
        expect(doc.projection().canUndo).toBe(false);
        expect(doc.projection().canRedo).toBe(false);
    });
});

describe("PageDocument write loop and external changes", () => {
    it("writes once per typing burst after the debounce", async () => {
        vi.useFakeTimers();
        const storage = fakeStorage({ "main/0": pageOf({ "0": { click: [] } }) });
        const { doc } = makeDocument(storage);
        await open(doc, "main", "0");

        doc.setKeyLabel("0", "A");
        doc.setKeyLabel("0", "AB");
        doc.setKeyLabel("0", "ABC");
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS - 1);
        expect(storage.savePage).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(storage.savePage).toHaveBeenCalledTimes(1);
        const [, id, saved] = storage.savePage.mock.calls[0] as [string, string, PageConfig];
        expect(id).toBe("0");
        expect(saved.buttons["0"]?.label).toBe("ABC");
        expect(doc.dirty).toBe(false);
        expect(doc.projection().saveState).toBe("saved");
    });

    it("keeps one write in flight and queues a follow-up pass for edits during the write", async () => {
        vi.useFakeTimers();
        const storage = fakeStorage({ "main/0": pageOf({ "0": { click: [] } }) });
        let finishFirst!: (value: { ok: true; data: undefined }) => void;
        storage.savePage.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finishFirst = resolve;
                }),
        );
        const { doc } = makeDocument(storage);
        await open(doc, "main", "0");

        doc.setKeyLabel("0", "A");
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
        expect(storage.savePage).toHaveBeenCalledTimes(1);
        expect(doc.projection().saveState).toBe("saving");

        doc.setKeyLabel("0", "AB");
        doc.setKeyLabel("0", "ABC");
        expect(doc.projection().saveState).toBe("dirty");
        finishFirst({ ok: true, data: undefined });
        await vi.advanceTimersByTimeAsync(0);
        expect(storage.savePage).toHaveBeenCalledTimes(2);
        const last = storage.savePage.mock.calls[1] as [string, string, PageConfig];
        expect(last[2].buttons["0"]?.label).toBe("ABC");
        expect(doc.dirty).toBe(false);
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS + 100);
        expect(storage.savePage).toHaveBeenCalledTimes(2);
    });

    it("flushes a pending write before switching pages and drops stale loads", async () => {
        vi.useFakeTimers();
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { click: [] } }),
            "main/1": pageOf({ "0": { label: "One", click: [] } }),
            "main/2": pageOf({ "0": { label: "Two", click: [] } }),
        });
        const { doc } = makeDocument(storage);
        await open(doc, "main", "0");
        doc.setKeyLabel("0", "Home");
        expect(await doc.flushPending()).toBe(true);
        expect(storage.savePage).toHaveBeenCalledTimes(1);

        let resolveOne!: (value: { ok: true; data: PageConfig }) => void;
        storage.loadPage.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveOne = resolve;
                }),
        );
        const first = doc.loadPage("main", "1");
        const second = doc.loadPage("main", "2");
        await vi.advanceTimersByTimeAsync(0);
        expect(doc.projection().page.buttons["0"]?.label).toBe("Two");
        resolveOne({ ok: true, data: pageOf({ "0": { label: "One", click: [] } }) });
        await Promise.all([first, second]);
        expect(doc.activePageId).toBe("2");
        expect(doc.projection().page.buttons["0"]?.label).toBe("Two");
        storage.loadPage.mockImplementation(storage.loadImpl);
    });

    it("keeps dirty/error and retries after a failed write, and retires deleted pages", async () => {
        vi.useFakeTimers();
        const storage = fakeStorage({ "main/0": pageOf({ "0": { click: [] } }) });
        storage.savePage.mockResolvedValueOnce({ ok: false, error: "disk full" });
        const { doc, events } = makeDocument(storage);
        await open(doc, "main", "0");

        doc.setKeyLabel("0", "A");
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
        expect(doc.projection().saveState).toBe("error");
        expect(doc.dirty).toBe(true);
        expect(events).toContainEqual({ type: "save-error", error: "disk full" });

        storage.savePage.mockResolvedValue({ ok: true, data: undefined });
        expect(await doc.saveNow()).toBe(true);
        expect(doc.projection().saveState).toBe("saved");
        const savesBeforeRetire = storage.savePage.mock.calls.length;

        doc.setKeyLabel("0", "B");
        doc.retirePage("main", "0");
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
        expect(storage.savePage).toHaveBeenCalledTimes(savesBeforeRetire);
        expect((await doc.loadPage("main", "0")).ok).toBe(false);
    });

    it("does not report its own write as external and handles external reload/keep local", async () => {
        vi.useFakeTimers();
        const storage = fakeStorage({ "main/0": pageOf({ "0": { label: "A", click: [] } }) });
        const { doc } = makeDocument(storage);
        await open(doc, "main", "0");
        doc.setKeyLabel("0", "Local");
        await doc.flushPending();
        await doc.checkExternalChange();
        expect(doc.projection().externalChange).toBeNull();

        // Edit the file from outside (new mtime + content).
        storage.pages.set("main/0", pageOf({ "0": { label: "Outside", click: [] } }));
        storage.mtimes.set("main/0", (storage.mtimes.get("main/0") ?? 0) + 5000);
        await doc.checkExternalChange();
        expect(doc.projection().externalChange).toEqual({
            pageId: "0",
            mtimeMs: storage.mtimes.get("main/0"),
        });

        const loaded = await doc.reloadExternal();
        expect(loaded.ok).toBe(true);
        expect(doc.projection().page.buttons["0"]?.label).toBe("Outside");
        expect(doc.projection().externalChange).toBeNull();
        expect(doc.projection().canUndo).toBe(false);

        storage.pages.set("main/0", pageOf({ "0": { label: "Outside 2", click: [] } }));
        storage.mtimes.set("main/0", (storage.mtimes.get("main/0") ?? 0) + 5000);
        await doc.checkExternalChange();
        expect(doc.projection().externalChange).not.toBeNull();
        doc.keepLocal();
        await vi.advanceTimersByTimeAsync(0);
        expect(storage.savePage).toHaveBeenCalledTimes(2);
        expect(doc.projection().externalChange).toBeNull();

        storage.pages.set("main/0", pageOf({ "0": { label: "Outside 3", click: [] } }));
        storage.mtimes.set("main/0", (storage.mtimes.get("main/0") ?? 0) + 5000);
        await doc.checkExternalChange();
        expect(doc.projection().externalChange).not.toBeNull();
        storage.savePage.mockResolvedValueOnce({ ok: false, error: "disk full" });
        doc.keepLocal();
        await vi.advanceTimersByTimeAsync(0);
        expect(doc.projection().saveState).toBe("error");
        expect(doc.projection().externalChange).not.toBeNull();
    });
});

describe("PageDocument thumbnails", () => {
    it("keeps the open page live and loads other pages through one document cache", async () => {
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { backgroundColor: "#111111", click: [] } }),
            "main/1": pageOf({ "1": { backgroundColor: "#222222", click: [] } }),
        });
        const { doc } = makeDocument(storage);
        doc.syncLibraryPages("main", [
            { id: "0", mtimeMs: storage.mtimes.get("main/0") },
            { id: "1", mtimeMs: storage.mtimes.get("main/1") },
        ]);
        await open(doc, "main", "0");
        await vi.waitFor(() => {
            expect(doc.projection().thumbnails["1"]?.cells[1]).toBe("#222222");
        });

        doc.setKeysBackground(["0"], "#abcdef", "key:0:background");
        expect(doc.projection().thumbnails["0"]?.cells[0]).toBe("#abcdef");
        expect(doc.projection().thumbnails["1"]?.cells[1]).toBe("#222222");

        // A metadata-only page list refresh keeps the cached previews.
        doc.syncLibraryPages("main", [
            { id: "0", mtimeMs: 999999 },
            { id: "1", mtimeMs: 999999 },
        ]);
        expect(doc.projection().thumbnails["1"]?.cells[1]).toBe("#222222");

        const calls = storage.loadPage.mock.calls.length;
        doc.retirePage("main", "1");
        doc.syncLibraryPages("main", [{ id: "0", mtimeMs: 999999 }]);
        expect(doc.projection().thumbnails["1"]).toBeUndefined();
        expect(storage.loadPage.mock.calls.length).toBeGreaterThanOrEqual(calls);
    });

    it("clears thumbnails on profile switch and moves them on profile rename", async () => {
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { backgroundColor: "#111111", click: [] } }),
        });
        const { doc } = makeDocument(storage);
        doc.syncLibraryPages("main", [{ id: "0", mtimeMs: storage.mtimes.get("main/0") }]);
        await open(doc, "main", "0");
        doc.renameProfile("main", "renamed");
        expect(doc.projection().thumbnails["0"]?.cells[0]).toBe("#111111");

        doc.clearLibrary();
        expect(doc.projection().thumbnails).toEqual({});
    });
});

describe("PageDocument races, retirement and injected time", () => {
    it("keeps a deferred invalid page when a save started before the invalid edit completes", async () => {
        vi.useFakeTimers();
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { click: [] } }),
            "main/1": pageOf({ "0": { click: [] } }),
        });
        let finishSave!: (value: { ok: true; data: undefined }) => void;
        storage.savePage.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finishSave = resolve;
                }),
        );
        const { doc } = makeDocument(storage);
        await open(doc, "main", "0");
        doc.setKeyLabel("0", "A");
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
        expect(storage.savePage).toHaveBeenCalledTimes(1);
        expect(doc.projection().saveState).toBe("saving");

        doc.addAction("0", "NOPE:x", "append");
        expect(doc.projection().saveState).toBe("blocked");
        const left = await doc.leaveCurrentPage();
        expect(left).toEqual({ ok: true, deferred: true });

        finishSave({ ok: true, data: undefined });
        await vi.advanceTimersByTimeAsync(0);
        await open(doc, "main", "1");
        await open(doc, "main", "0");
        expect(doc.projection().page.buttons["0"]?.click).toEqual(["NOPE:x"]);
        expect(doc.projection().saveState).toBe("blocked");
        expect(doc.dirty).toBe(true);
    });

    it("ignores an in-flight save result after reloadExternal", async () => {
        vi.useFakeTimers();
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { label: "A", click: [] } }),
        });
        const { doc } = makeDocument(storage);
        doc.syncLibraryPages("main", [{ id: "0", mtimeMs: storage.mtimes.get("main/0") }]);
        await open(doc, "main", "0");

        storage.pages.set("main/0", pageOf({ "0": { label: "Outside", click: [] } }));
        storage.mtimes.set("main/0", (storage.mtimes.get("main/0") ?? 0) + 5000);
        await doc.checkExternalChange();
        expect(doc.projection().externalChange).not.toBeNull();

        let finishSave!: (value: { ok: true; data: undefined }) => void;
        storage.savePage.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finishSave = resolve;
                }),
        );
        doc.setKeyLabel("0", "Local");
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
        expect(storage.savePage).toHaveBeenCalledTimes(1);

        const reloaded = await doc.reloadExternal();
        expect(reloaded).toMatchObject({ ok: true, reloaded: true });
        expect(doc.projection().page.buttons["0"]?.label).toBe("Outside");

        finishSave({ ok: true, data: undefined });
        await vi.advanceTimersByTimeAsync(0);
        expect(doc.projection().page.buttons["0"]?.label).toBe("Outside");
        expect(doc.projection().saveState).toBe("saved");
        expect(doc.dirty).toBe(false);
        expect(doc.projection().externalChange).toBeNull();
    });

    it("cancels a pending autosave timer when reloading from disk", async () => {
        vi.useFakeTimers();
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { label: "A", click: [] } }),
        });
        const { doc } = makeDocument(storage);
        doc.syncLibraryPages("main", [{ id: "0", mtimeMs: storage.mtimes.get("main/0") }]);
        await open(doc, "main", "0");
        doc.setKeyLabel("0", "Local");

        storage.pages.set("main/0", pageOf({ "0": { label: "Outside", click: [] } }));
        storage.mtimes.set("main/0", (storage.mtimes.get("main/0") ?? 0) + 5000);
        await doc.checkExternalChange();
        expect(doc.projection().externalChange).not.toBeNull();

        const reloaded = await doc.reloadExternal();
        expect(reloaded.ok).toBe(true);
        expect(doc.projection().page.buttons["0"]?.label).toBe("Outside");
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS + 100);
        expect(storage.savePage).not.toHaveBeenCalled();
    });

    it("keeps a dirty page and its timer when reloadExternal fails", async () => {
        vi.useFakeTimers();
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { label: "A", click: [] } }),
        });
        const { doc } = makeDocument(storage);
        doc.syncLibraryPages("main", [{ id: "0", mtimeMs: storage.mtimes.get("main/0") }]);
        await open(doc, "main", "0");

        storage.pages.set("main/0", pageOf({ "0": { label: "Outside", click: [] } }));
        storage.mtimes.set("main/0", (storage.mtimes.get("main/0") ?? 0) + 5000);
        await doc.checkExternalChange();
        doc.setKeyLabel("0", "Local");
        expect(doc.projection().saveState).toBe("dirty");

        storage.loadPage.mockResolvedValueOnce({ ok: false, error: "disk error" });
        const reloaded = await doc.reloadExternal();
        expect(reloaded.ok).toBe(false);
        expect(doc.activePageId).toBe("0");
        expect(doc.projection().page.buttons["0"]?.label).toBe("Local");
        expect(doc.dirty).toBe(true);
        expect(doc.projection().saveState).toBe("dirty");

        await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
        expect(storage.savePage).toHaveBeenCalledTimes(1);
        expect(doc.projection().saveState).toBe("saved");
        expect(doc.dirty).toBe(false);
    });

    it("keeps a dirty page and its timer when an external file is structurally invalid", async () => {
        vi.useFakeTimers();
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { label: "A", click: [] } }),
        });
        const { doc } = makeDocument(storage);
        doc.syncLibraryPages("main", [{ id: "0", mtimeMs: storage.mtimes.get("main/0") }]);
        await open(doc, "main", "0");

        storage.pages.set("main/0", pageOf({ "0": { label: "Outside", click: [] } }));
        storage.mtimes.set("main/0", (storage.mtimes.get("main/0") ?? 0) + 5000);
        await doc.checkExternalChange();
        doc.setKeyLabel("0", "Local");

        storage.loadPage.mockResolvedValueOnce({ ok: true, data: { buttons: [] } });
        const reloaded = await doc.reloadExternal();
        expect(reloaded.ok).toBe(false);
        expect(doc.projection().page.buttons["0"]?.label).toBe("Local");
        expect(doc.dirty).toBe(true);
        expect(doc.projection().saveState).toBe("dirty");

        await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
        expect(storage.savePage).toHaveBeenCalledTimes(1);
        expect(doc.dirty).toBe(false);
    });

    it("settles an in-flight save and retries after a failed reloadExternal", async () => {
        vi.useFakeTimers();
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { label: "A", click: [] } }),
        });
        const { doc } = makeDocument(storage);
        doc.syncLibraryPages("main", [{ id: "0", mtimeMs: storage.mtimes.get("main/0") }]);
        await open(doc, "main", "0");

        storage.pages.set("main/0", pageOf({ "0": { label: "Outside", click: [] } }));
        storage.mtimes.set("main/0", (storage.mtimes.get("main/0") ?? 0) + 5000);
        await doc.checkExternalChange();

        let finishSave!: (value: { ok: true; data: undefined }) => void;
        storage.savePage.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finishSave = resolve;
                }),
        );
        doc.setKeyLabel("0", "Local");
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
        expect(doc.projection().saveState).toBe("saving");

        storage.loadPage.mockResolvedValueOnce({ ok: false, error: "disk error" });
        const reloaded = await doc.reloadExternal();
        expect(reloaded.ok).toBe(false);
        expect(doc.projection().page.buttons["0"]?.label).toBe("Local");
        expect(doc.dirty).toBe(true);
        expect(doc.projection().saveState).toBe("dirty");

        finishSave({ ok: true, data: undefined });
        await vi.advanceTimersByTimeAsync(0);
        expect(doc.projection().saveState).toBe("saved");
        expect(doc.dirty).toBe(false);
        expect(storage.savePage).toHaveBeenCalledTimes(1);
    });

    it("ignores in-flight and queued writes after the active page or profile is retired", async () => {
        vi.useFakeTimers();
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { click: [] } }),
            "main/1": pageOf({ "0": { click: [] } }),
        });
        let finishSave!: (value: { ok: true; data: undefined }) => void;
        storage.savePage.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finishSave = resolve;
                }),
        );
        const { doc, events } = makeDocument(storage);
        await open(doc, "main", "0");
        doc.setKeyLabel("0", "A");
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
        expect(storage.savePage).toHaveBeenCalledTimes(1);

        doc.retirePage("main", "0");
        finishSave({ ok: true, data: undefined });
        await vi.advanceTimersByTimeAsync(0);
        expect(events.filter((event) => event.type === "pages-listed")).toEqual([]);
        expect((await doc.loadPage("main", "0")).ok).toBe(false);

        doc.setKeyLabel("1", "Queued");
        doc.retireProfile("main");
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS + 100);
        expect(storage.savePage).toHaveBeenCalledTimes(1);
        expect((await doc.loadPage("main", "1")).ok).toBe(false);
        doc.allowProfiles(["main"]);
        expect((await doc.loadPage("main", "1")).ok).toBe(true);
    });

    it("clears retired pages on profile retirement, allow, and moves them on rename", async () => {
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { click: [] } }),
            "main/2": pageOf({ "2": { label: "Two", click: [] } }),
        });
        const { doc } = makeDocument(storage);
        await open(doc, "main", "0");
        doc.retirePage("main", "2");
        expect((await doc.loadPage("main", "2")).ok).toBe(false);
        doc.allowProfiles(["main"]);
        expect((await doc.loadPage("main", "2")).ok).toBe(false);
        doc.retireProfile("main");
        doc.allowProfiles(["main"]);
        expect((await doc.loadPage("main", "2")).ok).toBe(true);

        doc.retirePage("main", "2");
        doc.renameProfile("main", "renamed");
        storage.pages.set("renamed/2", pageOf({ "2": { label: "Renamed", click: [] } }));
        expect((await doc.loadPage("renamed", "2")).ok).toBe(false);
        doc.retireProfile("renamed");
        doc.allowProfiles(["renamed"]);
        const loaded = await doc.loadPage("renamed", "2");
        expect(loaded.ok).toBe(true);
        expect(doc.projection().page.buttons["2"]?.label).toBe("Renamed");
    });

    it("acknowledges keep-local mtime before writing and restores it on failure", async () => {
        vi.useFakeTimers();
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { label: "A", click: [] } }),
        });
        const { doc } = makeDocument(storage);
        doc.syncLibraryPages("main", [{ id: "0", mtimeMs: storage.mtimes.get("main/0") }]);
        await open(doc, "main", "0");
        const knownMtime = doc.projection().mtimeMs;
        storage.pages.set("main/0", pageOf({ "0": { label: "Outside", click: [] } }));
        const externalMtime = (storage.mtimes.get("main/0") ?? 0) + 5000;
        storage.mtimes.set("main/0", externalMtime);
        await doc.checkExternalChange();
        expect(doc.projection().externalChange).toEqual({
            pageId: "0",
            mtimeMs: externalMtime,
        });

        let finishSave!: (value: { ok: false; error: string }) => void;
        storage.savePage.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finishSave = resolve;
                }),
        );
        doc.keepLocal();
        expect(doc.projection().mtimeMs).toBe(externalMtime);
        expect(doc.projection().externalChange).toBeNull();
        finishSave({ ok: false, error: "disk full" });
        await vi.advanceTimersByTimeAsync(0);
        expect(doc.projection().mtimeMs).toBe(knownMtime);
        expect(doc.projection().externalChange).toEqual({
            pageId: "0",
            mtimeMs: externalMtime,
        });

        doc.keepLocal();
        await vi.advanceTimersByTimeAsync(0);
        expect(doc.projection().externalChange).toBeNull();
        expect(doc.projection().mtimeMs).toBe(storage.mtimes.get("main/0"));
    });

    it("waits for an active save before checking external changes", async () => {
        vi.useFakeTimers();
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { click: [] } }),
        });
        const { doc } = makeDocument(storage);
        doc.syncLibraryPages("main", [{ id: "0", mtimeMs: storage.mtimes.get("main/0") }]);
        await open(doc, "main", "0");

        let finishSave!: (value: { ok: true; data: undefined }) => void;
        storage.savePage.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finishSave = resolve;
                }),
        );
        doc.setKeyLabel("0", "Local");
        await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
        const listPagesCalls = storage.listPages.mock.calls.length;
        const check = doc.checkExternalChange();
        await Promise.resolve();
        expect(storage.listPages.mock.calls.length).toBe(listPagesCalls);

        storage.pages.set("main/0", pageOf({ "0": { label: "Local", click: [] } }));
        storage.mtimes.set("main/0", 9000);
        finishSave({ ok: true, data: undefined });
        await check;
        expect(doc.projection().externalChange).toBeNull();
    });

    it("sets a provisional mtime after savePage resolves, before listPages answers", async () => {
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { click: [] } }),
        });
        const clock = manualClock(50000);
        const { doc } = makeDocument(storage, {
            now: clock.now,
            timers: clock.timers,
            autosaveDelayMs: 400,
        });
        await open(doc, "main", "0");
        let finishList!: (value: { ok: true; data: PageMeta[] }) => void;
        storage.listPages.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finishList = resolve;
                }),
        );
        doc.setKeyLabel("0", "Local");
        clock.advance(400);
        await tick();
        expect(doc.projection().mtimeMs).toBe(clock.now());
        finishList({ ok: true, data: [{ id: "0", mtimeMs: 60000 }] });
        await tick();
        expect(doc.projection().mtimeMs).toBe(60000);
    });

    it("invalidates a pending preview load when the profile is renamed", async () => {
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { backgroundColor: "#111111", click: [] } }),
            "main/1": pageOf({ "1": { backgroundColor: "#222222", click: [] } }),
        });
        storage.pages.set("renamed/0", pageOf({ "0": { backgroundColor: "#111111", click: [] } }));
        storage.pages.set("renamed/1", pageOf({ "1": { backgroundColor: "#333333", click: [] } }));
        storage.mtimes.set("renamed/0", 1000);
        storage.mtimes.set("renamed/1", 2000);
        let resolveOld!: (value: { ok: true; data: PageConfig }) => void;
        let resolveNew!: (value: { ok: true; data: PageConfig }) => void;
        storage.loadPage.mockImplementation((profile: string, id: string) => {
            if (profile === "main" && id === "1") {
                return new Promise((resolve) => {
                    resolveOld = resolve;
                });
            }
            if (profile === "renamed" && id === "1") {
                return new Promise((resolve) => {
                    resolveNew = resolve;
                });
            }
            return storage.loadImpl(profile, id);
        });
        const { doc } = makeDocument(storage);
        doc.syncLibraryPages("main", [
            { id: "0", mtimeMs: 1000 },
            { id: "1", mtimeMs: 2000 },
        ]);
        await open(doc, "main", "0");
        expect(resolveOld).toBeDefined();
        doc.renameProfile("main", "renamed");
        expect(resolveNew).toBeDefined();
        resolveNew({ ok: true, data: pageOf({ "1": { backgroundColor: "#333333", click: [] } }) });
        await tick();
        resolveOld({ ok: true, data: pageOf({ "1": { backgroundColor: "#222222", click: [] } }) });
        await tick();
        expect(doc.projection().thumbnails["1"]?.cells[1]).toBe("#333333");
    });

    it("rejects a structurally invalid load without changing the active document or timer", async () => {
        const clock = manualClock(1000);
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { label: "A", click: [] } }),
            "main/1": pageOf({ "1": { click: [] } }),
        });
        const { doc } = makeDocument(storage, {
            now: clock.now,
            timers: clock.timers,
            autosaveDelayMs: 400,
        });
        await open(doc, "main", "0");
        doc.setKeyLabel("0", "Pending");
        const revisionBefore = doc.projection().revision;
        storage.loadPage.mockResolvedValueOnce({
            ok: true,
            data: { buttons: [] },
        });
        const result = await doc.loadPage("main", "1");
        expect(result.ok).toBe(false);
        expect(doc.activePageId).toBe("0");
        expect(doc.projection().page.buttons["0"]?.label).toBe("Pending");
        expect(doc.projection().revision).toBe(revisionBefore);
        expect(doc.projection().saveState).toBe("dirty");
        expect(doc.dirty).toBe(true);
        clock.advance(400);
        await tick();
        expect(storage.savePage).toHaveBeenCalledTimes(1);
        const payload = storage.savePage.mock.calls[0]?.[2] as PageConfig;
        expect(payload.buttons["0"]?.label).toBe("Pending");
    });

    it("sends canonical page JSON at the write boundary", async () => {
        const storage = fakeStorage({
            "main/0": pageOf({
                "2": { label: "B", click: [] },
                "0": { label: "A", click: [] },
            }),
        });
        const { doc } = makeDocument(storage);
        await open(doc, "main", "0");
        doc.setKeyLabel("0", "");
        doc.setKeyLabel("2", "B2");
        await doc.saveNow();
        const sent = storage.savePage.mock.calls[0]?.[2] as PageConfig;
        expect(sent).toEqual({ buttons: { "2": { click: [], label: "B2" } } });
    });

    it("updates cached thumbnails on write and after a disk reload", async () => {
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { backgroundColor: "#111111", click: [] } }),
            "main/1": pageOf({ "1": { backgroundColor: "#222222", click: [] } }),
        });
        const { doc } = makeDocument(storage);
        doc.syncLibraryPages("main", [
            { id: "0", mtimeMs: storage.mtimes.get("main/0") },
            { id: "1", mtimeMs: storage.mtimes.get("main/1") },
        ]);
        await open(doc, "main", "0");
        doc.setKeysBackground(["0"], "#333333", "key:0:background");
        await doc.flushPending();
        await open(doc, "main", "1");
        await tick();
        expect(doc.projection().thumbnails["0"]?.cells[0]).toBe("#333333");
        expect(doc.projection().thumbnails["1"]?.cells[1]).toBe("#222222");

        storage.pages.set("main/0", pageOf({ "0": { backgroundColor: "#444444", click: [] } }));
        storage.mtimes.set("main/0", (storage.mtimes.get("main/0") ?? 0) + 5000);
        const reloaded = await doc.loadPage("main", "0", {
            fromDisk: true,
            mtimeMs: storage.mtimes.get("main/0"),
        });
        expect(reloaded.ok).toBe(true);
        expect(doc.projection().thumbnails["0"]?.cells[0]).toBe("#444444");
    });

    it("uses injected timers and clock for debounce and coalescing", async () => {
        const clock = manualClock(1000);
        const storage = fakeStorage({
            "main/0": pageOf({ "0": { click: [] } }),
        });
        const { doc } = makeDocument(storage, {
            now: clock.now,
            timers: clock.timers,
            autosaveDelayMs: 400,
        });
        await open(doc, "main", "0");
        doc.setKeyLabel("0", "H");
        clock.advance(100);
        doc.setKeyLabel("0", "Ho");
        clock.advance(399);
        expect(storage.savePage).not.toHaveBeenCalled();
        clock.advance(1);
        await tick();
        expect(storage.savePage).toHaveBeenCalledTimes(1);
        expect(clock.pendingCount()).toBe(0);
        doc.undo();
        expect(doc.projection().page.buttons["0"]?.label).toBeUndefined();
    });
});
