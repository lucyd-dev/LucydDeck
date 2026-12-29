<script setup lang="ts">
import { computed, onMounted, watch } from "vue";
import {
    AlertTriangle,
    Cpu,
    FileJson,
    Folder,
    Image as ImageIcon,
    RefreshCw,
    Upload,
    Usb,
} from "@lucide/vue";
import { pageLabel } from "@shared/pages";
import Button from "@/components/ui/Button.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import LoadingState from "@/components/ui/LoadingState.vue";
import Tooltip from "@/components/ui/Tooltip.vue";
import FirmwareSection from "@/components/device/FirmwareSection.vue";
import HashValue from "@/components/device/HashValue.vue";
import InventoryDeleteButton from "@/components/device/InventoryDeleteButton.vue";
import { useSectionQuery } from "@/composables/useSectionQuery";
import type { InventoryRow, InventoryState } from "@/device/inventory";
import { useConfirmStore } from "@/stores/confirmStore";
import { useDeviceStore } from "@/stores/deviceStore";
import { useFirmwareStore } from "@/stores/firmwareStore";
import { useUsbStore } from "@/stores/usbStore";
import { boardLabel } from "@/device/boardLabel";
import { reviewEmptyState } from "@/views/deviceReview";
import { DEFAULT_DEVICE_SECTION, DEVICE_SECTION_IDS } from "@/views/deviceSections";

const confirm = useConfirmStore();
const usb = useUsbStore();
const device = useDeviceStore();
const firmware = useFirmwareStore();
const active = useSectionQuery("device", DEVICE_SECTION_IDS, DEFAULT_DEVICE_SECTION);

const profileGroups = computed(() =>
    device.inventory
        .filter((row) => row.kind === "profile")
        .map((profile) => ({
            profile,
            pages: device.inventory.filter(
                (row) => row.kind === "page" && row.profile === profile.name,
            ),
        })),
);
const iconRows = computed(() => device.inventory.filter((row) => row.kind === "icon"));

const planOperations = computed(() => device.operations);
const reviewEmpty = computed(() => reviewEmptyState(device.planError));
const deviceOnlyCount = computed(
    () =>
        device.inventory.filter((row) => row.kind !== "profile" && row.state === "device-only")
            .length,
);

const STATE_LABEL: Record<InventoryState, string> = {
    "in-sync": "In sync",
    "local-only": "Only in library",
    "device-only": "Only on deck",
    "out-of-sync": "Changed",
};

const STATE_TONE: Record<InventoryState, string> = {
    "in-sync": "success",
    "local-only": "warning",
    "device-only": "info",
    "out-of-sync": "error",
};

function formatSpace(kb: number): string {
    return kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`;
}

function rowIcon(row: InventoryRow) {
    if (row.kind === "profile") {
        return Folder;
    }
    return row.kind === "page" ? FileJson : ImageIcon;
}

function isDeletableRow(row: InventoryRow): boolean {
    return row.kind !== "profile" && row.state === "device-only";
}

async function removeRow(row: InventoryRow): Promise<void> {
    if (!isDeletableRow(row) || device.deleteDisabledReason !== undefined) {
        return;
    }
    const confirmed = await confirm.ask({
        title: "Delete from deck",
        message: `Delete "${row.name}" from the deck? Your library is not changed.`,
        confirmLabel: "Delete from deck",
        danger: true,
    });
    if (confirmed) {
        await device.remove(row);
    }
}

function reviewNames(items: Array<{ name?: string; profile?: string; id?: string }>): string[] {
    return items.map((item) =>
        item.profile !== undefined && item.id !== undefined
            ? `${item.profile} / ${pageLabel(item.id)}`
            : (item.name ?? ""),
    );
}

const plannedRemovalNames = computed(() => {
    if (device.plan === null) {
        return [];
    }
    return [
        ...reviewNames(device.plan.pagesToDelete),
        ...reviewNames(device.plan.iconsToDelete),
        ...device.plan.profilesToDelete.map((name) => `Profile “${name}”`),
    ];
});

onMounted(() => {
    void device.refresh();
});

watch(
    () => usb.connected,
    (connected) => {
        if (connected) {
            void device.refresh();
        }
    },
);
</script>

<template>
    <section class="view">
        <header class="view-header">
            <div>
                <h1 class="view-header__title">Device</h1>
                <p class="view-header__subtitle">
                    {{ usb.connected ? "Deck connected" : "No deck connected" }}
                </p>
            </div>
            <div class="view-header__actions">
                <Button
                    :variant="usb.connected ? 'secondary' : 'primary'"
                    :loading="usb.busy"
                    :disabled="firmware.installing"
                    @click="usb.toggle()"
                >
                    <Usb :size="14" />
                    <span>{{ usb.connected ? "Disconnect" : "Connect" }}</span>
                </Button>
                <Button
                    :disabled="
                        !usb.connected || device.loading || firmware.installing || usb.syncing
                    "
                    :loading="device.loading"
                    @click="device.refresh()"
                >
                    <RefreshCw :size="14" />
                    <span>Refresh</span>
                </Button>
                <div class="device-sync">
                    <template v-if="firmware.installing">
                        <span
                            class="progress"
                            role="progressbar"
                            :aria-valuenow="firmware.progress?.percent ?? 0"
                            aria-valuemin="0"
                            aria-valuemax="100"
                            aria-label="Firmware update progress"
                        >
                            <span
                                class="progress__bar"
                                :style="{ width: `${firmware.progress?.percent ?? 0}%` }"
                            ></span>
                        </span>
                        <span class="progress-label">
                            {{ firmware.stageLabel || "Updating the firmware…" }}
                        </span>
                    </template>
                    <template v-else-if="usb.syncing">
                        <span
                            class="progress"
                            role="progressbar"
                            :aria-valuenow="usb.syncProgress?.percent ?? 0"
                            aria-valuemin="0"
                            aria-valuemax="100"
                            aria-label="Sync progress"
                        >
                            <span
                                class="progress__bar"
                                :style="{ width: `${usb.syncProgress?.percent ?? 0}%` }"
                            ></span>
                        </span>
                        <span class="progress-label">
                            {{ usb.syncProgress?.message ?? usb.syncProgress?.phase ?? "Syncing…" }}
                        </span>
                    </template>
                    <Tooltip v-else :text="device.syncAction.hint" placement="bottom" align="end">
                        <Button
                            variant="primary"
                            :disabled="device.syncAction.disabled"
                            @click="device.syncNow()"
                        >
                            <Upload :size="14" />
                            <span>{{ device.syncAction.label }}</span>
                        </Button>
                    </Tooltip>
                </div>
            </div>
        </header>

        <div v-if="device.stale" class="device-banner">
            <AlertTriangle :size="15" />
            <span>
                The deck disconnected. Showing the last files from this session. Reconnect and
                refresh to sync or delete files again.
            </span>
        </div>

        <template v-if="active === 'info'">
            <div class="card">
                <div class="card__header">
                    <h2 class="card__title"><Cpu :size="15" /> Deck information</h2>
                    <span
                        class="badge"
                        :class="usb.connected ? 'badge--success' : 'badge--warning'"
                    >
                        {{ usb.connected ? "Connected" : "Disconnected" }}
                    </span>
                </div>

                <LoadingState
                    v-if="device.loading && !device.info"
                    compact
                    label="Loading deck information…"
                />

                <template v-else-if="device.info">
                    <div class="info-grid">
                        <div class="info-item">
                            <p class="info-item__label">Deck firmware version</p>
                            <p class="info-item__value">{{ device.info.firmwareVersion || "—" }}</p>
                        </div>
                        <div class="info-item">
                            <p class="info-item__label">Deck model</p>
                            <p class="info-item__value">{{ boardLabel(device.info.board) }}</p>
                        </div>
                        <div class="info-item">
                            <p class="info-item__label">Free space</p>
                            <p class="info-item__value">
                                {{ formatSpace(device.info.freeSpaceKb) }}
                            </p>
                        </div>
                    </div>
                </template>

                <EmptyState
                    v-else
                    :icon="Usb"
                    :title="usb.connected ? 'No deck information yet' : 'No deck connected'"
                    :description="
                        usb.connected
                            ? 'Refresh to read the firmware version, deck model and free space.'
                            : 'Connect the deck to read its firmware version, deck model and free space.'
                    "
                    compact
                />
            </div>
        </template>

        <template v-else-if="active === 'files'">
            <div class="card">
                <div class="card__header">
                    <h2 class="card__title">Files on the deck</h2>
                    <span class="badge">{{ device.inventory.length }} items</span>
                </div>
                <p class="settings-section__intro">
                    Every profile, page and icon on the deck, compared with your library.
                </p>

                <div class="inventory-toolbar">
                    <span class="badge badge--success">{{ device.summary.inSync }} in sync</span>
                    <span class="badge badge--warning">
                        {{ device.summary.localOnly }} only in library
                    </span>
                    <span class="badge badge--info">
                        {{ device.summary.deviceOnly }} only on deck
                    </span>
                    <span v-if="device.summary.outOfSync > 0" class="badge badge--error">
                        {{ device.summary.outOfSync }} changed
                    </span>
                </div>

                <div v-if="device.inventory.length > 0" class="inventory-row inventory-row--head">
                    <span aria-hidden="true"></span>
                    <span></span>
                    <span class="hash">Library copy</span>
                    <span class="hash">Deck copy</span>
                    <span></span>
                    <span></span>
                </div>

                <EmptyState
                    v-if="device.inventory.length === 0"
                    title="No deck files yet"
                    :description="
                        usb.connected
                            ? 'Refresh to compare the deck with your library.'
                            : 'Connect the deck to see its profiles, pages and icons.'
                    "
                    compact
                />

                <template v-else>
                    <div
                        v-for="group in profileGroups"
                        :key="group.profile.key"
                        class="inventory-group"
                    >
                        <p class="inventory-group__title">Profiles</p>
                        <div
                            v-for="row in [group.profile, ...group.pages]"
                            :key="row.key"
                            class="inventory-row"
                            :class="`inventory-row--${row.kind}`"
                        >
                            <component :is="rowIcon(row)" :size="14" class="inventory-row__meta" />
                            <span class="inventory-row__name">
                                <span class="inventory-row__name-text">{{ row.name }}</span>
                            </span>
                            <HashValue :value="row.localHash" side="local" />
                            <HashValue :value="row.deviceHash" side="device" />
                            <span class="badge" :class="`badge--${STATE_TONE[row.state]}`">
                                {{ STATE_LABEL[row.state] }}
                            </span>
                            <span class="inventory-row__actions">
                                <InventoryDeleteButton
                                    v-if="isDeletableRow(row)"
                                    :row="row"
                                    :disabled-reason="device.deleteDisabledReason"
                                    :deleting="device.deletingKey === row.key"
                                    @delete="removeRow(row)"
                                />
                            </span>
                        </div>
                    </div>

                    <div class="inventory-group">
                        <p class="inventory-group__title">Icons</p>
                        <EmptyState
                            v-if="iconRows.length === 0"
                            title="No icons"
                            description="Import icons while editing a key to use them on the deck."
                            compact
                        />
                        <template v-else>
                            <div
                                v-for="row in iconRows"
                                :key="row.key"
                                class="inventory-row"
                                :class="`inventory-row--${row.kind}`"
                            >
                                <component
                                    :is="rowIcon(row)"
                                    :size="14"
                                    class="inventory-row__meta"
                                />
                                <span class="inventory-row__name">
                                    <span class="inventory-row__name-text">{{ row.name }}</span>
                                </span>
                                <HashValue :value="row.localHash" side="local" />
                                <HashValue :value="row.deviceHash" side="device" />
                                <span class="badge" :class="`badge--${STATE_TONE[row.state]}`">
                                    {{ STATE_LABEL[row.state] }}
                                </span>
                                <span class="inventory-row__actions">
                                    <InventoryDeleteButton
                                        v-if="isDeletableRow(row)"
                                        :row="row"
                                        :disabled-reason="device.deleteDisabledReason"
                                        :deleting="device.deletingKey === row.key"
                                        @delete="removeRow(row)"
                                    />
                                </span>
                            </div>
                        </template>
                    </div>

                    <p v-if="deviceOnlyCount > 0" class="review-footer__note">
                        {{ deviceOnlyCount }}
                        {{ deviceOnlyCount === 1 ? "file exists" : "files exist" }} only on the
                        deck.
                        <template v-if="device.deleteDisabledReason">
                            {{ device.deleteDisabledReason }}
                        </template>
                        <template v-else>
                            Delete them here, or let the next sync remove them.
                        </template>
                    </p>
                </template>
            </div>
        </template>

        <template v-else-if="active === 'firmware'">
            <FirmwareSection />
        </template>

        <template v-else>
            <div class="card">
                <div class="card__header">
                    <h2 class="card__title">Review changes</h2>
                    <span
                        class="badge"
                        :class="planOperations === 0 ? 'badge--success' : 'badge--info'"
                    >
                        {{ planOperations }} {{ planOperations === 1 ? "change" : "changes" }}
                    </span>
                </div>

                <EmptyState
                    v-if="device.plan === null"
                    :icon="RefreshCw"
                    :title="reviewEmpty.title"
                    :description="reviewEmpty.description"
                    compact
                />

                <template v-else>
                    <div class="review-groups">
                        <div class="review-group">
                            <p class="review-group__label">Profiles to create</p>
                            <p class="review-group__count">
                                {{ device.plan.profilesToCreate.length }}
                            </p>
                            <ul v-if="device.plan.profilesToCreate.length > 0" class="review-list">
                                <li v-for="name in device.plan.profilesToCreate" :key="name">
                                    {{ name }}
                                </li>
                            </ul>
                        </div>
                        <div class="review-group">
                            <p class="review-group__label">Profiles to rename</p>
                            <p class="review-group__count">
                                {{ device.plan.profileRenames.length }}
                            </p>
                            <ul v-if="device.plan.profileRenames.length > 0" class="review-list">
                                <li v-for="rename in device.plan.profileRenames" :key="rename.from">
                                    {{ rename.from }} → {{ rename.to }}
                                </li>
                            </ul>
                        </div>
                        <div class="review-group">
                            <p class="review-group__label">Pages to send</p>
                            <p class="review-group__count">
                                {{ device.plan.pagesToUpload.length }}
                            </p>
                            <ul v-if="device.plan.pagesToUpload.length > 0" class="review-list">
                                <li
                                    v-for="name in reviewNames(device.plan.pagesToUpload)"
                                    :key="name"
                                >
                                    {{ name }}
                                </li>
                            </ul>
                        </div>
                        <div class="review-group">
                            <p class="review-group__label">Icons to send</p>
                            <p class="review-group__count">
                                {{ device.plan.iconsToUpload.length }}
                            </p>
                            <ul v-if="device.plan.iconsToUpload.length > 0" class="review-list">
                                <li
                                    v-for="name in reviewNames(device.plan.iconsToUpload)"
                                    :key="name"
                                >
                                    {{ name }}
                                </li>
                            </ul>
                        </div>
                        <div class="review-group">
                            <p class="review-group__label">Files and profiles to remove</p>
                            <p class="review-group__count">
                                {{ device.plannedDeletions }}
                            </p>
                            <ul v-if="device.plannedDeletions > 0" class="review-list">
                                <li v-for="name in plannedRemovalNames" :key="name">
                                    {{ name }}
                                </li>
                            </ul>
                        </div>
                    </div>

                    <div
                        v-if="device.plan.profileRenameFallback"
                        class="device-banner"
                        style="margin-top: var(--space-md)"
                    >
                        <AlertTriangle :size="15" />
                        <span>{{ device.plan.profileRenameFallback }}</span>
                    </div>

                    <div
                        v-if="device.plan.missingIcons.length > 0"
                        class="device-banner"
                        style="margin-top: var(--space-md)"
                    >
                        <AlertTriangle :size="15" />
                        <span>
                            Missing icons: {{ reviewNames(device.plan.missingIcons).join(", ") }}.
                            Add them in Deck before syncing the pages that use them.
                        </span>
                    </div>

                    <div
                        v-if="device.plan.missingPluginCommands.length > 0"
                        class="device-banner"
                        style="margin-top: var(--space-md)"
                    >
                        <AlertTriangle :size="15" />
                        <span>
                            Some steps on your pages belong to a plugin that is not installed,
                            disabled or not running. Those steps do nothing until the plugin is
                            available.
                        </span>
                    </div>

                    <div class="review-footer">
                        <div class="review-footer__note">
                            <p>
                                {{ device.summary.inSync }}
                                {{
                                    device.summary.inSync === 1
                                        ? "item already matches"
                                        : "items already match"
                                }}
                                and stay untouched.
                                <template v-if="device.plannedDeletions > 0">
                                    {{ device.plannedDeletions }}
                                    {{ device.plannedDeletions === 1 ? "item" : "items" }} that
                                    {{ device.plannedDeletions === 1 ? "is" : "are" }} only on the
                                    deck {{ device.plannedDeletions === 1 ? "is" : "are" }} removed
                                    by this sync.
                                </template>
                            </p>
                            <p v-if="device.plan.profileRenames.length > 0">
                                The deck profile is renamed in place, so its pages stay intact.
                            </p>
                            <p v-if="device.plan.setActiveProfile">
                                The deck switches to profile
                                <strong>{{ device.plan.setActiveProfile }}</strong> after the sync.
                            </p>
                        </div>
                        <template v-if="usb.syncing">
                            <span
                                class="progress"
                                role="progressbar"
                                :aria-valuenow="usb.syncProgress?.percent ?? 0"
                                aria-valuemin="0"
                                aria-valuemax="100"
                            >
                                <span
                                    class="progress__bar"
                                    :style="{ width: `${usb.syncProgress?.percent ?? 0}%` }"
                                ></span>
                            </span>
                            <span class="progress-label">
                                {{
                                    usb.syncProgress?.message ??
                                    usb.syncProgress?.phase ??
                                    "Syncing…"
                                }}
                            </span>
                        </template>
                    </div>
                </template>
            </div>
        </template>
    </section>
</template>
