<script setup lang="ts">
import { computed } from "vue";
import { Ban } from "@lucide/vue";
import Menu from "@/components/ui/Menu.vue";
import { useIconStore } from "@/stores/iconStore";
import IconTile from "./IconTile.vue";

const props = defineProps<{ selected: string }>();

const emit = defineEmits<{
    (event: "select", name: string): void;
    (event: "browse", trigger: HTMLElement | null): void;
}>();

const icons = useIconStore();

const recent = computed(() => {
    const names = [...icons.recent, ...icons.icons.map((icon) => icon.name)];
    return [...new Set(names)].slice(0, 8);
});
</script>

<template>
    <Menu wide align="end" aria-label="Choose icon">
        <template #trigger="{ toggle, open, menuId }">
            <slot name="trigger" v-bind="{ toggle, open, menuId }" />
        </template>
        <template #default="{ close, trigger }">
            <div class="icon-popover" @dragend="close(false)">
                <div class="icon-popover__head">
                    <span>Icons</span>
                    <button
                        class="icon-popover__browse"
                        type="button"
                        role="menuitem"
                        @click="
                            close(false);
                            emit('browse', trigger);
                        "
                    >
                        Browse all
                    </button>
                </div>
                <div class="icon-popover__grid">
                    <button
                        class="icon-tile icon-tile--none"
                        :class="{ 'icon-tile--selected': props.selected === '' }"
                        type="button"
                        role="menuitem"
                        title="No image"
                        :aria-current="props.selected === '' ? 'true' : undefined"
                        @click="
                            emit('select', '');
                            close();
                        "
                    >
                        <Ban :size="18" />
                    </button>
                    <IconTile
                        v-for="name in recent"
                        :key="name"
                        :name="name"
                        :selected="props.selected === name"
                        menu-item
                        @select="
                            emit('select', $event);
                            close();
                        "
                    />
                </div>
                <p v-if="recent.length === 0" class="icon-popover__empty">
                    No icons yet — import one from the library.
                </p>
            </div>
        </template>
    </Menu>
</template>
