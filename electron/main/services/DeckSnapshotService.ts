import log from "electron-log/main";
import type { DeviceInfo } from "@shared/ipc";
import type { DeviceImageEntry, DeviceProfileEntry } from "@shared/protocol";
import { normalizeDeckInventory } from "@shared/deckSnapshot";
import type { DeckSnapshot } from "@shared/deckSnapshot";
import { buildInventory } from "@shared/inventory";
import type { DeckInventory } from "@shared/inventory";
import type { DiffPlan } from "@shared/sync";
import { DeviceLockError } from "./DeviceLock";
import type { DeviceLock } from "./DeviceLock";
import { SyncError } from "./SyncError";
import { planSync } from "./SyncPlanner";
import type { StorageService } from "./StorageService";

/** Minimal deck surface `DeckSnapshotService` reads. */
export interface SnapshotDeviceClient {
    getDeviceInfo(): Promise<DeviceInfo>;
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

/**
 * Owns what the app knows about the deck. A connected request reads device
 * info and both lists exactly once plus one library scan; the plan is built
 * from those same results. The last successful deck read stays in process
 * memory so an offline refresh can rebuild rows against the fresh library
 * without making the snapshot syncable. No persistent cache.
 */
export class DeckSnapshotService {
    private readonly options: DeckSnapshotServiceOptions;
    private lastDeckRead: LastDeckRead | null = null;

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

    async snapshot(): Promise<DeckSnapshot> {
        this.assertIdle();
        if (!this.options.isConnected()) {
            return this.offlineSnapshot();
        }
        const [info, profiles, images, scan] = await Promise.all([
            this.options.device.getDeviceInfo(),
            this.options.device.listProfiles(),
            this.options.device.listImages(),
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

        let plan: DiffPlan | null = null;
        let planError: string | null = null;
        try {
            plan = planSync(scan, normalized.inventory, this.options.pluginCommands?.() ?? []);
        } catch (error) {
            if (!(error instanceof SyncError)) {
                throw error;
            }
            planError = error.message;
            log.warn(`[snapshot] plan unavailable: ${error.message}`);
        }

        // Commit only after the complete snapshot succeeded; a failed read or
        // scan never replaces the last good deck read used while offline.
        this.lastDeckRead = { info, inventory: normalized.inventory };
        return {
            info,
            device: normalized.inventory,
            library: scan.inventory,
            inventory,
            plan,
            planError,
        };
    }

    private offlineSnapshot(): DeckSnapshot {
        const scan = this.options.storage.scanLibrary();
        if (this.lastDeckRead === null) {
            return {
                info: null,
                device: { profiles: [], icons: [] },
                library: scan.inventory,
                inventory: [],
                plan: null,
                planError: "No deck read has succeeded in this session.",
            };
        }
        return {
            info: this.lastDeckRead.info,
            device: this.lastDeckRead.inventory,
            library: scan.inventory,
            inventory: buildInventory(scan.inventory, this.lastDeckRead.inventory),
            plan: null,
            planError: "The deck is disconnected; reconnect and refresh before syncing.",
        };
    }
}
