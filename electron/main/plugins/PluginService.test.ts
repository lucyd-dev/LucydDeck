import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import log from "electron-log/main";
import type { PluginCommand, PluginStatus } from "@shared/plugins";
import type { PluginEventPayload } from "@shared/ipc";
import { StorageService } from "../services/StorageService";
import { CommandRouter } from "./CommandRouter";
import { PluginService } from "./PluginService";
import type { PluginServiceHost, PluginServiceHostEvent } from "./PluginService";

vi.mock("electron-log/main", () => ({
    default: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
}));

interface StartSpec {
    handle: string;
    entryPath: string;
    dataDir: string;
    version: string;
    name: string;
    config: Record<string, string | number | boolean>;
}

class FakeHost implements PluginServiceHost {
    readonly started: StartSpec[] = [];
    readonly stopped: string[] = [];
    readonly restarted: StartSpec[] = [];
    readonly statuses = new Map<string, PluginStatus>();
    readonly commandMap = new Map<string, PluginCommand[]>();
    readonly errors = new Map<string, string>();
    private readonly listeners = new Set<(event: PluginServiceHostEvent) => void>();

    start(spec: StartSpec): Promise<void> {
        this.started.push(spec);
        this.statuses.set(spec.handle, "running");
        this.commandMap.set(spec.handle, [{ name: "greet", title: "Say hello" }]);
        return Promise.resolve();
    }

    async stop(handle: string): Promise<void> {
        this.stopped.push(handle);
        this.statuses.set(handle, "stopped");
        this.commandMap.delete(handle);
    }

    async restart(spec: StartSpec): Promise<void> {
        this.restarted.push(spec);
        await this.stop(spec.handle);
        this.start(spec);
    }

    status(handle: string): PluginStatus {
        return this.statuses.get(handle) ?? "stopped";
    }

    commands(handle: string): PluginCommand[] {
        return this.commandMap.get(handle) ?? [];
    }

    error(handle: string): string | null {
        return this.errors.get(handle) ?? null;
    }

    onEvent(listener: (event: PluginServiceHostEvent) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    emit(event: PluginServiceHostEvent): void {
        for (const listener of [...this.listeners]) {
            listener(event);
        }
    }

    async stopAll(): Promise<void> {
        await Promise.all([...this.statuses.keys()].map((handle) => this.stop(handle)));
    }
}

function writeSource(
    root: string,
    options: {
        handle?: string;
        version?: string;
        name?: string;
        configFields?: unknown[];
    } = {},
): string {
    const handle = options.handle ?? "hello";
    const dir = path.join(root, `source-${handle}-${options.version ?? "1.0.0"}-${Date.now()}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
        path.join(dir, "plugin.json"),
        JSON.stringify(
            {
                apiVersion: 1,
                handle,
                name: options.name ?? "Hello",
                version: options.version ?? "1.0.0",
                description: "Example",
                icon: "icon.png",
                main: "main.mjs",
                configFields: options.configFields ?? [
                    {
                        key: "greeting",
                        label: "Greeting",
                        kind: "text",
                        default: "Hello",
                        required: true,
                    },
                ],
            },
            null,
            2,
        ),
    );
    fs.writeFileSync(
        path.join(dir, "main.mjs"),
        "export async function setup(context) { context.registerCommand('greet', { handler: async () => {} }); }",
    );
    fs.writeFileSync(path.join(dir, "icon.png"), Buffer.from([137, 80, 78, 71, 1, 2, 3]));
    return dir;
}

describe("PluginService", () => {
    let root = "";
    let dataDir = "";
    let storage: StorageService;
    let host: FakeHost;
    let service: PluginService;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "lucyddeck-plugin-test-"));
        dataDir = path.join(root, "data");
        storage = new StorageService({ dataDir });
        storage.ensureLayout();
        host = new FakeHost();
        service = new PluginService({ storage, host });
    });

    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    it("inspects a folder without copying it", async () => {
        const source = writeSource(root);
        const result = await service.inspect(source);
        expect(result?.valid).toBe(true);
        expect(result?.manifest?.handle).toBe("hello");
        expect(result?.iconDataUrl?.startsWith("data:image/png;base64,")).toBe(true);
        expect(fs.existsSync(storage.pluginDir("hello"))).toBe(false);
        expect(host.started).toEqual([]);
    });

    it("refuses a folder with no manifest", async () => {
        const folder = path.join(root, "empty");
        fs.mkdirSync(folder);
        const result = await service.inspect(folder);
        expect(result?.valid).toBe(false);
        expect(result?.error).toContain("plugin.json");
    });

    it("installs, starts and lists the plugin", async () => {
        const source = writeSource(root);
        const meta = await service.install({ path: source });

        expect(meta.handle).toBe("hello");
        expect(meta.enabled).toBe(true);
        expect(meta.status).toBe("running");
        expect(meta.commands).toEqual([{ name: "greet", title: "Say hello" }]);
        expect(fs.existsSync(path.join(storage.pluginDir("hello"), "main.mjs"))).toBe(true);
        expect(host.started).toHaveLength(1);
        expect(host.started[0]?.config).toEqual({ greeting: "Hello" });
        expect(service.list().map((item) => item.handle)).toEqual(["hello"]);
    });

    it("refuses to overwrite an installed handle without replace", async () => {
        const source = writeSource(root);
        await service.install({ path: source });
        await expect(service.install({ path: source })).rejects.toThrow("already installed");
    });

    it("replaces code while keeping config, data and the enabled state", async () => {
        await service.install({ path: writeSource(root) });
        await service.setConfig("hello", { greeting: "Hi" });
        fs.mkdirSync(path.join(storage.pluginDir("hello"), "data"), { recursive: true });
        fs.writeFileSync(path.join(storage.pluginDir("hello"), "data", "state.txt"), "kept");
        await service.setEnabled("hello", false);

        const meta = await service.install({
            path: writeSource(root, { version: "2.0.0" }),
            replace: true,
        });

        expect(meta.version).toBe("2.0.0");
        expect(meta.enabled).toBe(false);
        expect(meta.status).toBe("stopped");
        expect(service.getConfig("hello").values.greeting).toBe("Hi");
        expect(
            fs.readFileSync(path.join(storage.pluginDir("hello"), "data", "state.txt"), "utf8"),
        ).toBe("kept");
        // A disabled plugin is not restarted by a replace.
        expect(host.started.filter((spec) => spec.version === "2.0.0")).toHaveLength(0);
    });

    it("stops a running plugin, swaps the code and starts it again", async () => {
        await service.install({ path: writeSource(root) });

        const meta = await service.install({
            path: writeSource(root, { version: "2.0.0" }),
            replace: true,
        });

        expect(host.stopped).toContain("hello");
        expect(host.started.map((spec) => spec.version)).toEqual(["1.0.0", "2.0.0"]);
        expect(meta.status).toBe("running");
        expect(meta.version).toBe("2.0.0");
        expect(service.getConfig("hello").values.greeting).toBe("Hello");
    });

    it("keeps the previous copy when the swap and the restore both fail", async () => {
        await service.install({ path: writeSource(root) });
        const destination = storage.pluginDir("hello");
        const replacement = writeSource(root, { version: "2.0.0" });

        const realRename = fs.renameSync.bind(fs);
        const rename = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
            if (String(to) === destination && String(from) !== destination) {
                throw new Error("rename failed");
            }
            realRename(from, to);
        });

        try {
            await expect(service.install({ path: replacement, replace: true })).rejects.toThrow(
                /previous copy is kept at/,
            );
        } finally {
            rename.mockRestore();
        }

        // The destination is gone, but the backup must still hold the plugin.
        expect(fs.existsSync(destination)).toBe(false);
        const tempDirs = fs
            .readdirSync(dataDir)
            .filter((name) => name.startsWith(".plugin-install-"));
        expect(tempDirs).toHaveLength(1);
        expect(fs.existsSync(path.join(dataDir, tempDirs[0]!, "hello.old", "plugin.json"))).toBe(
            true,
        );
    });

    it("removes the folder, config, data and the enabled entry", async () => {
        await service.install({ path: writeSource(root) });
        fs.mkdirSync(path.join(storage.pluginDir("hello"), "data"), { recursive: true });
        fs.writeFileSync(storage.pluginConfigPath("hello"), "{}");
        await service.setEnabled("hello", false);

        await service.remove("hello");

        expect(fs.existsSync(storage.pluginDir("hello"))).toBe(false);
        expect(storage.readPluginEnabled()).toEqual({});
        expect(host.stopped).toContain("hello");
        expect(service.list()).toEqual([]);
    });

    it("round-trips the enabled state and stops on disable", async () => {
        await service.install({ path: writeSource(root) });
        await service.setEnabled("hello", false);
        expect(storage.isPluginEnabled("hello")).toBe(false);
        expect(host.status("hello")).toBe("stopped");

        await service.setEnabled("hello", true);
        expect(storage.isPluginEnabled("hello")).toBe(true);
        expect(host.status("hello")).toBe("running");
    });

    it("lists a folder with an invalid manifest as failed so it can be removed", async () => {
        const folder = path.join(storage.pluginsDir(), "broken");
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(path.join(folder, "plugin.json"), JSON.stringify({ apiVersion: 1 }));
        fs.writeFileSync(path.join(folder, "main.mjs"), "export async function setup() {}");

        const meta = service.list().find((item) => item.handle === "broken");
        expect(meta?.status).toBe("failed");
        expect(meta?.error).toContain("handle");

        await service.remove("broken");
        expect(fs.existsSync(folder)).toBe(false);
    });

    it("ignores a folder whose manifest handle differs from its name", () => {
        const folder = path.join(storage.pluginsDir(), "other");
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(
            path.join(folder, "plugin.json"),
            JSON.stringify({
                apiVersion: 1,
                handle: "hello",
                name: "Hello",
                version: "1.0.0",
                main: "main.mjs",
            }),
        );
        fs.writeFileSync(path.join(folder, "main.mjs"), "export async function setup() {}");

        expect(service.list()).toEqual([]);
    });

    it("reads and validates config against the manifest fields", async () => {
        await service.install({ path: writeSource(root) });
        expect(service.getConfig("hello")).toMatchObject({
            handle: "hello",
            values: { greeting: "Hello" },
        });

        const saved = await service.setConfig("hello", { greeting: "Hi", extra: "dropped" });
        expect(saved.values).toEqual({ greeting: "Hi" });
        expect(host.restarted).toHaveLength(1);
        expect(JSON.parse(fs.readFileSync(storage.pluginConfigPath("hello"), "utf8"))).toEqual({
            greeting: "Hi",
        });

        await expect(service.setConfig("hello", { greeting: "" })).rejects.toThrow(
            "Greeting is required",
        );
    });

    it("reports commands for the sync warning set only while running", async () => {
        await service.install({ path: writeSource(root) });
        expect(service.registeredCommands()).toEqual(["hello:greet"]);

        host.statuses.set("hello", "starting");
        expect(host.commands("hello")).toEqual([{ name: "greet", title: "Say hello" }]);
        expect(service.registeredCommands()).toEqual([]);
    });

    it("notifies on failed plugin use cases without notifying list or inspect results", async () => {
        const notify = vi.fn();
        const notified = new PluginService({ storage, host, notify });
        await notified.install({ path: writeSource(root) });
        expect(notify).not.toHaveBeenCalled();

        await expect(notified.setConfig("hello", { greeting: "" })).rejects.toThrow(
            "Greeting is required",
        );
        expect(notify).toHaveBeenCalledWith({
            level: "error",
            message: expect.stringContaining("Greeting is required"),
        });
        notify.mockClear();

        await expect(notified.remove("missing")).rejects.toThrow("not installed");
        expect(notify).toHaveBeenCalledWith({
            level: "error",
            message: "This plugin is not installed",
        });
        notify.mockClear();

        expect(notified.list()).toEqual(expect.any(Array));
        const inspected = await notified.inspect(writeSource(root, { version: "2.0.0" }));
        expect(inspected?.valid).toBe(true);
        const empty = path.join(root, "empty-inspect");
        fs.mkdirSync(empty);
        const invalid = await notified.inspect(empty);
        expect(invalid?.valid).toBe(false);
        expect(notify).not.toHaveBeenCalled();
        notify.mockClear();

        const failingInspect = new PluginService({
            storage,
            host,
            notify,
            dialogs: {
                pickPluginFolder: async () => {
                    throw new Error("picker failed");
                },
            },
        });
        await expect(failingInspect.inspect()).rejects.toThrow("picker failed");
        expect(notify).toHaveBeenCalledWith({
            level: "error",
            message: "picker failed",
        });
    });

    it("records logs in the buffer, writes electron-log lines and emits live events", async () => {
        await service.install({ path: writeSource(root) });
        const events: PluginEventPayload[] = [];
        service.onEvent((event) => events.push(event));
        vi.mocked(log.info).mockClear();
        vi.mocked(log.warn).mockClear();

        const entries = service.recordLog("hello", "warn", "first\nsecond", "plugin");

        expect(entries).toHaveLength(2);
        expect(entries.map((entry) => entry.seq)).toEqual([2, 3]);
        expect(entries.every((entry) => entry.source === "plugin")).toBe(true);
        expect(service.logs("hello")).toMatchObject({ handle: "hello", dropped: 0 });
        expect(
            service
                .logs("hello")
                .entries.slice(-2)
                .map((entry) => entry.message),
        ).toEqual(["first", "second"]);
        expect(vi.mocked(log.warn).mock.calls).toEqual([
            ["[plugin:hello] first"],
            ["[plugin:hello] second"],
        ]);
        expect(events).toEqual([
            { type: "log", handle: "hello", ...entries[0] },
            { type: "log", handle: "hello", ...entries[1] },
        ]);

        const fromHost: PluginEventPayload[] = [];
        service.onEvent((event) => fromHost.push(event));
        host.emit({
            type: "log",
            handle: "hello",
            level: "info",
            source: "stdout",
            message: "from stdout\n",
        });
        const last = service.logs("hello").entries.at(-1);
        expect(last).toMatchObject({ source: "stdout", message: "from stdout" });
        expect(fromHost.at(-1)).toMatchObject({
            type: "log",
            handle: "hello",
            source: "stdout",
            message: "from stdout",
        });
    });

    it("masks non-empty secret config values in the buffer and main log", async () => {
        const fields = [
            {
                key: "greeting",
                label: "Greeting",
                kind: "text",
                default: "Hello",
                required: true,
            },
            {
                key: "token",
                label: "Token",
                kind: "secret",
                default: "initial-secret",
                required: false,
            },
        ];
        await service.install({ path: writeSource(root, { configFields: fields }) });
        await service.setConfig("hello", { greeting: "Hi", token: "top-secret-value" });
        vi.mocked(log.info).mockClear();
        vi.mocked(log.warn).mockClear();
        vi.mocked(log.error).mockClear();
        vi.mocked(log.debug).mockClear();

        service.recordLog(
            "hello",
            "info",
            "direct top-secret-value and again top-secret-value",
            "plugin",
        );
        service.recordLog("hello", "error", "stderr says top-secret-value", "stderr");
        service.recordLog("hello", "debug", "host top-secret-value", "host");

        const snapshot = service.logs("hello");
        expect(snapshot.entries.slice(-3).map((entry) => entry.message)).toEqual([
            "direct [redacted] and again [redacted]",
            "stderr says [redacted]",
            "host [redacted]",
        ]);
        const allLogged = JSON.stringify([
            ...vi.mocked(log.info).mock.calls,
            ...vi.mocked(log.warn).mock.calls,
            ...vi.mocked(log.error).mock.calls,
            ...vi.mocked(log.debug).mock.calls,
        ]);
        expect(allLogged).not.toContain("top-secret-value");
        expect(allLogged).toContain("[plugin:hello] direct [redacted] and again [redacted]");
    });

    it("rejects unknown, invalid and removed handles for logs", async () => {
        await service.install({ path: writeSource(root) });
        expect(() => service.logs("missing")).toThrow("not installed");
        expect(() => service.logs("Bad Handle")).toThrow("Invalid plugin handle");
        service.recordLog("hello", "info", "kept");
        await service.remove("hello");
        expect(() => service.logs("hello")).toThrow("not installed");
        await service.install({ path: writeSource(root) });
        const snapshot = service.logs("hello");
        expect(snapshot.entries.map((entry) => entry.message)).toEqual(["installed version 1.0.0"]);
        expect(snapshot.dropped).toBe(0);
    });

    it("keeps logs for stopped and failed plugins", async () => {
        await service.install({ path: writeSource(root) });
        service.recordLog("hello", "info", "before stop");
        await service.setEnabled("hello", false);

        expect(service.logs("hello").entries.map((entry) => entry.message)).toEqual([
            "installed version 1.0.0",
            "before stop",
        ]);

        host.statuses.set("hello", "failed");
        host.errors.set("hello", "boom");
        service.recordLog("hello", "error", "after fail", "plugin");
        const snapshot = service.logs("hello");
        expect(snapshot.entries.at(-1)).toMatchObject({
            level: "error",
            source: "plugin",
            message: "after fail",
        });
    });

    it("keeps history when replacing an installed handle", async () => {
        await service.install({ path: writeSource(root) });
        service.recordLog("hello", "info", "old copy");
        await service.install({
            path: writeSource(root, { version: "2.0.0" }),
            replace: true,
        });

        const messages = service.logs("hello").entries.map((entry) => entry.message);
        expect(messages).toContain("old copy");
        expect(messages).toContain("replaced version 2.0.0");
    });

    it("routes service diagnostics through the sink", async () => {
        await service.install({ path: writeSource(root) });
        await service.setConfig("hello", { greeting: "Hi" });
        const entries = service.logs("hello").entries;
        expect(entries.map((entry) => entry.message)).toEqual(
            expect.arrayContaining(["installed version 1.0.0", "config saved"]),
        );
        expect(entries.find((entry) => entry.message === "config saved")?.source).toBe("host");
        expect(JSON.stringify(entries)).not.toContain("Hi");
    });

    it("finds local pages that run a plugin command", async () => {
        storage.createProfile("main");
        storage.savePage("main", "0", {
            buttons: {
                "0": { label: "Go", click: ["CMD:hello:greet", "DELAY:5"] },
                "1": { label: "Other", click: ["CMD:other:go"] },
            },
        } as never);

        const scan = storage.scanReferences({ kind: "plugin", handle: "hello" });
        expect(scan.hits).toEqual([{ profile: "main", pageId: "0" }]);
    });

    it("masks a secret longer than the line limit and a secret with a newline in stdout", async () => {
        const fields = [
            {
                key: "longToken",
                label: "Long token",
                kind: "secret",
                default: "s".repeat(3000),
                required: false,
            },
            {
                key: "multiToken",
                label: "Multi token",
                kind: "secret",
                default: "line-one\nline-two",
                required: false,
            },
        ];
        await service.install({ path: writeSource(root, { configFields: fields }) });
        vi.mocked(log.info).mockClear();

        host.emit({
            type: "log",
            handle: "hello",
            level: "info",
            source: "stdout",
            message: `prefix ${"s".repeat(3000)} suffix\n`,
        });
        host.emit({
            type: "log",
            handle: "hello",
            level: "info",
            source: "stdout",
            message: "before line-one\n",
        });
        host.emit({
            type: "log",
            handle: "hello",
            level: "info",
            source: "stdout",
            message: "line-two after\n",
        });
        host.emit({ type: "stream-end", handle: "hello", source: "stdout" });

        const messages = service.logs("hello").entries.map((entry) => entry.message);
        const longLine = messages.find((message) => message.includes("prefix"));
        expect(longLine).toContain("[redacted]");
        expect(longLine).not.toContain("ssssssss");
        expect(longLine).toBe("prefix [redacted] suffix");
        expect(messages).toContain("before [redacted] after");
        const all = JSON.stringify([
            ...messages,
            ...vi.mocked(log.info).mock.calls,
            ...vi.mocked(log.warn).mock.calls,
            ...vi.mocked(log.error).mock.calls,
            ...vi.mocked(log.debug).mock.calls,
        ]);
        expect(all).not.toContain("ssssssss");
        expect(all).not.toContain("line-one");
        expect(all).not.toContain("line-two");
    });

    it("truncates an overlong stdout line after masking and bounds buffering", async () => {
        const fields = [
            {
                key: "token",
                label: "Token",
                kind: "secret",
                default: "TOKEN-".repeat(500),
                required: false,
            },
        ];
        await service.install({ path: writeSource(root, { configFields: fields }) });
        const secret = "TOKEN-".repeat(500);
        host.emit({
            type: "log",
            handle: "hello",
            level: "info",
            source: "stdout",
            message: `start ${secret} ${"x".repeat(10_000)}`,
        });
        host.emit({
            type: "log",
            handle: "hello",
            level: "info",
            source: "stdout",
            message: "tail-of-same-line\nnext line\n",
        });
        host.emit({ type: "stream-end", handle: "hello", source: "stdout" });

        const messages = service.logs("hello").entries.map((entry) => entry.message);
        const longLine = messages.find((message) => message.startsWith("start"));
        expect(longLine).toContain("[redacted]");
        expect(longLine).not.toContain(secret.slice(0, 20));
        expect(longLine?.length).toBeLessThanOrEqual(2000);
        expect(longLine?.endsWith("… (truncated)")).toBe(true);
        expect(messages).toContain("next line");
        expect(messages.join("\n")).not.toContain("tail-of-same-line");
    });

    it("caps after the line limit without splitting a multiline secret", async () => {
        const secret = "SECRET-ONE\nSECRET-TWO";
        const fields = [
            {
                key: "token",
                label: "Token",
                kind: "secret",
                default: secret,
                required: false,
            },
        ];
        await service.install({ path: writeSource(root, { configFields: fields }) });
        vi.mocked(log.info).mockClear();

        host.emit({
            type: "log",
            handle: "hello",
            level: "info",
            source: "stdout",
            message: `${"x".repeat(2005)}${secret}${"y".repeat(5000)}\nnext line\n`,
        });
        host.emit({ type: "stream-end", handle: "hello", source: "stdout" });

        const messages = service.logs("hello").entries.map((entry) => entry.message);
        const capped = messages.find((message) => message.startsWith("x".repeat(100)));
        expect(capped?.endsWith("… (truncated)")).toBe(true);
        expect(capped?.length).toBeLessThanOrEqual(2000);
        expect(messages).toContain("next line");
        const all = JSON.stringify([
            ...messages,
            ...vi.mocked(log.info).mock.calls,
            ...vi.mocked(log.warn).mock.calls,
            ...vi.mocked(log.error).mock.calls,
            ...vi.mocked(log.debug).mock.calls,
        ]);
        expect(all).not.toContain("SEC");
        expect(all).not.toContain("CRET");
        expect(all).not.toContain("TWO");
    });

    it("refreshes the secret mask when a replace adds or changes secret fields", async () => {
        const initialFields = [
            {
                key: "token",
                label: "Token",
                kind: "secret",
                default: "old-secret-value",
                required: false,
            },
        ];
        await service.install({ path: writeSource(root, { configFields: initialFields }) });
        service.recordLog("hello", "info", "sees old-secret-value", "plugin");
        expect(service.logs("hello").entries.at(-1)?.message).toBe("sees [redacted]");

        const replacedFields = [
            ...initialFields,
            {
                key: "apiKey",
                label: "API key",
                kind: "secret",
                default: "new-secret-value",
                required: false,
            },
        ];
        await service.install({
            path: writeSource(root, { version: "2.0.0", configFields: replacedFields }),
            replace: true,
        });
        service.recordLog("hello", "info", "old-secret-value and new-secret-value", "plugin");
        expect(service.logs("hello").entries.at(-1)?.message).toBe("[redacted] and [redacted]");
    });

    it("drops a replaced default secret from the mask cache", async () => {
        const first = [
            {
                key: "token",
                label: "Token",
                kind: "secret",
                default: "first-default-secret",
                required: false,
            },
        ];
        await service.install({ path: writeSource(root, { configFields: first }) });
        service.recordLog("hello", "info", "first-default-secret", "plugin");
        expect(service.logs("hello").entries.at(-1)?.message).toBe("[redacted]");

        const second = [
            {
                key: "token",
                label: "Token",
                kind: "secret",
                default: "second-default-secret",
                required: false,
            },
        ];
        await service.install({
            path: writeSource(root, { version: "2.0.0", configFields: second }),
            replace: true,
        });
        service.recordLog("hello", "info", "first-default-secret second-default-secret", "plugin");
        const message = service.logs("hello").entries.at(-1)?.message;
        expect(message).toContain("[redacted]");
        expect(message?.startsWith("first-default-secret ")).toBe(true);
        expect(message).not.toContain("second-default-secret");
    });

    it("logs one masked router error through the service sink", async () => {
        const fields = [
            {
                key: "token",
                label: "Token",
                kind: "secret",
                default: "router-secret-value",
                required: false,
            },
        ];
        await service.install({ path: writeSource(root, { configFields: fields }) });
        const router = new CommandRouter({
            usb: { onEvent: () => () => undefined },
            target: {
                status: (handle) => host.status(handle),
                commands: (handle) => host.commands(handle),
                invoke: () => Promise.reject(new Error("failed with router-secret-value")),
            },
            logLine: (handle, level, message) => service.recordLog(handle, level, message, "host"),
        });

        await expect(router.invoke("hello", "greet")).rejects.toThrow("router-secret-value");

        const errors = service.logs("hello").entries.filter((entry) => entry.level === "error");
        expect(errors).toHaveLength(1);
        expect(errors[0]?.message).toBe('command "greet" failed: failed with [redacted]');
        expect(JSON.stringify(service.logs("hello"))).not.toContain("router-secret-value");
    });
});
