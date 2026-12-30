import { BrowserWindow } from "electron";
import type { EventChannel, EventPayloadFor } from "@shared/ipc";

/** Broadcast a typed main-process event to all renderer windows. */
export function broadcastEvent<E extends EventChannel>(
    channel: E,
    payload: EventPayloadFor<E>,
): void {
    for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send(channel, payload);
    }
}
