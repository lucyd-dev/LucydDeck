<script setup lang="ts">
import { RouterLink } from "vue-router";

withDefaults(
    defineProps<{
        label: string;
        to?: string;
        variant?: "secondary" | "ghost";
        active?: boolean;
        disabled?: boolean;
        loading?: boolean;
    }>(),
    {
        to: undefined,
        variant: "secondary",
        active: false,
        disabled: false,
        loading: false,
    },
);
</script>

<template>
    <component
        :is="to === undefined ? 'button' : RouterLink"
        class="ui-icon-button"
        :class="[
            `ui-icon-button--${variant}`,
            {
                'ui-icon-button--active': active,
                'ui-icon-button--disabled': disabled,
                'ui-icon-button--loading': loading,
            },
        ]"
        :to="disabled ? undefined : to"
        :type="to === undefined ? 'button' : undefined"
        :aria-label="label"
        :title="label"
        :aria-current="active ? 'page' : undefined"
        :aria-busy="loading || undefined"
        :aria-disabled="disabled || undefined"
        :disabled="to === undefined && (disabled || loading) ? true : undefined"
        :tabindex="disabled ? -1 : undefined"
    >
        <span v-if="loading" class="ui-icon-button__spinner" aria-hidden="true"></span>
        <slot v-else />
    </component>
</template>

<style scoped>
.ui-icon-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    padding: 0;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    background-color: var(--color-bg-hover);
    color: var(--color-text-dim);
    transition:
        color var(--transition-fast),
        border-color var(--transition-fast),
        background-color var(--transition-fast);
}

.ui-icon-button:hover:not(:disabled):not(.ui-icon-button--disabled) {
    border-color: var(--color-border-strong);
    color: var(--color-text);
}

.ui-icon-button:focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
}

.ui-icon-button--ghost {
    border-color: transparent;
    background: transparent;
}

.ui-icon-button--active {
    border-color: var(--color-accent);
    background-color: var(--color-selected-bg);
    color: var(--color-accent);
}

.ui-icon-button--disabled {
    cursor: not-allowed;
    opacity: 0.45;
}

.ui-icon-button--loading {
    cursor: progress;
}

.ui-icon-button__spinner {
    width: 14px;
    height: 14px;
    border: 2px solid currentColor;
    border-right-color: transparent;
    border-radius: 50%;
    animation: ui-icon-button-spin 700ms linear infinite;
}

@keyframes ui-icon-button-spin {
    to {
        transform: rotate(360deg);
    }
}
</style>
