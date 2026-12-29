import type { DeviceResponse, HidDescriptorLike, HostCommand } from "@shared/protocol";
import type { DeviceInfo } from "@shared/ipc";
import type { FirmwareImageInfo } from "@shared/firmware";

/** A validated app image ready to flash. */
export interface LoadedImage {
    info: FirmwareImageInfo;
    bytes: Uint8Array;
}

/** The two deck fields firmware cares about. */
export interface DeckInfo {
    installedVersion: string | null;
    board: string | null;
}

export interface FirmwareUsbClient {
    readonly connected: boolean;
    hidFingerprint(): HidDescriptorLike | null;
    /** True while the app HID interface is still enumerated; null when unknown. */
    hidPresent(): Promise<boolean | null>;
    command(
        opcode: HostCommand,
        payload?: Uint8Array,
        expect?: DeviceResponse,
    ): Promise<Uint8Array>;
    disconnect(): Promise<void>;
    connect(): Promise<void>;
    /** Restart the background scan after an operation left the app disconnected. */
    resumeScanning(): void;
}

/** Narrow view of `DeviceService`. */
export interface FirmwareDeviceClient {
    getDeviceInfo(): Promise<DeviceInfo>;
}

/** The transfer surface a handoff needs. */
export interface FirmwareTransferClient {
    /** Cancel an open transfer and wait for it to stop, if one is running. */
    cancelOpen(): Promise<void>;
}

export type FlashObserverPhase = "handoff" | "locating" | "writing";

/** Stage observer that the session turns into state and progress events. */
export interface FlashObserver {
    enter(phase: FlashObserverPhase, percent?: number): void;
    progress(percent: number, writtenBytes?: number, totalBytes?: number): void;
}

/** Cancellation for the stages of one active operation. */
export interface CancelScope {
    readonly cancelled: boolean;
    cancel(): void;
    /** Resolves once the operation is cancelled; resolves at once if already cancelled. */
    waitForCancel(): Promise<void>;
}

export interface StageClock {
    sleep: (ms: number) => Promise<void>;
    now: () => number;
}
