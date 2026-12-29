import type { PageMeta } from "@shared/types";

/** Stable history/document key for one page in one profile. */
export function pageHistoryKey(profile: string, pageId: string): string {
    return `${profile}/${pageId}`;
}

/** Next free page id (smallest 0..255 not present); `null` when full. */
export function nextPageId(pages: readonly PageMeta[]): string | null {
    const used = new Set(pages.map((page) => Number(page.id)));
    for (let id = 0; id <= 255; id++) {
        if (!used.has(id)) {
            return String(id);
        }
    }
    return null;
}
