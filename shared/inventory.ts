// ---------------------------------------------------------------------------
// Pure inventory builder for the Device view.
//
// Joins the normalized deck inventory with the local library inventory by
// CRC32, producing one row per profile, page and icon so the view can mark it
// in sync, local only, device only or changed. Shared by the main process
// (which builds the snapshot) and the renderer.
// ---------------------------------------------------------------------------

import { pageLabel } from "./pages";
import type { Crc32 } from "./types";

export type InventoryKind = "profile" | "page" | "icon";

export type InventoryState = "in-sync" | "local-only" | "device-only" | "out-of-sync";

export interface InventoryRow {
    /** Stable unique key for list rendering. */
    key: string;
    kind: InventoryKind;
    /** Display name: profile name, page label or icon base name. */
    name: string;
    profile?: string;
    pageId?: string;
    state: InventoryState;
    /** CRC32 of the local copy, decimal string; `null` when absent. */
    localHash: string | null;
    /** CRC32 reported by the device, decimal string; `null` when absent. */
    deviceHash: string | null;
}

export interface LocalPageSummary {
    id: string;
    /** Optional display name from the page's canonical artifact. */
    name?: string;
    mtimeMs?: number;
    /** Absent when the page is unreadable or invalid. */
    hash?: Crc32;
}

export interface LocalProfileSummary {
    name: string;
    pages: LocalPageSummary[];
}

export interface LocalIconSummary {
    name: string;
    /** `null` when the file could not be hashed. */
    hash: Crc32 | null;
}

export interface LocalInventory {
    profiles: LocalProfileSummary[];
    icons: LocalIconSummary[];
}

export interface DeviceProfileSummary {
    name: string;
    pages: Array<{ id: string; hash: Crc32 | null }>;
}

export interface DeviceIconSummary {
    /** Icon base name without the `.png` extension. */
    name: string;
    hash: Crc32 | null;
}

export interface DeckInventory {
    profiles: DeviceProfileSummary[];
    icons: DeviceIconSummary[];
}

export interface InventorySummary {
    inSync: number;
    localOnly: number;
    deviceOnly: number;
    outOfSync: number;
    total: number;
}

/** Stable list key for a page row; also names an in-flight page delete. */
export function pageInventoryKey(profile: string, id: string): string {
    return `page:${profile}:${id}`;
}

/** Stable list key for an icon row; also names an in-flight icon delete. */
export function iconInventoryKey(name: string): string {
    return `icon:${name}`;
}

function compareIds(a: string, b: string): number {
    return Number(a) - Number(b);
}

function hashString(value: Crc32 | undefined | null): string | null {
    return value === undefined || value === null || !Number.isFinite(value)
        ? null
        : String(value >>> 0);
}

function sameHash(local: string | null, device: string | null): boolean {
    return local !== null && device !== null && local === device;
}

function stateFor(local: string | null, device: string | null): InventoryState {
    if (local !== null && device !== null) {
        return sameHash(local, device) ? "in-sync" : "out-of-sync";
    }
    return local !== null ? "local-only" : "device-only";
}

function row(
    input: Omit<InventoryRow, "state" | "localHash" | "deviceHash"> & {
        localHash?: Crc32 | null;
        deviceHash?: Crc32 | null;
    },
): InventoryRow {
    const localHash = hashString(input.localHash);
    const deviceHash = hashString(input.deviceHash);
    return {
        key: input.key,
        kind: input.kind,
        name: input.name,
        profile: input.profile,
        pageId: input.pageId,
        localHash,
        deviceHash,
        state: stateFor(localHash, deviceHash),
    };
}

/**
 * Build the inventory rows. Profiles come first, then their pages, then the
 * icon library, each group sorted for a stable render.
 */
export function buildInventory(local: LocalInventory, device: DeckInventory): InventoryRow[] {
    const rows: InventoryRow[] = [];
    const localProfiles = new Map(local.profiles.map((profile) => [profile.name, profile]));
    const deviceProfiles = new Map(device.profiles.map((profile) => [profile.name, profile]));
    const profileNames = [...new Set([...localProfiles.keys(), ...deviceProfiles.keys()])].sort(
        (a, b) => a.localeCompare(b),
    );

    for (const name of profileNames) {
        const localProfile = localProfiles.get(name);
        const deviceProfile = deviceProfiles.get(name);
        rows.push({
            key: `profile:${name}`,
            kind: "profile",
            name,
            state:
                localProfile !== undefined && deviceProfile !== undefined
                    ? "in-sync"
                    : localProfile !== undefined
                      ? "local-only"
                      : "device-only",
            localHash: null,
            deviceHash: null,
        });

        const localPages = new Map(
            (localProfile?.pages ?? []).map((page) => [page.id, page] as const),
        );
        const devicePages = new Map(
            (deviceProfile?.pages ?? []).map((page) => [page.id, page.hash]),
        );
        const pageIds = [...new Set([...localPages.keys(), ...devicePages.keys()])].sort(
            compareIds,
        );
        for (const id of pageIds) {
            const localPage = localPages.get(id);
            rows.push(
                row({
                    key: pageInventoryKey(name, id),
                    kind: "page",
                    name: pageLabel(id, localPage?.name),
                    profile: name,
                    pageId: id,
                    localHash: localPage?.hash,
                    deviceHash: devicePages.get(id),
                }),
            );
        }
    }

    const localIcons = new Map(local.icons.map((icon) => [icon.name, icon.hash]));
    const deviceIcons = new Map(device.icons.map((icon) => [icon.name, icon.hash]));
    const iconNames = [...new Set([...localIcons.keys(), ...deviceIcons.keys()])].sort((a, b) =>
        a.localeCompare(b),
    );
    for (const name of iconNames) {
        rows.push(
            row({
                key: iconInventoryKey(name),
                kind: "icon",
                name,
                localHash: localIcons.get(name) ?? null,
                deviceHash: deviceIcons.get(name) ?? null,
            }),
        );
    }

    return rows;
}

export function summarizeInventory(rows: readonly InventoryRow[]): InventorySummary {
    const summary: InventorySummary = {
        inSync: 0,
        localOnly: 0,
        deviceOnly: 0,
        outOfSync: 0,
        total: rows.length,
    };
    for (const item of rows) {
        if (item.state === "in-sync") {
            summary.inSync++;
        } else if (item.state === "local-only") {
            summary.localOnly++;
        } else if (item.state === "device-only") {
            summary.deviceOnly++;
        } else {
            summary.outOfSync++;
        }
    }
    return summary;
}
