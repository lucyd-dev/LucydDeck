import { describe, expect, it } from "vitest";
import { DeviceState } from "./ipc";
import {
    TRAY_HINT_BODY,
    TRAY_HINT_TITLE,
    TRAY_OPEN_LABEL,
    TRAY_QUIT_LABEL,
    TRAY_TOOLTIP_MAX_LENGTH,
    shouldStartHidden,
    trayHintCopy,
    trayPresentation,
    trayStatusLine,
    trayTooltip,
    windowCloseAction,
} from "./trayPresentation";

describe("shared/trayPresentation", () => {
    it("names the tray menu entries without profiles", () => {
        const view = trayPresentation({ state: DeviceState.Disconnected, label: "Disconnected" });
        expect(view.openLabel).toBe(TRAY_OPEN_LABEL);
        expect(view.quitLabel).toBe(TRAY_QUIT_LABEL);
        expect(view.openLabel).toBe("Open LucydDeck");
        expect(view.quitLabel).toBe("Quit LucydDeck");
    });

    it("shows connected only for a connected deck and keeps the tooltip short", () => {
        expect(trayStatusLine({ state: DeviceState.Connected, label: "Deck" })).toBe(
            "Deck connected",
        );
        expect(trayStatusLine({ state: DeviceState.Disconnected, label: "No device" })).toBe(
            "Deck not connected",
        );
        expect(trayStatusLine(DeviceState.Connecting)).toBe("Deck not connected");
        expect(trayStatusLine(DeviceState.Error)).toBe("Deck not connected");
        expect(trayStatusLine(undefined)).toBe("Deck not connected");
        expect(trayTooltip(DeviceState.Connected)).toBe("LucydDeck — Deck connected");
        expect(trayTooltip(DeviceState.Connecting)).toBe("LucydDeck — Deck not connected");
        expect(trayTooltip(DeviceState.Connected).length).toBeLessThanOrEqual(
            TRAY_TOOLTIP_MAX_LENGTH,
        );
    });

    it("carries the one-time hint copy", () => {
        expect(trayHintCopy()).toEqual({ title: TRAY_HINT_TITLE, body: TRAY_HINT_BODY });
        expect(trayHintCopy().title).toBe("LucydDeck is still running");
        expect(trayHintCopy().body).toBe("Open it from the tray.");
    });

    it("closes to the tray whenever a tray exists, otherwise quits, and keeps macOS close", () => {
        expect(windowCloseAction({ quitting: true, trayAvailable: true })).toBe("allow");
        expect(windowCloseAction({ quitting: true, trayAvailable: false })).toBe("allow");
        expect(windowCloseAction({ quitting: false, trayAvailable: true })).toBe("hide");
        expect(windowCloseAction({ quitting: false, trayAvailable: false })).toBe("quit");
        expect(
            windowCloseAction({ quitting: false, trayAvailable: false, platform: "darwin" }),
        ).toBe("close");
        expect(
            windowCloseAction({ quitting: false, trayAvailable: true, platform: "darwin" }),
        ).toBe("close");
        expect(
            windowCloseAction({ quitting: true, trayAvailable: false, platform: "darwin" }),
        ).toBe("allow");
    });

    it("only starts hidden with a tray to reopen the app", () => {
        expect(shouldStartHidden({ hiddenRequested: true, trayAvailable: true })).toBe(true);
        expect(shouldStartHidden({ hiddenRequested: true, trayAvailable: false })).toBe(false);
        expect(shouldStartHidden({ hiddenRequested: false, trayAvailable: true })).toBe(false);
        expect(shouldStartHidden({ hiddenRequested: false, trayAvailable: false })).toBe(false);
    });
});
