<script setup lang="ts">
import { computed } from "vue";
import { CheckCircle2, Loader2, TriangleAlert } from "@lucide/vue";
import Button from "@/components/ui/Button.vue";
import { useFirmwareStore } from "@/stores/firmwareStore";

const firmware = useFirmwareStore();

const percent = computed(() => firmware.progress?.percent ?? 0);
const showProgress = computed(
    () =>
        firmware.isBusy ||
        firmware.state.phase === "downloading" ||
        firmware.state.phase === "done" ||
        firmware.state.error !== null,
);
</script>

<template>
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
                <span v-if="firmware.state.phase === 'writing'" class="firmware-progress__percent">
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
        <p v-if="firmware.installing" class="firmware-progress__note">
            An update is running. Do not unplug the deck.
        </p>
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
</template>
