import { computed, ref, shallowRef, watch } from "vue";
import { defineStore } from "pinia";
import type { DeckSnapshot } from "@shared/deckSnapshot";
import { isFirmwareBusy } from "@shared/firmware";
import type { FirmwarePhase } from "@shared/firmware";
import type { ActiveState, DeviceInfo } from "@shared/ipc";
import { eventChannels, on } from "@/ipc/events";
import { diffPlanDeletions, diffPlanOperations, planRemovesProfiles } from "@shared/sync";
import type { DiffPlan } from "@shared/sync";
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
    buildDeleteDialog,
    confirmationMessage,
    runDeleteWithReferences,
    withDeleteNotes,
} from "@/device/deleteWithReferences";
import type { DeleteWithReferencesPorts } from "@/device/deleteWithReferences";
import { syncProgressView } from "@/device/deviceView";
import {
    deckWriteBlockedReason as readDeckWriteBlockedReason,
    deleteDisabledReason as readDeleteDisabledReason,
} from "@/device/deviceWrite";
import { syncAction as readSyncAction } from "@/device/syncAction";

/** Phases in which FirmwareSession holds the DeviceLock. */
function firmwareOwnsDeck(phase: FirmwarePhase): boolean {
    return isFirmwareBusy(phase) || phase === "downloading";
}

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
    /** Profile and page the deck is displaying; cleared while disconnected or unknown. */
    const active = ref<ActiveState | null>(null);
    const loading = ref(false);
    const stale = ref(false);
    const deletingKey = ref<string | null>(null);
    const deletingPageId = ref<string | null>(null);

    const deletePorts: DeleteWithReferencesPorts = {
        async scan(query) {
            const result = await storageClient.scanReferences(query);
            return result.ok ? result.data : null;
        },
        async present(target, context, notesPromise) {
            const notes = await notesPromise;
            const full = withDeleteNotes(buildDeleteDialog(target, context()), notes);
            return confirm.ask({
                title: full.title,
                message: confirmationMessage(full),
                confirmLabel: full.confirmLabel,
                ...(full.cancelLabel === undefined ? {} : { cancelLabel: full.cancelLabel }),
                danger: full.danger,
            });
        },
        toast(level, message) {
            useAppStore().pushToast(level, message);
        },
    };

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
    const writeInput = computed(() => ({
        firmwareInstalling: firmware.presentation.installing,
        syncing: usb.syncing,
        connected: usb.connected,
        stale: stale.value,
    }));
    /** Why no deck write may start: a sync or a firmware update owns the deck. */
    const deckWriteBlockedReason = computed<string | undefined>(() =>
        readDeckWriteBlockedReason(writeInput.value),
    );
    const deleteDisabledReason = computed<string | undefined>(() =>
        readDeleteDisabledReason(writeInput.value),
    );
    const canDelete = computed(() => deleteDisabledReason.value === undefined);
    const syncProgress = computed(() => syncProgressView(usb.syncProgress));
    const syncAction = computed(() =>
        readSyncAction({
            connected: usb.connected,
            stale: stale.value,
            syncing: usb.syncing,
            updating: firmware.presentation.installing,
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
            if (!connected) {
                active.value = null;
                if (inventory.value.length > 0) {
                    stale.value = true;
                }
            }
        },
    );

    // Live active-state changes arrive unsolicited (`0xA1`); only apply them
    // while the deck is connected so a late event cannot present a stale page.
    on(eventChannels.usb, (payload) => {
        if (payload.type !== "active-state") {
            return;
        }
        active.value = usb.connected ? payload.active : null;
    });

    let refreshSeq = 0;

    /**
     * Pull one deck snapshot. The last accepted snapshot stays in place on any
     * failure, but the active state is cleared so no stale page is shown; only
     * the newest request may publish, so a late offline answer cannot
     * overwrite a newer live snapshot after a reconnect.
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
                active.value = null;
                stale.value = inventory.value.length > 0;
                return;
            }
            if (wasConnected && !usb.connected) {
                stale.value = inventory.value.length > 0;
                return;
            }
            snapshot.value = result.data;
            active.value = usb.connected ? (result.data.active ?? null) : null;
            stale.value = usb.connected ? false : inventory.value.length > 0;
        } finally {
            if (request === refreshSeq) {
                loading.value = false;
            }
        }
    }

    // A flash/update owns the deck until FirmwareSession releases DeviceLock.
    // The deck can reconnect during the return stage, so the reconnect refresh
    // is refused as busy; pull the snapshot again once the operation ends so
    // info, the stale banner and the active state catch up without a manual
    // refresh. Transitions within a running operation do not refresh.
    watch(
        () => firmware.state.phase,
        (phase, previous) => {
            if (!firmwareOwnsDeck(previous) || firmwareOwnsDeck(phase) || !usb.connected) {
                return;
            }
            void refresh();
        },
    );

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

    /** Context passed to the shared delete flow. */
    function deleteContext() {
        return {
            connected: usb.connected,
            activeProfile: profile.session.activeProfile,
        };
    }

    async function refreshAfterDelete(): Promise<boolean> {
        await refresh();
        return true;
    }

    /**
     * Remove one device-only file from the deck. The shared flow asks for
     * confirmation and reports the result; the library is not touched.
     */
    async function remove(row: InventoryRow): Promise<boolean> {
        if (row.kind !== "page" && row.kind !== "icon") {
            return false;
        }
        const request =
            row.kind === "page"
                ? { kind: "page" as const, profile: row.profile ?? "", id: row.pageId ?? "" }
                : { kind: "icon" as const, name: row.name };
        const result = await runDeleteWithReferences(
            {
                target: { kind: "device-file", row },
                context: deleteContext,
                blockedReason: deleteDisabledReason.value,
                call: async () => {
                    const response = await usbClient.deleteFile(request);
                    return response.ok
                        ? { kind: "device-file" as const, ok: true as const }
                        : {
                              kind: "device-file" as const,
                              ok: false as const,
                              error: response.error,
                          };
                },
                refresh: refreshAfterDelete,
                onCallStart: () => {
                    deletingKey.value = row.key;
                },
                onCallEnd: () => {
                    deletingKey.value = null;
                },
            },
            deletePorts,
        );
        return result.ok;
    }

    /**
     * Delete an icon through the main-process owner. A failed side leaves the
     * icon, its preview and its recent entry in place.
     */
    async function deleteIcon(name: string): Promise<boolean> {
        if (!icons.has(name)) {
            return false;
        }
        const result = await runDeleteWithReferences(
            {
                target: { kind: "icon", name },
                context: deleteContext,
                blockedReason: deckWriteBlockedReason.value,
                call: async () => ({
                    kind: "two-sided",
                    response: await deleteClient.icon(name),
                }),
                applyAftermath: () => icons.applyIconDeleted(name),
                refresh: refreshAfterDelete,
            },
            deletePorts,
        );
        return result.ok;
    }

    /**
     * Delete a page through the main-process owner. A failed side leaves the
     * page, its editor state and the inventory in place. A pending or in-flight
     * save is settled first so it cannot write the page back after the delete.
     */
    async function deletePage(id: string): Promise<boolean> {
        const profileName = profile.session.activeProfile;
        const pageMeta = profile.session.pages.find((page) => page.id === id);
        if (profileName === "" || pageMeta === undefined) {
            return false;
        }
        const displayName =
            id === profile.session.currentPageId
                ? (profile.editor.page.name ?? pageMeta.name)
                : pageMeta.name;
        deletingPageId.value = id;
        try {
            const result = await runDeleteWithReferences(
                {
                    target: {
                        kind: "page",
                        profile: profileName,
                        id,
                        ...(displayName === undefined ? {} : { name: displayName }),
                    },
                    context: deleteContext,
                    blockedReason: deckWriteBlockedReason.value,
                    settle: () => profile.intents.flushPending(),
                    call: async () => ({
                        kind: "two-sided",
                        response: await deleteClient.page(profileName, id),
                    }),
                    applyAftermath: () => profile.intents.applyPageDeleted(profileName, id),
                    refresh: refreshAfterDelete,
                },
                deletePorts,
            );
            return result.ok;
        } finally {
            deletingPageId.value = null;
        }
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
        const result = await runDeleteWithReferences(
            {
                target: { kind: "profile", name },
                context: deleteContext,
                blockedReason: deckWriteBlockedReason.value,
                settle: () => profile.intents.settleProfileWrites(name),
                call: async () => ({
                    kind: "two-sided",
                    response: await deleteClient.profile(name),
                }),
                applyAftermath: () => profile.intents.applyProfileDeleted(name),
                refresh: refreshAfterDelete,
            },
            deletePorts,
        );
        return result.ok;
    }

    return {
        snapshot,
        info,
        active,
        inventory,
        plan,
        planError,
        loading,
        stale,
        deletingKey,
        deletingPageId,
        summary,
        operations,
        plannedDeletions,
        plannedProfileRemovals,
        canDelete,
        deleteDisabledReason,
        deckWriteBlockedReason,
        profileDeleteBlockedReason,
        syncAction,
        syncProgress,
        refresh,
        syncNow,
        remove,
        deletePage,
        deleteIcon,
        deleteProfile,
    };
});
