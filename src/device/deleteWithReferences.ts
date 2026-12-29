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
import { pageLabel } from "@shared/pages";
import {
    deleteConfirmation,
    deleteOutcome,
    deviceFileDeleteConfirmation,
    deviceFileDeletedMessage,
    pluginDeleteConfirmation,
    pluginDeletedMessage,
    profileDeleteConfirmation,
    referenceNotes,
} from "./references";

export type DeleteTarget =
    | { kind: "page"; profile: string; id: string }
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
    context: DeleteContext;
    blockedReason?: string;
    settle?: () => Promise<unknown>;
    call: () => Promise<DeleteExecution>;
    applyAftermath?: () => Promise<void>;
    refresh: () => Promise<boolean | void>;
}

export interface DeleteWithReferencesPorts {
    scan(query: ReferenceQuery): Promise<ReferenceScanResult | null>;
    /**
     * Show the dialog. The presenter decides how notes are laid out: the
     * confirm-store surface joins them to the message, the plugin dialog lists
     * them. Resolves true when the user confirms.
     */
    present(model: DeleteDialogModel, notes: Promise<readonly string[]>): Promise<boolean>;
    toast(level: DeleteToastLevel, message: string): void;
    /** Called after the flow settles; `success` is false on failure/cancel. */
    finish?(target: DeleteTarget, success: boolean): void;
}

export interface DeleteFlowResult {
    status: "done" | "cancelled" | "blocked" | "failed";
    ok: boolean;
}

export function deleteScanQuery(target: DeleteTarget): ReferenceQuery | null {
    switch (target.kind) {
        case "page":
            return { kind: "page", profile: target.profile, id: target.id };
        case "icon":
            return { kind: "icon", name: target.name };
        case "profile":
            return { kind: "profile", name: target.name };
        case "plugin":
            return { kind: "plugin", handle: target.handle };
        case "device-file":
            return null;
    }
}

/** Noun used in dialog and outcome sentences. */
export function deleteTargetNoun(target: DeleteTarget): string {
    switch (target.kind) {
        case "page":
            return pageLabel(target.id);
        case "icon":
            return `Icon “${target.name}”`;
        case "profile":
            return `Profile “${target.name}”`;
        case "plugin":
            return `Plugin “${target.name}”`;
        case "device-file":
            return target.row.name;
    }
}

/** Pure dialog model for one target; `notes` are attached by `withDeleteNotes`. */
export function buildDeleteDialog(target: DeleteTarget, context: DeleteContext): DeleteDialogModel {
    switch (target.kind) {
        case "page":
            return {
                kind: "page",
                title: "Delete page",
                message: deleteConfirmation(pageLabel(target.id), context.connected),
                notes: [],
                confirmLabel: "Delete page",
                danger: true,
            };
        case "icon":
            return {
                kind: "icon",
                title: "Delete icon",
                message: deleteConfirmation(`Icon “${target.name}”`, context.connected),
                notes: [],
                confirmLabel: "Delete icon",
                danger: true,
            };
        case "profile":
            return {
                kind: "profile",
                title: "Delete profile",
                message: profileDeleteConfirmation(target.name, context.connected),
                notes: [],
                confirmLabel: "Delete profile",
                danger: true,
            };
        case "plugin":
            return {
                kind: "plugin",
                title: `Remove ${target.name}?`,
                message: pluginDeleteConfirmation(),
                notes: [],
                confirmLabel: "Remove",
                cancelLabel: "Cancel",
                danger: true,
            };
        case "device-file":
            return {
                kind: "device-file",
                title: "Delete from deck",
                message: deviceFileDeleteConfirmation(target.row.name),
                notes: [],
                confirmLabel: "Delete from deck",
                danger: true,
            };
    }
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
export function deleteReport(target: DeleteTarget, execution: DeleteExecution): DeleteReport {
    if (target.kind === "plugin") {
        if (execution.kind !== "plugin" || !execution.ok) {
            const error =
                execution.kind === "plugin" && !execution.ok ? execution.error : "unknown error";
            return {
                success: false,
                toast: { level: "error", message: error },
                refresh: false,
                aftermath: false,
                toastAfterRefresh: false,
            };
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
        if (execution.kind !== "device-file" || !execution.ok) {
            const error =
                execution.kind === "device-file" && !execution.ok
                    ? execution.error
                    : "unknown error";
            return {
                success: false,
                toast: { level: "error", message: error },
                refresh: false,
                aftermath: false,
                toastAfterRefresh: false,
            };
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
        return {
            success: false,
            toast: { level: "error", message: "The delete could not be completed." },
            refresh: false,
            aftermath: false,
            toastAfterRefresh: false,
        };
    }
    if (!execution.response.ok) {
        return {
            success: false,
            toast: { level: "error", message: execution.response.error },
            refresh: false,
            aftermath: false,
            toastAfterRefresh: false,
        };
    }
    const data = execution.response.data;
    const outcome = deleteOutcome(deleteTargetNoun(target), data);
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
    context: DeleteContext,
    ports: DeleteWithReferencesPorts,
): Promise<readonly string[]> {
    const query = deleteScanQuery(target);
    if (query === null) {
        return Promise.resolve([]);
    }
    return ports
        .scan(query)
        .then((scan) => referenceNotes(query, scan, context.activeProfile))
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

    const model = buildDeleteDialog(options.target, options.context);
    const notes = resolvedNotes(options.target, options.context, ports);
    const confirmed = await ports.present(model, notes);
    if (!confirmed) {
        ports.finish?.(options.target, false);
        return { status: "cancelled", ok: false };
    }

    await options.settle?.();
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
}
