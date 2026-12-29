// ---------------------------------------------------------------------------
// One firmware presentation for the renderer and the main-process quit guard.
//
// Status, blocked reasons, confirmation copy, progress copy and the native quit
// dialog text live here so Settings, Device → Firmware, the Device header, the
// firmware store and the quit guard cannot drift apart. No Vue, Pinia or
// Electron imports.
// ---------------------------------------------------------------------------

import { boardLabel } from "./boardLabel";
import { FLASH_STAGE_COPY, isFirmwareActive, isFirmwareBusy } from "./firmware";
import type {
    FirmwareImageInfo,
    FirmwareReleaseState,
    FirmwareState,
    FlashPhase,
    FlashProgressPayload,
} from "./firmware";

export interface FirmwarePresentationInput {
    state: FirmwareState;
    progress: FlashProgressPayload | null;
    connected: boolean;
    syncing: boolean;
    transferring: boolean;
    picking: boolean;
    starting: boolean;
}

export interface FirmwareStatusContext {
    starting?: boolean;
    connected?: boolean;
    syncing?: boolean;
    transferring?: boolean;
}

export interface FirmwareStatusBlockedCopy {
    update?: string;
    localFlash?: string;
    busyToast?: string;
    deckWrite: string;
    sync: string;
}

export interface FirmwareStatus {
    busy: boolean;
    active: boolean;
    installing: boolean;
    checking: boolean;
    updateAvailable: boolean;
    canRetry: boolean;
    canCancel: boolean;
    stageLabel: string;
    blocked: FirmwareStatusBlockedCopy;
}

export interface FirmwareStatusChange {
    previous: FirmwareStatus;
    next: FirmwareStatus;
    /** True on the transition into a flash that owns the deck. */
    armsQuitGuard: boolean;
    /** True while a flash owns the deck; quitting then needs confirmation. */
    blocksQuit: boolean;
}

/** The one status projection shared by Settings, the renderer and the quit guard. */
export function firmwareStatus(
    state: FirmwareState,
    context: FirmwareStatusContext = {},
): FirmwareStatus {
    const busy = isFirmwareBusy(state.phase);
    const active = isFirmwareActive(state);
    const installing = (context.starting ?? false) || state.phase === "downloading" || busy;
    const checking = state.release.status === "checking";
    const updateAvailable = state.release.status === "available";
    const stageLabel = checking
        ? "Checking for the latest release…"
        : state.phase in FLASH_STAGE_COPY
          ? FLASH_STAGE_COPY[state.phase as FlashPhase]
          : "";
    const connected = context.connected ?? true;
    const syncing = context.syncing ?? false;
    const transferring = context.transferring ?? false;
    return {
        busy,
        active,
        installing,
        checking,
        updateAvailable,
        canRetry: state.error?.retryable === true,
        canCancel:
            state.release.status === "checking" ||
            state.phase === "downloading" ||
            state.phase === "handoff" ||
            state.phase === "locating",
        stageLabel,
        blocked: {
            update: firmwareUpdateBlockedReason({
                installing,
                connected,
                syncing,
                transferring,
            }),
            localFlash: localFlashBlockedReason({
                active,
                installing,
                checking,
                connected,
                syncing,
                transferring,
            }),
            busyToast: firmwareBusyToast({ syncing, transferring }),
            deckWrite: FIRMWARE_DECK_WRITE_BLOCKED,
            sync: FIRMWARE_SYNC_BLOCKED_HINT,
        },
    };
}

/**
 * Classify one published state transition. The quit guard follows this seam:
 * entering the deck-owning busy status arms it once per flash, and busy status
 * blocks quitting until the transition leaves busy.
 */
export function firmwareStatusChange(
    previousState: FirmwareState,
    nextState: FirmwareState,
): FirmwareStatusChange {
    const previous = firmwareStatus(previousState);
    const next = firmwareStatus(nextState);
    return {
        previous,
        next,
        armsQuitGuard: !previous.busy && next.busy,
        blocksQuit: next.busy,
    };
}

export interface FirmwareConfirmation {
    title: string;
    message: string;
    confirmLabel: string;
    cancelLabel?: string;
    danger: boolean;
}

export interface FirmwareUpdateView {
    available: boolean;
    canCheck: boolean;
    checkLoading: boolean;
    checkLabel: string;
    showCancel: boolean;
    cancelLabel: string;
    blockedReason?: string;
    actionNote: string;
    buttonLabel: string | null;
    buttonDisabled: boolean;
    buttonLoading: boolean;
    confirmation: FirmwareConfirmation | null;
}

export interface FirmwareLocalFlashView {
    imageLabel: string;
    blockedReason?: string;
    canChoose: boolean;
    loading: boolean;
}

export interface FirmwareProgressView {
    visible: boolean;
    percent: number;
    showPercent: boolean;
    showBar: boolean;
    barLabel: string;
    stageKind: "done" | "error" | "busy";
    stageText: string;
    note: string | null;
    canCancel: boolean;
    cancelLabel: string;
    canRetry: boolean;
    retryLabel: string;
    retryLoading: boolean;
    retryDisabled: boolean;
}

export interface FirmwarePresentation {
    busy: boolean;
    active: boolean;
    installing: boolean;
    checking: boolean;
    updateAvailable: boolean;
    canRetry: boolean;
    canCancel: boolean;
    stageLabel: string;
    progressPercent: number;
    deck: {
        badgeLabel: string;
        badgeTone: "info" | "success" | "warning";
        connectionHint: string | null;
        installedVersion: string;
        modelLabel: string;
    };
    release: {
        status: FirmwareReleaseState["status"];
        badgeLabel: string;
        badgeTone: "error" | "info";
        message: string;
        latestVersion: string | null;
        notesUrl: string | null;
        publishedAtLabel: string;
    };
    update: FirmwareUpdateView;
    localFlash: FirmwareLocalFlashView;
    progress: FirmwareProgressView;
}

export const FIRMWARE_UPDATE_RUNNING_NOTE = "An update is running. Do not unplug the deck.";
export const FIRMWARE_DECK_WRITE_BLOCKED = "Wait for the firmware update to finish";
export const FIRMWARE_SYNC_BLOCKED_HINT = "Wait for the firmware update to finish before syncing";

const CONNECT_TO_UPDATE = "Connect the deck to update its firmware.";
const WAIT_FOR_SYNC = "Wait for the sync to finish before updating the firmware.";
const WAIT_FOR_TRANSFER = "Wait for the file transfer to finish before updating the firmware.";

export function formatFirmwareSize(bytes: number): string {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function formatFirmwareReleaseDate(value: string | null): string {
    if (value === null) {
        return "";
    }
    const date = new Date(value);
    return Number.isNaN(date.getTime())
        ? ""
        : date.toLocaleDateString(undefined, {
              year: "numeric",
              month: "short",
              day: "numeric",
          });
}

export interface FirmwareBlockContext {
    installing: boolean;
    connected: boolean;
    syncing: boolean;
    transferring: boolean;
}

function actionBlockedReason(
    input: FirmwareBlockContext,
    runningReason: string | undefined,
): string | undefined {
    if (runningReason !== undefined) {
        return runningReason;
    }
    if (!input.connected) {
        return CONNECT_TO_UPDATE;
    }
    if (input.syncing) {
        return WAIT_FOR_SYNC;
    }
    if (input.transferring) {
        return WAIT_FOR_TRANSFER;
    }
    return undefined;
}

/** Why a release update cannot start right now, besides release state. */
export function firmwareUpdateBlockedReason(input: FirmwareBlockContext): string | undefined {
    return actionBlockedReason(input, input.installing ? FIRMWARE_UPDATE_RUNNING_NOTE : undefined);
}

function localFlashBlockedReason(
    input: FirmwareBlockContext & { active: boolean; checking: boolean },
): string | undefined {
    const running = input.active
        ? input.installing
            ? FIRMWARE_UPDATE_RUNNING_NOTE
            : "Checking for the latest release…"
        : undefined;
    return actionBlockedReason(input, running);
}

/** Presence reason for firmwareStore's refuseWhileDeckBusy toasts. */
export function firmwareBusyToast(
    input: Pick<FirmwarePresentationInput, "syncing" | "transferring">,
): string | undefined {
    if (input.syncing) {
        return WAIT_FOR_SYNC;
    }
    if (input.transferring) {
        return WAIT_FOR_TRANSFER;
    }
    return undefined;
}

function releaseMessage(
    release: FirmwareReleaseState,
    connected: boolean,
    installing: boolean,
): string {
    if (installing) {
        return "Firmware update in progress.";
    }
    switch (release.status) {
        case "checking":
            return "Checking for the latest release…";
        case "no-deck":
            return connected
                ? "Check for updates to see if a newer release is available."
                : "Connect the deck to check for updates.";
        case "available":
            return `Version ${release.latest?.version ?? "of the firmware"} is available.`;
        case "up-to-date":
            return "The deck is up to date.";
        case "newer-installed":
            return "The deck's firmware version is newer than the latest release.";
        case "no-board":
            return "The app could not read this deck's model, so no update is offered.";
        case "no-firmware":
            return "No firmware release is available for this deck.";
        case "incompatible":
            return "The latest firmware release is not available for this deck.";
        case "unknown":
            return "The deck's firmware version could not be read, so no update is offered.";
        case "error":
            return release.error?.message ?? "The update check failed. Try again.";
        default:
            return "Check for the latest stable release.";
    }
}

export function updateFirmwareConfirmation(version: string): FirmwareConfirmation {
    return {
        title: `Update to firmware ${version}?`,
        message:
            `This downloads firmware ${version} and writes it to the deck. ` +
            "Profiles, pages, icons and the active page stay on the deck. " +
            "Do not unplug the deck while the update runs.",
        confirmLabel: "Update firmware",
        danger: true,
    };
}

export function localFlashConfirmation(image: FirmwareImageInfo): FirmwareConfirmation {
    return {
        title: "Flash local firmware?",
        message:
            `This writes ${image.name} (${formatFirmwareSize(image.size)}) to the deck. ` +
            "Profiles, pages, icons and the active page stay on the deck. " +
            "Do not unplug the deck while it is writing.",
        confirmLabel: "Flash firmware",
        danger: true,
    };
}

export function presentFirmware(input: FirmwarePresentationInput): FirmwarePresentation {
    const state = input.state;
    const status = firmwareStatus(state, {
        starting: input.starting,
        connected: input.connected,
        syncing: input.syncing,
        transferring: input.transferring,
    });
    const { busy, active, installing, checking, updateAvailable, canRetry, canCancel, stageLabel } =
        status;
    const percent = input.progress?.percent ?? 0;
    const latest = state.release.latest;
    const updateBlocked = status.blocked.update;
    const flashBlocked = status.blocked.localFlash;
    const progressVisible =
        busy || state.phase === "downloading" || state.phase === "done" || state.error !== null;
    const stageKind: "done" | "error" | "busy" =
        state.phase === "done" ? "done" : state.error !== null ? "error" : "busy";
    const stageText =
        state.phase === "done"
            ? `Firmware written. The deck is on ${state.installedVersion || "the new version"}.`
            : state.error !== null
              ? state.error.message
              : stageLabel;

    return {
        busy,
        active,
        installing,
        checking,
        updateAvailable,
        canRetry,
        canCancel,
        stageLabel,
        progressPercent: percent,
        deck: {
            badgeLabel: installing ? "Updating" : input.connected ? "Connected" : "Not connected",
            badgeTone: installing ? "info" : input.connected ? "success" : "warning",
            connectionHint:
                !input.connected && !installing
                    ? "Connect the deck to read its firmware version."
                    : null,
            installedVersion: state.installedVersion || "—",
            modelLabel: boardLabel(state.board),
        },
        release: {
            status: state.release.status,
            badgeLabel: latest ? `Latest ${latest.version}` : "Latest release",
            badgeTone: state.release.status === "error" ? "error" : "info",
            message: releaseMessage(state.release, input.connected, installing),
            latestVersion: latest?.version ?? null,
            notesUrl: latest?.notesUrl ?? null,
            publishedAtLabel: formatFirmwareReleaseDate(latest?.publishedAt ?? null),
        },
        update: {
            available: updateAvailable,
            canCheck: !active,
            checkLoading: checking,
            checkLabel: "Check for updates",
            showCancel: checking,
            cancelLabel: "Cancel",
            ...(updateBlocked === undefined ? {} : { blockedReason: updateBlocked }),
            actionNote: updateAvailable
                ? (updateBlocked ?? `Firmware ${latest?.version ?? ""} is ready to flash.`)
                : "Check again to look for a newer release.",
            buttonLabel: updateAvailable ? `Update to ${latest?.version ?? ""}` : null,
            buttonDisabled: updateBlocked !== undefined || active,
            buttonLoading: input.starting,
            confirmation:
                updateAvailable && latest ? updateFirmwareConfirmation(latest.version) : null,
        },
        localFlash: {
            imageLabel:
                state.image === null
                    ? "No image selected"
                    : `${state.image.name} (${formatFirmwareSize(state.image.size)})`,
            ...(flashBlocked === undefined ? {} : { blockedReason: flashBlocked }),
            canChoose: flashBlocked === undefined,
            loading: input.picking || input.starting,
        },
        progress: {
            visible: progressVisible,
            percent,
            showPercent: state.phase === "writing",
            showBar: state.phase === "writing",
            barLabel: "Firmware write progress",
            stageKind,
            stageText,
            note: installing ? FIRMWARE_UPDATE_RUNNING_NOTE : null,
            canCancel,
            cancelLabel: "Cancel",
            canRetry,
            retryLabel: "Retry",
            retryLoading: input.starting,
            retryDisabled: active,
        },
    };
}

export interface QuitFlashDialogCopy {
    title: string;
    message: string;
    detail: string;
    keepLabel: string;
    quitLabel: string;
}

/** Native quit-guard dialog while a flash is writing. Wording stays unchanged. */
export function quitDuringFlashDialog(): QuitFlashDialogCopy {
    return {
        title: "Firmware flash in progress",
        message: "A firmware flash is running right now.",
        detail: "Quitting now can leave the deck without a working firmware. Keep the app open until the flash finishes.",
        keepLabel: "Keep flashing",
        quitLabel: "Quit anyway",
    };
}
