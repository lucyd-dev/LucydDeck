// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { nextTick } from "vue";
import type { PluginEventPayload, PluginLogEntry, PluginMeta } from "@shared/ipc";

const mocks = vi.hoisted(() => ({
    listeners: new Map<string, (payload: unknown) => void>(),
    pushToast: vi.fn(),
    pluginList: vi.fn(),
    pluginLogs: vi.fn(),
    scanReferences: vi.fn(),
}));

vi.mock("@/ipc/client", () => ({
    pluginsClient: {
        list: mocks.pluginList,
        inspect: vi.fn(),
        install: vi.fn(),
        setEnabled: vi.fn(),
        restart: vi.fn(),
        remove: vi.fn(),
        getConfig: vi.fn(),
        setConfig: vi.fn(),
        logs: mocks.pluginLogs,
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

import PluginLogDialog from "./PluginLogDialog.vue";
import { usePluginStore } from "@/stores/pluginStore";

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

function entry(
    seq: number,
    level: PluginLogEntry["level"],
    message: string,
    overrides: Partial<PluginLogEntry> = {},
): PluginLogEntry {
    return {
        seq,
        timestamp: new Date(2026, 0, 2, 9, 5, 7).getTime() + seq * 1000,
        level,
        source: "plugin",
        message,
        ...overrides,
    };
}

function emit(payload: PluginEventPayload): void {
    mocks.listeners.get("plugin:event")?.(payload);
}

const writeText = vi.fn().mockResolvedValue(undefined);

let wrapper: VueWrapper | null = null;

async function mountDialog(plugin: PluginMeta = meta()): Promise<VueWrapper> {
    const store = usePluginStore();
    await store.init();
    wrapper = mount(PluginLogDialog, {
        props: { plugin },
        attachTo: document.body,
    });
    await flushPromises();
    return wrapper;
}

function panel(): HTMLElement {
    return document.body.querySelector<HTMLElement>(".ui-dialog__panel")!;
}

function buttonByText(text: string): HTMLButtonElement | undefined {
    return Array.from(panel().querySelectorAll("button")).find(
        (button) => button.textContent?.trim() === text,
    ) as HTMLButtonElement | undefined;
}

describe("PluginLogDialog", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        mocks.listeners.clear();
        vi.clearAllMocks();
        mocks.pluginList.mockResolvedValue({ ok: true, data: [meta()] });
        mocks.pluginLogs.mockResolvedValue({
            ok: true,
            data: { handle: "hello", entries: [], dropped: 0 },
        });
        mocks.scanReferences.mockResolvedValue({
            ok: true,
            data: { hits: [], partial: false },
        });
        Object.defineProperty(navigator, "clipboard", {
            value: { writeText },
            configurable: true,
        });
    });

    afterEach(() => {
        wrapper?.unmount();
        wrapper = null;
        document.body.innerHTML = "";
        vi.useRealTimers();
    });

    it("shows the loading state, then the empty state", async () => {
        let resolveLogs: (value: {
            ok: true;
            data: { handle: string; entries: PluginLogEntry[]; dropped: number };
        }) => void = () => {};
        mocks.pluginLogs.mockReturnValue(
            new Promise((resolve) => {
                resolveLogs = resolve;
            }),
        );
        const store = usePluginStore();
        await store.init();
        wrapper = mount(PluginLogDialog, { props: { plugin: meta() }, attachTo: document.body });
        await nextTick();
        expect(panel().textContent).toContain("Loading logs…");

        resolveLogs({ ok: true, data: { handle: "hello", entries: [], dropped: 0 } });
        await flushPromises();

        expect(panel().querySelector(".plugin-log__loading")).toBeNull();
        expect(panel().textContent).toContain(
            "No logs yet. Messages from this plugin appear here while the app is open.",
        );
        expect(buttonByText("Copy")?.disabled).toBe(true);
    });

    it("shows a load error inline and retries without the global banner", async () => {
        mocks.pluginLogs.mockResolvedValueOnce({ ok: false, error: "Could not load logs" });
        const store = usePluginStore();
        await store.init();
        wrapper = mount(PluginLogDialog, { props: { plugin: meta() }, attachTo: document.body });
        await flushPromises();

        const alert = panel().querySelector<HTMLElement>('[role="alert"]');
        expect(alert?.textContent).toContain("Could not load logs");
        expect(store.lastError).toBeNull();
        expect(mocks.pushToast).not.toHaveBeenCalled();

        mocks.pluginLogs.mockResolvedValueOnce({
            ok: true,
            data: { handle: "hello", entries: [entry(1, "info", "Recovered")], dropped: 0 },
        });
        buttonByText("Try again")!.click();
        await flushPromises();
        expect(panel().textContent).toContain("Recovered");
        expect(mocks.pluginLogs).toHaveBeenCalledTimes(2);
    });

    it("renders entries with time, level text, message and dropped note", async () => {
        mocks.pluginLogs.mockResolvedValue({
            ok: true,
            data: {
                handle: "hello",
                entries: [
                    entry(1, "error", "boom", { source: "host" }),
                    entry(2, "warn", "careful", { source: "stderr" }),
                    entry(3, "info", "hi", { source: "stdout" }),
                    entry(4, "debug", "detail", { source: "plugin" }),
                ],
                dropped: 2,
            },
        });
        await mountDialog();

        const list = panel().querySelector<HTMLElement>(".plugin-log__list")!;
        expect(list.getAttribute("tabindex")).toBe("0");
        expect(list.getAttribute("aria-label")).toBe("Hello log lines");
        expect(list.getAttribute("aria-live")).toBeNull();
        expect(list.textContent).toContain("Older entries are not shown.");
        expect(list.textContent).toContain("09:05:08");
        expect(list.textContent).toContain("Error");
        expect(list.textContent).toContain("Warning");
        expect(list.textContent).toContain("Info");
        expect(list.textContent).toContain("Debug");
        expect(list.textContent).toContain("boom");
    });

    it("filters by search and minimum level and copies the filtered lines", async () => {
        mocks.pluginLogs.mockResolvedValue({
            ok: true,
            data: {
                handle: "hello",
                entries: [
                    entry(1, "error", "Needle exploded"),
                    entry(2, "warn", "needle warning"),
                    entry(3, "info", "other info"),
                    entry(4, "debug", "needle debug"),
                ],
                dropped: 0,
            },
        });
        await mountDialog();

        const search = panel().querySelector<HTMLInputElement>('input[type="search"]')!;
        expect(search.getAttribute("placeholder")).toBe("Search logs");
        expect(search.getAttribute("aria-label")).toBe("Search logs");
        search.value = "needle";
        search.dispatchEvent(new Event("input"));
        await nextTick();

        const select = panel().querySelector<HTMLSelectElement>("select")!;
        expect(select.getAttribute("aria-label")).toBe("Minimum level");
        expect(Array.from(select.options).map((option) => option.textContent?.trim())).toEqual([
            "All levels",
            "Info and above",
            "Warnings and above",
            "Errors only",
        ]);
        select.value = "warn";
        select.dispatchEvent(new Event("change"));
        await nextTick();

        const list = panel().querySelector<HTMLElement>(".plugin-log__list")!;
        expect(list.textContent).toContain("Needle exploded");
        expect(list.textContent).toContain("needle warning");
        expect(list.textContent).not.toContain("needle debug");
        expect(list.textContent).not.toContain("other info");

        buttonByText("Copy")!.click();
        await flushPromises();
        expect(writeText).toHaveBeenCalledWith(
            "[09:05:08] [ERROR] Needle exploded\n[09:05:09] [WARNING] needle warning",
        );
        expect(panel().textContent).toContain("Copied");
    });

    it("shows no-match copy when filters match nothing and disables Copy", async () => {
        mocks.pluginLogs.mockResolvedValue({
            ok: true,
            data: { handle: "hello", entries: [entry(1, "info", "hello")], dropped: 0 },
        });
        await mountDialog();
        const search = panel().querySelector<HTMLInputElement>('input[type="search"]')!;
        search.value = "nothing";
        search.dispatchEvent(new Event("input"));
        await nextTick();

        expect(panel().textContent).toContain("No logs match your filters.");
        expect(buttonByText("Copy")?.disabled).toBe(true);
    });

    it("shows the stopped note and the plugin error banner", async () => {
        await mountDialog(
            meta({ enabled: false, status: "stopped", error: "The plugin did not start" }),
        );
        const text = panel().textContent ?? "";
        expect(text).toContain("This plugin is stopped. Start it to see new messages.");
        expect(text).toContain("The plugin did not start");
        expect(text).not.toContain("plugin.json");
        expect(text).not.toContain("main.mjs");
        expect(text).not.toContain("apiVersion");
        expect(text).not.toContain("process");
        expect(text).not.toContain("restart");
    });

    it("appends live entries and turns Follow off when scrolled away from the bottom", async () => {
        mocks.pluginLogs.mockResolvedValue({
            ok: true,
            data: { handle: "hello", entries: [entry(1, "info", "first")], dropped: 0 },
        });
        await mountDialog();
        const list = panel().querySelector<HTMLElement>(".plugin-log__list")!;
        let scrollHeight = 1000;
        Object.defineProperty(list, "scrollHeight", {
            configurable: true,
            get: () => scrollHeight,
        });
        Object.defineProperty(list, "clientHeight", { configurable: true, value: 200 });
        list.scrollTop = 800;

        scrollHeight = 1200;
        emit({
            type: "log",
            handle: "hello",
            ...entry(2, "info", "live line"),
        });
        await flushPromises();
        expect(panel().textContent).toContain("live line");
        expect(list.scrollTop).toBe(1200);

        const follow = panel().querySelector<HTMLButtonElement>('[aria-label="Follow new logs"]')!;
        expect(follow.getAttribute("aria-checked")).toBe("true");

        list.scrollTop = 0;
        list.dispatchEvent(new Event("scroll"));
        await nextTick();
        expect(follow.getAttribute("aria-checked")).toBe("false");

        scrollHeight = 1400;
        emit({
            type: "log",
            handle: "hello",
            ...entry(3, "warn", "another line"),
        });
        await flushPromises();
        expect(panel().textContent).toContain("another line");
        expect(list.scrollTop).toBe(0);
    });

    it("keeps following at the 500-entry cap when a live entry evicts the oldest", async () => {
        const entries: PluginLogEntry[] = [];
        for (let seq = 1; seq <= 500; seq += 1) {
            entries.push(entry(seq, "info", `line ${seq}`));
        }
        mocks.pluginLogs.mockResolvedValue({
            ok: true,
            data: { handle: "hello", entries, dropped: 0 },
        });
        await mountDialog();
        const list = panel().querySelector<HTMLElement>(".plugin-log__list")!;
        let scrollHeight = 5000;
        Object.defineProperty(list, "scrollHeight", {
            configurable: true,
            get: () => scrollHeight,
        });
        Object.defineProperty(list, "clientHeight", { configurable: true, value: 200 });
        scrollHeight = 5010;
        // Mounting with Follow on scrolls to the current bottom.
        list.scrollTop = 5000;

        emit({
            type: "log",
            handle: "hello",
            ...entry(501, "info", "live at cap"),
        });
        await flushPromises();

        expect(panel().textContent).toContain("live at cap");
        expect(usePluginStore().logEntries.hello).toHaveLength(500);
        expect(list.scrollTop).toBe(5010);
    });

    it("emits close on Escape", async () => {
        await mountDialog();
        panel().dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
        await nextTick();
        expect(wrapper?.emitted("close")).toHaveLength(1);
    });
});
