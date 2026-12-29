<script setup lang="ts">
import { computed, ref, watch } from "vue";
import Button from "@/components/ui/Button.vue";
import Dialog from "@/components/ui/Dialog.vue";
import Field from "@/components/ui/Field.vue";
import Select from "@/components/ui/Select.vue";
import { defaultMoveTarget, moveKeyDialogView } from "@/editor/editorDialogs";
import { useProfileStore } from "@/stores/profileStore";

const props = defineProps<{ from: string }>();
const emit = defineEmits<{
    (event: "confirm", to: string, swap: boolean): void;
    (event: "close"): void;
}>();

const profile = useProfileStore();
const target = ref("");
const model = computed(() =>
    moveKeyDialogView({
        from: props.from,
        board: profile.editor.board,
        target: target.value,
    }),
);
const options = computed(() => [...model.value.options]);

function resetTarget(): void {
    target.value = defaultMoveTarget(props.from, profile.editor.board);
}

watch(() => props.from, resetTarget, { immediate: true });

function submit(): void {
    if (target.value === "" || target.value === props.from) {
        return;
    }
    emit("confirm", target.value, model.value.swap);
}
</script>

<template>
    <Dialog :title="model.title" :description="model.description" size="sm" @close="emit('close')">
        <div class="move-key">
            <Field :label="model.targetLabel">
                <template #default="{ id }">
                    <Select :id="id" v-model="target" :options="options" />
                </template>
            </Field>
            <p
                v-if="model.note"
                class="move-key__note"
                :class="{ 'move-key__note--swap': model.swap }"
            >
                {{ model.note }}
            </p>
        </div>
        <template #footer>
            <Button variant="ghost" @click="emit('close')">{{ model.cancelLabel }}</Button>
            <Button variant="primary" :disabled="target === ''" @click="submit">
                {{ model.confirmLabel }}
            </Button>
        </template>
    </Dialog>
</template>

<style scoped>
.move-key {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
}

.move-key__note {
    margin: 0;
    color: var(--color-text-dim);
    font-size: 0.82rem;
    line-height: var(--leading-relaxed);
}

.move-key__note--swap {
    color: var(--color-warning);
}
</style>
