<script setup lang="ts">
import { computed, onMounted } from "vue";
import { FolderOpen, Upload } from "@lucide/vue";
import { localFlashConfirmation } from "@shared/firmwarePresentation";
import FirmwareProgress from "@/components/device/FirmwareProgress.vue";
import Button from "@/components/ui/Button.vue";
import Switch from "@/components/ui/Switch.vue";
import { useSectionQuery } from "@/composables/useSectionQuery";
import { ACCENT_OPTIONS, THEME_OPTIONS, useSettingsStore } from "@/stores/settingsStore";
import { useConfirmStore } from "@/stores/confirmStore";
import { useFirmwareStore } from "@/stores/firmwareStore";
import { DEFAULT_SETTINGS_SECTION, SETTINGS_SECTION_IDS } from "@/views/settingsSections";

const settings = useSettingsStore();
const firmware = useFirmwareStore();
const confirm = useConfirmStore();
const active = useSectionQuery("settings", SETTINGS_SECTION_IDS, DEFAULT_SETTINGS_SECTION);
const view = computed(() => firmware.presentation);

const licenses = [
    { name: "LucydDeck", license: settings.license },
    { name: "Electron", license: "MIT" },
    { name: "Vue", license: "MIT" },
    { name: "node-hid", license: "MIT / Apache-2.0" },
    { name: "sharp", license: "Apache-2.0" },
    { name: "esptool-js", license: "Apache-2.0" },
    { name: "serialport", license: "MIT" },
    { name: "lucide", license: "ISC" },
];

async function chooseImage(): Promise<void> {
    const image = await firmware.chooseLocal();
    if (image === null) {
        return;
    }
    const confirmed = await confirm.ask(localFlashConfirmation(image));
    if (!confirmed) {
        await firmware.cancel();
        return;
    }
    await firmware.flashLocal(image);
}

onMounted(() => {
    void firmware.refresh();
});
</script>

<template>
    <section class="view settings-view">
        <header class="view-header">
            <div>
                <h1 class="view-header__title">Settings</h1>
                <p class="view-header__subtitle">
                    Window and startup, appearance, data locations, build information and advanced
                    options.
                </p>
            </div>
        </header>

        <template v-if="active === 'general'">
            <div class="card">
                <div class="card__header">
                    <h2 class="card__title">Window and startup</h2>
                </div>
                <p class="settings-section__intro">
                    {{
                        settings.trayAvailable
                            ? "Closing the window keeps LucydDeck running in the tray."
                            : "The tray isn't available on this desktop, so closing the window quits LucydDeck."
                    }}
                </p>
                <div class="settings-row">
                    <div>
                        <p class="settings-row__label">Start when I sign in</p>
                        <p class="settings-row__hint">
                            {{
                                settings.trayAvailable
                                    ? "Opens in the tray."
                                    : "Opens the window when you sign in."
                            }}
                        </p>
                    </div>
                    <div class="settings-row__actions">
                        <Switch
                            :model-value="settings.launchAtLogin"
                            aria-label="Start when I sign in"
                            @update:model-value="settings.setLaunchAtLogin($event)"
                        />
                    </div>
                </div>
            </div>
        </template>

        <template v-else-if="active === 'appearance'">
            <div class="card">
                <div class="card__header">
                    <h2 class="card__title">Theme</h2>
                </div>
                <p class="settings-section__intro">
                    System follows the operating system and switches live when it changes.
                </p>
                <div class="theme-options" role="radiogroup" aria-label="Theme">
                    <button
                        v-for="option in THEME_OPTIONS"
                        :key="option.id"
                        class="theme-option"
                        :class="{ 'theme-option--active': settings.theme === option.id }"
                        type="button"
                        role="radio"
                        :aria-checked="settings.theme === option.id"
                        @click="settings.setTheme(option.id)"
                    >
                        <span
                            class="theme-option__preview"
                            :class="`theme-option__preview--${option.id}`"
                            aria-hidden="true"
                        >
                            <span class="theme-option__preview-rail"></span>
                            <span class="theme-option__preview-body"></span>
                        </span>
                        <span class="theme-option__label">{{ option.label }}</span>
                    </button>
                </div>
            </div>

            <div class="card">
                <div class="card__header">
                    <h2 class="card__title">Accent</h2>
                </div>
                <p class="settings-section__intro">
                    The accent colours focus rings, selected views and primary actions.
                </p>
                <div class="accent-options" role="radiogroup" aria-label="Accent">
                    <button
                        v-for="option in ACCENT_OPTIONS"
                        :key="option.id"
                        class="accent-swatch"
                        :class="{ 'accent-swatch--active': settings.accent === option.id }"
                        :style="{ '--swatch': option.color }"
                        type="button"
                        role="radio"
                        :aria-checked="settings.accent === option.id"
                        :aria-label="option.label"
                        :title="option.label"
                        @click="settings.setAccent(option.id)"
                    ></button>
                </div>
            </div>
        </template>

        <template v-else-if="active === 'data'">
            <div class="card">
                <div class="card__header">
                    <h2 class="card__title">Data folder</h2>
                </div>
                <p class="settings-section__intro">
                    Profiles, icons and settings live here. Back it up to keep your deck
                    configuration.
                </p>
                <div class="settings-row">
                    <div>
                        <p class="settings-row__label">Location</p>
                        <p class="settings-row__value">
                            {{ settings.dataDir || "Resolved at runtime" }}
                        </p>
                    </div>
                    <div class="settings-row__actions">
                        <Button size="sm" @click="settings.revealDataFolder()">
                            <FolderOpen :size="14" />
                            <span>Reveal folder</span>
                        </Button>
                    </div>
                </div>
                <div class="settings-row">
                    <div>
                        <p class="settings-row__label">Activity log</p>
                        <p class="settings-row__value">
                            {{ settings.logsDir || "Resolved at runtime" }}
                        </p>
                        <p class="settings-row__hint">
                            Useful if something goes wrong. Everyday tasks do not need it.
                        </p>
                    </div>
                    <div class="settings-row__actions">
                        <Button size="sm" @click="settings.openLogsFolder()">
                            <FolderOpen :size="14" />
                            <span>Open logs</span>
                        </Button>
                    </div>
                </div>
            </div>
        </template>

        <template v-else-if="active === 'about'">
            <div class="card">
                <div class="card__header">
                    <h2 class="card__title">About LucydDeck</h2>
                </div>
                <div class="about-grid">
                    <div class="about-item">
                        <p class="about-item__label">Version</p>
                        <p class="about-item__value">{{ settings.version || "—" }}</p>
                    </div>
                    <div class="about-item">
                        <p class="about-item__label">License</p>
                        <p class="about-item__value">{{ settings.license }}</p>
                    </div>
                    <div class="about-item">
                        <p class="about-item__label">Repository</p>
                        <p class="about-item__value">
                            <a
                                v-if="settings.repository"
                                :href="settings.repository"
                                target="_blank"
                                rel="noreferrer"
                            >
                                {{ settings.repository }}
                            </a>
                            <span v-else>—</span>
                        </p>
                    </div>
                </div>
            </div>

            <div class="card">
                <div class="card__header">
                    <h2 class="card__title">Licenses</h2>
                </div>
                <ul class="about-licenses">
                    <li v-for="item in licenses" :key="item.name">
                        {{ item.name }} — {{ item.license }}
                    </li>
                </ul>
            </div>
        </template>

        <template v-else>
            <div class="card">
                <div class="card__header">
                    <h2 class="card__title">Local firmware image</h2>
                </div>
                <p class="settings-section__intro">
                    For testing a firmware image built for this deck. It writes only the firmware,
                    so your profiles, pages, icons and active page stay on the deck.
                </p>

                <div class="settings-row">
                    <div>
                        <p class="settings-row__label">Local image</p>
                        <p class="settings-row__value">{{ view.localFlash.imageLabel }}</p>
                    </div>
                    <div class="settings-row__actions">
                        <Button
                            size="sm"
                            :loading="view.localFlash.loading"
                            :disabled="!view.localFlash.canChoose"
                            @click="chooseImage()"
                        >
                            <Upload :size="14" />
                            <span>Flash local image…</span>
                        </Button>
                    </div>
                </div>
            </div>
            <FirmwareProgress />
        </template>
    </section>
</template>
