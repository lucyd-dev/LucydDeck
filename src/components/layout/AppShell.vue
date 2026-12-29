<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, watch } from "vue";
import { useRoute } from "vue-router";
import { LayoutGrid, Plug, Settings as SettingsIcon, Usb, Zap } from "@lucide/vue";
import ConfirmDialog from "@/components/ui/ConfirmDialog.vue";
import Toast from "@/components/ui/Toast.vue";
import InspectorPanel from "@/components/inspector/InspectorPanel.vue";
import { TOP_LEVEL_VIEWS, viewShowsFirmwareUpdate } from "@/navigation";
import type { ViewName } from "@/navigation";
import { useAppStore } from "@/stores/appStore";
import { useConfirmStore } from "@/stores/confirmStore";
import { useFirmwareStore } from "@/stores/firmwareStore";
import { useProfileStore } from "@/stores/profileStore";
import { useUsbStore } from "@/stores/usbStore";
import type { Toast as ToastModel } from "@/stores/appStore";
import { NARROW_QUERY } from "@/layout";

const route = useRoute();
const app = useAppStore();
const confirm = useConfirmStore();
const firmware = useFirmwareStore();
const profile = useProfileStore();
const usb = useUsbStore();

const VIEW_ICONS: Record<ViewName, unknown> = {
    deck: LayoutGrid,
    plugins: Plug,
    device: Usb,
    settings: SettingsIcon,
};

const views = computed(() =>
    TOP_LEVEL_VIEWS.map((view) => ({
        ...view,
        icon: VIEW_ICONS[view.name],
        hasUpdateDot: viewShowsFirmwareUpdate(view.name, firmware.presentation.updateAvailable),
    })),
);

const showInspector = computed(
    () => route.meta.inspector === true && (!app.narrow || app.inspectorOpen),
);
const inspectorOverlay = computed(() => showInspector.value && app.narrow);

let media: MediaQueryList | null = null;

function onMediaChange(event: MediaQueryListEvent | MediaQueryList): void {
    app.setNarrow(event.matches);
}

function onWindowFocus(): void {
    void profile.intents.checkExternalChanges();
}

function runToastAction(toast: ToastModel): void {
    toast.action?.run();
    app.dismissToast(toast.id);
}

onMounted(() => {
    void profile.intents.init();
    void usb.refreshStatus();
    void firmware.checkForUpdate({ silent: true });
    media = window.matchMedia(NARROW_QUERY);
    onMediaChange(media);
    media.addEventListener("change", onMediaChange);
    window.addEventListener("focus", onWindowFocus);
});

onBeforeUnmount(() => {
    media?.removeEventListener("change", onMediaChange);
    window.removeEventListener("focus", onWindowFocus);
});

watch(
    () => route.fullPath,
    () => {
        if (app.narrow) {
            app.closeInspector();
        }
    },
);
</script>

<template>
    <div
        class="app-shell"
        :class="{
            'app-shell--with-inspector': showInspector,
            'app-shell--inspector-open': inspectorOverlay,
        }"
    >
        <aside class="sidebar">
            <div class="sidebar__brand">
                <span class="sidebar__brand-mark"><Zap :size="16" /></span>
                <span>LucydDeck</span>
            </div>

            <nav class="sidebar__views" aria-label="Main views">
                <RouterLink
                    v-for="view in views"
                    :key="view.name"
                    class="sidebar__view"
                    :class="{ 'sidebar__view--active': route.name === view.name }"
                    :to="view.to"
                    :aria-current="route.name === view.name ? 'page' : undefined"
                >
                    <component :is="view.icon" :size="18" aria-hidden="true" />
                    <span class="sidebar__view-label">{{ view.label }}</span>
                    <span v-if="view.hasUpdateDot" class="sr-only">
                        Firmware update available
                    </span>
                    <span
                        v-if="view.hasUpdateDot"
                        class="sidebar__view-dot"
                        aria-hidden="true"
                    ></span>
                </RouterLink>
            </nav>

            <div class="sidebar__body">
                <RouterView name="sidebar" />
            </div>

            <footer class="sidebar__footer">
                <button
                    class="device-chip"
                    :class="`device-chip--${app.deviceStatus.state}`"
                    type="button"
                    :disabled="usb.busy || firmware.presentation.installing"
                    :title="usb.connected ? 'Disconnect the deck' : 'Connect the deck'"
                    @click="usb.toggle()"
                >
                    <span class="device-chip__dot" aria-hidden="true"></span>
                    <span class="device-chip__label">{{ app.deviceStatus.label }}</span>
                </button>
            </footer>
        </aside>

        <main class="app-shell__content">
            <RouterView />
        </main>

        <button
            v-if="inspectorOverlay"
            class="app-shell__scrim"
            type="button"
            aria-label="Close inspector"
            @click="app.closeInspector()"
        ></button>

        <aside v-if="showInspector" class="app-shell__inspector">
            <InspectorPanel />
        </aside>

        <TransitionGroup tag="div" name="toast" class="app-shell__toasts" aria-live="polite">
            <Toast
                v-for="toast in app.toasts"
                :key="toast.id"
                :level="toast.level"
                :message="toast.message"
                :action-label="toast.action?.label"
                @dismiss="app.dismissToast(toast.id)"
                @action="runToastAction(toast)"
            />
        </TransitionGroup>

        <ConfirmDialog
            v-if="confirm.request !== null"
            :title="confirm.request.title"
            :message="confirm.request.message"
            :confirm-label="confirm.request.confirmLabel"
            :cancel-label="confirm.request.cancelLabel"
            :danger="confirm.request.danger"
            :return-focus="confirm.request.returnFocus"
            @confirm="confirm.answer(true)"
            @cancel="confirm.answer(false)"
        />
    </div>
</template>
