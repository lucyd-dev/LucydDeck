import { resolveDesktopAssetPath } from "./desktopAssets";
import type { DesktopAssetPathOptions } from "./desktopAssets";

export const TRAY_ICON_FILE = "tray.png";

export type TrayIconPathOptions = DesktopAssetPathOptions & {
    platform?: NodeJS.Platform;
};

/** Resolve the tray icon: `public/tray.png` in development, `resources/tray.png` packaged. */
export function resolveTrayIconPath(options: TrayIconPathOptions): string {
    return resolveDesktopAssetPath({
        appRoot: options.appRoot,
        resourcesPath: options.resourcesPath,
        packaged: options.packaged,
        fileName: TRAY_ICON_FILE,
    });
}
