import log from "electron-log/main";
import type { FirmwareLogger } from "./logger";

/** Production logger adapter; injected by the session, never imported by stages. */
export const electronFirmwareLogger: FirmwareLogger = {
    info: (message) => log.info(message),
    warn: (message) => log.warn(message),
    error: (message) => log.error(message),
};
