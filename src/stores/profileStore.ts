import { computed, ref } from "vue";
import { defineStore } from "pinia";
import { storageClient } from "@/ipc/client";
import { useAppStore } from "@/stores/appStore";
import {
    AUTOSAVE_DELAY_MS,
    PageDocument,
    type PageDocumentProjection,
} from "@/editor/pageDocument";
import type { EditorProjection, KeyView, SessionProjection } from "@/editor/projections";
import { nextPageId } from "@/editor/pageIds";
import { isKeyOccupied } from "@/editor/pageOperations";
import type { KeyClipboard, MoveDirection } from "@/editor/pageOperations";
import {
    DUPLICATE_PAGE_BLOCKED_MESSAGE,
    MOVE_SELECTION_BLOCKED_MESSAGE,
    duplicatedPageMessage,
} from "@/editor/editorDialogs";
import { BOARD_SIZE, isValidBoardIndex } from "@shared/schema";
import type { PageConfig, PageMeta, ProfileMeta } from "@shared/types";

function pasteAnchor(page: Readonly<PageConfig>, selected: readonly string[]): string | null {
    const sorted = [...selected].sort((a, b) => Number(a) - Number(b));
    if (sorted[0] !== undefined) {
        return sorted[0];
    }
    for (let index = 0; index < BOARD_SIZE; index++) {
        const key = String(index);
        if (!isKeyOccupied(page, key)) {
            return key;
        }
    }
    return null;
}

/**
 * Editor session: active profile and page, library listings, selection,
 * clipboard and toast policy. Page content, history, the write loop, external
 * changes and thumbnails belong to PageDocument; this store delegates to it
 * and exposes readonly projections plus the documented intents.
 */
export const useProfileStore = defineStore("profile", () => {
    const profiles = ref<ProfileMeta[]>([]);
    const activeProfile = ref("");
    const pages = ref<PageMeta[]>([]);
    const currentPageId = ref<string | null>(null);
    const selectedKeys = ref<string[]>([]);
    const clipboard = ref<KeyClipboard | null>(null);
    const initializing = ref(true);
    const pageLoading = ref(false);
    const loadError = ref<string | null>(null);
    const documentVersion = ref(0);

    const document = new PageDocument({
        storage: storageClient,
        autosaveDelayMs: AUTOSAVE_DELAY_MS,
    });

    let pagesRequestSeq = 0;
    let pageLoadSeq = 0;

    document.subscribe((event) => {
        if (event.type === "change") {
            currentPageId.value = document.activePageId;
            documentVersion.value++;
            return;
        }
        if (event.type === "save-error") {
            useAppStore().pushToast("error", event.error, {
                action: { label: "Try again", run: () => void saveNow() },
            });
            return;
        }
        if (activeProfile.value === event.profile) {
            pages.value = event.pages.map((page) => ({ ...page }));
            document.syncLibraryPages(event.profile, event.pages);
        }
    });

    const defaultProfile = computed(
        () => profiles.value.find((item) => item.isDefault)?.name ?? null,
    );
    const hasProfile = computed(() => activeProfile.value !== "");
    const hasPage = computed(() => currentPageId.value !== null);

    const documentProjection = computed<PageDocumentProjection>(() => {
        void documentVersion.value;
        return document.projection();
    });

    const session = computed<SessionProjection>(() =>
        Object.freeze({
            profiles: Object.freeze(profiles.value.map((item) => Object.freeze({ ...item }))),
            activeProfile: activeProfile.value,
            pages: Object.freeze(pages.value.map((item) => Object.freeze({ ...item }))),
            currentPageId: currentPageId.value,
            defaultProfile: defaultProfile.value,
            initializing: initializing.value,
            pageLoading: pageLoading.value,
            loadError: loadError.value,
            hasProfile: hasProfile.value,
            hasPage: hasPage.value,
        }),
    );

    const editor = computed<EditorProjection>(() => {
        const doc = documentProjection.value;
        const page = doc.page;
        const keys = selectedKeys.value;
        const selectedKey = keys.length === 1 ? keys[0]! : null;
        const selectedButton = selectedKey === null ? undefined : page.buttons[selectedKey];
        const canCopy = keys.some((key) => isKeyOccupied(page, key));
        const clip = clipboard.value;
        const canPaste = doc.pageId !== null && clip !== null && clip.cells.length > 0;
        const anchor = pasteAnchor(page, keys);
        const conflicts =
            doc.pageId !== null && clip !== null && anchor !== null
                ? document.pasteConflicts(clip, anchor)
                : [];
        const board: KeyView[] = Array.from({ length: BOARD_SIZE }, (_, index) => {
            const key = String(index);
            const button = page.buttons[key];
            return Object.freeze({
                index,
                key,
                button,
                occupied: isKeyOccupied(page, key),
                selected: keys.includes(key),
                multiSelected: keys.length > 1 && keys.includes(key),
            });
        });
        return Object.freeze({
            page,
            board: Object.freeze(board),
            selection: Object.freeze({
                keys: Object.freeze([...keys]),
                key: selectedKey,
                count: keys.length,
                isMulti: keys.length > 1,
                canCopy,
                canCut: canCopy,
                canClear: canCopy,
                canPaste,
                canDuplicate: canCopy,
                pasteConflicts: Object.freeze(conflicts),
            }),
            selected: Object.freeze({
                key: selectedKey,
                button: selectedButton,
                steps: Object.freeze([...(selectedButton?.click ?? [])]),
            }),
            history: Object.freeze({
                canUndo: doc.canUndo,
                canRedo: doc.canRedo,
            }),
            save: Object.freeze({
                state: doc.saveState,
                dirty: doc.dirty,
                invalidStepCount: doc.invalidStepCount,
                externalChange: doc.externalChange,
            }),
            thumbnails: doc.thumbnails,
        });
    });

    // -----------------------------------------------------------------------
    // Session/load helpers (not public intents)
    // -----------------------------------------------------------------------

    function clearDocument(): void {
        document.breakCoalescing();
        document.clearDocument();
        document.clearLibrary();
        pagesRequestSeq++;
        pageLoadSeq++;
        pageLoading.value = false;
        pages.value = [];
        selectedKeys.value = [];
        currentPageId.value = null;
    }

    function resetDocument(): void {
        if (activeProfile.value !== "") {
            document.clearDeferredProfile(activeProfile.value);
        }
        clearDocument();
        activeProfile.value = "";
    }

    async function refreshProfiles(options: { initial?: boolean } = {}): Promise<boolean> {
        const result = await storageClient.listProfiles();
        if (!result.ok) {
            if (options.initial === true) {
                loadError.value = result.error;
            } else {
                useAppStore().pushToast("error", result.error, {
                    action: { label: "Try again", run: () => void refreshProfiles() },
                });
            }
            return false;
        }
        loadError.value = null;
        profiles.value = result.data;
        document.allowProfiles(result.data.map((item) => item.name));
        if (
            activeProfile.value !== "" &&
            !result.data.some((profile) => profile.name === activeProfile.value)
        ) {
            const missing = activeProfile.value;
            resetDocument();
            document.retireProfile(missing);
            pages.value = [];
        }
        return true;
    }

    async function refreshPages(profile: string | null = activeProfile.value): Promise<void> {
        const requestSeq = ++pagesRequestSeq;
        if (profile === null || profile === "") {
            if (requestSeq === pagesRequestSeq) {
                pages.value = [];
                document.syncLibraryPages("", []);
            }
            return;
        }
        const result = await storageClient.listPages(profile);
        if (requestSeq !== pagesRequestSeq) {
            return;
        }
        if (!result.ok) {
            useAppStore().pushToast("error", result.error);
            return;
        }
        pages.value = result.data;
        document.syncLibraryPages(profile, result.data);
    }

    async function loadPageIntoDocument(
        profile: string,
        id: string,
        options: { fromDisk?: boolean; mtimeMs?: number | null } = {},
    ): Promise<boolean> {
        const seq = ++pageLoadSeq;
        pageLoading.value = true;
        let result;
        try {
            result = await document.loadPage(profile, id, options);
        } finally {
            if (seq === pageLoadSeq) {
                pageLoading.value = false;
            }
        }
        if (!result.ok) {
            if (result.error !== null) {
                useAppStore().pushToast("error", result.error);
            }
            return false;
        }
        selectedKeys.value = [];
        currentPageId.value = document.activePageId;
        return true;
    }

    async function leaveCurrentPage(): Promise<boolean> {
        const result = await document.leaveCurrentPage();
        if (!result.ok) {
            return false;
        }
        if (result.deferred) {
            useAppStore().pushToast(
                "warning",
                "Some action steps on that page need fixing. Its changes stay in the editor until you do.",
            );
        }
        return true;
    }

    // -----------------------------------------------------------------------
    // Session/library intents
    // -----------------------------------------------------------------------

    async function init(): Promise<void> {
        initializing.value = true;
        try {
            await refreshProfiles({ initial: true });
            if (profiles.value.length === 0) {
                return;
            }
            const target = defaultProfile.value ?? profiles.value[0]!.name;
            await selectProfile(target);
        } finally {
            initializing.value = false;
        }
    }

    async function selectProfile(profile: string): Promise<void> {
        if (profile === activeProfile.value) {
            return;
        }
        if (!(await leaveCurrentPage())) {
            return;
        }
        if (profile === activeProfile.value) {
            return;
        }
        clearDocument();
        activeProfile.value = profile;
        await refreshPages(profile);
        if (activeProfile.value !== profile) {
            return;
        }
        if (pages.value.length > 0) {
            const first = pages.value[0]!;
            await loadPageIntoDocument(profile, first.id, {
                mtimeMs: first.mtimeMs ?? null,
            });
        }
    }

    async function selectPage(id: string): Promise<void> {
        if (id === currentPageId.value) {
            return;
        }
        if (!(await leaveCurrentPage())) {
            return;
        }
        const meta = pages.value.find((page) => page.id === id);
        await loadPageIntoDocument(activeProfile.value, id, {
            mtimeMs: meta?.mtimeMs ?? null,
        });
    }

    async function createPage(): Promise<void> {
        if (activeProfile.value === "") {
            useAppStore().pushToast("warning", "Select a profile first");
            return;
        }
        if (!(await leaveCurrentPage())) {
            return;
        }
        const id = nextPageId(pages.value);
        if (id === null) {
            useAppStore().pushToast("error", "This profile already has 256 pages, the maximum.");
            return;
        }
        const result = await document.createEmptyPage(activeProfile.value, id);
        if (!result.ok) {
            useAppStore().pushToast("error", result.error);
            return;
        }
        await refreshPages();
        const meta = pages.value.find((page) => page.id === id);
        await loadPageIntoDocument(activeProfile.value, id, {
            mtimeMs: meta?.mtimeMs ?? null,
        });
    }

    async function duplicatePage(sourceId?: string): Promise<boolean> {
        const profileName = activeProfile.value;
        if (profileName === "") {
            useAppStore().pushToast("warning", "Select a profile first");
            return false;
        }
        const id = sourceId ?? currentPageId.value;
        if (id === null) {
            return false;
        }
        const flushed = await document.flushPending();
        if (!flushed) {
            useAppStore().pushToast("warning", DUPLICATE_PAGE_BLOCKED_MESSAGE);
            return false;
        }
        const sourceMeta = pages.value.find((page) => page.id === id);
        const sourceName =
            currentPageId.value === id ? documentProjection.value.page.name : sourceMeta?.name;
        const result = await storageClient.duplicatePage(profileName, id);
        if (!result.ok) {
            useAppStore().pushToast("error", result.error);
            return false;
        }
        const created = result.data;
        await refreshPages(profileName);
        if (activeProfile.value !== profileName) {
            return false;
        }
        const meta = pages.value.find((page) => page.id === created.id) ?? created;
        document.prepareNewPage(profileName, created.id);
        const opened = await loadPageIntoDocument(profileName, created.id, {
            fromDisk: true,
            mtimeMs: meta.mtimeMs ?? null,
        });
        if (!opened) {
            return false;
        }
        useAppStore().pushToast("success", duplicatedPageMessage(sourceName, id));
        return true;
    }

    async function applyPageDeleted(profileName: string, id: string): Promise<void> {
        const isCurrent = profileName === activeProfile.value && id === currentPageId.value;
        document.retirePage(profileName, id);
        if (activeProfile.value !== profileName) {
            return;
        }
        await refreshPages(profileName);
        if (!isCurrent || activeProfile.value !== profileName) {
            return;
        }
        const next = pages.value[0]?.id ?? null;
        if (next !== null) {
            const meta = pages.value[0];
            await loadPageIntoDocument(profileName, next, {
                fromDisk: true,
                mtimeMs: meta?.mtimeMs ?? null,
            });
        } else {
            clearDocument();
        }
    }

    async function createProfile(name: string): Promise<boolean> {
        const result = await storageClient.createProfile(name);
        if (!result.ok) {
            useAppStore().pushToast("error", result.error);
            return false;
        }
        const created = result.data.name;
        if (created !== name.trim()) {
            useAppStore().pushToast("info", `Profile name saved as "${created}"`);
        }
        document.allowProfiles([created]);
        const hadDefault = profiles.value.some((item) => item.isDefault);
        await refreshProfiles();
        if (!hadDefault) {
            await setDefaultProfile(created);
        }
        await selectProfile(created);
        return true;
    }

    async function renameProfile(oldName: string, newName: string): Promise<void> {
        const wasDefault = profiles.value.find((item) => item.name === oldName)?.isDefault === true;
        const result = await storageClient.renameProfile(oldName, newName);
        if (!result.ok) {
            useAppStore().pushToast("error", result.error);
            return;
        }
        const renamed = result.data.name;
        if (renamed !== newName.trim()) {
            useAppStore().pushToast("info", `Profile name saved as "${renamed}"`);
        }
        document.renameProfile(oldName, renamed);
        if (activeProfile.value === oldName) {
            activeProfile.value = renamed;
        }
        if (wasDefault) {
            await storageClient.setDefaultProfile(renamed);
        }
        await refreshProfiles();
    }

    async function setDefaultProfile(name: string): Promise<void> {
        const result = await storageClient.setDefaultProfile(name);
        if (!result.ok) {
            useAppStore().pushToast("error", result.error);
            return;
        }
        const refreshed = await refreshProfiles();
        if (refreshed) {
            useAppStore().pushToast("success", `Default profile set to "${name}"`);
        }
    }

    async function importProfile(): Promise<void> {
        const result = await storageClient.importProfile();
        if (!result.ok) {
            useAppStore().pushToast("error", result.error);
            return;
        }
        if (result.data === null) {
            return;
        }
        const imported = result.data.name;
        const hadDefault = profiles.value.some((item) => item.isDefault);
        let refreshed = await refreshProfiles();
        if (!hadDefault) {
            await storageClient.setDefaultProfile(imported);
            refreshed = (await refreshProfiles()) && refreshed;
        }
        await selectProfile(imported);
        if (refreshed) {
            useAppStore().pushToast("success", `Imported profile "${imported}"`);
        }
    }

    async function exportProfile(name: string): Promise<void> {
        const result = await storageClient.exportProfile(name);
        if (!result.ok) {
            useAppStore().pushToast("error", result.error);
            return;
        }
        if (result.data !== null) {
            useAppStore().pushToast("success", `Exported "${name}" to ${result.data.path}`);
        }
    }

    async function settleProfileWrites(name: string): Promise<void> {
        if (activeProfile.value !== name) {
            return;
        }
        await document.flushPending();
    }

    async function applyProfileDeleted(name: string): Promise<void> {
        const wasDefault = profiles.value.find((item) => item.name === name)?.isDefault === true;
        const activeWasDeleted = activeProfile.value === name;
        document.retireProfile(name);
        profiles.value = profiles.value.filter((item) => item.name !== name);
        if (activeWasDeleted) {
            resetDocument();
        }
        await refreshProfiles();
        if (wasDefault) {
            const fallback = profiles.value[0]?.name ?? null;
            await storageClient.setDefaultProfile(fallback);
            await refreshProfiles();
        }
        if (activeWasDeleted) {
            const target = defaultProfile.value ?? profiles.value[0]?.name ?? null;
            if (target !== null) {
                await selectProfile(target);
            }
        }
    }

    async function checkExternalChanges(): Promise<void> {
        await document.checkExternalChange();
    }

    async function reloadExternalPage(): Promise<void> {
        const result = await document.reloadExternal();
        if (!result.ok) {
            if (result.error !== null) {
                useAppStore().pushToast("error", result.error);
            }
            return;
        }
        if (result.reloaded === true) {
            selectedKeys.value = [];
        }
    }

    function keepLocalPage(): void {
        document.keepLocal();
    }

    async function flushPending(): Promise<boolean> {
        return document.flushPending();
    }

    async function saveNow(): Promise<boolean> {
        return document.saveNow();
    }

    // -----------------------------------------------------------------------
    // Selection intents
    // -----------------------------------------------------------------------

    function selectKey(index: string | null, extend = false): void {
        const previous = selectedKeys.value;
        if (index === null || !isValidBoardIndex(index)) {
            selectedKeys.value = [];
            document.breakCoalescing();
            return;
        }
        if (extend) {
            if (previous.includes(index)) {
                selectedKeys.value = previous.filter((key) => key !== index);
            } else {
                selectedKeys.value = [...previous, index];
            }
        } else {
            selectedKeys.value = [index];
        }
        if (
            selectedKeys.value.length !== previous.length ||
            selectedKeys.value.some((key, position) => key !== previous[position])
        ) {
            document.breakCoalescing();
        }
    }

    function addKeyToSelection(index: string): void {
        if (!isValidBoardIndex(index)) {
            return;
        }
        if (!selectedKeys.value.includes(index)) {
            selectedKeys.value = [...selectedKeys.value, index];
            document.breakCoalescing();
        }
    }

    function pruneSelection(): void {
        const kept = selectedKeys.value.filter((key) => isValidBoardIndex(key));
        if (kept.length !== selectedKeys.value.length) {
            selectedKeys.value = kept;
        }
    }

    // -----------------------------------------------------------------------
    // Editor intents
    // -----------------------------------------------------------------------

    function activeSelectedKey(): string | null {
        return selectedKeys.value.length === 1 ? selectedKeys.value[0]! : null;
    }

    function setLabel(value: string): void {
        const keys = selectedKeys.value;
        if (keys.length === 0) {
            return;
        }
        const coalesce =
            keys.length === 1
                ? `key:${keys[0]}:label`
                : `bulk:${[...keys].sort((a, b) => Number(a) - Number(b)).join(",")}:label`;
        document.setKeysLabel(keys, value, coalesce);
    }

    function setPageName(value: string): void {
        document.setPageName(value);
    }

    function beginPageNameEdit(): void {
        document.beginPageNameEdit();
    }

    function endPageNameEdit(): void {
        document.endPageNameEdit();
    }

    function cancelPageNameEdit(): void {
        document.cancelPageNameEdit();
    }

    function setBackgroundColor(value: string): void {
        const keys = selectedKeys.value;
        if (keys.length === 0) {
            return;
        }
        const coalesce =
            keys.length === 1
                ? `key:${keys[0]}:background`
                : `bulk:${[...keys].sort((a, b) => Number(a) - Number(b)).join(",")}:background`;
        document.setKeysBackground(keys, value, coalesce);
    }

    function setImageName(value: string): void {
        const keys = selectedKeys.value;
        if (keys.length === 0) {
            return;
        }
        document.setKeysImage(keys, value);
    }

    function clearKeys(): void {
        const keys = selectedKeys.value;
        if (keys.length === 0) {
            return;
        }
        document.clearKeys(keys);
    }

    function selectAllKeys(): void {
        const occupied = editor.value.board.filter((cell) => cell.occupied).map((cell) => cell.key);
        const previous = selectedKeys.value;
        if (
            occupied.length === previous.length &&
            occupied.every((key, index) => key === previous[index])
        ) {
            return;
        }
        selectedKeys.value = occupied;
        document.breakCoalescing();
    }

    function clearSelection(): void {
        if (selectedKeys.value.length === 0) {
            return;
        }
        selectedKeys.value = [];
        document.breakCoalescing();
    }

    function cutSelection(): boolean {
        if (selectedKeys.value.length === 0) {
            return false;
        }
        const cut = document.cutKeys(selectedKeys.value);
        if (cut === null) {
            return false;
        }
        clipboard.value = cut;
        return true;
    }

    function moveSelection(direction: MoveDirection): boolean {
        const keys = selectedKeys.value;
        if (keys.length === 0) {
            return false;
        }
        const hasOccupied = keys.some((key) => isKeyOccupied(editor.value.page, key));
        if (!hasOccupied) {
            return false;
        }
        const placed = document.moveKeys(keys, direction);
        if (placed === null) {
            useAppStore().pushToast("warning", MOVE_SELECTION_BLOCKED_MESSAGE);
            return false;
        }
        selectedKeys.value = placed;
        return true;
    }

    function addStep(action: string, mode: "append" | "replace"): void {
        const key = activeSelectedKey();
        if (key === null) {
            return;
        }
        document.addAction(key, action, mode);
    }

    function updateStep(index: number, value: string): void {
        const key = activeSelectedKey();
        if (key === null) {
            return;
        }
        document.updateAction(key, index, value);
    }

    function removeStep(index: number): void {
        const key = activeSelectedKey();
        if (key === null) {
            return;
        }
        document.removeAction(key, index);
    }

    function moveStep(from: number, to: number): void {
        const key = activeSelectedKey();
        if (key === null) {
            return;
        }
        document.moveAction(key, from, to);
    }

    function undo(): void {
        if (document.undo()) {
            pruneSelection();
        }
    }

    function redo(): void {
        if (document.redo()) {
            pruneSelection();
        }
    }

    function copySelection(): boolean {
        if (selectedKeys.value.length === 0) {
            return false;
        }
        const copy = document.copyKeys(selectedKeys.value);
        if (copy === null) {
            return false;
        }
        clipboard.value = copy;
        return true;
    }

    function pasteSelection(overwrite = false): boolean {
        if (currentPageId.value === null || clipboard.value === null) {
            return false;
        }
        const anchor = pasteAnchor(editor.value.page, selectedKeys.value);
        if (anchor === null) {
            return false;
        }
        return document.pasteClipboard(clipboard.value, anchor, overwrite);
    }

    function duplicateSelection(): boolean {
        if (currentPageId.value === null || selectedKeys.value.length === 0) {
            return false;
        }
        const result = document.duplicateKeys(selectedKeys.value);
        if (result === null) {
            if (editor.value.selection.canCopy) {
                useAppStore().pushToast("warning", "All keys on this page are in use.");
            }
            return false;
        }
        selectedKeys.value = result.placed;
        if (result.skipped.length > 0) {
            useAppStore().pushToast(
                "warning",
                `Copied ${result.placed.length} of ${result.placed.length + result.skipped.length} keys. There was no free key for the rest.`,
            );
        }
        return true;
    }

    function moveKey(from: string, to: string, swap = false): boolean {
        if (currentPageId.value === null) {
            return false;
        }
        if (!document.moveKey(from, to, swap)) {
            return false;
        }
        if (selectedKeys.value.includes(from)) {
            const moved = swap
                ? selectedKeys.value.map((key) => (key === from ? to : key === to ? from : key))
                : [...selectedKeys.value.filter((key) => key !== from), to];
            selectedKeys.value = [...new Set(moved)];
        }
        return true;
    }

    function assignIcon(key: string, imageName: string): boolean {
        if (currentPageId.value === null) {
            return false;
        }
        if (!document.assignIcon(key, imageName)) {
            return false;
        }
        selectedKeys.value = [key];
        return true;
    }

    const intents = {
        init,
        selectProfile,
        selectPage,
        createPage,
        duplicatePage,
        createProfile,
        renameProfile,
        setDefaultProfile,
        importProfile,
        exportProfile,
        applyPageDeleted,
        settleProfileWrites,
        applyProfileDeleted,
        checkExternalChanges,
        reloadExternalPage,
        keepLocalPage,
        flushPending,
        saveNow,
        selectKey,
        addKeyToSelection,
        setLabel,
        setPageName,
        beginPageNameEdit,
        endPageNameEdit,
        cancelPageNameEdit,
        setBackgroundColor,
        setImageName,
        clearKeys,
        selectAllKeys,
        clearSelection,
        cutSelection,
        moveSelection,
        addStep,
        updateStep,
        removeStep,
        moveStep,
        undo,
        redo,
        copySelection,
        pasteSelection,
        duplicateSelection,
        moveKey,
        assignIcon,
    };

    return { session, editor, intents };
});
