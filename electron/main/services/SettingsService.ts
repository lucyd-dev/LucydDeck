import fs from "node:fs";
import log from "electron-log/main";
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
    /** Applies the OS sign-in registration; may reject to roll the setting back. */
    autostart: { setEnabled(enabled: boolean): void | Promise<void> };
    /** Whether the main process created a tray icon for this session. */
    trayAvailable: () => boolean;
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
    private readonly autostart: SettingsServiceOptions["autostart"];
    private readonly trayAvailable: () => boolean;

    constructor(options: SettingsServiceOptions) {
        this.storage = options.storage;
        this.version = options.version;
        this.openPath = options.openPath;
        this.autostart = options.autostart;
        this.trayAvailable = options.trayAvailable;
    }

    get(): SettingsSnapshot {
        return {
            settings: this.storage.getAppSettings(),
            dataDir: this.storage.dataDir,
            logsDir: this.storage.logsDir(),
            version: this.version(),
            repository: REPOSITORY_URL,
            license: APP_LICENSE,
            trayAvailable: this.trayAvailable(),
        };
    }

    /**
     * Persist a partial settings update. A sign-in toggle applies to the OS
     * first: if registration fails, the setting is not persisted, so the
     * stored preference and the OS never disagree.
     */
    async set(patch: Partial<AppSettings>): Promise<SettingsSnapshot> {
        const previous = this.storage.getAppSettings();
        const launchRequested =
            Object.prototype.hasOwnProperty.call(patch, "launchAtLogin") &&
            typeof patch.launchAtLogin === "boolean"
                ? patch.launchAtLogin
                : null;
        if (launchRequested !== null) {
            await this.autostart.setEnabled(launchRequested);
        }
        try {
            this.storage.setAppSettings(patch);
        } catch (error) {
            if (launchRequested !== null && launchRequested !== previous.launchAtLogin) {
                try {
                    await this.autostart.setEnabled(previous.launchAtLogin);
                } catch (rollbackError) {
                    log.warn(
                        `[settings] could not roll back the sign-in setting: ${String(
                            rollbackError,
                        )}`,
                    );
                }
            }
            throw error;
        }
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
