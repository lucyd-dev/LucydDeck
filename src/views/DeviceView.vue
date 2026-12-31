<script setup lang="ts">
import { computed, onMounted, watch, type Component } from "vue";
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
import type { InventoryKind, InventoryRow } from "@shared/inventory";
import Button from "@/components/ui/Button.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import LoadingState from "@/components/ui/LoadingState.vue";
import Tooltip from "@/components/ui/Tooltip.vue";
import FirmwareSection from "@/components/device/FirmwareSection.vue";
import HashValue from "@/components/device/HashValue.vue";
import InventoryDeleteButton from "@/components/device/InventoryDeleteButton.vue";
import { useSectionQuery } from "@/composables/useSectionQuery";
import { deviceHeaderView, deviceInfoView, filesView } from "@/device/deviceView";
import { reviewRows } from "@/device/review";
import { useDeviceStore } from "@/stores/deviceStore";
import { useFirmwareStore } from "@/stores/firmwareStore";
import { useUsbStore } from "@/stores/usbStore";
import { DEFAULT_DEVICE_SECTION, DEVICE_SECTION_IDS } from "@/views/deviceSections";

const usb = useUsbStore();
const device = useDeviceStore();
const firmware = useFirmwareStore();
const active = useSectionQuery("device", DEVICE_SECTION_IDS, DEFAULT_DEVICE_SECTION);

const header = computed(() =>
    deviceHeaderView({
        connected: usb.connected,
        stale: device.stale,
        loading: device.loading,
        usbBusy: usb.busy,
        syncing: usb.syncing,
        firmwareInstalling: firmware.presentation.installing,
        firmwareStageLabel: firmware.presentation.stageLabel,
        firmwareProgressPercent: firmware.presentation.progress.percent,
        syncAction: device.syncAction,
        syncProgress: device.syncProgress,
    }),
);
const info = computed(() =>
    deviceInfoView({
        info: device.info,
        active: device.active,
        connected: usb.connected,
        loading: device.loading,
    }),
);
const files = computed(() =>
    filesView({
        inventory: device.inventory,
        summary: device.summary,
        connected: usb.connected,
        deleteDisabledReason: device.deleteDisabledReason,
        deletingKey: device.deletingKey,
    }),
);
const review = computed(() =>
    reviewRows({
        plan: device.plan,
        planError: device.planError,
        summary: device.summary,
        library: device.snapshot?.library ?? { profiles: [], icons: [] },
    }),
);
function rowIcon(kind: InventoryKind): Component {
    if (kind === "profile") {
        return Folder;
    }
    return kind === "page" ? FileJson : ImageIcon;
}

function removeRow(row: InventoryRow): void {
    if (device.deleteDisabledReason !== undefined) {
        return;
    }
    void device.remove(row);
}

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
                <p class="view-header__subtitle">{{ header.subtitle }}</p>
            </div>
            <div class="view-header__actions">
                <Button
                    :variant="header.connect.variant"
                    :loading="header.connect.loading"
                    :disabled="header.connect.disabled"
                    @click="usb.toggle()"
                >
                    <Usb :size="14" />
                    <span>{{ header.connect.label }}</span>
                </Button>
                <Button
                    :disabled="header.refresh.disabled"
                    :loading="header.refresh.loading"
                    @click="device.refresh()"
                >
                    <RefreshCw :size="14" />
                    <span>Refresh</span>
                </Button>
                <div class="device-sync">
                    <template v-if="header.firmwareProgress">
                        <span
                            class="progress"
                            role="progressbar"
                            :aria-valuenow="header.firmwareProgress.percent"
                            aria-valuemin="0"
                            aria-valuemax="100"
                            :aria-label="header.firmwareProgress.ariaLabel"
                        >
                            <span
                                class="progress__bar"
                                :style="{ width: `${header.firmwareProgress.percent}%` }"
                            ></span>
                        </span>
                        <span class="progress-label">{{ header.firmwareProgress.label }}</span>
                    </template>
                    <template v-else-if="header.syncProgress">
                        <span
                            class="progress"
                            role="progressbar"
                            :aria-valuenow="header.syncProgress.percent"
                            aria-valuemin="0"
                            aria-valuemax="100"
                            :aria-label="header.syncProgress.ariaLabel"
                        >
                            <span
                                class="progress__bar"
                                :style="{ width: `${header.syncProgress.percent}%` }"
                            ></span>
                        </span>
                        <span class="progress-label">{{ header.syncProgress.label }}</span>
                    </template>
                    <Tooltip v-else :text="header.syncAction.hint" placement="bottom" align="end">
                        <Button
                            variant="primary"
                            :disabled="header.syncAction.disabled"
                            @click="device.syncNow()"
                        >
                            <Upload :size="14" />
                            <span>{{ header.syncAction.label }}</span>
                        </Button>
                    </Tooltip>
                </div>
            </div>
        </header>

        <div v-if="header.staleBanner" class="device-banner">
            <AlertTriangle :size="15" />
            <span>{{ header.staleBanner }}</span>
        </div>

        <template v-if="active === 'info'">
            <div class="card">
                <div class="card__header">
                    <h2 class="card__title"><Cpu :size="15" /> {{ info.title }}</h2>
                    <span class="badge" :class="`badge--${info.statusBadge.tone}`">
                        {{ info.statusBadge.label }}
                    </span>
                </div>

                <LoadingState v-if="info.showLoading" compact :label="info.loadingLabel" />

                <template v-else-if="device.info">
                    <div class="info-grid">
                        <div v-for="row in info.rows" :key="row.key" class="info-item">
                            <p class="info-item__label">{{ row.label }}</p>
                            <p class="info-item__value">{{ row.value }}</p>
                        </div>
                    </div>
                </template>

                <EmptyState
                    v-else
                    :icon="Usb"
                    :title="info.empty?.title ?? ''"
                    :description="info.empty?.description ?? ''"
                    compact
                />
            </div>
        </template>

        <template v-else-if="active === 'files'">
            <div class="card">
                <div class="card__header">
                    <h2 class="card__title">{{ files.title }}</h2>
                    <span class="badge">{{ files.countLabel }}</span>
                </div>
                <p class="settings-section__intro">{{ files.subtitle }}</p>

                <div class="inventory-toolbar">
                    <template v-for="badge in files.summaryBadges" :key="badge.key">
                        <span v-if="badge.visible" class="badge" :class="`badge--${badge.tone}`">
                            {{ badge.label }}
                        </span>
                    </template>
                </div>

                <div v-if="device.inventory.length > 0" class="inventory-row inventory-row--head">
                    <span aria-hidden="true"></span>
                    <span></span>
                    <span class="hash">{{ files.columns.library }}</span>
                    <span class="hash">{{ files.columns.deck }}</span>
                    <span></span>
                    <span></span>
                </div>

                <EmptyState
                    v-if="device.inventory.length === 0"
                    :title="files.empty.title"
                    :description="files.empty.description"
                    compact
                />

                <template v-else>
                    <div
                        v-for="group in files.profileGroups"
                        :key="group.key"
                        class="inventory-group"
                    >
                        <p class="inventory-group__title">{{ files.profileGroupTitle }}</p>
                        <div
                            v-for="row in [group.profile, ...group.pages]"
                            :key="row.key"
                            class="inventory-row"
                            :class="`inventory-row--${row.kind}`"
                        >
                            <component
                                :is="rowIcon(row.kind)"
                                :size="14"
                                class="inventory-row__meta"
                            />
                            <span class="inventory-row__name">
                                <span class="inventory-row__name-text">{{ row.name }}</span>
                            </span>
                            <HashValue :value="row.row.localHash" side="local" />
                            <HashValue :value="row.row.deviceHash" side="device" />
                            <span class="badge" :class="`badge--${row.stateTone}`">
                                {{ row.stateLabel }}
                            </span>
                            <span class="inventory-row__actions">
                                <InventoryDeleteButton
                                    v-if="row.deletable"
                                    :label="row.deleteLabel"
                                    :tooltip="row.deleteTooltip"
                                    :disabled="row.deleteDisabled"
                                    :deleting="row.deleting"
                                    @delete="removeRow(row.row)"
                                />
                            </span>
                        </div>
                    </div>

                    <div class="inventory-group">
                        <p class="inventory-group__title">{{ files.iconGroupTitle }}</p>
                        <EmptyState
                            v-if="files.iconRows.length === 0"
                            :title="files.iconEmpty.title"
                            :description="files.iconEmpty.description"
                            compact
                        />
                        <template v-else>
                            <div
                                v-for="row in files.iconRows"
                                :key="row.key"
                                class="inventory-row"
                                :class="`inventory-row--${row.kind}`"
                            >
                                <component
                                    :is="rowIcon(row.kind)"
                                    :size="14"
                                    class="inventory-row__meta"
                                />
                                <span class="inventory-row__name">
                                    <span class="inventory-row__name-text">{{ row.name }}</span>
                                </span>
                                <HashValue :value="row.row.localHash" side="local" />
                                <HashValue :value="row.row.deviceHash" side="device" />
                                <span class="badge" :class="`badge--${row.stateTone}`">
                                    {{ row.stateLabel }}
                                </span>
                                <span class="inventory-row__actions">
                                    <InventoryDeleteButton
                                        v-if="row.deletable"
                                        :label="row.deleteLabel"
                                        :tooltip="row.deleteTooltip"
                                        :disabled="row.deleteDisabled"
                                        :deleting="row.deleting"
                                        @delete="removeRow(row.row)"
                                    />
                                </span>
                            </div>
                        </template>
                    </div>

                    <p v-if="files.deviceOnlyNote" class="review-footer__note">
                        {{ files.deviceOnlyNote }}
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
                    <h2 class="card__title">{{ review.title }}</h2>
                    <span class="badge" :class="`badge--${review.badge.tone}`">
                        {{ review.badge.label }}
                    </span>
                </div>

                <EmptyState
                    v-if="review.empty"
                    :icon="RefreshCw"
                    :title="review.empty.title"
                    :description="review.empty.description"
                    compact
                />

                <template v-else>
                    <div class="review-groups">
                        <div v-for="group in review.groups" :key="group.id" class="review-group">
                            <p class="review-group__label">{{ group.label }}</p>
                            <p class="review-group__count">{{ group.count }}</p>
                            <ul v-if="group.rows.length > 0" class="review-list">
                                <li v-for="row in group.rows" :key="row.key">{{ row.text }}</li>
                            </ul>
                        </div>
                    </div>

                    <div
                        v-for="warning in review.warnings"
                        :key="warning.id"
                        class="device-banner"
                        style="margin-top: var(--space-md)"
                    >
                        <AlertTriangle :size="15" />
                        <span>{{ warning.text }}</span>
                    </div>

                    <div class="review-footer">
                        <div class="review-footer__note">
                            <p>
                                {{ review.footer?.matchNote }}
                                <template v-if="review.footer?.removalNote">
                                    {{ review.footer.removalNote }}
                                </template>
                            </p>
                            <p v-if="review.footer?.renameNote">
                                {{ review.footer.renameNote }}
                            </p>
                            <p v-if="review.footer?.activeProfile">
                                {{ review.footer.activeProfile.prefix
                                }}<strong>{{ review.footer.activeProfile.profile }}</strong
                                >{{ review.footer.activeProfile.suffix }}
                            </p>
                        </div>
                        <template v-if="usb.syncing">
                            <span
                                class="progress"
                                role="progressbar"
                                :aria-valuenow="device.syncProgress.percent"
                                aria-valuemin="0"
                                aria-valuemax="100"
                            >
                                <span
                                    class="progress__bar"
                                    :style="{ width: `${device.syncProgress.percent}%` }"
                                ></span>
                            </span>
                            <span class="progress-label">{{ device.syncProgress.label }}</span>
                        </template>
                    </div>
                </template>
            </div>
        </template>
    </section>
</template>
