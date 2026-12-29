<script setup lang="ts">
import { computed } from "vue";
import { CheckCircle2, Loader2, TriangleAlert } from "@lucide/vue";
import Button from "@/components/ui/Button.vue";
import { useFirmwareStore } from "@/stores/firmwareStore";

const firmware = useFirmwareStore();
const view = computed(() => firmware.presentation.progress);
</script>

<template>
    <div v-if="view.visible" class="firmware-progress">
        <div class="firmware-progress__row">
            <span class="firmware-progress__stage">
                <CheckCircle2
                    v-if="view.stageKind === 'done'"
                    :size="14"
                    class="firmware-progress__icon firmware-progress__icon--success"
                />
                <TriangleAlert
                    v-else-if="view.stageKind === 'error'"
                    :size="14"
                    class="firmware-progress__icon firmware-progress__icon--error"
                />
                <Loader2 v-else :size="14" class="is-spinning" aria-hidden="true" />
                <span>{{ view.stageText }}</span>
            </span>
            <div class="firmware-progress__actions">
                <span v-if="view.showPercent" class="firmware-progress__percent">
                    {{ view.percent }}%
                </span>
                <Button v-if="view.canCancel" size="sm" @click="firmware.cancel()">
                    {{ view.cancelLabel }}
                </Button>
                <Button
                    v-else-if="view.canRetry"
                    size="sm"
                    variant="primary"
                    :loading="view.retryLoading"
                    :disabled="view.retryDisabled"
                    @click="firmware.retry()"
                >
                    {{ view.retryLabel }}
                </Button>
            </div>
        </div>
        <p v-if="view.note" class="firmware-progress__note">{{ view.note }}</p>
        <div
            v-if="view.showBar"
            class="progress"
            role="progressbar"
            :aria-label="view.barLabel"
            :aria-valuenow="view.percent"
            aria-valuemin="0"
            aria-valuemax="100"
        >
            <div class="progress__bar" :style="{ width: `${view.percent}%` }"></div>
        </div>
    </div>
</template>
