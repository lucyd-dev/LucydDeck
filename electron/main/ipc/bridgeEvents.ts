import { eventChannels } from "@shared/ipc";
import type { UsbService } from "../services/UsbService";
import type { FileTransfer } from "../services/FileTransfer";
import type { SyncExecutor } from "../services/SyncExecutor";
import type { PluginService } from "../plugins/PluginService";
import type { CommandRouter } from "../plugins/CommandRouter";
import { broadcastEvent } from "./broadcast";

export interface ServiceEventSources {
    usb: Pick<UsbService, "onEvent">;
    fileTransfer: Pick<FileTransfer, "onEvent">;
    sync: Pick<SyncExecutor, "onProgress">;
    plugins: Pick<PluginService, "onEvent">;
    commands: Pick<CommandRouter, "resume">;
}

/** Bridge service events to every renderer window. */
export function bridgeServiceEvents(services: ServiceEventSources): void {
    const { usb, fileTransfer, sync, plugins, commands } = services;
    usb.onEvent((payload) => broadcastEvent(eventChannels.usb, payload));
    fileTransfer.onEvent((payload) => broadcastEvent(eventChannels.usb, payload));
    sync.onProgress((payload) => broadcastEvent(eventChannels.syncProgress, payload));
    plugins.onEvent((payload) => {
        broadcastEvent(eventChannels.plugin, payload);
        if (payload.type === "status") {
            // A queue waiting on `starting` resumes when the plugin is ready;
            // a failed or stopped plugin drains its queue with a warning.
            commands.resume(payload.handle);
        }
    });
}
