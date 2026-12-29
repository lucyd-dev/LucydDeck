import log from "electron-log/main";
import type { PageArtifact } from "@shared/artifact";
import type { SyncProgressPayload, TransferProgressEvent } from "@shared/ipc";
import {
    type DiffPlan,
    type SyncResult,
    diffPlanDeletions,
    diffPlanOperations,
} from "@shared/sync";
import { DeviceLockError } from "./DeviceLock";
import type { DeviceLock } from "./DeviceLock";
import type { SyncUploads } from "./LibrarySnapshot";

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

function pageKey(profile: string, id: string): string {
    return `${profile}/${id}`;
}

/**
 * Executes one `DiffPlan` against the deck. It creates profiles, sends
 * detected renames, uploads icons and pages from the snapshot that built the
 * plan, removes device files and profiles in the plan order, and activates the
 * requested profile, emitting `sync:progress` payloads throughout.
 *
 * Every decision is already in the plan and every upload payload comes from
 * the matching library snapshot; this class decides nothing.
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
    async execute(plan: DiffPlan, uploads: SyncUploads): Promise<SyncResult> {
        if (this.lock !== undefined && !this.lock.beginSync()) {
            throw new DeviceLockError(this.lock.current() ?? "update");
        }
        try {
            return await this.executeLocked(plan, uploads);
        } finally {
            this.lock?.endSync();
        }
    }

    private resolveUploads(
        plan: DiffPlan,
        uploads: SyncUploads,
    ): { pages: Map<string, PageArtifact>; icons: Map<string, Uint8Array> } {
        const pages = new Map<string, PageArtifact>();
        for (const page of plan.pagesToUpload) {
            const artifact = uploads.page(page);
            if (artifact === null) {
                throw new Error(
                    `Sync plan page ${page.profile}/${page.id} has no artifact in the library snapshot`,
                );
            }
            pages.set(pageKey(page.profile, page.id), artifact);
        }
        const icons = new Map<string, Uint8Array>();
        for (const icon of plan.iconsToUpload) {
            const bytes = uploads.icon(icon.name);
            if (bytes === null) {
                throw new Error(
                    `Sync plan icon "${icon.name}" has no bytes in the library snapshot`,
                );
            }
            icons.set(icon.name, bytes);
        }
        return { pages, icons };
    }

    private async executeLocked(plan: DiffPlan, uploads: SyncUploads): Promise<SyncResult> {
        const { pages: pageArtifacts, icons: iconBytes } = this.resolveUploads(plan, uploads);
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

            for (const icon of plan.iconsToUpload) {
                // The planner already decided this name may be written (a
                // legacy name only when the deck already has it); the executor
                // uses the existing-name device path without re-checking policy.
                await this.device.uploadIcon(icon.name, iconBytes.get(icon.name)!, {
                    allowLegacyName: true,
                });
                result.uploadedIcons.push(icon);
                tick("icon", icon.name);
            }

            for (const page of plan.pagesToUpload) {
                const artifact = pageArtifacts.get(pageKey(page.profile, page.id))!;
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
