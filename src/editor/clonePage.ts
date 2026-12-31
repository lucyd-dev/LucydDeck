// Page clones and structural validation for the editor document.
//
// Loading and editing must not discard data the user still needs to see:
// action steps are validated by the save gate, not silently removed here.
// Structural problems (malformed buttons, out-of-range keys, wrong field
// types) are rejected; canonicalisation happens only at the write boundary.

import { isValidBoardIndex } from "@shared/schema";
import { normalizePageName } from "@shared/pages";
import type { ButtonConfig, PageConfig } from "@shared/types";

/** Deep-copy a page config. JSON works on Vue reactive proxies and the data is plain JSON. */
export function clonePageConfig(page: PageConfig): PageConfig {
    return JSON.parse(JSON.stringify(page)) as PageConfig;
}

export type ClonePageResult = { ok: true; page: PageConfig } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Clone a raw page config and check its structure. Invalid action strings are
 * kept in the copy so the editor can show them and block saving until fixed;
 * canonical serialization drops nothing behind the user's back.
 */
export function cloneAndValidatePage(value: unknown): ClonePageResult {
    if (!isRecord(value)) {
        return { ok: false, error: "Page config must be an object" };
    }
    const rawButtons = (value as { buttons?: unknown }).buttons;
    if (!isRecord(rawButtons)) {
        return { ok: false, error: "Page config must have a buttons object" };
    }

    const buttons: Record<string, ButtonConfig> = {};
    for (const [key, rawButton] of Object.entries(rawButtons)) {
        if (!isValidBoardIndex(key)) {
            return { ok: false, error: `Key "${key}" is out of range (expected 0..14)` };
        }
        if (!isRecord(rawButton)) {
            return { ok: false, error: `Key "${key}" must be an object` };
        }
        const rawClick = rawButton.click;
        if (rawClick !== undefined && !Array.isArray(rawClick)) {
            return { ok: false, error: `Key "${key}" click must be an array` };
        }
        const click: string[] = [];
        for (const step of (rawClick ?? []) as unknown[]) {
            if (typeof step !== "string") {
                return { ok: false, error: `Key "${key}" click must contain strings` };
            }
            click.push(step);
        }

        const button: ButtonConfig = { click };
        for (const field of ["imageName", "backgroundColor", "label"] as const) {
            const fieldValue = rawButton[field];
            if (fieldValue === undefined) {
                continue;
            }
            if (typeof fieldValue !== "string") {
                return { ok: false, error: `Key "${key}" has an invalid ${field}` };
            }
            button[field] = fieldValue;
        }
        buttons[key] = button;
    }
    const name = normalizePageName((value as { name?: unknown }).name);
    return name === undefined
        ? { ok: true, page: { buttons } }
        : { ok: true, page: { name, buttons } };
}
