import { app, BrowserWindow, dialog, shell, utilityProcess } from "electron";
import log from "electron-log/main";
// import { createRequire } from 'node:module'
import { fileURLToPath } from "node:url";
import path from "node:path";
import { WINDOW_MIN_HEIGHT, WINDOW_MIN_WIDTH } from "@shared/settings";
import { eventChannels } from "@shared/ipc";
import { LATEST_MANIFEST_URL } from "@shared/firmwareRelease";
import { quitDuringFlashDialog } from "@shared/firmwarePresentation";
import { shouldStartHidden } from "@shared/trayPresentation";
import { StorageService } from "./main/services/StorageService";
import { UsbService } from "./main/services/UsbService";
import { FileTransfer } from "./main/services/FileTransfer";
import { DeviceLock } from "./main/services/DeviceLock";
import { DeviceService } from "./main/services/DeviceService";
import { ImagePipelineService } from "./main/services/ImagePipelineService";
import { DeckSnapshotService } from "./main/services/DeckSnapshotService";
import { SyncExecutor } from "./main/services/SyncExecutor";
import { FirmwareSessionController } from "./main/services/firmware/FirmwareSession";
import { DeleteService } from "./main/services/DeleteService";
import { DeckService } from "./main/services/DeckService";
import { SettingsService } from "./main/services/SettingsService";
import { EsptoolFlasher } from "./main/services/flash/EsptoolFlasher";
import { RomPortLocator } from "./main/services/flash/RomPortLocator";
import { QuitGuard } from "./main/services/flash/QuitGuard";
import { ReleaseSource, resolveManifestUrl } from "./main/services/ReleaseSource";
import { PluginHost } from "./main/plugins/PluginHost";
import { PluginService } from "./main/plugins/PluginService";
import { CommandRouter } from "./main/plugins/CommandRouter";
import { createStorageDialogs } from "./main/ipc/dialogs";
import { broadcastEvent } from "./main/ipc/broadcast";
import { bridgeServiceEvents } from "./main/ipc/bridgeEvents";
import { registerIpcHandlers } from "./main/ipc/register";
import { Autostart } from "./main/desktop/Autostart";
import { QuitCoordinator } from "./main/desktop/QuitCoordinator";
import { TrayController } from "./main/desktop/TrayController";
import { WindowController } from "./main/desktop/WindowController";
import type { ManagedWindow } from "./main/desktop/WindowController";
import {
    buildElectronMenu,
    createElectronNotification,
    createElectronTray,
} from "./main/desktop/electronAdapters";
import { acquireSingleInstance, appUserModelId, parseStartHidden } from "./main/desktop/startup";
import { resolveAppIconPath } from "./main/desktop/appIcon";
import { resolveTrayIconPath } from "./main/desktop/trayIcon";

// const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// The built directory structure
//
// ├─┬─┬ dist
// │ │ └── index.html
// │ │
// │ ├─┬ dist-electron
// │ │ ├── main.js
// │ │ └── preload.mjs
// │
process.env.APP_ROOT = path.join(__dirname, "..");

export const VITE_DEV_SERVER_URL = process.env["VITE_DEV_SERVER_URL"];
export const RENDERER_DIST = path.join(process.env.APP_ROOT, "dist");

/**
 * `utilityProcess.fork` cannot read a file from `app.asar`, so the worker
 * entry and the chunk it shares with the app are unpacked; see
 * `config/electron-builder.json`.
 */
function pluginRuntimePath(): string {
    if (app.isPackaged) {
        return path.join(process.resourcesPath, "app.asar.unpacked", "dist-electron", "runtime.js");
    }
    return path.join(__dirname, "runtime.js");
}

/** Pick one local `.bin` image; the service validates the app-slot bound. */
async function pickFirmwareImage(): Promise<string | null> {
    const result = await dialog.showOpenDialog({
        title: "Choose firmware image",
        properties: ["openFile"],
        filters: [{ name: "Firmware image", extensions: ["bin"] }],
    });
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
}

/** Ask once per flash whether to quit while the deck is busy. */
async function askQuitDuringFlash(controller: WindowController): Promise<boolean> {
    const copy = quitDuringFlashDialog();
    const options = {
        type: "warning" as const,
        title: copy.title,
        message: copy.message,
        detail: copy.detail,
        buttons: [copy.keepLabel, copy.quitLabel],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
    };
    const parent = controller.getWindow();
    const result =
        parent === null
            ? await dialog.showMessageBox(options)
            : await dialog.showMessageBox(parent as unknown as BrowserWindow, options);
    return result.response === 1;
}

const ICON_DIALOG_FILTERS = [
    { name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] },
    { name: "All files", extensions: ["*"] },
];

async function pickIconSources(): Promise<string[]> {
    const result = await dialog.showOpenDialog({
        title: "Import icons",
        properties: ["openFile", "multiSelections"],
        filters: ICON_DIALOG_FILTERS,
    });
    return result.canceled ? [] : result.filePaths;
}

let windowController: WindowController | null = null;
let desktopReady = false;
let pendingShow = false;

function showMainWindow(): void {
    if (desktopReady && windowController !== null) {
        windowController.showWindow();
        return;
    }
    pendingShow = true;
}

// Set the Windows taskbar identity before any window exists. Packaged and dev
// runs use different IDs so dev cannot inherit the installed app's icon.
if (process.platform === "win32") {
    app.setAppUserModelId(appUserModelId(app.isPackaged));
}

// Lock before any service, plugin process, USB scan or window starts. A second
// launch only asks the running instance to show its window, then exits.
const hasSingleInstanceLock = acquireSingleInstance(
    {
        requestLock: () => app.requestSingleInstanceLock(),
        quit: () => app.quit(),
        onSecondInstance: (listener) => {
            app.on("second-instance", () => listener());
        },
    },
    showMainWindow,
);

if (hasSingleInstanceLock) {
    app.whenReady().then(async () => {
        app.setName("LucydDeck");
        const notify = (toast: {
            level: "info" | "success" | "warning" | "error";
            message: string;
        }) => broadcastEvent(eventChannels.toast, toast);
        const storage = new StorageService({
            dialogs: createStorageDialogs(),
            notify,
        });

        // Route electron-log into the per-platform data dir before any service
        // writes (logs/ is part of the layout created below).
        log.transports.file.resolvePathFn = () => path.join(storage.dataDir, "logs", "main.log");
        log.initialize();

        storage.ensureLayout();

        const usb = new UsbService();
        const deviceLock = new DeviceLock();
        const fileTransfer = new FileTransfer(usb, { lock: deviceLock });
        const device = new DeviceService(usb, fileTransfer);
        const imagePipeline = new ImagePipelineService(storage, {
            dialogs: { pickIconSources },
        });
        const host = new PluginHost({
            launcher: () =>
                utilityProcess.fork(pluginRuntimePath(), [], {
                    serviceName: "LucydDeck Plugin",
                    stdio: ["ignore", "pipe", "pipe"],
                }),
        });
        const plugins = new PluginService({
            storage,
            host,
            dialogs: {
                async pickPluginFolder() {
                    const result = await dialog.showOpenDialog({
                        title: "Install plugin",
                        properties: ["openDirectory"],
                    });
                    return result.canceled || result.filePaths.length === 0
                        ? null
                        : result.filePaths[0];
                },
            },
            notify,
        });
        const commands = new CommandRouter({
            usb,
            target: host,
            notify: (level, message) => broadcastEvent(eventChannels.toast, { level, message }),
            logLine: (handle, level, message) => plugins.recordLog(handle, level, message, "host"),
        });
        const sync = new SyncExecutor(device, fileTransfer, {
            lock: deviceLock,
        });
        const snapshot = new DeckSnapshotService({
            storage,
            device,
            isConnected: () => usb.connected,
            pluginCommands: () => plugins.registeredCommands(),
            lock: deviceLock,
        });
        const deletes = new DeleteService({
            storage,
            device,
            lock: deviceLock,
            isConnected: () => usb.connected,
        });
        const deck = new DeckService({
            storage,
            icons: imagePipeline,
            usb,
            device,
            snapshot,
            sync,
            lock: deviceLock,
        });
        const quitGuard = new QuitGuard();

        const autostart = new Autostart({
            packaged: app.isPackaged,
            execPath: process.execPath,
            appPath: app.getAppPath(),
            loginItem: {
                setLoginItem: (settings) => {
                    app.setLoginItemSettings({
                        openAtLogin: settings.openAtLogin,
                        path: settings.path,
                        args: settings.args,
                    });
                },
            },
            log,
        });
        // Default sign-in is on; reconcile the stored preference on every start.
        try {
            autostart.reconcile(storage.getAppSettings().launchAtLogin);
        } catch (error) {
            log.warn(`[autostart] startup reconcile failed: ${String(error)}`);
        }

        const appIconPath = resolveAppIconPath({
            appRoot: process.env.APP_ROOT,
            resourcesPath: process.resourcesPath,
            packaged: app.isPackaged,
            platform: process.platform,
        });
        windowController = new WindowController({
            storage,
            iconPath: appIconPath,
            createWindow: (bounds, iconPath) =>
                new BrowserWindow({
                    width: bounds.width,
                    height: bounds.height,
                    minWidth: WINDOW_MIN_WIDTH,
                    minHeight: WINDOW_MIN_HEIGHT,
                    show: false,
                    title: "LucydDeck",
                    ...(iconPath === undefined ? {} : { icon: iconPath }),
                    webPreferences: {
                        preload: path.join(__dirname, "preload.mjs"),
                    },
                }) as unknown as ManagedWindow,
            loadContent: async (window) => {
                if (VITE_DEV_SERVER_URL) {
                    await window.loadURL(VITE_DEV_SERVER_URL);
                } else {
                    await window.loadFile(path.join(RENDERER_DIST, "index.html"));
                }
            },
            log,
        });

        let quitCoordinator: QuitCoordinator | null = null;
        const trayController = new TrayController({
            iconPath: resolveTrayIconPath({
                appRoot: process.env.APP_ROOT,
                resourcesPath: process.resourcesPath,
                packaged: app.isPackaged,
                platform: process.platform,
            }),
            platform: process.platform,
            status: usb,
            showWindow: () => windowController?.showWindow(),
            requestQuit: () => quitCoordinator?.requestQuit(),
            hint: {
                hasSeen: () => storage.hasTrayHintSeen(),
                markSeen: () => storage.markTrayHintSeen(),
            },
            createTray: createElectronTray,
            buildMenu: buildElectronMenu,
            createNotification: createElectronNotification,
            log,
        });
        trayController.start();

        const settings = new SettingsService({
            storage,
            version: () => app.getVersion(),
            openPath: (folder) => shell.openPath(folder),
            autostart,
            trayAvailable: () => trayController.available,
        });
        // The override is a development aid and never applies to a packaged build.
        const manifestUrl = resolveManifestUrl({
            packaged: app.isPackaged,
            override: process.env.LUCYD_FIRMWARE_MANIFEST,
        });
        if (manifestUrl !== LATEST_MANIFEST_URL) {
            log.info(`[firmware] using development manifest ${manifestUrl}`);
        }
        const firmware = new FirmwareSessionController({
            usb,
            device,
            flasher: new EsptoolFlasher(),
            locator: new RomPortLocator(),
            releaseSource: new ReleaseSource({ manifestUrl }),
            pickImage: () => pickFirmwareImage(),
            lock: deviceLock,
            transfer: fileTransfer,
            onState: (state) => broadcastEvent(eventChannels.firmwareState, state),
            onProgress: (progress) => broadcastEvent(eventChannels.flashProgress, progress),
            onTransition: (change) => quitGuard.applyStatusChange(change),
        });

        const coordinator = new QuitCoordinator({
            windowController,
            tray: trayController,
            quitGuard,
            askQuitDuringFlash: () => askQuitDuringFlash(windowController!),
            app,
            plugins: () => plugins,
            usb: () => usb,
            platform: process.platform,
            log,
        });
        quitCoordinator = coordinator;
        windowController.setCloseHandler((event) => coordinator.handleWindowClose(event));
        app.on("before-quit", (event) => coordinator.beforeQuit(event));
        app.on("window-all-closed", () => coordinator.windowAllClosed());
        app.on("will-quit", () => coordinator.willQuit());
        app.on("activate", () => {
            if (BrowserWindow.getAllWindows().length === 0) {
                windowController?.showWindow();
            }
        });

        bridgeServiceEvents({ usb, fileTransfer, sync, plugins, commands });
        registerIpcHandlers({
            storage,
            imagePipeline,
            deck,
            settings,
            firmware,
            deletes,
            plugins,
            commands,
        });
        commands.start();

        const controller = windowController;
        const startHidden = shouldStartHidden({
            hiddenRequested: parseStartHidden(process.argv),
            trayAvailable: trayController.available,
        });
        await controller.open(startHidden);
        desktopReady = true;
        if (pendingShow) {
            pendingShow = false;
            controller.showWindow();
        }
        // Start after the window exists so a plugin log line reaches a live log
        // file and a status event reaches the renderer.
        void plugins.startAll();
    });
}
