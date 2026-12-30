import { iconBaseName } from "@shared/icons";
import type { DeckSnapshot } from "@shared/deckSnapshot";
import type { DeviceStatus, UsbDeleteFileRequest } from "@shared/ipc";
import type { PageArtifact } from "@shared/artifact";
import type { SyncResult } from "@shared/sync";
import { DeviceLockError, type DeviceLock } from "./DeviceLock";
import { SyncPlanStaleError, type DeckPlanBundle } from "./DeckSnapshotService";
import type { SyncSources } from "./LibrarySnapshot";

/** Minimal USB surface the deck use cases need. */
export interface DeckUsbClient {
    readonly connected: boolean;
    status(): DeviceStatus;
    connectWithScanning(): Promise<void>;
    disconnect(): Promise<void>;
}

/** Minimal device surface for direct deck writes. */
export interface DeckDeviceClient {
    createProfile(name: string): Promise<void>;
    renameProfile(oldName: string, newName: string): Promise<void>;
    setActiveProfile(name: string): Promise<void>;
    setActivePage(id: string): Promise<void>;
    uploadPage(artifact: PageArtifact): Promise<void>;
    uploadIcon(name: string, pngBytes: Uint8Array): Promise<void>;
    deletePage(profile: string, id: string, options?: { allowMissing?: boolean }): Promise<unknown>;
    deleteIcon(name: string, options?: { allowMissing?: boolean }): Promise<unknown>;
}

export interface DeckSnapshotPort {
    snapshot(): Promise<DeckSnapshot>;
    planFor(planId: string): DeckPlanBundle | null;
    completePlan(planId: string): void;
}

export interface DeckSyncPort {
    execute(plan: DeckPlanBundle["plan"], sources: SyncSources): Promise<SyncResult>;
}

export interface DeckServiceOptions {
    storage: { loadPageArtifact(profile: string, id: string): PageArtifact };
    icons: { iconBytes(name: string): Uint8Array | null };
    usb: DeckUsbClient;
    device: DeckDeviceClient;
    snapshot: DeckSnapshotPort;
    sync: DeckSyncPort;
    lock: DeviceLock;
}

/**
 * Direct deck use cases behind the IPC bridge: connection lifecycle, locked
 * profile/page/icon writes, uploads from the library, device-only file delete,
 * snapshot and plan execution. The shared `DeviceLock` and every upload lookup
 * live here, not in the transport adapter.
 */
export class DeckService {
    private readonly storage: DeckServiceOptions["storage"];
    private readonly icons: DeckServiceOptions["icons"];
    private readonly usb: DeckUsbClient;
    private readonly device: DeckDeviceClient;
    private readonly snapshotService: DeckSnapshotPort;
    private readonly sync: DeckSyncPort;
    private readonly lock: DeviceLock;

    constructor(options: DeckServiceOptions) {
        this.storage = options.storage;
        this.icons = options.icons;
        this.usb = options.usb;
        this.device = options.device;
        this.snapshotService = options.snapshot;
        this.sync = options.sync;
        this.lock = options.lock;
    }

    status(): DeviceStatus {
        return this.usb.status();
    }

    /** A user connect waits for a firmware update to finish; syncs may still read. */
    async connect(): Promise<void> {
        this.assertNotUpdating();
        await this.usb.connectWithScanning();
    }

    async disconnect(): Promise<void> {
        this.assertNotUpdating();
        await this.usb.disconnect();
    }

    createProfile(name: string): Promise<void> {
        return this.withDeckWrite(() => this.device.createProfile(name));
    }

    renameProfile(oldName: string, newName: string): Promise<void> {
        return this.withDeckWrite(() => this.device.renameProfile(oldName, newName));
    }

    setActiveProfile(name: string): Promise<void> {
        return this.withDeckWrite(() => this.device.setActiveProfile(name));
    }

    setActivePage(id: string): Promise<void> {
        return this.withDeckWrite(() => this.device.setActivePage(id));
    }

    uploadPage(profile: string, id: string): Promise<void> {
        return this.withDeckWrite(async () => {
            // The storage boundary owns validation, canonicalisation and the
            // CRC, so the device receives exactly the bytes the library lists.
            await this.device.uploadPage(this.storage.loadPageArtifact(profile, id));
        });
    }

    uploadIcon(name: string): Promise<void> {
        return this.withDeckWrite(async () => {
            const base = iconBaseName(name);
            const bytes = this.icons.iconBytes(base);
            if (bytes === null) {
                throw new Error(`Icon not found: "${base}"`);
            }
            await this.device.uploadIcon(base, bytes);
        });
    }

    deleteFile(request: UsbDeleteFileRequest): Promise<void> {
        return this.withDeckWrite(async () => {
            if (!this.usb.connected) {
                throw new Error("Device is not connected");
            }
            if (request.kind === "page") {
                await this.device.deletePage(request.profile, request.id, {
                    allowMissing: request.allowMissing === true,
                });
            } else {
                await this.device.deleteIcon(request.name, {
                    allowMissing: request.allowMissing === true,
                });
            }
        });
    }

    snapshot(): Promise<DeckSnapshot> {
        return this.snapshotService.snapshot();
    }

    async executeSync(planId: string): Promise<SyncResult> {
        const bundle = this.snapshotService.planFor(planId);
        if (bundle === null) {
            throw new SyncPlanStaleError();
        }
        const data = await this.sync.execute(bundle.plan, bundle.sources);
        this.snapshotService.completePlan(planId);
        return data;
    }

    private assertNotUpdating(): void {
        if (this.lock.updating) {
            throw new DeviceLockError("update");
        }
    }

    /**
     * Run one direct deck write under the shared write lock. The lock is held
     * for the whole command so a sync cannot start in the middle of it, and it
     * is released however the command ends. A sync, update or transfer that
     * owns the deck refuses the write with `DEVICE_BUSY` rather than queueing.
     */
    private async withDeckWrite<T>(run: () => Promise<T> | T): Promise<T> {
        if (!this.lock.beginWrite()) {
            throw new DeviceLockError(this.lock.current() ?? "write");
        }
        try {
            return await run();
        } finally {
            this.lock.endWrite();
        }
    }
}
