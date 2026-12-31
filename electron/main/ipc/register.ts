import { ipcMain } from "electron";
import log from "electron-log/main";
import { channels, listChannels } from "@shared/ipc";
import type { IpcChannel, IpcResponse, RequestFor, ResponseDataFor } from "@shared/ipc";
import type { StorageService } from "../services/StorageService";
import type { ImagePipelineService } from "../services/ImagePipelineService";
import type { DeckService } from "../services/DeckService";
import type { SettingsService } from "../services/SettingsService";
import type { FirmwareSession } from "../services/firmware/FirmwareSession";
import type { DeleteService } from "../services/DeleteService";
import type { PluginService } from "../plugins/PluginService";
import type { CommandRouter } from "../plugins/CommandRouter";
import { errorText } from "../services/NotificationPort";
import { failureEnvelope, successEnvelope } from "./envelope";

export interface IpcServices {
    storage: Pick<
        StorageService,
        | "listProfiles"
        | "createProfile"
        | "renameProfile"
        | "listPages"
        | "loadPage"
        | "savePageFromEditor"
        | "duplicatePage"
        | "exportProfile"
        | "importProfile"
        | "getDefaultProfile"
        | "setDefaultProfile"
        | "scanReferences"
    >;
    imagePipeline: Pick<
        ImagePipelineService,
        "listIcons" | "importIcons" | "importIconData" | "previewIcon"
    >;
    deck: Pick<
        DeckService,
        | "executeSync"
        | "snapshot"
        | "status"
        | "connect"
        | "disconnect"
        | "createProfile"
        | "renameProfile"
        | "setActiveProfile"
        | "setActivePage"
        | "uploadPage"
        | "uploadIcon"
        | "deleteFile"
    >;
    settings: Pick<SettingsService, "get" | "set" | "revealDataFolder" | "openLogsFolder">;
    firmware: Pick<FirmwareSession, "state" | "check" | "start" | "retry" | "cancel">;
    deletes: Pick<DeleteService, "deletePage" | "deleteIcon" | "deleteProfile">;
    plugins: Pick<
        PluginService,
        | "list"
        | "inspect"
        | "install"
        | "setEnabled"
        | "restart"
        | "remove"
        | "getConfig"
        | "setConfig"
        | "logs"
    >;
    commands: Pick<CommandRouter, "invoke">;
}

/** One use case per request channel: returns the response data or throws. */
export type IpcUseCases = {
    [C in IpcChannel]: (payload: RequestFor<C>) => ResponseDataFor<C> | Promise<ResponseDataFor<C>>;
};

function createUseCases(services: IpcServices): IpcUseCases {
    const { storage, imagePipeline, deck, settings, firmware, deletes, plugins, commands } =
        services;
    return {
        [channels.storage.listProfiles]: () => storage.listProfiles(),
        [channels.storage.createProfile]: ({ name }) => storage.createProfile(name),
        [channels.storage.renameProfile]: ({ oldName, newName }) =>
            storage.renameProfile(oldName, newName),
        [channels.storage.listPages]: ({ name }) => storage.listPages(name),
        [channels.storage.loadPage]: ({ profile, id }) => storage.loadPage(profile, id),
        [channels.storage.savePage]: ({ profile, id, page }) =>
            storage.savePageFromEditor(profile, id, page),
        [channels.storage.duplicatePage]: ({ profile, id }) => storage.duplicatePage(profile, id),
        [channels.storage.exportProfile]: ({ name }) => storage.exportProfile(name),
        [channels.storage.importProfile]: () => storage.importProfile(),
        [channels.storage.getDefaultProfile]: () => storage.getDefaultProfile(),
        [channels.storage.setDefaultProfile]: ({ name }) => storage.setDefaultProfile(name),
        [channels.storage.scanReferences]: (query) => storage.scanReferences(query),

        [channels.delete.page]: ({ profile, id }) => deletes.deletePage(profile, id),
        [channels.delete.icon]: ({ name }) => deletes.deleteIcon(name),
        [channels.delete.profile]: ({ name }) => deletes.deleteProfile(name),

        [channels.icons.list]: () => imagePipeline.listIcons(),
        [channels.icons.import]: ({ paths }) => imagePipeline.importIcons(paths),
        [channels.icons.importData]: ({ name, dataUrl }) =>
            imagePipeline.importIconData(name, dataUrl),
        [channels.icons.preview]: ({ name }) => imagePipeline.previewIcon(name),

        [channels.sync.execute]: ({ planId }) => deck.executeSync(planId),
        [channels.deck.snapshot]: () => deck.snapshot(),

        [channels.usb.status]: () => deck.status(),
        [channels.usb.connect]: () => deck.connect(),
        [channels.usb.disconnect]: () => deck.disconnect(),
        [channels.usb.createProfile]: ({ name }) => deck.createProfile(name),
        [channels.usb.renameProfile]: ({ oldName, newName }) =>
            deck.renameProfile(oldName, newName),
        [channels.usb.setActiveProfile]: ({ name }) => deck.setActiveProfile(name),
        [channels.usb.setActivePage]: ({ id }) => deck.setActivePage(id),
        [channels.usb.uploadPage]: ({ profile, id }) => deck.uploadPage(profile, id),
        [channels.usb.uploadIcon]: ({ name }) => deck.uploadIcon(name),
        [channels.usb.deleteFile]: (request) => deck.deleteFile(request),

        [channels.settings.get]: () => settings.get(),
        [channels.settings.set]: ({ settings: patch }) => settings.set(patch),
        [channels.settings.revealDataFolder]: () => settings.revealDataFolder(),
        [channels.settings.openLogsFolder]: () => settings.openLogsFolder(),

        [channels.plugins.list]: () => plugins.list(),
        [channels.plugins.inspect]: ({ path }) => plugins.inspect(path),
        [channels.plugins.install]: ({ path, replace }) =>
            plugins.install({ path, replace: replace === true }),
        [channels.plugins.setEnabled]: ({ handle, enabled }) => plugins.setEnabled(handle, enabled),
        [channels.plugins.restart]: ({ handle }) => plugins.restart(handle),
        [channels.plugins.remove]: ({ handle }) => plugins.remove(handle),
        [channels.plugins.getConfig]: ({ handle }) => plugins.getConfig(handle),
        [channels.plugins.setConfig]: ({ handle, values }) => plugins.setConfig(handle, values),
        [channels.plugins.invoke]: ({ handle, command }) => commands.invoke(handle, command),
        [channels.plugins.logs]: ({ handle }) => plugins.logs(handle),

        [channels.updater.state]: () => {
            throw new Error("not implemented (Step 5)");
        },
        [channels.updater.check]: () => {
            throw new Error("not implemented (Step 5)");
        },

        [channels.firmware.getState]: () => firmware.state(),
        [channels.firmware.check]: (request) => firmware.check(request ?? {}),
        [channels.firmware.update]: () => firmware.start({ kind: "release" }),
        [channels.firmware.flashLocal]: (request) =>
            firmware.start({ ...(request ?? {}), kind: "local" }),
        [channels.firmware.retry]: () => firmware.retry(),
        [channels.firmware.cancel]: () => firmware.cancel(),
    };
}

/**
 * Register one ipcMain.handle per channel. The adapter maps each wire channel
 * to its use case and owns only the success/error envelope and failure log.
 */
async function dispatch<C extends IpcChannel>(
    useCases: IpcUseCases,
    channel: C,
    rawPayload: unknown,
): Promise<IpcResponse<ResponseDataFor<C>>> {
    try {
        return successEnvelope(await useCases[channel](rawPayload as RequestFor<C>));
    } catch (error) {
        log.error(`[ipc] "${channel}" failed: ${errorText(error)}`);
        return failureEnvelope(error);
    }
}

export function register(useCases: IpcUseCases): void {
    for (const channel of listChannels()) {
        ipcMain.handle(channel, (_event, rawPayload: unknown) =>
            dispatch(useCases, channel, rawPayload),
        );
    }
}

export function registerIpcHandlers(services: IpcServices): void {
    register(createUseCases(services));
}
