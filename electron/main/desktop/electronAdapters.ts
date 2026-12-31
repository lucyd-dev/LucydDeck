import { Menu, Notification, Tray, nativeImage } from "electron";
import type { TrayLike, TrayMenuItem, TrayNotificationLike } from "./TrayController";

/** Electron implementation of the TrayController ports. */
export function createElectronTray(iconPath: string): TrayLike {
    const image = nativeImage.createFromPath(iconPath);
    if (image.isEmpty()) {
        throw new Error(`tray icon not found: ${iconPath}`);
    }
    return new Tray(image) as unknown as TrayLike;
}

export function buildElectronMenu(template: TrayMenuItem[]): unknown {
    return Menu.buildFromTemplate(template as Electron.MenuItemConstructorOptions[]);
}

export function createElectronNotification(options: {
    title: string;
    body: string;
}): TrayNotificationLike | null {
    if (!Notification.isSupported()) {
        return null;
    }
    return new Notification({ title: options.title, body: options.body, silent: true });
}
