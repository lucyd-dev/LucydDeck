// ---------------------------------------------------------------------------
// One delete/remove flow with reference notes.
//
// The flow scans references when the target has them, builds the dialog model,
// lets a presenter show it, calls the caller's delete, and turns the result
// into toast + aftermath/refresh rules. It is framework-free: stores inject
// scan, dialog, toast and IPC ports. All user-facing copy lives in
// `references.ts`.
// ---------------------------------------------------------------------------

import type { DeleteResult } from "@shared/delete";
import type { InventoryRow } from "@shared/inventory";
import type { IpcResponse, ReferenceQuery, ReferenceScanResult } from "@shared/ipc";
import { normalizePageName, pageLabel } from "@shared/pages";
import {
    deleteConfirmation,
    deleteCopy,
    deleteOutcome,
    deviceFileDeleteConfirmation,
    deviceFileDeletedMessage,
    pluginDeleteConfirmation,
    pluginDeletedMessage,
    pluginDeleteTitle,
    profileDeleteConfirmation,
    referenceNotes,
} from "./references";

export type DeleteTarget =
    | { kind: "page"; profile: string; id: string; name?: string }
    | { kind: "icon"; name: string }
    | { kind: "profile"; name: string }
    | { kind: "plugin"; handle: string; name: string }
    | { kind: "device-file"; row: InventoryRow };

export type DeleteToastLevel = "info" | "success" | "warning" | "error";

export interface DeleteContext {
    connected: boolean;
    activeProfile: string;
}

export interface DeleteDialogModel {
    kind: DeleteTarget["kind"];
    title: string;
    /** Base sentence, before reference notes. */
    message: string;
    notes: readonly string[];
    confirmLabel: string;
    cancelLabel?: string;
    danger: boolean;
}

export type DeleteExecution =
    | { kind: "two-sided"; response: IpcResponse<DeleteResult> }
    | { kind: "plugin"; ok: true }
    | { kind: "plugin"; ok: false; error: string }
    | { kind: "device-file"; ok: true }
    | { kind: "device-file"; ok: false; error: string };

export interface DeleteReport {
    success: boolean;
    toast?: { level: DeleteToastLevel; message: string };
    refresh: boolean;
    aftermath: boolean;
    /** Plugin success is only toasted when the follow-up refresh succeeded. */
    toastAfterRefresh: boolean;
}

export interface DeleteWithReferencesOptions {
    target: DeleteTarget;
    /** Read on demand so a disconnect/profile switch during the scan is seen. */
    context: DeleteContext | (() => DeleteContext);
    blockedReason?: string;
    /** Skip the reference scan; the presenter receives empty notes (retries). */
    skipScan?: boolean;
    settle?: () => Promise<unknown>;
    call: () => Promise<DeleteExecution>;
    applyAftermath?: () => Promise<void>;
    refresh: () => Promise<boolean | void>;
    /** Runs once the user confirmed and before the call; till the flow settles. */
    onCallStart?: () => void;
    onCallEnd?: () => void;
}

export interface DeleteWithReferencesPorts {
    scan(query: ReferenceQuery): Promise<ReferenceScanResult | null>;
    /**
     * Show the dialog. The presenter builds the model from the current context
     * after notes settle, so the copy reflects the state at dialog time. The
     * confirm-store surface joins notes to the message, the plugin dialog lists
     * them. Resolves true when the user confirms.
     */
    present(
        target: DeleteTarget,
        context: () => DeleteContext,
        notes: Promise<readonly string[]>,
    ): Promise<boolean>;
    toast(level: DeleteToastLevel, message: string): void;
    /** Called after the flow settles; `success` is false on failure/cancel. */
    finish?(target: DeleteTarget, success: boolean): void;
}

export interface DeleteFlowResult {
    status: "done" | "cancelled" | "blocked" | "failed";
    ok: boolean;
}

interface TargetIdentity {
    query: ReferenceQuery | null;
    noun: string;
    title: string;
    confirmLabel: string;
    cancelLabel?: string;
    message(context: DeleteContext): string;
}

function targetIdentity(target: DeleteTarget): TargetIdentity {
    switch (target.kind) {
        case "page": {
            const display = pageLabel(target.id, target.name);
            return {
                query: { kind: "page", profile: target.profile, id: target.id },
                noun: display,
                title: deleteCopy.page.title,
                confirmLabel: deleteCopy.page.confirmLabel,
                message: (context) => deleteConfirmation(display, context.connected),
            };
        }
        case "icon":
            return {
                query: { kind: "icon", name: target.name },
                noun: `Icon “${target.name}”`,
                title: deleteCopy.icon.title,
                confirmLabel: deleteCopy.icon.confirmLabel,
                message: (context) =>
                    deleteConfirmation(`Icon “${target.name}”`, context.connected),
            };
        case "profile":
            return {
                query: { kind: "profile", name: target.name },
                noun: `Profile “${target.name}”`,
                title: deleteCopy.profile.title,
                confirmLabel: deleteCopy.profile.confirmLabel,
                message: (context) => profileDeleteConfirmation(target.name, context.connected),
            };
        case "plugin":
            return {
                query: { kind: "plugin", handle: target.handle },
                noun: `Plugin “${target.name}”`,
                title: pluginDeleteTitle(target.name),
                confirmLabel: deleteCopy.plugin.confirmLabel,
                cancelLabel: deleteCopy.plugin.cancelLabel,
                message: () => pluginDeleteConfirmation(),
            };
        case "device-file":
            return {
                query: null,
                noun: target.row.name,
                title: deleteCopy.deviceFile.title,
                confirmLabel: deleteCopy.deviceFile.confirmLabel,
                message: () => deviceFileDeleteConfirmation(target.row.name),
            };
    }
}

export function deleteScanQuery(target: DeleteTarget): ReferenceQuery | null {
    return targetIdentity(target).query;
}

/** Noun used in dialog and outcome sentences. */
export function deleteTargetNoun(target: DeleteTarget): string {
    return targetIdentity(target).noun;
}

/** Pure dialog model for one target; `notes` are attached by `withDeleteNotes`. */
export function buildDeleteDialog(target: DeleteTarget, context: DeleteContext): DeleteDialogModel {
    const identity = targetIdentity(target);
    return {
        kind: target.kind,
        title: identity.title,
        message: identity.message(context),
        notes: [],
        confirmLabel: identity.confirmLabel,
        ...(identity.cancelLabel === undefined ? {} : { cancelLabel: identity.cancelLabel }),
        danger: true,
    };
}

export function withDeleteNotes(
    model: DeleteDialogModel,
    notes: readonly string[],
): DeleteDialogModel {
    return { ...model, notes };
}

/** Joined text for the generic confirm dialog (message plus reference notes). */
export function confirmationMessage(model: DeleteDialogModel): string {
    return [model.message, ...model.notes].filter((part) => part !== "").join(" ");
}

/**
 * Turn one call result into the toast and follow-up rules. Kept pure so the
 * partial-delete/retry decisions can be tested without a store or IPC.
 */
function failureReport(message: string): DeleteReport {
    return {
        success: false,
        toast: { level: "error", message },
        refresh: false,
        aftermath: false,
        toastAfterRefresh: false,
    };
}

export function deleteReport(target: DeleteTarget, execution: DeleteExecution): DeleteReport {
    if (target.kind === "plugin") {
        if (execution.kind !== "plugin") {
            return failureReport(deleteCopy.fallbackError);
        }
        if (!execution.ok) {
            return failureReport(execution.error || deleteCopy.unknownError);
        }
        return {
            success: true,
            toast: { level: "success", message: pluginDeletedMessage(target.name) },
            refresh: true,
            aftermath: true,
            toastAfterRefresh: true,
        };
    }
    if (target.kind === "device-file") {
        if (execution.kind !== "device-file") {
            return failureReport(deleteCopy.fallbackError);
        }
        if (!execution.ok) {
            return failureReport(execution.error || deleteCopy.unknownError);
        }
        return {
            success: true,
            toast: { level: "success", message: deviceFileDeletedMessage(target.row.name) },
            refresh: true,
            aftermath: false,
            toastAfterRefresh: false,
        };
    }
    if (execution.kind !== "two-sided") {
        return failureReport(deleteCopy.fallbackError);
    }
    if (!execution.response.ok) {
        return failureReport(execution.response.error);
    }
    const data = execution.response.data;
    const literal = target.kind === "page" && normalizePageName(target.name) !== undefined;
    const outcome = deleteOutcome(deleteTargetNoun(target), data, { literal });
    const libraryGone = data.library.status === "deleted";
    const deckGone = data.deck.status === "deleted" || data.deck.status === "missing";
    return {
        success: libraryGone,
        toast: outcome,
        refresh: libraryGone || deckGone,
        aftermath: libraryGone,
        toastAfterRefresh: false,
    };
}

function resolvedNotes(
    target: DeleteTarget,
    context: () => DeleteContext,
    ports: DeleteWithReferencesPorts,
): Promise<readonly string[]> {
    const query = deleteScanQuery(target);
    if (query === null) {
        return Promise.resolve([]);
    }
    return ports
        .scan(query)
        .then((scan) => referenceNotes(query, scan, context().activeProfile))
        .catch(() => []);
}

export async function runDeleteWithReferences(
    options: DeleteWithReferencesOptions,
    ports: DeleteWithReferencesPorts,
): Promise<DeleteFlowResult> {
    if (options.blockedReason !== undefined) {
        ports.toast("warning", options.blockedReason);
        ports.finish?.(options.target, false);
        return { status: "blocked", ok: false };
    }

    const contextOption = options.context;
    const context = (): DeleteContext =>
        typeof contextOption === "function" ? contextOption() : contextOption;
    const notes = options.skipScan
        ? Promise.resolve([])
        : resolvedNotes(options.target, context, ports);
    const confirmed = await ports.present(options.target, context, notes);
    if (!confirmed) {
        ports.finish?.(options.target, false);
        return { status: "cancelled", ok: false };
    }

    await options.settle?.();
    options.onCallStart?.();
    try {
        const execution = await options.call();
        const report = deleteReport(options.target, execution);

        if (!report.success) {
            if (report.toast !== undefined) {
                ports.toast(report.toast.level, report.toast.message);
            }
            if (report.refresh) {
                await options.refresh();
            }
            ports.finish?.(options.target, false);
            return { status: "failed", ok: false };
        }

        if (report.toast !== undefined && !report.toastAfterRefresh) {
            ports.toast(report.toast.level, report.toast.message);
        }
        if (report.aftermath) {
            await options.applyAftermath?.();
        }
        let refreshed: boolean | void = true;
        if (report.refresh) {
            refreshed = await options.refresh();
        }
        if (report.toast !== undefined && report.toastAfterRefresh && refreshed !== false) {
            ports.toast(report.toast.level, report.toast.message);
        }
        ports.finish?.(options.target, true);
        return { status: "done", ok: true };
    } finally {
        options.onCallEnd?.();
    }
}
