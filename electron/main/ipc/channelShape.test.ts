import { beforeEach, describe, expect, it, vi } from "vitest";
import { channels, listChannels } from "@shared/ipc";
import type { IpcChannel, SettingsSnapshot } from "@shared/ipc";
import type { DeckSnapshot } from "@shared/deckSnapshot";
import { DeviceState } from "@shared/ipc";
import { idleFirmwareState } from "@shared/firmware";
import { DEFAULT_APP_SETTINGS } from "@shared/settings";
import { registerIpcHandlers } from "./register";

const mocks = vi.hoisted(() => ({
    handlers: new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>(),
}));

vi.mock("electron", () => ({
    ipcMain: {
        handle: (
            channel: string,
            handler: (event: unknown, payload: unknown) => Promise<unknown>,
        ) => {
            mocks.handlers.set(channel, handler);
        },
    },
}));

vi.mock("electron-log/main", () => ({
    default: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
}));

const PROFILE = { name: "Gaming", isDefault: true };
const PAGE_META = { id: "3", mtimeMs: 10, hash: 1234 };
const PAGE = { buttons: { "0": { label: "Go", click: ["HID_KEY:A"] } } };
const DELETE_RESULT = {
    deck: { status: "deleted" },
    library: { status: "deleted" },
    remaining: "none",
} as const;
const ICON = { name: "github", hash: 5678 };
const ICON_PREVIEW = { name: "github", dataUrl: "data:image/png;base64,AA==" };
const SYNC_RESULT = {
    createdProfiles: [],
    renamedProfiles: [],
    uploadedPages: [],
    uploadedIcons: [],
    removedPages: [],
    removedIcons: [],
    removedProfiles: [],
    activeProfile: null,
} as const;
const SNAPSHOT = {
    info: null,
    device: { profiles: [], icons: [] },
    library: { profiles: [], icons: [] },
    inventory: [],
    plan: null,
    planError: null,
    planId: null,
} as unknown as DeckSnapshot;
const DEVICE_STATUS = { state: DeviceState.Connected, label: "Deck" };
const SETTINGS: SettingsSnapshot = {
    settings: DEFAULT_APP_SETTINGS,
    dataDir: "/tmp/lucyd",
    logsDir: "/tmp/lucyd/logs",
    version: "1.2.3",
    repository: "https://github.com/lucyd-dev/LucydDeck",
    license: "MIT",
};
const PLUGIN = {
    handle: "hello",
    name: "Hello",
    description: "Example",
    version: "1.0.0",
    apiVersion: 1,
    iconDataUrl: null,
    enabled: true,
    status: "running",
    error: null,
    commands: [{ name: "greet", title: "Say hello" }],
    hasConfig: true,
} as const;
const INSPECT = {
    path: "/tmp/plugin",
    manifest: null,
    valid: false,
    error: "missing plugin.json",
    installedVersion: null,
    iconDataUrl: null,
};
const PLUGIN_CONFIG = { handle: "hello", fields: [], values: { greeting: "Hi" } };
const FIRMWARE_STATE = { ...idleFirmwareState(), installedVersion: "0.4.0" };

function fakeServices() {
    const storage = {
        listProfiles: vi.fn(() => [PROFILE]),
        createProfile: vi.fn(() => PROFILE),
        renameProfile: vi.fn(() => PROFILE),
        listPages: vi.fn(() => [PAGE_META]),
        loadPage: vi.fn(() => PAGE),
        savePageFromEditor: vi.fn(() => undefined),
        exportProfile: vi.fn(async () => ({ path: "/tmp/exported" })),
        importProfile: vi.fn(async () => PROFILE),
        getDefaultProfile: vi.fn(() => "Gaming"),
        setDefaultProfile: vi.fn(() => undefined),
        scanReferences: vi.fn(() => ({
            hits: [{ profile: "Gaming", pageId: "3" }],
            partial: false,
        })),
    };
    const imagePipeline = {
        listIcons: vi.fn(() => [ICON]),
        importIcons: vi.fn(async () => [ICON]),
        importIconData: vi.fn(async () => ICON),
        previewIcon: vi.fn(() => ICON_PREVIEW),
    };
    const deck = {
        executeSync: vi.fn(async () => SYNC_RESULT),
        snapshot: vi.fn(async () => SNAPSHOT),
        status: vi.fn(() => DEVICE_STATUS),
        connect: vi.fn(async () => undefined),
        disconnect: vi.fn(async () => undefined),
        createProfile: vi.fn(async () => undefined),
        renameProfile: vi.fn(async () => undefined),
        setActiveProfile: vi.fn(async () => undefined),
        setActivePage: vi.fn(async () => undefined),
        uploadPage: vi.fn(async () => undefined),
        uploadIcon: vi.fn(async () => undefined),
        deleteFile: vi.fn(async () => undefined),
    };
    const settings = {
        get: vi.fn(() => SETTINGS),
        set: vi.fn(() => SETTINGS),
        revealDataFolder: vi.fn(async () => undefined),
        openLogsFolder: vi.fn(async () => undefined),
    };
    const deletes = {
        deletePage: vi.fn(async () => DELETE_RESULT),
        deleteIcon: vi.fn(async () => DELETE_RESULT),
        deleteProfile: vi.fn(async () => DELETE_RESULT),
    };
    const plugins = {
        list: vi.fn(() => [PLUGIN]),
        inspect: vi.fn(async () => INSPECT),
        install: vi.fn(async () => PLUGIN),
        setEnabled: vi.fn(async () => undefined),
        restart: vi.fn(async () => undefined),
        remove: vi.fn(async () => undefined),
        getConfig: vi.fn(() => PLUGIN_CONFIG),
        setConfig: vi.fn(async () => PLUGIN_CONFIG),
        invoke: vi.fn(async () => undefined),
    };
    const commands = { invoke: vi.fn(async () => undefined) };
    const firmware = {
        state: vi.fn(async () => FIRMWARE_STATE),
        check: vi.fn(async () => FIRMWARE_STATE),
        start: vi.fn(async () => FIRMWARE_STATE),
        retry: vi.fn(async () => FIRMWARE_STATE),
        cancel: vi.fn(async () => FIRMWARE_STATE),
    };
    const services = {
        storage,
        imagePipeline,
        deck,
        settings,
        firmware,
        deletes,
        plugins,
        commands,
    };
    return {
        services,
        storage,
        imagePipeline,
        deck,
        settings,
        deletes,
        plugins,
        commands,
        firmware,
    };
}

interface ChannelCase {
    payload: unknown;
    data: unknown;
    spy: ReturnType<typeof vi.fn>;
    args: unknown[];
}

function channelCases(parts: ReturnType<typeof fakeServices>): Record<IpcChannel, ChannelCase> {
    const { storage, imagePipeline, deck, settings, deletes, plugins, commands, firmware } = parts;
    return {
        [channels.storage.listProfiles]: {
            payload: undefined,
            data: [PROFILE],
            spy: storage.listProfiles,
            args: [],
        },
        [channels.storage.createProfile]: {
            payload: { name: "Gaming" },
            data: PROFILE,
            spy: storage.createProfile,
            args: ["Gaming"],
        },
        [channels.storage.renameProfile]: {
            payload: { oldName: "Gaming", newName: "Retro" },
            data: PROFILE,
            spy: storage.renameProfile,
            args: ["Gaming", "Retro"],
        },
        [channels.storage.listPages]: {
            payload: { name: "Gaming" },
            data: [PAGE_META],
            spy: storage.listPages,
            args: ["Gaming"],
        },
        [channels.storage.loadPage]: {
            payload: { profile: "Gaming", id: "3" },
            data: PAGE,
            spy: storage.loadPage,
            args: ["Gaming", "3"],
        },
        [channels.storage.savePage]: {
            payload: { profile: "Gaming", id: "3", page: PAGE },
            data: undefined,
            spy: storage.savePageFromEditor,
            args: ["Gaming", "3", PAGE],
        },
        [channels.storage.exportProfile]: {
            payload: { name: "Gaming" },
            data: { path: "/tmp/exported" },
            spy: storage.exportProfile,
            args: ["Gaming"],
        },
        [channels.storage.importProfile]: {
            payload: undefined,
            data: PROFILE,
            spy: storage.importProfile,
            args: [],
        },
        [channels.storage.getDefaultProfile]: {
            payload: undefined,
            data: "Gaming",
            spy: storage.getDefaultProfile,
            args: [],
        },
        [channels.storage.setDefaultProfile]: {
            payload: { name: null },
            data: undefined,
            spy: storage.setDefaultProfile,
            args: [null],
        },
        [channels.storage.scanReferences]: {
            payload: { kind: "icon", name: "github" },
            data: { hits: [{ profile: "Gaming", pageId: "3" }], partial: false },
            spy: storage.scanReferences,
            args: [{ kind: "icon", name: "github" }],
        },
        [channels.delete.page]: {
            payload: { profile: "Gaming", id: "3" },
            data: DELETE_RESULT,
            spy: deletes.deletePage,
            args: ["Gaming", "3"],
        },
        [channels.delete.icon]: {
            payload: { name: "github" },
            data: DELETE_RESULT,
            spy: deletes.deleteIcon,
            args: ["github"],
        },
        [channels.delete.profile]: {
            payload: { name: "Gaming" },
            data: DELETE_RESULT,
            spy: deletes.deleteProfile,
            args: ["Gaming"],
        },
        [channels.icons.list]: {
            payload: undefined,
            data: [ICON],
            spy: imagePipeline.listIcons,
            args: [],
        },
        [channels.icons.import]: {
            payload: { paths: ["/tmp/a.png"] },
            data: [ICON],
            spy: imagePipeline.importIcons,
            args: [["/tmp/a.png"]],
        },
        [channels.icons.importData]: {
            payload: { name: "github", dataUrl: "data:image/png;base64,AA==" },
            data: ICON,
            spy: imagePipeline.importIconData,
            args: ["github", "data:image/png;base64,AA=="],
        },
        [channels.icons.preview]: {
            payload: { name: "github" },
            data: ICON_PREVIEW,
            spy: imagePipeline.previewIcon,
            args: ["github"],
        },
        [channels.sync.execute]: {
            payload: { planId: "plan-1" },
            data: SYNC_RESULT,
            spy: deck.executeSync,
            args: ["plan-1"],
        },
        [channels.deck.snapshot]: {
            payload: undefined,
            data: SNAPSHOT,
            spy: deck.snapshot,
            args: [],
        },
        [channels.usb.status]: {
            payload: undefined,
            data: DEVICE_STATUS,
            spy: deck.status,
            args: [],
        },
        [channels.usb.connect]: {
            payload: undefined,
            data: undefined,
            spy: deck.connect,
            args: [],
        },
        [channels.usb.disconnect]: {
            payload: undefined,
            data: undefined,
            spy: deck.disconnect,
            args: [],
        },
        [channels.usb.createProfile]: {
            payload: { name: "Gaming" },
            data: undefined,
            spy: deck.createProfile,
            args: ["Gaming"],
        },
        [channels.usb.renameProfile]: {
            payload: { oldName: "Gaming", newName: "Retro" },
            data: undefined,
            spy: deck.renameProfile,
            args: ["Gaming", "Retro"],
        },
        [channels.usb.setActiveProfile]: {
            payload: { name: "Gaming" },
            data: undefined,
            spy: deck.setActiveProfile,
            args: ["Gaming"],
        },
        [channels.usb.setActivePage]: {
            payload: { id: "3" },
            data: undefined,
            spy: deck.setActivePage,
            args: ["3"],
        },
        [channels.usb.uploadPage]: {
            payload: { profile: "Gaming", id: "3" },
            data: undefined,
            spy: deck.uploadPage,
            args: ["Gaming", "3"],
        },
        [channels.usb.uploadIcon]: {
            payload: { name: "github" },
            data: undefined,
            spy: deck.uploadIcon,
            args: ["github"],
        },
        [channels.usb.deleteFile]: {
            payload: { kind: "icon", name: "github", allowMissing: true },
            data: undefined,
            spy: deck.deleteFile,
            args: [{ kind: "icon", name: "github", allowMissing: true }],
        },
        [channels.settings.get]: {
            payload: undefined,
            data: SETTINGS,
            spy: settings.get,
            args: [],
        },
        [channels.settings.set]: {
            payload: { settings: { theme: "dark" } },
            data: SETTINGS,
            spy: settings.set,
            args: [{ theme: "dark" }],
        },
        [channels.settings.revealDataFolder]: {
            payload: undefined,
            data: undefined,
            spy: settings.revealDataFolder,
            args: [],
        },
        [channels.settings.openLogsFolder]: {
            payload: undefined,
            data: undefined,
            spy: settings.openLogsFolder,
            args: [],
        },
        [channels.plugins.list]: {
            payload: undefined,
            data: [PLUGIN],
            spy: plugins.list,
            args: [],
        },
        [channels.plugins.inspect]: {
            payload: {},
            data: INSPECT,
            spy: plugins.inspect,
            args: [undefined],
        },
        [channels.plugins.install]: {
            payload: { path: "/tmp/plugin", replace: true },
            data: PLUGIN,
            spy: plugins.install,
            args: [{ path: "/tmp/plugin", replace: true }],
        },
        [channels.plugins.setEnabled]: {
            payload: { handle: "hello", enabled: true },
            data: undefined,
            spy: plugins.setEnabled,
            args: ["hello", true],
        },
        [channels.plugins.restart]: {
            payload: { handle: "hello" },
            data: undefined,
            spy: plugins.restart,
            args: ["hello"],
        },
        [channels.plugins.remove]: {
            payload: { handle: "hello" },
            data: undefined,
            spy: plugins.remove,
            args: ["hello"],
        },
        [channels.plugins.getConfig]: {
            payload: { handle: "hello" },
            data: PLUGIN_CONFIG,
            spy: plugins.getConfig,
            args: ["hello"],
        },
        [channels.plugins.setConfig]: {
            payload: { handle: "hello", values: { greeting: "Hi" } },
            data: PLUGIN_CONFIG,
            spy: plugins.setConfig,
            args: ["hello", { greeting: "Hi" }],
        },
        [channels.plugins.invoke]: {
            payload: { handle: "hello", command: "greet" },
            data: undefined,
            spy: commands.invoke,
            args: ["hello", "greet"],
        },
        [channels.updater.state]: {
            payload: undefined,
            data: undefined,
            spy: vi.fn(),
            args: [],
        },
        [channels.updater.check]: {
            payload: undefined,
            data: undefined,
            spy: vi.fn(),
            args: [],
        },
        [channels.firmware.getState]: {
            payload: undefined,
            data: FIRMWARE_STATE,
            spy: firmware.state,
            args: [],
        },
        [channels.firmware.check]: {
            payload: { silent: true },
            data: FIRMWARE_STATE,
            spy: firmware.check,
            args: [{ silent: true }],
        },
        [channels.firmware.update]: {
            payload: undefined,
            data: FIRMWARE_STATE,
            spy: firmware.start,
            args: [{ kind: "release" }],
        },
        [channels.firmware.flashLocal]: {
            payload: { path: "/tmp/fw.bin" },
            data: FIRMWARE_STATE,
            spy: firmware.start,
            args: [{ path: "/tmp/fw.bin", kind: "local" }],
        },
        [channels.firmware.retry]: {
            payload: undefined,
            data: FIRMWARE_STATE,
            spy: firmware.retry,
            args: [],
        },
        [channels.firmware.cancel]: {
            payload: undefined,
            data: FIRMWARE_STATE,
            spy: firmware.cancel,
            args: [],
        },
    };
}

async function invoke(channel: string, payload: unknown): Promise<unknown> {
    const handler = mocks.handlers.get(channel);
    if (handler === undefined) {
        throw new Error(`No handler registered for ${channel}`);
    }
    return handler(undefined, payload);
}

describe("IPC channel shapes", () => {
    let parts: ReturnType<typeof fakeServices>;

    beforeEach(() => {
        mocks.handlers.clear();
        parts = fakeServices();
        registerIpcHandlers({
            ...parts.services,
            ...({} as Record<string, never>),
        } as never);
    });

    it("registers exactly one handler for every channel and no extras", () => {
        expect([...mocks.handlers.keys()].sort()).toEqual([...listChannels()].sort());
    });

    it("has a case for every channel", () => {
        expect(Object.keys(channelCases(parts)).sort()).toEqual([...listChannels()].sort());
    });

    it.each<[IpcChannel, string]>(
        [
            "storage:listProfiles",
            "storage:createProfile",
            "storage:renameProfile",
            "storage:listPages",
            "storage:loadPage",
            "storage:savePage",
            "storage:exportProfile",
            "storage:importProfile",
            "storage:getDefaultProfile",
            "storage:setDefaultProfile",
            "storage:scanReferences",
            "delete:page",
            "delete:icon",
            "delete:profile",
            "icons:list",
            "icons:import",
            "icons:importData",
            "icons:preview",
            "sync:execute",
            "deck:snapshot",
            "usb:status",
            "usb:connect",
            "usb:disconnect",
            "usb:createProfile",
            "usb:renameProfile",
            "usb:setActiveProfile",
            "usb:setActivePage",
            "usb:uploadPage",
            "usb:uploadIcon",
            "usb:deleteFile",
            "settings:get",
            "settings:set",
            "settings:revealDataFolder",
            "settings:openLogsFolder",
            "plugins:list",
            "plugins:inspect",
            "plugins:install",
            "plugins:setEnabled",
            "plugins:restart",
            "plugins:remove",
            "plugins:getConfig",
            "plugins:setConfig",
            "plugins:invoke",
            "firmware:getState",
            "firmware:check",
            "firmware:update",
            "firmware:flashLocal",
            "firmware:retry",
            "firmware:cancel",
        ].map((channel) => [channel as IpcChannel, channel]),
    )("maps %s to its use case and returns the envelope shape", async (channel) => {
        const testCase = channelCases(parts)[channel];
        for (const value of Object.values(parts)) {
            if (typeof value === "object" && value !== null) {
                for (const method of Object.values(value)) {
                    if (typeof method === "function" && "mockClear" in method) {
                        (method as ReturnType<typeof vi.fn>).mockClear();
                    }
                }
            }
        }

        const result = await invoke(channel, testCase.payload);

        expect(result).toEqual({ ok: true, data: testCase.data });
        if (testCase.spy.mock.calls.length > 0) {
            expect(testCase.spy).toHaveBeenCalledWith(...testCase.args);
        }
    });

    it("returns the error envelope shape for the updater stubs", async () => {
        await expect(invoke(channels.updater.state, undefined)).resolves.toEqual({
            ok: false,
            error: "not implemented (Step 5)",
        });
        await expect(invoke(channels.updater.check, undefined)).resolves.toEqual({
            ok: false,
            error: "not implemented (Step 5)",
        });
    });

    it("wraps a throwing use case in the error envelope and keeps its code", async () => {
        parts.deck.setActiveProfile.mockRejectedValueOnce(
            Object.assign(new Error("deck busy"), { code: "DEVICE_BUSY" }),
        );

        await expect(invoke(channels.usb.setActiveProfile, { name: "Gaming" })).resolves.toEqual({
            ok: false,
            error: "deck busy",
            code: "DEVICE_BUSY",
        });
    });
});
