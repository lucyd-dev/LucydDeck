import log from "electron-log/main";
import type { ActiveState, DeviceInfo } from "@shared/ipc";
import type { DeviceImageEntry, DeviceProfileEntry } from "@shared/protocol";
import { normalizeDeckInventory } from "@shared/deckSnapshot";
import type { DeckSnapshot } from "@shared/deckSnapshot";
import { buildInventory } from "@shared/inventory";
import type { DeckInventory } from "@shared/inventory";
import type { DiffPlan } from "@shared/sync";
import { SyncPlanError, planSync, skippedLegacyIcons } from "@shared/syncPlan";
import { DeviceLockError } from "./DeviceLock";
import type { DeviceLock } from "./DeviceLock";
import type { StorageService } from "./StorageService";
import { sourcesForLibrarySnapshot } from "./LibrarySnapshot";
import type { SyncSources } from "./LibrarySnapshot";

/** Minimal deck surface `DeckSnapshotService` reads. */
export interface SnapshotDeviceClient {
    getDeviceInfo(): Promise<DeviceInfo>;
    getActiveState(): Promise<ActiveState>;
    listProfiles(): Promise<DeviceProfileEntry[]>;
    listImages(): Promise<DeviceImageEntry[]>;
}

export interface DeckSnapshotServiceOptions {
    storage: Pick<StorageService, "scanLibrary">;
    device: SnapshotDeviceClient;
    isConnected: () => boolean;
    /** `handle:command` values the enabled plugins register. */
    pluginCommands?: () => readonly string[];
    lock?: DeviceLock;
}

interface LastDeckRead {
    info: DeviceInfo;
    inventory: DeckInventory;
}

/** One plan from a snapshot together with the source artifacts that built it. */
export interface DeckPlanBundle {
    planId: string;
    plan: DiffPlan;
    sources: SyncSources;
}

export const SyncPlanStaleErrorCodes = {
    Stale: "SYNC_PLAN_STALE",
} as const;

export const SYNC_PLAN_STALE_MESSAGE =
    "This sync plan is out of date. Refresh the deck and review it again.";

/** Refused because a newer snapshot replaced the plan the renderer showed. */
export class SyncPlanStaleError extends Error {
    readonly code = SyncPlanStaleErrorCodes.Stale;

    constructor(message: string = SYNC_PLAN_STALE_MESSAGE) {
        super(message);
        this.name = "SyncPlanStaleError";
    }
}

/**
 * Keep several recent connected plan bundles so overlapping refreshes that
 * complete out of order do not drop the plan the renderer currently shows.
 * A displayed plan older than this window is refused as stale.
 */
const MAX_RETAINED_PLANS = 4;

/**
 * Owns what the app knows about the deck. A connected request reads device
 * info and both lists exactly once plus one library scan; the plan and its
 * source artifacts are built from those same results. The last successful deck
 * read stays in process memory so an offline refresh can rebuild rows against
 * the fresh library without making the snapshot syncable. No persistent cache.
 */
export class DeckSnapshotService {
    private readonly options: DeckSnapshotServiceOptions;
    private lastDeckRead: LastDeckRead | null = null;
    private readonly plans = new Map<string, DeckPlanBundle>();
    private planSequence = 0;

    constructor(options: DeckSnapshotServiceOptions) {
        this.options = options;
    }

    /** Refuse while any operation owns the deck; never queue the request. */
    private assertIdle(): void {
        const { lock } = this.options;
        if (lock !== undefined && lock.busy) {
            throw new DeviceLockError(lock.current() ?? "write");
        }
    }

    /**
     * Resolve the execution bundle for a plan the renderer reviewed. A missing
     * or expired id means the library/deck moved on, so the plan must not run.
     */
    planFor(planId: string): DeckPlanBundle | null {
        return this.plans.get(planId) ?? null;
    }

    /** Drop a plan bundle after it ran successfully; a replay is stale. */
    completePlan(planId: string): void {
        this.plans.delete(planId);
    }

    private retainPlan(plan: DiffPlan, sources: SyncSources): string {
        const planId = `plan-${++this.planSequence}`;
        this.plans.set(planId, { planId, plan, sources });
        while (this.plans.size > MAX_RETAINED_PLANS) {
            const oldest = this.plans.keys().next().value;
            if (oldest === undefined) {
                break;
            }
            this.plans.delete(oldest);
        }
        return planId;
    }

    /**
     * Active state is additive deck status: a timeout, error, unsupported
     * command or malformed payload leaves it `null` and never fails the
     * snapshot, inventory or plan.
     */
    private async readActiveState(): Promise<ActiveState | null> {
        try {
            return (await this.options.device.getActiveState()) ?? null;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            log.warn(`[snapshot] active state unavailable: ${message}`);
            return null;
        }
    }

    async snapshot(): Promise<DeckSnapshot> {
        this.assertIdle();
        if (!this.options.isConnected()) {
            return this.offlineSnapshot();
        }
        const [info, profiles, images, active, scan] = await Promise.all([
            this.options.device.getDeviceInfo(),
            this.options.device.listProfiles(),
            this.options.device.listImages(),
            this.readActiveState(),
            Promise.resolve().then(() => this.options.storage.scanLibrary()),
        ]);
        // The lock can be taken while the reads are in flight. Re-check before
        // publishing or committing the read so a sync/update never shares the
        // snapshot and the last good read is not overwritten by a stale mix.
        this.assertIdle();

        const normalized = normalizeDeckInventory(profiles, images);
        for (const warning of normalized.warnings) {
            log.warn(`[snapshot] ${warning.message}`);
        }
        const inventory = buildInventory(scan.inventory, normalized.inventory);

        let plan: DiffPlan | null;
        let planError: string | null = null;
        let planId: string | null = null;
        try {
            plan = planSync(scan, normalized.inventory, {
                pluginCommands: this.options.pluginCommands?.() ?? [],
                removals: "include",
            });
            for (const rename of plan.profileRenames) {
                log.info(`[sync] profile rename detected: "${rename.from}" -> "${rename.to}"`);
            }
            if (plan.profileRenameFallback !== null) {
                log.warn(`[sync] ${plan.profileRenameFallback}`);
            }
            if (scan.inventory.profiles.length === 0 && normalized.inventory.profiles.length > 0) {
                log.info(
                    `[sync] the library has no profiles; leaving ${normalized.inventory.profiles.length} ` +
                        "deck profile(s) in place",
                );
            }
            for (const skipped of skippedLegacyIcons(scan, normalized.inventory)) {
                log.warn(
                    `[sync] icon "${skipped.name}" cannot be created on the deck: not an entity name` +
                        (skipped.sanitized === ""
                            ? ""
                            : ` (would sanitize to "${skipped.sanitized}"); rename the file to send it`) +
                        "; skipping",
                );
            }
            planId = this.retainPlan(plan, sourcesForLibrarySnapshot(scan));
        } catch (error) {
            if (!(error instanceof SyncPlanError)) {
                throw error;
            }
            plan = null;
            planError = error.message;
            this.plans.clear();
            log.warn(`[snapshot] plan unavailable: ${error.message}`);
        }

        // Commit only after the complete snapshot succeeded; a failed read or
        // scan never replaces the last good deck read used while offline.
        this.lastDeckRead = { info, inventory: normalized.inventory };
        return {
            info,
            active,
            device: normalized.inventory,
            library: scan.inventory,
            inventory,
            plan,
            planError,
            planId,
        };
    }

    private offlineSnapshot(): DeckSnapshot {
        const scan = this.options.storage.scanLibrary();
        if (this.lastDeckRead === null) {
            return {
                info: null,
                active: null,
                device: { profiles: [], icons: [] },
                library: scan.inventory,
                inventory: [],
                plan: null,
                planError: "No deck read has succeeded in this session.",
                planId: null,
            };
        }
        return {
            info: this.lastDeckRead.info,
            // Offline snapshots never present a stale page as live.
            active: null,
            device: this.lastDeckRead.inventory,
            library: scan.inventory,
            inventory: buildInventory(scan.inventory, this.lastDeckRead.inventory),
            plan: null,
            planError: "The deck is disconnected; reconnect and refresh before syncing.",
            planId: null,
        };
    }
}
