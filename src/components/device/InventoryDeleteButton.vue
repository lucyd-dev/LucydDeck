<script setup lang="ts">
import { Trash2 } from "@lucide/vue";
import IconButton from "@/components/ui/IconButton.vue";
import Tooltip from "@/components/ui/Tooltip.vue";

withDefaults(
    defineProps<{
        label: string;
        tooltip: string;
        disabled?: boolean;
        deleting?: boolean;
    }>(),
    { disabled: false, deleting: false },
);

const emit = defineEmits<{ (event: "delete"): void }>();
</script>

<template>
    <Tooltip :text="tooltip">
        <IconButton
            :label="label"
            variant="ghost"
            :disabled="disabled || deleting"
            @click="emit('delete')"
        >
            <Trash2 :size="14" />
        </IconButton>
    </Tooltip>
</template>
