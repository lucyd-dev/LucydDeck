import { describe, expect, it, vi } from "vitest";
import { DeviceState } from "@shared/ipc";
import type { DeviceStatus, UsbEventPayload } from "@shared/ipc";
import { TrayController } from "./TrayController";
import type { TrayLike, TrayMenuItem, TrayNotificationLike } from "./TrayController";

function fakeTray() {
    const listeners = new Map<string, Array<() => void>>();
    const tray: TrayLike = {
        setToolTip: vi.fn(),
        setContextMenu: vi.fn(),
        on: vi.fn((event: "click" | "double-click", listener: () => void) => {
            const list = listeners.get(event) ?? [];
            list.push(listener);
            listeners.set(event, list);
        }),
        removeAllListeners: vi.fn(() => listeners.clear()),
        destroy: vi.fn(),
        isDestroyed: vi.fn(() => false),
    };
    return {
        tray,
        fire(event: "click" | "double-click") {
            for (const listener of listeners.get(event) ?? []) {
                listener();
            }
        },
    };
}

function fakeStatusSource(initial: DeviceStatus) {
    let current = initial;
    const listeners = new Set<(event: UsbEventPayload) => void>();
    return {
        source: {
            status: () => current,
            onEvent: vi.fn((listener: (event: UsbEventPayload) => void) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            }),
        },
        emit(event: UsbEventPayload) {
            if (event.type === "status") {
                current = event.status;
            }
            for (const listener of [...listeners]) {
                listener(event);
            }
        },
        listenerCount: () => listeners.size,
    };
}

function setup(
    overrides: {
        initial?: DeviceStatus;
        createTray?: (iconPath: string) => TrayLike;
        hintSeen?: boolean;
        createNotification?: TrayControllerOptionNotification;
        platform?: NodeJS.Platform;
    } = {},
) {
    const status = fakeStatusSource(
        overrides.initial ?? { state: DeviceState.Disconnected, label: "No device" },
    );
    const tray = fakeTray();
    const showWindow = vi.fn();
    const requestQuit = vi.fn();
    const hint = {
        hasSeen: vi.fn(() => overrides.hintSeen ?? false),
        markSeen: vi.fn(() => {
            overrides.hintSeen = true;
        }),
    };
    const logs: string[] = [];
    const menus: TrayMenuItem[][] = [];
    const createTray = vi.fn(overrides.createTray ?? (() => tray.tray));
    const notifications: Array<{
        options: { title: string; body: string };
        notification: TrayNotificationLike;
    }> = [];
    const createNotification = vi.fn(
        overrides.createNotification ??
            ((options: { title: string; body: string }) => {
                const notification = { show: vi.fn(), close: vi.fn() };
                notifications.push({ options, notification });
                return notification;
            }),
    );
    const controller = new TrayController({
        iconPath: "/app/public/tray.png",
        platform: overrides.platform ?? "linux",
        status: status.source,
        showWindow,
        requestQuit,
        hint,
        createTray,
        buildMenu: (template) => {
            menus.push(template);
            return { template };
        },
        createNotification,
        log: {
            info: (message) => logs.push(message),
            warn: (message) => logs.push(message),
        },
    });
    return {
        controller,
        status,
        tray,
        showWindow,
        requestQuit,
        hint,
        createTray,
        createNotification,
        notifications,
        menus,
        logs,
        get hintSeen() {
            return overrides.hintSeen ?? false;
        },
    };
}

type TrayControllerOptionNotification = (options: {
    title: string;
    body: string;
}) => TrayNotificationLike | null;

describe("TrayController", () => {
    it("creates the tray with the provided icon and a menu of Open, status and Quit", () => {
        const parts = setup();

        expect(parts.controller.start()).toBe(true);
        expect(parts.controller.available).toBe(true);
        expect(parts.createTray).toHaveBeenCalledWith("/app/public/tray.png");
        expect(parts.tray.tray.setToolTip).toHaveBeenCalledWith("LucydDeck — Deck not connected");
        const menu = parts.menus[0]!;
        expect(menu.map((item) => item.label ?? item.type)).toEqual([
            "Open LucydDeck",
            "Deck not connected",
            "separator",
            "Quit LucydDeck",
        ]);
        expect(menu[0]!.enabled).not.toBe(false);
        expect(menu[1]!.enabled).toBe(false);
        expect(menu[1]!.click).toBeUndefined();
        expect(menu[3]!.enabled).not.toBe(false);
        expect(menu.some((item) => /profil/i.test(item.label ?? ""))).toBe(false);
    });

    it("stays unavailable on macOS without creating a tray", () => {
        const parts = setup({ platform: "darwin" });

        expect(parts.controller.start()).toBe(false);
        expect(parts.controller.start()).toBe(false);
        expect(parts.createTray).not.toHaveBeenCalled();
        expect(parts.controller.available).toBe(false);
        expect(parts.logs.join(" ")).toContain("not available on macOS");
    });

    it("keeps working as unavailable when tray creation throws", () => {
        const parts = setup({
            createTray: () => {
                throw new Error("no status notifier host");
            },
        });

        expect(parts.controller.start()).toBe(false);
        expect(parts.controller.available).toBe(false);
        expect(parts.logs.join(" ")).toContain("could not create tray icon");
        expect(parts.status.source.onEvent).not.toHaveBeenCalled();
        expect(parts.controller.notifyFirstHide()).toBe(true);
        expect(() => parts.controller.destroy()).not.toThrow();
    });

    it("opens the window from click, double-click and the Open item; Quit requests quit", () => {
        const parts = setup();
        parts.controller.start();

        parts.tray.fire("click");
        parts.tray.fire("double-click");
        const menu = parts.menus[0]!;
        menu[0]!.click!();
        menu[3]!.click!();

        expect(parts.showWindow).toHaveBeenCalledTimes(3);
        expect(parts.requestQuit).toHaveBeenCalledTimes(1);
    });

    it("updates tooltip and status line live from USB status events", () => {
        const parts = setup();
        parts.controller.start();

        parts.status.emit({
            type: "status",
            status: { state: DeviceState.Connected, label: "LucydDeck" },
        });

        expect(parts.tray.tray.setToolTip).toHaveBeenLastCalledWith("LucydDeck — Deck connected");
        expect(parts.menus.at(-1)![1]!.label).toBe("Deck connected");
        expect(parts.menus.at(-1)![1]!.enabled).toBe(false);

        const builds = parts.menus.length;
        parts.status.emit({ type: "action-triggered", action: "hello:greet" });
        expect(parts.menus.length).toBe(builds);

        parts.status.emit({
            type: "status",
            status: { state: DeviceState.Connecting, label: "Connecting…" },
        });
        expect(parts.tray.tray.setToolTip).toHaveBeenLastCalledWith(
            "LucydDeck — Deck not connected",
        );
        expect(parts.menus.at(-1)![1]!.label).toBe("Deck not connected");
    });

    it("shows the first-hide notification once and ignores notification failures", () => {
        let seen = false;
        const show = vi.fn();
        const notification = { show, close: vi.fn() };
        const parts = setup({
            createNotification: () => notification,
        });
        parts.hint.hasSeen.mockImplementation(() => seen);
        parts.hint.markSeen.mockImplementation(() => {
            seen = true;
        });
        parts.controller.start();

        expect(parts.controller.notifyFirstHide()).toBe(true);
        expect(parts.hint.markSeen).toHaveBeenCalledTimes(1);
        expect(show).toHaveBeenCalledTimes(1);
        expect(parts.notifications).toHaveLength(0);
        expect(parts.controller.notifyFirstHide()).toBe(false);
        expect(show).toHaveBeenCalledTimes(1);
    });

    it("persists the hint first even when showing it throws, and tolerates no support", () => {
        const show = vi.fn(() => {
            throw new Error("no notification daemon");
        });
        const first = setup({ createNotification: () => ({ show }) });
        first.controller.start();
        expect(() => first.controller.notifyFirstHide()).not.toThrow();
        expect(first.hint.markSeen).toHaveBeenCalledTimes(1);
        expect(first.logs.join(" ")).toContain("could not show the tray hint");

        const unsupported = setup({
            createNotification: () => null,
        });
        unsupported.controller.start();
        expect(unsupported.controller.notifyFirstHide()).toBe(true);
        expect(unsupported.hint.markSeen).toHaveBeenCalledTimes(1);

        const persistFailure = setup({
            createNotification: () => ({ show: vi.fn() }),
        });
        persistFailure.hint.markSeen.mockImplementation(() => {
            throw new Error("disk full");
        });
        persistFailure.controller.start();
        expect(() => persistFailure.controller.notifyFirstHide()).not.toThrow();
        expect(persistFailure.logs.join(" ")).toContain("could not persist the tray hint");
    });

    it("destroys the tray, unsubscribes and closes the notification idempotently", () => {
        const notification = { show: vi.fn(), close: vi.fn() };
        const parts = setup({ createNotification: () => notification });
        parts.controller.start();
        parts.controller.notifyFirstHide();

        parts.controller.destroy();
        parts.controller.destroy();

        expect(parts.tray.tray.destroy).toHaveBeenCalledTimes(1);
        expect(notification.close).toHaveBeenCalledTimes(1);
        expect(parts.status.listenerCount()).toBe(0);
        expect(parts.controller.available).toBe(false);
        expect(parts.controller.start()).toBe(false);
    });
});
