import { computed, ref, shallowRef, watch } from "vue";
import { defineStore } from "pinia";
import { FirmwareErrorCodes, idleFirmwareState, isFirmwareBusy } from "@shared/firmware";
import type {
    FirmwareCheckRequest,
    FirmwareErrorCode,
    FlashProgressPayload,
    FirmwareImageInfo,
    FirmwareState,
} from "@shared/firmware";
import { firmwareBusyToast, presentFirmware } from "@shared/firmwarePresentation";
import { eventChannels, on } from "@/ipc/events";
import { firmwareClient } from "@/ipc/client";
import { useAppStore } from "@/stores/appStore";
import { useUsbStore } from "@/stores/usbStore";

/**
 * Firmware section state. The main process owns the release check and the
 * flash; this store mirrors its state events and sends the user actions.
 */
export const useFirmwareStore = defineStore("firmware", () => {
    const state = shallowRef<FirmwareState>(idleFirmwareState());
    const progress = ref<FlashProgressPayload | null>(null);
    const picking = ref(false);
    const starting = ref(false);
    const usb = useUsbStore();

    const presentation = computed(() =>
        presentFirmware({
            state: state.value,
            progress: progress.value,
            connected: usb.connected,
            syncing: usb.syncing,
            transferring: usb.transferring,
            picking: picking.value,
            starting: starting.value,
        }),
    );

    function apply(next: FirmwareState): void {
        state.value = next;
        if (!isFirmwareBusy(next.phase)) {
            progress.value = null;
        }
    }

    function fail(message: string, code?: string): void {
        state.value = {
            ...state.value,
            phase: "error",
            error: { code: (code as FirmwareErrorCode) ?? FirmwareErrorCodes.Failed, message },
        };
    }

    function failWithToast(message: string, code?: string): void {
        useAppStore().pushToast("error", message);
        fail(message, code);
    }

    function failCheck(message: string, code?: string): void {
        state.value = {
            ...state.value,
            release: {
                ...state.value.release,
                status: "error",
                error: {
                    code: (code as FirmwareErrorCode) ?? FirmwareErrorCodes.Failed,
                    message,
                },
            },
        };
    }

    async function refresh(): Promise<void> {
        const result = await firmwareClient.state();
        if (result.ok) {
            apply(result.data);
        } else {
            fail(result.error, result.code);
        }
    }

    /** Ask for the newest stable release. A launch check stays quiet on failure. */
    async function checkForUpdate(request: FirmwareCheckRequest = {}): Promise<void> {
        const silent = request.silent === true;
        if (presentation.value.active) {
            return;
        }
        const result = await firmwareClient.check(silent ? { silent: true } : {});
        if (!result.ok) {
            if (silent) {
                settleSilentNoDeck();
                return;
            }
            useAppStore().pushToast("error", result.error);
            failCheck(result.error, result.code);
            return;
        }
        apply(result.data);
        if (silent) {
            settleSilentNoDeck();
        }
    }

    /**
     * The main process keeps the previous release on a failed silent check.
     * While the deck is connected, "no deck" is stale and must not leave the
     * Firmware section stuck in a checking state.
     */
    function settleSilentNoDeck(): void {
        if (!usb.connected) {
            return;
        }
        if (state.value.release.status === "no-deck") {
            state.value = {
                ...state.value,
                release: { ...state.value.release, status: "idle", error: null },
            };
        }
    }

    /**
     * A sync or a file transfer owns the deck. Firmware actions wait for it,
     * whether the user reaches them from Settings or another surface.
     */
    function refuseWhileDeckBusy(): boolean {
        const message = firmwareBusyToast({
            syncing: usb.syncing,
            transferring: usb.transferring,
        });
        if (message !== undefined) {
            useAppStore().pushToast("warning", message);
            return true;
        }
        return false;
    }

    /** Install the release the last successful check offered. */
    async function installUpdate(): Promise<boolean> {
        if (starting.value || presentation.value.active) {
            return false;
        }
        if (refuseWhileDeckBusy()) {
            return false;
        }
        starting.value = true;
        try {
            const result = await firmwareClient.update();
            if (!result.ok) {
                failWithToast(result.error, result.code);
                return false;
            }
            apply(result.data);
            return result.data.phase === "done";
        } finally {
            starting.value = false;
        }
    }

    /** Open the picker and validate; `null` when the user cancelled. */
    async function chooseLocal(): Promise<FirmwareImageInfo | null> {
        if (presentation.value.active || picking.value) {
            return null;
        }
        if (refuseWhileDeckBusy()) {
            return null;
        }
        picking.value = true;
        try {
            const result = await firmwareClient.flashLocal({});
            if (!result.ok) {
                failWithToast(result.error, result.code);
                return null;
            }
            if (result.data === null) {
                // The picker was cancelled; leave the previous state alone.
                return null;
            }
            apply(result.data);
            return result.data.image;
        } finally {
            picking.value = false;
        }
    }

    /** Start the confirmed local write. Returns false when it could not start. */
    async function flashLocal(image: FirmwareImageInfo): Promise<boolean> {
        if (starting.value) {
            return false;
        }
        if (refuseWhileDeckBusy()) {
            return false;
        }
        starting.value = true;
        try {
            const result = await firmwareClient.flashLocal({
                path: image.path,
                confirmed: true,
            });
            if (!result.ok) {
                failWithToast(result.error, result.code);
                return false;
            }
            if (result.data === null) {
                return false;
            }
            apply(result.data);
            return result.data.phase === "done";
        } finally {
            starting.value = false;
        }
    }

    /** Write again on the bootloader port kept from a failed write. */
    async function retry(): Promise<boolean> {
        if (starting.value || presentation.value.active || !presentation.value.canRetry) {
            return false;
        }
        if (refuseWhileDeckBusy()) {
            return false;
        }
        starting.value = true;
        try {
            const result = await firmwareClient.retry();
            if (!result.ok) {
                failWithToast(result.error, result.code);
                return false;
            }
            apply(result.data);
            return result.data.phase === "done";
        } finally {
            starting.value = false;
        }
    }

    async function cancel(): Promise<void> {
        const result = await firmwareClient.cancel();
        if (result.ok) {
            apply(result.data);
        }
    }

    // A deck that reappears refreshes its version and quietly checks the
    // latest release, so the Firmware section does not stay at "connect the
    // deck". A flash failure is recovery, not a new operation; the service
    // clears the stale error.
    watch(
        () => usb.connected,
        (connected) => {
            if (!connected || presentation.value.active) {
                return;
            }
            void (async () => {
                await refresh();
                if (usb.connected && !presentation.value.active) {
                    await checkForUpdate({ silent: true });
                }
            })();
        },
    );

    // Main-process pushes.
    on(eventChannels.firmwareState, (payload) => apply(payload));
    // Phase comes from `firmware:state`; progress only carries the numbers.
    on(eventChannels.flashProgress, (payload) => {
        progress.value = payload;
    });

    return {
        state,
        progress,
        picking,
        starting,
        presentation,
        refresh,
        checkForUpdate,
        installUpdate,
        chooseLocal,
        flashLocal,
        retry,
        cancel,
    };
});
