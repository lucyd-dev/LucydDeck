import path from "node:path";

export interface DesktopAssetPathOptions {
    /** Checkout root in development (`process.env.APP_ROOT`). */
    appRoot: string;
    /** Packaged resources folder (`process.resourcesPath`). */
    resourcesPath: string;
    packaged: boolean;
}

export interface DesktopAssetFileOptions extends DesktopAssetPathOptions {
    fileName: string;
}

/**
 * One generic location rule for desktop assets: development reads `public/`,
 * packaged builds read the copy in `resources/` listed in `extraResources`.
 * Replacing an asset only changes its file name and builder entry.
 */
export function resolveDesktopAssetPath(options: DesktopAssetFileOptions): string {
    if (options.packaged) {
        return path.join(options.resourcesPath, options.fileName);
    }
    return path.join(options.appRoot, "public", options.fileName);
}
