import type { DeviceInfo } from "@shared/ipc";
import { silentFirmwareLogger } from "./logger";
import type { FirmwareLogger } from "./logger";
import type { DeckInfo, FirmwareDeviceClient } from "./types";

export interface DeckInfoReader {
    /** Read the deck info with the same bounded retry the updater always used. */
    read(): Promise<DeviceInfo | null>;
}

export interface DeckInfoReaderOptions {
    device: FirmwareDeviceClient;
    sleep: (ms: number) => Promise<void>;
    connectPollMs: number;
    log?: FirmwareLogger;
}

export function createDeckInfoReader(options: DeckInfoReaderOptions): DeckInfoReader {
    const log = options.log ?? silentFirmwareLogger;
    return {
        async read(): Promise<DeviceInfo | null> {
            for (let attempt = 0; attempt < 3; attempt++) {
                try {
                    return await options.device.getDeviceInfo();
                } catch (error) {
                    log.warn(`[firmware] could not read device info: ${String(error)}`);
                    if (attempt < 2) {
                        await options.sleep(options.connectPollMs);
                    }
                }
            }
            return null;
        },
    };
}

export function deckInfoOf(info: DeviceInfo): DeckInfo {
    return {
        installedVersion: info.firmwareVersion || null,
        board: info.board || null,
    };
}
