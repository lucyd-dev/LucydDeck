// ---------------------------------------------------------------------------
// One tray presentation for the main process, the close/quit lifecycle and
// the tests. Pure copy/projections; no Electron, Node or Vue imports.
// ---------------------------------------------------------------------------

import { DeviceState } from "./ipc";
import type { DeviceStatus } from "./ipc";

export const TRAY_OPEN_LABEL = "Open LucydDeck";
export const TRAY_QUIT_LABEL = "Quit LucydDeck";
export const TRAY_STATUS_CONNECTED = "Deck connected";
export const TRAY_STATUS_DISCONNECTED = "Deck not connected";
export const TRAY_HINT_TITLE = "LucydDeck is still running";
export const TRAY_HINT_BODY = "Open it from the tray.";

/** Windows keeps tray tooltips short; the status tooltip stays well below it. */
export const TRAY_TOOLTIP_MAX_LENGTH = 127;

export interface TrayPresentation {
    openLabel: string;
    quitLabel: string;
    statusLine: string;
    tooltip: string;
}

type StatusInput = DeviceStatus | { state: DeviceState } | DeviceState | undefined;

function stateOf(status: StatusInput): DeviceState | undefined {
    if (status === undefined) {
        return undefined;
    }
    return typeof status === "string" ? status : status.state;
}

/** Only a connected deck is "connected"; connecting/error/disconnected are not. */
export function isDeckConnected(status: StatusInput): boolean {
    return stateOf(status) === DeviceState.Connected;
}

export function trayStatusLine(status: StatusInput): string {
    return isDeckConnected(status) ? TRAY_STATUS_CONNECTED : TRAY_STATUS_DISCONNECTED;
}

export function trayTooltip(status: StatusInput): string {
    return `LucydDeck — ${trayStatusLine(status)}`;
}

export function trayPresentation(status: StatusInput): TrayPresentation {
    return {
        openLabel: TRAY_OPEN_LABEL,
        quitLabel: TRAY_QUIT_LABEL,
        statusLine: trayStatusLine(status),
        tooltip: trayTooltip(status),
    };
}

export function trayHintCopy(): { title: string; body: string } {
    return { title: TRAY_HINT_TITLE, body: TRAY_HINT_BODY };
}

export type WindowCloseAction = "allow" | "hide" | "close" | "quit";

/**
 * The one close rule: quitting lets the close through; macOS keeps its old
 * close-destroys-window behaviour (no tray); with a tray the close hides the
 * window; without one it takes the normal quit path.
 */
export function windowCloseAction(input: {
    quitting: boolean;
    trayAvailable: boolean;
    platform?: NodeJS.Platform;
}): WindowCloseAction {
    if (input.quitting) {
        return "allow";
    }
    if (input.platform === "darwin") {
        return "close";
    }
    return input.trayAvailable ? "hide" : "quit";
}

/** `--hidden` only keeps the window hidden when there is a tray to reopen it. */
export function shouldStartHidden(input: {
    hiddenRequested: boolean;
    trayAvailable: boolean;
}): boolean {
    return input.hiddenRequested && input.trayAvailable;
}
