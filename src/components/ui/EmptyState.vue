<script setup lang="ts">
withDefaults(
    defineProps<{
        title: string;
        description?: string;
        icon?: unknown;
        compact?: boolean;
        tone?: "neutral" | "error" | "warning" | "offline" | "success";
    }>(),
    {
        description: undefined,
        icon: undefined,
        compact: false,
        tone: "neutral",
    },
);
</script>

<template>
    <div
        class="ui-empty"
        :class="[`ui-empty--${tone}`, { 'ui-empty--compact': compact }]"
        :role="tone === 'error' ? 'alert' : undefined"
    >
        <component :is="icon" v-if="icon" :size="compact ? 18 : 24" class="ui-empty__icon" />
        <p class="ui-empty__title">{{ title }}</p>
        <p v-if="description" class="ui-empty__description">{{ description }}</p>
        <div v-if="$slots.default" class="ui-empty__action">
            <slot />
        </div>
    </div>
</template>

<style scoped>
.ui-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-xs);
    padding: var(--space-2xl) var(--space-lg);
    border: 1px dashed var(--color-border);
    border-radius: var(--radius-md);
    background-color: var(--color-bg-elevated);
    text-align: center;
}

.ui-empty--compact {
    padding: var(--space-lg);
}

.ui-empty__icon {
    color: var(--color-text-faint);
}

.ui-empty__title {
    margin: 0;
    color: var(--color-text-dim);
    font-size: 0.9rem;
    font-weight: var(--weight-semibold);
}

.ui-empty__description {
    max-width: 420px;
    margin: 0;
    color: var(--color-text-faint);
    font-size: 0.82rem;
    line-height: var(--leading-relaxed);
}

.ui-empty__action {
    margin-top: var(--space-xs);
}

.ui-empty--error {
    border-color: color-mix(in srgb, var(--color-error) 55%, var(--color-border));
    background-color: var(--color-error-subtle);
}

.ui-empty--error .ui-empty__icon,
.ui-empty--error .ui-empty__title {
    color: var(--color-error);
}

.ui-empty--warning {
    border-color: color-mix(in srgb, var(--color-warning) 55%, var(--color-border));
    background-color: var(--color-warning-subtle);
}

.ui-empty--warning .ui-empty__icon,
.ui-empty--warning .ui-empty__title {
    color: var(--color-warning);
}

.ui-empty--offline {
    border-color: var(--color-border-strong);
    background-color: var(--color-bg-hover);
}

.ui-empty--success {
    border-color: color-mix(in srgb, var(--color-success) 55%, var(--color-border));
    background-color: var(--color-success-subtle);
}

.ui-empty--success .ui-empty__icon,
.ui-empty--success .ui-empty__title {
    color: var(--color-success);
}
</style>
