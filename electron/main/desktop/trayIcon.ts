import path from "node:path";

export interface TrayIconPathOptions {
    /** Checkout root in development (`process.env.APP_ROOT`). */
    appRoot: string;
    /** Packaged resources folder (`process.resourcesPath`). */
    resourcesPath: string;
    packaged: boolean;
    platform?: NodeJS.Platform;
}

/**
 * Dev builds load the icon from `public/`; packaged builds load the copy
 * placed in `resources/` by `config/electron-builder.json`'s `extraResources`.
 */
export function resolveTrayIconPath(options: TrayIconPathOptions): string {
    if (options.packaged) {
        return path.join(options.resourcesPath, "tray.png");
    }
    return path.join(options.appRoot, "public", "tray.png");
}
