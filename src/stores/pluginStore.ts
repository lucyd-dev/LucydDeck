import { ref } from "vue";
import { defineStore } from "pinia";
import type {
    PluginConfigSnapshot,
    PluginInspectResult,
    PluginLogEntry,
    PluginMeta,
} from "@shared/ipc";
import { PLUGIN_LOG_MAX_ENTRIES, type PluginConfigValues } from "@shared/plugins";
import { pluginsClient, storageClient } from "@/ipc/client";
import { eventChannels, on } from "@/ipc/events";
import type { PluginRegistration } from "@/actions/registry";
import { buildDeleteDialog, runDeleteWithReferences } from "@/device/deleteWithReferences";
import type { DeleteDialogModel } from "@/device/deleteWithReferences";
import { pluginCommandProblem } from "@/editor/pluginCommandProblem";
import type { DeleteWithReferencesPorts } from "@/device/deleteWithReferences";
import { useAppStore } from "@/stores/appStore";
import { useProfileStore } from "@/stores/profileStore";
import { useUsbStore } from "@/stores/usbStore";

/**
 * Installed plugins, their config snapshots and the registration revision the
 * picker watches. Main owns the processes; this store mirrors their status and
 * turns status/registration pushes into a fresh list.
 */
export type PluginRemovalView = Pick<
    DeleteDialogModel,
    "title" | "message" | "notes" | "confirmLabel"
> & {
    handle: string;
    name: string;
    cancelLabel: string;
};

export const usePluginStore = defineStore("plugins", () => {
    const plugins = ref<PluginMeta[]>([]);
    const configs = ref<Record<string, PluginConfigSnapshot>>({});
    const lastError = ref<string | null>(null);
    /** Last error log line per plugin, shown on its row rather than globally. */
    const logErrors = ref<Record<string, string>>({});
    /** Bounded session log entries per plugin, merged by seq. */
    const logEntries = ref<Record<string, PluginLogEntry[]>>({});
    /** Entries evicted from the main ring per plugin. */
    const logDropped = ref<Record<string, number>>({});
    /** Bumped when a plugin's command list changes; the picker reloads on it. */
    const registrationRevision = ref(0);
    const loading = ref(false);
    const removalState = ref<PluginRemovalView | null>(null);
    let pendingContext: { handle: string; name: string } | null = null;
    let pendingDecision: ((confirmed: boolean) => void) | null = null;
    let pendingToken = 0;
    let activeRemoval: Promise<boolean> | null = null;

    let initialization: Promise<boolean> | null = null;
    let refreshSeq = 0;
    let activeRefreshes = 0;
    let logLoadToken = 0;
    const activeLogLoads = new Map<string, number>();

    function mergeLogEntries(
        existing: readonly PluginLogEntry[],
        incoming: readonly PluginLogEntry[],
    ): { entries: PluginLogEntry[]; evicted: number } {
        const bySeq = new Map<number, PluginLogEntry>();
        for (const entry of existing) {
            bySeq.set(entry.seq, entry);
        }
        for (const entry of incoming) {
            bySeq.set(entry.seq, entry);
        }
        const merged = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
        return {
            entries: merged.slice(-PLUGIN_LOG_MAX_ENTRIES),
            evicted: Math.max(0, merged.length - PLUGIN_LOG_MAX_ENTRIES),
        };
    }

    function clearLogs(handle: string): void {
        activeLogLoads.delete(handle);
        logLoadToken += 1;
        const entries = { ...logEntries.value };
        delete entries[handle];
        logEntries.value = entries;
        const dropped = { ...logDropped.value };
        delete dropped[handle];
        logDropped.value = dropped;
    }

    function clearError(): void {
        lastError.value = null;
    }

    function refresh(): Promise<boolean> {
        const seq = ++refreshSeq;
        activeRefreshes++;
        loading.value = true;
        return (async () => {
            try {
                const result = await pluginsClient.list();
                // A newer refresh owns the list and error state now.
                if (seq !== refreshSeq) {
                    return false;
                }
                if (!result.ok) {
                    // The list failure is shown as a persistent error with a
                    // retry; a toast would only duplicate it.
                    lastError.value = result.error;
                    return false;
                }
                plugins.value = result.data;
                clearError();
                return true;
            } finally {
                activeRefreshes--;
                if (activeRefreshes === 0) {
                    loading.value = false;
                }
            }
        })();
    }

    function init(): Promise<boolean> {
        if (initialization !== null) {
            return initialization;
        }
        on(eventChannels.plugin, (payload) => {
            if (payload.type === "status") {
                const plugin = plugins.value.find((item) => item.handle === payload.handle);
                if (plugin !== undefined) {
                    plugin.status = payload.status;
                    plugin.error = payload.error;
                    if (payload.status !== "running") {
                        plugin.commands = [];
                    }
                }
                return;
            }
            if (payload.type === "registrations") {
                // Refresh first: the revision is what tells the picker to
                // reload, so it must land after the command lists do.
                void refresh().then(() => {
                    registrationRevision.value += 1;
                });
                return;
            }
            const entry: PluginLogEntry = {
                seq: payload.seq,
                timestamp: payload.timestamp,
                level: payload.level,
                source: payload.source,
                message: payload.message,
            };
            const current = logEntries.value[payload.handle] ?? [];
            const merged = mergeLogEntries(current, [entry]);
            logEntries.value = {
                ...logEntries.value,
                [payload.handle]: merged.entries,
            };
            if (merged.evicted > 0) {
                logDropped.value = {
                    ...logDropped.value,
                    [payload.handle]: (logDropped.value[payload.handle] ?? 0) + merged.evicted,
                };
            }
            if (payload.level === "error") {
                // A handler or setup log belongs to one plugin's row; keeping
                // it in `lastError` would leave a global banner behind.
                logErrors.value = { ...logErrors.value, [payload.handle]: payload.message };
            }
        });
        initialization = refresh();
        return initialization;
    }

    /** Provider payload: every installed plugin, disabled ones without commands. */
    function registrations(): PluginRegistration[] {
        return plugins.value.map((plugin) => ({
            handle: plugin.handle,
            label: plugin.name,
            iconDataUrl: plugin.iconDataUrl,
            commands:
                plugin.status === "running"
                    ? plugin.commands.map((command) => ({
                          command: command.name,
                          ...(command.title === undefined ? {} : { title: command.title }),
                      }))
                    : [],
        }));
    }

    function find(handle: string): PluginMeta | undefined {
        return plugins.value.find((plugin) => plugin.handle === handle);
    }

    async function inspect(path?: string): Promise<PluginInspectResult | null> {
        const result = await pluginsClient.inspect(path);
        if (!result.ok) {
            lastError.value = result.error;
            return null;
        }
        clearError();
        return result.data;
    }

    async function install(path: string, replace: boolean): Promise<PluginMeta | null> {
        const result = await pluginsClient.install(path, replace);
        if (!result.ok) {
            lastError.value = result.error;
            return null;
        }
        const refreshed = await refresh();
        if (refreshed) {
            useAppStore().pushToast(
                "success",
                `Installed ${result.data.name} ${result.data.version}`,
            );
        }
        return result.data;
    }

    async function setEnabled(handle: string, enabled: boolean): Promise<boolean> {
        const result = await pluginsClient.setEnabled(handle, enabled);
        if (!result.ok) {
            lastError.value = result.error;
            useAppStore().pushToast("error", result.error);
            await refresh();
            return false;
        }
        delete logErrors.value[handle];
        await refresh();
        return true;
    }

    async function restart(handle: string): Promise<boolean> {
        const result = await pluginsClient.restart(handle);
        if (!result.ok) {
            lastError.value = result.error;
            useAppStore().pushToast("error", result.error);
            await refresh();
            return false;
        }
        delete logErrors.value[handle];
        await refresh();
        return true;
    }

    const removalPorts: DeleteWithReferencesPorts = {
        async scan(query) {
            const result = await storageClient.scanReferences(query);
            return result.ok ? result.data : null;
        },
        present(target, readContext, notesPromise) {
            const context = pendingContext;
            if (context === null) {
                return Promise.resolve(false);
            }
            const model = buildDeleteDialog(target, readContext());
            const token = ++pendingToken;
            removalState.value = {
                handle: context.handle,
                name: context.name,
                title: model.title,
                message: model.message,
                notes: [],
                confirmLabel: model.confirmLabel,
                cancelLabel: model.cancelLabel ?? "Cancel",
            };
            void notesPromise.then((notes) => {
                if (token !== pendingToken || pendingContext?.handle !== context.handle) {
                    return;
                }
                const current = removalState.value;
                if (current !== null) {
                    removalState.value = { ...current, notes };
                }
            });
            return new Promise<boolean>((resolve) => {
                pendingDecision = resolve;
            });
        },
        toast(level, message) {
            useAppStore().pushToast(level, message);
        },
        finish(_target, success) {
            if (!success) {
                return;
            }
            pendingToken++;
            pendingContext = null;
            pendingDecision = null;
            removalState.value = null;
        },
    };

    async function runPluginRemoval(
        handle: string,
        name: string,
        retry: boolean,
    ): Promise<boolean> {
        const ports: DeleteWithReferencesPorts = retry
            ? {
                  ...removalPorts,
                  present: async () => Promise.resolve(true),
              }
            : removalPorts;
        const flow = runDeleteWithReferences(
            {
                target: { kind: "plugin", handle, name },
                context: () => ({
                    connected: useUsbStore().connected,
                    activeProfile: useProfileStore().session.activeProfile,
                }),
                skipScan: retry,
                call: async () => {
                    const result = await pluginsClient.remove(handle);
                    if (!result.ok) {
                        lastError.value = result.error;
                        return { kind: "plugin", ok: false, error: result.error };
                    }
                    return { kind: "plugin", ok: true };
                },
                applyAftermath: async () => {
                    delete configs.value[handle];
                    delete logErrors.value[handle];
                    clearLogs(handle);
                },
                refresh: () => refresh(),
            },
            ports,
        );
        activeRemoval = flow.then((result) => result.ok);
        try {
            return await activeRemoval;
        } finally {
            activeRemoval = null;
        }
    }

    /**
     * Open the removal dialog immediately; reference notes stream in while
     * the user reads it. Returns true only after the plugin was removed.
     */
    async function beginRemove(handle: string): Promise<boolean> {
        const plugin = find(handle);
        if (plugin === undefined || activeRemoval !== null || removalState.value !== null) {
            return false;
        }
        pendingContext = { handle, name: plugin.name };
        return runPluginRemoval(handle, plugin.name, false);
    }

    /** Confirm the open removal dialog; after a failure this retries it. */
    async function confirmRemove(): Promise<boolean> {
        const decision = pendingDecision;
        if (decision !== null) {
            pendingDecision = null;
            decision(true);
            return activeRemoval ?? false;
        }
        if (removalState.value === null || pendingContext === null || activeRemoval !== null) {
            return false;
        }
        return runPluginRemoval(pendingContext.handle, pendingContext.name, true);
    }

    function cancelRemove(): void {
        if (removalState.value === null) {
            return;
        }
        pendingToken++;
        const decision = pendingDecision;
        pendingDecision = null;
        pendingContext = null;
        removalState.value = null;
        decision?.(false);
    }

    /**
     * Load one plugin's session log snapshot and merge it with live entries
     * by seq. Returns an error string for the dialog to show inline; never
     * touches the global banner.
     */
    async function loadLogs(handle: string): Promise<string | null> {
        const token = ++logLoadToken;
        activeLogLoads.set(handle, token);
        const result = await pluginsClient.logs(handle);
        if (activeLogLoads.get(handle) !== token) {
            return null;
        }
        if (!result.ok) {
            return result.error;
        }
        const current = logEntries.value[handle] ?? [];
        logEntries.value = {
            ...logEntries.value,
            [handle]: mergeLogEntries(current, result.data.entries).entries,
        };
        // The snapshot's counter from the main ring is authoritative; local
        // live evictions must not be added on top of it.
        logDropped.value = { ...logDropped.value, [handle]: result.data.dropped };
        return null;
    }

    /** Ignore an in-flight log load when the dialog closes. */
    function cancelLogLoad(handle: string): void {
        activeLogLoads.delete(handle);
        logLoadToken += 1;
    }

    async function getConfig(handle: string): Promise<PluginConfigSnapshot | null> {
        const result = await pluginsClient.getConfig(handle);
        if (!result.ok) {
            lastError.value = result.error;
            return null;
        }
        configs.value[handle] = result.data;
        clearError();
        return result.data;
    }

    async function setConfig(
        handle: string,
        values: PluginConfigValues,
    ): Promise<PluginConfigSnapshot | null> {
        const result = await pluginsClient.setConfig(handle, values);
        if (!result.ok) {
            lastError.value = result.error;
            return null;
        }
        configs.value[handle] = result.data;
        delete logErrors.value[handle];
        const refreshed = await refresh();
        if (refreshed) {
            const name = find(handle)?.name ?? "plugin";
            useAppStore().pushToast("success", `Saved config for ${name}`);
        }
        return result.data;
    }

    /** Run one command by hand; returns the handler's error, if any. */
    async function invoke(handle: string, command: string): Promise<string | null> {
        const result = await pluginsClient.invoke(handle, command);
        if (!result.ok) {
            lastError.value = result.error;
            return result.error;
        }
        delete logErrors.value[handle];
        clearError();
        return null;
    }

    /**
     * Why a `CMD:<handle>:<command>` step would do nothing, or `null` when it
     * is ready to run. Used by the inspector's advisory line.
     */
    function commandProblem(handle: string, command: string): string | null {
        return pluginCommandProblem(find(handle), command);
    }

    return {
        plugins,
        configs,
        lastError,
        logErrors,
        logEntries,
        logDropped,
        registrationRevision,
        loading,
        removal: removalState,
        init,
        refresh,
        registrations,
        find,
        inspect,
        install,
        setEnabled,
        restart,
        beginRemove,
        confirmRemove,
        cancelRemove,
        loadLogs,
        cancelLogLoad,
        getConfig,
        setConfig,
        invoke,
        commandProblem,
    };
});
