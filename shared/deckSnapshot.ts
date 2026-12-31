// ---------------------------------------------------------------------------
// One deck snapshot owns what the app knows about the deck.
//
// The main process builds a `DeckSnapshot` from one live deck read (or the last
// good read when offline) and one library scan. The renderer holds the result
// in one ref; inventory rows, info and the sync plan are derived from it.
// ---------------------------------------------------------------------------

import type { DeviceImageEntry, DeviceProfileEntry } from "./protocol";
import { isValidPageId, pageIdFromFilename } from "./protocol";
import { resolveEntityName } from "./names";
import { iconIdentity, profileIdentity } from "./identity";
import type { ActiveState, DeviceInfo } from "./ipc";
import type { DiffPlan } from "./sync";
import type {
    DeckInventory,
    DeviceIconSummary,
    DeviceProfileSummary,
    InventoryRow,
    LocalInventory,
} from "./inventory";
import type { Crc32 } from "./types";

export type {
    DeckInventory,
    DeviceIconSummary,
    DeviceProfileSummary,
    InventoryRow,
    LocalIconSummary,
    LocalInventory,
    LocalPageSummary,
    LocalProfileSummary,
} from "./inventory";

/** A local page that could not be read or validated; the plan fails closed. */
export interface LibraryPageError {
    profile: string;
    id: string;
    message: string;
}

/** A local icon that could not be hashed; its row stays with an unknown hash. */
export interface LibraryIconError {
    name: string;
    message: string;
}

/**
 * The one walk over the local library. It carries the hashes and references
 * the planner needs, so nothing hashes a page or an icon a second time.
 */
export interface LibraryScan {
    inventory: LocalInventory;
    readonly referencedIcons: readonly string[];
    /** `handle:command` bodies every local CMD step runs. */
    readonly pluginCommands: readonly string[];
    readonly pageErrors: readonly LibraryPageError[];
    readonly iconErrors: readonly LibraryIconError[];
}

export interface DeckSnapshot {
    info: DeviceInfo | null;
    /**
     * Profile and page the deck is displaying, or `null` when unknown, failed,
     * malformed or offline. Tolerant data: never part of the plan.
     */
    active?: ActiveState | null;
    /** Normalized deck inventory from the same read. */
    device: DeckInventory;
    /** Library inventory from the one scan. */
    library: LocalInventory;
    /** Joined inventory rows; present even when the plan failed. */
    inventory: InventoryRow[];
    /** The plan from the same read and scan; `null` when not safely computable. */
    plan: DiffPlan | null;
    /** Why the plan is `null`; `null` when the plan was built. */
    planError: string | null;
    /**
     * Opaque handle to the main-side execution bundle built with this plan.
     * `null` when there is no plan to execute.
     */
    planId: string | null;
}

export interface DeckNormalizationWarning {
    kind: "profile" | "page" | "icon";
    message: string;
}

export interface DeckNormalizationResult {
    inventory: DeckInventory;
    warnings: DeckNormalizationWarning[];
}

function normalizeHash(value: unknown): Crc32 | null {
    return typeof value === "number" && Number.isFinite(value) ? value >>> 0 : null;
}

function normalizePageId(entry: unknown): string | null {
    if (typeof entry !== "object" || entry === null) {
        return null;
    }
    const page = entry as { id?: unknown; filename?: unknown };
    if (page.id !== undefined && page.id !== null && String(page.id) !== "") {
        const id = String(page.id);
        return isValidPageId(id) ? id : null;
    }
    const filename = typeof page.filename === "string" ? page.filename : "";
    return pageIdFromFilename(filename);
}

/**
 * Normalize the raw deck lists once at the snapshot boundary.
 *
 * Invalid entries are discarded one by one and reported as warnings: a bad
 * page or icon never discards its profile or the other entries. Names are
 * never rewritten or sanitized to another identity.
 */
export function normalizeDeckInventory(
    rawProfiles: readonly DeviceProfileEntry[],
    rawImages: readonly DeviceImageEntry[],
): DeckNormalizationResult {
    const profiles: DeviceProfileSummary[] = [];
    const icons: DeviceIconSummary[] = [];
    const warnings: DeckNormalizationWarning[] = [];

    for (const rawProfile of rawProfiles as readonly unknown[]) {
        if (typeof rawProfile !== "object" || rawProfile === null) {
            warnings.push({ kind: "profile", message: "discarded a deck profile with no entry" });
            continue;
        }
        const profile = rawProfile as { name?: unknown; pages?: unknown };
        const name = typeof profile.name === "string" ? profile.name : "";
        if (!resolveEntityName(name, "existing").ok || !profileIdentity(name).ok) {
            warnings.push({
                kind: "profile",
                message: `discarded invalid deck profile "${String(profile.name)}"`,
            });
            continue;
        }

        const pages: DeviceProfileSummary["pages"] = [];
        const rawPages = Array.isArray(profile.pages) ? profile.pages : [];
        for (const rawPage of rawPages as readonly unknown[]) {
            const id = normalizePageId(rawPage);
            if (id === null) {
                warnings.push({
                    kind: "page",
                    message: `discarded invalid page of deck profile "${name}"`,
                });
                continue;
            }
            const page = rawPage as { hash?: unknown };
            pages.push({ id, hash: normalizeHash(page.hash) });
        }
        profiles.push({ name, pages });
    }

    for (const rawImage of rawImages as readonly unknown[]) {
        if (typeof rawImage !== "object" || rawImage === null) {
            warnings.push({ kind: "icon", message: "discarded a deck icon with no entry" });
            continue;
        }
        const image = rawImage as { filename?: unknown; hash?: unknown };
        const filename = typeof image.filename === "string" ? image.filename : "";
        // Identity only strips the `.png` suffix. It never trims whitespace:
        // a name that would change under trimming is discarded, not rewritten.
        const name = filename.replace(/\.png$/i, "");
        if (
            name === "" ||
            name !== name.trim() ||
            !resolveEntityName(name, "existing").ok ||
            !iconIdentity(name).ok
        ) {
            warnings.push({
                kind: "icon",
                message: `discarded invalid deck icon "${String(image.filename)}"`,
            });
            continue;
        }
        icons.push({ name, hash: normalizeHash(image.hash) });
    }

    return { inventory: { profiles, icons }, warnings };
}
