// ---------------------------------------------------------------------------
// Release check, eligibility policy, reconciliation and download preparation.
// Owns the one eligible pending release; no USB, flasher or return handling.
// ---------------------------------------------------------------------------

import { FirmwareErrorCodes } from "@shared/firmware";
import type { FirmwareErrorInfo, FirmwareReleaseState, FirmwareState } from "@shared/firmware";
import type { DeviceInfo } from "@shared/ipc";
import { evaluateRelease } from "@shared/firmwareRelease";
import type {
    FirmwareBoardEntry,
    FirmwareManifest,
    ReleaseEligibilityStatus,
} from "@shared/firmwareRelease";
import { isAbortError } from "../ReleaseSource";
import type { FirmwareReleaseSource } from "../ReleaseSource";
import { deckInfoOf } from "./DeckInfoReader";
import { mapReleaseError } from "./errors";
import { silentFirmwareLogger } from "./logger";
import type { FirmwareLogger } from "./logger";
import type { ImageStage } from "./ImageStage";
import type { DeckInfo, LoadedImage } from "./types";

interface PendingRelease {
    manifest: FirmwareManifest;
    entry: FirmwareBoardEntry;
}

export type ReleaseCheckOutcome =
    | { kind: "cancelled" }
    | { kind: "no-deck" }
    | { kind: "checked"; release: FirmwareReleaseState }
    | { kind: "failed"; error: FirmwareErrorInfo; silent: boolean };

export interface ReleaseCheckInput {
    connected: boolean;
    silent: boolean;
    signal: AbortSignal;
    previous: FirmwareReleaseState;
    readDeckInfo: () => Promise<DeviceInfo | null>;
    onDeck: (deck: DeckInfo) => void;
}

export type UpdateOutcome =
    | { kind: "error"; error: FirmwareErrorInfo }
    | { kind: "deck-changed"; status: ReleaseEligibilityStatus }
    | { kind: "cancelled-before-download" }
    | { kind: "cancelled-download" }
    | { kind: "ready"; image: LoadedImage; expectedVersion: string };

export interface PrepareUpdateInput {
    releaseStatus: FirmwareState["release"]["status"];
    connected: boolean;
    signal: AbortSignal;
    readDeckInfo: () => Promise<DeviceInfo | null>;
    isCancelled: () => boolean;
    onDeck: (deck: DeckInfo) => void;
    onDownloading: () => void;
}

export interface ReleaseStageOptions {
    releaseSource: FirmwareReleaseSource;
    imageStage: Pick<ImageStage, "loadStaged">;
    log?: FirmwareLogger;
}

export class ReleaseStage {
    private readonly releaseSource: FirmwareReleaseSource;
    private readonly imageStage: Pick<ImageStage, "loadStaged">;
    private readonly log: FirmwareLogger;
    /** The release a successful check made available to flash. */
    private pending: PendingRelease | null = null;

    constructor(options: ReleaseStageOptions) {
        this.releaseSource = options.releaseSource;
        this.imageStage = options.imageStage;
        this.log = options.log ?? silentFirmwareLogger;
    }

    hasPending(): boolean {
        return this.pending !== null;
    }

    clearPending(): void {
        this.pending = null;
    }

    async check(input: ReleaseCheckInput): Promise<ReleaseCheckOutcome> {
        if (!input.connected) {
            this.pending = null;
            return { kind: "no-deck" };
        }
        try {
            const info = await input.readDeckInfo();
            if (input.signal.aborted) {
                return { kind: "cancelled" };
            }
            if (info === null) {
                this.pending = null;
                return { kind: "no-deck" };
            }
            input.onDeck(deckInfoOf(info));

            const { manifest, publishedAt } = await this.releaseSource.latest(input.signal);
            const evaluation = evaluateRelease(manifest, info.board, info.firmwareVersion);
            this.pending =
                evaluation.status === "available" && evaluation.entry !== null
                    ? { manifest, entry: evaluation.entry }
                    : null;
            return {
                kind: "checked",
                release: {
                    status: evaluation.status,
                    latest: {
                        version: evaluation.latestVersion,
                        notesUrl: manifest.releaseUrl,
                        publishedAt,
                    },
                    error: null,
                },
            };
        } catch (error) {
            if (isAbortError(error)) {
                return { kind: "cancelled" };
            }
            this.log.warn(`[firmware] update check failed: ${String(error)}`);
            if (input.silent) {
                // A launch check leaves the last known release alone, including
                // a previous "update available" hint and its pending release.
                return { kind: "failed", error: mapReleaseError(error), silent: true };
            }
            this.pending = null;
            return { kind: "failed", error: mapReleaseError(error), silent: false };
        }
    }

    async prepareUpdate(input: PrepareUpdateInput): Promise<UpdateOutcome> {
        const pending = this.pending;
        if (pending === null || input.releaseStatus !== "available") {
            return {
                kind: "error",
                error: {
                    code: FirmwareErrorCodes.NoUpdate,
                    message: "There is no update available. Check for updates, then try again.",
                },
            };
        }
        if (!input.connected) {
            return {
                kind: "error",
                error: {
                    code: FirmwareErrorCodes.NotConnected,
                    message: "Connect the deck, then try again.",
                },
            };
        }

        const info = await input.readDeckInfo();
        if (input.isCancelled()) {
            return { kind: "cancelled-before-download" };
        }
        if (info === null) {
            return {
                kind: "error",
                error: {
                    code: FirmwareErrorCodes.NotConnected,
                    message: "The app could not read the deck. Replug it and try again.",
                },
            };
        }
        input.onDeck(deckInfoOf(info));
        const evaluation = evaluateRelease(pending.manifest, info.board, info.firmwareVersion);
        if (evaluation.status !== "available") {
            this.pending = null;
            return { kind: "deck-changed", status: evaluation.status };
        }

        input.onDownloading();
        let staged: string | null = null;
        try {
            staged = await this.releaseSource.download(pending.entry, input.signal);
            const image = this.imageStage.loadStaged(staged, pending.entry);
            return { kind: "ready", image, expectedVersion: pending.manifest.version };
        } catch (error) {
            if (isAbortError(error)) {
                return { kind: "cancelled-download" };
            }
            this.log.error(`[firmware] update failed: ${String(error)}`);
            return { kind: "error", error: mapReleaseError(error) };
        } finally {
            if (staged !== null) {
                try {
                    this.releaseSource.remove(staged);
                } catch (error) {
                    this.log.warn(
                        `[firmware] could not remove the staged update: ${String(error)}`,
                    );
                }
            }
        }
    }

    /** Keep the release verdict in step with a version read outside a check. */
    reconcile(deck: DeckInfo, release: FirmwareReleaseState): FirmwareReleaseState {
        const pending = this.pending;
        if (pending === null) {
            return release;
        }
        const evaluation = evaluateRelease(pending.manifest, deck.board, deck.installedVersion);
        if (evaluation.status !== "available") {
            this.pending = null;
        }
        return { ...release, status: evaluation.status, error: null };
    }
}
