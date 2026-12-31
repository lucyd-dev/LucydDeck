import log from "electron-log/main";
import { isPluginCommandName, PLUGIN_LOG_MAX_LINE_LENGTH } from "@shared/plugins";
import type { PluginCommand, PluginConfigValues, PluginStatus } from "@shared/plugins";
import type { PluginLogLevel, PluginLogSource } from "@shared/ipc";

/**
 * One process per enabled plugin, supervised from the main process. The host
 * owns process lifecycle only: registration snapshots, setup and teardown
 * deadlines, restart backoff and message correlation. Command serialization
 * and the handler timeout live in `CommandRouter`.
 *
 * The launcher is injected so Vitest can run the whole lifecycle without
 * Electron; `electron/main.ts` passes `utilityProcess.fork`.
 */

export interface PluginProcess {
    postMessage(message: unknown): void;
    kill(): void;
    on(event: "message", listener: (message: unknown) => void): void;
    on(event: "exit", listener: (code: number) => void): void;
    /** Captured child output; absent in fakes that do not model streams. */
    stdout?: NodeJS.ReadableStream | null;
    stderr?: NodeJS.ReadableStream | null;
}

export type PluginProcessLauncher = () => PluginProcess;

export interface PluginStartSpec {
    handle: string;
    /** Absolute path of the ESM entry inside the installed folder. */
    entryPath: string;
    /** Absolute path of `plugins/<handle>/data/`, created by the service. */
    dataDir: string;
    version: string;
    name: string;
    config: PluginConfigValues;
}

export type PluginHostEvent =
    | { type: "status"; handle: string; status: PluginStatus; error: string | null }
    | { type: "registrations"; handle: string }
    | {
          type: "log";
          handle: string;
          level: PluginLogLevel;
          source: PluginLogSource;
          message: string;
      };

export interface PluginHostOptions {
    launcher: PluginProcessLauncher;
    setupTimeoutMs?: number;
    teardownTimeoutMs?: number;
    /** Delays before each restart after an unexpected exit. */
    restartDelaysMs?: readonly number[];
    /** A process that lived this long starts a fresh restart budget. */
    healthyUptimeMs?: number;
}

const DEFAULTS = {
    setupTimeoutMs: 5_000,
    teardownTimeoutMs: 2_000,
    restartDelaysMs: [1_000, 2_000, 4_000],
    healthyUptimeMs: 60_000,
} as const;

const LOG_LEVELS = new Set<PluginLogLevel>(["debug", "info", "warn", "error"]);

interface PendingRequest {
    resolve: () => void;
    reject: (error: Error) => void;
}

interface OutputState {
    partial: string;
}

interface ProcessOutput {
    stdout: OutputState;
    stderr: OutputState;
}

interface HostEntry {
    spec: PluginStartSpec | null;
    proc: PluginProcess | null;
    status: PluginStatus;
    error: string | null;
    commands: PluginCommand[];
    /** Restarts scheduled since the last explicit start or healthy run. */
    restarts: number;
    /** When the current process reported ready; `null` before then. */
    readyAt: number | null;
    intentionalStop: boolean;
    setupTimer: ReturnType<typeof setTimeout> | null;
    teardownTimer: ReturnType<typeof setTimeout> | null;
    restartTimer: ReturnType<typeof setTimeout> | null;
    /** In-flight stop; a second stop awaits this instead of starting another. */
    stopping: Promise<void> | null;
    finishStop: (() => void) | null;
    requests: Map<number, PendingRequest>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function normalizeCommands(value: unknown): PluginCommand[] {
    if (!Array.isArray(value)) {
        return [];
    }
    const seen = new Set<string>();
    const commands: PluginCommand[] = [];
    for (const item of value) {
        if (!isRecord(item) || !isPluginCommandName(item.name) || seen.has(item.name)) {
            continue;
        }
        seen.add(item.name);
        commands.push({
            name: item.name,
            ...(typeof item.title === "string" && item.title.trim() !== ""
                ? { title: item.title.trim() }
                : {}),
        });
    }
    return commands;
}

export class PluginHost {
    private readonly launcher: PluginProcessLauncher;
    private readonly setupTimeoutMs: number;
    private readonly teardownTimeoutMs: number;
    private readonly restartDelaysMs: readonly number[];
    private readonly healthyUptimeMs: number;
    private readonly entries = new Map<string, HostEntry>();
    private readonly listeners = new Set<(event: PluginHostEvent) => void>();
    private readonly outputs = new Map<PluginProcess, ProcessOutput>();
    private nextRequestId = 1;

    constructor(options: PluginHostOptions) {
        this.launcher = options.launcher;
        this.setupTimeoutMs = options.setupTimeoutMs ?? DEFAULTS.setupTimeoutMs;
        this.teardownTimeoutMs = options.teardownTimeoutMs ?? DEFAULTS.teardownTimeoutMs;
        this.restartDelaysMs = options.restartDelaysMs ?? DEFAULTS.restartDelaysMs;
        this.healthyUptimeMs = options.healthyUptimeMs ?? DEFAULTS.healthyUptimeMs;
    }

    onEvent(listener: (event: PluginHostEvent) => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    status(handle: string): PluginStatus {
        return this.entries.get(handle)?.status ?? "stopped";
    }

    commands(handle: string): PluginCommand[] {
        return [...(this.entries.get(handle)?.commands ?? [])];
    }

    error(handle: string): string | null {
        return this.entries.get(handle)?.error ?? null;
    }

    /**
     * Start a stopped or failed plugin. A start issued while a stop is still
     * finishing waits for that process, so a quick disable then enable cannot
     * leave two processes (or kill the new one with the old timer).
     */
    async start(spec: PluginStartSpec): Promise<void> {
        const pending = this.entries.get(spec.handle);
        if (pending !== undefined && pending.stopping !== null) {
            await pending.stopping;
        }

        const existing = this.entries.get(spec.handle);
        if (
            existing !== undefined &&
            (existing.status === "starting" || existing.status === "running")
        ) {
            throw new Error(`Plugin ${spec.handle} is already running`);
        }
        const entry: HostEntry = existing ?? {
            spec: null,
            proc: null,
            status: "stopped",
            error: null,
            commands: [],
            restarts: 0,
            readyAt: null,
            intentionalStop: false,
            setupTimer: null,
            teardownTimer: null,
            restartTimer: null,
            stopping: null,
            finishStop: null,
            requests: new Map(),
        };
        entry.spec = spec;
        entry.error = null;
        entry.commands = [];
        entry.restarts = 0;
        entry.readyAt = null;
        entry.intentionalStop = false;
        this.entries.set(spec.handle, entry);
        this.launch(entry);
    }

    private launch(entry: HostEntry): void {
        const spec = entry.spec;
        if (spec === null) {
            return;
        }
        this.clearTimer(entry, "restartTimer");
        entry.status = "starting";
        entry.error = null;
        entry.readyAt = null;
        entry.intentionalStop = false;
        this.emitStatus(entry, spec.handle);
        this.emitLog(spec.handle, "info", "starting", "host");

        let proc: PluginProcess;
        try {
            proc = this.launcher();
        } catch (error) {
            this.markFailed(
                entry,
                spec.handle,
                `The plugin could not be started: ${messageOf(error)}`,
            );
            return;
        }
        entry.proc = proc;
        proc.on("message", (message) => this.onMessage(entry, proc, spec.handle, message));
        proc.on("exit", (code) => this.onExit(entry, proc, spec.handle, code));
        this.attachStream(entry, proc, spec.handle, "stdout", proc.stdout);
        this.attachStream(entry, proc, spec.handle, "stderr", proc.stderr);

        try {
            proc.postMessage({
                type: "init",
                handle: spec.handle,
                version: spec.version,
                name: spec.name,
                entryPath: spec.entryPath,
                dataDir: spec.dataDir,
                config: { ...spec.config },
            });
        } catch (error) {
            this.failProcess(
                entry,
                proc,
                spec.handle,
                `The plugin could not be started: ${messageOf(error)}`,
            );
            return;
        }

        const timer = setTimeout(() => {
            if (entry.setupTimer !== timer) {
                return;
            }
            entry.setupTimer = null;
            this.failProcess(
                entry,
                proc,
                spec.handle,
                "The plugin did not start in time.",
                "setup timed out: The plugin did not start in time.",
            );
        }, this.setupTimeoutMs);
        entry.setupTimer = timer;
    }

    private onMessage(
        entry: HostEntry,
        proc: PluginProcess,
        handle: string,
        message: unknown,
    ): void {
        // A message from a process that has been replaced must never change
        // the current process's state.
        if (entry.proc !== proc || !isRecord(message)) {
            return;
        }
        switch (message.type) {
            case "log": {
                const level = LOG_LEVELS.has(message.level as PluginLogLevel)
                    ? (message.level as PluginLogLevel)
                    : "info";
                const text =
                    typeof message.message === "string" ? message.message : String(message.message);
                this.emitLog(handle, level, text, "plugin");
                return;
            }
            case "ready": {
                if (entry.status !== "starting") {
                    return;
                }
                this.clearTimer(entry, "setupTimer");
                entry.commands = normalizeCommands(message.commands);
                entry.readyAt = Date.now();
                entry.error = null;
                entry.status = "running";
                this.emitStatus(entry, handle);
                this.emit({ type: "registrations", handle });
                this.emitLog(handle, "info", "started", "host");
                return;
            }
            case "setup-error": {
                if (entry.status !== "starting") {
                    return;
                }
                const text =
                    typeof message.message === "string" && message.message.trim() !== ""
                        ? message.message
                        : "setup failed";
                this.failProcess(entry, proc, handle, text, `setup failed: ${text}`);
                return;
            }
            case "result": {
                const id = typeof message.id === "number" ? message.id : -1;
                const pending = entry.requests.get(id);
                if (pending === undefined) {
                    return;
                }
                entry.requests.delete(id);
                if (message.ok === true) {
                    pending.resolve();
                } else {
                    pending.reject(
                        new Error(
                            typeof message.error === "string" && message.error !== ""
                                ? message.error
                                : "Command failed",
                        ),
                    );
                }
                return;
            }
            case "teardown-done": {
                if (entry.stopping === null) {
                    // Only a stop may end the process this way.
                    return;
                }
                // The process still exists until `exit`: keep it (and the
                // deadline) so a replacement cannot start or a folder swap
                // cannot race the old one on a locked file.
                proc.kill();
                return;
            }
            default:
                return;
        }
    }

    private onExit(
        entry: HostEntry,
        proc: PluginProcess,
        handle: string,
        code: number | undefined,
    ): void {
        if (entry.proc !== proc) {
            return;
        }
        this.flushOutput(entry, proc, handle);
        entry.proc = null;
        this.clearTimer(entry, "setupTimer");
        this.clearTimer(entry, "teardownTimer");
        this.rejectPending(entry, "The plugin stopped");
        const readyAt = entry.readyAt;
        entry.readyAt = null;
        this.settleStop(entry);

        if (entry.intentionalStop || entry.status === "stopped") {
            entry.status = "stopped";
            entry.commands = [];
            this.emitStatus(entry, handle);
            return;
        }
        if (entry.status === "failed") {
            return;
        }

        // A plugin that has stayed up for a minute earns a fresh budget; a
        // start-then-crash loop keeps consuming the three restarts.
        if (readyAt !== null && Date.now() - readyAt >= this.healthyUptimeMs) {
            entry.restarts = 0;
        }

        if (entry.restarts < this.restartDelaysMs.length) {
            const delay = this.restartDelaysMs[entry.restarts] ?? 0;
            entry.restarts += 1;
            entry.status = "starting";
            entry.error = null;
            this.emitStatus(entry, handle);
            this.emitLog(
                handle,
                "warn",
                `process exited${typeof code === "number" ? ` (code ${code})` : ""}; ` +
                    `restarting in ${delay} ms`,
                "host",
            );
            entry.restartTimer = setTimeout(() => {
                entry.restartTimer = null;
                this.launch(entry);
            }, delay);
            return;
        }

        this.markFailed(entry, handle, "The plugin kept stopping and will not be started again.");
    }

    private onTeardownTimeout(entry: HostEntry, proc: PluginProcess, handle: string): void {
        if (entry.proc !== proc) {
            return;
        }
        entry.teardownTimer = null;
        this.emitLog(
            handle,
            "warn",
            `teardown did not finish within ${this.teardownTimeoutMs / 1000} seconds; killing it`,
            "host",
        );
        this.flushOutput(entry, proc, handle);
        // Drop the entry's handle on the process before killing it, so a late
        // exit or message from this process is ignored by design.
        entry.proc = null;
        proc.kill();
        this.settleStop(entry);
    }

    private failProcess(
        entry: HostEntry,
        proc: PluginProcess,
        handle: string,
        message: string,
        logMessage: string = message,
    ): void {
        if (entry.proc !== proc) {
            return;
        }
        this.flushOutput(entry, proc, handle);
        entry.proc = null;
        this.markFailed(entry, handle, message, logMessage);
        proc.kill();
    }

    private markFailed(
        entry: HostEntry,
        handle: string,
        message: string,
        logMessage: string = message,
    ): void {
        this.clearTimer(entry, "setupTimer");
        this.clearTimer(entry, "restartTimer");
        entry.status = "failed";
        entry.error = message;
        entry.commands = [];
        entry.readyAt = null;
        entry.intentionalStop = false;
        this.rejectPending(entry, message);
        this.emitStatus(entry, handle);
        this.emitLog(handle, "error", logMessage, "host");
    }

    /** Stop a plugin and wait for its process to end (or be killed). */
    stop(handle: string): Promise<void> {
        const entry = this.entries.get(handle);
        if (entry === undefined) {
            return Promise.resolve();
        }
        if (entry.stopping !== null) {
            return entry.stopping;
        }
        entry.intentionalStop = true;
        entry.status = "stopped";
        entry.error = null;
        entry.commands = [];
        entry.readyAt = null;
        this.clearTimer(entry, "setupTimer");
        this.clearTimer(entry, "restartTimer");
        this.emitStatus(entry, handle);
        this.emitLog(handle, "info", "stopped", "host");

        const proc = entry.proc;
        if (proc === null) {
            return Promise.resolve();
        }
        this.rejectPending(entry, "The plugin stopped");
        const stopping = new Promise<void>((resolve) => {
            entry.finishStop = resolve;
        });
        entry.stopping = stopping;
        try {
            proc.postMessage({ type: "teardown" });
        } catch {
            // The process is already gone; the exit handler or the deadline
            // below settles the wait.
        }
        const timer = setTimeout(
            () => this.onTeardownTimeout(entry, proc, handle),
            this.teardownTimeoutMs,
        );
        entry.teardownTimer = timer;
        return stopping;
    }

    private settleStop(entry: HostEntry): void {
        const resolve = entry.finishStop;
        entry.finishStop = null;
        entry.stopping = null;
        resolve?.();
    }

    /** Stop then start on the same spec, resetting the restart budget. */
    async restart(spec: PluginStartSpec): Promise<void> {
        await this.stop(spec.handle);
        await this.start(spec);
    }

    /** Stop every process; used on quit. */
    async stopAll(): Promise<void> {
        await Promise.all([...this.entries.keys()].map((handle) => this.stop(handle)));
    }

    /** Reject a pending command with the handler's error. */
    invoke(handle: string, command: string): Promise<void> {
        const entry = this.entries.get(handle);
        if (
            entry === undefined ||
            entry.proc === null ||
            entry.stopping !== null ||
            entry.status !== "running"
        ) {
            return Promise.reject(new Error(`Plugin ${handle} is not running`));
        }
        const proc = entry.proc;
        const id = this.nextRequestId++;
        return new Promise<void>((resolve, reject) => {
            entry.requests.set(id, { resolve, reject });
            try {
                proc.postMessage({ type: "invoke", id, command });
            } catch (error) {
                entry.requests.delete(id);
                reject(new Error(`Could not reach plugin ${handle}: ${messageOf(error)}`));
            }
        });
    }

    private rejectPending(entry: HostEntry, message: string): void {
        const pending = [...entry.requests.values()];
        entry.requests.clear();
        for (const request of pending) {
            request.reject(new Error(message));
        }
    }

    private clearTimer(
        entry: HostEntry,
        timer: "setupTimer" | "teardownTimer" | "restartTimer",
    ): void {
        const handle = entry[timer];
        if (handle !== null) {
            clearTimeout(handle);
            entry[timer] = null;
        }
    }

    private emitStatus(entry: HostEntry, handle: string): void {
        this.emit({
            type: "status",
            handle,
            status: entry.status,
            error: entry.error,
        });
    }

    private emitLog(
        handle: string,
        level: PluginLogLevel,
        message: string,
        source: PluginLogSource,
    ): void {
        this.emit({ type: "log", handle, level, source, message });
    }

    /** Buffered line capture for one child stream; stale processes are ignored. */
    private attachStream(
        entry: HostEntry,
        proc: PluginProcess,
        handle: string,
        source: "stdout" | "stderr",
        stream: NodeJS.ReadableStream | null | undefined,
    ): void {
        if (stream === undefined || stream === null) {
            return;
        }
        let output = this.outputs.get(proc);
        if (output === undefined) {
            output = { stdout: { partial: "" }, stderr: { partial: "" } };
            this.outputs.set(proc, output);
        }
        const streamOutput = output[source];
        stream.on("data", (chunk: unknown) => {
            if (entry.proc !== proc) {
                return;
            }
            const text = typeof chunk === "string" ? chunk : String(chunk);
            const parts = (streamOutput.partial + text).split("\n");
            streamOutput.partial = parts.pop() ?? "";
            for (const raw of parts) {
                const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
                this.emitStreamLine(handle, source, line);
            }
            if (streamOutput.partial.length > PLUGIN_LOG_MAX_LINE_LENGTH) {
                // Keep one character past the limit so the sink adds its
                // truncation suffix, and bound the buffer for a line that
                // never ends.
                streamOutput.partial = streamOutput.partial.slice(
                    0,
                    PLUGIN_LOG_MAX_LINE_LENGTH + 1,
                );
            }
        });
        stream.on("error", (error: unknown) => {
            if (entry.proc !== proc) {
                return;
            }
            log.warn(`[plugin] ${source} stream failed: ${messageOf(error)}`);
        });
    }

    private emitStreamLine(handle: string, source: "stdout" | "stderr", message: string): void {
        this.emitLog(handle, source === "stdout" ? "info" : "error", message, source);
    }

    /** Flush trailing partial lines and forget one process's stream buffers. */
    private flushOutput(entry: HostEntry, proc: PluginProcess, handle: string): void {
        const output = this.outputs.get(proc);
        if (output === undefined) {
            return;
        }
        this.outputs.delete(proc);
        if (entry.proc !== proc) {
            return;
        }
        for (const source of ["stdout", "stderr"] as const) {
            const partial = output[source].partial;
            if (partial !== "") {
                this.emitStreamLine(handle, source, partial);
            }
        }
    }

    private emit(event: PluginHostEvent): void {
        for (const listener of [...this.listeners]) {
            try {
                listener(event);
            } catch (error) {
                log.warn(`[plugin] host listener failed: ${messageOf(error)}`);
            }
        }
    }
}
