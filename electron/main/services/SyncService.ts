import fs from "node:fs";
import log from "electron-log/main";
import type { DeviceImageEntry, DeviceProfileEntry } from "@shared/protocol";
import { isEntityName } from "@shared/names";
import type { SyncProgressPayload, TransferProgressEvent } from "@shared/ipc";
import { normalizeDeckInventory } from "@shared/deckSnapshot";
import {
    type DiffPlan,
    type SyncResult,
    diffPlanDeletions,
    diffPlanOperations,
} from "@shared/sync";
import type { PageArtifact } from "@shared/artifact";
import type { StorageService } from "./StorageService";
import { DeviceLockError } from "./DeviceLock";
import type { DeviceLock } from "./DeviceLock";
import { SyncError, SyncErrorCodes } from "./SyncError";
import { planSync } from "./SyncPlanner";

export { SyncError, SyncErrorCodes };

/** Minimal device surface `SyncService` needs (satisfied by `DeviceService`). */
export interface SyncDeviceClient {
    listProfiles(): Promise<DeviceProfileEntry[]>;
    listImages(): Promise<DeviceImageEntry[]>;
    createProfile(name: string): Promise<void>;
    renameProfile(oldName: string, newName: string): Promise<void>;
    setActiveProfile(name: string): Promise<void>;
    uploadPage(artifact: PageArtifact): Promise<void>;
    uploadIcon(
        name: string,
        pngBytes: Uint8Array,
        options?: { allowLegacyName?: boolean },
    ): Promise<void>;
    /** A sync ignores whether the page was there; `allowMissing` makes either success. */
    deletePage(
        profile: string,
        id: string | number,
        options?: { allowMissing?: boolean },
    ): Promise<unknown>;
    deleteIcon(name: string, options?: { allowMissing?: boolean }): Promise<unknown>;
    deleteProfile(name: string, options?: { allowMissing?: boolean }): Promise<unknown>;
}

/** Minimal transfer surface for per-chunk progress (satisfied by `FileTransfer`). */
export interface SyncTransferClient {
    onEvent(listener: (event: TransferProgressEvent) => void): () => void;
}

export interface ReconcileOptions {
    /** Profile the user wants active after sync. */
    activeProfile?: string;
}

export interface ExecutePlanOptions {
    /**
     * Send the removals in the plan. Only a sync the user starts sets this,
     * currently the Sync action; autosync leaves it false so a background pass
     * cannot wipe deck state.
     */
    allowRemovals?: boolean;
}

export interface SyncServiceOptions {
    onProgress?: (payload: SyncProgressPayload) => void;
    /**
     * `handle:command` values the enabled plugins register. Anything a local
     * page runs that is absent from this list is reported, never blocked.
     */
    pluginCommands?: () => readonly string[];
    /** Shared deck ownership; an execute is refused while an update runs. */
    lock?: DeviceLock;
}

/**
 * Read one page through the storage boundary, keeping `SYNC_INVALID_PAGE` for
 * an unreadable page, an invalid config and an identity the deck cannot carry.
 */
function pageArtifact(storage: StorageService, profile: string, id: string): PageArtifact {
    try {
        return storage.loadPageArtifact(profile, id);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new SyncError(message, SyncErrorCodes.InvalidPage);
    }
}

/**
 * Differential delta-sync engine.
 *
 * `reconcile()` fetches the device profile/image lists and compares them with
 * the local `profiles/` + `icons/` directories using CRC-32 (the same hash the
 * firmware reports). `executePlan()` creates missing profiles, sends detected
 * renames, then uploads icons and pages, then removes page, icon and profile
 * entries with no local copy, and activates the requested profile, emitting
 * `sync:progress` payloads throughout.
 *
 * Removals are part of the plan but run only when the caller allows them: an
 * explicit sync passes `allowRemovals`, autosync does not.
 */
export class SyncService {
    private readonly storage: StorageService;
    private readonly device: SyncDeviceClient;
    private readonly transfer: SyncTransferClient;
    private readonly pluginCommands: () => readonly string[];
    private readonly lock: DeviceLock | undefined;
    private readonly listeners = new Set<(payload: SyncProgressPayload) => void>();

    constructor(
        storage: StorageService,
        device: SyncDeviceClient,
        transfer: SyncTransferClient,
        options: SyncServiceOptions = {},
    ) {
        this.storage = storage;
        this.device = device;
        this.transfer = transfer;
        this.pluginCommands = options.pluginCommands ?? (() => []);
        this.lock = options.lock;
        if (options.onProgress) {
            this.listeners.add(options.onProgress);
        }
    }

    onProgress(listener: (payload: SyncProgressPayload) => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    private emitProgress(payload: SyncProgressPayload): void {
        for (const listener of [...this.listeners]) {
            try {
                listener(payload);
            } catch (error) {
                log.warn(`[sync] progress listener failed: ${String(error)}`);
            }
        }
    }

    /**
     * Compare local state with the device and return the plan. Does not mutate
     * the device.
     */
    async reconcile(options: ReconcileOptions = {}): Promise<DiffPlan> {
        const [deviceProfiles, deviceImages] = await Promise.all([
            this.device.listProfiles(),
            this.device.listImages(),
        ]);

        let scan;
        try {
            scan = this.storage.scanLibrary();
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new SyncError(message, SyncErrorCodes.UnreadableLibrary);
        }
        const normalized = normalizeDeckInventory(deviceProfiles, deviceImages);
        for (const warning of normalized.warnings) {
            log.warn(`[sync] ${warning.message}`);
        }
        return planSync(scan, normalized.inventory, this.pluginCommands(), options);
    }

    /**
     * Execute a plan. Creates profiles, sends renames, uploads icons and pages,
     * then removes device files and profiles that have no local copy, then
     * activates the requested profile. Removals run only when the caller
     * passes `allowRemovals`. Aborts on the first device error; the plan can be
     * recomputed and resumed on the next run.
     *
     * A sync owns the deck for its whole run, so a firmware update cannot start
     * in the middle of one. The lock is released however the plan ends.
     */
    async executePlan(plan: DiffPlan, options: ExecutePlanOptions = {}): Promise<SyncResult> {
        if (this.lock !== undefined && !this.lock.beginSync()) {
            throw new DeviceLockError(this.lock.current() ?? "update");
        }
        try {
            return await this.executePlanLocked(plan, options);
        } finally {
            this.lock?.endSync();
        }
    }

    private async executePlanLocked(
        plan: DiffPlan,
        options: ExecutePlanOptions = {},
    ): Promise<SyncResult> {
        const allowRemovals = options.allowRemovals === true;
        const pagesToDelete = allowRemovals ? plan.pagesToDelete : [];
        const iconsToDelete = allowRemovals ? plan.iconsToDelete : [];
        const profilesToDelete = allowRemovals ? plan.profilesToDelete : [];
        const skippedRemovals = allowRemovals ? 0 : diffPlanDeletions(plan);
        const total = diffPlanOperations(plan) + (allowRemovals ? diffPlanDeletions(plan) : 0);
        const result: SyncResult = {
            createdProfiles: [],
            renamedProfiles: [],
            uploadedPages: [],
            uploadedIcons: [],
            removedPages: [],
            removedIcons: [],
            removedProfiles: [],
            activeProfile: null,
        };
        let completed = 0;
        const tick = (phase: string, current: string): void => {
            completed++;
            this.emitProgress({
                phase,
                percent: total === 0 ? 100 : Math.round((completed / total) * 100),
                completed,
                total,
                current,
            });
        };

        if (skippedRemovals > 0) {
            log.info(
                `[sync] skipping ${skippedRemovals} removal(s): only an explicit sync removes`,
            );
        }

        this.emitProgress({ phase: "prepare", percent: 0, completed: 0, total });

        const unsubscribe = this.transfer.onEvent((event) => {
            if (event.type !== "transfer-progress") {
                return;
            }
            this.emitProgress({
                phase: `transfer:${event.phase}`,
                percent: event.percent,
                completed,
                total,
                current: event.identity,
                message: `${event.identity} ${event.percent}%`,
            });
        });

        try {
            for (const name of plan.profilesToCreate) {
                await this.device.createProfile(name);
                result.createdProfiles.push(name);
                tick("profile", name);
            }

            // A rename must land before a page is uploaded under the new name,
            // and it keeps the deck profile's pages instead of recreating them.
            for (const rename of plan.profileRenames) {
                await this.device.renameProfile(rename.from, rename.to);
                result.renamedProfiles.push(rename);
                tick("rename", `${rename.from} -> ${rename.to}`);
            }

            for (const icon of plan.iconsToUpload) {
                const path = this.storage.iconFilePath(icon.name);
                if (!fs.existsSync(path)) {
                    log.warn(`[sync] icon "${icon.name}" vanished before upload; skipping`);
                    continue;
                }
                await this.device.uploadIcon(icon.name, new Uint8Array(fs.readFileSync(path)), {
                    // A reconcile plan only keeps a legacy name when the deck
                    // already has that file, so this is the firmware's overwrite
                    // exception rather than a new name.
                    allowLegacyName: !isEntityName(icon.name),
                });
                result.uploadedIcons.push(icon);
                tick("icon", icon.name);
            }

            for (const page of plan.pagesToUpload) {
                const artifact = pageArtifact(this.storage, page.profile, page.id);
                await this.device.uploadPage(artifact);
                result.uploadedPages.push(page);
                tick("page", `${page.profile}/${page.id}`);
            }

            // Pages before icons: removing an icon first would leave a page that
            // is still on the deck pointing at a missing image.
            for (const page of pagesToDelete) {
                await this.device.deletePage(page.profile, page.id, { allowMissing: true });
                result.removedPages.push(page);
                tick("remove-page", `${page.profile}/${page.id}`);
            }

            for (const icon of iconsToDelete) {
                await this.device.deleteIcon(icon.name, { allowMissing: true });
                result.removedIcons.push(icon);
                tick("remove-icon", icon.name);
            }

            // Profiles last: a profile must never go before the pages it holds
            // are settled, since deleting it takes its whole directory with it.
            for (const name of profilesToDelete) {
                await this.device.deleteProfile(name, { allowMissing: true });
                result.removedProfiles.push(name);
                tick("remove-profile", name);
            }

            if (
                result.removedPages.length > 0 ||
                result.removedIcons.length > 0 ||
                result.removedProfiles.length > 0
            ) {
                log.info(
                    `[sync] removed ${result.removedPages.length} page(s), ` +
                        `${result.removedIcons.length} icon(s) and ` +
                        `${result.removedProfiles.length} profile(s) with no local copy`,
                );
            }

            if (plan.setActiveProfile !== null) {
                await this.device.setActiveProfile(plan.setActiveProfile);
                result.activeProfile = plan.setActiveProfile;
                tick("active", plan.setActiveProfile);
            }

            this.emitProgress({ phase: "done", percent: 100, completed: total, total });
            return result;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.emitProgress({
                phase: "aborted",
                percent: total === 0 ? 0 : Math.round((completed / total) * 100),
                completed,
                total,
                message,
            });
            throw error;
        } finally {
            unsubscribe();
        }
    }
}
