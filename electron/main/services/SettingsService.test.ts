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

function makeService(openPath = vi.fn(async () => "")) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lucyddeck-settings-test-"));
    dirs.push(dataDir);
    const storage = new StorageService({ dataDir });
    storage.ensureLayout();
    const service = new SettingsService({
        storage,
        version: () => "1.2.3",
        openPath,
    });
    return { service, storage, dataDir, openPath };
}

describe("SettingsService", () => {
    it("builds the Settings snapshot from storage, version and About metadata", () => {
        const { service, storage, dataDir } = makeService();

        expect(service.get()).toEqual({
            settings: storage.getAppSettings(),
            dataDir,
            logsDir: storage.logsDir(),
            version: "1.2.3",
            repository: REPOSITORY_URL,
            license: APP_LICENSE,
        });
    });

    it("persists a partial update and returns the normalized snapshot", () => {
        const { service, storage } = makeService();

        const snapshot = service.set({ theme: "dark", accent: "blue" });

        expect(snapshot.settings.theme).toBe("dark");
        expect(snapshot.settings.accent).toBe("blue");
        expect(storage.getAppSettings().theme).toBe("dark");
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
