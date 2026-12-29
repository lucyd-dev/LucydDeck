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
import {
    resolveEditorShortcut,
    shortcutLabel,
    type EditorShortcut,
} from "@/editor/editorShortcuts";
import { isKeyOccupied } from "@/editor/pageOperations";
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
    paste: shortcutLabel("paste", isMac),
    duplicate: shortcutLabel("duplicate", isMac),
}));

const profileName = ref("Default");
const creatingProfile = ref(false);
const creatingPage = ref(false);
const moveDialogOpen = ref(false);

function runShortcut(shortcut: EditorShortcut): void {
    switch (shortcut) {
        case "undo":
            profile.undo();
            break;
        case "redo":
            profile.redo();
            break;
        case "copy":
            profile.copySelectedKeys();
            break;
        case "paste":
            void pasteFromEditor();
            break;
        case "duplicate":
            profile.duplicateSelectedKeys();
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
        target: event.target as HTMLElement | null,
    });
    if (shortcut === null) {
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
        await profile.createProfile(name);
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
        await profile.createPage();
    } finally {
        creatingPage.value = false;
    }
}

function retryInit(): void {
    void profile.initProfiles();
}

function retrySave(): void {
    void profile.saveNow();
}

const canEditPage = computed(() => profile.hasPage && !profile.initializing);
const canMoveSelectedKey = computed(
    () =>
        canEditPage.value &&
        profile.selectedKey !== null &&
        isKeyOccupied(profile.currentPage, profile.selectedKey),
);

async function pasteFromEditor(): Promise<void> {
    if (!canEditPage.value || !profile.canPaste) {
        return;
    }
    const conflicts = profile.pasteConflicts();
    if (conflicts.length > 0) {
        const names = conflicts.map((key) => `Key ${Number(key) + 1}`).join(", ");
        const confirmed = await confirm.ask({
            title: "Replace keys with pasted content?",
            message: `Pasting will replace the content on ${names}.`,
            confirmLabel: "Replace",
            cancelLabel: "Cancel",
        });
        if (!confirmed) {
            return;
        }
        profile.pasteClipboard(true);
        return;
    }
    profile.pasteClipboard();
}

function confirmMove(to: string, swap: boolean): void {
    const from = profile.selectedKey;
    moveDialogOpen.value = false;
    if (from === null) {
        return;
    }
    profile.moveKey(from, to, swap);
}
</script>

<template>
    <section class="view view--board">
        <div v-if="!profile.initializing" class="editor-chrome">
            <div class="editor-chrome__actions" role="toolbar" aria-label="Page actions">
                <Button
                    size="sm"
                    variant="ghost"
                    :title="`Undo (${labels.undo})`"
                    :disabled="!canEditPage || !profile.canUndo"
                    @click="profile.undo()"
                >
                    <Undo2 :size="14" />
                    <span>Undo</span>
                </Button>
                <Button
                    size="sm"
                    variant="ghost"
                    :title="`Redo (${labels.redo})`"
                    :disabled="!canEditPage || !profile.canRedo"
                    @click="profile.redo()"
                >
                    <Redo2 :size="14" />
                    <span>Redo</span>
                </Button>
                <span class="editor-chrome__divider" aria-hidden="true"></span>
                <Button
                    size="sm"
                    variant="ghost"
                    :title="`Copy (${labels.copy})`"
                    :disabled="!canEditPage || !profile.canCopy"
                    @click="profile.copySelectedKeys()"
                >
                    <Copy :size="14" />
                    <span>Copy</span>
                </Button>
                <Button
                    size="sm"
                    variant="ghost"
                    :title="`Paste (${labels.paste})`"
                    :disabled="!canEditPage || !profile.canPaste"
                    @click="pasteFromEditor"
                >
                    <ClipboardPaste :size="14" />
                    <span>Paste</span>
                </Button>
                <Button
                    size="sm"
                    variant="ghost"
                    :title="`Duplicate (${labels.duplicate})`"
                    :disabled="!canEditPage || !profile.canDuplicate"
                    @click="profile.duplicateSelectedKeys()"
                >
                    <CopyPlus :size="14" />
                    <span>Duplicate</span>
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
                v-if="profile.hasPage"
                :save-state="profile.saveState"
                :invalid-step-count="profile.invalidStepCount"
                @retry="retrySave"
            />
        </div>

        <LoadingState v-if="profile.initializing" label="Loading your library…" />

        <EmptyState
            v-else-if="profile.loadError"
            tone="error"
            :icon="AlertTriangle"
            title="Could not load your library"
            :description="profile.loadError"
        >
            <Button variant="primary" @click="retryInit">Try again</Button>
        </EmptyState>

        <div v-else-if="!profile.hasProfile" class="card start-panel">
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
            v-else-if="profile.pageLoading && !profile.hasPage"
            label="Loading page…"
            compact
        />

        <EmptyState
            v-else-if="!profile.hasPage"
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
            v-if="moveDialogOpen && profile.selectedKey !== null"
            :from="profile.selectedKey"
            @confirm="confirmMove"
            @close="moveDialogOpen = false"
        />
    </section>
</template>
