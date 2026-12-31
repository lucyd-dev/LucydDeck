// ---------------------------------------------------------------------------
// Page document: the open page's working copy, undo history, save loop,
// external-change handling and page thumbnails.
//
// The document is framework-free. The session store injects a storage port and
// timers, reads immutable projections, and turns effects (save error, pages
// listed) into session state and toasts. No Pinia, IPC client or app store is
// imported here.
// ---------------------------------------------------------------------------

import { validateActionString } from "@shared/actions";
import { iconBaseName } from "@shared/icons";
import {
    BOARD_SIZE,
    emptyButtonConfig,
    emptyPageConfig,
    serializePageConfig,
} from "@shared/schema";
import { normalizePageName } from "@shared/pages";
import type { ButtonConfig, PageConfig, PageMeta } from "@shared/types";
import type { SaveState } from "./saveStatus";
import { cloneAndValidatePage, clonePageConfig } from "./clonePage";
import { pageHistoryKey } from "./pageIds";
import {
    assignIconToKey,
    clearKeys as clearKeysOperation,
    copyKeys,
    cutKeys as cutKeysOperation,
    duplicateKeys,
    isKeyOccupied,
    moveKey as moveKeyOperation,
    moveKeys as moveKeysOperation,
    moveKeyTarget,
    pasteKeys,
    pasteTargets,
} from "./pageOperations";
import type { KeyClipboard, MoveDirection } from "./pageOperations";

export { cloneAndValidatePage, clonePageConfig } from "./clonePage";
export type { ClonePageResult } from "./clonePage";
export { pageHistoryKey } from "./pageIds";

/** Maximum undo entries kept per page. */
export const HISTORY_LIMIT = 100;

/** Consecutive edits to the same field within this window share one entry. */
export const COALESCE_WINDOW_MS = 900;

/** Delay between the last edit and the autosave write. */
export const AUTOSAVE_DELAY_MS = 400;

export interface ExternalChange {
    pageId: string;
    mtimeMs: number;
}

export interface RecordHistoryOptions {
    /** Field identity; consecutive edits with the same key coalesce. */
    coalesce?: string;
    /** Injectable clock for tests. */
    now?: number;
}

interface PageHistory {
    past: PageConfig[];
    future: PageConfig[];
    coalesceKey: string | null;
    coalescedAt: number;
}

export interface PageHistorySnapshot {
    past: PageConfig[];
    future: PageConfig[];
    coalesceKey: string | null;
    coalescedAt: number;
}

function emptyHistory(): PageHistory {
    return { past: [], future: [], coalesceKey: null, coalescedAt: 0 };
}

export class PageDocumentHistory {
    private readonly pages = new Map<string, PageHistory>();

    private state(pageId: string): PageHistory {
        const existing = this.pages.get(pageId);
        if (existing !== undefined) {
            return existing;
        }
        const created = emptyHistory();
        this.pages.set(pageId, created);
        return created;
    }

    private resetCoalescing(state: PageHistory): void {
        state.coalesceKey = null;
        state.coalescedAt = 0;
    }

    /**
     * Record the state *before* a change. Coalesced calls for the same field
     * inside `COALESCE_WINDOW_MS` keep the original snapshot, so one undo
     * removes the whole burst of typing.
     */
    record(pageId: string, before: PageConfig, options: RecordHistoryOptions = {}): void {
        const state = this.state(pageId);
        const now = options.now ?? Date.now();
        const coalesce = options.coalesce;
        const coalesced =
            coalesce !== undefined &&
            state.coalesceKey === coalesce &&
            now - state.coalescedAt <= COALESCE_WINDOW_MS;

        if (!coalesced) {
            state.past.push(clonePageConfig(before));
            if (state.past.length > HISTORY_LIMIT) {
                state.past.splice(0, state.past.length - HISTORY_LIMIT);
            }
        }

        state.future = [];
        state.coalesceKey = coalesce ?? null;
        state.coalescedAt = now;
    }

    /** Restore the previous snapshot, returning it or `null` when empty. */
    undo(pageId: string, current: PageConfig): PageConfig | null {
        const state = this.state(pageId);
        const previous = state.past.pop();
        if (previous === undefined) {
            return null;
        }
        state.future.push(clonePageConfig(current));
        this.resetCoalescing(state);
        return clonePageConfig(previous);
    }

    /** Restore the snapshot removed by the last undo. */
    redo(pageId: string, current: PageConfig): PageConfig | null {
        const state = this.state(pageId);
        const next = state.future.pop();
        if (next === undefined) {
            return null;
        }
        state.past.push(clonePageConfig(current));
        if (state.past.length > HISTORY_LIMIT) {
            state.past.splice(0, state.past.length - HISTORY_LIMIT);
        }
        this.resetCoalescing(state);
        return clonePageConfig(next);
    }

    canUndo(pageId: string): boolean {
        return (this.pages.get(pageId)?.past.length ?? 0) > 0;
    }

    canRedo(pageId: string): boolean {
        return (this.pages.get(pageId)?.future.length ?? 0) > 0;
    }

    /** Stop coalescing further edits into the last entry for one page. */
    breakCoalescing(pageId: string): void {
        const state = this.pages.get(pageId);
        if (state !== undefined) {
            this.resetCoalescing(state);
        }
    }

    /** Capture one page's history so an aborted edit can restore it exactly. */
    snapshot(pageId: string): PageHistorySnapshot {
        const state = this.state(pageId);
        return {
            past: state.past.map((page) => clonePageConfig(page)),
            future: state.future.map((page) => clonePageConfig(page)),
            coalesceKey: state.coalesceKey,
            coalescedAt: state.coalescedAt,
        };
    }

    /** Restore a page's history snapshot, e.g. after cancelling an inline edit. */
    restore(pageId: string, snapshot: PageHistorySnapshot): void {
        this.pages.set(pageId, {
            past: snapshot.past.map((page) => clonePageConfig(page)),
            future: snapshot.future.map((page) => clonePageConfig(page)),
            coalesceKey: snapshot.coalesceKey,
            coalescedAt: snapshot.coalescedAt,
        });
    }

    /** Clear one page's history, or every page when `pageId` is omitted. */
    clear(pageId?: string): void {
        if (pageId === undefined) {
            this.pages.clear();
            return;
        }
        this.pages.delete(pageId);
    }

    /** Clear every page history that belongs to one profile. */
    clearProfile(profile: string): void {
        const prefix = `${profile}/`;
        for (const key of [...this.pages.keys()]) {
            if (key.startsWith(prefix)) {
                this.pages.delete(key);
            }
        }
    }

    /** Carry a profile's page histories over to its new name. */
    renameProfile(oldProfile: string, newProfile: string): void {
        const oldPrefix = `${oldProfile}/`;
        const moved: Array<[string, PageHistory]> = [];
        for (const [key, state] of [...this.pages.entries()]) {
            if (key.startsWith(oldPrefix)) {
                moved.push([`${newProfile}/${key.slice(oldPrefix.length)}`, state]);
                this.pages.delete(key);
            }
        }
        for (const [key, state] of moved) {
            this.resetCoalescing(state);
            this.pages.set(key, state);
        }
    }
}

// ---------------------------------------------------------------------------
// Storage port, timers and projections
// ---------------------------------------------------------------------------

export type PageStorageResponse<T> = { ok: true; data: T } | { ok: false; error: string };
export type PageSaveResponse = { ok: true; data?: unknown } | { ok: false; error: string };

export interface PageStoragePort {
    loadPage(profile: string, id: string): Promise<PageStorageResponse<PageConfig>>;
    savePage(profile: string, id: string, page: PageConfig): Promise<PageSaveResponse>;
    listPages(profile: string): Promise<PageStorageResponse<PageMeta[]>>;
}

export interface PageDocumentTimers {
    setTimeout(run: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
}

export interface PageDocumentOptions {
    storage: PageStoragePort;
    autosaveDelayMs?: number;
    now?: () => number;
    timers?: PageDocumentTimers;
}

export type PageDocumentEvent =
    | { type: "change" }
    | { type: "save-error"; error: string }
    | { type: "pages-listed"; profile: string; pages: PageMeta[] };

export interface PageDocumentLoadOptions {
    fromDisk?: boolean;
    mtimeMs?: number | null;
}

export type PageDocumentLoadResult =
    | { ok: true; reloaded?: boolean }
    | { ok: false; error: string | null; stale?: boolean; reloaded?: boolean };

export type PageDocumentCreateResult = { ok: true } | { ok: false; error: string };

export type PageLeaveResult = { ok: boolean; deferred: boolean };

export interface PageThumbnail {
    id: string;
    cells: readonly (string | undefined)[];
}

export type PageThumbnails = Readonly<Record<string, PageThumbnail>>;

export interface PageDocumentProjection {
    profile: string;
    pageId: string | null;
    page: Readonly<PageConfig>;
    mtimeMs: number | null;
    dirty: boolean;
    saveState: SaveState;
    revision: number;
    invalidStepCount: number;
    canUndo: boolean;
    canRedo: boolean;
    externalChange: ExternalChange | null;
    thumbnails: PageThumbnails;
}

const DEFAULT_TIMERS: PageDocumentTimers = {
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const EMPTY_CELLS: readonly (string | undefined)[] = Object.freeze(
    Array.from({ length: BOARD_SIZE }, () => undefined),
);

function freezeButton(button: ButtonConfig): ButtonConfig {
    const click = Object.freeze([...button.click]) as unknown as string[];
    return Object.freeze({ ...button, click });
}

function freezePageConfig(page: PageConfig): PageConfig {
    const buttons: Record<string, ButtonConfig> = {};
    for (const [key, button] of Object.entries(page.buttons)) {
        buttons[key] = freezeButton(button);
    }
    const frozenButtons = Object.freeze(buttons);
    if (page.name !== undefined) {
        return Object.freeze({ name: page.name, buttons: frozenButtons }) as PageConfig;
    }
    return Object.freeze({ buttons: frozenButtons }) as PageConfig;
}

/** Count action steps on a page that the firmware grammar refuses. */
export function countInvalidSteps(page: PageConfig): number {
    let count = 0;
    for (const button of Object.values(page.buttons)) {
        for (const action of button.click) {
            if (!validateActionString(action).ok) {
                count++;
            }
        }
    }
    return count;
}

/** The 15 background colours a page card shows in the sidebar. */
export function thumbnailCells(page: PageConfig): readonly (string | undefined)[] {
    return Object.freeze(
        Array.from({ length: BOARD_SIZE }, (_, index) => {
            const color = page.buttons[String(index)]?.backgroundColor;
            return color === "" ? undefined : color;
        }),
    );
}

// ---------------------------------------------------------------------------
// PageDocument
// ---------------------------------------------------------------------------

export class PageDocument {
    private readonly storage: PageStoragePort;
    private readonly autosaveDelayMs: number;
    private readonly now: () => number;
    private readonly timers: PageDocumentTimers;
    private readonly history = new PageDocumentHistory();
    private readonly deferredPages = new Map<string, PageConfig>();
    private readonly retiredProfiles = new Set<string>();
    private readonly retiredPages = new Set<string>();
    private readonly previews = new Map<string, PageConfig>();
    private readonly previewVersions = new Map<string, number>();
    private readonly listeners = new Set<(event: PageDocumentEvent) => void>();

    private pageProfile = "";
    private pageId: string | null = null;
    private page: PageConfig = emptyPageConfig();
    private mtimeMs: number | null = null;
    private revision = 0;
    private savedRevision = 0;
    private saveStateValue: SaveState = "saved";
    private externalChangeValue: ExternalChange | null = null;

    private autosaveTimer: unknown = null;
    private activeSave: Promise<boolean> | null = null;
    private saveAgain = false;
    private documentGeneration = 0;
    private loadSeq = 0;
    private previewSeq = 0;

    private knownPagesProfile = "";
    private knownPages: PageMeta[] = [];
    private thumbProfile = "";
    private thumbIds: string[] = [];
    private thumbSignature = "";

    private pageNameEdit: {
        key: string;
        page: PageConfig;
        revision: number;
        savedRevision: number;
        history: PageHistorySnapshot;
    } | null = null;

    constructor(options: PageDocumentOptions) {
        this.storage = options.storage;
        this.autosaveDelayMs = options.autosaveDelayMs ?? AUTOSAVE_DELAY_MS;
        this.now = options.now ?? Date.now;
        this.timers = options.timers ?? DEFAULT_TIMERS;
    }

    get activeProfile(): string {
        return this.pageProfile;
    }

    get activePageId(): string | null {
        return this.pageId;
    }

    get dirty(): boolean {
        return this.revision !== this.savedRevision;
    }

    get invalidStepCount(): number {
        return this.pageId === null ? 0 : countInvalidSteps(this.page);
    }

    subscribe(listener: (event: PageDocumentEvent) => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    private emit(event: PageDocumentEvent): void {
        for (const listener of this.listeners) {
            listener(event);
        }
    }

    private emitChange(): void {
        this.emit({ type: "change" });
    }

    private activeKey(): string | null {
        if (this.pageProfile === "" || this.pageId === null) {
            return null;
        }
        return pageHistoryKey(this.pageProfile, this.pageId);
    }

    private isActive(profile: string, pageId: string): boolean {
        return this.pageProfile === profile && this.pageId === pageId;
    }

    private isRetired(profile: string, pageId: string): boolean {
        return (
            this.retiredProfiles.has(profile) ||
            this.retiredPages.has(pageHistoryKey(profile, pageId))
        );
    }

    private mtimeFor(profile: string, id: string): number | null {
        if (this.knownPagesProfile !== profile) {
            return null;
        }
        return this.knownPages.find((page) => page.id === id)?.mtimeMs ?? null;
    }

    private canUndo(): boolean {
        const key = this.activeKey();
        return key !== null && this.history.canUndo(key);
    }

    private canRedo(): boolean {
        const key = this.activeKey();
        return key !== null && this.history.canRedo(key);
    }

    private computeThumbnails(): PageThumbnails {
        const entries: Record<string, PageThumbnail> = {};
        for (const id of this.thumbIds) {
            const live =
                this.pageId === id && this.pageProfile === this.thumbProfile ? this.page : null;
            const page = live ?? this.previews.get(id);
            entries[id] = Object.freeze({
                id,
                cells: page === undefined ? EMPTY_CELLS : thumbnailCells(page),
            });
        }
        return Object.freeze(entries);
    }

    projection(): PageDocumentProjection {
        const page = this.pageId === null ? emptyPageConfig() : clonePageConfig(this.page);
        return Object.freeze({
            profile: this.pageProfile,
            pageId: this.pageId,
            page: freezePageConfig(page),
            mtimeMs: this.mtimeMs,
            dirty: this.dirty,
            saveState: this.saveStateValue,
            revision: this.revision,
            invalidStepCount: this.invalidStepCount,
            canUndo: this.canUndo(),
            canRedo: this.canRedo(),
            externalChange:
                this.externalChangeValue === null
                    ? null
                    : Object.freeze({ ...this.externalChangeValue }),
            thumbnails: this.computeThumbnails(),
        });
    }

    // -----------------------------------------------------------------------
    // Library metadata and thumbnails
    // -----------------------------------------------------------------------

    /**
     * Keep the document's page metadata and thumbnail projection in step with
     * the session's page list. Loads previews for the profile's pages once per
     * page-id set; later metadata-only refreshes keep the cached previews.
     */
    syncLibraryPages(profile: string, pages: readonly PageMeta[]): void {
        this.knownPagesProfile = profile;
        this.knownPages = pages.map((page) => ({ ...page }));
        const signature = `${profile}|${pages.map((page) => page.id).join(",")}`;
        if (signature === this.thumbSignature) {
            return;
        }
        this.thumbSignature = signature;
        this.thumbProfile = profile;
        this.thumbIds = pages.map((page) => page.id);
        this.loadPreviews(profile, pages);
        this.emitChange();
    }

    clearLibrary(): void {
        this.previewSeq++;
        this.previews.clear();
        this.previewVersions.clear();
        this.thumbIds = [];
        this.thumbProfile = "";
        this.thumbSignature = "";
        this.knownPagesProfile = "";
        this.knownPages = [];
        this.emitChange();
    }

    private storePreview(id: string, page: PageConfig): void {
        this.previews.set(id, clonePageConfig(page));
        this.previewVersions.set(id, (this.previewVersions.get(id) ?? 0) + 1);
    }

    private rememberPreview(): void {
        if (this.pageId !== null && this.thumbProfile === this.pageProfile) {
            this.storePreview(this.pageId, this.page);
        }
    }

    // -----------------------------------------------------------------------
    // Loading, clearing, delete and rename lifecycle
    // -----------------------------------------------------------------------

    async loadPage(
        profile: string,
        id: string,
        options: PageDocumentLoadOptions = {},
    ): Promise<PageDocumentLoadResult> {
        if (profile === "") {
            return { ok: false, error: null };
        }
        const seq = ++this.loadSeq;
        const key = pageHistoryKey(profile, id);
        if (this.retiredProfiles.has(profile) || this.retiredPages.has(key)) {
            return { ok: false, error: null };
        }
        const previousKey = this.activeKey();
        const reload = options.fromDisk === true;
        if (!reload) {
            const deferred = this.deferredPages.get(key);
            if (deferred !== undefined) {
                if (seq !== this.loadSeq) {
                    return { ok: false, error: null, stale: true };
                }
                this.clearAutosaveTimer();
                this.documentGeneration++;
                this.saveAgain = false;
                if (previousKey !== null && previousKey !== key) {
                    this.history.breakCoalescing(previousKey);
                }
                this.deferredPages.delete(key);
                this.pageNameEdit = null;
                this.pageProfile = profile;
                this.pageId = id;
                this.page = clonePageConfig(deferred);
                this.mtimeMs = options.mtimeMs ?? this.mtimeFor(profile, id);
                this.revision++;
                this.savedRevision = this.revision - 1;
                this.saveStateValue = "blocked";
                this.externalChangeValue = null;
                this.history.breakCoalescing(key);
                this.rememberPreview();
                this.emitChange();
                return { ok: true };
            }
        }

        const fail = (error: string | null, stale = false): PageDocumentLoadResult => {
            if (reload) {
                this.restoreReloadFailure(previousKey);
            }
            return stale ? { ok: false, error, stale: true } : { ok: false, error };
        };

        const result = await this.storage.loadPage(profile, id).catch(() => null);
        if (seq !== this.loadSeq) {
            return fail(null, true);
        }
        if (result === null) {
            return fail("Could not load the page.");
        }
        if (!result.ok) {
            return fail(result.error);
        }
        const cloned = cloneAndValidatePage(result.data);
        if (!cloned.ok) {
            return fail(cloned.error);
        }
        // Reloading from disk deliberately discards the open working copy only
        // once a valid replacement is in hand: stop its timer, drop any queued
        // reload and make an in-flight write stale.
        if (reload) {
            this.deferredPages.delete(key);
        }
        this.clearAutosaveTimer();
        this.documentGeneration++;
        this.saveAgain = false;
        if (previousKey !== null && previousKey !== key) {
            this.history.breakCoalescing(previousKey);
        }
        this.pageNameEdit = null;
        this.pageProfile = profile;
        this.pageId = id;
        this.page = cloned.page;
        this.mtimeMs = options.mtimeMs ?? this.mtimeFor(profile, id);
        this.revision++;
        this.savedRevision = this.revision;
        this.saveStateValue = "saved";
        this.externalChangeValue = null;
        if (reload) {
            this.history.clear(key);
        }
        this.history.breakCoalescing(key);
        this.rememberPreview();
        this.emitChange();
        return { ok: true };
    }

    /** Drop the open page document, leaving histories and deferred pages intact. */
    clearDocument(): void {
        this.breakCoalescing();
        this.pageNameEdit = null;
        this.clearAutosaveTimer();
        this.documentGeneration++;
        this.saveAgain = false;
        this.loadSeq++;
        this.pageProfile = "";
        this.pageId = null;
        this.page = emptyPageConfig();
        this.mtimeMs = null;
        this.revision++;
        this.savedRevision = this.revision;
        this.saveStateValue = "saved";
        this.externalChangeValue = null;
        this.emitChange();
    }

    clearDeferredProfile(profile: string): void {
        const prefix = `${profile}/`;
        for (const key of [...this.deferredPages.keys()]) {
            if (key.startsWith(prefix)) {
                this.deferredPages.delete(key);
            }
        }
    }

    /** Drop a page's history, deferred copy and thumbnail after its delete. */
    retirePage(profile: string, id: string): void {
        const key = pageHistoryKey(profile, id);
        this.history.clear(key);
        this.deferredPages.delete(key);
        this.retiredPages.add(key);
        if (this.thumbProfile === profile) {
            this.previews.delete(id);
        }
        if (this.isActive(profile, id)) {
            this.clearAutosaveTimer();
            this.pageNameEdit = null;
            this.documentGeneration++;
            this.saveAgain = false;
        }
        this.emitChange();
    }

    /** Drop a profile's document memory and prevent queued writes reviving it. */
    retireProfile(profile: string): void {
        this.retiredProfiles.add(profile);
        this.history.clearProfile(profile);
        this.clearDeferredProfile(profile);
        const prefix = `${profile}/`;
        for (const key of [...this.retiredPages]) {
            if (key.startsWith(prefix)) {
                this.retiredPages.delete(key);
            }
        }
        if (this.pageProfile === profile) {
            this.clearAutosaveTimer();
            this.pageNameEdit = null;
            this.documentGeneration++;
            this.saveAgain = false;
        }
        if (this.thumbProfile === profile || this.knownPagesProfile === profile) {
            this.previewSeq++;
            this.previews.clear();
            this.previewVersions.clear();
            this.thumbIds = [];
            this.thumbProfile = "";
            this.thumbSignature = "";
            this.knownPagesProfile = "";
            this.knownPages = [];
        }
        this.emitChange();
    }

    /** A profile that is present on disk again may be written to. */
    allowProfiles(profiles: readonly string[]): void {
        for (const name of profiles) {
            // Only a profile that was fully retired is re-allowed; an ordinary
            // refresh must not revive individually retired pages.
            if (!this.retiredProfiles.delete(name)) {
                continue;
            }
            const prefix = `${name}/`;
            for (const key of [...this.retiredPages]) {
                if (key.startsWith(prefix)) {
                    this.retiredPages.delete(key);
                }
            }
        }
    }

    renameProfile(oldProfile: string, newProfile: string): void {
        this.history.renameProfile(oldProfile, newProfile);
        if (this.pageNameEdit !== null && this.pageNameEdit.key.startsWith(`${oldProfile}/`)) {
            this.pageNameEdit.key = `${newProfile}/${this.pageNameEdit.key.slice(
                oldProfile.length + 1,
            )}`;
        }
        const oldPrefix = `${oldProfile}/`;
        const moved: Array<[string, string, PageConfig]> = [];
        for (const [key, page] of this.deferredPages) {
            if (key.startsWith(oldPrefix)) {
                moved.push([key, `${newProfile}/${key.slice(oldPrefix.length)}`, page]);
            }
        }
        for (const [oldKey] of moved) {
            this.deferredPages.delete(oldKey);
        }
        for (const [, newKey, page] of moved) {
            this.deferredPages.set(newKey, page);
        }
        const newPrefix = `${newProfile}/`;
        const movedRetired: string[] = [];
        for (const key of [...this.retiredPages]) {
            if (key.startsWith(oldPrefix)) {
                movedRetired.push(`${newPrefix}${key.slice(oldPrefix.length)}`);
                this.retiredPages.delete(key);
            } else if (key.startsWith(newPrefix)) {
                this.retiredPages.delete(key);
            }
        }
        for (const key of movedRetired) {
            this.retiredPages.add(key);
        }
        if (this.retiredProfiles.delete(oldProfile)) {
            this.retiredProfiles.add(newProfile);
        }
        if (this.pageProfile === oldProfile) {
            this.pageProfile = newProfile;
        }
        if (this.knownPagesProfile === oldProfile) {
            this.knownPagesProfile = newProfile;
        }
        if (this.thumbProfile === oldProfile) {
            this.thumbProfile = newProfile;
            this.thumbSignature = `${newProfile}|${this.thumbIds.join(",")}`;
            this.previewSeq++;
            this.loadPreviews(newProfile, this.knownPages);
        }
        this.emitChange();
    }

    private loadPreviews(profile: string, pages: readonly PageMeta[]): void {
        const seq = ++this.previewSeq;
        const startVersions = new Map(
            pages.map((page) => [page.id, this.previewVersions.get(page.id) ?? 0]),
        );
        const entries = new Map<string, PageConfig>();
        const liveId = this.pageProfile === profile && this.pageId !== null ? this.pageId : null;
        if (liveId !== null) {
            entries.set(liveId, clonePageConfig(this.page));
        }
        const loads = pages
            .filter((page) => page.id !== liveId)
            .map(async (page) => {
                const result = await this.storage.loadPage(profile, page.id).catch(() => null);
                if (seq !== this.previewSeq) {
                    return;
                }
                if (result?.ok) {
                    entries.set(page.id, result.data);
                }
            });
        void Promise.all(loads).then(() => {
            if (seq !== this.previewSeq) {
                return;
            }
            const next = new Map<string, PageConfig>();
            for (const [id, page] of entries) {
                next.set(id, page);
            }
            for (const page of pages) {
                const id = page.id;
                if ((this.previewVersions.get(id) ?? 0) !== startVersions.get(id)) {
                    const live =
                        this.pageId === id && this.pageProfile === profile
                            ? this.page
                            : this.previews.get(id);
                    if (live !== undefined) {
                        next.set(id, clonePageConfig(live));
                    }
                }
            }
            this.previews.clear();
            for (const [id, page] of next) {
                this.previews.set(id, page);
            }
            this.emitChange();
        });
    }

    /**
     * Clear a newly created or duplicated page's history and retirement flag
     * before it is opened, so a reused id starts with an empty undo stack.
     */
    prepareNewPage(profile: string, id: string): void {
        const key = pageHistoryKey(profile, id);
        this.retiredPages.delete(key);
        this.history.clear(key);
        this.deferredPages.delete(key);
    }

    async createEmptyPage(profile: string, id: string): Promise<PageDocumentCreateResult> {
        const result = await this.storage.savePage(profile, id, emptyPageConfig());
        if (!result.ok) {
            return { ok: false, error: result.error };
        }
        this.prepareNewPage(profile, id);
        return { ok: true };
    }

    // -----------------------------------------------------------------------
    // Write loop, flush, leave
    // -----------------------------------------------------------------------

    private clearAutosaveTimer(): void {
        if (this.autosaveTimer !== null) {
            this.timers.clearTimeout(this.autosaveTimer);
            this.autosaveTimer = null;
        }
    }

    /** A stale write must not leave the indicator stuck on "saving". */
    private settleStaleSave(): void {
        if (this.saveStateValue !== "saving") {
            return;
        }
        this.saveStateValue =
            this.invalidStepCount > 0 ? "blocked" : this.dirty ? "dirty" : "saved";
        this.emitChange();
    }

    /** A failed disk reload leaves the open working copy and its save loop intact. */
    private restoreReloadFailure(previousKey: string | null): void {
        if (previousKey === null || this.activeKey() !== previousKey) {
            return;
        }
        if (this.invalidStepCount > 0) {
            this.saveStateValue = "blocked";
            this.emitChange();
            return;
        }
        if (this.dirty) {
            if (this.activeSave !== null) {
                // The in-flight write still runs; let it finish and handle any
                // newer revision instead of forcing a redundant retry.
                this.saveStateValue = "dirty";
                this.emitChange();
            } else {
                this.scheduleAutosave();
            }
            return;
        }
        if (this.saveStateValue !== "saved") {
            this.saveStateValue = "saved";
            this.emitChange();
        }
    }

    private scheduleAutosave(): void {
        this.clearAutosaveTimer();
        if (this.pageId === null) {
            return;
        }
        if (this.invalidStepCount > 0) {
            this.saveStateValue = "blocked";
            this.emitChange();
            return;
        }
        this.saveStateValue = "dirty";
        this.emitChange();
        // An inline page-name burst is committed or cancelled as a whole; it
        // must not write a discarded intermediate name while the user types.
        if (this.pageNameEdit !== null) {
            return;
        }
        if (this.activeSave !== null) {
            this.saveAgain = true;
            return;
        }
        this.autosaveTimer = this.timers.setTimeout(() => {
            this.autosaveTimer = null;
            void this.saveNow();
        }, this.autosaveDelayMs);
    }

    private async writeActivePage(): Promise<boolean> {
        const profile = this.pageProfile;
        const id = this.pageId;
        if (profile === "" || id === null || this.isRetired(profile, id)) {
            return true;
        }
        if (this.invalidStepCount > 0) {
            this.saveStateValue = "blocked";
            this.emitChange();
            return false;
        }

        const revision = this.revision;
        const generation = this.documentGeneration;
        const page = serializePageConfig(clonePageConfig(this.page));
        this.saveStateValue = "saving";
        this.emitChange();
        const result = await this.storage.savePage(profile, id, page).catch(() => null);

        const stale = (): boolean =>
            generation !== this.documentGeneration ||
            !this.isActive(profile, id) ||
            this.isRetired(profile, id);
        if (stale()) {
            this.settleStaleSave();
            return false;
        }
        if (result === null || !result.ok) {
            const error = result === null ? "Could not save the page." : result.error;
            this.saveStateValue = "error";
            if (this.savedRevision === this.revision) {
                this.savedRevision = this.revision - 1;
            }
            this.emitChange();
            this.emit({ type: "save-error", error });
            return false;
        }

        this.savedRevision = revision;
        // Mark the local write known immediately so an external check during
        // the following listPages call cannot flag our own save.
        this.mtimeMs = this.now();
        if (revision === this.revision) {
            this.deferredPages.delete(pageHistoryKey(profile, id));
            if (this.thumbProfile === profile) {
                this.storePreview(id, page);
            }
        }

        const pagesResult = await this.storage.listPages(profile).catch(() => null);
        if (stale()) {
            this.settleStaleSave();
            return false;
        }
        if (pagesResult?.ok) {
            this.knownPagesProfile = profile;
            this.knownPages = pagesResult.data.map((item) => ({ ...item }));
            this.mtimeMs = pagesResult.data.find((item) => item.id === id)?.mtimeMs ?? this.now();
            this.emit({ type: "pages-listed", profile, pages: pagesResult.data });
        } else {
            this.mtimeMs = this.now();
        }

        if (revision === this.revision) {
            this.saveStateValue = "saved";
            this.clearAutosaveTimer();
        } else if (this.invalidStepCount > 0) {
            this.saveStateValue = "blocked";
        } else {
            this.saveStateValue = "dirty";
            if (this.autosaveTimer === null && !this.saveAgain) {
                this.scheduleAutosave();
            }
        }
        this.emitChange();
        return true;
    }

    async saveNow(): Promise<boolean> {
        if (this.activeSave !== null) {
            this.saveAgain = true;
            return this.activeSave;
        }
        const task = (async () => {
            let ok: boolean;
            do {
                this.saveAgain = false;
                ok = await this.writeActivePage();
            } while (ok && this.saveAgain);
            return ok;
        })();
        this.activeSave = task;
        try {
            return await task;
        } finally {
            if (this.activeSave === task) {
                this.activeSave = null;
            }
            if (this.saveAgain) {
                this.saveAgain = false;
                if (this.dirty && this.pageId !== null) {
                    void this.saveNow();
                }
            }
        }
    }

    /** Write a pending change immediately; the page-switch flush. */
    async flushPending(): Promise<boolean> {
        this.clearAutosaveTimer();
        if (this.activeSave !== null) {
            await this.activeSave;
        }
        if (!this.dirty) {
            return true;
        }
        return this.saveNow();
    }

    /**
     * Leave the current page. Invalid steps cannot be written, so their page
     * is kept in memory and restored when the user comes back; everything
     * else is flushed first.
     */
    async leaveCurrentPage(): Promise<PageLeaveResult> {
        if (!this.dirty) {
            return { ok: true, deferred: false };
        }
        if (this.invalidStepCount > 0) {
            const key = this.activeKey();
            if (key === null) {
                return { ok: false, deferred: false };
            }
            this.deferredPages.set(key, clonePageConfig(this.page));
            this.clearAutosaveTimer();
            this.documentGeneration++;
            this.saveAgain = false;
            this.savedRevision = this.revision;
            this.emitChange();
            return { ok: true, deferred: true };
        }
        return { ok: await this.flushPending(), deferred: false };
    }

    // -----------------------------------------------------------------------
    // External changes
    // -----------------------------------------------------------------------

    async checkExternalChange(): Promise<void> {
        // Wait for our own write first: its listPages result updates the known
        // mtime, so the app never flags itself as an external edit.
        while (this.activeSave !== null) {
            await this.activeSave;
        }
        if (this.pageProfile === "" || this.pageId === null) {
            return;
        }
        const profile = this.pageProfile;
        const id = this.pageId;
        const result = await this.storage.listPages(profile).catch(() => null);
        if (result === null || !result.ok) {
            return;
        }
        if (this.pageProfile !== profile || this.pageId !== id) {
            return;
        }
        this.knownPagesProfile = profile;
        this.knownPages = result.data.map((item) => ({ ...item }));
        this.emit({ type: "pages-listed", profile, pages: result.data });
        const meta = result.data.find((page) => page.id === id);
        if (meta?.mtimeMs !== undefined && this.mtimeMs !== null && meta.mtimeMs > this.mtimeMs) {
            this.externalChangeValue = { pageId: id, mtimeMs: meta.mtimeMs };
            this.emitChange();
        }
    }

    async reloadExternal(): Promise<PageDocumentLoadResult> {
        const change = this.externalChangeValue;
        if (change === null) {
            return { ok: true, reloaded: false };
        }
        let result: PageDocumentLoadResult = { ok: true, reloaded: false };
        if (change.pageId === this.pageId) {
            this.externalChangeValue = null;
            result = await this.loadPage(this.pageProfile, change.pageId, {
                fromDisk: true,
            });
        }
        this.externalChangeValue = null;
        this.emitChange();
        return { ...result, reloaded: result.ok };
    }

    keepLocal(): void {
        const change = this.externalChangeValue;
        const profile = this.pageProfile;
        const id = this.pageId;
        this.externalChangeValue = null;
        if (profile === "" || id === null) {
            this.emitChange();
            return;
        }
        const previousMtime = this.mtimeMs;
        if (change !== null) {
            this.mtimeMs = change.mtimeMs;
        }
        this.clearAutosaveTimer();
        this.revision++;
        this.emitChange();
        void this.saveNow().then((ok) => {
            if (!ok && this.isActive(profile, id)) {
                this.mtimeMs = previousMtime;
                if (change !== null) {
                    this.externalChangeValue = change;
                }
                this.emitChange();
            }
        });
    }

    // -----------------------------------------------------------------------
    // Content mutations (all through document history and one write loop)
    // -----------------------------------------------------------------------

    private commit(next: PageConfig, coalesce?: string): boolean {
        const cloned = cloneAndValidatePage(next);
        const key = this.activeKey();
        if (!cloned.ok || key === null) {
            return false;
        }
        this.history.record(
            key,
            this.page,
            coalesce === undefined ? { now: this.now() } : { coalesce, now: this.now() },
        );
        this.page = cloned.page;
        this.rememberPreview();
        this.revision++;
        this.scheduleAutosave();
        return true;
    }

    breakCoalescing(): void {
        const key = this.activeKey();
        if (key !== null) {
            this.history.breakCoalescing(key);
        }
    }

    /** Start one inline page-name edit burst; cancel restores this baseline. */
    beginPageNameEdit(): boolean {
        const key = this.activeKey();
        if (key === null) {
            return false;
        }
        if (this.pageNameEdit !== null) {
            this.endPageNameEdit();
        }
        this.clearAutosaveTimer();
        this.breakCoalescing();
        this.pageNameEdit = {
            key,
            page: clonePageConfig(this.page),
            revision: this.revision,
            savedRevision: this.savedRevision,
            history: this.history.snapshot(key),
        };
        return true;
    }

    /** Commit the inline burst: keep its undo entry and queue the save. */
    endPageNameEdit(): void {
        if (this.pageNameEdit === null) {
            return;
        }
        this.pageNameEdit = null;
        this.breakCoalescing();
        if (this.pageId !== null && this.dirty) {
            this.scheduleAutosave();
        }
    }

    /** Abort the inline burst: restore the baseline with no history/dirty trace. */
    cancelPageNameEdit(): boolean {
        const edit = this.pageNameEdit;
        if (edit === null) {
            return false;
        }
        this.pageNameEdit = null;
        const key = this.activeKey();
        if (key === null || key !== edit.key) {
            return false;
        }
        const wasDirty = edit.revision !== edit.savedRevision;
        this.clearAutosaveTimer();
        this.history.restore(key, edit.history);
        this.history.breakCoalescing(key);
        this.page = clonePageConfig(edit.page);
        this.revision++;
        if (!wasDirty) {
            this.savedRevision = this.revision;
            this.saveStateValue = "saved";
            this.rememberPreview();
            this.emitChange();
            return true;
        }
        this.savedRevision = edit.savedRevision;
        this.rememberPreview();
        this.emitChange();
        if (this.invalidStepCount > 0) {
            this.saveStateValue = "blocked";
            this.emitChange();
            return true;
        }
        this.saveStateValue = "dirty";
        this.scheduleAutosave();
        return true;
    }

    setPageName(value: string): boolean {
        if (this.pageId === null) {
            return false;
        }
        const normalized = normalizePageName(value);
        if (this.page.name === normalized) {
            return false;
        }
        const next = clonePageConfig(this.page);
        if (normalized === undefined) {
            delete next.name;
        } else {
            next.name = normalized;
        }
        return this.commit(next, "page:name");
    }

    setKeysLabel(keys: readonly string[], value: string, coalesce?: string): boolean {
        if (this.pageId === null) {
            return false;
        }
        const next = clonePageConfig(this.page);
        let changed = false;
        for (const key of keys) {
            const existing = next.buttons[key];
            if ((existing?.label ?? "") === value) {
                continue;
            }
            changed = true;
            if (value === "") {
                if (existing !== undefined) {
                    delete existing.label;
                }
            } else {
                const button = existing ?? emptyButtonConfig();
                button.label = value;
                next.buttons[key] = button;
            }
        }
        return changed ? this.commit(next, coalesce) : false;
    }

    setKeyLabel(key: string, value: string): boolean {
        if (this.pageId === null) {
            return false;
        }
        const existing = this.page.buttons[key];
        if ((existing?.label ?? "") === value) {
            return false;
        }
        const next = clonePageConfig(this.page);
        if (value === "") {
            if (existing !== undefined) {
                delete next.buttons[key]?.label;
            }
        } else {
            const button = next.buttons[key] ?? emptyButtonConfig();
            button.label = value;
            next.buttons[key] = button;
        }
        return this.commit(next, `key:${key}:label`);
    }

    setKeysBackground(keys: readonly string[], value: string, coalesce?: string): boolean {
        if (this.pageId === null) {
            return false;
        }
        const next = clonePageConfig(this.page);
        let changed = false;
        for (const key of keys) {
            const existing = next.buttons[key];
            if ((existing?.backgroundColor ?? "") === value) {
                continue;
            }
            changed = true;
            if (value === "") {
                if (existing !== undefined) {
                    delete existing.backgroundColor;
                }
            } else {
                const button = existing ?? emptyButtonConfig();
                button.backgroundColor = value;
                next.buttons[key] = button;
            }
        }
        return changed ? this.commit(next, coalesce) : false;
    }

    setKeysImage(keys: readonly string[], value: string): boolean {
        if (this.pageId === null) {
            return false;
        }
        const base = iconBaseName(value);
        const next = clonePageConfig(this.page);
        let changed = false;
        for (const key of keys) {
            const existing = next.buttons[key];
            if ((existing?.imageName ?? "") === base) {
                continue;
            }
            changed = true;
            if (base === "") {
                if (existing !== undefined) {
                    delete existing.imageName;
                }
            } else {
                const button = existing ?? emptyButtonConfig();
                button.imageName = base;
                next.buttons[key] = button;
            }
        }
        return changed ? this.commit(next) : false;
    }

    clearKeys(keys: readonly string[]): boolean {
        if (this.pageId === null) {
            return false;
        }
        const next = clearKeysOperation(this.page, keys);
        return next === null ? false : this.commit(next);
    }

    addAction(key: string, action: string, mode: "append" | "replace"): boolean {
        if (this.pageId === null) {
            return false;
        }
        const next = clonePageConfig(this.page);
        const button = next.buttons[key] ?? emptyButtonConfig();
        button.click = mode === "replace" ? [action] : [...button.click, action];
        next.buttons[key] = button;
        return this.commit(next);
    }

    updateAction(key: string, index: number, value: string): boolean {
        if (this.pageId === null) {
            return false;
        }
        const button = this.page.buttons[key];
        if (button === undefined || index < 0 || index >= button.click.length) {
            return false;
        }
        if (button.click[index] === value) {
            return false;
        }
        const next = clonePageConfig(this.page);
        const nextButton = next.buttons[key];
        if (nextButton === undefined) {
            return false;
        }
        const click = [...nextButton.click];
        click[index] = value;
        nextButton.click = click;
        return this.commit(next, `key:${key}:step:${index}`);
    }

    removeAction(key: string, index: number): boolean {
        if (this.pageId === null) {
            return false;
        }
        const button = this.page.buttons[key];
        if (button === undefined || index < 0 || index >= button.click.length) {
            return false;
        }
        const next = clonePageConfig(this.page);
        const nextButton = next.buttons[key];
        if (nextButton === undefined) {
            return false;
        }
        const click = [...nextButton.click];
        click.splice(index, 1);
        nextButton.click = click;
        return this.commit(next);
    }

    moveAction(key: string, from: number, to: number): boolean {
        if (this.pageId === null) {
            return false;
        }
        const button = this.page.buttons[key];
        if (
            button === undefined ||
            from < 0 ||
            from >= button.click.length ||
            to < 0 ||
            to >= button.click.length ||
            from === to
        ) {
            return false;
        }
        const next = clonePageConfig(this.page);
        const nextButton = next.buttons[key];
        if (nextButton === undefined) {
            return false;
        }
        const click = [...nextButton.click];
        const [moved] = click.splice(from, 1);
        click.splice(to, 0, moved!);
        nextButton.click = click;
        return this.commit(next);
    }

    undo(): boolean {
        const key = this.activeKey();
        if (key === null) {
            return false;
        }
        const previous = this.history.undo(key, this.page);
        if (previous === null) {
            return false;
        }
        this.page = previous;
        this.rememberPreview();
        this.revision++;
        this.scheduleAutosave();
        return true;
    }

    redo(): boolean {
        const key = this.activeKey();
        if (key === null) {
            return false;
        }
        const next = this.history.redo(key, this.page);
        if (next === null) {
            return false;
        }
        this.page = next;
        this.rememberPreview();
        this.revision++;
        this.scheduleAutosave();
        return true;
    }

    cutKeys(keys: readonly string[]): KeyClipboard | null {
        if (this.pageId === null) {
            return null;
        }
        const result = cutKeysOperation(this.page, keys);
        if (result === null) {
            return null;
        }
        if (!this.commit(result.page)) {
            return null;
        }
        return result.clipboard;
    }

    moveKeys(keys: readonly string[], direction: MoveDirection): string[] | null {
        if (this.pageId === null) {
            return null;
        }
        const sources = [...new Set(keys)].filter((key) => isKeyOccupied(this.page, key));
        if (sources.length === 0) {
            return null;
        }
        const placed: string[] = [];
        for (const key of sources) {
            const target = moveKeyTarget(key, direction);
            if (target === null) {
                return null;
            }
            placed.push(target);
        }
        const next = moveKeysOperation(this.page, sources, direction);
        if (next === null) {
            return null;
        }
        if (!this.commit(next)) {
            return null;
        }
        return placed.sort((a, b) => Number(a) - Number(b));
    }

    copyKeys(keys: readonly string[]): KeyClipboard | null {
        if (this.pageId === null) {
            return null;
        }
        return copyKeys(this.page, keys);
    }

    pasteClipboard(clipboard: KeyClipboard, anchor: string, overwrite = false): boolean {
        if (this.pageId === null) {
            return false;
        }
        const next = pasteKeys(this.page, clipboard, anchor, { overwrite });
        return next === null ? false : this.commit(next);
    }

    duplicateKeys(keys: readonly string[]): { placed: string[]; skipped: string[] } | null {
        if (this.pageId === null) {
            return null;
        }
        const result = duplicateKeys(this.page, keys);
        if (result === null) {
            return null;
        }
        if (!this.commit(result.page)) {
            return null;
        }
        return { placed: result.placed, skipped: result.skipped };
    }

    moveKey(from: string, to: string, swap = false): boolean {
        if (this.pageId === null) {
            return false;
        }
        const next = moveKeyOperation(this.page, from, to, { swap });
        return next === null ? false : this.commit(next);
    }

    assignIcon(key: string, value: string): boolean {
        if (this.pageId === null) {
            return false;
        }
        const next = assignIconToKey(this.page, key, value);
        return next === null ? false : this.commit(next);
    }

    /** Keys a paste would replace for an anchor; used by the session projection. */
    pasteConflicts(clipboard: KeyClipboard, anchor: string): string[] {
        if (this.pageId === null) {
            return [];
        }
        return pasteTargets(clipboard, anchor)
            .filter((target) => isKeyOccupied(this.page, target.key))
            .map((target) => target.key);
    }
}
