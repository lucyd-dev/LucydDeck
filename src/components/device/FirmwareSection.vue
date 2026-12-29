<script setup lang="ts">
import { computed, onMounted } from "vue";
import { Download, Loader2, RefreshCw } from "@lucide/vue";
import FirmwareProgress from "@/components/device/FirmwareProgress.vue";
import Button from "@/components/ui/Button.vue";
import { useConfirmStore } from "@/stores/confirmStore";
import { useFirmwareStore } from "@/stores/firmwareStore";

const confirm = useConfirmStore();
const firmware = useFirmwareStore();
const view = computed(() => firmware.presentation);

async function checkForUpdate(): Promise<void> {
    await firmware.checkForUpdate();
}

async function updateRelease(): Promise<void> {
    const copy = view.value.update.confirmation;
    if (copy === null) {
        return;
    }
    const confirmed = await confirm.ask(copy);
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
                <span class="badge" :class="`badge--${view.deck.badgeTone}`">
                    {{ view.deck.badgeLabel }}
                </span>
            </div>
            <p class="settings-section__intro">
                The version the deck reports for the firmware it is running.
            </p>
            <div class="about-grid">
                <div class="about-item">
                    <p class="about-item__label">Deck firmware version</p>
                    <p class="about-item__value">{{ view.deck.installedVersion }}</p>
                </div>
                <div class="about-item">
                    <p class="about-item__label">Deck model</p>
                    <p class="about-item__value">{{ view.deck.modelLabel }}</p>
                </div>
            </div>
            <p
                v-if="view.deck.connectionHint"
                class="settings-section__intro settings-section__intro--after"
            >
                {{ view.deck.connectionHint }}
            </p>
        </div>

        <FirmwareProgress />

        <div class="card">
            <div class="card__header">
                <h2 class="card__title">Firmware update</h2>
                <span class="badge" :class="`badge--${view.release.badgeTone}`">
                    {{ view.release.badgeLabel }}
                </span>
            </div>
            <p class="settings-section__intro">
                The app checks the latest stable release when it starts and when you ask. Updates
                only move forward, and profiles, pages, icons and the active page stay on the deck.
            </p>
            <div class="about-grid">
                <div class="about-item">
                    <p class="about-item__label">Installed</p>
                    <p class="about-item__value">{{ view.deck.installedVersion }}</p>
                </div>
                <div class="about-item">
                    <p class="about-item__label">Latest release</p>
                    <p class="about-item__value">{{ view.release.latestVersion || "—" }}</p>
                </div>
                <div v-if="view.release.publishedAtLabel" class="about-item">
                    <p class="about-item__label">Released</p>
                    <p class="about-item__value">{{ view.release.publishedAtLabel }}</p>
                </div>
            </div>
            <p class="firmware-status">
                <Loader2
                    v-if="view.release.status === 'checking'"
                    :size="14"
                    class="is-spinning"
                    aria-hidden="true"
                />
                <span>{{ view.release.message }}</span>
                <a
                    v-if="view.update.available && view.release.notesUrl"
                    :href="view.release.notesUrl"
                    target="_blank"
                    rel="noreferrer"
                >
                    Release notes
                </a>
            </p>
            <div v-if="!view.installing" class="settings-row">
                <div>
                    <p class="settings-row__label">Update</p>
                    <p class="settings-row__value">{{ view.update.actionNote }}</p>
                </div>
                <div class="settings-row__actions">
                    <Button
                        size="sm"
                        :loading="view.update.checkLoading"
                        :disabled="!view.update.canCheck"
                        @click="checkForUpdate()"
                    >
                        <RefreshCw :size="14" />
                        <span>{{ view.update.checkLabel }}</span>
                    </Button>
                    <Button v-if="view.update.showCancel" size="sm" @click="firmware.cancel()">
                        {{ view.update.cancelLabel }}
                    </Button>
                    <Button
                        v-if="view.update.available"
                        variant="primary"
                        size="sm"
                        :loading="view.update.buttonLoading"
                        :disabled="view.update.buttonDisabled"
                        @click="updateRelease()"
                    >
                        <Download :size="14" />
                        <span>{{ view.update.buttonLabel }}</span>
                    </Button>
                </div>
            </div>
        </div>
    </div>
</template>
