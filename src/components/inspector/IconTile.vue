<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { Trash2 } from "@lucide/vue";
import IconButton from "@/components/ui/IconButton.vue";
import { ICON_DRAG_TYPE } from "@/editor/dragTypes";
import { useIconStore } from "@/stores/iconStore";

const props = withDefaults(
    defineProps<{
        name: string;
        selected: boolean;
        removable?: boolean;
        removeDisabledReason?: string;
        menuItem?: boolean;
    }>(),
    { removable: false, removeDisabledReason: undefined, menuItem: false },
);

const emit = defineEmits<{
    (event: "select", name: string): void;
    (event: "remove", name: string): void;
}>();

const icons = useIconStore();
const root = ref<HTMLElement | null>(null);
const dataUrl = ref<string | null>(icons.preview(props.name));
let observer: IntersectionObserver | null = null;

const canRemove = computed(() => props.removable && props.removeDisabledReason === undefined);
const removeLabel = computed(() =>
    props.removeDisabledReason !== undefined
        ? `Delete ${props.name} — ${props.removeDisabledReason}`
        : `Delete ${props.name}`,
);

async function load(): Promise<void> {
    dataUrl.value = await icons.ensurePreview(props.name);
}

function releaseDragState(): void {
    document.body.classList.remove("icon-drag-active");
}

function onDragStart(event: DragEvent): void {
    if (event.dataTransfer === null) {
        return;
    }
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData(ICON_DRAG_TYPE, props.name);
    event.dataTransfer.setData("text/plain", props.name);
    document.body.classList.add("icon-drag-active");
}

function onDragEnd(): void {
    releaseDragState();
}

onMounted(() => {
    window.addEventListener("dragend", releaseDragState);
    if (dataUrl.value !== null) {
        return;
    }
    observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
            void load();
            observer?.disconnect();
            observer = null;
        }
    });
    if (root.value) {
        observer.observe(root.value);
    }
});

onBeforeUnmount(() => {
    window.removeEventListener("dragend", releaseDragState);
    releaseDragState();
    observer?.disconnect();
    observer = null;
});
</script>

<template>
    <div ref="root" class="icon-tile" :class="{ 'icon-tile--selected': props.selected }">
        <button
            class="icon-tile__select"
            type="button"
            draggable="true"
            :title="`${props.name} — drag onto a key`"
            :role="props.menuItem ? 'menuitem' : undefined"
            :tabindex="props.menuItem ? -1 : undefined"
            :aria-pressed="props.menuItem ? undefined : props.selected"
            :aria-current="props.menuItem && props.selected ? 'true' : undefined"
            @click="emit('select', props.name)"
            @dragstart="onDragStart"
            @dragend="onDragEnd"
            @contextmenu.prevent="canRemove && emit('remove', props.name)"
        >
            <img v-if="dataUrl" class="icon-tile__image" :src="dataUrl" :alt="props.name" />
            <span v-else class="icon-tile__placeholder">{{ props.name.slice(0, 2) }}</span>
        </button>
        <IconButton
            v-if="props.removable"
            class="icon-tile__remove"
            :label="removeLabel"
            variant="ghost"
            :disabled="props.removeDisabledReason !== undefined"
            @click.stop="emit('remove', props.name)"
        >
            <Trash2 :size="14" />
        </IconButton>
    </div>
</template>
