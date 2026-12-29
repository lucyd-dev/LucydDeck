<script setup lang="ts">
import { X } from "@lucide/vue";
import type { ToastPayload } from "@shared/ipc";

withDefaults(
    defineProps<{
        level: ToastPayload["level"];
        message: string;
        actionLabel?: string;
    }>(),
    { actionLabel: undefined },
);

const emit = defineEmits<{
    (event: "dismiss"): void;
    (event: "action"): void;
}>();
</script>

<template>
    <div
        class="ui-toast"
        :class="`ui-toast--${level}`"
        :role="level === 'error' || level === 'warning' ? 'alert' : 'status'"
    >
        <span class="ui-toast__dot" aria-hidden="true"></span>
        <span class="ui-toast__message">{{ message }}</span>
        <button
            v-if="actionLabel !== undefined"
            class="ui-toast__action"
            type="button"
            @click="emit('action')"
        >
            {{ actionLabel }}
        </button>
        <button
            class="ui-toast__dismiss"
            type="button"
            aria-label="Dismiss"
            @click="emit('dismiss')"
        >
            <X :size="12" />
        </button>
    </div>
</template>

<style scoped>
.ui-toast {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    max-width: 440px;
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--color-border);
    border-left-width: 3px;
    border-radius: var(--radius-md);
    background-color: var(--color-surface);
    box-shadow: var(--shadow-1);
}

.ui-toast__dot {
    flex: 0 0 auto;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background-color: var(--color-info);
}

.ui-toast__message {
    flex: 1;
    min-width: 0;
    color: var(--color-text);
    font-size: 0.85rem;
    line-height: 1.4;
}

.ui-toast__action {
    flex: 0 0 auto;
    padding: 2px var(--space-sm);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    background-color: var(--color-bg-hover);
    color: var(--color-text);
    font-size: 0.78rem;
    font-weight: var(--weight-semibold);
}

.ui-toast__action:hover {
    border-color: var(--color-border-strong);
}

.ui-toast__dismiss {
    display: inline-flex;
    flex: 0 0 auto;
    align-items: center;
    justify-content: center;
    padding: var(--space-2xs);
    border: none;
    background: transparent;
    color: var(--color-text-dim);
}

.ui-toast__dismiss:hover {
    color: var(--color-text);
}

.ui-toast--success {
    border-left-color: var(--color-success);
}

.ui-toast--success .ui-toast__dot {
    background-color: var(--color-success);
}

.ui-toast--warning {
    border-left-color: var(--color-warning);
}

.ui-toast--warning .ui-toast__dot {
    background-color: var(--color-warning);
}

.ui-toast--error {
    border-left-color: var(--color-error);
}

.ui-toast--error .ui-toast__dot {
    background-color: var(--color-error);
}

.ui-toast--info {
    border-left-color: var(--color-info);
}
</style>
