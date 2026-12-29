<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { BOARD_SIZE } from "@shared/schema";
import Button from "@/components/ui/Button.vue";
import Dialog from "@/components/ui/Dialog.vue";
import Field from "@/components/ui/Field.vue";
import Select from "@/components/ui/Select.vue";
import { isKeyOccupied } from "@/editor/pageOperations";
import { useProfileStore } from "@/stores/profileStore";

const props = defineProps<{ from: string }>();
const emit = defineEmits<{
    (event: "confirm", to: string, swap: boolean): void;
    (event: "close"): void;
}>();

const profile = useProfileStore();
const target = ref("");

const options = computed(() =>
    Array.from({ length: BOARD_SIZE }, (_, index) => String(index))
        .filter((key) => key !== props.from)
        .map((key) => ({
            value: key,
            label: `Key ${Number(key) + 1} ${isKeyOccupied(profile.currentPage, key) ? "(has content)" : "(empty)"}`,
        })),
);

const targetOccupied = computed(
    () => target.value !== "" && isKeyOccupied(profile.currentPage, target.value),
);

function resetTarget(): void {
    const firstFree = options.value.find((option) => {
        const key = option.value;
        return !isKeyOccupied(profile.currentPage, key);
    });
    target.value = firstFree?.value ?? options.value[0]?.value ?? "";
}

watch(() => props.from, resetTarget, { immediate: true });

function submit(): void {
    if (target.value === "" || target.value === props.from) {
        return;
    }
    emit("confirm", target.value, targetOccupied.value);
}
</script>

<template>
    <Dialog
        :title="`Move key ${Number(props.from) + 1}`"
        description="Choose where this key goes. Moving onto a key with content swaps them, so nothing is overwritten silently."
        size="sm"
        @close="emit('close')"
    >
        <div class="move-key">
            <Field label="Target key">
                <template #default="{ id }">
                    <Select :id="id" v-model="target" :options="options" />
                </template>
            </Field>
            <p v-if="targetOccupied" class="move-key__note move-key__note--swap">
                Key {{ Number(target) + 1 }} already has content. Confirming swaps the two keys.
            </p>
            <p v-else-if="target !== ''" class="move-key__note">
                Key {{ Number(target) + 1 }} is free. Confirming moves the key there.
            </p>
        </div>
        <template #footer>
            <Button variant="ghost" @click="emit('close')">Cancel</Button>
            <Button variant="primary" :disabled="target === ''" @click="submit">
                {{ targetOccupied ? "Swap keys" : "Move key" }}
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
