import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StorageService } from "./StorageService";
import { APP_LICENSE, REPOSITORY_URL, SettingsService } from "./SettingsService";

vi.mock("electron-log/main", () => ({
    default: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
    },
}));

const dirs: string[] = [];

afterEach(() => {
    for (const dir of dirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

function makeService(
    openPath = vi.fn(async () => ""),
    options: {
        trayAvailable?: boolean;
        autostart?: { setEnabled: (enabled: boolean) => void };
    } = {},
) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lucyddeck-settings-test-"));
    dirs.push(dataDir);
    const storage = new StorageService({ dataDir });
    storage.ensureLayout();
    const autostart = options.autostart ?? { setEnabled: vi.fn() };
    const trayAvailable = { value: options.trayAvailable ?? true };
    const service = new SettingsService({
        storage,
        version: () => "1.2.3",
        openPath,
        autostart,
        trayAvailable: () => trayAvailable.value,
    });
    return { service, storage, dataDir, openPath, autostart, trayAvailable };
}

describe("SettingsService", () => {
    it("builds the Settings snapshot from storage, version, About metadata and tray availability", () => {
        const { service, storage, dataDir } = makeService();

        expect(service.get()).toEqual({
            settings: storage.getAppSettings(),
            dataDir,
            logsDir: storage.logsDir(),
            version: "1.2.3",
            repository: REPOSITORY_URL,
            license: APP_LICENSE,
            trayAvailable: true,
        });
        expect(service.get().settings.launchAtLogin).toBe(true);
    });

    it("reflects whether the tray was available", () => {
        const { service, trayAvailable } = makeService(undefined, { trayAvailable: false });
        expect(service.get().trayAvailable).toBe(false);
        trayAvailable.value = true;
        expect(service.get().trayAvailable).toBe(true);
    });

    it("persists a partial update and returns the normalized snapshot", async () => {
        const { service, storage, autostart } = makeService();

        const snapshot = await service.set({ theme: "dark", accent: "blue" });

        expect(snapshot.settings.theme).toBe("dark");
        expect(snapshot.settings.accent).toBe("blue");
        expect(storage.getAppSettings().theme).toBe("dark");
        expect(autostart.setEnabled).not.toHaveBeenCalled();
    });

    it("applies the sign-in preference to the OS before persisting it", async () => {
        const calls: string[] = [];
        const storageSet = vi.fn();
        const autostart = {
            setEnabled: vi.fn((enabled: boolean) => {
                calls.push(`autostart:${enabled}`);
            }),
        };
        const { service, storage } = makeService(undefined, { autostart });
        const originalSet = storage.setAppSettings.bind(storage);
        storage.setAppSettings = ((patch: unknown) => {
            calls.push("persist");
            storageSet(patch);
            return originalSet(patch);
        }) as typeof storage.setAppSettings;

        const snapshot = await service.set({ launchAtLogin: false });

        expect(autostart.setEnabled).toHaveBeenCalledWith(false);
        expect(calls).toEqual(["autostart:false", "persist"]);
        expect(storageSet).toHaveBeenCalledWith({ launchAtLogin: false });
        expect(snapshot.settings.launchAtLogin).toBe(false);
        expect(storage.getAppSettings().launchAtLogin).toBe(false);
    });

    it("rejects without persisting when the sign-in registration fails", async () => {
        const autostart = {
            setEnabled: vi.fn(() => {
                throw new Error("Could not update the sign-in setting.");
            }),
        };
        const { service, storage } = makeService(undefined, { autostart });

        await expect(service.set({ launchAtLogin: false })).rejects.toThrow(
            "Could not update the sign-in setting.",
        );

        expect(storage.getAppSettings().launchAtLogin).toBe(true);
    });

    it("rolls the sign-in registration back when persisting fails", async () => {
        const autostart = { setEnabled: vi.fn() };
        const { service, storage } = makeService(undefined, { autostart });
        storage.setAppSettings = () => {
            throw new Error("disk full");
        };

        await expect(service.set({ launchAtLogin: false })).rejects.toThrow("disk full");

        expect(autostart.setEnabled.mock.calls).toEqual([[false], [true]]);
    });

    it("reveals the data folder and opens the logs folder", async () => {
        const openPath = vi.fn(async () => "");
        const { service, storage, dataDir } = makeService(openPath);
        fs.rmSync(storage.logsDir(), { recursive: true, force: true });

        await service.revealDataFolder();
        await service.openLogsFolder();

        expect(openPath).toHaveBeenNthCalledWith(1, dataDir);
        expect(openPath).toHaveBeenNthCalledWith(2, storage.logsDir());
        expect(fs.existsSync(storage.logsDir())).toBe(true);
    });

    it("turns an open-folder error string into a rejected use case", async () => {
        const openPath = vi.fn(async () => "No such file or directory");
        const { service } = makeService(openPath);

        await expect(service.revealDataFolder()).rejects.toThrow("No such file or directory");
    });
});
