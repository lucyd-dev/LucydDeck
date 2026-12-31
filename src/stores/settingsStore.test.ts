import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { DEFAULT_APP_SETTINGS, type AppSettings } from "@shared/settings";
import type { SettingsSnapshot } from "@shared/ipc";

const mocks = vi.hoisted(() => ({
    get: vi.fn(),
    set: vi.fn(),
    pushToast: vi.fn(),
}));

vi.mock("@/ipc/client", () => ({
    settingsClient: { get: mocks.get, set: mocks.set },
}));
vi.mock("@/stores/appStore", () => ({
    useAppStore: () => ({ pushToast: mocks.pushToast }),
}));

import { useSettingsStore } from "./settingsStore";

function snapshot(
    overrides: Partial<AppSettings> = {},
    extra: Partial<SettingsSnapshot> = {},
): SettingsSnapshot {
    return {
        settings: { ...DEFAULT_APP_SETTINGS, ...overrides },
        dataDir: "/data",
        logsDir: "/logs",
        version: "1.0.0",
        repository: "https://example.test",
        license: "MIT",
        trayAvailable: true,
        ...extra,
    };
}

interface FakeRoot {
    dataset: Record<string, string>;
    style: {
        colorScheme: string;
        setProperty: ReturnType<typeof vi.fn>;
    };
}

let root: FakeRoot;
let mediaListeners: Array<(event: { matches: boolean }) => void>;
let systemDark: boolean;

beforeEach(() => {
    setActivePinia(createPinia());
    mocks.get.mockReset().mockResolvedValue({ ok: true, data: snapshot() });
    mocks.set.mockReset().mockResolvedValue({ ok: true, data: snapshot() });
    mocks.pushToast.mockReset();
    root = { dataset: {}, style: { colorScheme: "", setProperty: vi.fn() } };
    mediaListeners = [];
    systemDark = true;
    vi.stubGlobal("document", { documentElement: root });
    vi.stubGlobal("window", {
        matchMedia: vi.fn(() => ({
            get matches() {
                return systemDark;
            },
            addEventListener: (_event: string, listener: (event: { matches: boolean }) => void) => {
                mediaListeners.push(listener);
            },
        })),
    });
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("settingsStore theme and accent", () => {
    it("applies the stored theme and accent to the document root after init", async () => {
        mocks.get.mockResolvedValue({
            ok: true,
            data: snapshot({ theme: "light", accent: "green" }),
        });
        const store = useSettingsStore();
        await store.init();

        expect(root.dataset.theme).toBe("light");
        expect(root.dataset.accent).toBe("green");
        expect(root.style.colorScheme).toBe("light");
        expect(root.style.setProperty).toHaveBeenCalledWith("--color-accent", expect.any(String));
    });

    it("follows the operating system while the preference is System", async () => {
        const store = useSettingsStore();
        await store.init();
        expect(root.dataset.theme).toBe("dark");

        systemDark = false;
        mediaListeners.forEach((listener) => listener({ matches: false }));
        expect(root.dataset.theme).toBe("light");
    });

    it("does not switch to the system theme after choosing Dark", async () => {
        const store = useSettingsStore();
        await store.init();
        mocks.set.mockResolvedValue({
            ok: true,
            data: snapshot({ theme: "dark" }),
        });

        await store.setTheme("dark");
        systemDark = false;
        mediaListeners.forEach((listener) => listener({ matches: false }));

        expect(root.dataset.theme).toBe("dark");
        expect(mocks.set).toHaveBeenCalledWith({ theme: "dark" });
    });

    it("exposes the sign-in default and tray availability from the snapshot", async () => {
        mocks.get.mockResolvedValue({
            ok: true,
            data: snapshot({ launchAtLogin: false }, { trayAvailable: false }),
        });
        const store = useSettingsStore();
        await store.init();

        expect(store.launchAtLogin).toBe(false);
        expect(store.trayAvailable).toBe(false);
        expect("closeToTray" in store.settings).toBe(false);
    });

    it("persists start at sign-in and rolls back with a toast when it fails", async () => {
        const store = useSettingsStore();
        await store.init();
        expect(store.launchAtLogin).toBe(true);
        mocks.set.mockResolvedValue({
            ok: true,
            data: snapshot({ launchAtLogin: false }),
        });

        await store.setLaunchAtLogin(false);

        expect(mocks.set).toHaveBeenCalledWith({ launchAtLogin: false });
        expect(store.launchAtLogin).toBe(false);

        mocks.set.mockResolvedValue({ ok: false, error: "Could not update the sign-in setting." });
        await store.setLaunchAtLogin(true);

        expect(store.launchAtLogin).toBe(false);
        expect(mocks.pushToast).toHaveBeenCalledWith(
            "error",
            "Could not update the sign-in setting.",
        );
    });

    it("restores the previous accent when saving the preference fails", async () => {
        const store = useSettingsStore();
        await store.init();
        expect(root.dataset.theme).toBe("dark");
        mocks.set.mockResolvedValue({ ok: false, error: "disk full" });

        await store.setAccent("pink");

        expect(store.accent).toBe(DEFAULT_APP_SETTINGS.accent);
        expect(root.dataset.accent).toBe(DEFAULT_APP_SETTINGS.accent);
        expect(mocks.pushToast).toHaveBeenCalledWith("error", "disk full");
    });
});
