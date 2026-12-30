/** Narrow logger port for firmware stages; no Electron import. */
export interface FirmwareLogger {
    info(message: string): void;
    warn(message: string): void;
    error(message: string): void;
}

export const silentFirmwareLogger: FirmwareLogger = {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
};
