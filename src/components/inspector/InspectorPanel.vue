<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import {
    AlertTriangle,
    ArrowDown,
    ArrowUp,
    GripVertical,
    Image as ImageIcon,
    LayoutGrid,
    Plus,
    Trash2,
    X,
    Zap,
} from "@lucide/vue";
import type { ActionTypeDef, PluginRegistration } from "@/actions/registry";
import {
    INTERNAL_ACTION_TYPES,
    loadPluginRegistrations,
    pluginRegistrationsToTypes,
} from "@/actions/registry";
import { inspectorView } from "@/editor/inspectorProjection";
import Button from "@/components/ui/Button.vue";
import SaveIndicator from "@/components/editor/SaveIndicator.vue";
import { useAppStore } from "@/stores/appStore";
import { useIconStore } from "@/stores/iconStore";
import { usePluginStore } from "@/stores/pluginStore";
import { useProfileStore } from "@/stores/profileStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { readCssToken } from "@/theme/cssTokens";
import ActionStepEditor from "./ActionStepEditor.vue";
import AddActionDock from "./AddActionDock.vue";
import { CATEGORY_ICONS } from "./categoryIcons";
import IconGallery from "./IconGallery.vue";
import IconImportDialog from "./IconImportDialog.vue";
import IconQuickMenu from "./IconQuickMenu.vue";

const profile = useProfileStore();
const icons = useIconStore();
const settings = useSettingsStore();
const app = useAppStore();
const pluginState = usePluginStore();

const pluginRegistrations = ref<PluginRegistration[]>([]);
const types = computed<ActionTypeDef[]>(() => [
    ...INTERNAL_ACTION_TYPES,
    ...pluginRegistrationsToTypes(pluginRegistrations.value),
]);

const galleryOpen = ref(false);
const galleryReturnFocus = ref<HTMLElement | null>(null);
const importOpen = ref(false);
const dockOpen = ref(true);
const openStep = ref<number | null>(null);
const appendAfter = ref(false);
const dragIndex = ref<number | null>(null);
const overIndex = ref<number | null>(null);
const previewDataUrl = ref<string | null>(null);
const previewResolved = ref(false);
const listScroll = ref<HTMLElement | null>(null);

const steps = computed(() => profile.editor.selected.steps);
const currentImageName = computed(() => profile.editor.selected.button?.imageName ?? "");
const actionRows = computed(() => view.value.actions?.rows ?? []);

const fallbackBackground = (): string => readCssToken("--color-bg-elevated", "#1c2129");

const livePages = computed(() =>
    profile.session.pages.map((page) =>
        page.id === profile.session.currentPageId
            ? { ...page, name: profile.editor.page.name }
            : page,
    ),
);

const view = computed(() => {
    // Re-read after a theme switch so the native picker and swatch agree.
    void settings.theme;
    void settings.accent;
    return inspectorView({
        hasProfile: profile.session.hasProfile,
        hasPage: profile.session.hasPage,
        page: profile.editor.page,
        selection: {
            keys: profile.editor.selection.keys,
            key: profile.editor.selection.key,
            count: profile.editor.selection.count,
            isMulti: profile.editor.selection.isMulti,
        },
        selected: {
            button: profile.editor.selected.button,
            steps: profile.editor.selected.steps,
        },
        externalChange: profile.editor.save.externalChange !== null,
        appendAfter: appendAfter.value,
        fallbackBackground: fallbackBackground(),
        preview: { resolved: previewResolved.value, dataUrl: previewDataUrl.value },
        plugins: pluginState.plugins,
        version: settings.version,
        pages: livePages.value,
    });
});

watch(
    () =>
        [
            profile.editor.selected.button?.imageName,
            currentImageName.value === "" ? null : icons.previews[currentImageName.value],
        ] as const,
    async ([name]) => {
        previewDataUrl.value = null;
        previewResolved.value = false;
        if (name === undefined || name === "") {
            previewResolved.value = true;
            return;
        }
        const dataUrl = await icons.ensurePreview(name);
        if (profile.editor.selected.button?.imageName === name) {
            previewDataUrl.value = dataUrl;
            previewResolved.value = true;
        }
    },
    { immediate: true },
);

watch(
    () =>
        [
            profile.session.activeProfile,
            profile.session.currentPageId,
            profile.editor.selection.key,
        ] as const,
    () => {
        openStep.value = null;
        appendAfter.value = false;
        galleryOpen.value = false;
        importOpen.value = false;
    },
);

watch(
    () => steps.value.length,
    (length) => {
        if (openStep.value !== null && openStep.value >= length) {
            openStep.value = length > 0 ? length - 1 : null;
        }
        if (length !== 1) {
            appendAfter.value = false;
        }
    },
);

onMounted(async () => {
    await icons.refresh();
    // Follow the shared list so a reload or HMR still sees running plugins.
    await pluginState.init();
    pluginRegistrations.value = await loadPluginRegistrations();
});

watch(
    () => pluginState.registrationRevision,
    async () => {
        pluginRegistrations.value = await loadPluginRegistrations();
    },
);

function onLabelInput(event: Event): void {
    profile.intents.setLabel((event.target as HTMLInputElement).value);
}

function onColorInput(event: Event): void {
    profile.intents.setBackgroundColor((event.target as HTMLInputElement).value);
}

function onBulkColorInput(event: Event): void {
    profile.intents.setBackgroundColor((event.target as HTMLInputElement).value);
}

function selectIcon(name: string): void {
    profile.intents.setImageName(name);
    if (name !== "") {
        icons.markRecent(name);
    }
}

function selectBulkIcon(name: string): void {
    profile.intents.setImageName(name);
    if (name !== "") {
        icons.markRecent(name);
    }
}

function onGallerySelect(name: string): void {
    if (profile.editor.selection.isMulti) {
        selectBulkIcon(name);
    } else {
        selectIcon(name);
    }
    galleryOpen.value = false;
}

function onImported(name: string): void {
    if (profile.editor.selection.isMulti) {
        selectBulkIcon(name);
    } else {
        selectIcon(name);
    }
    importOpen.value = false;
    galleryOpen.value = false;
    app.pushToast("success", `Imported icon "${name}"`);
}

function openImport(): void {
    galleryOpen.value = false;
    importOpen.value = true;
}

function openGallery(trigger: HTMLElement | null = null): void {
    galleryReturnFocus.value = trigger ?? (document.activeElement as HTMLElement | null);
    galleryOpen.value = true;
}

function clearKeys(): void {
    profile.intents.clearKeys();
    openStep.value = null;
}

function startAppend(): void {
    appendAfter.value = true;
    dockOpen.value = true;
    openStep.value = null;
}

function cancelAppend(): void {
    appendAfter.value = false;
}

function addStep(action: string): void {
    const append = appendAfter.value || steps.value.length > 1;
    profile.intents.addStep(action, append ? "append" : "replace");
    appendAfter.value = false;
    openStep.value = null;
    void nextTick(() => {
        if (steps.value.length > 1 && listScroll.value !== null) {
            listScroll.value.scrollTop = listScroll.value.scrollHeight;
        }
    });
}

function toggleStep(index: number): void {
    openStep.value = openStep.value === index ? null : index;
}

function updateStep(index: number, raw: string): void {
    profile.intents.updateStep(index, raw);
}

function removeStep(index: number): void {
    const wasOpen = openStep.value;
    profile.intents.removeStep(index);
    if (wasOpen === index) {
        openStep.value = null;
    } else if (wasOpen !== null && wasOpen > index) {
        openStep.value = wasOpen - 1;
    }
}

function moveStep(index: number, delta: -1 | 1): void {
    const target = index + delta;
    if (target < 0 || target >= steps.value.length) {
        return;
    }
    profile.intents.moveStep(index, target);
    if (openStep.value === index) {
        openStep.value = target;
    } else if (openStep.value === target) {
        openStep.value = index;
    }
}

function onDragStart(index: number, event: DragEvent): void {
    dragIndex.value = index;
    overIndex.value = index;
    if (event.dataTransfer !== null) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", String(index));
    }
}

function onDragOver(index: number, event: DragEvent): void {
    event.preventDefault();
    overIndex.value = index;
    if (event.dataTransfer !== null) {
        event.dataTransfer.dropEffect = "move";
    }
}

function onDrop(index: number): void {
    const from = dragIndex.value;
    dragIndex.value = null;
    overIndex.value = null;
    if (from === null || from === index) {
        return;
    }
    profile.intents.moveStep(from, index);
    openStep.value = index;
}

function onDragEnd(): void {
    dragIndex.value = null;
    overIndex.value = null;
}
</script>

<template>
    <div class="inspector-panel">
        <div v-if="view.externalBanner" class="panel-banner" role="status">
            <AlertTriangle :size="13" />
            <span class="panel-banner__text">{{ view.externalBanner.text }}</span>
            <button
                class="panel-banner__action"
                type="button"
                @click="profile.intents.reloadExternalPage()"
            >
                {{ view.externalBanner.reloadLabel }}
            </button>
            <button
                class="panel-banner__action panel-banner__action--primary"
                type="button"
                @click="profile.intents.keepLocalPage()"
            >
                {{ view.externalBanner.keepLabel }}
            </button>
        </div>

        <div v-if="view.bulk" class="inspector-panel__body">
            <header class="key-head key-head--bulk">
                <div class="key-head__body">
                    <div class="key-head__title-row">
                        <h3 class="bulk__title">{{ view.bulk.title }}</h3>
                        <Button variant="danger" size="sm" @click="clearKeys">
                            <Trash2 :size="12" />
                            <span>{{ view.bulk.clearLabel }}</span>
                        </Button>
                    </div>
                    <p class="bulk__meta">{{ view.bulk.meta }}</p>
                    <input
                        class="key-head__title bulk__label"
                        type="text"
                        :value="view.bulk.label"
                        :placeholder="view.bulk.labelPlaceholder"
                        :aria-label="view.bulk.labelAriaLabel"
                        :title="view.bulk.labelTitle"
                        @input="onLabelInput"
                    />
                    <div class="key-head__appearance">
                        <div
                            class="appearance-control appearance-control--color"
                            :title="view.bulk.colorTitle"
                        >
                            <label class="appearance-control__pick">
                                <span
                                    class="appearance-control__swatch"
                                    :style="{ backgroundColor: view.bulk.color }"
                                ></span>
                                <span>{{ view.bulk.colorLabel }}</span>
                                <input
                                    class="appearance-control__input"
                                    type="color"
                                    :value="view.bulk.color"
                                    :aria-label="view.bulk.colorAriaLabel"
                                    @input="onBulkColorInput"
                                />
                            </label>
                            <button
                                class="appearance-reset"
                                type="button"
                                :title="view.bulk.resetTitle"
                                :aria-label="view.bulk.resetAriaLabel"
                                :disabled="!view.bulk.hasColor"
                                @click="profile.intents.setBackgroundColor('')"
                            >
                                <X :size="11" />
                            </button>
                        </div>
                        <IconQuickMenu
                            :selected="''"
                            @select="selectBulkIcon"
                            @browse="openGallery"
                        >
                            <template #trigger="{ toggle, open, menuId }">
                                <button
                                    class="appearance-control"
                                    type="button"
                                    :aria-expanded="open"
                                    aria-haspopup="menu"
                                    :aria-controls="menuId"
                                    :title="view.bulk.iconTitle"
                                    @click="toggle"
                                >
                                    <ImageIcon :size="14" />
                                    <span>{{ view.bulk.iconLabel }}</span>
                                </button>
                            </template>
                        </IconQuickMenu>
                    </div>
                    <p class="bulk__hint">{{ view.bulk.hint }}</p>
                </div>
            </header>
        </div>

        <div v-else-if="view.key" class="inspector-panel__body">
            <header class="key-head">
                <IconQuickMenu
                    :selected="currentImageName"
                    @select="selectIcon"
                    @browse="openGallery"
                >
                    <template #trigger="{ toggle, open, menuId }">
                        <button
                            class="key-head__preview"
                            :style="{ '--key-bg': view.key.backgroundColor }"
                            type="button"
                            :aria-expanded="open"
                            aria-haspopup="menu"
                            :aria-controls="menuId"
                            :title="view.key.previewTitle"
                            @click="toggle"
                        >
                            <img
                                v-if="view.key.previewDataUrl"
                                class="key-head__preview-image"
                                :src="view.key.previewDataUrl"
                                alt=""
                            />
                            <span
                                v-else-if="view.key.missingIcon"
                                class="key-head__preview-missing"
                                :title="view.key.missingIconTitle"
                            >
                                <AlertTriangle :size="18" />
                            </span>
                            <ImageIcon v-else :size="22" class="key-head__preview-empty" />
                        </button>
                    </template>
                </IconQuickMenu>

                <div class="key-head__body">
                    <div class="key-head__title-row">
                        <input
                            class="key-head__title"
                            type="text"
                            :value="view.key.label"
                            :placeholder="view.key.labelPlaceholder"
                            :aria-label="view.key.labelAriaLabel"
                            @input="onLabelInput"
                        />
                        <Button
                            class="key-head__clear"
                            variant="danger"
                            size="sm"
                            :title="view.key.clearTitle"
                            @click="clearKeys"
                        >
                            <Trash2 :size="12" />
                            <span>{{ view.key.clearLabel }}</span>
                        </Button>
                    </div>

                    <div class="key-head__appearance">
                        <div
                            class="appearance-control appearance-control--color"
                            :title="view.key.colorTitle"
                        >
                            <label class="appearance-control__pick">
                                <span
                                    class="appearance-control__swatch"
                                    :style="{ backgroundColor: view.key.backgroundColor }"
                                ></span>
                                <span>{{ view.key.colorLabel }}</span>
                                <input
                                    class="appearance-control__input"
                                    type="color"
                                    :value="view.key.backgroundColor"
                                    :aria-label="view.key.colorAriaLabel"
                                    @input="onColorInput"
                                />
                            </label>
                            <button
                                class="appearance-reset"
                                type="button"
                                :title="view.key.resetTitle"
                                :aria-label="view.key.resetAriaLabel"
                                :disabled="!view.key.hasColor"
                                @click="profile.intents.setBackgroundColor('')"
                            >
                                <X :size="11" />
                            </button>
                        </div>
                        <IconQuickMenu
                            :selected="currentImageName"
                            @select="selectIcon"
                            @browse="openGallery"
                        >
                            <template #trigger="{ toggle, open, menuId }">
                                <button
                                    class="appearance-control"
                                    type="button"
                                    :aria-expanded="open"
                                    aria-haspopup="menu"
                                    :aria-controls="menuId"
                                    :title="view.key.iconTitle"
                                    @click="toggle"
                                >
                                    <img
                                        v-if="view.key.previewDataUrl"
                                        class="appearance-control__icon"
                                        :src="view.key.previewDataUrl"
                                        alt=""
                                    />
                                    <span
                                        v-else-if="view.key.missingIcon"
                                        class="appearance-control__warning"
                                    >
                                        <AlertTriangle :size="13" />
                                    </span>
                                    <ImageIcon v-else :size="14" />
                                    <span>{{ view.key.iconLabel }}</span>
                                </button>
                            </template>
                        </IconQuickMenu>
                    </div>
                </div>
            </header>

            <section class="action-section" aria-label="Action sequence">
                <div class="action-section__bar">
                    <span>{{ view.actions?.sectionTitle }}</span>
                    <span v-if="view.actions?.sectionMeta" class="action-section__meta">
                        {{ view.actions.sectionMeta }}
                    </span>
                </div>

                <div ref="listScroll" class="action-section__scroll">
                    <p v-if="actionRows.length === 0" class="action-empty">
                        {{ view.actions?.emptyText }}
                    </p>

                    <template v-else-if="actionRows.length === 1">
                        <article
                            class="step-card"
                            :class="{
                                'step-card--open': openStep === 0,
                                'step-card--invalid': actionRows[0]?.invalid !== null,
                            }"
                        >
                            <div class="step-card__row">
                                <button
                                    class="step-card__main"
                                    type="button"
                                    :aria-expanded="openStep === 0"
                                    @click="toggleStep(0)"
                                >
                                    <span
                                        class="cat-icon"
                                        :class="`cat-icon--${actionRows[0]?.category ?? 'commands'}`"
                                    >
                                        <component
                                            :is="
                                                CATEGORY_ICONS[
                                                    actionRows[0]?.category ?? 'commands'
                                                ]
                                            "
                                            :size="18"
                                        />
                                    </span>
                                    <span class="step-card__body">
                                        <span class="step-card__label">
                                            {{ actionRows[0]?.label }}
                                        </span>
                                        <span class="step-card__detail">
                                            {{ actionRows[0]?.displayDetail }}
                                        </span>
                                    </span>
                                </button>
                                <span class="row-controls">
                                    <button
                                        class="row-control row-control--danger"
                                        type="button"
                                        :title="view.actions?.removeActionTitle"
                                        @click="removeStep(0)"
                                    >
                                        <Trash2 :size="12" />
                                    </button>
                                </span>
                            </div>
                            <p v-if="actionRows[0]?.advisory" class="step-advisory">
                                <AlertTriangle :size="12" />
                                <span>{{ actionRows[0].advisory }}</span>
                            </p>
                            <ActionStepEditor
                                v-if="openStep === 0"
                                :raw="actionRows[0]?.raw ?? ''"
                                :types="types"
                                :pages="livePages"
                                @update="updateStep(0, $event)"
                            />
                        </article>

                        <button
                            v-if="!appendAfter"
                            class="add-step-link"
                            type="button"
                            @click="startAppend"
                        >
                            <Plus :size="12" />
                            <span>{{ view.actions?.addStepAfterLabel }}</span>
                        </button>
                    </template>

                    <ol v-else class="sequence-list">
                        <li
                            v-for="row in actionRows"
                            :key="row.index"
                            class="sequence-item"
                            :class="{
                                'sequence-item--open': openStep === row.index,
                                'sequence-item--invalid': row.invalid !== null,
                                'sequence-item--drag-over':
                                    overIndex === row.index && dragIndex !== null,
                            }"
                            @dragover="onDragOver(row.index, $event)"
                            @drop="onDrop(row.index)"
                            @dragend="onDragEnd"
                        >
                            <div class="sequence-item__row">
                                <span
                                    class="sequence-item__handle"
                                    draggable="true"
                                    :title="view.actions?.dragTitle"
                                    @dragstart="onDragStart(row.index, $event)"
                                >
                                    <GripVertical :size="13" />
                                </span>
                                <button
                                    class="sequence-item__main"
                                    type="button"
                                    :aria-expanded="openStep === row.index"
                                    @click="toggleStep(row.index)"
                                >
                                    <span class="sequence-item__num">{{ row.index + 1 }}</span>
                                    <span class="cat-icon" :class="`cat-icon--${row.category}`">
                                        <component :is="CATEGORY_ICONS[row.category]" :size="14" />
                                    </span>
                                    <span class="sequence-item__text">
                                        <span class="sequence-item__label">
                                            {{ row.label }}
                                        </span>
                                        <span class="sequence-item__detail">
                                            {{ row.displayDetail }}
                                        </span>
                                    </span>
                                </button>
                                <span class="row-controls">
                                    <button
                                        class="row-control"
                                        type="button"
                                        :title="view.actions?.moveUpTitle"
                                        :disabled="row.index === 0"
                                        @click="moveStep(row.index, -1)"
                                    >
                                        <ArrowUp :size="12" />
                                    </button>
                                    <button
                                        class="row-control"
                                        type="button"
                                        :title="view.actions?.moveDownTitle"
                                        :disabled="row.index === actionRows.length - 1"
                                        @click="moveStep(row.index, 1)"
                                    >
                                        <ArrowDown :size="12" />
                                    </button>
                                    <button
                                        class="row-control row-control--danger"
                                        type="button"
                                        :title="view.actions?.removeStepTitle"
                                        @click="removeStep(row.index)"
                                    >
                                        <Trash2 :size="12" />
                                    </button>
                                </span>
                            </div>
                            <p v-if="row.advisory" class="step-advisory">
                                <AlertTriangle :size="12" />
                                <span>{{ row.advisory }}</span>
                            </p>
                            <ActionStepEditor
                                v-if="openStep === row.index"
                                :raw="row.raw"
                                :types="types"
                                :pages="livePages"
                                @update="updateStep(row.index, $event)"
                            />
                        </li>
                    </ol>
                </div>
            </section>

            <AddActionDock
                v-model:open="dockOpen"
                :types="types"
                :registrations="pluginRegistrations"
                :submit-label="view.actions?.submitLabel ?? ''"
                :append-after="view.actions?.appendLabel ?? null"
                :reset-key="profile.editor.selection.key"
                :pages="livePages"
                @add="addStep"
                @cancel-append="cancelAppend"
            />
        </div>

        <div v-else class="inspector-panel__empty">
            <LayoutGrid :size="22" />
            <p>{{ view.empty?.text }}</p>
        </div>

        <footer class="panel-foot">
            <span class="panel-foot__version">
                <Zap :size="11" />
                <span>LucydDeck {{ view.footer.versionLabel }}</span>
            </span>
            <SaveIndicator
                v-if="profile.session.hasPage"
                class="panel-foot__status"
                :save-state="profile.editor.save.state"
                :invalid-step-count="profile.editor.save.invalidStepCount"
                :retryable="false"
            />
        </footer>

        <IconGallery
            v-if="galleryOpen"
            :return-focus="galleryReturnFocus"
            :selected="profile.editor.selection.isMulti ? '' : currentImageName"
            @select="onGallerySelect"
            @import="openImport"
            @close="galleryOpen = false"
        />
        <IconImportDialog v-if="importOpen" @imported="onImported" @close="importOpen = false" />
    </div>
</template>
