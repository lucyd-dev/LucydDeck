<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import {
    Check,
    ChevronDown,
    Download,
    MoreVertical,
    Pencil,
    Plus,
    Star,
    Trash2,
    Upload,
    X,
} from "@lucide/vue";
import IconButton from "@/components/ui/IconButton.vue";
import { useAppStore } from "@/stores/appStore";
import { useDeviceStore } from "@/stores/deviceStore";
import { useProfileStore } from "@/stores/profileStore";

const profile = useProfileStore();
const app = useAppStore();
const device = useDeviceStore();

const open = ref(false);
const rowMenu = ref<string | null>(null);
const mode = ref<"create" | "rename" | null>(null);
const draft = ref("");
const root = ref<HTMLElement | null>(null);

/** Why a profile change cannot start; a sync or an update owns the deck. */
const busy = computed(() => device.deckWriteBlockedReason);
/** An icon button shows its label as the tooltip, so the reason joins it. */
const addProfileLabel = computed(() =>
    busy.value === undefined ? "Add profile" : `Add profile — ${busy.value}`,
);

function toggleOpen(): void {
    open.value = !open.value;
    rowMenu.value = null;
}

function close(): void {
    open.value = false;
    rowMenu.value = null;
    mode.value = null;
}

function onDocumentPointerDown(event: MouseEvent): void {
    if (root.value !== null && !root.value.contains(event.target as Node)) {
        close();
    }
}

onMounted(() => document.addEventListener("mousedown", onDocumentPointerDown));
onBeforeUnmount(() => document.removeEventListener("mousedown", onDocumentPointerDown));

function choose(name: string): void {
    close();
    void profile.intents.selectProfile(name);
}

function toggleRowMenu(name: string, event: MouseEvent): void {
    event.stopPropagation();
    rowMenu.value = rowMenu.value === name ? null : name;
}

async function setDefault(name: string): Promise<void> {
    rowMenu.value = null;
    await profile.intents.setDefaultProfile(name);
}

function startRename(name: string): void {
    rowMenu.value = null;
    mode.value = "rename";
    draft.value = name;
}

function startCreate(): void {
    rowMenu.value = null;
    mode.value = "create";
    draft.value = "";
    open.value = true;
}

function cancelEdit(): void {
    mode.value = null;
    draft.value = "";
}

async function submitEdit(): Promise<void> {
    const name = draft.value.trim();
    const current = mode.value;
    if (name === "") {
        app.pushToast("warning", "Profile name cannot be empty");
        return;
    }
    if (current === "create") {
        // Close on success; on failure the form stays open with the typed
        // name so it can be corrected.
        if (await profile.intents.createProfile(name)) {
            close();
        }
        return;
    }
    cancelEdit();
    if (current === "rename" && name !== profile.session.activeProfile) {
        await profile.intents.renameProfile(profile.session.activeProfile, name);
    }
}

async function exportProfile(name: string): Promise<void> {
    rowMenu.value = null;
    await profile.intents.exportProfile(name);
}

async function deleteProfile(name: string): Promise<void> {
    rowMenu.value = null;
    await device.deleteProfile(name);
}

async function importProfile(): Promise<void> {
    close();
    await profile.intents.importProfile();
}
</script>

<template>
    <div ref="root" class="profile-menu" :class="{ 'profile-menu--open': open }">
        <div class="sidebar__section-head">
            <p id="profile-section-title" class="sidebar__section-title">Profiles</p>
            <div class="profile-menu__head-actions">
                <IconButton
                    :label="addProfileLabel"
                    variant="ghost"
                    :disabled="busy !== undefined"
                    @click="startCreate"
                >
                    <Plus :size="14" />
                </IconButton>
                <IconButton label="Import profile" variant="ghost" @click="importProfile">
                    <Upload :size="14" />
                </IconButton>
            </div>
        </div>
        <button
            class="profile-menu__trigger"
            type="button"
            :aria-expanded="open"
            aria-labelledby="profile-section-title"
            @click="toggleOpen"
        >
            <span class="profile-menu__value">{{
                profile.session.activeProfile || "Select…"
            }}</span>
            <ChevronDown :size="14" />
        </button>

        <div v-if="open" class="profile-menu__popover" role="menu">
            <div v-if="mode !== null" class="profile-menu__edit">
                <p class="profile-menu__edit-title">
                    {{ mode === "create" ? "New profile" : "Rename profile" }}
                </p>
                <form class="profile-menu__edit-row" @submit.prevent="submitEdit">
                    <input
                        v-model="draft"
                        class="profile-menu__input"
                        type="text"
                        :placeholder="mode === 'create' ? 'New profile name' : 'Rename profile'"
                        autofocus
                    />
                    <button class="profile-menu__icon" type="submit" title="Confirm">
                        <Check :size="13" />
                    </button>
                    <button
                        class="profile-menu__icon"
                        type="button"
                        title="Cancel"
                        @click="cancelEdit"
                    >
                        <X :size="13" />
                    </button>
                </form>
            </div>

            <ul class="profile-menu__list">
                <li
                    v-for="item in profile.session.profiles"
                    :key="item.name"
                    class="profile-menu__row"
                >
                    <button
                        class="profile-menu__item"
                        :class="{
                            'profile-menu__item--active':
                                item.name === profile.session.activeProfile,
                        }"
                        type="button"
                        role="menuitem"
                        :disabled="busy !== undefined"
                        :title="busy"
                        @click="choose(item.name)"
                    >
                        <span class="profile-menu__name">{{ item.name }}</span>
                        <span v-if="item.isDefault" class="profile-menu__badge" title="Default">
                            <Star :size="11" />
                        </span>
                    </button>
                    <button
                        class="profile-menu__more"
                        type="button"
                        title="Profile actions"
                        @click="toggleRowMenu(item.name, $event)"
                    >
                        <MoreVertical :size="14" />
                    </button>

                    <div v-if="rowMenu === item.name" class="profile-menu__submenu" role="menu">
                        <button
                            class="profile-menu__subitem"
                            type="button"
                            :disabled="item.isDefault"
                            @click="setDefault(item.name)"
                        >
                            <Star :size="13" />
                            <span>Set as default</span>
                        </button>
                        <button
                            class="profile-menu__subitem"
                            type="button"
                            :disabled="busy !== undefined"
                            :title="busy ?? 'Rename'"
                            @click="startRename(item.name)"
                        >
                            <Pencil :size="13" />
                            <span>Rename</span>
                        </button>
                        <button
                            class="profile-menu__subitem"
                            type="button"
                            @click="exportProfile(item.name)"
                        >
                            <Download :size="13" />
                            <span>Export profile</span>
                        </button>
                        <button
                            class="profile-menu__subitem profile-menu__subitem--danger"
                            type="button"
                            :disabled="device.profileDeleteBlockedReason(item.name) !== undefined"
                            :title="
                                device.profileDeleteBlockedReason(item.name) ?? 'Delete profile'
                            "
                            @click="deleteProfile(item.name)"
                        >
                            <Trash2 :size="13" />
                            <span>Delete profile</span>
                        </button>
                    </div>
                </li>
            </ul>

            <p v-if="profile.session.profiles.length === 0" class="profile-menu__empty">
                No profiles yet.
            </p>
            <p v-if="busy" class="profile-menu__blocked">
                Profile changes are unavailable. {{ busy }}.
            </p>
        </div>
    </div>
</template>
