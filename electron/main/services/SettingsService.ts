import fs from "node:fs";
import type { SettingsSnapshot } from "@shared/ipc";
import type { AppSettings } from "@shared/settings";
import type { StorageService } from "./StorageService";

export const REPOSITORY_URL = "https://github.com/lucyd-dev/LucydDeck";
export const APP_LICENSE = "MIT";

export interface SettingsServiceOptions {
    storage: Pick<StorageService, "dataDir" | "logsDir" | "getAppSettings" | "setAppSettings">;
    /** App version shown in Settings and About. */
    version: () => string;
    /** Opens a folder in the OS file browser; resolves with an error string or "". */
    openPath: (folder: string) => Promise<string>;
}

/**
 * Settings use cases behind the IPC bridge: one snapshot for Settings/About,
 * partial settings updates and opening the app's data or logs folder. Electron
 * and app-version lookups stay behind injected ports so the service is plain.
 */
export class SettingsService {
    private readonly storage: SettingsServiceOptions["storage"];
    private readonly version: () => string;
    private readonly openPath: (folder: string) => Promise<string>;

    constructor(options: SettingsServiceOptions) {
        this.storage = options.storage;
        this.version = options.version;
        this.openPath = options.openPath;
    }

    get(): SettingsSnapshot {
        return {
            settings: this.storage.getAppSettings(),
            dataDir: this.storage.dataDir,
            logsDir: this.storage.logsDir(),
            version: this.version(),
            repository: REPOSITORY_URL,
            license: APP_LICENSE,
        };
    }

    set(patch: Partial<AppSettings> | unknown): SettingsSnapshot {
        this.storage.setAppSettings(patch);
        return this.get();
    }

    async revealDataFolder(): Promise<void> {
        await this.openFolder(this.storage.dataDir);
    }

    async openLogsFolder(): Promise<void> {
        const logsDir = this.storage.logsDir();
        fs.mkdirSync(logsDir, { recursive: true });
        await this.openFolder(logsDir);
    }

    private async openFolder(folder: string): Promise<void> {
        const error = await this.openPath(folder);
        if (error !== "") {
            throw new Error(error);
        }
    }
}
