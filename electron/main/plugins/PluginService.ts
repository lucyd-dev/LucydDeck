import fs from "node:fs";
import path from "node:path";
import log from "electron-log/main";
import {
    PLUGIN_API_VERSION,
    PLUGIN_LOG_MAX_LINE_LENGTH,
    isPluginHandle,
    sanitizePluginConfig,
} from "@shared/plugins";
import type {
    PluginCommand,
    PluginConfigValues,
    PluginManifest,
    PluginStatus,
} from "@shared/plugins";
import type {
    PluginConfigSnapshot,
    PluginEventPayload,
    PluginInspectResult,
    PluginLogEntry,
    PluginLogLevel,
    PluginLogSnapshot,
    PluginLogSource,
    PluginMeta,
} from "@shared/ipc";
import type { StorageService } from "../services/StorageService";
import { errorText, type ToastNotifier } from "../services/NotificationPort";
import { maskSecrets, PluginLogBuffer, splitLogLines, truncateLogLine } from "./PluginLogBuffer";
import { readInstalledIcon, readInstalledManifest, readPluginFolder } from "./manifest";

/**
 * Installed plugins as the app sees them: discovery, install, replace, remove,
 * config and the metadata the renderer paints. Process lifecycle is delegated
 * to `PluginHost`; the router calls the host directly to run commands.
 */

/** The slice of `PluginHost` the service uses; faked in unit tests. */
export interface PluginServiceHost {
    start(spec: {
        handle: string;
        entryPath: string;
        dataDir: string;
        version: string;
        name: string;
        config: PluginConfigValues;
    }): Promise<void>;
    stop(handle: string): Promise<void>;
    restart(spec: {
        handle: string;
        entryPath: string;
        dataDir: string;
        version: string;
        name: string;
        config: PluginConfigValues;
    }): Promise<void>;
    status(handle: string): PluginStatus;
    commands(handle: string): PluginCommand[];
    error(handle: string): string | null;
    onEvent(listener: (event: PluginServiceHostEvent) => void): () => void;
    stopAll(): Promise<void>;
}

export type PluginServiceHostEvent =
    | { type: "status"; handle: string; status: PluginStatus; error: string | null }
    | { type: "registrations"; handle: string }
    | {
          type: "log";
          handle: string;
          level: PluginLogLevel;
          message: string;
          source: PluginLogSource;
      }
    | { type: "stream-end"; handle: string; source: "stdout" | "stderr" };

export interface PluginServiceDialogs {
    /** Native folder picker; `null` when cancelled. */
    pickPluginFolder: () => Promise<string | null>;
}

export interface PluginServiceOptions {
    storage: StorageService;
    host: PluginServiceHost;
    dialogs?: PluginServiceDialogs;
    /** User-visible error notices owned by the plugin use cases. */
    notify?: ToastNotifier;
}

interface InstalledPlugin {
    handle: string;
    folder: string;
    manifest: PluginManifest | null;
    /** Why the manifest could not be used; the folder stays listed. */
    error: string | null;
    iconDataUrl: string | null;
    iconStamp: string | null;
}

const CONFIG_FILE = "config.json";
const DATA_DIR = "data";

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function secretValuesOf(
    fields: readonly { key: string; kind: string }[],
    values: PluginConfigValues,
): string[] {
    const secrets: string[] = [];
    for (const field of fields) {
        if (field.kind !== "secret") {
            continue;
        }
        const value = values[field.key];
        if (typeof value === "string" && value !== "") {
            secrets.push(value);
        }
    }
    return secrets;
}

interface StreamState {
    pending: string;
    /** The rest of an already truncated physical line is being dropped. */
    discarding: boolean;
    /** Recent discarded text, kept to recognise a secret crossing a chunk boundary. */
    discardTail: string;
}

function maxSecretLength(secrets: readonly string[]): number {
    return secrets.reduce((max, secret) => Math.max(max, secret.length), 0);
}

/**
 * Ranges of `text` occupied by a complete secret occurrence or by a suffix
 * that matches the start of a secret and may continue in the next chunk.
 */
function secretIntervals(text: string, secrets: readonly string[]): Array<[number, number]> {
    const intervals: Array<[number, number]> = [];
    for (const secret of secrets) {
        if (secret === "") {
            continue;
        }
        let from = 0;
        for (;;) {
            const index = text.indexOf(secret, from);
            if (index === -1) {
                break;
            }
            intervals.push([index, index + secret.length]);
            from = index + 1;
        }
        const maxPrefix = Math.min(secret.length - 1, text.length);
        for (let length = maxPrefix; length > 0; length -= 1) {
            if (text.endsWith(secret.slice(0, length))) {
                intervals.push([text.length - length, text.length]);
                break;
            }
        }
    }
    return intervals;
}

function insideIntervals(position: number, intervals: readonly [number, number][]): boolean {
    return intervals.some(([start, end]) => position >= start && position < end);
}

/**
 * Last newline in `text` that can be emitted without cutting through an
 * occurrence of a secret (complete, or a suffix that may continue in the next
 * chunk). `-1` when no boundary is safe yet.
 */
function lastSafeStreamNewline(text: string, secrets: readonly string[]): number {
    const intervals = secretIntervals(text, secrets);
    let cut = -1;
    for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) {
        if (!insideIntervals(index, intervals)) {
            cut = index;
        }
    }
    return cut;
}

/** First newline in `text` outside every secret interval; `-1` when none is safe. */
function firstSafeStreamNewline(text: string, secrets: readonly string[]): number {
    const intervals = secretIntervals(text, secrets);
    for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) {
        if (!insideIntervals(index, intervals)) {
            return index;
        }
    }
    return -1;
}

/**
 * Largest cap position at or below `limit` that does not split a complete or
 * partial secret occurrence.
 */
function safeCapLength(text: string, secrets: readonly string[], limit: number): number {
    const intervals = secretIntervals(text, secrets);
    let cut = Math.min(limit, text.length);
    for (;;) {
        const containing = intervals.find(([start, end]) => cut > start && cut < end);
        if (containing === undefined) {
            return cut;
        }
        cut = containing[0];
    }
}

function readJsonFile(file: string): unknown {
    if (!fs.existsSync(file)) {
        return {};
    }
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
        log.warn(`[plugin] ignoring unreadable config file: ${file}`);
        return {};
    }
}

export class PluginService {
    private readonly storage: StorageService;
    private readonly host: PluginServiceHost;
    private readonly dialogs: PluginServiceDialogs | undefined;
    private readonly notify: ToastNotifier | undefined;
    private readonly entries = new Map<string, InstalledPlugin>();
    private readonly listeners = new Set<(event: PluginEventPayload) => void>();
    private readonly logBuffer = new PluginLogBuffer();
    private readonly secrets = new Map<string, string[]>();
    private readonly streams = new Map<string, StreamState>();

    constructor(options: PluginServiceOptions) {
        this.storage = options.storage;
        this.host = options.host;
        this.dialogs = options.dialogs;
        this.notify = options.notify;
        this.host.onEvent((event) => {
            switch (event.type) {
                case "status":
                    this.emit({
                        type: "status",
                        handle: event.handle,
                        status: event.status,
                        error: event.error,
                    });
                    if (event.status !== "running") {
                        // Commands disappear on stop and on failure; a running
                        // plugin follows with its own registrations event.
                        this.emit({ type: "registrations" });
                    }
                    return;
                case "registrations":
                    this.emit({ type: "registrations" });
                    return;
                case "log":
                    if (event.source === "stdout" || event.source === "stderr") {
                        this.recordStreamChunk(
                            event.handle,
                            event.level,
                            event.source,
                            event.message,
                        );
                    } else {
                        this.recordLog(event.handle, event.level, event.message, event.source);
                    }
                    return;
                case "stream-end":
                    this.flushStream(event.handle, event.source);
                    return;
                default:
                    return;
            }
        });
    }

    onEvent(listener: (event: PluginEventPayload) => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    /** One meta per installed folder, invalid manifests included as failed. */
    list(): PluginMeta[] {
        this.discover();
        return [...this.entries.values()]
            .map((entry) => this.metaFor(entry))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    private async withErrorToast<T>(run: () => Promise<T>): Promise<T> {
        try {
            return await run();
        } catch (error) {
            this.notify?.({ level: "error", message: errorText(error) });
            throw error;
        }
    }

    /** Read a picked folder without touching disk; `null` when cancelled. */
    inspect(requestPath?: string): Promise<PluginInspectResult | null> {
        return this.withErrorToast(() => this.inspectCore(requestPath));
    }

    private async inspectCore(requestPath?: string): Promise<PluginInspectResult | null> {
        let folder = requestPath;
        if (folder === undefined || folder.trim() === "") {
            const picked = await this.dialogs?.pickPluginFolder();
            if (picked === undefined || picked === null) {
                return null;
            }
            folder = picked;
        }
        try {
            const read = readPluginFolder(folder);
            this.discover();
            const installed = this.entries.get(read.manifest.handle);
            return {
                path: read.path,
                manifest: read.manifest,
                valid: true,
                error: null,
                installedVersion: installed?.manifest?.version ?? null,
                iconDataUrl: read.iconDataUrl,
            };
        } catch (error) {
            return {
                path: folder,
                manifest: null,
                valid: false,
                error: messageOf(error),
                installedVersion: null,
                iconDataUrl: null,
            };
        }
    }

    /**
     * Copy a validated folder into `plugins/<handle>/`, keeping config, data
     * and the enabled state when it replaces an installed handle. Starts the
     * plugin when it is enabled.
     */
    install(request: { path: string; replace?: boolean }): Promise<PluginMeta> {
        return this.withErrorToast(() => this.installCore(request));
    }

    private async installCore(request: { path: string; replace?: boolean }): Promise<PluginMeta> {
        const source = readPluginFolder(request.path);
        const handle = source.manifest.handle;
        const destination = this.storage.pluginDir(handle);
        const exists = fs.existsSync(destination);
        if (exists && request.replace !== true) {
            throw new Error(`"${source.manifest.name}" is already installed; replace it instead`);
        }
        if (exists) {
            await this.host.stop(handle);
        }

        const tempRoot = fs.mkdtempSync(path.join(this.storage.dataDir, ".plugin-install-"));
        const staged = path.join(tempRoot, handle);
        const backup = path.join(tempRoot, `${handle}.old`);
        // A failed restore must leave the backup on disk. Deleting it in the
        // cleanup below would destroy the only remaining copy.
        let preserveBackup = false;
        try {
            fs.cpSync(source.path, staged, {
                recursive: true,
                dereference: false,
                filter: (item) => {
                    try {
                        return !fs.lstatSync(item).isSymbolicLink();
                    } catch {
                        return false;
                    }
                },
            });
            if (exists) {
                this.keepPluginState(destination, staged);
                fs.renameSync(destination, backup);
            }
            try {
                fs.renameSync(staged, destination);
            } catch (error) {
                if (exists) {
                    try {
                        fs.renameSync(backup, destination);
                    } catch (restoreError) {
                        preserveBackup = true;
                        throw new Error(
                            `Could not install "${handle}" (${messageOf(error)}) and could not ` +
                                `restore the previous copy (${messageOf(restoreError)}). ` +
                                `The previous copy is kept at ${backup}.`,
                            { cause: restoreError },
                        );
                    }
                }
                throw error;
            }
        } finally {
            if (!preserveBackup) {
                fs.rmSync(tempRoot, { recursive: true, force: true });
            }
        }

        if (!exists) {
            this.storage.setPluginEnabled(handle, true);
        }
        this.discover();
        this.recordLog(
            handle,
            "info",
            `${exists ? "replaced" : "installed"} version ${source.manifest.version}`,
            "host",
        );
        if (this.storage.isPluginEnabled(handle)) {
            await this.start(handle);
        }
        this.emit({ type: "registrations" });
        const entry = this.entries.get(handle);
        if (entry === undefined) {
            throw new Error("This plugin could not be listed after install");
        }
        return this.metaFor(entry);
    }

    /** Stop, delete the folder (config and data included), forget the state. */
    remove(handle: string): Promise<void> {
        return this.withErrorToast(() => this.removeCore(handle));
    }

    private async removeCore(handle: string): Promise<void> {
        this.discover();
        if (!this.entries.has(handle)) {
            throw new Error("This plugin is not installed");
        }
        await this.host.stop(handle);
        fs.rmSync(this.storage.pluginDir(handle), { recursive: true, force: true });
        this.storage.removePluginEnabled(handle);
        this.entries.delete(handle);
        this.logBuffer.clear(handle);
        this.secrets.delete(handle);
        this.streams.delete(`${handle}\0stdout`);
        this.streams.delete(`${handle}\0stderr`);
        this.recordLog(handle, "info", "removed", "host");
        this.emit({ type: "registrations" });
    }

    setEnabled(handle: string, enabled: boolean): Promise<void> {
        return this.withErrorToast(() => this.setEnabledCore(handle, enabled));
    }

    private async setEnabledCore(handle: string, enabled: boolean): Promise<void> {
        this.discover();
        const entry = this.requireEntry(handle);
        if (enabled && entry.manifest === null) {
            throw new Error(entry.error ?? `Plugin "${handle}" has no valid manifest`);
        }
        this.storage.setPluginEnabled(handle, enabled);
        if (!enabled) {
            await this.host.stop(handle);
            return;
        }
        await this.start(handle);
    }

    /** Retry a failed plugin (or restart a running one). */
    restart(handle: string): Promise<void> {
        return this.withErrorToast(() => this.restartCore(handle));
    }

    private async restartCore(handle: string): Promise<void> {
        this.discover();
        const entry = this.requireEntry(handle);
        if (entry.manifest === null) {
            throw new Error(entry.error ?? `Plugin "${handle}" has no valid manifest`);
        }
        if (!this.storage.isPluginEnabled(handle)) {
            throw new Error("This plugin is disabled");
        }
        await this.host.restart(this.specFor(entry));
    }

    /** One plugin's bounded log snapshot. Works for stopped and failed plugins. */
    logs(handle: string): PluginLogSnapshot {
        this.discover();
        this.requireEntry(handle);
        return this.logBuffer.snapshot(handle);
    }

    /**
     * Buffer raw stdout/stderr chunks until complete lines can be emitted
     * without cutting a secret. Masking and truncation happen in `recordLog`.
     */
    private recordStreamChunk(
        handle: string,
        level: PluginLogLevel,
        source: "stdout" | "stderr",
        chunk: string,
    ): void {
        const key = `${handle}\0${source}`;
        let state = this.streams.get(key);
        if (state === undefined) {
            state = { pending: "", discarding: false, discardTail: "" };
            this.streams.set(key, state);
        }
        if (chunk === "") {
            return;
        }
        let text = chunk;
        if (state.discarding) {
            const secrets = this.secretsFor(handle);
            const maxSecret = maxSecretLength(secrets);
            const combined = state.discardTail + text;
            const newline = firstSafeStreamNewline(combined, secrets);
            if (newline === -1) {
                state.discardTail = maxSecret > 0 ? combined.slice(-maxSecret) : "";
                return;
            }
            state.discarding = false;
            state.discardTail = "";
            text = combined.slice(newline + 1);
            if (text === "") {
                return;
            }
        }
        state.pending += text;
        this.drainStream(handle, level, source, state);
    }

    private drainStream(
        handle: string,
        level: PluginLogLevel,
        source: "stdout" | "stderr",
        state: StreamState,
    ): void {
        for (;;) {
            const secrets = this.secretsFor(handle);
            const maxSecret = maxSecretLength(secrets);
            const window = PLUGIN_LOG_MAX_LINE_LENGTH + maxSecret + 1;
            const cut = lastSafeStreamNewline(state.pending, secrets);
            if (cut !== -1) {
                const emit = state.pending.slice(0, cut + 1);
                state.pending = state.pending.slice(cut + 1);
                this.recordLog(handle, level, emit, source);
                continue;
            }
            if (state.pending.length < window) {
                return;
            }
            const cap = safeCapLength(state.pending, secrets, window);
            if (cap <= 0) {
                return;
            }
            const prefix = state.pending.slice(0, cap);
            const rest = state.pending.slice(cap);
            this.recordLog(handle, level, prefix, source);
            const newline = firstSafeStreamNewline(rest, secrets);
            if (newline === -1) {
                state.pending = "";
                state.discarding = true;
                state.discardTail = maxSecret > 0 ? rest.slice(-maxSecret) : "";
                return;
            }
            state.pending = rest.slice(newline + 1);
            if (state.pending === "") {
                return;
            }
        }
    }

    private flushStream(handle: string, source: "stdout" | "stderr"): void {
        const key = `${handle}\0${source}`;
        const state = this.streams.get(key);
        if (state === undefined) {
            return;
        }
        this.streams.delete(key);
        if (state.pending !== "") {
            this.recordLog(handle, source === "stdout" ? "info" : "error", state.pending, source);
        }
    }

    /**
     * The single log sink for a plugin: mask current secret values, split and
     * truncate through the ring buffer, write each line to electron-log and
     * emit the `plugin:event` log payload.
     */
    recordLog(
        handle: string,
        level: PluginLogLevel,
        message: string,
        source: PluginLogSource = "host",
    ): PluginLogEntry[] {
        const secrets = this.secretsFor(handle);
        if (!this.entries.has(handle)) {
            // Router diagnostics can name a handle that is not installed.
            // Keep them in main.log without growing an unowned ring buffer.
            for (const raw of splitLogLines(maskSecrets(message, secrets))) {
                this.writeLogLine(handle, level, truncateLogLine(raw));
            }
            return [];
        }
        const entries = this.logBuffer.record(handle, { level, source, message, secrets });
        for (const entry of entries) {
            this.writeLogLine(handle, level, entry.message);
            this.emit({ type: "log", handle, ...entry });
        }
        return entries;
    }

    private writeLogLine(handle: string, level: PluginLogLevel, message: string): void {
        const line = `[plugin:${handle}] ${message}`;
        if (level === "error") {
            log.error(line);
        } else if (level === "warn") {
            log.warn(line);
        } else if (level === "debug") {
            log.debug(line);
        } else {
            log.info(line);
        }
    }

    private secretsFor(handle: string): string[] {
        const cached = this.secrets.get(handle);
        if (cached !== undefined) {
            return cached;
        }
        const entry = this.entries.get(handle);
        if (entry === undefined) {
            return [];
        }
        const snapshot = this.readConfig(entry);
        const secrets = secretValuesOf(snapshot.fields, snapshot.values);
        this.secrets.set(handle, secrets);
        return secrets;
    }

    getConfig(handle: string): PluginConfigSnapshot {
        this.discover();
        const entry = this.requireEntry(handle);
        return this.readConfig(entry);
    }

    /** Validate, persist and restart; a plugin reads config only at setup. */
    setConfig(handle: string, values: unknown): Promise<PluginConfigSnapshot> {
        return this.withErrorToast(() => this.setConfigCore(handle, values));
    }

    private async setConfigCore(handle: string, values: unknown): Promise<PluginConfigSnapshot> {
        this.discover();
        const entry = this.requireEntry(handle);
        const fields = entry.manifest?.configFields ?? [];
        const sanitized = sanitizePluginConfig(fields, values);
        if (!sanitized.ok) {
            throw new Error(`Settings are invalid: ${sanitized.errors.join("; ")}`);
        }
        fs.writeFileSync(
            this.storage.pluginConfigPath(handle),
            JSON.stringify(sanitized.values, null, 2) + "\n",
        );
        this.secrets.set(handle, secretValuesOf(fields, sanitized.values));
        this.recordLog(handle, "info", "config saved", "host");
        if (this.storage.isPluginEnabled(handle) && entry.manifest !== null) {
            await this.host.restart(this.specFor(entry));
        }
        return { handle, fields, values: sanitized.values };
    }

    /** Start every enabled plugin; called once on `whenReady`. */
    async startAll(): Promise<void> {
        this.discover();
        for (const entry of this.entries.values()) {
            if (entry.manifest === null || !this.storage.isPluginEnabled(entry.handle)) {
                continue;
            }
            try {
                await this.start(entry.handle);
            } catch (error) {
                this.recordLog(
                    entry.handle,
                    "warn",
                    `could not start: ${messageOf(error)}`,
                    "host",
                );
            }
        }
    }

    /** `handle:command` for every running plugin's registered commands. */
    registeredCommands(): string[] {
        this.discover();
        const commands: string[] = [];
        for (const entry of this.entries.values()) {
            if (entry.manifest === null || !this.storage.isPluginEnabled(entry.handle)) {
                continue;
            }
            // Only a running plugin's registrations count. A starting plugin
            // still carries its previous command snapshot, so its commands
            // are left out and read as missing until it is running again.
            if (this.host.status(entry.handle) !== "running") {
                continue;
            }
            for (const command of this.host.commands(entry.handle)) {
                commands.push(`${entry.handle}:${command.name}`);
            }
        }
        return commands.sort();
    }

    async stopAll(): Promise<void> {
        await this.host.stopAll();
    }

    /** Read `<pluginsDir>` and rebuild the entry map. */
    discover(): void {
        // A replace or an external config.json change can alter secret fields
        // or defaults; rebuild the mask list on the next log line.
        this.secrets.clear();
        const dir = this.storage.pluginsDir();
        if (!fs.existsSync(dir)) {
            this.entries.clear();
            return;
        }
        const next = new Map<string, InstalledPlugin>();
        for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
            if (!item.isDirectory() || !isPluginHandle(item.name)) {
                continue;
            }
            const folder = path.join(dir, item.name);
            if (!fs.existsSync(path.join(folder, "plugin.json"))) {
                continue;
            }
            try {
                const installed = readInstalledManifest(folder);
                if (installed.manifest.handle !== item.name) {
                    log.warn(
                        `[plugin] ignoring folder "${item.name}": manifest handle is ` +
                            `"${installed.manifest.handle}"`,
                    );
                    continue;
                }
                const previous = this.entries.get(item.name);
                const entry: InstalledPlugin = {
                    handle: item.name,
                    folder,
                    manifest: installed.manifest,
                    error: null,
                    iconDataUrl: previous?.iconDataUrl ?? null,
                    iconStamp: previous?.iconStamp ?? null,
                };
                this.entries.set(item.name, entry);
                next.set(item.name, entry);
            } catch (error) {
                const entry: InstalledPlugin = {
                    handle: item.name,
                    folder,
                    manifest: null,
                    error: messageOf(error),
                    iconDataUrl: null,
                    iconStamp: null,
                };
                this.entries.set(item.name, entry);
                next.set(item.name, entry);
            }
        }
        this.entries.clear();
        for (const [handle, entry] of next) {
            this.entries.set(handle, entry);
        }
    }

    private requireEntry(handle: string): InstalledPlugin {
        if (!isPluginHandle(handle)) {
            throw new Error(`Invalid plugin handle: "${handle}"`);
        }
        const entry = this.entries.get(handle);
        if (entry === undefined) {
            throw new Error("This plugin is not installed");
        }
        return entry;
    }

    private async start(handle: string): Promise<void> {
        const entry = this.requireEntry(handle);
        if (entry.manifest === null) {
            throw new Error(entry.error ?? `Plugin "${handle}" has no valid manifest`);
        }
        await this.host.start(this.specFor(entry));
    }

    private specFor(entry: InstalledPlugin) {
        const manifest = entry.manifest as PluginManifest;
        const dataDir = path.join(entry.folder, DATA_DIR);
        fs.mkdirSync(dataDir, { recursive: true });
        return {
            handle: entry.handle,
            entryPath: path.join(entry.folder, manifest.main),
            dataDir,
            version: manifest.version,
            name: manifest.name,
            config: this.readConfig(entry).values,
        };
    }

    private readConfig(entry: InstalledPlugin): PluginConfigSnapshot {
        const fields = entry.manifest?.configFields ?? [];
        const values = sanitizePluginConfig(
            fields,
            readJsonFile(this.storage.pluginConfigPath(entry.handle)),
        ).values;
        return { handle: entry.handle, fields, values };
    }

    private metaFor(entry: InstalledPlugin): PluginMeta {
        const enabled = this.storage.isPluginEnabled(entry.handle);
        const status: PluginStatus =
            entry.manifest === null
                ? "failed"
                : enabled
                  ? this.host.status(entry.handle)
                  : "stopped";
        return {
            handle: entry.handle,
            name: entry.manifest?.name ?? entry.handle,
            description: entry.manifest?.description ?? "",
            version: entry.manifest?.version ?? "",
            apiVersion: entry.manifest?.apiVersion ?? PLUGIN_API_VERSION,
            iconDataUrl: this.iconDataUrlFor(entry),
            enabled,
            status,
            error: entry.error ?? this.host.error(entry.handle),
            commands: status === "running" ? this.host.commands(entry.handle) : [],
            hasConfig: (entry.manifest?.configFields.length ?? 0) > 0,
        };
    }

    private iconDataUrlFor(entry: InstalledPlugin): string | null {
        const manifest = entry.manifest;
        if (manifest?.icon === undefined) {
            return null;
        }
        const file = path.join(entry.folder, manifest.icon);
        let stamp: string;
        try {
            const stats = fs.statSync(file);
            stamp = `${stats.mtimeMs}:${stats.size}`;
        } catch {
            return null;
        }
        if (entry.iconStamp !== stamp) {
            entry.iconDataUrl = readInstalledIcon(entry.folder, manifest);
            entry.iconStamp = stamp;
        }
        return entry.iconDataUrl;
    }

    /** Move `config.json` and `data/` from the old install into the staged one. */
    private keepPluginState(from: string, to: string): void {
        const config = path.join(from, CONFIG_FILE);
        if (fs.existsSync(config)) {
            fs.copyFileSync(config, path.join(to, CONFIG_FILE));
        }
        const data = path.join(from, DATA_DIR);
        if (fs.existsSync(data)) {
            fs.cpSync(data, path.join(to, DATA_DIR), { recursive: true });
        }
    }

    private emit(event: PluginEventPayload): void {
        for (const listener of [...this.listeners]) {
            try {
                listener(event);
            } catch (error) {
                log.warn(`[plugin] event listener failed: ${messageOf(error)}`);
            }
        }
    }
}
