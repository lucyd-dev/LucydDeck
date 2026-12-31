import type {
    PluginLogEntry,
    PluginLogLevel,
    PluginLogSnapshot,
    PluginLogSource,
} from "@shared/ipc";
import {
    PLUGIN_LOG_MAX_ENTRIES,
    PLUGIN_LOG_MAX_LINE_LENGTH,
    PLUGIN_LOG_TRUNCATED_SUFFIX,
} from "@shared/plugins";

/**
 * Per-plugin, bounded, session-only log storage. Pure: no Electron or file
 * logging imports. `PluginService` is the one sink that feeds it.
 */

export interface PluginLogBufferOptions {
    /** Injectable epoch-millisecond clock; defaults to `Date.now`. */
    now?: () => number;
    maxEntries?: number;
    maxLineLength?: number;
}

export interface PluginLogInput {
    level: PluginLogLevel;
    source: PluginLogSource;
    message: string;
    /** Current non-empty secret config values of this plugin. */
    secrets?: readonly string[];
}

interface HandleState {
    entries: PluginLogEntry[];
    nextSeq: number;
    dropped: number;
}

/** Replace every exact occurrence of a non-empty secret with `[redacted]`. */
export function maskSecrets(message: string, secrets: readonly string[]): string {
    let result = message;
    const ordered = [...new Set(secrets.filter((secret) => secret !== ""))].sort(
        (a, b) => b.length - a.length,
    );
    for (const secret of ordered) {
        result = result.split(secret).join("[redacted]");
    }
    return result;
}

/** Split message text into single lines on `\r?\n`, dropping one trailing newline. */
export function splitLogLines(message: string): string[] {
    const lines = message.split(/\r?\n/);
    if (lines.length > 1 && lines[lines.length - 1] === "") {
        lines.pop();
    }
    return lines;
}

/** Truncate a masked line to the limit, including the suffix. */
export function truncateLogLine(
    line: string,
    maxLineLength: number = PLUGIN_LOG_MAX_LINE_LENGTH,
): string {
    if (line.length <= maxLineLength) {
        return line;
    }
    const keep = Math.max(0, maxLineLength - PLUGIN_LOG_TRUNCATED_SUFFIX.length);
    return line.slice(0, keep) + PLUGIN_LOG_TRUNCATED_SUFFIX;
}

export class PluginLogBuffer {
    private readonly now: () => number;
    private readonly maxEntries: number;
    private readonly maxLineLength: number;
    private readonly handles = new Map<string, HandleState>();

    constructor(options: PluginLogBufferOptions = {}) {
        this.now = options.now ?? Date.now;
        this.maxEntries = options.maxEntries ?? PLUGIN_LOG_MAX_ENTRIES;
        this.maxLineLength = options.maxLineLength ?? PLUGIN_LOG_MAX_LINE_LENGTH;
    }

    /**
     * Mask, split and truncate one message, append each line and return the
     * appended entries in order for the caller's other sinks.
     */
    record(handle: string, input: PluginLogInput): PluginLogEntry[] {
        const state = this.stateFor(handle);
        const timestamp = this.now();
        const masked = maskSecrets(input.message, input.secrets ?? []);
        const appended: PluginLogEntry[] = [];
        for (const raw of splitLogLines(masked)) {
            const entry: PluginLogEntry = {
                seq: state.nextSeq,
                timestamp,
                level: input.level,
                source: input.source,
                message: truncateLogLine(raw, this.maxLineLength),
            };
            state.nextSeq += 1;
            state.entries.push(entry);
            if (state.entries.length > this.maxEntries) {
                state.entries.shift();
                state.dropped += 1;
            }
            appended.push(entry);
        }
        return appended;
    }

    /** Copy of one handle's current entries and evicted count. */
    snapshot(handle: string): PluginLogSnapshot {
        const state = this.handles.get(handle);
        if (state === undefined) {
            return { handle, entries: [], dropped: 0 };
        }
        return {
            handle,
            entries: state.entries.map((entry) => ({ ...entry })),
            dropped: state.dropped,
        };
    }

    dropped(handle: string): number {
        return this.handles.get(handle)?.dropped ?? 0;
    }

    /** Forget a handle's buffer and counters (plugin removal). */
    clear(handle: string): void {
        this.handles.delete(handle);
    }

    private stateFor(handle: string): HandleState {
        let state = this.handles.get(handle);
        if (state === undefined) {
            state = { entries: [], nextSeq: 1, dropped: 0 };
            this.handles.set(handle, state);
        }
        return state;
    }
}
