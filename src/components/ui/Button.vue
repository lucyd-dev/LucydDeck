<script setup lang="ts">
withDefaults(
    defineProps<{
        variant?: "primary" | "secondary" | "ghost" | "danger";
        size?: "sm" | "md";
        type?: "button" | "submit" | "reset";
        disabled?: boolean;
        loading?: boolean;
        block?: boolean;
        selected?: boolean;
    }>(),
    {
        variant: "secondary",
        size: "md",
        type: "button",
        disabled: false,
        loading: false,
        block: false,
        selected: false,
    },
);
</script>

<template>
    <button
        class="ui-button"
        :class="[
            `ui-button--${variant}`,
            `ui-button--${size}`,
            {
                'ui-button--block': block,
                'ui-button--loading': loading,
                'ui-button--selected': selected,
            },
        ]"
        :type="type"
        :disabled="disabled || loading"
        :aria-busy="loading || undefined"
        :aria-pressed="selected || undefined"
    >
        <span v-if="loading" class="ui-button__spinner" aria-hidden="true"></span>
        <slot />
    </button>
</template>

<style scoped>
.ui-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-xs);
    min-height: 30px;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    background-color: var(--color-bg-hover);
    color: var(--color-text);
    font-weight: var(--weight-semibold);
    line-height: 1.2;
    transition:
        border-color var(--transition-fast),
        background-color var(--transition-fast),
        color var(--transition-fast),
        box-shadow var(--transition-fast);
}

.ui-button:hover:not(:disabled) {
    border-color: var(--color-border-strong);
    background-color: color-mix(in srgb, var(--color-bg-hover) 78%, var(--color-text) 5%);
}

.ui-button:active:not(:disabled) {
    transform: translateY(0.5px);
}

.ui-button:focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
    box-shadow: var(--shadow-focus);
}

.ui-button:disabled {
    cursor: not-allowed;
    opacity: 0.55;
}

.ui-button--sm {
    min-height: 26px;
    padding: var(--space-2xs) var(--space-sm);
    font-size: 0.78rem;
}

.ui-button--md {
    padding: var(--space-xs) var(--space-md);
    font-size: 0.85rem;
}

.ui-button--block {
    width: 100%;
}

.ui-button--primary {
    border-color: var(--color-accent);
    background-color: var(--color-accent);
    color: var(--color-accent-contrast);
}

.ui-button--primary:hover:not(:disabled) {
    border-color: var(--color-accent);
    background-color: color-mix(in srgb, var(--color-accent) 86%, var(--color-text));
}

.ui-button--secondary {
    background-color: var(--color-bg-hover);
    color: var(--color-text);
}

.ui-button--ghost {
    border-color: transparent;
    background: transparent;
    color: var(--color-text-dim);
}

.ui-button--ghost:hover:not(:disabled) {
    border-color: var(--color-border);
    background-color: var(--color-bg-hover);
    color: var(--color-text);
}

.ui-button--danger {
    border-color: color-mix(in srgb, var(--color-error) 55%, var(--color-border));
    background-color: var(--color-error-subtle);
    color: var(--color-error);
}

.ui-button--danger:hover:not(:disabled) {
    border-color: var(--color-error);
    background-color: color-mix(in srgb, var(--color-error) 22%, transparent);
}

.ui-button--selected {
    border-color: var(--color-selected-border);
    background-color: var(--color-selected-bg);
    color: var(--color-accent);
}

.ui-button__spinner {
    width: 0.8em;
    height: 0.8em;
    border: 2px solid currentColor;
    border-right-color: transparent;
    border-radius: 50%;
    animation: ui-button-spin 700ms linear infinite;
}

@keyframes ui-button-spin {
    to {
        transform: rotate(360deg);
    }
}
</style>
