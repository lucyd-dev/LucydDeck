import type { AppSettings, WindowSettings } from "@shared/settings";

export interface WindowCloseEvent {
    preventDefault(): void;
}

export interface AppBounds {
    width: number;
    height: number;
}

/** Minimal BrowserWindow surface used by the window lifecycle. */
export interface ManagedWindow {
    on(event: "close", listener: (event: WindowCloseEvent) => void): unknown;
    on(event: "closed", listener: () => void): unknown;
    once(event: "ready-to-show", listener: () => void): unknown;
    loadURL(url: string): Promise<void>;
    loadFile(file: string): Promise<void>;
    show(): void;
    hide(): void;
    focus(): void;
    restore(): void;
    maximize(): void;
    isMinimized(): boolean;
    isVisible(): boolean;
    isDestroyed(): boolean;
    isMaximized(): boolean;
    getBounds(): AppBounds;
    webContents: {
        executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
    };
}

export interface WindowControllerLog {
    info(message: string): void;
    warn(message: string): void;
}

export interface WindowControllerOptions {
    storage: {
        getAppSettings(): AppSettings;
        setAppSettings(patch: unknown): AppSettings;
    };
    createWindow: (bounds: WindowSettings) => ManagedWindow;
    loadContent: (window: ManagedWindow) => Promise<void>;
    showFallbackMs?: number;
    flushTimeoutMs?: number;
    log?: WindowControllerLog;
}

/**
 * Owns the single BrowserWindow: reuse, hide/show/focus, bounds persistence,
 * recreate-when-missing and the best-effort editor flush. It does not decide
 * whether a close quits; `main.ts` wires the coordinator's close handler.
 */
export class WindowController {
    private readonly storage: WindowControllerOptions["storage"];
    private readonly createWindow: WindowControllerOptions["createWindow"];
    private readonly loadContent: WindowControllerOptions["loadContent"];
    private readonly showFallbackMs: number;
    private readonly flushTimeoutMs: number;
    private readonly log: WindowControllerLog;
    private current: ManagedWindow | null = null;
    private closeHandler: ((event: WindowCloseEvent) => void) | null = null;
    private pendingMaximize = false;

    constructor(options: WindowControllerOptions) {
        this.storage = options.storage;
        this.createWindow = options.createWindow;
        this.loadContent = options.loadContent;
        this.showFallbackMs = options.showFallbackMs ?? 5000;
        this.flushTimeoutMs = options.flushTimeoutMs ?? 1500;
        this.log = options.log ?? { info: () => undefined, warn: () => undefined };
    }

    /** Attach the close decision (owned by `QuitCoordinator`). */
    setCloseHandler(handler: (event: WindowCloseEvent) => void): void {
        this.closeHandler = handler;
    }

    getWindow(): ManagedWindow | null {
        const window = this.current;
        return window === null || window.isDestroyed() ? null : window;
    }

    /**
     * Create the one window. `hidden` is only passed for a tray start; the
     * caller resolves it against tray availability first.
     */
    async open(hidden: boolean): Promise<void> {
        if (this.current !== null && !this.current.isDestroyed()) {
            return;
        }
        const settings = this.storage.getAppSettings();
        const window = this.createWindow(settings.window);
        this.current = window;
        this.pendingMaximize = settings.window.maximized;

        const showFallback = setTimeout(() => {
            if (!hidden && !window.isDestroyed() && !window.isVisible()) {
                window.show();
            }
        }, this.showFallbackMs);

        // Wait for `ready-to-show` so the first visible frame already has the
        // renderer's theme. A hidden tray start never shows here.
        window.once("ready-to-show", () => {
            if (window.isDestroyed() || hidden) {
                return;
            }
            if (this.pendingMaximize) {
                window.maximize();
            }
            this.pendingMaximize = false;
            window.show();
        });

        window.on("close", (event) => {
            if (window.isDestroyed()) {
                return;
            }
            this.closeHandler?.(event);
        });

        window.on("closed", () => {
            clearTimeout(showFallback);
            if (this.current === window) {
                this.current = null;
                this.pendingMaximize = false;
            }
        });

        await this.loadContent(window);
    }

    /**
     * Bring the window back: restore if minimized, apply the saved maximized
     * state, show and focus. Recreates only when no live window exists.
     */
    showWindow(): void {
        const window = this.current;
        if (window === null || window.isDestroyed()) {
            this.current = null;
            void this.open(false).catch((error: unknown) => {
                this.log.warn(`[window] could not recreate the window: ${String(error)}`);
            });
            return;
        }
        if (this.pendingMaximize && !window.isMaximized()) {
            window.maximize();
        }
        this.pendingMaximize = false;
        if (window.isMinimized()) {
            window.restore();
        }
        window.show();
        window.focus();
    }

    /** Show a hidden/minimized window before a dialog, without recreating. */
    ensureVisibleForDialog(): void {
        const window = this.current;
        if (window === null || window.isDestroyed()) {
            return;
        }
        if (this.pendingMaximize && !window.isMaximized()) {
            window.maximize();
        }
        this.pendingMaximize = false;
        if (window.isMinimized()) {
            window.restore();
        }
        if (!window.isVisible()) {
            window.show();
        }
        window.focus();
    }

    hideWindow(): void {
        const window = this.current;
        if (window !== null && !window.isDestroyed()) {
            window.hide();
        }
    }

    /** Persist bounds and maximized state; a failed save never blocks close. */
    saveBounds(): void {
        const window = this.current;
        if (window === null || window.isDestroyed()) {
            return;
        }
        try {
            const bounds = window.getBounds();
            this.storage.setAppSettings({
                window: {
                    width: bounds.width,
                    height: bounds.height,
                    maximized: window.isMaximized(),
                },
            });
        } catch (error) {
            this.log.warn(`[window] could not save window preferences: ${String(error)}`);
        }
    }

    /**
     * Ask the renderer to flush a pending autosave; the timeout keeps hide and
     * quit responsive. Missing/destroyed windows count as already flushed.
     */
    async flushEditor(context = "quitting"): Promise<boolean> {
        const window = this.current;
        if (window === null || window.isDestroyed()) {
            return true;
        }
        try {
            const flushed = await Promise.race([
                window.webContents.executeJavaScript(
                    "window.lucydEditorFlush?.() ?? true",
                    true,
                ) as Promise<unknown>,
                new Promise<false>((resolve) =>
                    setTimeout(() => resolve(false), this.flushTimeoutMs),
                ),
            ]);
            return flushed === true;
        } catch (error) {
            this.log.warn(`[app] could not flush the editor before ${context}: ${String(error)}`);
            return false;
        }
    }
}
