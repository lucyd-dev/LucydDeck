<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import {
    AlertTriangle,
    ArrowLeftRight,
    ClipboardPaste,
    Copy,
    CopyPlus,
    FilePlus2,
    LayoutGrid,
    Plus,
    Redo2,
    Scissors,
    Trash2,
    Undo2,
    Usb,
} from "@lucide/vue";
import BoardCanvas from "@/components/board/BoardCanvas.vue";
import MoveKeyDialog from "@/components/editor/MoveKeyDialog.vue";
import SaveIndicator from "@/components/editor/SaveIndicator.vue";
import Button from "@/components/ui/Button.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import Field from "@/components/ui/Field.vue";
import Input from "@/components/ui/Input.vue";
import LoadingState from "@/components/ui/LoadingState.vue";
import { pasteOverwriteConfirm } from "@/editor/editorDialogs";
import {
    resolveEditorShortcut,
    shortcutLabel,
    type EditorShortcut,
} from "@/editor/editorShortcuts";
import { useConfirmStore } from "@/stores/confirmStore";
import { useProfileStore } from "@/stores/profileStore";
import { useUsbStore } from "@/stores/usbStore";

const profile = useProfileStore();
const usb = useUsbStore();
const confirm = useConfirmStore();

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");
const labels = computed<Record<EditorShortcut, string>>(() => ({
    undo: shortcutLabel("undo", isMac),
    redo: shortcutLabel("redo", isMac),
    copy: shortcutLabel("copy", isMac),
    cut: shortcutLabel("cut", isMac),
    paste: shortcutLabel("paste", isMac),
    duplicate: shortcutLabel("duplicate", isMac),
    clear: shortcutLabel("clear", isMac),
    clearSelection: shortcutLabel("clearSelection", isMac),
    selectAll: shortcutLabel("selectAll", isMac),
    moveUp: shortcutLabel("moveUp", isMac),
    moveDown: shortcutLabel("moveDown", isMac),
    moveLeft: shortcutLabel("moveLeft", isMac),
    moveRight: shortcutLabel("moveRight", isMac),
    previousPage: shortcutLabel("previousPage", isMac),
    nextPage: shortcutLabel("nextPage", isMac),
    newPage: shortcutLabel("newPage", isMac),
}));

const profileName = ref("Default");
const creatingProfile = ref(false);
const creatingPage = ref(false);
const moveDialogOpen = ref(false);

function adjacentPageId(delta: -1 | 1): string | null {
    const pages = [...profile.session.pages].sort((a, b) => Number(a.id) - Number(b.id));
    if (pages.length < 2) {
        return null;
    }
    const index = pages.findIndex((page) => page.id === profile.session.currentPageId);
    if (index < 0) {
        return null;
    }
    return pages[index + delta]?.id ?? null;
}

function canRunShortcut(shortcut: EditorShortcut): boolean {
    const canEdit = canEditPage.value;
    const selection = profile.editor.selection;
    switch (shortcut) {
        case "undo":
            return canEdit && profile.editor.history.canUndo;
        case "redo":
            return canEdit && profile.editor.history.canRedo;
        case "copy":
            return canEdit && selection.canCopy;
        case "cut":
            return canEdit && selection.canCut;
        case "paste":
            return canEdit && selection.canPaste;
        case "duplicate":
            return canEdit && selection.canDuplicate;
        case "clear":
            return canEdit && selection.canClear;
        case "clearSelection":
            return canEdit && selection.count > 0;
        case "selectAll":
            return canEdit && profile.editor.board.some((cell) => cell.occupied);
        case "moveUp":
        case "moveDown":
        case "moveLeft":
        case "moveRight":
            return canEdit && selection.canClear;
        case "previousPage":
            return canEdit && adjacentPageId(-1) !== null;
        case "nextPage":
            return canEdit && adjacentPageId(1) !== null;
        case "newPage":
            return !profile.session.initializing;
    }
}

function runShortcut(shortcut: EditorShortcut): void {
    switch (shortcut) {
        case "undo":
            profile.intents.undo();
            break;
        case "redo":
            profile.intents.redo();
            break;
        case "copy":
            profile.intents.copySelection();
            break;
        case "cut":
            profile.intents.cutSelection();
            break;
        case "paste":
            void pasteFromEditor();
            break;
        case "duplicate":
            profile.intents.duplicateSelection();
            break;
        case "clear":
            profile.intents.clearKeys();
            break;
        case "clearSelection":
            profile.intents.clearSelection();
            break;
        case "selectAll":
            profile.intents.selectAllKeys();
            break;
        case "moveUp":
            profile.intents.moveSelection("up");
            break;
        case "moveDown":
            profile.intents.moveSelection("down");
            break;
        case "moveLeft":
            profile.intents.moveSelection("left");
            break;
        case "moveRight":
            profile.intents.moveSelection("right");
            break;
        case "previousPage": {
            const id = adjacentPageId(-1);
            if (id !== null) {
                void profile.intents.selectPage(id);
            }
            break;
        }
        case "nextPage": {
            const id = adjacentPageId(1);
            if (id !== null) {
                void profile.intents.selectPage(id);
            }
            break;
        }
        case "newPage":
            void createFirstPage();
            break;
    }
}

function onKeydown(event: KeyboardEvent): void {
    const shortcut = resolveEditorShortcut({
        key: event.key,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        repeat: event.repeat,
        defaultPrevented: event.defaultPrevented,
        dialogOpen:
            typeof document !== "undefined" &&
            document.querySelector("[role='dialog'], dialog[open]") !== null,
        target: event.target as HTMLElement | null,
    });
    if (shortcut === null || !canRunShortcut(shortcut)) {
        return;
    }
    event.preventDefault();
    runShortcut(shortcut);
}

onMounted(() => window.addEventListener("keydown", onKeydown));
onBeforeUnmount(() => window.removeEventListener("keydown", onKeydown));

async function createFirstProfile(): Promise<void> {
    const name = profileName.value.trim();
    if (name === "" || creatingProfile.value) {
        return;
    }
    creatingProfile.value = true;
    try {
        await profile.intents.createProfile(name);
    } finally {
        creatingProfile.value = false;
    }
}

async function createFirstPage(): Promise<void> {
    if (creatingPage.value) {
        return;
    }
    creatingPage.value = true;
    try {
        await profile.intents.createPage();
    } finally {
        creatingPage.value = false;
    }
}

function retryInit(): void {
    void profile.intents.init();
}

function retrySave(): void {
    void profile.intents.saveNow();
}

const canEditPage = computed(() => profile.session.hasPage && !profile.session.initializing);
const canMoveSelectedKey = computed(() => {
    const key = profile.editor.selection.key;
    return (
        canEditPage.value && key !== null && profile.editor.board[Number(key)]?.occupied === true
    );
});

async function pasteFromEditor(): Promise<void> {
    if (!canEditPage.value || !profile.editor.selection.canPaste) {
        return;
    }
    const conflicts = profile.editor.selection.pasteConflicts;
    if (conflicts.length > 0) {
        const confirmed = await confirm.ask(pasteOverwriteConfirm({ conflicts }));
        if (!confirmed) {
            return;
        }
        profile.intents.pasteSelection(true);
        return;
    }
    profile.intents.pasteSelection();
}

function confirmMove(to: string, swap: boolean): void {
    const from = profile.editor.selection.key;
    moveDialogOpen.value = false;
    if (from === null) {
        return;
    }
    profile.intents.moveKey(from, to, swap);
}
</script>

<template>
    <section class="view view--board">
        <div v-if="!profile.session.initializing" class="editor-chrome">
            <div class="editor-chrome__actions" role="toolbar" aria-label="Page actions">
                <Button
                    size="sm"
                    variant="ghost"
                    :title="`Undo (${labels.undo})`"
                    :disabled="!canEditPage || !profile.editor.history.canUndo"
                    @click="profile.intents.undo()"
                >
                    <Undo2 :size="14" />
                    <span>Undo</span>
                </Button>
                <Button
                    size="sm"
                    variant="ghost"
                    :title="`Redo (${labels.redo})`"
                    :disabled="!canEditPage || !profile.editor.history.canRedo"
                    @click="profile.intents.redo()"
                >
                    <Redo2 :size="14" />
                    <span>Redo</span>
                </Button>
                <span class="editor-chrome__divider" aria-hidden="true"></span>
                <Button
                    size="sm"
                    variant="ghost"
                    :title="`Copy (${labels.copy})`"
                    :disabled="!canEditPage || !profile.editor.selection.canCopy"
                    @click="profile.intents.copySelection()"
                >
                    <Copy :size="14" />
                    <span>Copy</span>
                </Button>
                <Button
                    size="sm"
                    variant="ghost"
                    :title="`Cut (${labels.cut})`"
                    :disabled="!canEditPage || !profile.editor.selection.canCut"
                    @click="profile.intents.cutSelection()"
                >
                    <Scissors :size="14" />
                    <span>Cut</span>
                </Button>
                <Button
                    size="sm"
                    variant="ghost"
                    :title="`Paste (${labels.paste})`"
                    :disabled="!canEditPage || !profile.editor.selection.canPaste"
                    @click="pasteFromEditor"
                >
                    <ClipboardPaste :size="14" />
                    <span>Paste</span>
                </Button>
                <Button
                    size="sm"
                    variant="ghost"
                    :title="`Duplicate (${labels.duplicate})`"
                    :disabled="!canEditPage || !profile.editor.selection.canDuplicate"
                    @click="profile.intents.duplicateSelection()"
                >
                    <CopyPlus :size="14" />
                    <span>Duplicate</span>
                </Button>
                <Button
                    size="sm"
                    variant="ghost"
                    :title="`Clear (${labels.clear})`"
                    :disabled="!canEditPage || !profile.editor.selection.canClear"
                    @click="profile.intents.clearKeys()"
                >
                    <Trash2 :size="14" />
                    <span>Clear</span>
                </Button>
                <span class="editor-chrome__divider" aria-hidden="true"></span>
                <Button
                    size="sm"
                    variant="ghost"
                    title="Move or swap this key"
                    :disabled="!canMoveSelectedKey"
                    @click="moveDialogOpen = true"
                >
                    <ArrowLeftRight :size="14" />
                    <span>Move key</span>
                </Button>
            </div>
            <SaveIndicator
                v-if="profile.session.hasPage"
                :save-state="profile.editor.save.state"
                :invalid-step-count="profile.editor.save.invalidStepCount"
                @retry="retrySave"
            />
        </div>

        <LoadingState v-if="profile.session.initializing" label="Loading your library…" />

        <EmptyState
            v-else-if="profile.session.loadError"
            tone="error"
            :icon="AlertTriangle"
            title="Could not load your library"
            :description="profile.session.loadError"
        >
            <Button variant="primary" @click="retryInit">Try again</Button>
        </EmptyState>

        <div v-else-if="!profile.session.hasProfile" class="card start-panel">
            <div class="start-panel__intro">
                <span class="start-panel__mark" aria-hidden="true"><LayoutGrid :size="20" /></span>
                <div>
                    <h2 class="start-panel__title">Set up your deck</h2>
                    <p class="start-panel__text">
                        Create a profile for your pages and connect the deck when you are ready.
                        Everything stays in your library until you sync it.
                    </p>
                </div>
            </div>

            <div class="start-panel__steps">
                <form class="start-panel__step" @submit.prevent="createFirstProfile">
                    <div>
                        <h3 class="start-panel__step-title">1. Create a profile</h3>
                        <p class="start-panel__step-text">
                            A profile is a named set of pages. You can rename it or add more
                            profiles later.
                        </p>
                    </div>
                    <div class="start-panel__form">
                        <Field label="Profile name">
                            <template #default="{ id }">
                                <Input
                                    :id="id"
                                    v-model="profileName"
                                    placeholder="Default"
                                    :disabled="creatingProfile"
                                />
                            </template>
                        </Field>
                        <Button
                            variant="primary"
                            type="submit"
                            :loading="creatingProfile"
                            :disabled="profileName.trim() === ''"
                        >
                            <Plus :size="14" />
                            <span>Create profile</span>
                        </Button>
                    </div>
                </form>

                <div class="start-panel__step">
                    <div>
                        <h3 class="start-panel__step-title">2. Connect your deck</h3>
                        <p class="start-panel__step-text">
                            {{
                                usb.connected
                                    ? "Your deck is connected. Open Device to sync your pages."
                                    : "Plug in your deck and connect it to check its status and sync pages."
                            }}
                        </p>
                    </div>
                    <Button
                        :variant="usb.connected ? 'secondary' : 'primary'"
                        :loading="usb.busy"
                        @click="usb.toggle()"
                    >
                        <Usb :size="14" />
                        <span>{{ usb.connected ? "Disconnect deck" : "Connect deck" }}</span>
                    </Button>
                </div>
            </div>
        </div>

        <LoadingState
            v-else-if="profile.session.pageLoading && !profile.session.hasPage"
            label="Loading page…"
            compact
        />

        <EmptyState
            v-else-if="!profile.session.hasPage"
            :icon="FilePlus2"
            title="No pages yet"
            description="Create a page to start placing keys, icons and actions on your deck."
        >
            <Button variant="primary" :loading="creatingPage" @click="createFirstPage">
                <Plus :size="14" />
                <span>Create page</span>
            </Button>
        </EmptyState>

        <BoardCanvas v-else />

        <MoveKeyDialog
            v-if="moveDialogOpen && profile.editor.selection.key !== null"
            :from="profile.editor.selection.key"
            @confirm="confirmMove"
            @close="moveDialogOpen = false"
        />
    </section>
</template>
