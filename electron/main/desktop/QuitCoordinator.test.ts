import { describe, expect, it, vi } from "vitest";
import { idleFirmwareState } from "@shared/firmware";
import { firmwareStatusChange } from "@shared/firmwarePresentation";
import type { FirmwareState } from "@shared/firmware";
import { QuitGuard } from "../services/flash/QuitGuard";
import { QuitCoordinator } from "./QuitCoordinator";

function deferred<T = void>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function event() {
    return { preventDefault: vi.fn() };
}

function makeCoordinator(
    options: {
        trayAvailable?: boolean;
        guardBlocking?: boolean;
        askQuit?: () => Promise<boolean>;
        flush?: () => Promise<boolean>;
        plugins?: (() => { stopAll(): Promise<void> } | null) | undefined;
        usb?: (() => { shutdown(): Promise<void> } | null) | undefined;
        platform?: NodeJS.Platform;
    } = {},
) {
    const app = { quit: vi.fn() };
    const windowController = {
        getWindow: vi.fn(() => null),
        saveBounds: vi.fn(),
        hideWindow: vi.fn(),
        destroyWindow: vi.fn(),
        showWindow: vi.fn(),
        ensureVisibleForDialog: vi.fn(),
        flushEditor: vi.fn(options.flush ?? (async () => true)),
    };
    const tray = {
        available: options.trayAvailable ?? true,
        notifyFirstHide: vi.fn(() => true),
        destroy: vi.fn(),
    };
    const guard = {
        isBlocking: vi.fn(() => options.guardBlocking ?? false),
        confirm: vi.fn(async (ask: () => Promise<boolean>) => ask()),
    };
    const ask = vi.fn(options.askQuit ?? (async () => false));
    const logs: string[] = [];
    const coordinator = new QuitCoordinator({
        windowController,
        tray,
        quitGuard: guard,
        askQuitDuringFlash: ask,
        app,
        plugins: options.plugins ?? (() => null),
        usb: options.usb ?? (() => null),
        platform: options.platform ?? "linux",
        log: { info: (message) => logs.push(message), warn: (message) => logs.push(message) },
    });
    return { coordinator, app, windowController, tray, guard, ask, logs };
}

describe("QuitCoordinator window close", () => {
    it("hides to the tray when available, saves bounds and flushes in the background without a dialog", async () => {
        const parts = makeCoordinator({ trayAvailable: true, guardBlocking: true });
        const close = event();

        parts.coordinator.handleWindowClose(close);
        await Promise.resolve();

        expect(close.preventDefault).toHaveBeenCalledTimes(1);
        expect(parts.windowController.saveBounds).toHaveBeenCalledTimes(1);
        expect(parts.windowController.hideWindow).toHaveBeenCalledTimes(1);
        expect(parts.tray.notifyFirstHide).toHaveBeenCalledTimes(1);
        expect(parts.windowController.flushEditor).toHaveBeenCalledWith("hiding");
        expect(parts.ask).not.toHaveBeenCalled();
        expect(parts.app.quit).not.toHaveBeenCalled();
    });

    it("logs a failed background flush but still keeps the window hidden", async () => {
        const parts = makeCoordinator({
            trayAvailable: true,
            flush: async () => false,
        });
        parts.coordinator.handleWindowClose(event());
        await vi.waitFor(() => expect(parts.logs.join(" ")).toContain("hiding before"));
        expect(parts.windowController.hideWindow).toHaveBeenCalled();
    });

    it("takes the normal quit path when no tray is available", () => {
        const parts = makeCoordinator({ trayAvailable: false });
        const close = event();

        parts.coordinator.handleWindowClose(close);

        expect(close.preventDefault).toHaveBeenCalledTimes(1);
        expect(parts.windowController.saveBounds).toHaveBeenCalledTimes(1);
        expect(parts.windowController.hideWindow).not.toHaveBeenCalled();
        expect(parts.tray.notifyFirstHide).not.toHaveBeenCalled();
        expect(parts.app.quit).toHaveBeenCalledTimes(1);
        expect(parts.windowController.flushEditor).not.toHaveBeenCalled();
    });

    it("destroys the window on macOS close without quitting and flushes first", async () => {
        const parts = makeCoordinator({ trayAvailable: false, platform: "darwin" });
        const close = event();

        parts.coordinator.handleWindowClose(close);

        expect(close.preventDefault).toHaveBeenCalledTimes(1);
        expect(parts.windowController.saveBounds).toHaveBeenCalledTimes(1);
        expect(parts.windowController.hideWindow).not.toHaveBeenCalled();
        expect(parts.tray.notifyFirstHide).not.toHaveBeenCalled();
        await vi.waitFor(() =>
            expect(parts.windowController.destroyWindow).toHaveBeenCalledTimes(1),
        );
        expect(parts.windowController.flushEditor).toHaveBeenCalledWith("closing");
        expect(parts.app.quit).not.toHaveBeenCalled();

        parts.coordinator.windowAllClosed();
        expect(parts.app.quit).not.toHaveBeenCalled();
    });

    it("ignores a second macOS close while the first is still flushing", async () => {
        const flush = deferred<boolean>();
        const parts = makeCoordinator({
            trayAvailable: false,
            platform: "darwin",
            flush: () => flush.promise,
        });

        parts.coordinator.handleWindowClose(event());
        parts.coordinator.handleWindowClose(event());
        expect(parts.windowController.flushEditor).toHaveBeenCalledTimes(1);

        flush.resolve(true);
        await vi.waitFor(() =>
            expect(parts.windowController.destroyWindow).toHaveBeenCalledTimes(1),
        );
    });

    it("lets the close through once quitting has started", () => {
        const parts = makeCoordinator({ trayAvailable: true });
        const eventObject = event();
        parts.coordinator.beforeQuit(eventObject);
        const close = event();

        parts.coordinator.handleWindowClose(close);

        expect(close.preventDefault).not.toHaveBeenCalled();
        expect(parts.windowController.hideWindow).not.toHaveBeenCalled();
    });
});

describe("QuitCoordinator before-quit", () => {
    it("shows the window and dialog for a hidden window during a blocking flash; cancel keeps running", async () => {
        const guard = new QuitGuard();
        const guardState = (phase: FirmwareState["phase"]): FirmwareState => ({
            ...idleFirmwareState(),
            phase,
        });
        guard.applyStatusChange(firmwareStatusChange(guardState("ready"), guardState("handoff")));
        const parts = makeCoordinator();
        parts.guard.isBlocking.mockImplementation(() => guard.isBlocking());
        parts.guard.confirm.mockImplementation((ask) => guard.confirm(ask));
        parts.ask.mockResolvedValue(false);
        const before = event();

        parts.coordinator.beforeQuit(before);
        await vi.waitFor(() => expect(parts.guard.confirm).toHaveBeenCalledTimes(1));

        expect(before.preventDefault).toHaveBeenCalledTimes(1);
        expect(parts.windowController.ensureVisibleForDialog).toHaveBeenCalledTimes(1);
        expect(parts.ask).toHaveBeenCalledTimes(1);
        expect(parts.app.quit).not.toHaveBeenCalled();
        expect(parts.windowController.flushEditor).not.toHaveBeenCalled();
    });

    it("keeps one flash dialog in flight across repeated quit requests", async () => {
        const answer = deferred<boolean>();
        const ask = vi.fn(() => answer.promise);
        const parts = makeCoordinator({ guardBlocking: true, askQuit: ask });

        const first = event();
        parts.coordinator.beforeQuit(first);
        await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));

        const second = event();
        parts.coordinator.beforeQuit(second);

        expect(first.preventDefault).toHaveBeenCalledTimes(1);
        expect(second.preventDefault).toHaveBeenCalledTimes(1);
        expect(parts.guard.confirm).toHaveBeenCalledTimes(1);
        expect(parts.windowController.ensureVisibleForDialog).toHaveBeenCalledTimes(1);
        expect(ask).toHaveBeenCalledTimes(1);

        answer.resolve(false);
        await Promise.resolve();
        await Promise.resolve();
        parts.coordinator.beforeQuit(event());
        await vi.waitFor(() => expect(parts.guard.confirm).toHaveBeenCalledTimes(2));
    });

    it("asks once for a flash and runs the normal quit flow after confirmation", async () => {
        const guard = new QuitGuard();
        const guardState = (phase: FirmwareState["phase"]): FirmwareState => ({
            ...idleFirmwareState(),
            phase,
        });
        guard.applyStatusChange(firmwareStatusChange(guardState("ready"), guardState("handoff")));
        const parts = makeCoordinator();
        parts.guard.isBlocking.mockImplementation(() => guard.isBlocking());
        parts.guard.confirm.mockImplementation((ask) => guard.confirm(ask));
        parts.ask.mockResolvedValue(true);
        parts.app.quit.mockImplementation(() => {
            parts.coordinator.beforeQuit(event());
        });

        const before = event();
        parts.coordinator.beforeQuit(before);
        await vi.waitFor(() => expect(parts.windowController.flushEditor).toHaveBeenCalledTimes(1));
        await Promise.resolve();
        await Promise.resolve();

        expect(parts.app.quit).toHaveBeenCalled();
        expect(parts.ask).toHaveBeenCalledTimes(1);
        expect(parts.guard.confirm).toHaveBeenCalledTimes(1);
    });

    it("flushes first, then stops plugins and shuts USB down in parallel, and quits once done", async () => {
        const order: string[] = [];
        const flush = deferred<boolean>();
        const stopAll = deferred();
        const shutdown = deferred();
        const parts = makeCoordinator({
            flush: () => {
                order.push("flush:start");
                return flush.promise.then(() => {
                    order.push("flush:end");
                    return true;
                });
            },
            plugins: () => ({
                stopAll: () => {
                    order.push("plugins:start");
                    return stopAll.promise.then(() => {
                        order.push("plugins:end");
                    });
                },
            }),
            usb: () => ({
                shutdown: () => {
                    order.push("usb:start");
                    return shutdown.promise.then(() => {
                        order.push("usb:end");
                    });
                },
            }),
        });
        const before = event();

        parts.coordinator.beforeQuit(before);
        order.push("after-start");
        expect(before.preventDefault).toHaveBeenCalledTimes(1);
        expect(order).toEqual(["flush:start", "after-start"]);

        const reentry = event();
        parts.coordinator.beforeQuit(reentry);
        expect(reentry.preventDefault).toHaveBeenCalledTimes(1);
        expect(parts.windowController.flushEditor).toHaveBeenCalledTimes(1);

        flush.resolve(true);
        await vi.waitFor(() => expect(order).toContain("usb:start"));
        expect(order).toContain("plugins:start");
        expect(order).toContain("usb:start");
        expect(order).not.toContain("plugins:end");
        expect(parts.app.quit).not.toHaveBeenCalled();

        stopAll.resolve();
        await Promise.resolve();
        await Promise.resolve();
        expect(parts.app.quit).not.toHaveBeenCalled();

        shutdown.resolve();
        await vi.waitFor(() => expect(parts.app.quit).toHaveBeenCalledTimes(1));
        expect(order.indexOf("flush:end")).toBeLessThan(order.indexOf("plugins:start"));
        expect(order.indexOf("flush:end")).toBeLessThan(order.indexOf("usb:start"));

        const finalEntry = event();
        parts.coordinator.beforeQuit(finalEntry);
        expect(finalEntry.preventDefault).not.toHaveBeenCalled();
    });

    it("finishes cleanup with allSettled even when plugin or USB shutdown rejects", async () => {
        const parts = makeCoordinator({
            plugins: () => ({ stopAll: async () => Promise.reject(new Error("plugin boom")) }),
            usb: () => {
                throw new Error("usb sync boom");
            },
        });
        const before = event();

        parts.coordinator.beforeQuit(before);
        await vi.waitFor(() => expect(parts.app.quit).toHaveBeenCalledTimes(1));
        expect(parts.logs.join(" ")).toContain("cleanup failed");

        const finalEntry = event();
        parts.coordinator.beforeQuit(finalEntry);
        expect(finalEntry.preventDefault).not.toHaveBeenCalled();
    });

    it("ignores missing services and continues to quit", async () => {
        const parts = makeCoordinator();
        const before = event();
        parts.coordinator.beforeQuit(before);
        await vi.waitFor(() => expect(parts.app.quit).toHaveBeenCalledTimes(1));
    });
});

describe("QuitCoordinator app-level events", () => {
    it("keeps the app alive on window-all-closed while a tray exists, quits otherwise", () => {
        const withTray = makeCoordinator({ trayAvailable: true });
        withTray.coordinator.windowAllClosed();
        expect(withTray.app.quit).not.toHaveBeenCalled();

        const noTray = makeCoordinator({ trayAvailable: false });
        noTray.coordinator.windowAllClosed();
        expect(noTray.app.quit).toHaveBeenCalledTimes(1);

        const mac = makeCoordinator({ trayAvailable: false, platform: "darwin" });
        mac.coordinator.windowAllClosed();
        expect(mac.app.quit).not.toHaveBeenCalled();
    });

    it("ignores window-all-closed once quitting started", () => {
        const parts = makeCoordinator({ trayAvailable: false });
        parts.coordinator.beforeQuit(event());
        parts.app.quit.mockClear();

        parts.coordinator.windowAllClosed();

        expect(parts.app.quit).not.toHaveBeenCalled();
    });

    it("destroys the tray in will-quit, not during the quit flow", async () => {
        const stopAll = deferred();
        const parts = makeCoordinator({
            plugins: () => ({ stopAll: () => stopAll.promise }),
        });

        parts.coordinator.beforeQuit(event());
        expect(parts.tray.destroy).not.toHaveBeenCalled();

        parts.coordinator.willQuit();
        expect(parts.tray.destroy).toHaveBeenCalledTimes(1);
    });
});
