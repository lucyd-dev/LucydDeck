<script setup lang="ts">
import { nextTick, ref } from "vue";
import { useProfileStore } from "@/stores/profileStore";
import { useConfirmStore } from "@/stores/confirmStore";
import { iconBaseName } from "@shared/icons";
import { BOARD_COLS, BOARD_ROWS } from "@shared/schema";
import { directionFromKey, moveBoardIndex, parseBoardIndex } from "@/editor/boardNavigation";
import { ICON_DRAG_TYPE, KEY_DRAG_TYPE } from "@/editor/dragTypes";
import KeyButton from "./KeyButton.vue";

const profile = useProfileStore();
const confirm = useConfirmStore();
const board = ref<HTMLElement | null>(null);
const dropTarget = ref<string | null>(null);

function hasType(event: DragEvent, type: string): boolean {
    const types = event.dataTransfer?.types;
    if (types === undefined) {
        return false;
    }
    return Array.from(types).includes(type);
}

function keyFromEvent(event: DragEvent): string | null {
    const target = event.target as HTMLElement | null;
    const element = target?.closest<HTMLElement>("[data-key-index]");
    const key = element?.dataset.keyIndex;
    return key !== undefined && parseBoardIndex(key) !== null ? key : null;
}

function onDragOver(event: DragEvent): void {
    if (!hasType(event, ICON_DRAG_TYPE) && !hasType(event, KEY_DRAG_TYPE)) {
        return;
    }
    const key = keyFromEvent(event);
    if (key === null) {
        return;
    }
    event.preventDefault();
    if (event.dataTransfer !== null) {
        event.dataTransfer.dropEffect = hasType(event, ICON_DRAG_TYPE) ? "copy" : "move";
    }
    dropTarget.value = key;
}

function onDragLeave(event: DragEvent): void {
    const next = event.relatedTarget as Node | null;
    if (next === null || board.value?.contains(next) !== true) {
        dropTarget.value = null;
    }
}

async function onDrop(event: DragEvent): Promise<void> {
    const key = keyFromEvent(event);
    const keyElement =
        (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-key-index]") ?? null;
    const transfer = event.dataTransfer;
    dropTarget.value = null;
    if (key === null || transfer === null) {
        return;
    }
    if (hasType(event, ICON_DRAG_TYPE)) {
        event.preventDefault();
        const name = transfer.getData(ICON_DRAG_TYPE);
        if (name === "") {
            return;
        }
        const existing = profile.editor.page.buttons[key]?.imageName;
        const targetOccupied = profile.editor.board[Number(key)]?.occupied === true;
        if (targetOccupied && existing !== iconBaseName(name)) {
            const confirmed = await confirm.ask({
                title: `Change the icon on Key ${Number(key) + 1}?`,
                message: `Key ${Number(key) + 1} already has content. Replace its icon with “${name}” and keep the label, colour and actions?`,
                confirmLabel: "Replace icon",
                cancelLabel: "Cancel",
                returnFocus: keyElement,
            });
            if (!confirmed) {
                return;
            }
        }
        profile.intents.assignIcon(key, name);
        return;
    }
    if (!hasType(event, KEY_DRAG_TYPE)) {
        return;
    }
    event.preventDefault();
    const from = parseBoardIndex(transfer.getData(KEY_DRAG_TYPE));
    if (from === null || String(from) === key) {
        return;
    }
    if (profile.editor.board[Number(key)]?.occupied === true) {
        const confirmed = await confirm.ask({
            title: "Swap keys?",
            message: `Key ${Number(key) + 1} already has content. Swap the two keys, or cancel to keep both as they are.`,
            confirmLabel: "Swap",
            cancelLabel: "Cancel",
            returnFocus: keyElement,
        });
        if (!confirmed) {
            return;
        }
        profile.intents.moveKey(String(from), key, true);
        return;
    }
    profile.intents.moveKey(String(from), key, false);
}

function onDragEnd(): void {
    dropTarget.value = null;
}

function onNavigate(index: string, key: string, extend: boolean): void {
    const direction = directionFromKey(key);
    if (direction === null) {
        return;
    }
    const next = moveBoardIndex(Number(index), direction);
    if (String(next) === index) {
        return;
    }
    const nextKey = String(next);
    if (extend) {
        profile.intents.addKeyToSelection(nextKey);
    } else {
        profile.intents.selectKey(nextKey);
    }
    void nextTick(() => {
        board.value?.querySelector<HTMLElement>(`[data-key-index="${nextKey}"]`)?.focus();
    });
}
</script>

<template>
    <div
        ref="board"
        class="board-canvas"
        :style="{
            '--board-cols': String(BOARD_COLS),
            '--board-rows': String(BOARD_ROWS),
        }"
        @dragover="onDragOver"
        @dragleave="onDragLeave"
        @drop="onDrop"
    >
        <KeyButton
            v-for="cell in profile.editor.board"
            :key="cell.index"
            :index="cell.index"
            :button="cell.button"
            :occupied="cell.occupied"
            :selected="cell.selected"
            :multi-selected="cell.multiSelected"
            :drop-target="dropTarget === cell.key"
            @select="profile.intents.selectKey"
            @navigate="onNavigate"
            @dragend="onDragEnd"
        />
    </div>
</template>
