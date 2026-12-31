<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { AlertTriangle, Check } from "@lucide/vue";
import { KEY_DRAG_TYPE } from "@/editor/dragTypes";
import { useIconStore } from "@/stores/iconStore";
import type { ButtonConfig } from "@shared/types";

const props = withDefaults(
    defineProps<{
        index: number;
        button?: ButtonConfig;
        selected: boolean;
        multiSelected?: boolean;
        occupied?: boolean;
        dropTarget?: boolean;
    }>(),
    {
        button: undefined,
        multiSelected: false,
        occupied: false,
        dropTarget: false,
    },
);

const emit = defineEmits<{
    (event: "select", index: string, extend: boolean): void;
    (event: "navigate", index: string, key: string, extend: boolean): void;
    (event: "dragstart", index: string): void;
    (event: "dragend"): void;
}>();

const icons = useIconStore();
const key = String(props.index);
const dataUrl = ref<string | null>(null);
const resolved = ref(false);

const missingIcon = computed(
    () => props.button?.imageName !== undefined && resolved.value && dataUrl.value === null,
);

const keyLabel = computed(() => {
    const base = `Key ${props.index + 1}`;
    return props.button?.label ? `${base}: ${props.button.label}` : base;
});

async function loadPreview(): Promise<void> {
    const name = props.button?.imageName;
    if (!name) {
        dataUrl.value = null;
        resolved.value = true;
        return;
    }
    resolved.value = false;
    dataUrl.value = await icons.ensurePreview(name);
    resolved.value = true;
}

function onClick(event: MouseEvent): void {
    emit("select", key, event.shiftKey);
}

function onKeydown(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
    }
    if (
        event.key !== "ArrowLeft" &&
        event.key !== "ArrowRight" &&
        event.key !== "ArrowUp" &&
        event.key !== "ArrowDown"
    ) {
        return;
    }
    event.preventDefault();
    emit("navigate", key, event.key, event.shiftKey);
}

function onDragStart(event: DragEvent): void {
    if (!props.occupied) {
        event.preventDefault();
        return;
    }
    if (event.dataTransfer !== null) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(KEY_DRAG_TYPE, key);
        event.dataTransfer.setData("text/plain", key);
    }
    emit("dragstart", key);
}

onMounted(loadPreview);
watch(() => props.button?.imageName, loadPreview);
watch(
    () => (props.button?.imageName ? icons.previews[props.button.imageName] : null),
    () => {
        void loadPreview();
    },
);
</script>

<template>
    <button
        class="key-button"
        :class="{
            'key-button--selected': props.selected,
            'key-button--multi-selected': props.multiSelected === true,
            'key-button--empty': !props.button,
            'key-button--drop-target': props.dropTarget,
        }"
        :style="
            props.button?.backgroundColor
                ? { backgroundColor: props.button.backgroundColor }
                : undefined
        "
        type="button"
        :data-key-index="key"
        :draggable="props.occupied"
        :aria-label="keyLabel"
        :aria-pressed="props.selected || props.multiSelected === true"
        @click="onClick"
        @keydown="onKeydown"
        @dragstart="onDragStart"
        @dragend="emit('dragend')"
    >
        <span v-if="props.multiSelected" class="key-button__check" aria-hidden="true">
            <Check :size="12" />
        </span>

        <img
            v-if="dataUrl"
            class="key-button__icon"
            :src="dataUrl"
            :alt="props.button?.label ?? ''"
            draggable="false"
        />
        <span v-else-if="missingIcon" class="key-button__missing" title="Icon not found">
            <AlertTriangle :size="18" />
        </span>
        <span v-else class="key-button__index">{{ props.index + 1 }}</span>

        <span v-if="props.button?.label" class="key-button__label">{{ props.button.label }}</span>

        <span v-if="props.button && props.button.click.length > 0" class="key-button__badges">
            <span class="key-button__badge"> C{{ props.button.click.length }} </span>
        </span>
    </button>
</template>
