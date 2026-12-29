import { computed, ref, shallowRef, watch } from "vue";
import { defineStore } from "pinia";
import type { DeckSnapshot } from "@shared/deckSnapshot";
import type { DeviceInfo, IpcResponse, ReferenceQuery, ReferenceScanResult } from "@shared/ipc";
import type { DeleteResult } from "@shared/delete";
import { diffPlanDeletions, diffPlanOperations, planRemovesProfiles } from "@shared/sync";
import type { DiffPlan } from "@shared/sync";
import { pageLabel } from "@shared/pages";
import { deckClient, deleteClient, storageClient, usbClient } from "@/ipc/client";
import { useAppStore } from "@/stores/appStore";
import { useConfirmStore } from "@/stores/confirmStore";
import { useFirmwareStore } from "@/stores/firmwareStore";
import { useIconStore } from "@/stores/iconStore";
import { useProfileStore } from "@/stores/profileStore";
import { useUsbStore } from "@/stores/usbStore";
import { summarizeInventory } from "@/device/inventory";
import type { InventoryRow } from "@/device/inventory";
import {
    deleteConfirmation,
    deleteOutcome,
    profileDeleteConfirmation,
    referenceNotes,
} from "@/device/references";
import { syncAction as readSyncAction } from "@/device/syncAction";

/**
 * Device view state: one snapshot holds every piece of deck knowledge (info,
 * normalized lists, library inventory and the sync plan). Loading, stale and
 * the in-flight delete are operational state beside it. A disconnect keeps
 * the last snapshot and marks it stale (sync and cleanup are disabled) instead
 * of blanking the view.
 */
export const useDeviceStore = defineStore("device", () => {
    const usb = useUsbStore();
    const profile = useProfileStore();
    const icons = useIconStore();
    const confirm = useConfirmStore();
    const firmware = useFirmwareStore();

    // Shallow on purpose: the snapshot is replaced wholesale and goes straight
    // over IPC; a deep ref would turn it into a Proxy Electron cannot clone.
    const snapshot = shallowRef<DeckSnapshot | null>(null);
    const loading = ref(false);
    const stale = ref(false);
    const deletingKey = ref<string | null>(null);

    const info = computed<DeviceInfo | null>(() => snapshot.value?.info ?? null);
    const inventory = computed<InventoryRow[]>(() => snapshot.value?.inventory ?? []);
    const plan = computed<DiffPlan | null>(() => snapshot.value?.plan ?? null);
    const planError = computed<string | null>(() => snapshot.value?.planError ?? null);

    const summary = computed(() => summarizeInventory(inventory.value));
    const operations = computed(() => (plan.value === null ? 0 : diffPlanOperations(plan.value)));
    const plannedDeletions = computed(() =>
        plan.value === null ? 0 : diffPlanDeletions(plan.value),
    );
    const plannedProfileRemovals = computed(() =>
        plan.value === null ? 0 : plan.value.profilesToDelete.length,
    );
    /** Why no deck write may start: a sync or a firmware update owns the deck. */
    const deckWriteBlockedReason = computed<string | undefined>(() => {
        if (firmware.installing) {
            return "Wait for the firmware update to finish";
        }
        if (usb.syncing) {
            return "Wait for the sync to finish";
        }
        return undefined;
    });
    const deleteDisabledReason = computed<string | undefined>(() => {
        const busy = deckWriteBlockedReason.value;
        if (busy !== undefined) {
            return busy;
        }
        if (!usb.connected) {
            return "Connect the deck to delete files from the deck";
        }
        if (stale.value) {
            return "Reconnect and refresh before deleting files";
        }
        return undefined;
    });
    const canDelete = computed(() => deleteDisabledReason.value === undefined);
    const syncAction = computed(() =>
        readSyncAction({
            connected: usb.connected,
            stale: stale.value,
            syncing: usb.syncing,
            updating: firmware.installing,
            planLoaded: plan.value !== null,
            planError: planError.value,
            pendingChanges: operations.value,
            plannedRemovals: plannedDeletions.value,
            plannedProfileRemovals: plannedProfileRemovals.value,
        }),
    );

    watch(
        () => usb.connected,
        (connected) => {
            if (!connected && inventory.value.length > 0) {
                stale.value = true;
            }
        },
    );

    let refreshSeq = 0;

    /**
     * Pull one deck snapshot. The last accepted snapshot stays in place on any
     * failure; only the newest request may publish, so a late offline answer
     * cannot overwrite a newer live snapshot after a reconnect.
     */
    async function refresh(): Promise<void> {
        const request = ++refreshSeq;
        const wasConnected = usb.connected;
        loading.value = true;
        try {
            const result = await deckClient.snapshot();
            if (request !== refreshSeq) {
                return;
            }
            if (!result.ok) {
                useAppStore().pushToast("error", result.error);
                stale.value = inventory.value.length > 0;
                return;
            }
            if (wasConnected && !usb.connected) {
                stale.value = inventory.value.length > 0;
                return;
            }
            snapshot.value = result.data;
            stale.value = usb.connected ? false : inventory.value.length > 0;
        } finally {
            if (request === refreshSeq) {
                loading.value = false;
            }
        }
    }

    /** Push the current review plan, then refresh the inventory and plan. */
    async function syncNow(): Promise<boolean> {
        const current = plan.value;
        const planId = snapshot.value?.planId ?? null;
        if (syncAction.value.disabled || current === null || planId === null) {
            return false;
        }
        // A profile removal takes its pages with it, so it is the one removal
        // the button asks about before running. Page and icon removals stay
        // covered by the label and the Review list.
        if (planRemovesProfiles(current)) {
            const names = current.profilesToDelete;
            const confirmed = await confirm.ask({
                title: names.length === 1 ? "Remove a deck profile" : "Remove deck profiles",
                message:
                    `This sync removes ${names.map((name) => `“${name}”`).join(", ")} from the ` +
                    `deck, including the pages ${
                        names.length === 1 ? "it holds" : "they hold"
                    }. The library has no copy of ${
                        names.length === 1 ? "that profile" : "those profiles"
                    }.`,
                confirmLabel:
                    names.length === 1 ? "Remove profile and sync" : "Remove profiles and sync",
                danger: true,
            });
            if (!confirmed) {
                return false;
            }
        }
        const result = await usb.executePlan(planId);
        if (result !== null) {
            await refresh();
        }
        return result !== null;
    }

    /**
     * Delete one device-only file. Returns false when the call failed.
     */
    async function remove(row: InventoryRow): Promise<boolean> {
        if (!canDelete.value || (row.kind !== "page" && row.kind !== "icon")) {
            return false;
        }
        const request =
            row.kind === "page"
                ? { kind: "page" as const, profile: row.profile ?? "", id: row.pageId ?? "" }
                : { kind: "icon" as const, name: row.name };
        deletingKey.value = row.key;
        try {
            const result = await usbClient.deleteFile(request);
            if (!result.ok) {
                useAppStore().pushToast("error", result.error);
                return false;
            }
            useAppStore().pushToast("success", `Deleted "${row.name}" from the deck`);
            await refresh();
            return true;
        } finally {
            deletingKey.value = null;
        }
    }

    /** Ask the main process where a page, icon or profile is still referenced. */
    async function scanReferences(query: ReferenceQuery): Promise<ReferenceScanResult | null> {
        const result = await storageClient.scanReferences(query);
        return result.ok ? result.data : null;
    }

    /**
     * Confirm and report one two-sided delete; the main process owns both
     * sides. The blocker is checked before the dialog, then the reference scan
     * supplies the notes, and the aftermath runs only when the library copy is
     * gone. A deck or library failure leaves the caller's state alone so the
     * retry is the same action again.
     */
    async function deleteThroughOwner(options: {
        noun: string;
        request: ReferenceQuery;
        title: string;
        confirmLabel: string;
        /** Defaults to the shared noun copy; a profile names its pages too. */
        confirmation?: (connected: boolean) => string;
        settle?: () => Promise<unknown>;
        deleteItem: () => Promise<IpcResponse<DeleteResult>>;
        applyAftermath?: () => Promise<void>;
    }): Promise<boolean> {
        const blocked = deckWriteBlockedReason.value;
        if (blocked !== undefined) {
            useAppStore().pushToast("warning", blocked);
            return false;
        }

        const scan = await scanReferences(options.request);
        const notes = referenceNotes(options.request, scan, profile.session.activeProfile);
        const confirmation =
            options.confirmation ??
            ((connected: boolean) => deleteConfirmation(options.noun, connected));
        const confirmed = await confirm.ask({
            title: options.title,
            message: [confirmation(usb.connected), ...notes].join(" "),
            confirmLabel: options.confirmLabel,
            danger: true,
        });
        if (!confirmed) {
            return false;
        }

        await options.settle?.();

        const result = await options.deleteItem();
        if (!result.ok) {
            useAppStore().pushToast("error", result.error);
            return false;
        }
        const outcome = deleteOutcome(options.noun, result.data);
        useAppStore().pushToast(outcome.level, outcome.message);
        const deckGone =
            result.data.deck.status === "deleted" || result.data.deck.status === "missing";
        if (result.data.library.status !== "deleted") {
            // The deck copy may be gone even though the library copy stayed.
            // Refresh that deck state, but leave the library row and editor
            // alone so the delete can be retried.
            if (deckGone) {
                await refresh();
            }
            return false;
        }

        await options.applyAftermath?.();
        await refresh();
        return true;
    }

    /**
     * Delete an icon through the main-process owner. A failed side leaves the
     * icon, its preview and its recent entry in place.
     */
    async function deleteIcon(name: string): Promise<boolean> {
        if (!icons.has(name)) {
            return false;
        }
        return deleteThroughOwner({
            noun: `Icon “${name}”`,
            request: { kind: "icon", name },
            title: "Delete icon",
            confirmLabel: "Delete icon",
            deleteItem: () => deleteClient.icon(name),
            applyAftermath: () => icons.applyIconDeleted(name),
        });
    }

    /**
     * Delete a page through the main-process owner. A failed side leaves the
     * page, its editor state and the inventory in place. A pending or in-flight
     * save is settled first so it cannot write the page back after the delete.
     */
    async function deletePage(id: string): Promise<boolean> {
        const profileName = profile.session.activeProfile;
        if (profileName === "" || !profile.session.pages.some((page) => page.id === id)) {
            return false;
        }
        return deleteThroughOwner({
            noun: pageLabel(id),
            request: { kind: "page", profile: profileName, id },
            title: "Delete page",
            confirmLabel: "Delete page",
            settle: () => profile.intents.flushPending(),
            deleteItem: () => deleteClient.page(profileName, id),
            applyAftermath: () => profile.intents.applyPageDeleted(profileName, id),
        });
    }

    /** The library must keep one profile, and only a profile it lists can go. */
    function isOnlyProfile(name: string): boolean {
        return (
            profile.session.profiles.length <= 1 ||
            !profile.session.profiles.some((item) => item.name === name)
        );
    }

    /** Why a profile delete cannot start, or `undefined` when it may. */
    function profileDeleteBlockedReason(name: string): string | undefined {
        if (isOnlyProfile(name)) {
            return "Cannot delete the only profile";
        }
        return deckWriteBlockedReason.value;
    }

    /**
     * Delete a profile and all its pages through the main-process owner. A
     * failed side leaves the profile in the library so the retry is the same
     * action. The app leaves a deleted active profile only after the library
     * copy is gone; the deck reselects its own active profile.
     */
    async function deleteProfile(name: string): Promise<boolean> {
        if (isOnlyProfile(name)) {
            return false;
        }
        return deleteThroughOwner({
            noun: `Profile “${name}”`,
            request: { kind: "profile", name },
            title: "Delete profile",
            confirmLabel: "Delete profile",
            confirmation: (connected) => profileDeleteConfirmation(name, connected),
            settle: () => profile.intents.settleProfileWrites(name),
            deleteItem: () => deleteClient.profile(name),
            applyAftermath: () => profile.intents.applyProfileDeleted(name),
        });
    }

    return {
        snapshot,
        info,
        inventory,
        plan,
        planError,
        loading,
        stale,
        deletingKey,
        summary,
        operations,
        plannedDeletions,
        plannedProfileRemovals,
        canDelete,
        deleteDisabledReason,
        deckWriteBlockedReason,
        profileDeleteBlockedReason,
        syncAction,
        refresh,
        syncNow,
        remove,
        deletePage,
        deleteIcon,
        deleteProfile,
    };
});
