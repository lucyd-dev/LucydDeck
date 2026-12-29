<script setup lang="ts">
withDefaults(
    defineProps<{
        label?: string;
        compact?: boolean;
    }>(),
    {
        label: "Loading…",
        compact: false,
    },
);
</script>

<template>
    <div
        class="ui-loading"
        :class="{ 'ui-loading--compact': compact }"
        role="status"
        aria-live="polite"
    >
        <span class="ui-loading__spinner" aria-hidden="true"></span>
        <span class="ui-loading__label">{{ label }}</span>
    </div>
</template>

<style scoped>
.ui-loading {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-sm);
    padding: var(--space-2xl) var(--space-lg);
    color: var(--color-text-dim);
    font-size: var(--text-base);
}

.ui-loading--compact {
    flex-direction: row;
    padding: var(--space-md);
}

.ui-loading__spinner {
    width: 20px;
    height: 20px;
    border: 2px solid var(--color-border);
    border-top-color: var(--color-accent);
    border-radius: 50%;
    animation: ui-loading-spin 800ms linear infinite;
}

.ui-loading--compact .ui-loading__spinner {
    width: 14px;
    height: 14px;
}

@keyframes ui-loading-spin {
    to {
        transform: rotate(360deg);
    }
}
</style>
