export const HIDDEN_FLAG = "--hidden";

const PACKAGED_APP_USER_MODEL_ID = "com.lucyd.lucyddeck";
const DEV_APP_USER_MODEL_ID = "com.lucyd.lucyddeck.dev";

/**
 * Windows taskbar identity. Packaged builds match the electron-builder appId;
 * unpackaged dev runs use a separate identity so they cannot inherit or
 * overwrite the installed app's taskbar icon.
 */
export function appUserModelId(packaged: boolean): string {
    return packaged ? PACKAGED_APP_USER_MODEL_ID : DEV_APP_USER_MODEL_ID;
}

export interface SingleInstancePort {
    requestLock(): boolean;
    quit(): void;
    onSecondInstance(listener: () => void): void;
}

/** True when the launch arguments include the autostart `--hidden` flag. */
export function parseStartHidden(argv: readonly string[]): boolean {
    return argv.includes(HIDDEN_FLAG);
}

/**
 * Acquire the process-wide single-instance lock before any service or window
 * starts. A second instance focuses the running one and exits without
 * touching plugins or USB.
 */
export function acquireSingleInstance(port: SingleInstancePort, showWindow: () => void): boolean {
    if (!port.requestLock()) {
        port.quit();
        return false;
    }
    port.onSecondInstance(showWindow);
    return true;
}
