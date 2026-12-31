import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import log from "electron-log/main";
import type { Crc32, PageConfig, PageMeta, ProfileMeta } from "@shared/types";
import { PAGE_FILENAME_PATTERN, isValidPageId, pageIdFromFilename } from "@shared/protocol";
import { emptyPageConfig, serializePageConfig, validatePageConfig } from "@shared/schema";
import { createPageArtifact, type PageArtifact } from "@shared/artifact";
import { nextPageId } from "@shared/pages";
import { iconBaseName } from "@shared/icons";
import { isPathSafeName, resolveEntityName } from "@shared/names";
import { mergeAppSettings, sanitizeAppSettings } from "@shared/settings";
import type { AppSettings } from "@shared/settings";
import type { ReferenceHit, ReferenceQuery, ReferenceScanResult } from "@shared/ipc";
import { isPluginHandle } from "@shared/plugins";
import { crc32Upload } from "@shared/crc32";
import type {
    LibraryIconError,
    LibraryPageError,
    LocalIconSummary,
    LocalPageSummary,
    LocalProfileSummary,
} from "@shared/deckSnapshot";
import {
    createLibrarySnapshot,
    type LibraryIconFile,
    type LibrarySnapshot,
} from "./LibrarySnapshot";
import { errorText, type ToastNotifier } from "./NotificationPort";

export const DATA_DIR_ENV = "LUCYD_DECK_DATA_DIR";
export const APP_DIR_NAME = "LucydDeck";

export const SUB_DIRS = ["profiles", "icons", "plugins", "tools", "logs"] as const;
export const PROFILES_DIR = "profiles";
export const SETTINGS_FILE = "settings.json";

/** Which plugins are disabled. A handle absent from the file is enabled. */
export const PLUGINS_FILE = "plugins.json";

/** Persisted app-level settings (kept outside the profile dirs). */
export interface StorageSettings {
    /** Name of the profile to open on boot; absent = first profile. */
    defaultProfile?: string;
    /** Appearance + window preferences (`shared/settings.ts` shape, untrusted). */
    app?: unknown;
    /** Whether the one-time background hint has been shown. Main-internal. */
    trayHintSeen?: boolean;
}

/** @deprecated Use `PAGE_FILENAME_PATTERN` from `@shared/protocol` (single source). */
export const PAGE_FILE_PATTERN = PAGE_FILENAME_PATTERN;

export type PlatformName = string;

export interface ResolveDataDirOptions {
    platform?: PlatformName;
    env?: Record<string, string | undefined>;
    homeDir?: string;
}

/**
 * Resolve the application data directory.
 *
 * Order:
 * 1. `LUCYD_DECK_DATA_DIR` env override (used by tests and power users).
 * 2. Per-platform default:
 *    - Windows: `%APPDATA%\LucydDeck\`
 *    - Linux: `$XDG_CONFIG_HOME|~/.config` + `/LucydDeck/`
 *    - macOS: `~/Library/Application Support/LucydDeck/`
 */
export function resolveDataDir(options: ResolveDataDirOptions = {}): string {
    const env = options.env ?? process.env;
    const override = env[DATA_DIR_ENV];
    if (override && override.trim() !== "") {
        return path.resolve(override);
    }

    const platform = options.platform ?? process.platform;
    const homeDir = options.homeDir ?? os.homedir();

    switch (platform) {
        case "win32": {
            const appData = env.APPDATA ?? path.join(homeDir, "AppData", "Roaming");
            return path.join(appData, APP_DIR_NAME);
        }
        case "darwin":
            return path.join(homeDir, "Library", "Application Support", APP_DIR_NAME);
        default: {
            const configHome =
                env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim() !== ""
                    ? env.XDG_CONFIG_HOME
                    : path.join(homeDir, ".config");
            return path.join(configHome, APP_DIR_NAME);
        }
    }
}

export class StorageError extends Error {}

export interface StorageDialogs {
    /** Returns the destination directory the user picked, or null if cancelled. */
    pickExportDirectory: (defaultName: string) => Promise<string | null>;
    /** Returns the source directory the user picked, or null if cancelled. */
    pickImportDirectory: () => Promise<string | null>;
}

export interface StorageServiceOptions {
    /** Injectable data dir (defaults to resolveDataDir()). */
    dataDir?: string;
    /** Injectable dialog handles for the export/import flows. */
    dialogs?: StorageDialogs;
    /** User-visible notices owned by the storage use cases. */
    notify?: ToastNotifier;
}

export class StorageService {
    readonly dataDir: string;
    private readonly dialogs?: StorageDialogs;
    private readonly notify?: ToastNotifier;

    constructor(options: StorageServiceOptions = {}) {
        this.dataDir = options.dataDir ?? resolveDataDir();
        this.dialogs = options.dialogs;
        this.notify = options.notify;
    }

    private runUseCase<T>(run: () => T): T {
        try {
            return run();
        } catch (error) {
            this.notify?.({ level: "error", message: errorText(error) });
            throw error;
        }
    }

    private async runAsyncUseCase<T>(run: () => Promise<T>): Promise<T> {
        try {
            return await run();
        } catch (error) {
            this.notify?.({ level: "error", message: errorText(error) });
            throw error;
        }
    }

    /** Create `profiles/ icons/ plugins/ tools/ logs/` under the data dir. */
    ensureLayout(): void {
        fs.mkdirSync(this.dataDir, { recursive: true });
        for (const sub of SUB_DIRS) {
            fs.mkdirSync(path.join(this.dataDir, sub), { recursive: true });
        }
        log.info(`[storage] layout ensured: ${this.dataDir}`);
    }

    /** Absolute path of the `icons/` directory. */
    iconsDir(): string {
        return path.join(this.dataDir, "icons");
    }

    /**
     * Absolute path of `<iconsDir>/<base>.png` after validating the base name.
     * Throws `StorageError` for a name that is not a safe path component.
     */
    iconFilePath(name: string): string {
        const base = iconBaseName(name);
        if (!isPathSafeName(base)) {
            throw new StorageError(`Invalid icon name: "${base}"`);
        }
        return path.join(this.iconsDir(), `${base}.png`);
    }

    /** Read one icon file once and hash the exact bytes read. */
    private readIconData(file: string): { bytes: Uint8Array; hash: Crc32 } {
        const bytes = new Uint8Array(fs.readFileSync(file));
        return { bytes, hash: crc32Upload(bytes) };
    }

    /** List stored `icons/*.png` as `{name (base), path}`, sorted by name. */
    listIconFiles(): Array<{ name: string; path: string }> {
        const dir = this.iconsDir();
        if (!fs.existsSync(dir)) {
            return [];
        }
        return fs
            .readdirSync(dir, { withFileTypes: true })
            .filter((entry) => entry.isFile() && /\.png$/i.test(entry.name))
            .map((entry) => ({
                name: iconBaseName(entry.name),
                path: path.join(dir, entry.name),
            }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    /**
     * Delete one stored icon. The library copy must be ours to remove, so a
     * missing file is an error, like a missing page.
     */
    deleteIcon(name: string): void {
        const file = this.iconFilePath(name);
        if (!fs.existsSync(file)) {
            throw new StorageError(`Icon not found: "${iconBaseName(name)}"`);
        }
        fs.rmSync(file);
        log.info(`[storage] icon deleted: ${iconBaseName(name)}`);
    }

    // --- Profiles -------------------------------------------------------

    /** Read `settings.json`; returns `{}` when missing or unreadable. */
    readSettings(): StorageSettings {
        const file = path.join(this.dataDir, SETTINGS_FILE);
        if (!fs.existsSync(file)) {
            return {};
        }
        try {
            const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
            return typeof parsed === "object" && parsed !== null ? (parsed as StorageSettings) : {};
        } catch {
            log.warn(`[storage] unreadable settings file: ${file}`);
            return {};
        }
    }

    /** Write `settings.json` (pretty-printed, trailing newline). */
    writeSettings(settings: StorageSettings): void {
        fs.mkdirSync(this.dataDir, { recursive: true });
        fs.writeFileSync(
            path.join(this.dataDir, SETTINGS_FILE),
            JSON.stringify(settings, null, 2) + "\n",
        );
    }

    /** Normalized app settings from `settings.json` (defaults when absent). */
    getAppSettings(): AppSettings {
        const { app } = this.readSettings();
        return sanitizeAppSettings(app);
    }

    /**
     * Merge a partial settings update into `settings.json` and return the
     * normalized result. Invalid fields fall back to the current/default value;
     * `defaultProfile` and any future keys are preserved.
     */
    setAppSettings(patch: unknown): AppSettings {
        const settings = this.readSettings();
        const next = mergeAppSettings(this.getAppSettings(), patch);
        settings.app = next;
        this.writeSettings(settings);
        log.info(
            `[storage] settings updated: theme=${next.theme} accent=${next.accent} ` +
                `window=${next.window.width}x${next.window.height} ` +
                `launchAtLogin=${next.launchAtLogin}`,
        );
        return next;
    }

    /** Whether the one-time tray hint notification has already been shown. */
    hasTrayHintSeen(): boolean {
        return this.readSettings().trayHintSeen === true;
    }

    /** Persist that the one-time tray hint notification was shown. */
    markTrayHintSeen(): void {
        const settings = this.readSettings();
        if (settings.trayHintSeen === true) {
            return;
        }
        settings.trayHintSeen = true;
        this.writeSettings(settings);
        log.info("[storage] tray hint marked as seen");
    }

    /** Absolute path of the `logs/` directory. */
    logsDir(): string {
        return path.join(this.dataDir, "logs");
    }

    // --- Plugins --------------------------------------------------------

    /** Absolute path of the `plugins/` directory. */
    pluginsDir(): string {
        return path.join(this.dataDir, "plugins");
    }

    /** Absolute path of `plugins/<handle>/`; throws for an invalid handle. */
    pluginDir(handle: string): string {
        if (!isPluginHandle(handle)) {
            throw new StorageError(`Invalid plugin handle: "${handle}"`);
        }
        return path.join(this.pluginsDir(), handle);
    }

    /** Absolute path of `plugins/<handle>/config.json`. */
    pluginConfigPath(handle: string): string {
        return path.join(this.pluginDir(handle), "config.json");
    }

    /**
     * Disabled handles from `plugins.json`. A missing file means every
     * installed plugin is enabled; malformed entries are ignored.
     */
    readPluginEnabled(): Record<string, boolean> {
        const file = path.join(this.dataDir, PLUGINS_FILE);
        if (!fs.existsSync(file)) {
            return {};
        }
        try {
            const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
            if (typeof parsed !== "object" || parsed === null) {
                return {};
            }
            const enabled = (parsed as { enabled?: unknown }).enabled;
            if (typeof enabled !== "object" || enabled === null) {
                return {};
            }
            const result: Record<string, boolean> = {};
            for (const [handle, value] of Object.entries(enabled as Record<string, unknown>)) {
                if (isPluginHandle(handle) && typeof value === "boolean") {
                    result[handle] = value;
                }
            }
            return result;
        } catch {
            log.warn(`[storage] unreadable plugins file: ${file}`);
            return {};
        }
    }

    /** True unless `plugins.json` marks the handle disabled. */
    isPluginEnabled(handle: string): boolean {
        if (!isPluginHandle(handle)) {
            throw new StorageError(`Invalid plugin handle: "${handle}"`);
        }
        return this.readPluginEnabled()[handle] !== false;
    }

    /** Persist one plugin's enabled state; install starts a plugin enabled. */
    setPluginEnabled(handle: string, enabled: boolean): void {
        if (!isPluginHandle(handle)) {
            throw new StorageError(`Invalid plugin handle: "${handle}"`);
        }
        const states = this.readPluginEnabled();
        if (enabled) {
            delete states[handle];
        } else {
            states[handle] = false;
        }
        this.writePluginEnabled(states);
        log.info(`[storage] plugin ${handle} ${enabled ? "enabled" : "disabled"}`);
    }

    /** Drop a removed plugin's entry from `plugins.json`. */
    removePluginEnabled(handle: string): void {
        const states = this.readPluginEnabled();
        if (!Object.prototype.hasOwnProperty.call(states, handle)) {
            return;
        }
        delete states[handle];
        this.writePluginEnabled(states);
    }

    private writePluginEnabled(states: Record<string, boolean>): void {
        fs.mkdirSync(this.dataDir, { recursive: true });
        fs.writeFileSync(
            path.join(this.dataDir, PLUGINS_FILE),
            JSON.stringify({ enabled: states }, null, 2) + "\n",
        );
    }

    /** Persisted default profile name, or `null` when unset/invalid. */
    getDefaultProfile(): string | null {
        return this.runUseCase(() => this.getDefaultProfileCore());
    }

    private getDefaultProfileCore(): string | null {
        const { defaultProfile } = this.readSettings();
        if (typeof defaultProfile !== "string" || !isPathSafeName(defaultProfile)) {
            return null;
        }
        return fs.existsSync(this.profileDir(defaultProfile)) ? defaultProfile : null;
    }

    /** Set (or clear with `null`) the persistent default profile. */
    setDefaultProfile(name: string | null): void {
        this.runUseCase(() => this.setDefaultProfileCore(name));
    }

    private setDefaultProfileCore(name: string | null): void {
        const settings = this.readSettings();
        if (name === null) {
            delete settings.defaultProfile;
        } else {
            if (!isPathSafeName(name)) {
                throw new StorageError(`Invalid profile name: "${name}"`);
            }
            if (!fs.existsSync(this.profileDir(name))) {
                throw new StorageError(`Profile not found: "${name}"`);
            }
            settings.defaultProfile = name;
        }
        this.writeSettings(settings);
        log.info(`[storage] default profile: ${name ?? "(none)"}`);
    }

    listProfiles(): ProfileMeta[] {
        return this.runUseCase(() => this.listProfilesCore());
    }

    private listProfilesCore(): ProfileMeta[] {
        const profilesDir = this.profilesDir();
        if (!fs.existsSync(profilesDir)) {
            return [];
        }
        const defaultProfile = this.getDefaultProfileCore();
        return fs
            .readdirSync(profilesDir, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && isPathSafeName(entry.name))
            .map((entry) => ({
                name: entry.name,
                isDefault: entry.name === defaultProfile,
            }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    createProfile(name: string): ProfileMeta {
        return this.runUseCase(() => this.createProfileCore(name));
    }

    private createProfileCore(name: string): ProfileMeta {
        const sanitized = this.resolveNewProfileName(name);
        const dir = this.profileDir(sanitized);
        if (fs.existsSync(dir)) {
            throw new StorageError(`Profile already exists: "${sanitized}"`);
        }
        fs.mkdirSync(dir, { recursive: true });
        // Every profile starts with one page; write it the way a page save
        // does, so the listing and the file agree from the first read.
        this.savePage(sanitized, "0", serializePageConfig(emptyPageConfig()));
        log.info(`[storage] profile created: ${sanitized}`);
        return { name: sanitized };
    }

    renameProfile(oldName: string, newName: string): ProfileMeta {
        return this.runUseCase(() => this.renameProfileCore(oldName, newName));
    }

    private renameProfileCore(oldName: string, newName: string): ProfileMeta {
        if (!isPathSafeName(oldName)) {
            throw new StorageError(`Invalid profile name: "${oldName}"`);
        }
        const sanitized = this.resolveNewProfileName(newName);
        const oldDir = this.profileDir(oldName);
        if (!fs.existsSync(oldDir)) {
            throw new StorageError(`Profile not found: "${oldName}"`);
        }
        const newDir = this.profileDir(sanitized);
        if (fs.existsSync(newDir)) {
            throw new StorageError(`Profile already exists: "${sanitized}"`);
        }
        fs.renameSync(oldDir, newDir);
        if (this.readSettings().defaultProfile === oldName) {
            this.setDefaultProfileCore(sanitized);
        }
        log.info(`[storage] profile renamed: ${oldName} -> ${sanitized}`);
        return { name: sanitized };
    }

    deleteProfile(name: string): void {
        if (!isPathSafeName(name)) {
            throw new StorageError(`Invalid profile name: "${name}"`);
        }
        const dir = this.profileDir(name);
        if (!fs.existsSync(dir)) {
            throw new StorageError(`Profile not found: "${name}"`);
        }
        fs.rmSync(dir, { recursive: true, force: true });
        if (this.readSettings().defaultProfile === name) {
            const settings = this.readSettings();
            delete settings.defaultProfile;
            this.writeSettings(settings);
        }
        log.info(`[storage] profile deleted: ${name}`);
    }

    /** List page ids of a profile. Page files match `^[0-9]+\.json$`; the id is the leading digits. */
    listPages(profile: string): PageMeta[] {
        return this.runUseCase(() => this.listPagesCore(profile));
    }

    private listPagesCore(profile: string): PageMeta[] {
        this.assertProfileExists(profile);
        const dir = this.profileDir(profile);
        return fs
            .readdirSync(dir, { withFileTypes: true })
            .filter((entry) => entry.isFile())
            .map((entry) => ({ entry, id: pageIdFromFilename(entry.name) }))
            .filter((item) => item.id !== null)
            .map((item) => {
                // An invalid or unreadable page still lists, just without a
                // hash, so the sync does not mistake it for a device-only page.
                const artifact = this.pageArtifactOrNull(profile, item.id!);
                const meta: PageMeta = {
                    id: item.id!,
                    mtimeMs: safeMtimeMs(path.join(dir, item.entry.name)),
                };
                if (artifact !== null) {
                    meta.hash = artifact.crc32;
                    if (artifact.page.name !== undefined) {
                        meta.name = artifact.page.name;
                    }
                }
                return meta;
            })
            .sort((a, b) => Number(a.id) - Number(b.id));
    }

    /**
     * Walk the library once and return everything inventory, planning and
     * execution need: page/icon hashes, references, any page/icon that could
     * not be read, and the source artifacts from that same read. A page file is
     * read and hashed once (through its artifact), and an icon file is read and
     * hashed once; no `listPages()` pass runs first, so nothing is read or
     * hashed twice. No cache.
     *
     * Failing to list profiles or pages aborts the whole scan; an individual
     * unreadable page stays in the inventory with an unknown hash and records
     * an error so planning can fail closed.
     */
    scanLibrary(): LibrarySnapshot {
        return this.scanLibraryCore();
    }

    private scanLibraryCore(): LibrarySnapshot {
        let profileNames: string[];
        try {
            profileNames = this.listProfilesCore().map((profile) => profile.name);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new StorageError(`The library could not be read (profile list): ${message}`);
        }

        const referencedIcons = new Set<string>();
        const pluginCommands = new Set<string>();
        const pageErrors: LibraryPageError[] = [];
        const pageArtifacts: PageArtifact[] = [];
        const profiles: LocalProfileSummary[] = [];

        for (const name of profileNames) {
            const dir = this.profileDir(name);
            let entries: fs.Dirent[];
            try {
                entries = fs.readdirSync(dir, { withFileTypes: true });
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                throw new StorageError(
                    `The library could not be read (pages of "${name}"): ${message}`,
                );
            }

            const pageFiles = entries
                .filter((entry) => entry.isFile())
                .map((entry) => ({ entry, id: pageIdFromFilename(entry.name) }))
                .filter((item): item is { entry: fs.Dirent; id: string } => item.id !== null)
                .sort((a, b) => Number(a.id) - Number(b.id));

            const pages: LocalPageSummary[] = [];
            for (const { entry, id } of pageFiles) {
                const file = path.join(dir, entry.name);
                const mtimeMs = safeMtimeMs(file);
                try {
                    const artifact = this.loadPageArtifact(name, id);
                    pageArtifacts.push(artifact);
                    for (const button of Object.values(artifact.page.buttons)) {
                        if (button.imageName) {
                            referencedIcons.add(button.imageName);
                        }
                        for (const step of button.click) {
                            if (step.startsWith("CMD:")) {
                                const body = step.slice("CMD:".length);
                                const separator = body.indexOf(":");
                                // Only a well-formed handle:command is a plugin
                                // step; a legacy `CMD:explorer.exe` has no plugin.
                                if (separator > 0 && isPluginHandle(body.slice(0, separator))) {
                                    pluginCommands.add(body);
                                }
                            }
                        }
                    }
                    const summary: LocalPageSummary = {
                        id,
                        mtimeMs,
                        hash: artifact.crc32,
                    };
                    if (artifact.page.name !== undefined) {
                        summary.name = artifact.page.name;
                    }
                    pages.push(summary);
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    pageErrors.push({ profile: name, id, message });
                    log.warn(`[storage] library scan skipped ${name}/${id}.json: ${message}`);
                    pages.push({ id, mtimeMs });
                }
            }
            profiles.push({ name, pages });
        }

        const icons: LocalIconSummary[] = [];
        const iconErrors: LibraryIconError[] = [];
        const iconFiles: LibraryIconFile[] = [];
        let iconEntries: Array<{ name: string; path: string }>;
        try {
            iconEntries = this.listIconFiles();
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new StorageError(`The library could not be read (icon list): ${message}`);
        }
        for (const icon of iconEntries) {
            try {
                const { bytes, hash } = this.readIconData(this.iconFilePath(icon.name));
                icons.push({ name: icon.name, hash });
                iconFiles.push({ name: icon.name, bytes });
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                iconErrors.push({ name: icon.name, message });
                log.warn(`[storage] library scan skipped icon "${icon.name}": ${message}`);
                icons.push({ name: icon.name, hash: null });
            }
        }

        return createLibrarySnapshot({
            inventory: { profiles, icons },
            referencedIcons: [...referencedIcons],
            pluginCommands: [...pluginCommands],
            pageErrors,
            iconErrors,
            pageArtifacts,
            iconFiles,
        });
    }

    /**
     * Find every library page that references an icon, a page or a profile.
     *
     * The renderer only holds the active profile, so this walks all profiles in
     * the main process. One hit per referencing page. An unreadable or invalid
     * page is skipped and logged; the response reports itself partial so the
     * delete dialog can say the list may be incomplete.
     */
    scanReferences(query: ReferenceQuery): ReferenceScanResult {
        return this.runUseCase(() => this.scanReferencesCore(query));
    }

    private scanReferencesCore(query: ReferenceQuery): ReferenceScanResult {
        const hits: ReferenceHit[] = [];
        let partial = false;
        for (const profile of this.listProfilesCore()) {
            // A page reference only counts inside the page's own profile, and
            // a profile reference never counts the pages that go with it.
            if (query.kind === "page" && profile.name !== query.profile) {
                continue;
            }
            if (query.kind === "profile" && profile.name === query.name) {
                continue;
            }
            for (const page of this.listPagesCore(profile.name)) {
                // The page being deleted is not a reference to itself; naming it
                // would be noise in the confirmation.
                if (query.kind === "page" && page.id === query.id) {
                    continue;
                }
                let config: PageConfig;
                try {
                    config = this.loadPageCore(profile.name, page.id);
                } catch (error) {
                    partial = true;
                    log.warn(
                        `[storage] reference scan skipped ${profile.name}/${page.id}.json: ${String(
                            error,
                        )}`,
                    );
                    continue;
                }
                if (pageReferences(config, query)) {
                    const hit: ReferenceHit = { profile: profile.name, pageId: page.id };
                    if (page.name !== undefined) {
                        hit.pageName = page.name;
                    }
                    hits.push(hit);
                }
            }
        }
        hits.sort(
            (a, b) => a.profile.localeCompare(b.profile) || Number(a.pageId) - Number(b.pageId),
        );
        return { hits, partial };
    }

    // --- Pages ----------------------------------------------------------

    loadPage(profile: string, id: string): PageConfig {
        return this.runUseCase(() => this.loadPageCore(profile, id));
    }

    private loadPageCore(profile: string, id: string): PageConfig {
        this.assertProfileExists(profile);
        this.assertPageId(id);
        const file = this.pageFile(profile, id);
        if (!fs.existsSync(file)) {
            throw new StorageError(`Page not found: "${profile}/${id}"`);
        }
        const raw = fs.readFileSync(file, "utf8");
        let parsed: unknown;
        try {
            parsed = JSON.parse(raw);
        } catch {
            throw new StorageError(`Page is not valid JSON: "${profile}/${id}"`);
        }
        if (!isPageConfig(parsed)) {
            throw new StorageError(`Page has an invalid shape: "${profile}/${id}"`);
        }
        return parsed;
    }

    /**
     * Save one page request from the editor: validate the page, canonicalise
     * it, warn about dropped invalid action steps without blocking, and write
     * the canonical config. Invalid page shapes are refused before writing.
     */
    savePageFromEditor(profile: string, id: string, page: PageConfig): void {
        this.runUseCase(() => {
            const validation = validatePageConfig(page);
            if (!validation.ok) {
                throw new StorageError(
                    `Page config is invalid: ${
                        validation.errors.join("; ") || "unknown validation error"
                    }`,
                );
            }
            if (validation.errors.length > 0) {
                // Invalid actions are dropped (firmware behavior); warn without
                // blocking the save so pre-existing/imported pages stay editable.
                this.notify?.({
                    level: "warning",
                    message: `Saved with dropped actions: ${validation.errors.join("; ")}`,
                });
            }
            this.savePage(profile, id, serializePageConfig(validation.page));
        });
    }

    savePage(profile: string, id: string, page: PageConfig): void {
        this.assertProfileExists(profile);
        this.assertPageId(id);
        if (!isPageConfig(page)) {
            throw new StorageError("Page config has an invalid shape");
        }
        fs.writeFileSync(this.pageFile(profile, id), JSON.stringify(page, null, 2) + "\n");
        log.info(`[storage] page saved: ${profile}/${id}`);
    }

    /**
     * Copy one page into the next free page id as an untouched byte copy.
     * Only the page shape is checked, so keys, labels, colours, actions,
     * icon references, the page name and unknown top-level fields all carry
     * over unchanged. The source is never modified; a missing or invalid
     * source writes nothing.
     */
    duplicatePage(profile: string, sourceId: string): PageMeta {
        return this.runUseCase(() => this.duplicatePageCore(profile, sourceId));
    }

    private duplicatePageCore(profile: string, sourceId: string): PageMeta {
        this.assertProfileExists(profile);
        this.assertPageId(sourceId);
        const sourceFile = this.pageFile(profile, sourceId);
        if (!fs.existsSync(sourceFile)) {
            throw new StorageError(`Page not found: "${profile}/${sourceId}"`);
        }
        const bytes = fs.readFileSync(sourceFile);
        let parsed: unknown;
        try {
            parsed = JSON.parse(bytes.toString("utf8"));
        } catch {
            throw new StorageError(`Page is not valid JSON: "${profile}/${sourceId}"`);
        }
        if (!isPageConfig(parsed)) {
            throw new StorageError(`Page has an invalid shape: "${profile}/${sourceId}"`);
        }
        const newId = nextPageId(this.listPagesCore(profile));
        if (newId === null) {
            throw new StorageError("This profile already has 256 pages, the maximum.");
        }
        const destFile = this.pageFile(profile, newId);
        fs.writeFileSync(destFile, bytes);
        log.info(`[storage] page duplicated: ${profile}/${sourceId} -> ${profile}/${newId}`);
        const meta: PageMeta = {
            id: newId,
            mtimeMs: safeMtimeMs(destFile),
        };
        const artifact = this.pageArtifactOrNull(profile, newId);
        if (artifact !== null) {
            meta.hash = artifact.crc32;
            if (artifact.page.name !== undefined) {
                meta.name = artifact.page.name;
            }
        }
        return meta;
    }

    deletePage(profile: string, id: string): void {
        this.assertProfileExists(profile);
        this.assertPageId(id);
        const file = this.pageFile(profile, id);
        if (!fs.existsSync(file)) {
            throw new StorageError(`Page not found: "${profile}/${id}"`);
        }
        fs.rmSync(file);
        log.info(`[storage] page deleted: ${profile}/${id}`);
    }

    /**
     * The page's upload artifact: identity, canonical bytes and CRC-32. This is
     * the one place a stored page becomes upload bytes; the page listing derives
     * its hash from the same artifact.
     *
     * Throws `StorageError` when the page cannot be read, its config is invalid,
     * or its identity cannot be carried by a file transfer.
     */
    loadPageArtifact(profile: string, id: string): PageArtifact {
        let page: PageConfig;
        try {
            page = this.loadPageCore(profile, id);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new StorageError(`Page ${profile}/${id}.json could not be read: ${message}`);
        }
        const result = createPageArtifact(profile, id, page);
        if (!result.ok) {
            const verb = result.reason === "identity" ? "cannot be uploaded" : "is invalid";
            throw new StorageError(
                `Page ${profile}/${id}.json ${verb}: ${result.errors.join("; ")}`,
            );
        }
        return result.artifact;
    }

    private pageArtifactOrNull(profile: string, id: string): PageArtifact | null {
        try {
            return this.loadPageArtifact(profile, id);
        } catch {
            return null;
        }
    }

    // --- Export / import ------------------------------------------------

    /**
     * Export a profile directory. Shows a save dialog and copies the profile
     * dir into the chosen destination. Returns `null` when the user cancels.
     */
    async exportProfile(name: string): Promise<{ path: string } | null> {
        return this.runAsyncUseCase(async () => {
            this.assertProfileExists(name);
            if (!this.dialogs) {
                throw new StorageError("No dialog provider configured");
            }
            const destDir = await this.dialogs.pickExportDirectory(name);
            if (destDir === null) {
                return null;
            }
            fs.cpSync(this.profileDir(name), destDir, { recursive: true });
            log.info(`[storage] profile exported: ${name} -> ${destDir}`);
            return { path: destDir };
        });
    }

    /**
     * Import a profile directory chosen by the user. Shows a native
     * directory picker on the main process (never trusts a renderer-supplied
     * path) and copies the selection into `profiles/`. Returns `null` when
     * the user cancels.
     */
    async importProfile(): Promise<ProfileMeta | null> {
        return this.runAsyncUseCase(async () => {
            if (!this.dialogs) {
                throw new StorageError("No dialog provider configured");
            }
            const srcDir = await this.dialogs.pickImportDirectory();
            if (srcDir === null) {
                return null;
            }
            return this.importProfileFrom(srcDir);
        });
    }

    /**
     * Validate a source directory and copy it into `profiles/` as a new
     * profile. The source is expected to already be a user-chosen directory
     * (see `importProfile`); this method only guards the copy.
     */
    importProfileFrom(srcDir: string): ProfileMeta {
        if (!srcDir || srcDir.trim() === "") {
            throw new StorageError("No source directory selected");
        }
        const stat = fs.statSync(srcDir);
        if (!stat.isDirectory()) {
            throw new StorageError(`Not a directory: "${srcDir}"`);
        }
        const resolved = this.resolveNewProfileName(path.basename(srcDir));
        const dest = this.profileDir(resolved);
        if (fs.existsSync(dest)) {
            throw new StorageError(`Profile already exists: "${resolved}"`);
        }
        fs.cpSync(srcDir, dest, { recursive: true });
        log.info(`[storage] profile imported: ${resolved} <- ${srcDir}`);
        return { name: resolved };
    }

    // --- Internals ------------------------------------------------------

    /** Resolve a new profile name or throw the service's one name error. */
    private resolveNewProfileName(name: string): string {
        const resolved = resolveEntityName(name, "new");
        if (!resolved.ok) {
            throw new StorageError(`Invalid profile name: "${name}"`);
        }
        return resolved.name;
    }

    private profilesDir(): string {
        return path.join(this.dataDir, PROFILES_DIR);
    }

    private profileDir(name: string): string {
        return path.join(this.profilesDir(), name);
    }

    private pageFile(profile: string, id: string): string {
        return path.join(this.profileDir(profile), `${id}.json`);
    }

    private assertProfileExists(profile: string): void {
        if (!isPathSafeName(profile)) {
            throw new StorageError(`Invalid profile name: "${profile}"`);
        }
        if (!fs.existsSync(this.profileDir(profile))) {
            throw new StorageError(`Profile not found: "${profile}"`);
        }
    }

    private assertPageId(id: string): void {
        if (typeof id !== "string" || !isValidPageId(id)) {
            throw new StorageError(`Invalid page id: "${id}"`);
        }
    }
}

export function isPageConfig(value: unknown): value is PageConfig {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return false;
    }
    const buttons = (value as PageConfig).buttons;
    return typeof buttons === "object" && buttons !== null && !Array.isArray(buttons);
}

/** True when one page's keys or steps reference the query. */
function pageReferences(page: PageConfig, query: ReferenceQuery): boolean {
    const buttons = Object.values(page.buttons ?? {}) as Array<
        { imageName?: unknown; click?: unknown } | null | undefined
    >;
    if (query.kind === "icon") {
        const icon = iconBaseName(query.name);
        return buttons.some(
            (button) =>
                typeof button?.imageName === "string" && iconBaseName(button.imageName) === icon,
        );
    }
    if (query.kind === "plugin") {
        const prefix = `CMD:${query.handle}:`;
        return buttons.some(
            (button) =>
                Array.isArray(button?.click) &&
                button.click.some((step) => typeof step === "string" && step.startsWith(prefix)),
        );
    }
    const needle = query.kind === "page" ? `PAGE:${query.id}` : `PROFILE:${query.name}`;
    return buttons.some((button) => Array.isArray(button?.click) && button.click.includes(needle));
}

/** File mtime in ms, or `undefined` when the file disappeared between calls. */
function safeMtimeMs(file: string): number | undefined {
    try {
        return fs.statSync(file).mtimeMs;
    } catch {
        return undefined;
    }
}
