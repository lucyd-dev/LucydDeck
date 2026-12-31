// Readonly projections exposed by the editor session store to views and tests.

import type { ButtonConfig, PageConfig, PageMeta, ProfileMeta } from "@shared/types";
import type { ExternalChange, PageThumbnails } from "./pageDocument";
import type { SaveState } from "./saveStatus";

export interface SessionProjection {
    profiles: readonly ProfileMeta[];
    activeProfile: string;
    pages: readonly PageMeta[];
    currentPageId: string | null;
    defaultProfile: string | null;
    initializing: boolean;
    pageLoading: boolean;
    loadError: string | null;
    hasProfile: boolean;
    hasPage: boolean;
}

export interface KeyView {
    index: number;
    key: string;
    button?: ButtonConfig;
    occupied: boolean;
    selected: boolean;
    multiSelected: boolean;
}

export interface EditorProjection {
    page: Readonly<PageConfig>;
    board: readonly KeyView[];
    selection: {
        keys: readonly string[];
        key: string | null;
        count: number;
        isMulti: boolean;
        canCopy: boolean;
        canCut: boolean;
        canClear: boolean;
        canPaste: boolean;
        canDuplicate: boolean;
        pasteConflicts: readonly string[];
    };
    selected: {
        key: string | null;
        button?: ButtonConfig;
        steps: readonly string[];
    };
    history: {
        canUndo: boolean;
        canRedo: boolean;
    };
    save: {
        state: SaveState;
        dirty: boolean;
        invalidStepCount: number;
        externalChange: ExternalChange | null;
    };
    thumbnails: PageThumbnails;
}
