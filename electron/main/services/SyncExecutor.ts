import log from "electron-log/main";
import type { PageArtifact } from "@shared/artifact";
import type { SyncProgressPayload, TransferProgressEvent } from "@shared/ipc";
import {
    type DiffPlan,
    type SyncIconRef,
    type SyncPageRef,
    type SyncResult,
    diffPlanDeletions,
    diffPlanOperations,
} from "@shared/sync";
import { DeviceLockError } from "./DeviceLock";
import type { DeviceLock } from "./DeviceLock";
import type { SyncSources } from "./LibrarySnapshot";

/** Minimal device surface the sync executor needs (satisfied by `DeviceService`). */
export interface SyncDeviceClient {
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

export interface SyncExecutorOptions {
    onProgress?: (payload: SyncProgressPayload) => void;
    /** Shared deck ownership; an execute is refused while an update runs. */
    lock?: DeviceLock;
}

/**
 * Executes one `DiffPlan` against the deck. It creates profiles, sends
 * detected renames, sends icons and pages from the snapshot that built the
 * plan, removes device files and profiles in the plan order, and activates the
 * requested profile, emitting `sync:progress` payloads throughout.
 *
 * Every decision is already in the plan and every file payload comes from the
 * matching library snapshot; this class decides nothing.
 */
export class SyncExecutor {
    private readonly device: SyncDeviceClient;
    private readonly transfer: SyncTransferClient;
    private readonly lock: DeviceLock | undefined;
    private readonly listeners = new Set<(payload: SyncProgressPayload) => void>();

    constructor(
        device: SyncDeviceClient,
        transfer: SyncTransferClient,
        options: SyncExecutorOptions = {},
    ) {
        this.device = device;
        this.transfer = transfer;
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
     * Run a plan against the device. The lock is held for the whole run and
     * released however it ends; a sync never shares the deck with an update
     * or a direct write.
     */
    async execute(plan: DiffPlan, sources: SyncSources): Promise<SyncResult> {
        if (this.lock !== undefined && !this.lock.beginSync()) {
            throw new DeviceLockError(this.lock.current() ?? "update");
        }
        try {
            return await this.executeLocked(plan, sources);
        } finally {
            this.lock?.endSync();
        }
    }

    /**
     * Resolve every planned source before any progress is emitted or the device
     * is touched. A missing entry is a programmer/invariant error in the plan
     * bundle, not a device failure, so it throws without an `aborted` event.
     */
    private resolveSources(
        plan: DiffPlan,
        sources: SyncSources,
    ): {
        pages: Array<{ page: SyncPageRef; artifact: PageArtifact }>;
        icons: Array<{ icon: SyncIconRef; bytes: Uint8Array }>;
    } {
        const pages = plan.pagesToUpload.map((page) => {
            const artifact = sources.page(page);
            if (artifact === null) {
                throw new Error(
                    `Sync plan page ${page.profile}/${page.id} has no artifact in the library snapshot`,
                );
            }
            return { page, artifact };
        });
        const icons = plan.iconsToUpload.map((icon) => {
            const bytes = sources.icon(icon.name);
            if (bytes === null) {
                throw new Error(
                    `Sync plan icon "${icon.name}" has no bytes in the library snapshot`,
                );
            }
            return { icon, bytes };
        });
        return { pages, icons };
    }

    private async executeLocked(plan: DiffPlan, sources: SyncSources): Promise<SyncResult> {
        const { pages: pageSources, icons: iconSources } = this.resolveSources(plan, sources);
        const total = diffPlanOperations(plan) + diffPlanDeletions(plan);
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

            for (const { icon, bytes } of iconSources) {
                // The planner already decided whether this icon uses the
                // existing-name path (a legacy name the deck already has).
                await this.device.uploadIcon(
                    icon.name,
                    bytes,
                    icon.allowLegacyName === true ? { allowLegacyName: true } : undefined,
                );
                result.uploadedIcons.push(icon);
                tick("icon", icon.name);
            }

            for (const { page, artifact } of pageSources) {
                await this.device.uploadPage(artifact);
                result.uploadedPages.push(page);
                tick("page", `${page.profile}/${page.id}`);
            }

            // Pages before icons: removing an icon first would leave a page that
            // is still on the deck pointing at a missing image.
            for (const page of plan.pagesToDelete) {
                await this.device.deletePage(page.profile, page.id, { allowMissing: true });
                result.removedPages.push(page);
                tick("remove-page", `${page.profile}/${page.id}`);
            }

            for (const icon of plan.iconsToDelete) {
                await this.device.deleteIcon(icon.name, { allowMissing: true });
                result.removedIcons.push(icon);
                tick("remove-icon", icon.name);
            }

            // Profiles last: a profile must never go before the pages it holds
            // are settled, since deleting it takes its whole directory with it.
            for (const name of plan.profilesToDelete) {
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
