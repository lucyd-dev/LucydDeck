import type { DeviceStatus, UsbEventPayload } from "@shared/ipc";
import { TRAY_TOOLTIP_MAX_LENGTH, trayHintCopy, trayPresentation } from "@shared/trayPresentation";
import type { TrayPresentation } from "@shared/trayPresentation";

export interface TrayMenuItem {
    label?: string;
    type?: "normal" | "separator";
    enabled?: boolean;
    click?: () => void;
}

/** Minimal Electron Tray surface so the controller stays testable. */
export interface TrayLike {
    setToolTip(tooltip: string): void;
    setContextMenu(menu: unknown): void;
    on(event: "click" | "double-click", listener: () => void): void;
    removeAllListeners?(event?: string): void;
    destroy(): void;
    isDestroyed?(): boolean;
}

export interface TrayNotificationLike {
    show(): void;
    close?(): void;
}

export interface TrayLog {
    info(message: string): void;
    warn(message: string): void;
}

export interface TrayControllerOptions {
    iconPath: string;
    platform?: NodeJS.Platform;
    status: {
        status(): DeviceStatus;
        onEvent(listener: (event: UsbEventPayload) => void): () => void;
    };
    showWindow: () => void;
    requestQuit: () => void;
    hint: {
        hasSeen(): boolean;
        markSeen(): void;
    };
    createTray: (iconPath: string) => TrayLike;
    buildMenu: (template: TrayMenuItem[]) => unknown;
    createNotification?: (options: { title: string; body: string }) => TrayNotificationLike | null;
    log?: TrayLog;
}

/**
 * Owns one tray icon: creation with a no-tray fallback, live menu/tooltip from
 * the USB status, click-to-open, the one-time background hint and cleanup.
 */
export class TrayController {
    private readonly options: TrayControllerOptions;
    private readonly log: TrayLog;
    private readonly platform: NodeJS.Platform;
    private tray: TrayLike | null = null;
    private unsubscribe: (() => void) | null = null;
    private notification: TrayNotificationLike | null = null;
    private presentation: TrayPresentation | null = null;
    private destroyed = false;

    constructor(options: TrayControllerOptions) {
        this.options = options;
        this.platform = options.platform ?? process.platform;
        this.log = options.log ?? { info: () => undefined, warn: () => undefined };
    }

    get available(): boolean {
        return this.tray !== null && !this.destroyed;
    }

    /**
     * Create the tray icon. Returns false when the platform cannot create one;
     * the caller then uses the normal close/start behaviour (no invisible app).
     */
    start(): boolean {
        if (this.tray !== null) {
            return true;
        }
        if (this.destroyed) {
            return false;
        }
        if (this.platform === "darwin") {
            this.log.info("[tray] not available on macOS");
            return false;
        }
        let tray: TrayLike;
        try {
            tray = this.options.createTray(this.options.iconPath);
        } catch (error) {
            this.log.warn(`[tray] could not create tray icon: ${String(error)}`);
            return false;
        }
        this.tray = tray;
        tray.on("click", () => this.options.showWindow());
        tray.on("double-click", () => this.options.showWindow());
        this.unsubscribe = this.options.status.onEvent((event) => {
            if (event.type === "status") {
                this.updateStatus(event.status);
            }
        });
        this.updateStatus(this.options.status.status());
        return true;
    }

    /** Rebuild the tooltip and menu from the current deck status. */
    updateStatus(status: DeviceStatus): void {
        if (!this.available) {
            return;
        }
        const next = trayPresentation(status);
        if (
            this.presentation !== null &&
            this.presentation.statusLine === next.statusLine &&
            this.presentation.tooltip === next.tooltip
        ) {
            return;
        }
        this.presentation = next;
        const tooltip = next.tooltip.slice(0, TRAY_TOOLTIP_MAX_LENGTH);
        this.tray!.setToolTip(tooltip);
        this.tray!.setContextMenu(
            this.options.buildMenu([
                {
                    label: next.openLabel,
                    click: () => this.options.showWindow(),
                },
                {
                    label: next.statusLine,
                    enabled: false,
                },
                { type: "separator" },
                {
                    label: next.quitLabel,
                    click: () => this.options.requestQuit(),
                },
            ]),
        );
    }

    /**
     * Show the one-time "still running" OS notification. Best effort: seen
     * state is persisted first, notification failure never blocks hiding.
     */
    notifyFirstHide(): boolean {
        if (this.options.hint.hasSeen()) {
            return false;
        }
        try {
            this.options.hint.markSeen();
        } catch (error) {
            this.log.warn(`[tray] could not persist the tray hint state: ${String(error)}`);
        }
        try {
            const copy = trayHintCopy();
            const notification = this.options.createNotification?.(copy) ?? null;
            if (notification !== null) {
                this.notification = notification;
                notification.show();
            }
        } catch (error) {
            this.log.warn(`[tray] could not show the tray hint: ${String(error)}`);
        }
        return true;
    }

    /** Remove listeners, notification and icon; idempotent and safe in `will-quit`. */
    destroy(): void {
        if (this.destroyed) {
            return;
        }
        this.destroyed = true;
        if (this.unsubscribe !== null) {
            try {
                this.unsubscribe();
            } catch (error) {
                this.log.warn(`[tray] status unsubscribe failed: ${String(error)}`);
            }
            this.unsubscribe = null;
        }
        if (this.notification !== null) {
            try {
                this.notification.close?.();
            } catch {
                // Best effort cleanup; a closed notification is fine.
            }
            this.notification = null;
        }
        const tray = this.tray;
        this.tray = null;
        if (tray !== null) {
            try {
                tray.removeAllListeners?.();
                if (tray.isDestroyed?.() !== true) {
                    tray.destroy();
                }
            } catch (error) {
                this.log.warn(`[tray] destroy failed: ${String(error)}`);
            }
        }
        this.presentation = null;
    }
}
