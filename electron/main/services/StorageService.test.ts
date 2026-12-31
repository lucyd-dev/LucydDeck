import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import log from "electron-log/main";
import { serializePageConfig } from "@shared/schema";
import {
    DATA_DIR_ENV,
    PAGE_FILE_PATTERN,
    StorageError,
    StorageService,
    isPageConfig,
    resolveDataDir,
} from "./StorageService";
import { crc32Upload } from "@shared/crc32";
import { createPageArtifact } from "@shared/artifact";
import type { ToastPayload } from "@shared/ipc";

vi.mock("electron-log/main", () => ({
    default: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
    },
}));

function tempDataDir(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), "lucyddeck-storage-test-"));
}

describe("resolveDataDir", () => {
    it("prefers the LUCYD_DECK_DATA_DIR env override on every platform", () => {
        const override = path.join("some", "custom", "dir");
        for (const platform of ["win32", "linux", "darwin"]) {
            expect(
                resolveDataDir({
                    platform,
                    env: { [DATA_DIR_ENV]: override },
                    homeDir: "/home/u",
                }),
            ).toBe(path.resolve(override));
        }
    });

    it("ignores a blank env override", () => {
        const result = resolveDataDir({
            platform: "linux",
            env: { [DATA_DIR_ENV]: "   " },
            homeDir: "/home/u",
        });
        expect(result).toBe(path.join("/home/u", ".config", "LucydDeck"));
    });

    it("resolves %APPDATA%\\LucydDeck on Windows", () => {
        const result = resolveDataDir({
            platform: "win32",
            env: { APPDATA: "C:/Users/u/AppData/Roaming" },
            homeDir: "C:/Users/u",
        });
        expect(result).toBe(path.join("C:/Users/u/AppData/Roaming", "LucydDeck"));
    });

    it("falls back to ~/AppData/Roaming on Windows without APPDATA", () => {
        const result = resolveDataDir({
            platform: "win32",
            env: {},
            homeDir: "C:/Users/u",
        });
        expect(result).toBe(path.join("C:/Users/u/AppData/Roaming", "LucydDeck"));
    });

    it("prefers $XDG_CONFIG_HOME/LucydDeck on Linux", () => {
        const result = resolveDataDir({
            platform: "linux",
            env: { XDG_CONFIG_HOME: "/custom/xdg" },
            homeDir: "/home/u",
        });
        expect(result).toBe(path.join("/custom/xdg", "LucydDeck"));
    });

    it("falls back to ~/.config/LucydDeck on Linux", () => {
        const result = resolveDataDir({
            platform: "linux",
            env: {},
            homeDir: "/home/u",
        });
        expect(result).toBe(path.join("/home/u", ".config", "LucydDeck"));
    });

    it("resolves ~/Library/Application Support/LucydDeck on macOS", () => {
        const result = resolveDataDir({
            platform: "darwin",
            env: {},
            homeDir: "/Users/u",
        });
        expect(result).toBe(path.join("/Users/u", "Library", "Application Support", "LucydDeck"));
    });
});

describe("StorageService profile CRUD", () => {
    let dataDir = "";
    let storage: StorageService;

    beforeEach(() => {
        dataDir = tempDataDir();
        storage = new StorageService({ dataDir });
    });

    afterEach(() => {
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it("creates the layout directories", () => {
        storage.ensureLayout();
        for (const sub of ["profiles", "icons", "plugins", "tools", "logs"]) {
            expect(fs.existsSync(path.join(dataDir, sub))).toBe(true);
        }
    });

    it("round-trips profiles: create, list, rename, delete", () => {
        expect(storage.listProfiles()).toEqual([]);

        storage.createProfile("main");
        storage.createProfile("work");
        expect(storage.listProfiles().map((p) => p.name)).toEqual(["main", "work"]);

        expect(() => storage.createProfile("main")).toThrow();

        storage.renameProfile("main", "home");
        expect(storage.listProfiles().map((p) => p.name)).toEqual(["home", "work"]);

        storage.deleteProfile("work");
        expect(storage.listProfiles().map((p) => p.name)).toEqual(["home"]);
    });

    it("gives a new profile an empty first page", () => {
        storage.createProfile("main");

        expect(storage.listPages("main").map((page) => page.id)).toEqual(["0"]);
        expect(storage.loadPage("main", "0")).toEqual({ buttons: {} });
        expect(fs.readFileSync(path.join(dataDir, "profiles", "main", "0.json"), "utf8")).toBe(
            `${JSON.stringify(serializePageConfig({ buttons: {} }), null, 2)}\n`,
        );
    });

    it("sanitizes new profile names at the service boundary", () => {
        expect(storage.createProfile(" Gaming ")).toEqual({ name: "Gaming" });
        expect(storage.createProfile("v1.2")).toEqual({ name: "v12" });
        expect(storage.listProfiles().map((p) => p.name)).toEqual(["Gaming", "v12"]);

        expect(storage.renameProfile("Gaming", "Gaming: Room")).toEqual({
            name: "Gaming Room",
        });
        expect(fs.existsSync(path.join(dataDir, "profiles", "Gaming Room"))).toBe(true);
        expect(fs.existsSync(path.join(dataDir, "profiles", "Gaming: Room"))).toBe(false);

        expect(() => storage.createProfile("🎨")).toThrow(/Invalid profile name/);
        expect(() => storage.createProfile("CON")).toThrow(/Invalid profile name/);
        expect(() => storage.renameProfile("missing", "other")).toThrow();
        expect(() => storage.deleteProfile("missing")).toThrow();
    });

    it("leaves a profile from before the entity grammar alone", () => {
        const legacy = path.join(dataDir, "profiles", "v1.2");
        fs.mkdirSync(legacy, { recursive: true });
        fs.writeFileSync(path.join(legacy, "0.json"), JSON.stringify({ buttons: {} }));

        expect(storage.listProfiles().map((p) => p.name)).toContain("v1.2");
        expect(storage.listPages("v1.2").map((p) => p.id)).toEqual(["0"]);

        storage.deleteProfile("v1.2");
        expect(storage.listProfiles()).toEqual([]);
    });

    it("maps page filenames to canonical ids", () => {
        storage.createProfile("main");
        storage.savePage("main", "0", { buttons: {} });
        storage.savePage("main", "12", { buttons: {} });

        const pages = storage.listPages("main");
        expect(pages.map((p) => p.id)).toEqual(["0", "12"]);
    });

    it("ignores non-canonical page filenames", () => {
        storage.createProfile("main");
        fs.writeFileSync(path.join(dataDir, "profiles", "main", "notes.txt"), "x");
        fs.writeFileSync(path.join(dataDir, "profiles", "main", "01.json"), "{}");
        fs.writeFileSync(path.join(dataDir, "profiles", "main", "page.json"), "{}");

        expect(storage.listPages("main").map((p) => p.id)).toEqual(["0", "01"]);
    });

    it("rejects invalid page ids", () => {
        storage.createProfile("main");
        expect(() => storage.savePage("main", "../x", { buttons: {} })).toThrow();
        expect(() => storage.loadPage("main", "abc")).toThrow();
    });

    it("deletes a page and refuses a missing one", () => {
        storage.createProfile("main");
        storage.savePage("main", "0", { buttons: {} });
        storage.savePage("main", "1", { buttons: {} });

        storage.deletePage("main", "0");
        expect(storage.listPages("main").map((p) => p.id)).toEqual(["1"]);
        expect(() => storage.loadPage("main", "0")).toThrow();

        expect(() => storage.deletePage("main", "0")).toThrow();
        expect(() => storage.deletePage("missing", "1")).toThrow();
        expect(() => storage.deletePage("main", "../x")).toThrow();
    });

    it("deletes an icon and refuses a missing or invalid one", () => {
        storage.ensureLayout();
        const github = path.join(storage.iconsDir(), "github.png");
        fs.writeFileSync(github, "png");

        storage.deleteIcon("github.png");
        expect(fs.existsSync(github)).toBe(false);
        expect(storage.listIconFiles()).toEqual([]);

        expect(() => storage.deleteIcon("github")).toThrow();
        expect(() => storage.deleteIcon("../escape")).toThrow();
    });

    it("loads what it saved, pretty-printed with a trailing newline", () => {
        storage.createProfile("main");
        const page = {
            buttons: {
                "0": {
                    label: "Launch",
                    click: ["CMD:explorer.exe"],
                },
            },
        };
        storage.savePage("main", "3", page);

        expect(storage.loadPage("main", "3")).toEqual(page);

        const raw = fs.readFileSync(path.join(dataDir, "profiles", "main", "3.json"), "utf8");
        expect(raw).toMatch(/\n$/);
        expect(() => isPageConfig(JSON.parse(raw))).not.toThrow();
    });

    it("rejects a page file that is not a valid PageConfig", () => {
        storage.createProfile("main");
        fs.writeFileSync(
            path.join(dataDir, "profiles", "main", "0.json"),
            JSON.stringify({ buttons: "nope" }),
        );
        expect(() => storage.loadPage("main", "0")).toThrow();
    });
});

describe("StorageService export/import", () => {
    let dataDir = "";
    let storage: StorageService;

    beforeEach(() => {
        dataDir = tempDataDir();
        storage = new StorageService({
            dataDir,
            dialogs: {
                async pickExportDirectory() {
                    return path.join(dataDir, "exported");
                },
                async pickImportDirectory() {
                    return path.join(dataDir, "incoming");
                },
            },
        });
    });

    afterEach(() => {
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it("exports a profile to the picked directory", async () => {
        storage.ensureLayout();
        storage.createProfile("main");
        storage.savePage("main", "0", { buttons: {} });

        const result = await storage.exportProfile("main");
        expect(result).not.toBeNull();
        expect(fs.existsSync(path.join(dataDir, "exported", "0.json"))).toBe(true);
    });

    it("returns null when the export dialog is cancelled", async () => {
        storage = new StorageService({
            dataDir,
            dialogs: {
                async pickExportDirectory() {
                    return null;
                },
                async pickImportDirectory() {
                    return null;
                },
            },
        });
        storage.createProfile("main");

        expect(await storage.exportProfile("main")).toBeNull();
    });

    it("imports the directory picked by the dialog", async () => {
        storage.ensureLayout();
        const src = path.join(dataDir, "incoming");
        fs.mkdirSync(src, { recursive: true });
        fs.writeFileSync(path.join(src, "0.json"), JSON.stringify({ buttons: {} }));

        const meta = await storage.importProfile();
        expect(meta).not.toBeNull();
        expect(meta!.name).toBe("incoming");
        expect(fs.existsSync(path.join(dataDir, "profiles", "incoming", "0.json"))).toBe(true);
    });

    it("returns null when the import dialog is cancelled", async () => {
        storage = new StorageService({
            dataDir,
            dialogs: {
                async pickExportDirectory() {
                    return null;
                },
                async pickImportDirectory() {
                    return null;
                },
            },
        });
        storage.ensureLayout();

        expect(await storage.importProfile()).toBeNull();
    });

    it("imports a directory as a profile via the low-level copy", async () => {
        storage.ensureLayout();
        const src = path.join(dataDir, "incoming");
        fs.mkdirSync(src, { recursive: true });
        fs.writeFileSync(path.join(src, "0.json"), JSON.stringify({ buttons: {} }));

        const meta = storage.importProfileFrom(src);
        expect(meta.name).toBe("incoming");
        expect(fs.existsSync(path.join(dataDir, "profiles", "incoming", "0.json"))).toBe(true);
    });

    it("imports a directory under its sanitized entity name", () => {
        storage.ensureLayout();
        const src = path.join(dataDir, "import-src", "v1.2");
        fs.mkdirSync(src, { recursive: true });
        fs.writeFileSync(path.join(src, "0.json"), JSON.stringify({ buttons: {} }));

        const meta = storage.importProfileFrom(src);
        expect(meta.name).toBe("v12");
        expect(fs.existsSync(path.join(dataDir, "profiles", "v12", "0.json"))).toBe(true);
        expect(fs.existsSync(path.join(dataDir, "profiles", "v1.2"))).toBe(false);
    });

    it("rejects importing over an existing profile name", async () => {
        storage.createProfile("dup");
        const src = path.join(dataDir, "import-src", "dup");
        fs.mkdirSync(src, { recursive: true });
        fs.writeFileSync(path.join(src, "0.json"), JSON.stringify({ buttons: {} }));

        expect(() => storage.importProfileFrom(src)).toThrow(/already exists/);
        expect(() => storage.importProfileFrom(path.join(dataDir, "missing"))).toThrow();
    });
});

describe("StorageService default profile", () => {
    let dataDir = "";
    let storage: StorageService;

    beforeEach(() => {
        dataDir = tempDataDir();
        storage = new StorageService({ dataDir });
    });

    afterEach(() => {
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it("persists, resolves, and surfaces the default flag", () => {
        storage.createProfile("main");
        storage.createProfile("work");
        expect(storage.getDefaultProfile()).toBeNull();

        storage.setDefaultProfile("work");
        expect(storage.getDefaultProfile()).toBe("work");
        expect(storage.listProfiles().map((p) => [p.name, p.isDefault])).toEqual([
            ["main", false],
            ["work", true],
        ]);

        // Renaming the default follows the rename.
        storage.renameProfile("work", "office");
        expect(storage.getDefaultProfile()).toBe("office");

        // Deleting the default clears it.
        storage.deleteProfile("office");
        expect(storage.getDefaultProfile()).toBeNull();
    });

    it("clears the default with null and rejects missing profiles", () => {
        storage.createProfile("main");
        storage.setDefaultProfile("main");
        storage.setDefaultProfile(null);
        expect(storage.getDefaultProfile()).toBeNull();
        expect(() => storage.setDefaultProfile("ghost")).toThrow(/not found/);
    });
});

describe("StorageService app settings", () => {
    let dataDir = "";
    let storage: StorageService;

    beforeEach(() => {
        dataDir = tempDataDir();
        storage = new StorageService({ dataDir });
    });

    afterEach(() => {
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it("defaults when settings.json has no app section", () => {
        expect(storage.getAppSettings().theme).toBe("system");
        expect(storage.getAppSettings().accent).toBe("violet");
        expect(storage.getAppSettings().launchAtLogin).toBe(true);
    });

    it("persists appearance and window settings beside defaultProfile", () => {
        storage.createProfile("main");
        storage.setDefaultProfile("main");
        storage.setAppSettings({ theme: "light", accent: "blue" });
        const saved = JSON.parse(fs.readFileSync(path.join(dataDir, "settings.json"), "utf8")) as {
            defaultProfile?: string;
            app?: { theme?: string; accent?: string; launchAtLogin?: boolean };
        };
        expect(saved.defaultProfile).toBe("main");
        expect(saved.app?.launchAtLogin).toBe(true);
        expect(saved.app?.theme).toBe("light");
        expect(saved.app?.accent).toBe("blue");
        expect(storage.getAppSettings().theme).toBe("light");
    });

    it("sanitizes hostile settings and clamps window bounds", () => {
        fs.writeFileSync(
            path.join(dataDir, "settings.json"),
            JSON.stringify({ app: { theme: "neon", accent: 42, window: { width: 1 } } }),
        );
        const settings = storage.getAppSettings();
        expect(settings.theme).toBe("system");
        expect(settings.accent).toBe("violet");
        expect(settings.window.width).toBe(1024);
    });

    it("persists the internal tray hint flag once and preserves it across settings writes", () => {
        expect(storage.hasTrayHintSeen()).toBe(false);
        storage.markTrayHintSeen();
        expect(storage.hasTrayHintSeen()).toBe(true);
        storage.markTrayHintSeen();

        storage.setAppSettings({ theme: "dark", launchAtLogin: false });
        const saved = JSON.parse(fs.readFileSync(path.join(dataDir, "settings.json"), "utf8")) as {
            trayHintSeen?: boolean;
            app?: { theme?: string; launchAtLogin?: boolean; trayHintSeen?: boolean };
        };
        expect(saved.trayHintSeen).toBe(true);
        expect(saved.app?.theme).toBe("dark");
        expect(saved.app?.launchAtLogin).toBe(false);
        expect(saved.app?.trayHintSeen).toBeUndefined();
        expect("closeToTray" in storage.getAppSettings()).toBe(false);
    });

    it("lists a page hash that is the artifact CRC of the upload bytes", () => {
        storage.createProfile("main");
        const page = {
            buttons: { "1": { label: "Run", click: ["CMD:echo hi"] } },
        };
        storage.savePage("main", "0", page);
        const artifact = storage.loadPageArtifact("main", "0");
        expect(artifact.identity.identity).toBe("main/0");
        expect(new TextDecoder().decode(artifact.bytes)).toBe(
            JSON.stringify(serializePageConfig(page as never)),
        );
        // The device stores the zero-padded HID payloads, so its list hash is
        // the CRC of the padded canonical JSON, not the unpadded file.
        expect(artifact.crc32).toBe(crc32Upload(artifact.bytes));
        expect(storage.listPages("main")[0].hash).toBe(artifact.crc32);
    });

    it("throws StorageError for a page that cannot become an artifact", () => {
        storage.createProfile("main");
        fs.writeFileSync(path.join(dataDir, "profiles", "main", "0.json"), '{"buttons":{"99":{}}}');
        expect(() => storage.loadPageArtifact("main", "0")).toThrow(StorageError);
    });

    it("still lists an invalid page, without a hash", () => {
        storage.createProfile("main");
        fs.writeFileSync(path.join(dataDir, "profiles", "main", "0.json"), "{not json");
        fs.writeFileSync(path.join(dataDir, "profiles", "main", "1.json"), '{"buttons":{"99":{}}}');
        const pages = storage.listPages("main");
        expect(pages.map((page) => page.id)).toEqual(["0", "1"]);
        expect(pages.map((page) => page.hash)).toEqual([undefined, undefined]);
    });
});

describe("StorageService reference scan", () => {
    let dataDir = "";
    let storage: StorageService;

    beforeEach(() => {
        dataDir = tempDataDir();
        storage = new StorageService({ dataDir });
        storage.createProfile("main");
        storage.createProfile("work");
        storage.createProfile("gaming");
    });

    afterEach(() => {
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    function saveSteps(profile: string, id: string, steps: string[], imageName?: string): void {
        storage.savePage(profile, id, {
            buttons: {
                "0": {
                    click: steps,
                    ...(imageName === undefined ? {} : { imageName }),
                },
            },
        });
    }

    it("returns one hit per page that uses an icon, across profiles", () => {
        saveSteps("main", "0", [], "github");
        saveSteps("main", "1", [], "github");
        saveSteps("work", "3", [], "github");
        saveSteps("work", "4", [], "other");

        expect(storage.scanReferences({ kind: "icon", name: "github" })).toEqual({
            hits: [
                { profile: "main", pageId: "0" },
                { profile: "main", pageId: "1" },
                { profile: "work", pageId: "3" },
            ],
            partial: false,
        });
    });

    it("reports icon references even when the icon exists on neither side", () => {
        saveSteps("main", "2", [], "missing-everywhere");

        expect(storage.scanReferences({ kind: "icon", name: "missing-everywhere" }).hits).toEqual([
            { profile: "main", pageId: "2" },
        ]);
    });

    it("finds pages stepped to from the same profile only", () => {
        saveSteps("main", "0", ["PAGE:3"]);
        saveSteps("main", "3", []);
        saveSteps("main", "4", ["PAGE:3"]);
        saveSteps("work", "0", ["PAGE:3"]);

        expect(storage.scanReferences({ kind: "page", profile: "main", id: "3" }).hits).toEqual([
            { profile: "main", pageId: "0" },
            { profile: "main", pageId: "4" },
        ]);
    });

    it("does not count the page being deleted as its own reference", () => {
        saveSteps("main", "3", ["PAGE:3"]);
        saveSteps("main", "0", ["PAGE:3"]);

        expect(storage.scanReferences({ kind: "page", profile: "main", id: "3" }).hits).toEqual([
            { profile: "main", pageId: "0" },
        ]);
    });

    it("finds PROFILE steps from pages outside the profile only", () => {
        saveSteps("main", "0", ["PROFILE:work"]);
        saveSteps("work", "0", ["PROFILE:work"]);
        saveSteps("gaming", "1", ["PROFILE:work"]);

        expect(storage.scanReferences({ kind: "profile", name: "work" }).hits).toEqual([
            { profile: "gaming", pageId: "1" },
            { profile: "main", pageId: "0" },
        ]);
    });

    it("skips an unreadable page, keeps the other hits and reports partial", () => {
        saveSteps("main", "0", [], "github");
        saveSteps("main", "1", [], "github");
        fs.writeFileSync(path.join(dataDir, "profiles", "main", "2.json"), "{not json");
        saveSteps("work", "5", [], "github");

        expect(storage.scanReferences({ kind: "icon", name: "github" })).toEqual({
            hits: [
                { profile: "main", pageId: "0" },
                { profile: "main", pageId: "1" },
                { profile: "work", pageId: "5" },
            ],
            partial: true,
        });
    });

    it("reports itself whole when every page reads", () => {
        saveSteps("main", "0", [], "github");
        expect(storage.scanReferences({ kind: "icon", name: "github" }).partial).toBe(false);
    });
});

describe("StorageService library scan", () => {
    let dataDir = "";
    let storage: StorageService;

    beforeEach(() => {
        dataDir = tempDataDir();
        storage = new StorageService({ dataDir });
        storage.ensureLayout();
        vi.mocked(log.warn).mockClear();
    });

    afterEach(() => {
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    function artifactHash(profile: string, id: string, page: { buttons: Record<string, unknown> }) {
        const result = createPageArtifact(profile, id, page as never);
        if (!result.ok) {
            throw new Error(result.errors.join("; "));
        }
        return result.artifact.crc32;
    }

    it("walks profiles, pages and icons once with hashes and reference facts", () => {
        storage.createProfile("main");
        storage.createProfile("work");
        const mainPage = {
            buttons: {
                "0": {
                    imageName: "ghost",
                    click: ["CMD:hello:greet", "CMD:explorer.exe", "DELAY:5"],
                },
            },
        };
        storage.savePage("main", "0", mainPage as never);
        storage.savePage("main", "1", { buttons: {} });
        storage.savePage("work", "0", { buttons: {} });
        const png = Buffer.from([1, 2, 3]);
        fs.writeFileSync(path.join(storage.iconsDir(), "github.png"), png);

        const loadArtifact = vi.spyOn(storage, "loadPageArtifact");
        const listPages = vi.spyOn(storage, "listPages");

        const scan = storage.scanLibrary();

        expect(loadArtifact).toHaveBeenCalledTimes(3);
        expect(listPages).not.toHaveBeenCalled();
        expect(scan.pageErrors).toEqual([]);
        expect(scan.iconErrors).toEqual([]);
        expect(scan.referencedIcons).toEqual(["ghost"]);
        expect(scan.pluginCommands).toEqual(["hello:greet"]);
        function expectedBytes(
            profile: string,
            id: string,
            page: { buttons: Record<string, unknown> },
        ) {
            const result = createPageArtifact(profile, id, page as never);
            if (!result.ok) {
                throw new Error(result.errors.join("; "));
            }
            return new TextDecoder().decode(result.artifact.bytes);
        }

        expect(scan.pageArtifacts).toHaveLength(3);
        expect(
            scan.pageArtifacts.map((artifact) => ({
                identity: artifact.identity.identity,
                crc32: artifact.crc32,
                bytes: new TextDecoder().decode(artifact.bytes),
            })),
        ).toEqual([
            {
                identity: "main/0",
                crc32: artifactHash("main", "0", mainPage),
                bytes: expectedBytes("main", "0", mainPage),
            },
            {
                identity: "main/1",
                crc32: artifactHash("main", "1", { buttons: {} }),
                bytes: expectedBytes("main", "1", { buttons: {} }),
            },
            {
                identity: "work/0",
                crc32: artifactHash("work", "0", { buttons: {} }),
                bytes: expectedBytes("work", "0", { buttons: {} }),
            },
        ]);
        expect(scan.iconFiles).toEqual([
            {
                name: "github",
                bytes: new Uint8Array(png),
            },
        ]);
        expect(Object.isFrozen(scan)).toBe(true);
        expect(Object.isFrozen(scan.pageArtifacts)).toBe(true);
        expect(scan.pageIndex.get("main/0")?.crc32).toBe(artifactHash("main", "0", mainPage));
        expect(scan.iconIndex.get("github")?.bytes).toEqual(new Uint8Array(png));
        expect(scan.inventory).toEqual({
            profiles: [
                {
                    name: "main",
                    pages: [
                        {
                            id: "0",
                            mtimeMs: expect.any(Number),
                            hash: artifactHash("main", "0", mainPage),
                        },
                        {
                            id: "1",
                            mtimeMs: expect.any(Number),
                            hash: artifactHash("main", "1", { buttons: {} }),
                        },
                    ],
                },
                {
                    name: "work",
                    pages: [
                        {
                            id: "0",
                            mtimeMs: expect.any(Number),
                            hash: artifactHash("work", "0", { buttons: {} }),
                        },
                    ],
                },
            ],
            icons: [{ name: "github", hash: crc32Upload(new Uint8Array(png)) }],
        });
    });

    it("reads each icon file once during the scan", () => {
        storage.createProfile("main");
        const png = Buffer.from([4, 5, 6]);
        const iconPath = path.join(storage.iconsDir(), "github.png");
        fs.writeFileSync(iconPath, png);
        const original = fs.readFileSync.bind(fs);
        const reads: string[] = [];
        const spy = vi.spyOn(fs, "readFileSync").mockImplementation(((
            ...args: Parameters<typeof fs.readFileSync>
        ) => {
            reads.push(String(args[0]));
            return original(...args);
        }) as typeof fs.readFileSync);

        try {
            const scan = storage.scanLibrary();

            expect(reads.filter((file) => file === iconPath)).toHaveLength(1);
            expect(scan.inventory.icons).toEqual([
                { name: "github", hash: crc32Upload(new Uint8Array(png)) },
            ]);
            expect(scan.iconFiles).toEqual([{ name: "github", bytes: new Uint8Array(png) }]);
        } finally {
            spy.mockRestore();
        }
    });

    it("keeps an unreadable page with an unknown hash and records the error", () => {
        storage.createProfile("main");
        fs.writeFileSync(path.join(dataDir, "profiles", "main", "0.json"), "{not json");
        fs.writeFileSync(path.join(dataDir, "profiles", "main", "1.json"), '{"buttons":{}}');
        fs.writeFileSync(path.join(dataDir, "profiles", "main", "2.json"), '{"buttons":{"99":{}}}');

        const scan = storage.scanLibrary();

        expect(scan.inventory.profiles).toEqual([
            {
                name: "main",
                pages: [
                    { id: "0", mtimeMs: expect.any(Number) },
                    { id: "1", mtimeMs: expect.any(Number), hash: expect.any(Number) },
                    { id: "2", mtimeMs: expect.any(Number) },
                ],
            },
        ]);
        expect(scan.pageErrors.map((error) => `${error.profile}/${error.id}`)).toEqual([
            "main/0",
            "main/2",
        ]);
        expect(scan.pageErrors[0].message).toContain("could not be read");
        expect(scan.pageErrors[1].message).toContain("is invalid");
        expect(vi.mocked(log.warn)).toHaveBeenCalledWith(expect.stringContaining("main/0.json"));
        expect(vi.mocked(log.warn)).toHaveBeenCalledWith(expect.stringContaining("main/2.json"));
    });

    it("records an icon that cannot be hashed without failing the scan", () => {
        storage.createProfile("main");
        fs.writeFileSync(path.join(storage.iconsDir(), "CON.png"), Buffer.from([1]));
        fs.writeFileSync(path.join(storage.iconsDir(), "good.png"), Buffer.from([2]));

        const scan = storage.scanLibrary();

        expect(scan.inventory.icons).toEqual([
            { name: "CON", hash: null },
            { name: "good", hash: crc32Upload(Uint8Array.from([2])) },
        ]);
        expect(scan.iconErrors).toHaveLength(1);
        expect(scan.iconErrors[0].name).toBe("CON");
        expect(vi.mocked(log.warn)).toHaveBeenCalledWith(expect.stringContaining('icon "CON"'));
    });

    it("fails the whole scan when profiles cannot be listed", () => {
        const original = fs.readdirSync.bind(fs);
        const profilesDir = path.join(dataDir, "profiles");
        const readdir = vi.spyOn(fs, "readdirSync").mockImplementation(((
            ...args: Parameters<typeof fs.readdirSync>
        ) => {
            if (String(args[0]) === profilesDir) {
                throw new Error("EACCES");
            }
            return original(...args);
        }) as typeof fs.readdirSync);

        try {
            expect(() => storage.scanLibrary()).toThrow(
                /The library could not be read \(profile list\): EACCES/,
            );
        } finally {
            readdir.mockRestore();
        }
    });
});

describe("StorageService page use case and notices", () => {
    let dataDir = "";
    let storage: StorageService;
    let notify: ReturnType<typeof vi.fn<(toast: ToastPayload) => void>>;

    beforeEach(() => {
        dataDir = tempDataDir();
        notify = vi.fn<(toast: ToastPayload) => void>();
        storage = new StorageService({ dataDir, notify });
        storage.ensureLayout();
        storage.createProfile("main");
        notify.mockClear();
    });

    afterEach(() => {
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it("validates, canonicalises and warns about dropped actions without blocking", () => {
        const page = {
            buttons: {
                "2": { label: "Run", click: ["NOPE:x", "HID_KEY:A"] },
            },
        };
        storage.savePageFromEditor("main", "3", page);

        const saved = storage.loadPage("main", "3");
        expect(saved).toEqual({ buttons: { "2": { click: ["HID_KEY:A"], label: "Run" } } });
        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify).toHaveBeenCalledWith({
            level: "warning",
            message: expect.stringContaining("Saved with dropped actions:"),
        });
    });

    it("refuses a structurally invalid page and notifies once", () => {
        expect(() =>
            storage.savePageFromEditor("main", "1", { buttons: { "99": {} } } as never),
        ).toThrow(/Page config is invalid/);
        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify).toHaveBeenCalledWith({
            level: "error",
            message: expect.stringContaining("Page config is invalid"),
        });
    });

    it("emits an error toast for a failed storage use case without one for success", () => {
        storage.savePage("main", "0", { buttons: {} });
        expect(notify).not.toHaveBeenCalled();

        expect(() => storage.createProfile("main")).toThrow(/already exists/);
        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify).toHaveBeenCalledWith({
            level: "error",
            message: expect.stringContaining("Profile already exists"),
        });
    });

    it("keeps library scan failures out of the toast policy", () => {
        fs.writeFileSync(path.join(dataDir, "profiles", "main", "0.json"), "{not json");

        const scan = storage.scanLibrary();

        expect(scan.pageErrors).toHaveLength(1);
        expect(notify).not.toHaveBeenCalled();
    });

    it("notifies a failed save while an async export dialog is still open", async () => {
        let resolveExport!: (value: string | null) => void;
        const exportingStorage = new StorageService({
            dataDir,
            notify,
            dialogs: {
                pickExportDirectory: () =>
                    new Promise<string | null>((resolve) => {
                        resolveExport = resolve;
                    }),
                pickImportDirectory: async () => null,
            },
        });
        notify.mockClear();

        const exporting = exportingStorage.exportProfile("main");
        expect(() =>
            exportingStorage.savePageFromEditor("main", "1", { buttons: { "99": {} } } as never),
        ).toThrow(/Page config is invalid/);
        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify).toHaveBeenCalledWith({
            level: "error",
            message: expect.stringContaining("Page config is invalid"),
        });

        const destination = path.join(dataDir, "exported");
        resolveExport(destination);
        await expect(exporting).resolves.toEqual({ path: destination });
    });
});

describe("StorageService page names and duplication", () => {
    let dataDir = "";
    let storage: StorageService;

    beforeEach(() => {
        dataDir = tempDataDir();
        storage = new StorageService({ dataDir });
        storage.ensureLayout();
        storage.createProfile("main");
    });

    afterEach(() => {
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it("round-trips a page name through save, list, scan and references", () => {
        storage.savePageFromEditor("main", "0", {
            name: "  Focus\nRoom  ",
            buttons: { "0": { label: "Go", click: ["PAGE:2"] } },
        });
        storage.savePage("main", "2", { name: "Media", buttons: {} });
        storage.savePage("main", "3", { buttons: { "0": { label: "Back", click: ["PAGE:0"] } } });

        expect(storage.loadPage("main", "0").name).toBe("Focus Room");
        const listed = storage.listPages("main");
        expect(listed.find((page) => page.id === "0")?.name).toBe("Focus Room");
        expect(listed.find((page) => page.id === "2")?.name).toBe("Media");
        expect(listed.find((page) => page.id === "3")?.name).toBeUndefined();

        const artifact = storage.loadPageArtifact("main", "0");
        expect(new TextDecoder().decode(artifact.bytes)).toContain('"name":"Focus Room"');

        const scan = storage.scanLibrary();
        const pages = scan.inventory.profiles[0]!.pages;
        expect(pages.find((page) => page.id === "0")?.name).toBe("Focus Room");
        expect(pages.find((page) => page.id === "3")?.name).toBeUndefined();

        expect(storage.scanReferences({ kind: "page", profile: "main", id: "2" })).toEqual({
            hits: [{ profile: "main", pageId: "0", pageName: "Focus Room" }],
            partial: false,
        });
        expect(storage.scanReferences({ kind: "page", profile: "main", id: "0" }).hits).toEqual([
            { profile: "main", pageId: "3" },
        ]);
    });

    it("copies a page byte for byte into the smallest free id", () => {
        storage.savePage("main", "1", { buttons: {} });
        const raw =
            '{"name":"Focus","extra":true,"buttons":{"0":{"click":["NOPE:x","PAGE:2"],"label":"Go"}}}\n';
        const sourceFile = path.join(dataDir, "profiles", "main", "0.json");
        fs.writeFileSync(sourceFile, raw);

        const meta = storage.duplicatePage("main", "0");

        expect(meta.id).toBe("2");
        expect(meta.name).toBe("Focus");
        expect(meta.hash).toBe(storage.loadPageArtifact("main", "2").crc32);
        const duplicateFile = path.join(dataDir, "profiles", "main", "2.json");
        expect(fs.readFileSync(duplicateFile, "utf8")).toBe(raw);
        expect(fs.readFileSync(sourceFile, "utf8")).toBe(raw);
        expect(meta.mtimeMs).toEqual(expect.any(Number));
    });

    it("refuses a missing or invalid source without writing another page", () => {
        const before = fs.readdirSync(path.join(dataDir, "profiles", "main"));
        expect(() => storage.duplicatePage("main", "5")).toThrow(/Page not found/);
        expect(fs.readdirSync(path.join(dataDir, "profiles", "main"))).toEqual(before);

        fs.writeFileSync(path.join(dataDir, "profiles", "main", "6.json"), "{not json");
        expect(() => storage.duplicatePage("main", "6")).toThrow(/not valid JSON/);
        fs.writeFileSync(path.join(dataDir, "profiles", "main", "7.json"), '{"buttons":[]}');
        expect(() => storage.duplicatePage("main", "7")).toThrow(/invalid shape/);
        expect(fs.existsSync(path.join(dataDir, "profiles", "main", "8.json"))).toBe(false);
    });

    it("refuses to duplicate when all 256 page ids are used", () => {
        for (let id = 0; id < 256; id++) {
            fs.writeFileSync(
                path.join(dataDir, "profiles", "main", `${id}.json`),
                '{"buttons":{}}',
            );
        }
        expect(() => storage.duplicatePage("main", "0")).toThrow(
            "This profile already has 256 pages, the maximum.",
        );
    });

    it("keeps a page name through export and import", async () => {
        const exporting = new StorageService({
            dataDir,
            dialogs: {
                async pickExportDirectory() {
                    return path.join(dataDir, "exported");
                },
                async pickImportDirectory() {
                    return path.join(dataDir, "exported");
                },
            },
        });
        exporting.savePage("main", "0", { name: "Focus", buttons: {} });
        await exporting.exportProfile("main");
        const imported = await exporting.importProfile();
        expect(imported?.name).toBe("exported");
        expect(storage.listPages("exported")[0]?.name).toBe("Focus");
    });
});

describe("PAGE_FILE_PATTERN", () => {
    it("extracts the leading digits as the id", () => {
        expect(PAGE_FILE_PATTERN.exec("0.json")?.[1]).toBe("0");
        expect(PAGE_FILE_PATTERN.exec("12.json")?.[1]).toBe("12");
        expect(PAGE_FILE_PATTERN.exec("007.json")?.[1]).toBe("007");
        expect(PAGE_FILE_PATTERN.exec("page.json")).toBeNull();
        expect(PAGE_FILE_PATTERN.exec(".json")).toBeNull();
    });
});
