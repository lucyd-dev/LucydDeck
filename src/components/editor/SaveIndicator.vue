<script setup lang="ts">
import { computed } from "vue";
import { describeSaveStatus, type SaveState } from "@/editor/saveStatus";

const props = withDefaults(
    defineProps<{
        saveState: SaveState;
        invalidStepCount?: number;
        retryable?: boolean;
    }>(),
    {
        invalidStepCount: 0,
        retryable: true,
    },
);

const emit = defineEmits<{ (event: "retry"): void }>();

const status = computed(() => describeSaveStatus(props.saveState, props.invalidStepCount));
const canRetry = computed(
    () => props.retryable && props.saveState === "error" && props.invalidStepCount === 0,
);
</script>

<template>
    <div
        class="save-indicator"
        :class="`save-indicator--${status.tone}`"
        role="status"
        aria-live="polite"
        :title="status.detail ?? undefined"
    >
        <span
            class="save-indicator__dot"
            :class="{ 'save-indicator__dot--busy': status.busy }"
            aria-hidden="true"
        ></span>
        <span class="save-indicator__label">{{ status.label }}</span>
        <button v-if="canRetry" class="save-indicator__retry" type="button" @click="emit('retry')">
            Try again
        </button>
        <span v-if="status.detail" class="sr-only">{{ status.detail }}</span>
    </div>
</template>

<style scoped>
.save-indicator {
    display: inline-flex;
    align-items: center;
    gap: var(--space-xs);
    min-height: 28px;
    padding: var(--space-2xs) var(--space-sm);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-full);
    background-color: var(--color-bg-elevated);
    color: var(--color-text-dim);
    font-size: 0.78rem;
    font-weight: var(--weight-semibold);
    white-space: nowrap;
}

.save-indicator__dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background-color: currentColor;
}

.save-indicator__dot--busy {
    animation: save-pulse 900ms ease-in-out infinite;
}

.save-indicator--saved {
    color: var(--color-success);
    border-color: color-mix(in srgb, var(--color-success) 45%, var(--color-border));
}

.save-indicator--info {
    color: var(--color-info);
    border-color: var(--color-selected-border);
}

.save-indicator--warning {
    color: var(--color-warning);
    border-color: color-mix(in srgb, var(--color-warning) 45%, var(--color-border));
}

.save-indicator--error {
    color: var(--color-error);
    border-color: color-mix(in srgb, var(--color-error) 45%, var(--color-border));
    background-color: var(--color-error-subtle);
}

.save-indicator__retry {
    padding: 0 var(--space-xs);
    border: 1px solid currentColor;
    border-radius: var(--radius-sm);
    background: transparent;
    color: inherit;
    font-size: 0.72rem;
    font-weight: var(--weight-semibold);
}

@keyframes save-pulse {
    50% {
        opacity: 0.35;
    }
}
</style>
