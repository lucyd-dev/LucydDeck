// Display helpers and the page-name rule. Page ids stay 0..255 on disk and on
// the wire; the app shows names where set, otherwise the one-based "Page N"
// label so the first page is "Page 1" in every view.

import type { PageMeta } from "./types";

/** Protocol limit for the optional top-level page name, in Unicode codepoints. */
export const MAX_PAGE_NAME_LENGTH = 40;

// Control and line-separator characters become spaces; internal spaces stay.
const PAGE_NAME_UNSAFE = /[\p{Cc}\u2028\u2029]/gu;

/**
 * Normalize a page name to its one stored form:
 * - non-strings are ignored (undefined);
 * - control and line characters become spaces;
 * - outer whitespace is trimmed, internal whitespace is kept;
 * - at most 40 Unicode codepoints are kept;
 * - empty after trimming means no name (undefined).
 */
export function normalizePageName(value: unknown): string | undefined {
    if (typeof value !== "string") {
        return undefined;
    }
    const cleaned = value.replace(PAGE_NAME_UNSAFE, " ").trim();
    if (cleaned === "") {
        return undefined;
    }
    const trimmed = Array.from(cleaned).slice(0, MAX_PAGE_NAME_LENGTH).join("").trimEnd();
    return trimmed === "" ? undefined : trimmed;
}

/** Limit raw page-name input to 40 Unicode codepoints without trimming it. */
export function clipPageNameInput(value: string): string {
    return Array.from(value).slice(0, MAX_PAGE_NAME_LENGTH).join("");
}

/**
 * Human label for a page: its name when set, otherwise the one-based label
 * of its stable id (`"0"` -> `"Page 1"`).
 */
export function pageLabel(id: string | number, name?: string): string {
    const normalized = normalizePageName(name);
    if (normalized !== undefined) {
        return normalized;
    }
    const numeric = Number(id);
    return Number.isFinite(numeric) ? `Page ${numeric + 1}` : `Page ${String(id)}`;
}

/** Next free page id (smallest 0..255 not present); `null` when full. */
export function nextPageId(pages: readonly Pick<PageMeta, "id">[]): string | null {
    const used = new Set(pages.map((page) => Number(page.id)));
    for (let id = 0; id <= 255; id++) {
        if (!used.has(id)) {
            return String(id);
        }
    }
    return null;
}
