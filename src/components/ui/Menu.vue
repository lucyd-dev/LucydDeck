<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, useId } from "vue";

withDefaults(
    defineProps<{
        align?: "start" | "end";
        ariaLabel?: string;
        /** Span the nearest positioned ancestor instead of the trigger. */
        wide?: boolean;
    }>(),
    {
        align: "start",
        ariaLabel: undefined,
        wide: false,
    },
);

const open = ref(false);
const root = ref<HTMLElement | null>(null);
const triggerElement = ref<HTMLElement | null>(null);
const panelId = useId();

function triggerFocusable(): HTMLElement | null {
    if (root.value === null) {
        return null;
    }
    return root.value.querySelector<HTMLElement>(
        'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    );
}

function menuItems(): HTMLElement[] {
    if (root.value === null) {
        return [];
    }
    return Array.from(
        root.value.querySelectorAll<HTMLElement>(
            '[role="menuitem"]:not([disabled]):not([aria-disabled="true"])',
        ),
    );
}

function focusFirst(): void {
    const items = menuItems();
    if (items.length === 0) {
        root.value?.querySelector<HTMLElement>(".ui-menu__panel")?.focus();
        return;
    }
    for (const item of items) {
        item.tabIndex = -1;
    }
    items[0]?.focus();
}

function toggle(): void {
    if (open.value) {
        close();
        return;
    }
    triggerElement.value = triggerFocusable() ?? (document.activeElement as HTMLElement | null);
    open.value = true;
    void nextTick(focusFirst);
}

function close(restoreFocus = true): void {
    if (!open.value) {
        return;
    }
    open.value = false;
    const target = triggerElement.value;
    triggerElement.value = null;
    if (!restoreFocus || target === null) {
        return;
    }
    void nextTick(() => {
        // A modal that opened from this menu owns the focus now.
        if (document.querySelector('[role="dialog"][aria-modal="true"]') !== null) {
            return;
        }
        const active = document.activeElement;
        if (
            active !== null &&
            active !== document.body &&
            active !== target &&
            root.value?.contains(active) !== true
        ) {
            return;
        }
        target.focus();
    });
}

function onPointerDown(event: MouseEvent): void {
    if (root.value !== null && !root.value.contains(event.target as Node)) {
        close(false);
    }
}

function onKeydown(event: KeyboardEvent): void {
    if (!open.value) {
        return;
    }
    const active = document.activeElement;
    if (root.value !== null && active instanceof Node && !root.value.contains(active)) {
        return;
    }
    if (event.key === "Escape") {
        event.preventDefault();
        close();
        return;
    }
    if (event.key === "Tab") {
        close(false);
        return;
    }
    if (
        event.key !== "ArrowDown" &&
        event.key !== "ArrowUp" &&
        event.key !== "Home" &&
        event.key !== "End"
    ) {
        return;
    }
    const items = menuItems();
    if (items.length === 0) {
        return;
    }
    event.preventDefault();
    const current = items.indexOf(active as HTMLElement);
    if (event.key === "Home") {
        items[0]?.focus();
        return;
    }
    if (event.key === "End") {
        items[items.length - 1]?.focus();
        return;
    }
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const next =
        current < 0
            ? delta > 0
                ? 0
                : items.length - 1
            : (current + delta + items.length) % items.length;
    items[next]?.focus();
}

onMounted(() => {
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeydown);
});
onBeforeUnmount(() => {
    document.removeEventListener("mousedown", onPointerDown);
    document.removeEventListener("keydown", onKeydown);
});
</script>

<template>
    <div ref="root" class="ui-menu" :class="{ 'ui-menu--wide': wide }">
        <slot name="trigger" v-bind="{ open, toggle, menuId: panelId }" />
        <div
            v-if="open"
            :id="panelId"
            class="ui-menu__panel"
            :class="[`ui-menu__panel--${align}`, { 'ui-menu__panel--wide': wide }]"
            role="menu"
            :aria-label="ariaLabel"
            tabindex="-1"
        >
            <slot :close="close" :trigger="triggerElement" />
        </div>
    </div>
</template>

<style scoped>
.ui-menu {
    position: relative;
    min-width: 0;
}

/* Anchor to the positioned ancestor so a panel can span a whole panel row. */
.ui-menu--wide {
    position: static;
}

.ui-menu__panel {
    position: absolute;
    top: calc(100% + var(--space-xs));
    z-index: var(--z-menu);
    min-width: 220px;
    padding: var(--space-xs);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    background-color: var(--color-surface);
    box-shadow: var(--shadow-2);
}

.ui-menu__panel--start {
    left: 0;
}

.ui-menu__panel--end {
    right: 0;
}

.ui-menu__panel--wide {
    right: 0;
    left: 0;
    min-width: 0;
}
</style>
