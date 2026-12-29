<script setup lang="ts">
import { computed, onMounted } from "vue";
import { CheckCircle2, Download, Loader2, RefreshCw, TriangleAlert } from "@lucide/vue";
import Button from "@/components/ui/Button.vue";
import { useConfirmStore } from "@/stores/confirmStore";
import { useFirmwareStore } from "@/stores/firmwareStore";
import { useUsbStore } from "@/stores/usbStore";
import { boardLabel } from "@/device/boardLabel";

const confirm = useConfirmStore();
const usb = useUsbStore();
const firmware = useFirmwareStore();

const percent = computed(() => firmware.progress?.percent ?? 0);
const latestRelease = computed(() => firmware.state.release.latest);
const releaseStatus = computed(() => firmware.state.release.status);
const showProgress = computed(
    () =>
        firmware.isBusy ||
        firmware.state.phase === "downloading" ||
        firmware.state.phase === "done" ||
        firmware.state.error !== null,
);

const releaseMessage = computed(() => {
    switch (releaseStatus.value) {
        case "checking":
            return "Checking for the latest release…";
        case "no-deck":
            return "Connect the deck to check for updates.";
        case "available":
            return `Version ${latestRelease.value?.version ?? "of the firmware"} is available.`;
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
            return firmware.state.release.error?.message ?? "The update check failed. Try again.";
        default:
            return "Check for the latest stable release.";
    }
});

/** Why the update cannot start right now, besides firmware state. */
const updateBlockedReason = computed<string | undefined>(() => {
    if (!usb.connected) {
        return "Connect the deck to update its firmware.";
    }
    if (usb.syncing) {
        return "Wait for the sync to finish before updating the firmware.";
    }
    if (usb.transferring) {
        return "Wait for the file transfer to finish before updating the firmware.";
    }
    return undefined;
});

function releaseDate(value: string | null): string {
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

async function checkForUpdate(): Promise<void> {
    await firmware.checkForUpdate();
}

async function updateRelease(): Promise<void> {
    const release = latestRelease.value;
    if (release === null) {
        return;
    }
    const confirmed = await confirm.ask({
        title: `Update to firmware ${release.version}?`,
        message:
            `This downloads firmware ${release.version} and writes it to the deck. ` +
            "Profiles, pages, icons and the active page stay on the deck. " +
            "Do not unplug the deck while the update runs.",
        confirmLabel: "Update firmware",
        danger: true,
    });
    if (!confirmed) {
        return;
    }
    await firmware.installUpdate();
}

onMounted(() => {
    void firmware.refresh();
});
</script>

<template>
    <div class="firmware-section">
        <div class="card">
            <div class="card__header">
                <h2 class="card__title">Deck firmware</h2>
                <span class="badge" :class="usb.connected ? 'badge--success' : 'badge--warning'">
                    {{ usb.connected ? "Connected" : "Not connected" }}
                </span>
            </div>
            <p class="settings-section__intro">
                The version the deck reports for the firmware it is running.
            </p>
            <div class="about-grid">
                <div class="about-item">
                    <p class="about-item__label">Deck firmware version</p>
                    <p class="about-item__value">
                        {{ firmware.state.installedVersion || "—" }}
                    </p>
                </div>
                <div class="about-item">
                    <p class="about-item__label">Deck model</p>
                    <p class="about-item__value">{{ boardLabel(firmware.state.board) }}</p>
                </div>
            </div>
            <p v-if="!usb.connected" class="settings-section__intro settings-section__intro--after">
                Connect the deck to read its firmware version.
            </p>
        </div>

        <div v-if="showProgress" class="firmware-progress">
            <div class="firmware-progress__row">
                <span class="firmware-progress__stage">
                    <CheckCircle2
                        v-if="firmware.state.phase === 'done'"
                        :size="14"
                        class="firmware-progress__icon firmware-progress__icon--success"
                    />
                    <TriangleAlert
                        v-else-if="firmware.state.error !== null"
                        :size="14"
                        class="firmware-progress__icon firmware-progress__icon--error"
                    />
                    <Loader2 v-else :size="14" class="is-spinning" aria-hidden="true" />
                    <span v-if="firmware.state.phase === 'done'">
                        Firmware written. The deck is on
                        {{ firmware.state.installedVersion || "the new version" }}.
                    </span>
                    <span v-else-if="firmware.state.error !== null">
                        {{ firmware.state.error.message }}
                    </span>
                    <span v-else>{{ firmware.stageLabel }}</span>
                </span>
                <div class="firmware-progress__actions">
                    <span
                        v-if="firmware.state.phase === 'writing'"
                        class="firmware-progress__percent"
                    >
                        {{ percent }}%
                    </span>
                    <Button v-if="firmware.canCancel" size="sm" @click="firmware.cancel()">
                        Cancel
                    </Button>
                    <Button
                        v-else-if="firmware.canRetry"
                        size="sm"
                        variant="primary"
                        :loading="firmware.starting"
                        :disabled="firmware.isActive"
                        @click="firmware.retry()"
                    >
                        Retry
                    </Button>
                </div>
            </div>
            <div
                v-if="firmware.state.phase === 'writing'"
                class="progress"
                role="progressbar"
                aria-label="Firmware write progress"
                :aria-valuenow="percent"
                aria-valuemin="0"
                aria-valuemax="100"
            >
                <div class="progress__bar" :style="{ width: `${percent}%` }"></div>
            </div>
        </div>

        <div class="card">
            <div class="card__header">
                <h2 class="card__title">Firmware update</h2>
                <span
                    class="badge"
                    :class="`badge--${releaseStatus === 'error' ? 'error' : 'info'}`"
                >
                    {{ latestRelease ? `Latest ${latestRelease.version}` : "Latest release" }}
                </span>
            </div>
            <p class="settings-section__intro">
                The app checks the latest stable release when it starts and when you ask. Updates
                only move forward, and profiles, pages, icons and the active page stay on the deck.
            </p>
            <div class="about-grid">
                <div class="about-item">
                    <p class="about-item__label">Installed</p>
                    <p class="about-item__value">
                        {{ firmware.state.installedVersion || "—" }}
                    </p>
                </div>
                <div class="about-item">
                    <p class="about-item__label">Latest release</p>
                    <p class="about-item__value">{{ latestRelease?.version || "—" }}</p>
                </div>
                <div v-if="releaseDate(latestRelease?.publishedAt ?? null)" class="about-item">
                    <p class="about-item__label">Released</p>
                    <p class="about-item__value">
                        {{ releaseDate(latestRelease?.publishedAt ?? null) }}
                    </p>
                </div>
            </div>
            <p class="firmware-status">
                <Loader2
                    v-if="releaseStatus === 'checking'"
                    :size="14"
                    class="is-spinning"
                    aria-hidden="true"
                />
                <span>{{ releaseMessage }}</span>
                <a
                    v-if="firmware.updateAvailable && latestRelease"
                    :href="latestRelease.notesUrl"
                    target="_blank"
                    rel="noreferrer"
                >
                    Release notes
                </a>
            </p>
            <div class="settings-row">
                <div>
                    <p class="settings-row__label">Update</p>
                    <p class="settings-row__value">
                        {{
                            firmware.updateAvailable
                                ? (updateBlockedReason ??
                                  `Firmware ${latestRelease?.version} is ready to flash.`)
                                : "Check again to look for a newer release."
                        }}
                    </p>
                </div>
                <div class="settings-row__actions">
                    <Button
                        size="sm"
                        :loading="firmware.checking"
                        :disabled="firmware.isActive"
                        @click="checkForUpdate()"
                    >
                        <RefreshCw :size="14" />
                        <span>Check for updates</span>
                    </Button>
                    <Button v-if="firmware.checking" size="sm" @click="firmware.cancel()">
                        Cancel
                    </Button>
                    <Button
                        v-if="firmware.updateAvailable"
                        variant="primary"
                        size="sm"
                        :loading="firmware.starting"
                        :disabled="updateBlockedReason !== undefined || firmware.isActive"
                        @click="updateRelease()"
                    >
                        <Download :size="14" />
                        <span>Update to {{ latestRelease?.version }}</span>
                    </Button>
                </div>
            </div>
        </div>
    </div>
</template>
