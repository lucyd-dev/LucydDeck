import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { PluginEventPayload, PluginLogEntry, PluginLogLevel, PluginMeta } from "@shared/ipc";
import { pluginsClient } from "@/ipc/client";
import { usePluginStore } from "./pluginStore";

const mocks = vi.hoisted(() => ({
    listeners: new Map<string, (payload: unknown) => void>(),
    pushToast: vi.fn(),
    scanReferences: vi.fn(),
}));

vi.mock("@/ipc/client", () => ({
    pluginsClient: {
        list: vi.fn(),
        inspect: vi.fn(),
        install: vi.fn(),
        setEnabled: vi.fn(),
        restart: vi.fn(),
        remove: vi.fn(),
        getConfig: vi.fn(),
        setConfig: vi.fn(),
        logs: vi.fn(),
        invoke: vi.fn(),
    },
    storageClient: {
        scanReferences: mocks.scanReferences,
    },
}));

vi.mock("@/ipc/events", () => ({
    eventChannels: { plugin: "plugin:event" },
    on: (channel: string, handler: (payload: unknown) => void) => {
        mocks.listeners.set(channel, handler);
        return 1;
    },
}));

vi.mock("@/stores/appStore", () => ({
    useAppStore: () => ({ pushToast: mocks.pushToast }),
}));

function meta(overrides: Partial<PluginMeta> = {}): PluginMeta {
    return {
        handle: "hello",
        name: "Hello",
        description: "Example",
        version: "1.0.0",
        apiVersion: 1,
        iconDataUrl: null,
        enabled: true,
        status: "running",
        error: null,
        commands: [{ name: "greet", title: "Say hello" }],
        hasConfig: true,
        ...overrides,
    };
}

function emit(payload: PluginEventPayload): void {
    mocks.listeners.get("plugin:event")?.(payload);
}

let nextLogSeq = 1;

function logEvent(
    handle: string,
    level: PluginLogLevel,
    message: string,
    overrides: Partial<PluginLogEntry> = {},
): PluginEventPayload {
    const seq = overrides.seq ?? nextLogSeq++;
    return {
        type: "log",
        handle,
        level,
        message,
        seq,
        timestamp: 1000 + seq,
        source: "plugin",
        ...overrides,
    };
}

function emitLog(
    handle: string,
    level: PluginLogLevel,
    message: string,
    overrides: Partial<PluginLogEntry> = {},
): void {
    emit(logEvent(handle, level, message, overrides));
}

describe("pluginStore", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        mocks.listeners.clear();
        nextLogSeq = 1;
        vi.resetAllMocks();
        vi.mocked(pluginsClient.list).mockResolvedValue({ ok: true, data: [meta()] });
        mocks.scanReferences.mockResolvedValue({ ok: true, data: { hits: [], partial: false } });
    });

    it("loads the list and maps it to picker registrations", async () => {
        vi.mocked(pluginsClient.list).mockResolvedValue({
            ok: true,
            data: [meta({ iconDataUrl: "data:image/png;base64,AAAA" })],
        });
        const store = usePluginStore();
        await store.init();

        expect(store.plugins).toHaveLength(1);
        expect(store.registrations()).toEqual([
            {
                handle: "hello",
                label: "Hello",
                iconDataUrl: "data:image/png;base64,AAAA",
                commands: [{ command: "greet", title: "Say hello" }],
            },
        ]);
    });

    it("keeps a disabled plugin row with no commands", async () => {
        vi.mocked(pluginsClient.list).mockResolvedValue({
            ok: true,
            data: [meta({ enabled: false, status: "stopped" })],
        });
        const store = usePluginStore();
        await store.init();

        expect(store.registrations()).toEqual([
            { handle: "hello", label: "Hello", iconDataUrl: null, commands: [] },
        ]);
    });

    it("applies status pushes and clears commands until it runs again", async () => {
        const store = usePluginStore();
        await store.init();

        emit({ type: "status", handle: "hello", status: "failed", error: "boom" });
        expect(store.plugins[0]?.status).toBe("failed");
        expect(store.plugins[0]?.commands).toEqual([]);

        emit({ type: "registrations" });
        await vi.waitFor(() => expect(store.registrationRevision).toBe(1));
        expect(pluginsClient.list).toHaveBeenCalledTimes(2);
    });

    it("stores config snapshots and sends sanitized values", async () => {
        vi.mocked(pluginsClient.getConfig).mockResolvedValue({
            ok: true,
            data: { handle: "hello", fields: [], values: { greeting: "Hello" } },
        });
        vi.mocked(pluginsClient.setConfig).mockResolvedValue({
            ok: true,
            data: { handle: "hello", fields: [], values: { greeting: "Hi" } },
        });

        const store = usePluginStore();
        await store.init();
        await store.getConfig("hello");
        expect(store.configs.hello?.values).toEqual({ greeting: "Hello" });

        const saved = await store.setConfig("hello", { greeting: "Hi" });
        expect(saved?.values).toEqual({ greeting: "Hi" });
        expect(store.configs.hello?.values).toEqual({ greeting: "Hi" });
    });

    it("keeps a plugin log error on its row and out of the global banner", async () => {
        const store = usePluginStore();
        await store.init();

        emitLog("hello", "error", "handler exploded");

        expect(store.logErrors.hello).toBe("handler exploded");
        expect(store.lastError).toBeNull();
    });

    it("clears a stale banner when the list refreshes", async () => {
        vi.mocked(pluginsClient.list).mockResolvedValueOnce({
            ok: false,
            error: "list failed",
        });
        const store = usePluginStore();
        await store.init();
        expect(store.lastError).toBe("list failed");

        await store.refresh();
        expect(store.lastError).toBeNull();
    });

    it("clears the banner and the row error after a successful run", async () => {
        vi.mocked(pluginsClient.invoke).mockResolvedValueOnce({ ok: false, error: "boom" });
        const store = usePluginStore();
        await store.init();
        await store.invoke("hello", "greet");
        expect(store.lastError).toBe("boom");

        emitLog("hello", "error", "log boom");
        expect(store.logErrors.hello).toBe("log boom");

        vi.mocked(pluginsClient.invoke).mockResolvedValueOnce({ ok: true, data: undefined });
        await store.invoke("hello", "greet");
        expect(store.lastError).toBeNull();
        expect(store.logErrors.hello).toBeUndefined();
    });

    it("shows the handler error returned by a manual run", async () => {
        vi.mocked(pluginsClient.invoke).mockResolvedValue({ ok: false, error: "boom" });
        const store = usePluginStore();
        await store.init();

        expect(await store.invoke("hello", "greet")).toBe("boom");
        expect(store.lastError).toBe("boom");
    });

    it("names why a CMD step would do nothing", async () => {
        const store = usePluginStore();
        await store.init();

        expect(store.commandProblem("missing", "go")).toBe(
            "This action needs a plugin that is not installed.",
        );
        expect(store.commandProblem("hello", "unknown")).toBe(
            "Hello does not offer this action anymore.",
        );

        emit({ type: "status", handle: "hello", status: "stopped", error: null });
        expect(store.commandProblem("hello", "greet")).toBe(
            "This action needs Hello, which is not running.",
        );
    });

    it("exposes a loading state while the plugin list is being read", async () => {
        let finish: (value: { ok: true; data: PluginMeta[] }) => void = () => {};
        vi.mocked(pluginsClient.list).mockReturnValueOnce(
            new Promise((resolve) => {
                finish = resolve;
            }),
        );
        const store = usePluginStore();
        expect(store.loading).toBe(false);
        const loading = store.refresh();
        expect(store.loading).toBe(true);
        finish({ ok: true, data: [meta()] });
        await loading;
        expect(store.loading).toBe(false);
        expect(store.plugins).toHaveLength(1);
    });

    it("keeps a list failure as a persistent error instead of a toast", async () => {
        vi.mocked(pluginsClient.list).mockResolvedValueOnce({
            ok: false,
            error: "list failed",
        });
        const store = usePluginStore();
        await store.init();
        expect(store.lastError).toBe("list failed");
        expect(mocks.pushToast).not.toHaveBeenCalled();
    });

    it("keeps a failed refresh error visible after an otherwise successful action", async () => {
        vi.mocked(pluginsClient.setConfig).mockResolvedValue({
            ok: true,
            data: { handle: "hello", fields: [], values: {} },
        });
        const store = usePluginStore();
        await store.init();
        mocks.pushToast.mockClear();

        vi.mocked(pluginsClient.list).mockResolvedValueOnce({
            ok: false,
            error: "list failed after save",
        });
        const saved = await store.setConfig("hello", {});
        expect(saved).not.toBeNull();
        expect(store.lastError).toBe("list failed after save");
        expect(mocks.pushToast).not.toHaveBeenCalledWith(
            "success",
            expect.stringContaining("Saved config"),
        );
    });

    describe("session logs", () => {
        it("appends live entries in seq order, deduplicates and caps at 500", async () => {
            const store = usePluginStore();
            await store.init();

            emitLog("hello", "info", "second", { seq: 2 });
            emitLog("hello", "warn", "first", { seq: 1 });
            emitLog("hello", "error", "second again", { seq: 2 });
            expect(store.logEntries.hello?.map((entry) => [entry.seq, entry.message])).toEqual([
                [1, "first"],
                [2, "second again"],
            ]);
            expect(store.logErrors.hello).toBe("second again");

            for (let seq = 3; seq <= 505; seq += 1) {
                emitLog("hello", "debug", `line ${seq}`, { seq });
            }
            const entries = store.logEntries.hello ?? [];
            expect(entries).toHaveLength(500);
            expect(entries[0]?.seq).toBe(6);
            expect(entries.at(-1)?.seq).toBe(505);
            expect(store.logDropped.hello).toBe(5);
        });

        it("counts live evictions without double-counting a snapshot", async () => {
            const snapshotEntries: PluginLogEntry[] = [];
            for (let seq = 1; seq <= 500; seq += 1) {
                snapshotEntries.push({
                    seq,
                    timestamp: 1000 + seq,
                    level: "info",
                    source: "host",
                    message: `line ${seq}`,
                });
            }
            vi.mocked(pluginsClient.logs).mockResolvedValue({
                ok: true,
                data: { handle: "hello", entries: snapshotEntries, dropped: 3 },
            });
            const store = usePluginStore();
            await store.init();
            await store.loadLogs("hello");
            expect(store.logDropped.hello).toBe(3);

            emitLog("hello", "info", "line 501", { seq: 501 });
            expect(store.logEntries.hello).toHaveLength(500);
            expect(store.logEntries.hello?.[0]?.seq).toBe(2);
            expect(store.logDropped.hello).toBe(4);

            vi.mocked(pluginsClient.logs).mockResolvedValue({
                ok: true,
                data: { handle: "hello", entries: store.logEntries.hello ?? [], dropped: 4 },
            });
            await store.loadLogs("hello");
            expect(store.logDropped.hello).toBe(4);
        });

        it("merges a snapshot with in-flight live entries without gaps or duplicates", async () => {
            let resolveLogs: (value: {
                ok: true;
                data: { handle: string; entries: PluginLogEntry[]; dropped: number };
            }) => void = () => {};
            vi.mocked(pluginsClient.logs).mockReturnValue(
                new Promise((resolve) => {
                    resolveLogs = resolve;
                }),
            );
            const store = usePluginStore();
            await store.init();

            const loading = store.loadLogs("hello");
            emitLog("hello", "info", "live three", { seq: 3 });
            emitLog("hello", "info", "live four", { seq: 4 });
            resolveLogs({
                ok: true,
                data: {
                    handle: "hello",
                    entries: [
                        {
                            seq: 1,
                            timestamp: 1001,
                            level: "info",
                            source: "host",
                            message: "one",
                        },
                        {
                            seq: 2,
                            timestamp: 1002,
                            level: "info",
                            source: "plugin",
                            message: "two",
                        },
                        {
                            seq: 3,
                            timestamp: 1003,
                            level: "info",
                            source: "plugin",
                            message: "live three",
                        },
                    ],
                    dropped: 7,
                },
            });
            expect(await loading).toBeNull();
            expect(store.logEntries.hello?.map((entry) => entry.seq)).toEqual([1, 2, 3, 4]);
            expect(store.logDropped.hello).toBe(7);
        });

        it("returns a load error string without setting the global banner", async () => {
            vi.mocked(pluginsClient.logs).mockResolvedValue({ ok: false, error: "load failed" });
            const store = usePluginStore();
            await store.init();

            expect(await store.loadLogs("hello")).toBe("load failed");
            expect(store.lastError).toBeNull();
            expect(store.logEntries.hello).toBeUndefined();
            expect(mocks.pushToast).not.toHaveBeenCalled();
        });

        it("loads logs for stopped and failed plugins", async () => {
            vi.mocked(pluginsClient.list).mockResolvedValue({
                ok: true,
                data: [
                    meta({ handle: "stopped", status: "stopped", enabled: false }),
                    meta({ handle: "failed", status: "failed", error: "boom" }),
                ],
            });
            vi.mocked(pluginsClient.logs).mockImplementation(async (handle: string) => ({
                ok: true as const,
                data: {
                    handle,
                    entries: [
                        {
                            seq: 1,
                            timestamp: 1,
                            level: "info" as const,
                            source: "host" as const,
                            message: `log for ${handle}`,
                        },
                    ],
                    dropped: 0,
                },
            }));
            const store = usePluginStore();
            await store.init();

            expect(await store.loadLogs("stopped")).toBeNull();
            expect(await store.loadLogs("failed")).toBeNull();
            expect(store.logEntries.stopped?.[0]?.message).toBe("log for stopped");
            expect(store.logEntries.failed?.[0]?.message).toBe("log for failed");
        });

        it("clears logs on removal and ignores a late response", async () => {
            let resolveLogs: (value: {
                ok: true;
                data: { handle: string; entries: PluginLogEntry[]; dropped: number };
            }) => void = () => {};
            vi.mocked(pluginsClient.logs).mockReturnValue(
                new Promise((resolve) => {
                    resolveLogs = resolve;
                }),
            );
            vi.mocked(pluginsClient.remove).mockResolvedValue({ ok: true, data: undefined });
            mocks.scanReferences.mockResolvedValue({
                ok: true,
                data: { hits: [], partial: false },
            });
            const store = usePluginStore();
            await store.init();
            emitLog("hello", "info", "live");
            const loading = store.loadLogs("hello");

            const running = store.beginRemove("hello");
            await vi.waitFor(() => expect(store.removal?.notes).toEqual([]));
            vi.mocked(pluginsClient.list).mockResolvedValue({ ok: true, data: [] });
            await store.confirmRemove();
            await running;
            expect(store.logEntries.hello).toBeUndefined();

            resolveLogs({
                ok: true,
                data: {
                    handle: "hello",
                    entries: [
                        {
                            seq: 1,
                            timestamp: 1,
                            level: "info",
                            source: "host",
                            message: "late",
                        },
                    ],
                    dropped: 3,
                },
            });
            await loading;
            expect(store.logEntries.hello).toBeUndefined();
            expect(store.logDropped.hello).toBeUndefined();
        });

        it("ignores a stale response after the dialog closes", async () => {
            let resolveLogs: (value: {
                ok: true;
                data: { handle: string; entries: PluginLogEntry[]; dropped: number };
            }) => void = () => {};
            vi.mocked(pluginsClient.logs).mockReturnValue(
                new Promise((resolve) => {
                    resolveLogs = resolve;
                }),
            );
            const store = usePluginStore();
            await store.init();
            const loading = store.loadLogs("hello");
            store.cancelLogLoad("hello");
            resolveLogs({
                ok: true,
                data: {
                    handle: "hello",
                    entries: [
                        {
                            seq: 1,
                            timestamp: 1,
                            level: "info",
                            source: "host",
                            message: "late",
                        },
                    ],
                    dropped: 1,
                },
            });
            await loading;
            expect(store.logEntries.hello).toBeUndefined();
            expect(store.logDropped.hello).toBeUndefined();
        });
    });

    describe("plugin removal flow", () => {
        it("opens the dialog immediately, streams notes, then removes and closes", async () => {
            let resolveScan: (value: {
                ok: true;
                data: { hits: Array<{ profile: string; pageId: string }>; partial: boolean };
            }) => void = () => {};
            mocks.scanReferences.mockReturnValue(
                new Promise((resolve) => {
                    resolveScan = resolve;
                }),
            );
            vi.mocked(pluginsClient.remove).mockResolvedValue({ ok: true, data: undefined });
            vi.mocked(pluginsClient.getConfig).mockResolvedValue({
                ok: true,
                data: { handle: "hello", fields: [], values: {} },
            });
            const store = usePluginStore();
            await store.init();
            await store.getConfig("hello");
            emitLog("hello", "error", "old log");
            expect(store.configs.hello).toBeDefined();
            expect(store.logErrors.hello).toBe("old log");

            const running = store.beginRemove("hello");
            expect(store.removal).toEqual({
                handle: "hello",
                name: "Hello",
                title: "Remove Hello?",
                message:
                    "This plugin and its configuration will be removed. This cannot be undone.",
                notes: [],
                confirmLabel: "Remove",
                cancelLabel: "Cancel",
            });
            expect(mocks.scanReferences).toHaveBeenCalledWith({
                kind: "plugin",
                handle: "hello",
            });

            resolveScan({
                ok: true,
                data: { hits: [{ profile: "main", pageId: "0" }], partial: false },
            });
            await vi.waitFor(() =>
                expect(store.removal?.notes).toEqual([
                    "1 page still runs this plugin's commands: main / Page 1.",
                ]),
            );

            vi.mocked(pluginsClient.list).mockResolvedValue({ ok: true, data: [] });
            await store.confirmRemove();
            await running;

            expect(pluginsClient.remove).toHaveBeenCalledWith("hello");
            expect(store.removal).toBeNull();
            expect(store.configs.hello).toBeUndefined();
            expect(store.logErrors.hello).toBeUndefined();
            expect(mocks.pushToast).toHaveBeenCalledWith("success", "Removed Hello");
        });

        it("cancels without calling remove and ignores a second begin while open", async () => {
            const store = usePluginStore();
            await store.init();

            const running = store.beginRemove("hello");
            expect(await store.beginRemove("hello")).toBe(false);
            store.cancelRemove();
            expect(await running).toBe(false);
            expect(store.removal).toBeNull();
            expect(pluginsClient.remove).not.toHaveBeenCalled();
        });

        it("keeps the dialog and its notes open on failure and retries on confirm", async () => {
            vi.mocked(pluginsClient.remove)
                .mockResolvedValueOnce({ ok: false, error: "still running" })
                .mockResolvedValueOnce({ ok: true, data: undefined });
            mocks.scanReferences.mockResolvedValue({
                ok: true,
                data: { hits: [{ profile: "main", pageId: "2" }], partial: false },
            });
            const store = usePluginStore();
            await store.init();

            const first = store.beginRemove("hello");
            await vi.waitFor(() =>
                expect(store.removal?.notes).toContain(
                    "1 page still runs this plugin's commands: main / Page 3.",
                ),
            );
            expect(await store.confirmRemove()).toBe(false);
            await first;
            expect(store.removal?.notes).toEqual([
                "1 page still runs this plugin's commands: main / Page 3.",
            ]);
            expect(store.lastError).toBe("still running");
            expect(mocks.pushToast).toHaveBeenLastCalledWith("error", "still running");

            expect(mocks.scanReferences).toHaveBeenCalledTimes(1);
            vi.mocked(pluginsClient.list).mockResolvedValue({ ok: true, data: [] });
            expect(await store.confirmRemove()).toBe(true);
            expect(pluginsClient.remove).toHaveBeenCalledTimes(2);
            expect(mocks.scanReferences).toHaveBeenCalledTimes(1);
            expect(store.removal).toBeNull();
            expect(mocks.pushToast).toHaveBeenLastCalledWith("success", "Removed Hello");
        });

        it("keeps the dialog open with no notes when the scan fails", async () => {
            mocks.scanReferences.mockResolvedValue({ ok: false, error: "scan failed" });
            vi.mocked(pluginsClient.remove).mockResolvedValue({ ok: true, data: undefined });
            const store = usePluginStore();
            await store.init();

            const running = store.beginRemove("hello");
            await vi.waitFor(() => expect(store.removal?.notes).toEqual([]));
            await store.confirmRemove();
            expect(await running).toBe(true);
            expect(store.removal).toBeNull();
        });

        it("ignores removal for an unknown plugin", async () => {
            const store = usePluginStore();
            await store.init();

            expect(await store.beginRemove("missing")).toBe(false);
            expect(store.removal).toBeNull();
            expect(mocks.scanReferences).not.toHaveBeenCalled();
        });
    });

    it("keeps loading until parallel refreshes finish and lets the latest win", async () => {
        let finishFirst: (value: { ok: true; data: PluginMeta[] }) => void = () => {};
        let finishSecond: (value: { ok: true; data: PluginMeta[] }) => void = () => {};
        vi.mocked(pluginsClient.list)
            .mockReturnValueOnce(
                new Promise((resolve) => {
                    finishFirst = resolve;
                }),
            )
            .mockReturnValueOnce(
                new Promise((resolve) => {
                    finishSecond = resolve;
                }),
            );
        const store = usePluginStore();
        const first = store.refresh();
        const second = store.refresh();
        expect(store.loading).toBe(true);

        finishSecond({ ok: true, data: [meta({ name: "Second" })] });
        await second;
        expect(store.loading).toBe(true);
        expect(store.plugins[0]?.name).toBe("Second");

        finishFirst({ ok: true, data: [meta({ name: "First" })] });
        await first;
        expect(store.loading).toBe(false);
        expect(store.plugins[0]?.name).toBe("Second");
    });
});
