<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { AlertTriangle, Copy } from "@lucide/vue";
import type { PluginLogEntry, PluginLogLevel, PluginMeta } from "@shared/ipc";
import Button from "@/components/ui/Button.vue";
import Dialog from "@/components/ui/Dialog.vue";
import Input from "@/components/ui/Input.vue";
import LoadingState from "@/components/ui/LoadingState.vue";
import Select from "@/components/ui/Select.vue";
import Switch from "@/components/ui/Switch.vue";
import { usePluginStore } from "@/stores/pluginStore";

const props = defineProps<{
    plugin: PluginMeta;
}>();

const emit = defineEmits<{
    (event: "close"): void;
}>();

const store = usePluginStore();

const LEVEL_RANK: Record<PluginLogLevel, number> = {
    debug: 0,
    info: 1,
    warn: 2,
    error: 3,
};

const LEVEL_LABELS: Record<PluginLogLevel, string> = {
    error: "Error",
    warn: "Warning",
    info: "Info",
    debug: "Debug",
};

const LEVEL_OPTIONS = [
    { value: "all", label: "All levels" },
    { value: "info", label: "Info and above" },
    { value: "warn", label: "Warnings and above" },
    { value: "error", label: "Errors only" },
];

const loading = ref(true);
const loadError = ref<string | null>(null);
const search = ref("");
const minLevel = ref("all");
const follow = ref(true);
const copied = ref(false);
const list = ref<HTMLElement | null>(null);
let copiedTimer: ReturnType<typeof setTimeout> | null = null;

const entries = computed<PluginLogEntry[]>(() => store.logEntries[props.plugin.handle] ?? []);
const dropped = computed(() => store.logDropped[props.plugin.handle] ?? 0);
const stopped = computed(() => !props.plugin.enabled || props.plugin.status === "stopped");

const filtered = computed<PluginLogEntry[]>(() => {
    const query = search.value.trim().toLowerCase();
    const minimum =
        minLevel.value === "all" ? 0 : (LEVEL_RANK[minLevel.value as PluginLogLevel] ?? 0);
    return entries.value.filter((entry) => {
        if (LEVEL_RANK[entry.level] < minimum) {
            return false;
        }
        if (query === "") {
            return true;
        }
        return entry.message.toLowerCase().includes(query);
    });
});

const copyDisabled = computed(() => filtered.value.length === 0);

function formatTime(timestamp: number): string {
    const date = new Date(timestamp);
    const hours = String(date.getHours()).padStart(2, "0");
    const minutes = String(date.getMinutes()).padStart(2, "0");
    const seconds = String(date.getSeconds()).padStart(2, "0");
    return `${hours}:${minutes}:${seconds}`;
}

function copyLine(entry: PluginLogEntry): string {
    return `[${formatTime(entry.timestamp)}] [${LEVEL_LABELS[entry.level].toUpperCase()}] ${entry.message}`;
}

async function load(): Promise<void> {
    loading.value = true;
    loadError.value = null;
    const error = await store.loadLogs(props.plugin.handle);
    if (error !== null) {
        loadError.value = error;
        loading.value = false;
        return;
    }
    loadError.value = null;
    loading.value = false;
    await nextTick();
    if (follow.value) {
        scrollToBottom();
    }
}

async function copy(): Promise<void> {
    if (copyDisabled.value) {
        return;
    }
    const text = filtered.value.map(copyLine).join("\n");
    try {
        await navigator.clipboard.writeText(text);
    } catch {
        return;
    }
    copied.value = true;
    if (copiedTimer !== null) {
        clearTimeout(copiedTimer);
    }
    copiedTimer = setTimeout(() => {
        copied.value = false;
        copiedTimer = null;
    }, 2000);
}

function scrollToBottom(): void {
    const element = list.value;
    if (element === null) {
        return;
    }
    element.scrollTop = element.scrollHeight;
}

function onScroll(): void {
    const element = list.value;
    if (element === null) {
        return;
    }
    const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight <= 4;
    if (!atBottom && follow.value) {
        follow.value = false;
    }
}

const lastVisibleSeq = computed(() => filtered.value.at(-1)?.seq ?? null);

watch(lastVisibleSeq, async () => {
    if (!follow.value) {
        return;
    }
    await nextTick();
    scrollToBottom();
});

watch(follow, async (on) => {
    if (!on) {
        return;
    }
    await nextTick();
    scrollToBottom();
});

onMounted(() => {
    void load();
});

onBeforeUnmount(() => {
    if (copiedTimer !== null) {
        clearTimeout(copiedTimer);
        copiedTimer = null;
    }
    store.cancelLogLoad(props.plugin.handle);
});
</script>

<template>
    <Dialog
        :title="`${plugin.name} logs`"
        description="Messages from this plugin in this session."
        size="lg"
        @close="emit('close')"
    >
        <p v-if="plugin.error" class="plugin-log__error">
            <AlertTriangle :size="13" />
            <span>{{ plugin.error }}</span>
        </p>
        <p v-if="stopped" class="plugin-log__note">
            This plugin is stopped. Start it to see new messages.
        </p>

        <div class="plugin-log__toolbar">
            <Input
                class="plugin-log__search"
                type="search"
                placeholder="Search logs"
                aria-label="Search logs"
                :model-value="search"
                @update:model-value="search = String($event)"
            />
            <Select
                class="plugin-log__level"
                :model-value="minLevel"
                :options="LEVEL_OPTIONS"
                aria-label="Minimum level"
                @update:model-value="minLevel = $event"
            />
            <Switch v-model="follow" label="Follow" aria-label="Follow new logs" />
            <Button size="sm" :disabled="copyDisabled" @click="copy">
                <Copy :size="12" />
                <span>Copy</span>
            </Button>
            <span class="plugin-log__copied" role="status" aria-live="polite">
                {{ copied ? "Copied" : "" }}
            </span>
        </div>

        <LoadingState v-if="loading" label="Loading logs…" />

        <div v-else-if="loadError !== null" class="plugin-log__load-error" role="alert">
            <p class="plugin-log__load-error-text">{{ loadError }}</p>
            <Button size="sm" @click="load">Try again</Button>
        </div>

        <template v-else>
            <p v-if="entries.length === 0" class="plugin-log__empty">
                No logs yet. Messages from this plugin appear here while the app is open.
            </p>
            <template v-else>
                <p v-if="filtered.length === 0" class="plugin-log__empty">
                    No logs match your filters.
                </p>
                <div
                    v-show="filtered.length > 0"
                    ref="list"
                    class="plugin-log__list"
                    tabindex="0"
                    :aria-label="`${plugin.name} log lines`"
                    @scroll="onScroll"
                >
                    <p v-if="dropped > 0" class="plugin-log__dropped">
                        Older entries are not shown.
                    </p>
                    <div
                        v-for="entry in filtered"
                        :key="entry.seq"
                        class="plugin-log__entry"
                        :class="`plugin-log__entry--${entry.level}`"
                    >
                        <span class="plugin-log__time">{{ formatTime(entry.timestamp) }}</span>
                        <span class="plugin-log__level-label">{{ LEVEL_LABELS[entry.level] }}</span>
                        <span class="plugin-log__message">{{ entry.message }}</span>
                    </div>
                </div>
            </template>
        </template>

        <template #footer>
            <Button variant="ghost" @click="emit('close')">Close</Button>
        </template>
    </Dialog>
</template>

<style scoped>
.plugin-log__error {
    display: flex;
    align-items: flex-start;
    gap: var(--space-xs);
    margin: 0 0 var(--space-md);
    color: var(--color-error);
    font-size: 0.8rem;
    line-height: 1.45;
}

.plugin-log__note {
    margin: 0 0 var(--space-md);
    color: var(--color-text-dim);
    font-size: 0.8rem;
    line-height: 1.45;
}

.plugin-log__toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-sm);
    margin-bottom: var(--space-md);
}

.plugin-log__search {
    flex: 1 1 180px;
    width: auto;
}

.plugin-log__level {
    width: auto;
    min-width: 150px;
}

.plugin-log__copied {
    min-width: 3.5em;
    color: var(--color-success);
    font-size: 0.76rem;
}

.plugin-log__load-error {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-sm);
    padding: var(--space-sm) var(--space-md);
    border: 1px solid color-mix(in srgb, var(--color-error) 45%, var(--color-border));
    border-radius: var(--radius-md);
    background-color: var(--color-error-subtle);
    color: var(--color-error);
    font-size: 0.82rem;
}

.plugin-log__load-error-text {
    flex: 1;
    min-width: 0;
    margin: 0;
    line-height: 1.45;
}

.plugin-log__empty {
    margin: 0;
    padding: var(--space-md);
    border: 1px dashed var(--color-border);
    border-radius: var(--radius-md);
    color: var(--color-text-faint);
    font-size: 0.82rem;
    line-height: 1.5;
}

.plugin-log__list {
    max-height: min(52vh, 420px);
    overflow-y: auto;
    padding: var(--space-xs);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    background-color: var(--color-bg);
    font-family: var(--font-mono);
    font-size: 0.76rem;
    line-height: 1.5;
    outline: none;
}

.plugin-log__list:focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
    box-shadow: var(--shadow-focus);
}

.plugin-log__dropped {
    margin: 0 0 var(--space-xs);
    color: var(--color-text-faint);
    font-family: var(--font-sans);
    font-size: 0.74rem;
}

.plugin-log__entry {
    display: grid;
    grid-template-columns: max-content max-content minmax(0, 1fr);
    gap: var(--space-sm);
    padding: 2px var(--space-xs);
    border-radius: var(--radius-sm);
}

.plugin-log__time {
    color: var(--color-text-faint);
}

.plugin-log__level-label {
    font-weight: 600;
}

.plugin-log__entry--error .plugin-log__level-label {
    color: var(--color-error);
}

.plugin-log__entry--warn .plugin-log__level-label {
    color: var(--color-warning);
}

.plugin-log__entry--info .plugin-log__level-label {
    color: var(--color-accent);
}

.plugin-log__entry--debug .plugin-log__level-label {
    color: var(--color-text-faint);
}

.plugin-log__message {
    min-width: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
}
</style>
