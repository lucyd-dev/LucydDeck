import { describe, expect, it, vi } from "vitest";
import { DEFAULT_APP_SETTINGS, mergeAppSettings } from "@shared/settings";
import type { AppSettings, WindowSettings } from "@shared/settings";
import { WindowController } from "./WindowController";
import type { ManagedWindow, WindowCloseEvent } from "./WindowController";

function fakeWindow(bounds: WindowSettings, overrides: Partial<ManagedWindow> = {}) {
    const listeners = new Map<string, Array<(event?: unknown) => void>>();
    const state = {
        visible: false,
        minimized: false,
        maximized: bounds.maximized,
        destroyed: false,
        bounds: { width: bounds.width, height: bounds.height },
    };
    const emitClosed = () => {
        state.destroyed = true;
        for (const listener of listeners.get("closed") ?? []) {
            listener();
        }
    };
    const window: ManagedWindow = {
        on: vi.fn((event: "close" | "closed", listener: (arg?: unknown) => void) => {
            const list = listeners.get(event) ?? [];
            list.push(listener);
            listeners.set(event, list);
        }),
        once: vi.fn((event: "ready-to-show", listener: () => void) => {
            listeners.set(event, [listener]);
        }),
        loadURL: vi.fn(async () => undefined),
        loadFile: vi.fn(async () => undefined),
        show: vi.fn(() => {
            state.visible = true;
        }),
        hide: vi.fn(() => {
            state.visible = false;
        }),
        destroy: vi.fn(() => {
            emitClosed();
        }),
        focus: vi.fn(),
        restore: vi.fn(() => {
            state.minimized = false;
        }),
        maximize: vi.fn(() => {
            state.maximized = true;
        }),
        isMinimized: vi.fn(() => state.minimized),
        isVisible: vi.fn(() => state.visible),
        isDestroyed: vi.fn(() => state.destroyed),
        isMaximized: vi.fn(() => state.maximized),
        getBounds: vi.fn(() => ({ ...state.bounds })),
        webContents: {
            executeJavaScript: vi.fn(async () => true),
        },
        ...overrides,
    };
    return {
        window,
        state,
        emitReadyToShow() {
            for (const listener of listeners.get("ready-to-show") ?? []) {
                listener();
            }
        },
        emitClose(): WindowCloseEvent & { preventDefault: ReturnType<typeof vi.fn> } {
            const event = { preventDefault: vi.fn() };
            for (const listener of listeners.get("close") ?? []) {
                listener(event);
            }
            return event;
        },
        emitClosed,
    };
}

function makeController(
    options: {
        settings?: Partial<AppSettings>;
        iconPath?: string;
        createWindow?: (bounds: WindowSettings) => ManagedWindow;
        storageFailure?: boolean;
    } = {},
) {
    let current: AppSettings = mergeAppSettings(DEFAULT_APP_SETTINGS, options.settings ?? {});
    const patches: unknown[] = [];
    const storage = {
        getAppSettings: vi.fn(() => current),
        setAppSettings: vi.fn((patch: unknown) => {
            patches.push(patch);
            if (options.storageFailure) {
                throw new Error("disk full");
            }
            current = mergeAppSettings(current, patch);
            return current;
        }),
    };
    const windows: Array<ReturnType<typeof fakeWindow>> = [];
    const createWindow = vi.fn(
        options.createWindow ??
            ((bounds: WindowSettings) => {
                const created = fakeWindow(bounds);
                windows.push(created);
                return created.window;
            }),
    );
    const logs: string[] = [];
    const controller = new WindowController({
        storage,
        ...(options.iconPath === undefined ? {} : { iconPath: options.iconPath }),
        createWindow,
        loadContent: async () => undefined,
        showFallbackMs: 5000,
        flushTimeoutMs: 20,
        log: { info: () => undefined, warn: (message) => logs.push(message) },
    });
    return { controller, storage, createWindow, windows, logs, patches };
}

describe("WindowController", () => {
    it("creates one window with saved bounds and shows it on ready-to-show", async () => {
        const parts = makeController({
            settings: {
                window: { width: 1400, height: 900, maximized: true },
            },
        });

        await parts.controller.open(false);
        expect(parts.createWindow).toHaveBeenCalledWith({
            width: 1400,
            height: 900,
            maximized: true,
        });
        expect(parts.windows[0]!.window.show).not.toHaveBeenCalled();

        parts.windows[0]!.emitReadyToShow();
        expect(parts.windows[0]!.window.maximize).toHaveBeenCalledTimes(1);
        expect(parts.windows[0]!.window.show).toHaveBeenCalledTimes(1);
        expect(parts.windows[0]!.state.visible).toBe(true);
    });

    it("forwards the resolved app icon path to the window factory", async () => {
        const parts = makeController({ iconPath: "/opt/resources/icon.png" });

        await parts.controller.open(false);

        expect(parts.createWindow).toHaveBeenCalledWith(
            { width: 1280, height: 800, maximized: false },
            "/opt/resources/icon.png",
        );
    });

    it("does not show a hidden start on ready-to-show or after the fallback timeout", async () => {
        vi.useFakeTimers();
        try {
            const parts = makeController();
            await parts.controller.open(true);
            parts.windows[0]!.emitReadyToShow();
            vi.advanceTimersByTime(6000);
            expect(parts.windows[0]!.window.show).not.toHaveBeenCalled();
            expect(parts.controller.getWindow()).toBe(parts.windows[0]!.window);
        } finally {
            vi.useRealTimers();
        }
    });

    it("shows the window after the fallback timeout when ready-to-show never arrives", async () => {
        vi.useFakeTimers();
        try {
            const parts = makeController();
            await parts.controller.open(false);
            vi.advanceTimersByTime(4999);
            expect(parts.windows[0]!.window.show).not.toHaveBeenCalled();
            vi.advanceTimersByTime(1);
            expect(parts.windows[0]!.window.show).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it("clears the fallback timer once ready-to-show has shown the window", async () => {
        vi.useFakeTimers();
        try {
            const parts = makeController();
            await parts.controller.open(false);
            parts.windows[0]!.emitReadyToShow();
            vi.advanceTimersByTime(6000);
            expect(parts.windows[0]!.window.show).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it("does not show a window closed within the first 5 seconds", async () => {
        vi.useFakeTimers();
        try {
            const parts = makeController();
            parts.controller.setCloseHandler((event) => {
                event.preventDefault();
                parts.controller.hideWindow();
            });
            await parts.controller.open(false);
            const window = parts.windows[0]!.window;

            parts.windows[0]!.emitClose();
            vi.advanceTimersByTime(6000);

            expect(window.hide).toHaveBeenCalledTimes(1);
            expect(window.show).not.toHaveBeenCalled();
            expect(parts.windows[0]!.state.visible).toBe(false);
            expect(parts.controller.getWindow()).toBe(window);
        } finally {
            vi.useRealTimers();
        }
    });

    it("does not show a window hidden before a late ready-to-show", async () => {
        const parts = makeController();
        parts.controller.setCloseHandler((event) => {
            event.preventDefault();
            parts.controller.hideWindow();
        });
        await parts.controller.open(false);
        const window = parts.windows[0]!.window;

        parts.windows[0]!.emitClose();
        parts.windows[0]!.emitReadyToShow();

        expect(window.show).not.toHaveBeenCalled();
        expect(parts.windows[0]!.state.visible).toBe(false);
        expect(window.maximize).not.toHaveBeenCalled();
    });

    it("destroys the current window without a close-handler decision and can recreate it", async () => {
        const parts = makeController();
        await parts.controller.open(false);
        const window = parts.windows[0]!.window;

        parts.controller.destroyWindow();

        expect(window.destroy).toHaveBeenCalledTimes(1);
        expect(parts.controller.getWindow()).toBeNull();
        parts.controller.showWindow();
        await Promise.resolve();
        expect(parts.createWindow).toHaveBeenCalledTimes(2);
    });

    it("reuses the window on showWindow, restoring a minimized window and focusing", async () => {
        const parts = makeController();
        await parts.controller.open(true);
        const window = parts.windows[0]!.window;
        parts.windows[0]!.state.minimized = true;

        parts.controller.showWindow();
        parts.controller.showWindow();

        expect(parts.createWindow).toHaveBeenCalledTimes(1);
        expect(window.restore).toHaveBeenCalledTimes(1);
        expect(window.show).toHaveBeenCalledTimes(2);
        expect(window.focus).toHaveBeenCalledTimes(2);
    });

    it("recreates the window only when it is missing or destroyed", async () => {
        const parts = makeController();
        await parts.controller.open(false);
        parts.windows[0]!.emitClosed();
        expect(parts.controller.getWindow()).toBeNull();

        parts.controller.showWindow();
        await Promise.resolve();
        expect(parts.createWindow).toHaveBeenCalledTimes(2);
        parts.windows[1]!.emitReadyToShow();
        expect(parts.windows[1]!.window.show).toHaveBeenCalledTimes(1);
    });

    it("shows and focuses a hidden window before a dialog without recreating", async () => {
        const parts = makeController();
        await parts.controller.open(true);
        const window = parts.windows[0]!.window;

        parts.controller.ensureVisibleForDialog();

        expect(parts.createWindow).toHaveBeenCalledTimes(1);
        expect(window.show).toHaveBeenCalledTimes(1);
        expect(window.focus).toHaveBeenCalledTimes(1);
    });

    it("saves bounds and maximized state, tolerating storage errors", async () => {
        const parts = makeController();
        await parts.controller.open(false);
        parts.controller.saveBounds();
        expect(parts.patches.at(-1)).toEqual({
            window: { width: 1280, height: 800, maximized: false },
        });

        const failing = makeController({ storageFailure: true });
        await failing.controller.open(false);
        expect(() => failing.controller.saveBounds()).not.toThrow();
        expect(failing.logs.join(" ")).toContain("could not save window preferences");
    });

    it("flushes the editor with true/false/timeout/error semantics and missing-window fallback", async () => {
        const parts = makeController();
        expect(await parts.controller.flushEditor()).toBe(true);

        await parts.controller.open(false);
        const execute = parts.windows[0]!.window.webContents.executeJavaScript as ReturnType<
            typeof vi.fn
        >;
        execute.mockResolvedValueOnce(true);
        expect(await parts.controller.flushEditor()).toBe(true);
        execute.mockResolvedValueOnce(false);
        expect(await parts.controller.flushEditor()).toBe(false);
        execute.mockRejectedValueOnce(new Error("renderer gone"));
        expect(await parts.controller.flushEditor()).toBe(false);
        expect(parts.logs.join(" ")).toContain("could not flush the editor");

        execute.mockImplementationOnce(() => new Promise(() => undefined));
        expect(await parts.controller.flushEditor()).toBe(false);
    });

    it("forwards close events to the installed handler and guards destroyed windows", async () => {
        const parts = makeController();
        const handler = vi.fn();
        parts.controller.setCloseHandler(handler);
        await parts.controller.open(false);

        const event = parts.windows[0]!.emitClose();
        expect(handler).toHaveBeenCalledWith(event);

        parts.windows[0]!.state.destroyed = true;
        parts.windows[0]!.emitClose();
        expect(handler).toHaveBeenCalledTimes(1);
    });
});
