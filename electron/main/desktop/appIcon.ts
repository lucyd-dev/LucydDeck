import { resolveDesktopAssetPath } from "./desktopAssets";
import type { DesktopAssetPathOptions } from "./desktopAssets";

export const APP_ICON_PNG = "icon.png";
export const APP_ICON_ICO = "icon.ico";

export interface AppIconPathOptions extends DesktopAssetPathOptions {
    platform?: NodeJS.Platform;
}

/** Windows gets the multi-size `.ico`; Linux (and other targets) use the PNG. */
export function appIconFileName(platform: NodeJS.Platform = process.platform): string {
    return platform === "win32" ? APP_ICON_ICO : APP_ICON_PNG;
}

/** Resolve the BrowserWindow/taskbar app icon for development and packaged runs. */
export function resolveAppIconPath(options: AppIconPathOptions): string {
    return resolveDesktopAssetPath({
        ...options,
        fileName: appIconFileName(options.platform),
    });
}
