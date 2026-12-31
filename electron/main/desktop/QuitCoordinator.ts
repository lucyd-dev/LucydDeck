import { windowCloseAction } from "@shared/trayPresentation";
import type { TrayController } from "./TrayController";
import type { WindowCloseEvent, WindowController } from "./WindowController";

export interface PreventDefaultEvent {
    preventDefault(): void;
}

export interface QuitCoordinatorLog {
    info(message: string): void;
    warn(message: string): void;
}

export interface QuitCoordinatorOptions {
    windowController: Pick<
        WindowController,
        | "getWindow"
        | "saveBounds"
        | "hideWindow"
        | "destroyWindow"
        | "showWindow"
        | "ensureVisibleForDialog"
        | "flushEditor"
    >;
    tray: Pick<TrayController, "available" | "notifyFirstHide" | "destroy">;
    quitGuard: {
        isBlocking(): boolean;
        confirm(ask: () => Promise<boolean>): Promise<boolean>;
    };
    askQuitDuringFlash: () => Promise<boolean>;
    app: { quit(): void };
    plugins: () => { stopAll(): Promise<void> } | null;
    usb: () => { shutdown(): Promise<void> } | null;
    platform?: NodeJS.Platform;
    log?: QuitCoordinatorLog;
}

/**
 * The one close/quit lifecycle: close hides to the tray when available and
 * otherwise asks the app to quit; `before-quit` owns the QuitGuard, the editor
 * flush, the parallel plugin/USB shutdown and the cleanupDone re-entry.
 */
export class QuitCoordinator {
    private readonly options: QuitCoordinatorOptions;
    private readonly log: QuitCoordinatorLog;
    private quitting = false;
    private cleanupDone = false;
    private dialogOpen = false;
    private closingWindow = false;

    constructor(options: QuitCoordinatorOptions) {
        this.options = options;
        this.log = options.log ?? { info: () => undefined, warn: () => undefined };
    }

    /** Ask Electron to quit; the real work runs in `beforeQuit`. */
    requestQuit(): void {
        this.options.app.quit();
    }

    /** Window close request from the one BrowserWindow. */
    handleWindowClose(event: WindowCloseEvent): void {
        this.options.windowController.saveBounds();
        const platform = this.options.platform ?? process.platform;
        const action = windowCloseAction({
            quitting: this.quitting,
            trayAvailable: this.options.tray.available,
            platform,
        });
        if (action === "allow") {
            return;
        }
        event.preventDefault();
        if (action === "hide") {
            this.options.windowController.hideWindow();
            this.options.tray.notifyFirstHide();
            void this.options.windowController
                .flushEditor("hiding")
                .then((flushed) => {
                    if (!flushed) {
                        this.log.warn("[app] hiding before the editor finished saving");
                    }
                })
                .catch((error: unknown) => {
                    this.log.warn(
                        `[app] could not flush the editor while hiding: ${String(error)}`,
                    );
                });
            return;
        }
        if (action === "close") {
            this.closeMacWindow();
            return;
        }
        this.requestQuit();
    }

    beforeQuit(event: PreventDefaultEvent): void {
        if (this.quitting) {
            if (!this.cleanupDone) {
                event.preventDefault();
            }
            return;
        }
        if (this.options.quitGuard.isBlocking()) {
            event.preventDefault();
            if (this.dialogOpen) {
                return;
            }
            this.dialogOpen = true;
            // A hidden window must not make the flash dialog invisible.
            this.options.windowController.ensureVisibleForDialog();
            void this.options.quitGuard
                .confirm(this.options.askQuitDuringFlash)
                .then((confirmed) => {
                    this.dialogOpen = false;
                    if (confirmed) {
                        this.options.app.quit();
                    }
                })
                .catch((error: unknown) => {
                    this.dialogOpen = false;
                    this.log.warn(`[quit] flash confirmation failed: ${String(error)}`);
                });
            return;
        }
        this.quitting = true;
        event.preventDefault();
        const flush = this.options.windowController
            .flushEditor("quitting")
            .catch((error: unknown) => {
                this.log.warn(`[app] could not flush the editor before quitting: ${String(error)}`);
                return false;
            })
            .then((flushed) => {
                if (!flushed) {
                    this.log.warn("[app] quitting before the editor finished saving");
                }
                return flushed;
            });
        void flush.finally(() => this.finishCleanup());
    }

    windowAllClosed(): void {
        if (this.quitting) {
            return;
        }
        if (this.options.tray.available) {
            return;
        }
        const platform = this.options.platform ?? process.platform;
        if (platform !== "darwin") {
            this.requestQuit();
        }
    }

    willQuit(): void {
        this.options.tray.destroy();
        this.log.info("[app] quit");
    }

    /** Old macOS close: flush the editor, destroy the window, keep the app alive. */
    private closeMacWindow(): void {
        if (this.closingWindow) {
            return;
        }
        this.closingWindow = true;
        void this.options.windowController
            .flushEditor("closing")
            .catch((error: unknown) => {
                this.log.warn(`[app] could not flush the editor while closing: ${String(error)}`);
                return false;
            })
            .then((flushed) => {
                if (!flushed) {
                    this.log.warn("[app] closing before the editor finished saving");
                }
                this.options.windowController.destroyWindow();
            })
            .finally(() => {
                this.closingWindow = false;
            });
    }

    private finishCleanup(): void {
        const stopPlugins = Promise.resolve().then(() => {
            const plugins = this.options.plugins();
            return plugins === null ? undefined : plugins.stopAll();
        });
        const stopUsb = Promise.resolve().then(() => {
            const usb = this.options.usb();
            return usb === null ? undefined : usb.shutdown();
        });
        void Promise.allSettled([stopPlugins, stopUsb])
            .then((results) => {
                for (const result of results) {
                    if (result.status === "rejected") {
                        this.log.warn(`[quit] cleanup failed: ${String(result.reason)}`);
                    }
                }
            })
            .finally(() => {
                this.cleanupDone = true;
                this.options.app.quit();
            });
    }
}
