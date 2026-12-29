// ---------------------------------------------------------------------------
// The firmware session: one operation at a time, five entry points.
//
// The session owns the one FirmwareState, the deck lock, the operation cancel
// scope and event delivery. Four stages do the work behind it:
// ReleaseStage (check/reconcile/download), ImageStage (pick/load/validate),
// FlashSession (handoff/locate/write/retained retry) and ReturnStage (return
// poll/version verify). Adapters stay outside so tests use narrow fakes.
// ---------------------------------------------------------------------------

import { FirmwareErrorCodes, idleFirmwareState, isFirmwareActive } from "@shared/firmware";
import type {
    FirmwareCheckRequest,
    FirmwareErrorCode,
    FirmwareImageInfo,
    FirmwareState,
    FlashPhase,
    FlashProgressPayload,
} from "@shared/firmware";
import { firmwareStatusChange } from "@shared/firmwarePresentation";
import type { FirmwareStatusChange } from "@shared/firmwarePresentation";
import type { FirmwareFlasher } from "../flash/EsptoolFlasher";
import type { RomPortLocator } from "../flash/RomPortLocator";
import type { FirmwareReleaseSource } from "../ReleaseSource";
import { delay } from "../flash/delay";
import type { DeviceLock } from "../DeviceLock";
import { deviceBusyMessage } from "../DeviceLock";
import { createCancelScope } from "./CancelScope";
import { electronFirmwareLogger } from "./electronLogger";
import type { FirmwareLogger } from "./logger";
import { createDeckInfoReader } from "./DeckInfoReader";
import type { DeckInfoReader } from "./DeckInfoReader";
import { FirmwareFlashError, mapReleaseError } from "./errors";
import { FlashSession } from "./FlashSession";
import type { FlashRetryOutcome, FlashRunOutcome } from "./FlashSession";
import { ImageStage } from "./ImageStage";
import { ReleaseStage } from "./ReleaseStage";
import type { UpdateOutcome } from "./ReleaseStage";
import { ReturnStage } from "./ReturnStage";
import type {
    CancelScope,
    DeckInfo,
    FirmwareDeviceClient,
    FirmwareTransferClient,
    FirmwareUsbClient,
    FlashObserver,
    LoadedImage,
} from "./types";

export type { FirmwareDeviceClient, FirmwareTransferClient, FirmwareUsbClient } from "./types";

export type FirmwareStartRequest =
    { kind: "release" } | { kind: "local"; path?: string; confirmed?: boolean };

export interface FirmwareSession {
    /** Read the deck when connected, recover stale errors and return a deep copy. */
    state(): Promise<FirmwareState>;
    check(request?: FirmwareCheckRequest): Promise<FirmwareState>;
    start(request: { kind: "release" }): Promise<FirmwareState>;
    start(request: {
        kind: "local";
        path?: string;
        confirmed?: boolean;
    }): Promise<FirmwareState | null>;
    cancel(): Promise<FirmwareState>;
    retry(): Promise<FirmwareState>;
}

export interface FirmwareSessionOptions {
    usb: FirmwareUsbClient;
    device: FirmwareDeviceClient;
    flasher: FirmwareFlasher;
    locator: Pick<RomPortLocator, "fingerprintFor" | "find" | "waitFor">;
    releaseSource: FirmwareReleaseSource;
    /** Opens the native picker; returns an absolute path or `null`. */
    pickImage: () => Promise<string | null>;
    onState?: (state: FirmwareState) => void;
    onProgress?: (progress: FlashProgressPayload) => void;
    onTransition?: (change: FirmwareStatusChange) => void;
    /** How long the deck has to bring its HID interface back. */
    returnTimeoutMs?: number;
    connectPollMs?: number;
    /** How long to wait for the HID interface to disappear after the handoff. */
    hidDropTimeoutMs?: number;
    readFile?: (file: string) => Uint8Array;
    statFile?: (file: string) => {
        size: number;
        isFile: () => boolean;
        isSymbolicLink: () => boolean;
    };
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    /** Platform whose USB permission advice is shown; defaults to this process. */
    platform?: NodeJS.Platform;
    /** Shared deck ownership; an update needs an idle deck and takes the lock. */
    lock?: DeviceLock;
    /** Cancels a transfer the deck still holds before the bootloader handoff. */
    transfer?: Pick<FirmwareTransferClient, "cancelOpen">;
    /** Logger port; defaults to electron-log in production. */
    log?: FirmwareLogger;
}

/**
 * Flash errors that a readable deck clears. Actionable errors such as an old
 * firmware or a version mismatch stay until the user acts on them.
 */
const RECOVERABLE_ERRORS = new Set<FirmwareErrorCode>([
    FirmwareErrorCodes.NotConnected,
    FirmwareErrorCodes.Handoff,
    FirmwareErrorCodes.PortNotFound,
    FirmwareErrorCodes.PortPermission,
    FirmwareErrorCodes.PortBusy,
    FirmwareErrorCodes.Loader,
    FirmwareErrorCodes.Write,
    FirmwareErrorCodes.NoReturn,
    FirmwareErrorCodes.Cancelled,
]);

function cloneState(state: FirmwareState): FirmwareState {
    return {
        ...state,
        image: state.image === null ? null : { ...state.image },
        error: state.error === null ? null : { ...state.error },
        release: {
            ...state.release,
            latest: state.release.latest === null ? null : { ...state.release.latest },
            error: state.release.error === null ? null : { ...state.release.error },
        },
    };
}

interface ActiveOperation {
    cancel: CancelScope;
    abort: AbortController | null;
}

export class FirmwareSessionController implements FirmwareSession {
    private readonly usb: FirmwareUsbClient;
    private readonly lock: DeviceLock | undefined;
    private readonly onState: (state: FirmwareState) => void;
    private readonly onProgress: (progress: FlashProgressPayload) => void;
    private readonly onTransition: (change: FirmwareStatusChange) => void;
    private readonly release: ReleaseStage;
    private readonly image: ImageStage;
    private readonly flash: FlashSession;
    private readonly returns: ReturnStage;
    private readonly deckReader: DeckInfoReader;
    private readonly log: FirmwareLogger;

    private current: FirmwareState = idleFirmwareState();
    private notified: FirmwareState = idleFirmwareState();
    private operation: ActiveOperation | null = null;

    constructor(options: FirmwareSessionOptions) {
        const sleep = options.sleep ?? delay;
        const now = options.now ?? Date.now;
        const connectPollMs = options.connectPollMs ?? 250;
        const log = options.log ?? electronFirmwareLogger;
        this.log = log;
        this.usb = options.usb;
        this.lock = options.lock;
        this.onState = options.onState ?? (() => undefined);
        this.onProgress = options.onProgress ?? (() => undefined);
        this.onTransition = options.onTransition ?? (() => undefined);
        this.deckReader = createDeckInfoReader({
            device: options.device,
            sleep,
            connectPollMs,
            log,
        });
        this.image = new ImageStage({
            pickImage: options.pickImage,
            ...(options.readFile === undefined ? {} : { readFile: options.readFile }),
            ...(options.statFile === undefined ? {} : { statFile: options.statFile }),
            log,
        });
        this.release = new ReleaseStage({
            releaseSource: options.releaseSource,
            imageStage: this.image,
            log,
        });
        this.flash = new FlashSession({
            usb: options.usb,
            flasher: options.flasher,
            locator: options.locator,
            ...(options.transfer === undefined ? {} : { transfer: options.transfer }),
            hidDropTimeoutMs: options.hidDropTimeoutMs ?? 5000,
            ...(options.platform === undefined ? {} : { platform: options.platform }),
            sleep,
            now,
            log,
        });
        this.returns = new ReturnStage({
            usb: options.usb,
            deckReader: this.deckReader,
            returnTimeoutMs: options.returnTimeoutMs ?? 5000,
            connectPollMs,
            sleep,
            now,
        });
    }

    /**
     * Refresh the deck's firmware version and board when connected, recovering
     * stale connection/write errors and reconciling the pending release.
     */
    async state(): Promise<FirmwareState> {
        if (!this.usb.connected) {
            return this.snapshot();
        }
        const info = await this.deckReader.read();
        if (info !== null) {
            // A deck that is readable again clears a connection or write
            // failure. "Did not come back" still means the write succeeded, so
            // it goes to done; other recoverable errors return to idle. An
            // actionable error (old firmware, version mismatch) stays put.
            const error = this.current.error;
            const wasError = this.current.phase === "error" && error !== null;
            const recovered =
                wasError &&
                error !== null &&
                (error.retryable === true || RECOVERABLE_ERRORS.has(error.code));
            const wroteFirmware =
                recovered && error !== null && error.code === FirmwareErrorCodes.NoReturn;
            if (recovered) {
                this.flash.clearRetained();
            }
            this.current = {
                ...this.current,
                ...(wroteFirmware
                    ? { phase: "done" as const, error: null }
                    : recovered
                      ? { phase: "idle" as const, error: null }
                      : {}),
                installedVersion: info.firmwareVersion || null,
                board: info.board || null,
            };
            this.reconcileRelease();
        }
        return this.snapshot();
    }

    /**
     * Read the newest stable release for this deck. A launch check is silent on
     * failure; a manual check stores the failure for the Firmware section.
     */
    async check(request: FirmwareCheckRequest = {}): Promise<FirmwareState> {
        const silent = request.silent === true;
        if (isFirmwareActive(this.current)) {
            return this.snapshot();
        }
        if (!this.usb.connected) {
            this.release.clearPending();
            this.setReleaseStatus("no-deck");
            return this.snapshot();
        }

        const previous = this.current.release;
        this.setReleaseStatus("checking");
        const controller = new AbortController();
        const operation: ActiveOperation = { cancel: createCancelScope(), abort: controller };
        this.operation = operation;
        try {
            const outcome = await this.release.check({
                connected: this.usb.connected,
                silent,
                signal: controller.signal,
                previous,
                readDeckInfo: () => this.deckReader.read(),
                onDeck: (deck) => {
                    this.current = { ...this.current, ...deck };
                },
            });
            if (outcome.kind === "cancelled") {
                return this.snapshot();
            }
            if (outcome.kind === "no-deck") {
                this.setReleaseStatus("no-deck");
                return this.snapshot();
            }
            if (outcome.kind === "failed") {
                if (outcome.silent) {
                    this.current = { ...this.current, release: previous };
                    this.emitState();
                    return this.snapshot();
                }
                this.current = {
                    ...this.current,
                    release: {
                        status: "error",
                        latest: previous.latest,
                        error: outcome.error,
                    },
                };
                this.emitState();
                return this.snapshot();
            }
            this.current = { ...this.current, release: outcome.release };
            this.emitState();
            return this.snapshot();
        } finally {
            if (this.operation === operation) {
                this.operation = null;
            }
        }
    }

    async start(request: { kind: "release" }): Promise<FirmwareState>;
    async start(request: {
        kind: "local";
        path?: string;
        confirmed?: boolean;
    }): Promise<FirmwareState | null>;
    async start(request: FirmwareStartRequest): Promise<FirmwareState | null> {
        if (request.kind === "release") {
            return this.startReleaseUpdate();
        }
        if (request.confirmed !== true) {
            return this.selectLocal(request.path);
        }
        return this.startLocalFlash(request);
    }

    /**
     * Cancel a check, a download or a local selection before the handoff, or
     * stop the handoff itself before the write starts. A cancel that arrives
     * after the deck was handed to its bootloader asks for a replug, because
     * the app can no longer return the deck to its app firmware.
     */
    async cancel(): Promise<FirmwareState> {
        if (this.current.phase === "writing" || this.current.phase === "returning") {
            return this.snapshot();
        }
        this.flash.clearRetained();
        const checking = this.current.release.status === "checking";
        const downloading = this.current.phase === "downloading";
        if (checking || downloading) {
            this.operation?.abort?.abort();
            this.current = {
                ...this.current,
                ...(downloading ? { phase: "idle" as const } : {}),
                ...(checking
                    ? {
                          release: {
                              ...this.current.release,
                              status: this.release.hasPending()
                                  ? ("available" as const)
                                  : ("idle" as const),
                              error: null,
                          },
                      }
                    : {}),
            };
            this.emitState();
            return this.snapshot();
        }
        if (this.current.phase === "handoff" || this.current.phase === "locating") {
            this.operation?.cancel.cancel();
            return this.snapshot();
        }
        this.operation?.cancel.cancel();
        return this.resetToIdle();
    }

    /**
     * Write the image again on the bootloader port kept from a failed write.
     * The deck is already in its bootloader, so this sends no second handoff,
     * but the retained port must still carry the deck's recorded identity.
     */
    async retry(): Promise<FirmwareState> {
        if (isFirmwareActive(this.current)) {
            return this.snapshot();
        }
        if (!this.flash.hasRetained()) {
            return this.snapshot();
        }
        if (!this.acquireDeck()) {
            return this.busyState();
        }
        try {
            const operation = this.beginOperation();
            const outcome = await this.flash.retry({
                cancel: operation.cancel,
                observer: this.flashObserver(),
            });
            if (outcome.kind === "no-retained" || outcome.kind === "cancelled") {
                return this.snapshot();
            }
            if (outcome.kind === "error") {
                return this.setError(
                    outcome.error.code,
                    outcome.error.message,
                    outcome.error.retryable ?? false,
                );
            }
            return await this.applyReturn(outcome.expectedVersion);
        } finally {
            this.operation = null;
            this.lock?.endUpdate();
        }
    }

    private async startReleaseUpdate(): Promise<FirmwareState> {
        if (isFirmwareActive(this.current)) {
            return this.snapshot();
        }
        if (!this.acquireDeck()) {
            return this.busyState();
        }
        try {
            return await this.performUpdate();
        } finally {
            this.operation = null;
            this.lock?.endUpdate();
        }
    }

    private async performUpdate(): Promise<FirmwareState> {
        const operation = this.beginOperation();
        this.flash.clearRetained();
        const controller = new AbortController();
        operation.abort = controller;
        let outcome: UpdateOutcome;
        try {
            outcome = await this.release.prepareUpdate({
                releaseStatus: this.current.release.status,
                connected: this.usb.connected,
                signal: controller.signal,
                readDeckInfo: () => this.deckReader.read(),
                isCancelled: () => operation.cancel.cancelled,
                onDeck: (deck) => {
                    this.current = { ...this.current, ...deck };
                },
                onDownloading: () => this.enter("downloading", 0, { error: null }),
            });
        } catch (error) {
            return this.handleUnexpectedFlashError(error, false);
        }
        if (outcome.kind === "error") {
            return this.setError(
                outcome.error.code,
                outcome.error.message,
                outcome.error.retryable ?? false,
            );
        }
        if (outcome.kind === "deck-changed") {
            this.setReleaseStatus(outcome.status);
            return this.snapshot();
        }
        if (outcome.kind === "cancelled-before-download") {
            return this.finishCancelled(false);
        }
        if (outcome.kind === "cancelled-download") {
            this.current = { ...this.current, phase: "idle" };
            this.emitState();
            return this.snapshot();
        }
        return this.runFlash(outcome.image, outcome.expectedVersion, false);
    }

    /** Pick (or validate) a local image without flashing. */
    private async selectLocal(filePath?: string): Promise<FirmwareState | null> {
        this.assertIdle();
        this.flash.clearRetained();
        const selected = filePath ?? (await this.image.pick());
        if (selected === null) {
            return null;
        }
        const image = this.image.loadLocal(selected);
        this.current = {
            ...this.current,
            phase: "ready",
            image: image.info,
            error: null,
        };
        this.emitState();
        return this.snapshot();
    }

    /** Start the confirmed local write. */
    private async startLocalFlash(request: { path?: string }): Promise<FirmwareState> {
        this.assertIdle();
        if (!this.acquireDeck()) {
            return this.busyState();
        }
        try {
            this.beginOperation();
            this.flash.clearRetained();
            const selected = request.path ?? this.current.image?.path;
            if (selected === undefined) {
                return this.setError(
                    FirmwareErrorCodes.NoImage,
                    "Choose a firmware image before flashing.",
                );
            }
            const image = this.image.loadLocal(selected);
            this.current = { ...this.current, image: image.info, error: null };
            return await this.runFlash(image, undefined, true);
        } finally {
            this.operation = null;
            this.lock?.endUpdate();
        }
    }

    private async runFlash(
        image: LoadedImage,
        expectedVersion: string | undefined,
        local: boolean,
    ): Promise<FirmwareState> {
        const operation = this.operation;
        if (operation === null) {
            throw new Error("A firmware flash started without an operation scope");
        }
        let outcome: FlashRunOutcome;
        try {
            outcome = await this.flash.run({
                image,
                ...(expectedVersion === undefined ? {} : { expectedVersion }),
                cancel: operation.cancel,
                observer: this.flashObserver(),
            });
        } catch (error) {
            return this.handleUnexpectedFlashError(error, local);
        }
        try {
            if (outcome.kind === "written") {
                return await this.applyReturn(outcome.expectedVersion);
            }
            if (outcome.kind === "cancelled") {
                return this.finishCancelled(outcome.handedOff);
            }
            return this.setError(
                outcome.error.code,
                outcome.error.message,
                outcome.error.retryable ?? false,
            );
        } catch (error) {
            return this.handleUnexpectedFlashError(error, local);
        }
    }

    private async handleUnexpectedFlashError(
        error: unknown,
        local: boolean,
    ): Promise<FirmwareState> {
        if (local) {
            this.log.error(`[firmware] local flash failed: ${String(error)}`);
            return this.setError(
                FirmwareErrorCodes.Failed,
                "The flash could not be prepared. Try again.",
            );
        }
        this.log.error(`[firmware] update failed: ${String(error)}`);
        if (error instanceof FirmwareFlashError) {
            return this.setError(error.code, error.message);
        }
        const failure = mapReleaseError(error);
        return this.setError(failure.code, failure.message);
    }

    private async applyReturn(expectedVersion: string | undefined): Promise<FirmwareState> {
        this.enter("returning", 100);
        const outcome = await this.returns.run(
            expectedVersion === undefined ? {} : { expectedVersion },
        );
        if (outcome.kind === "error") {
            if (outcome.deck !== undefined) {
                this.current = {
                    ...this.current,
                    installedVersion: outcome.deck.installedVersion,
                    board: outcome.deck.board || this.current.board,
                };
                this.reconcileRelease();
            }
            return this.setError(outcome.error.code, outcome.error.message);
        }
        if (outcome.expectedMatched) {
            this.release.clearPending();
            this.enter("done", 100, {
                installedVersion: outcome.installedVersion,
                board: outcome.board || this.current.board,
                error: null,
                release: {
                    ...this.current.release,
                    status: "up-to-date",
                    error: null,
                },
            });
            return this.snapshot();
        }
        const installedVersion = outcome.installedVersion || this.current.installedVersion;
        const board = outcome.board || this.current.board;
        this.current = { ...this.current, installedVersion, board };
        this.reconcileRelease();
        this.enter("done", 100, { installedVersion, board, error: null });
        return this.snapshot();
    }

    private async finishCancelled(handedOff: boolean): Promise<FirmwareState> {
        this.flash.clearRetained();
        if (handedOff) {
            return this.setError(
                FirmwareErrorCodes.Cancelled,
                "Update cancelled. The deck is in bootloader mode; unplug it and plug it back in to restart it.",
            );
        }
        return this.resetToIdle();
    }

    private resetToIdle(): FirmwareState {
        this.current = {
            ...this.current,
            phase: "idle",
            image: null,
            error: null,
        };
        this.emitState();
        return this.snapshot();
    }

    private flashObserver(): FlashObserver {
        return {
            enter: (phase, percent = 0) => {
                this.enter(phase, percent, phase === "writing" ? { error: null } : {});
            },
            progress: (percent, writtenBytes, totalBytes) =>
                this.emitProgress(percent, writtenBytes, totalBytes),
        };
    }

    private beginOperation(): ActiveOperation {
        const operation: ActiveOperation = { cancel: createCancelScope(), abort: null };
        this.operation = operation;
        return operation;
    }

    private reconcileRelease(): void {
        const release = this.release.reconcile(
            {
                board: this.current.board,
                installedVersion: this.current.installedVersion,
            },
            this.current.release,
        );
        this.current = { ...this.current, release };
    }

    private setReleaseStatus(status: FirmwareState["release"]["status"]): void {
        this.current = {
            ...this.current,
            release: { ...this.current.release, status, error: null },
        };
        this.emitState();
    }

    private assertIdle(): void {
        if (isFirmwareActive(this.current)) {
            throw new FirmwareFlashError(
                "A firmware operation is already running. Wait for it to finish.",
                FirmwareErrorCodes.Busy,
            );
        }
    }

    /** Take the deck for an update; false when a sync, transfer or update owns it. */
    private acquireDeck(): boolean {
        return this.lock === undefined || this.lock.beginUpdate();
    }

    /** One sentence and a next step for a refused update. */
    private busyState(): Promise<FirmwareState> {
        const holder = this.lock?.current() ?? "update";
        return this.setError(FirmwareErrorCodes.Busy, deviceBusyMessage(holder));
    }

    private async setError(
        code: FirmwareErrorCode,
        message: string,
        retryable = false,
    ): Promise<FirmwareState> {
        this.current = {
            ...this.current,
            phase: "error",
            error: { code, message, ...(retryable ? { retryable: true } : {}) },
        };
        this.emitState();
        // A flash can leave the app disconnected (failed handoff, no return).
        // Keep the scan alive so the deck is noticed whenever it reappears.
        // A connected deck has nothing to scan for.
        if (!this.usb.connected) {
            this.usb.resumeScanning();
        }
        return this.snapshot();
    }

    private emitState(): void {
        const next = this.snapshot();
        this.onTransition(firmwareStatusChange(this.notified, next));
        this.notified = cloneState(next);
        this.onState(next);
    }

    private enter(phase: FlashPhase, percent = 0, patch: Partial<FirmwareState> = {}): void {
        this.current = { ...this.current, ...patch, phase };
        this.emitState();
        this.emitProgress(percent);
    }

    private emitProgress(percent: number, writtenBytes?: number, totalBytes?: number): void {
        this.onProgress({
            percent,
            ...(writtenBytes === undefined ? {} : { writtenBytes }),
            ...(totalBytes === undefined ? {} : { totalBytes }),
        });
    }

    private snapshot(): FirmwareState {
        return cloneState(this.current);
    }
}

export { FirmwareFlashError } from "./errors";
export type { FirmwareImageInfo, DeckInfo, FlashRetryOutcome };
