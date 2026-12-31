import { describe, expect, it, vi } from "vitest";
import type { DeleteResult } from "@shared/delete";
import type { ReferenceQuery, ReferenceScanResult } from "@shared/ipc";
import type { InventoryRow } from "@shared/inventory";
import {
    buildDeleteDialog,
    confirmationMessage,
    deleteReport,
    deleteScanQuery,
    deleteTargetNoun,
    runDeleteWithReferences,
    withDeleteNotes,
} from "./deleteWithReferences";
import type {
    DeleteDialogModel,
    DeleteTarget,
    DeleteWithReferencesOptions,
    DeleteWithReferencesPorts,
} from "./deleteWithReferences";

const ROW: InventoryRow = {
    key: "icon:stale",
    kind: "icon",
    name: "stale",
    state: "device-only",
    localHash: null,
    deviceHash: "1",
};

function deletedBoth(): DeleteResult {
    return {
        deck: { status: "deleted" },
        library: { status: "deleted" },
        remaining: "none",
    };
}

function trackingPorts(scan: ReferenceScanResult | null = { hits: [], partial: false }) {
    const calls: string[] = [];
    const scans: ReferenceQuery[] = [];
    let model: DeleteDialogModel | null = null;
    let notes: readonly string[] = [];
    const confirmMessages: string[] = [];
    const toasts: Array<{ level: string; message: string }> = [];
    const finishes: Array<{ target: DeleteTarget; success: boolean }> = [];
    const ports: DeleteWithReferencesPorts = {
        async scan(query) {
            calls.push("scan");
            scans.push(query);
            return scan;
        },
        async present(target, context, notesPromise) {
            calls.push("present");
            notes = await notesPromise;
            model = withDeleteNotes(buildDeleteDialog(target, context()), notes);
            confirmMessages.push(confirmationMessage(model));
            return true;
        },
        toast(level, message) {
            toasts.push({ level, message });
        },
        finish(target, success) {
            finishes.push({ target, success });
        },
    };
    return {
        calls,
        scans,
        toasts,
        finishes,
        ports,
        get model() {
            return model;
        },
        get notes() {
            return notes;
        },
        get confirmMessages() {
            return confirmMessages;
        },
    };
}

function options(
    target: DeleteTarget,
    overrides: Partial<DeleteWithReferencesOptions> = {},
): DeleteWithReferencesOptions {
    return {
        target,
        context: { connected: true, activeProfile: "main" },
        call: async () => ({ kind: "two-sided", response: { ok: true, data: deletedBoth() } }),
        refresh: async () => true,
        ...overrides,
    };
}

describe("deleteWithReferences copy and models", () => {
    it("maps targets to reference queries and nouns", () => {
        expect(deleteScanQuery({ kind: "page", profile: "main", id: "4" })).toEqual({
            kind: "page",
            profile: "main",
            id: "4",
        });
        expect(deleteScanQuery({ kind: "icon", name: "github" })).toEqual({
            kind: "icon",
            name: "github",
        });
        expect(deleteScanQuery({ kind: "profile", name: "work" })).toEqual({
            kind: "profile",
            name: "work",
        });
        expect(deleteScanQuery({ kind: "plugin", handle: "hello", name: "Hello" })).toEqual({
            kind: "plugin",
            handle: "hello",
        });
        expect(deleteScanQuery({ kind: "device-file", row: ROW })).toBeNull();
        expect(deleteTargetNoun({ kind: "page", profile: "main", id: "0" })).toBe("Page 1");
        expect(deleteTargetNoun({ kind: "page", profile: "main", id: "0", name: "Focus" })).toBe(
            "Focus",
        );
        expect(deleteScanQuery({ kind: "page", profile: "main", id: "4", name: "Focus" })).toEqual({
            kind: "page",
            profile: "main",
            id: "4",
        });
        expect(deleteTargetNoun({ kind: "icon", name: "github" })).toBe("Icon “github”");
        expect(deleteTargetNoun({ kind: "profile", name: "work" })).toBe("Profile “work”");
    });

    it("builds the two-sided confirmation copy", () => {
        const connected = buildDeleteDialog(
            { kind: "icon", name: "github" },
            { connected: true, activeProfile: "main" },
        );
        expect(connected).toMatchObject({
            title: "Delete icon",
            message:
                "Icon “github” is deleted from the library and from the deck. This cannot be undone.",
            confirmLabel: "Delete icon",
            danger: true,
        });
        const offline = buildDeleteDialog(
            { kind: "page", profile: "main", id: "3" },
            { connected: false, activeProfile: "main" },
        );
        expect(offline.message).toBe(
            "Page 4 is deleted from the library. The deck is disconnected, so its copy stays, and the next sync removes it.",
        );
        const profile = buildDeleteDialog(
            { kind: "profile", name: "Gaming Room" },
            { connected: true, activeProfile: "main" },
        );
        expect(profile.message).toBe(
            "Profile “Gaming Room” and all its pages are deleted from the library and from the deck. This cannot be undone.",
        );

        const namedPage = buildDeleteDialog(
            { kind: "page", profile: "main", id: "3", name: "Focus" },
            { connected: true, activeProfile: "main" },
        );
        expect(namedPage.message).toBe(
            "Focus is deleted from the library and from the deck. This cannot be undone.",
        );
        expect(
            deleteReport(
                { kind: "page", profile: "main", id: "3", name: "Focus" },
                { kind: "two-sided", response: { ok: true, data: deletedBoth() } },
            ).toast,
        ).toEqual({ level: "success", message: "Deleted Focus" });
        expect(
            deleteReport(
                { kind: "page", profile: "main", id: "3", name: "Focus" },
                {
                    kind: "two-sided",
                    response: {
                        ok: true,
                        data: {
                            deck: { status: "failed", error: "refused" },
                            library: { status: "skipped" },
                            remaining: "both",
                        },
                    },
                },
            ).toast,
        ).toEqual({
            level: "error",
            message: "Could not delete Focus from the deck: refused. Nothing was deleted.",
        });
        expect(deleteTargetNoun({ kind: "page", profile: "main", id: "3", name: "Focus" })).toBe(
            "Focus",
        );
    });

    it("keeps plugin and device-only dialogs distinct and builds their messages", () => {
        const plugin = buildDeleteDialog(
            { kind: "plugin", handle: "hello", name: "Hello" },
            { connected: true, activeProfile: "main" },
        );
        expect(plugin).toMatchObject({
            title: "Remove Hello?",
            message: "This plugin and its configuration will be removed. This cannot be undone.",
            confirmLabel: "Remove",
            cancelLabel: "Cancel",
        });
        expect(
            confirmationMessage(
                withDeleteNotes(plugin, [
                    "1 page still runs this plugin's commands: main / Page 1.",
                ]),
            ),
        ).toBe(
            "This plugin and its configuration will be removed. This cannot be undone. 1 page still runs this plugin's commands: main / Page 1.",
        );

        const file = buildDeleteDialog(
            { kind: "device-file", row: ROW },
            { connected: true, activeProfile: "main" },
        );
        expect(file).toMatchObject({
            title: "Delete from deck",
            message: 'Delete "stale" from the deck? Your library is not changed.',
            confirmLabel: "Delete from deck",
        });
    });

    it("turns delete results into outcome/refresh rules", () => {
        const page: DeleteTarget = { kind: "page", profile: "main", id: "0" };
        expect(
            deleteReport(page, { kind: "two-sided", response: { ok: true, data: deletedBoth() } }),
        ).toEqual({
            success: true,
            toast: { level: "success", message: "Deleted page 1" },
            refresh: true,
            aftermath: true,
            toastAfterRefresh: false,
        });
        expect(
            deleteReport(page, {
                kind: "two-sided",
                response: {
                    ok: true,
                    data: {
                        deck: { status: "failed", error: "refused" },
                        library: { status: "skipped" },
                        remaining: "both",
                    },
                },
            }),
        ).toEqual({
            success: false,
            toast: {
                level: "error",
                message: "Could not delete page 1 from the deck: refused. Nothing was deleted.",
            },
            refresh: false,
            aftermath: false,
            toastAfterRefresh: false,
        });
        expect(
            deleteReport(page, {
                kind: "two-sided",
                response: {
                    ok: true,
                    data: {
                        deck: { status: "deleted" },
                        library: { status: "failed", error: "no permission" },
                        remaining: "library",
                    },
                },
            }),
        ).toMatchObject({ success: false, refresh: true, aftermath: false });
        expect(
            deleteReport(page, {
                kind: "two-sided",
                response: { ok: false, error: "busy", code: "DEVICE_BUSY" },
            }),
        ).toMatchObject({
            success: false,
            toast: { level: "error", message: "busy" },
            refresh: false,
            aftermath: false,
        });
    });

    it("reports plugin and device-file outcomes with their own copy/rules", () => {
        const plugin: DeleteTarget = { kind: "plugin", handle: "hello", name: "Hello" };
        expect(deleteReport(plugin, { kind: "plugin", ok: true })).toEqual({
            success: true,
            toast: { level: "success", message: "Removed Hello" },
            refresh: true,
            aftermath: true,
            toastAfterRefresh: true,
        });
        expect(deleteReport(plugin, { kind: "plugin", ok: false, error: "cannot remove" })).toEqual(
            {
                success: false,
                toast: { level: "error", message: "cannot remove" },
                refresh: false,
                aftermath: false,
                toastAfterRefresh: false,
            },
        );
        const file: DeleteTarget = { kind: "device-file", row: ROW };
        expect(deleteReport(file, { kind: "device-file", ok: true })).toEqual({
            success: true,
            toast: { level: "success", message: 'Deleted "stale" from the deck' },
            refresh: true,
            aftermath: false,
            toastAfterRefresh: false,
        });
        expect(deleteReport(file, { kind: "device-file", ok: false, error: "nope" })).toEqual({
            success: false,
            toast: { level: "error", message: "nope" },
            refresh: false,
            aftermath: false,
            toastAfterRefresh: false,
        });
    });
});

describe("runDeleteWithReferences", () => {
    it("blocks before scan, dialog and call", async () => {
        const trace = trackingPorts();
        const call = vi.fn();
        const result = await runDeleteWithReferences(
            options(
                { kind: "page", profile: "main", id: "0" },
                { blockedReason: "Wait for the sync to finish", call },
            ),
            trace.ports,
        );

        expect(result).toEqual({ status: "blocked", ok: false });
        expect(trace.calls).toEqual([]);
        expect(call).not.toHaveBeenCalled();
        expect(trace.toasts).toEqual([
            { level: "warning", message: "Wait for the sync to finish" },
        ]);
        expect(trace.finishes).toEqual([
            { target: { kind: "page", profile: "main", id: "0" }, success: false },
        ]);
    });

    it("scans, confirms with notes, settles before the call and runs aftermath/refresh", async () => {
        const trace = trackingPorts({
            hits: [{ profile: "main", pageId: "2" }],
            partial: true,
        });
        const order: string[] = [];
        const result = await runDeleteWithReferences(
            options(
                { kind: "icon", name: "github" },
                {
                    settle: async () => {
                        order.push("settle");
                    },
                    call: async () => {
                        order.push("call");
                        return { kind: "two-sided", response: { ok: true, data: deletedBoth() } };
                    },
                    applyAftermath: async () => {
                        order.push("aftermath");
                    },
                    refresh: async () => {
                        order.push("refresh");
                        return true;
                    },
                },
            ),
            {
                ...trace.ports,
                async present(target, context, notesPromise) {
                    trace.calls.push("present");
                    const model = withDeleteNotes(
                        buildDeleteDialog(target, context()),
                        await notesPromise,
                    );
                    expect(model.title).toBe("Delete icon");
                    expect(confirmationMessage(model)).toContain(
                        "1 page still uses this icon: main / Page 3.",
                    );
                    expect(confirmationMessage(model)).toContain("Some pages could not be read");
                    return true;
                },
            },
        );

        expect(trace.calls).toEqual(["scan", "present"]);
        expect(trace.scans).toEqual([{ kind: "icon", name: "github" }]);
        expect(order).toEqual(["settle", "call", "aftermath", "refresh"]);
        expect(trace.toasts).toEqual([{ level: "success", message: "Deleted icon “github”" }]);
        expect(trace.finishes).toEqual([
            { target: { kind: "icon", name: "github" }, success: true },
        ]);
        expect(result).toEqual({ status: "done", ok: true });
    });

    it("keeps call hooks active across the call, toast and refresh", async () => {
        const trace = trackingPorts();
        const order: string[] = [];
        const result = await runDeleteWithReferences(
            options(
                { kind: "device-file", row: ROW },
                {
                    call: async () => {
                        order.push("call");
                        return { kind: "device-file", ok: true };
                    },
                    refresh: async () => {
                        order.push("refresh");
                        return true;
                    },
                    onCallStart: () => order.push("start"),
                    onCallEnd: () => order.push("end"),
                },
            ),
            {
                ...trace.ports,
                toast(level, message) {
                    order.push("toast");
                    trace.toasts.push({ level, message });
                },
            },
        );

        expect(result.ok).toBe(true);
        expect(order).toEqual(["start", "call", "toast", "refresh", "end"]);
    });

    it("does not settle or call when the dialog is cancelled", async () => {
        const trace = trackingPorts();
        const settle = vi.fn();
        const call = vi.fn();
        const result = await runDeleteWithReferences(
            options({ kind: "page", profile: "main", id: "0" }, { settle, call }),
            {
                ...trace.ports,
                async present() {
                    trace.calls.push("present");
                    return false;
                },
            },
        );

        expect(result).toEqual({ status: "cancelled", ok: false });
        expect(settle).not.toHaveBeenCalled();
        expect(call).not.toHaveBeenCalled();
        expect(trace.finishes).toEqual([
            { target: { kind: "page", profile: "main", id: "0" }, success: false },
        ]);
    });

    it("still confirms when the reference scan fails", async () => {
        const trace = trackingPorts(null);
        const result = await runDeleteWithReferences(
            options({ kind: "profile", name: "work" }),
            trace.ports,
        );

        expect(result.ok).toBe(true);
        expect(trace.confirmMessages[0]).toBe(
            "Profile “work” and all its pages are deleted from the library and from the deck. This cannot be undone.",
        );
    });

    it("keeps the select/refresh rules on a partial delete and reports failure", async () => {
        const trace = trackingPorts();
        const refresh = vi.fn(async () => true);
        const aftermath = vi.fn();
        const result = await runDeleteWithReferences(
            options(
                { kind: "page", profile: "main", id: "0" },
                {
                    call: async () => ({
                        kind: "two-sided",
                        response: {
                            ok: true,
                            data: {
                                deck: { status: "deleted" },
                                library: { status: "failed", error: "no permission" },
                                remaining: "library",
                            },
                        },
                    }),
                    applyAftermath: aftermath,
                    refresh,
                },
            ),
            trace.ports,
        );

        expect(result).toEqual({ status: "failed", ok: false });
        expect(trace.toasts).toEqual([
            {
                level: "warning",
                message:
                    "Deleted page 1 from the deck, but the library copy could not be deleted. It is still in the library.",
            },
        ]);
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(aftermath).not.toHaveBeenCalled();
    });

    it("runs the plugin cleanup before refresh and toasts success only after a good refresh", async () => {
        const trace = trackingPorts({
            hits: [{ profile: "main", pageId: "0" }],
            partial: false,
        });
        const order: string[] = [];
        const result = await runDeleteWithReferences(
            options(
                { kind: "plugin", handle: "hello", name: "Hello" },
                {
                    call: async () => {
                        order.push("call");
                        return { kind: "plugin", ok: true };
                    },
                    applyAftermath: async () => {
                        order.push("cleanup");
                    },
                    refresh: async () => {
                        order.push("refresh");
                        return false;
                    },
                },
            ),
            {
                ...trace.ports,
                toast(level, message) {
                    order.push("toast");
                    trace.toasts.push({ level, message });
                },
            },
        );

        expect(result).toEqual({ status: "done", ok: true });
        expect(order).toEqual(["call", "cleanup", "refresh"]);
        expect(trace.toasts).toEqual([]);
        expect(trace.notes).toEqual(["1 page still runs this plugin's commands: main / Page 1."]);
        expect(trace.model?.title).toBe("Remove Hello?");
    });

    it("keeps the plugin dialog open (finish false) on a call error", async () => {
        const trace = trackingPorts();
        const result = await runDeleteWithReferences(
            options(
                { kind: "plugin", handle: "hello", name: "Hello" },
                {
                    call: async () => ({ kind: "plugin", ok: false, error: "still running" }),
                },
            ),
            trace.ports,
        );

        expect(result).toEqual({ status: "failed", ok: false });
        expect(trace.toasts).toEqual([{ level: "error", message: "still running" }]);
        expect(trace.finishes).toEqual([
            { target: { kind: "plugin", handle: "hello", name: "Hello" }, success: false },
        ]);
    });

    it("skips the reference scan when asked, e.g. for a retry", async () => {
        const trace = trackingPorts();
        const result = await runDeleteWithReferences(
            options(
                { kind: "plugin", handle: "hello", name: "Hello" },
                { skipScan: true, call: async () => ({ kind: "plugin", ok: true }) },
            ),
            trace.ports,
        );

        expect(result).toEqual({ status: "done", ok: true });
        expect(trace.scans).toEqual([]);
        expect(trace.notes).toEqual([]);
        expect(trace.calls).toEqual(["present"]);
    });

    it("builds the dialog from the context current after a slow scan", async () => {
        let finishScan: (value: { hits: []; partial: false }) => void = () => {};
        const trace = trackingPorts();
        const ports: DeleteWithReferencesPorts = {
            ...trace.ports,
            scan() {
                return new Promise((resolve) => {
                    finishScan = resolve;
                });
            },
        };
        let connected = true;
        const running = runDeleteWithReferences(
            options(
                { kind: "icon", name: "github" },
                { context: () => ({ connected, activeProfile: "main" }) },
            ),
            ports,
        );
        connected = false;
        finishScan({ hits: [], partial: false });
        const result = await running;

        expect(result).toEqual({ status: "done", ok: true });
        expect(trace.model?.message).toBe(
            "Icon “github” is deleted from the library. The deck is disconnected, so its copy stays, and the next sync removes it.",
        );
    });

    it("handles device-file remove without scanning or aftermath", async () => {
        const trace = trackingPorts();
        const order: string[] = [];
        const result = await runDeleteWithReferences(
            options(
                { kind: "device-file", row: ROW },
                {
                    call: async () => {
                        order.push("call");
                        return { kind: "device-file", ok: true };
                    },
                    refresh: async () => {
                        order.push("refresh");
                        return true;
                    },
                },
            ),
            {
                ...trace.ports,
                toast(level, message) {
                    order.push("toast");
                    trace.toasts.push({ level, message });
                },
            },
        );

        expect(result).toEqual({ status: "done", ok: true });
        expect(trace.calls).toEqual(["present"]);
        expect(trace.scans).toEqual([]);
        expect(trace.model?.message).toBe(
            'Delete "stale" from the deck? Your library is not changed.',
        );
        expect(order).toEqual(["call", "toast", "refresh"]);
        expect(trace.toasts).toEqual([
            { level: "success", message: 'Deleted "stale" from the deck' },
        ]);
    });
});
