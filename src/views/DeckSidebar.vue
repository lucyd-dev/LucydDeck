<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import { CopyPlus, FilePlus2, PanelRight, Pencil, Plus, Trash2 } from "@lucide/vue";
import { BOARD_SIZE } from "@shared/schema";
import { clipPageNameInput, pageLabel } from "@shared/pages";
import type { PageMeta } from "@shared/types";
import { shortcutLabel } from "@/editor/editorShortcuts";
import { useAppStore } from "@/stores/appStore";
import EmptyState from "@/components/ui/EmptyState.vue";
import IconButton from "@/components/ui/IconButton.vue";
import ScrollArea from "@/components/ui/ScrollArea.vue";
import Tooltip from "@/components/ui/Tooltip.vue";
import ProfileMenu from "@/components/layout/ProfileMenu.vue";
import { useDeviceStore } from "@/stores/deviceStore";
import { useProfileStore } from "@/stores/profileStore";

const app = useAppStore();
const profile = useProfileStore();
const device = useDeviceStore();

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");
const newPageShortcut = shortcutLabel("newPage", isMac);

const sidebarRoot = ref<HTMLElement | null>(null);
const renamingId = ref<string | null>(null);
const editName = ref("");
const renameOriginal = ref("");

function cells(id: string): readonly (string | undefined)[] {
    return (
        profile.editor.thumbnails[id]?.cells ?? Array.from({ length: BOARD_SIZE }, () => undefined)
    );
}

function displayName(page: PageMeta): string {
    if (page.id === profile.session.currentPageId) {
        return pageLabel(page.id, profile.editor.page.name);
    }
    return pageLabel(page.id, page.name);
}

function selectPage(id: string): void {
    void profile.intents.selectPage(id);
}

function createPage(): void {
    void profile.intents.createPage();
}

function duplicatePage(id: string): void {
    void profile.intents.duplicatePage(id);
}

function removePage(id: string): void {
    void device.deletePage(id);
}

async function beginRename(page: PageMeta): Promise<void> {
    if (page.id !== profile.session.currentPageId) {
        await profile.intents.selectPage(page.id);
        if (profile.session.currentPageId !== page.id) {
            return;
        }
    }
    const current =
        page.id === profile.session.currentPageId ? (profile.editor.page.name ?? "") : "";
    profile.intents.beginPageNameEdit();
    renamingId.value = page.id;
    editName.value = current;
    renameOriginal.value = current;
    await nextTick();
    const input = sidebarRoot.value?.querySelector<HTMLInputElement>("[data-rename-input]");
    input?.focus();
    input?.select();
}

function onRenameInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const value = clipPageNameInput(input.value);
    if (input.value !== value) {
        input.value = value;
    }
    editName.value = value;
    if (renamingId.value !== null && renamingId.value === profile.session.currentPageId) {
        profile.intents.setPageName(value);
    }
}

function commitRename(): void {
    if (renamingId.value === null) {
        return;
    }
    if (renamingId.value === profile.session.currentPageId) {
        profile.intents.setPageName(editName.value);
    }
    profile.intents.endPageNameEdit();
    renamingId.value = null;
    editName.value = "";
    renameOriginal.value = "";
}

function cancelRename(): void {
    if (renamingId.value === null) {
        return;
    }
    profile.intents.cancelPageNameEdit();
    renamingId.value = null;
    editName.value = "";
    renameOriginal.value = "";
}

function onRenameKeydown(event: KeyboardEvent): void {
    if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        commitRename();
    } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancelRename();
    }
}

watch(
    () => profile.session.currentPageId,
    (id) => {
        if (renamingId.value !== null && renamingId.value !== id) {
            profile.intents.cancelPageNameEdit();
            renamingId.value = null;
            editName.value = "";
            renameOriginal.value = "";
        }
    },
);
</script>

<template>
    <div ref="sidebarRoot" class="deck-sidebar">
        <div v-if="app.narrow" class="deck-sidebar__actions">
            <IconButton
                label="Inspector"
                :active="app.inspectorOpen"
                variant="ghost"
                @click="app.toggleInspector()"
            >
                <PanelRight :size="16" />
            </IconButton>
        </div>

        <ProfileMenu />

        <div class="sidebar__section-head">
            <p class="sidebar__section-title">Pages</p>
            <Tooltip :text="`New page (${newPageShortcut})`">
                <IconButton
                    label="New page"
                    variant="ghost"
                    :disabled="!profile.session.hasProfile"
                    @click="createPage"
                >
                    <Plus :size="14" />
                </IconButton>
            </Tooltip>
        </div>
        <ScrollArea v-if="profile.session.pages.length > 0" class="page-list">
            <div
                v-for="page in profile.session.pages"
                :key="page.id"
                class="page-card"
                :class="{ 'page-card--active': page.id === profile.session.currentPageId }"
            >
                <button
                    v-if="renamingId !== page.id"
                    class="page-card__select"
                    type="button"
                    :aria-current="page.id === profile.session.currentPageId ? 'page' : undefined"
                    @click="selectPage(page.id)"
                >
                    <span class="page-thumb" aria-hidden="true">
                        <span
                            v-for="(background, cell) in cells(page.id)"
                            :key="cell"
                            class="page-thumb__cell"
                            :style="background ? { '--page-cell': background } : undefined"
                        ></span>
                    </span>
                    <span class="page-card__body">
                        <span class="page-card__name">{{ displayName(page) }}</span>
                    </span>
                </button>
                <div v-else class="page-card__select page-card__select--renaming">
                    <span class="page-thumb" aria-hidden="true">
                        <span
                            v-for="(background, cell) in cells(page.id)"
                            :key="cell"
                            class="page-thumb__cell"
                            :style="background ? { '--page-cell': background } : undefined"
                        ></span>
                    </span>
                    <span class="page-card__body">
                        <input
                            data-rename-input
                            class="page-card__rename"
                            type="text"
                            :value="editName"
                            :aria-label="`Page name for ${displayName(page)}`"
                            @input="onRenameInput"
                            @keydown="onRenameKeydown"
                            @blur="commitRename"
                        />
                    </span>
                </div>
                <span class="page-card__actions">
                    <IconButton
                        class="page-card__action"
                        :label="`Rename ${displayName(page)}`"
                        variant="ghost"
                        @click="beginRename(page)"
                    >
                        <Pencil :size="14" />
                    </IconButton>
                    <IconButton
                        class="page-card__action"
                        :label="`Duplicate ${displayName(page)}`"
                        variant="ghost"
                        @click="duplicatePage(page.id)"
                    >
                        <CopyPlus :size="14" />
                    </IconButton>
                    <IconButton
                        class="page-card__action page-card__delete"
                        :label="`Delete ${displayName(page)}`"
                        variant="ghost"
                        :disabled="
                            device.deckWriteBlockedReason !== undefined ||
                            device.deletingPageId === page.id
                        "
                        @click="removePage(page.id)"
                    >
                        <Trash2 :size="14" />
                    </IconButton>
                </span>
            </div>
        </ScrollArea>

        <EmptyState
            v-else-if="profile.session.hasProfile"
            title="No pages yet"
            description="Create a page to start placing keys."
            :icon="FilePlus2"
            compact
        />

        <p v-if="device.deckWriteBlockedReason" class="deck-sidebar__hint">
            {{ device.deckWriteBlockedReason }}
        </p>

        <p v-if="!profile.session.hasProfile" class="deck-sidebar__hint">
            Choose a profile above, or create one from the profile menu.
        </p>
    </div>
</template>
