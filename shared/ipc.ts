import type { Crc32, PageConfig, PageMeta, ProfileMeta } from "./types";
import type { AppSettings } from "./settings";
import type {
    FirmwareCheckRequest,
    FlashLocalRequest,
    FlashProgressPayload,
    FirmwareState,
} from "./firmware";
import type { SyncResult } from "./sync";
import type { DeckSnapshot } from "./deckSnapshot";
import type { DeleteResult } from "./delete";
import type {
    PluginCommand,
    PluginConfigField,
    PluginConfigValues,
    PluginManifest,
    PluginStatus,
} from "./plugins";

// ---------------------------------------------------------------------------
// Result envelope. Every IPC handler resolves to exactly one of these shapes.
// Handlers must never throw across the bridge; errors are serialized as
// `{ ok: false, error }`.
// ---------------------------------------------------------------------------

export interface IpcResultOk<T> {
    ok: true;
    data: T;
}

export interface IpcResultErr {
    ok: false;
    error: string;
    /** Optional stable machine-readable code (e.g. `USB_TIMEOUT`, `ERR_CRC`). */
    code?: string;
}

export type IpcResponse<T> = IpcResultOk<T> | IpcResultErr;

// ---------------------------------------------------------------------------
// Main-process to renderer push events (via ipcRenderer.send + contextBridge).
// ---------------------------------------------------------------------------

export const eventChannels = {
    usb: "usb:event",
    toast: "app:toast",
    syncProgress: "sync:progress",
    plugin: "plugin:event",
    firmwareState: "firmware:state",
    flashProgress: "flash:progress",
} as const;

// ---------------------------------------------------------------------------
// Request / result payload types.
// ---------------------------------------------------------------------------

export interface ProfileNameRequest {
    name: string;
}

export interface RenameProfileRequest {
    oldName: string;
    newName: string;
}

export interface PageRefRequest {
    profile: string;
    id: string;
}

export interface SavePageRequest {
    profile: string;
    id: string;
    page: PageConfig;
}

export interface ExportProfileRequest {
    name: string;
}

export interface SetDefaultProfileRequest {
    /** `null` clears the persisted default. */
    name: string | null;
}

/** Delete one page from both copies. The main process owns the transaction. */
export interface DeletePageRequest {
    profile: string;
    id: string;
}

/** Delete one icon from both copies. The main process owns the transaction. */
export interface DeleteIconRequest {
    name: string;
}

/** Delete one profile from both copies. The main process owns the transaction. */
export interface DeleteProfileRequest {
    name: string;
}

export interface IconsImportRequest {
    /** Absolute source paths; when omitted the main process shows a picker. */
    paths?: string[];
}

/** Import a cropped/adjusted image supplied as a data URL from the renderer. */
export interface IconImportDataRequest {
    /** Desired icon base name (slugified main-side). */
    name: string;
    /** `data:image/png;base64,...` payload from the canvas crop tool. */
    dataUrl: string;
}

export interface IconPreviewRequest {
    name: string;
}

export interface SyncExecuteRequest {
    /** Opaque handle to the plan bundle from the current deck snapshot. */
    planId: string;
}

export interface UsbSetActivePageRequest {
    id: string;
}

export interface UsbUploadPageRequest {
    profile: string;
    id: string;
}

export interface UsbUploadIconRequest {
    name: string;
}

/** Delete one device page or icon by identity (`0x23` / `0x24`). */
export type UsbDeleteFileRequest = (
    { kind: "page"; profile: string; id: string } | { kind: "icon"; name: string }
) & {
    /** Treat a missing deck file as success; defaults to false. */
    allowMissing?: boolean;
};

/** One page in the library that references a page, icon or profile. */
export interface ReferenceHit {
    profile: string;
    pageId: string;
    /** Local display name of the referencing page, when it has one. */
    pageName?: string;
}

export type ReferenceKind = "icon" | "page" | "profile" | "plugin";

export type ReferenceQuery =
    | { kind: "icon"; name: string }
    | { kind: "page"; profile: string; id: string }
    | { kind: "profile"; name: string }
    | { kind: "plugin"; handle: string };

export interface ReferenceScanResult {
    hits: ReferenceHit[];
    /** True when an unreadable or invalid page was skipped. */
    partial: boolean;
}

export interface SettingsSetRequest {
    settings: Partial<AppSettings>;
}

/** Everything the renderer needs to paint Settings and apply the theme. */
export interface SettingsSnapshot {
    settings: AppSettings;
    dataDir: string;
    logsDir: string;
    version: string;
    repository: string;
    license: string;
    /** Whether the main process could create a tray icon for this session. */
    trayAvailable: boolean;
}

export interface PluginSetEnabledRequest {
    handle: string;
    enabled: boolean;
}

export interface PluginRemoveRequest {
    handle: string;
}

export interface PluginInspectRequest {
    /** Omitted opens the native folder picker. */
    path?: string;
}

export interface PluginInstallRequest {
    path: string;
    replace?: boolean;
}

export interface PluginHandleRequest {
    handle: string;
}

export interface PluginSetConfigRequest {
    handle: string;
    values: PluginConfigValues;
}

export interface PluginInvokeRequest {
    handle: string;
    command: string;
}

export interface PluginConfigSnapshot {
    handle: string;
    fields: PluginConfigField[];
    values: PluginConfigValues;
}

/** What the install confirmation shows before anything is copied. */
export interface PluginInspectResult {
    path: string;
    manifest: PluginManifest | null;
    valid: boolean;
    error: string | null;
    installedVersion: string | null;
    iconDataUrl: string | null;
}

export enum DeviceState {
    Disconnected = "disconnected",
    Connecting = "connecting",
    Connected = "connected",
    Error = "error",
}

export interface DeviceStatus {
    state: DeviceState;
    label: string;
}

export interface DeviceInfo {
    firmwareVersion: string;
    protocolVersion: string;
    board: string;
    freeSpaceKb: number;
}

/**
 * The profile and page the deck is currently displaying, as reported over the
 * wire. `profile` is `""` when no profile is selected; `page` is the page id
 * string or `null` when the deck is blank. Distinct from the editor's active
 * profile.
 */
export interface ActiveState {
    profile: string;
    page: string | null;
}

export interface IconMeta {
    name: string;
    hash: Crc32;
}

/** `icons:preview` payload: a data URL the renderer can put in an `<img>`. */
export interface IconPreview {
    name: string;
    dataUrl: string;
}

export interface PluginMeta {
    handle: string;
    name: string;
    description: string;
    version: string;
    apiVersion: number;
    iconDataUrl: string | null;
    enabled: boolean;
    status: PluginStatus;
    error: string | null;
    commands: PluginCommand[];
    hasConfig: boolean;
}

export interface UpdaterState {
    state: "idle" | "checking" | "available" | "downloading" | "error";
    version?: string;
}

export interface ToastPayload {
    level: "info" | "success" | "warning" | "error";
    message: string;
}

export interface SyncProgressPayload {
    phase: string;
    percent: number;
    completed?: number;
    total?: number;
    /** Human-readable label of the item being processed. */
    current?: string;
    message?: string;
}

export type PluginLogLevel = "debug" | "info" | "warn" | "error";

export type PluginLogSource = "plugin" | "host" | "stdout" | "stderr";

export interface PluginLogEntry {
    /** Monotonic per handle; starts at 1 for the app lifetime. */
    seq: number;
    /** Epoch milliseconds, assigned in main when the line arrives. */
    timestamp: number;
    level: PluginLogLevel;
    source: PluginLogSource;
    /** One line, at most 2000 characters, secrets masked. */
    message: string;
}

export interface PluginLogSnapshot {
    handle: string;
    entries: PluginLogEntry[];
    dropped: number;
}

export type PluginLogEvent = { type: "log"; handle: string } & PluginLogEntry;

export type PluginEventPayload =
    | { type: "status"; handle: string; status: PluginStatus; error: string | null }
    | { type: "registrations" }
    | PluginLogEvent;

// ---------------------------------------------------------------------------
// Channel map (single source of truth).
//
// Each entry owns the wire name, the request builder used by the typed
// renderer client and the response data type. Channel constants, request and
// response maps, and the client wrappers derive from this map. Adding a
// channel is one entry here plus its main-process use case.
// ---------------------------------------------------------------------------

declare const channelDataBrand: unique symbol;

export interface ChannelSpec<Name extends string, Req, Data, Args extends unknown[]> {
    readonly name: Name;
    readonly request: (...args: Args) => Req;
    readonly [channelDataBrand]: Data;
}

function defineChannel<Data>() {
    return <const Name extends string, Req, Args extends unknown[]>(
        name: Name,
        request: (...args: Args) => Req,
    ): ChannelSpec<Name, Req, Data, Args> =>
        ({ name, request }) as unknown as ChannelSpec<Name, Req, Data, Args>;
}

/**
 * A channel whose renderer client method name differs from the channel-map
 * key (the key stays the channel constant name used by main).
 */
function defineClientMethod<Data, const Method extends string>(method: Method) {
    return <const Name extends string, Req, Args extends unknown[]>(
        name: Name,
        request: (...args: Args) => Req,
    ): ChannelSpec<Name, Req, Data, Args> & { readonly clientMethod: Method } =>
        ({ name, request, clientMethod: method }) as unknown as ChannelSpec<
            Name,
            Req,
            Data,
            Args
        > & { readonly clientMethod: Method };
}

export const channelMap = {
    storage: {
        listProfiles: defineChannel<ProfileMeta[]>()("storage:listProfiles", () => undefined),
        createProfile: defineChannel<ProfileMeta>()(
            "storage:createProfile",
            (name: string): ProfileNameRequest => ({ name }),
        ),
        renameProfile: defineChannel<ProfileMeta>()(
            "storage:renameProfile",
            (oldName: string, newName: string): RenameProfileRequest => ({ oldName, newName }),
        ),
        listPages: defineChannel<PageMeta[]>()(
            "storage:listPages",
            (profile: string): ProfileNameRequest => ({ name: profile }),
        ),
        loadPage: defineChannel<PageConfig>()(
            "storage:loadPage",
            (profile: string, id: string): PageRefRequest => ({ profile, id }),
        ),
        savePage: defineChannel<void>()(
            "storage:savePage",
            (profile: string, id: string, page: PageConfig): SavePageRequest => ({
                profile,
                id,
                page,
            }),
        ),
        duplicatePage: defineChannel<PageMeta>()(
            "storage:duplicatePage",
            (profile: string, id: string): PageRefRequest => ({ profile, id }),
        ),
        exportProfile: defineChannel<{ path: string } | null>()(
            "storage:exportProfile",
            (name: string): ExportProfileRequest => ({ name }),
        ),
        importProfile: defineChannel<ProfileMeta | null>()(
            "storage:importProfile",
            () => undefined,
        ),
        getDefaultProfile: defineChannel<string | null>()(
            "storage:getDefaultProfile",
            () => undefined,
        ),
        setDefaultProfile: defineChannel<void>()(
            "storage:setDefaultProfile",
            (name: string | null): SetDefaultProfileRequest => ({ name }),
        ),
        scanReferences: defineChannel<ReferenceScanResult>()(
            "storage:scanReferences",
            (query: ReferenceQuery) => query,
        ),
    },
    delete: {
        page: defineChannel<DeleteResult>()(
            "delete:page",
            (profile: string, id: string): DeletePageRequest => ({ profile, id }),
        ),
        icon: defineChannel<DeleteResult>()("delete:icon", (name: string): DeleteIconRequest => ({
            name,
        })),
        profile: defineChannel<DeleteResult>()(
            "delete:profile",
            (name: string): DeleteProfileRequest => ({ name }),
        ),
    },
    icons: {
        list: defineChannel<IconMeta[]>()("icons:list", () => undefined),
        import: defineChannel<IconMeta[]>()(
            "icons:import",
            (paths?: string[]): IconsImportRequest => (paths === undefined ? {} : { paths }),
        ),
        importData: defineChannel<IconMeta>()(
            "icons:importData",
            (name: string, dataUrl: string): IconImportDataRequest => ({ name, dataUrl }),
        ),
        preview: defineChannel<IconPreview | null>()(
            "icons:preview",
            (name: string): IconPreviewRequest => ({ name }),
        ),
    },
    sync: {
        execute: defineChannel<SyncResult>()(
            "sync:execute",
            (planId: string): SyncExecuteRequest => ({ planId }),
        ),
    },
    deck: {
        snapshot: defineChannel<DeckSnapshot>()("deck:snapshot", () => undefined),
    },
    usb: {
        status: defineChannel<DeviceStatus>()("usb:status", () => undefined),
        connect: defineChannel<void>()("usb:connect", () => undefined),
        disconnect: defineChannel<void>()("usb:disconnect", () => undefined),
        createProfile: defineChannel<void>()(
            "usb:createProfile",
            (name: string): ProfileNameRequest => ({ name }),
        ),
        renameProfile: defineChannel<void>()(
            "usb:renameProfile",
            (oldName: string, newName: string): RenameProfileRequest => ({ oldName, newName }),
        ),
        setActiveProfile: defineChannel<void>()(
            "usb:setActiveProfile",
            (name: string): ProfileNameRequest => ({ name }),
        ),
        setActivePage: defineChannel<void>()(
            "usb:setActivePage",
            (id: string): UsbSetActivePageRequest => ({ id }),
        ),
        uploadPage: defineChannel<void>()(
            "usb:uploadPage",
            (profile: string, id: string): UsbUploadPageRequest => ({ profile, id }),
        ),
        uploadIcon: defineChannel<void>()(
            "usb:uploadIcon",
            (name: string): UsbUploadIconRequest => ({ name }),
        ),
        deleteFile: defineChannel<void>()(
            "usb:deleteFile",
            (request: UsbDeleteFileRequest) => request,
        ),
    },
    settings: {
        get: defineChannel<SettingsSnapshot>()("settings:get", () => undefined),
        set: defineChannel<SettingsSnapshot>()(
            "settings:set",
            (settings: Partial<AppSettings>): SettingsSetRequest => ({ settings }),
        ),
        revealDataFolder: defineChannel<void>()("settings:revealDataFolder", () => undefined),
        openLogsFolder: defineChannel<void>()("settings:openLogsFolder", () => undefined),
    },
    plugins: {
        list: defineChannel<PluginMeta[]>()("plugins:list", () => undefined),
        inspect: defineChannel<PluginInspectResult | null>()(
            "plugins:inspect",
            (path?: string): PluginInspectRequest => (path === undefined ? {} : { path }),
        ),
        install: defineChannel<PluginMeta>()(
            "plugins:install",
            (path: string, replace = false): PluginInstallRequest =>
                replace ? { path, replace: true } : { path },
        ),
        setEnabled: defineChannel<void>()(
            "plugins:setEnabled",
            (handle: string, enabled: boolean): PluginSetEnabledRequest => ({ handle, enabled }),
        ),
        restart: defineChannel<void>()(
            "plugins:restart",
            (handle: string): PluginHandleRequest => ({ handle }),
        ),
        remove: defineChannel<void>()("plugins:remove", (handle: string): PluginRemoveRequest => ({
            handle,
        })),
        getConfig: defineChannel<PluginConfigSnapshot>()(
            "plugins:getConfig",
            (handle: string): PluginHandleRequest => ({ handle }),
        ),
        setConfig: defineChannel<PluginConfigSnapshot>()(
            "plugins:setConfig",
            (handle: string, values: PluginConfigValues): PluginSetConfigRequest => ({
                handle,
                values,
            }),
        ),
        invoke: defineChannel<void>()(
            "plugins:invoke",
            (handle: string, command: string): PluginInvokeRequest => ({ handle, command }),
        ),
        logs: defineChannel<PluginLogSnapshot>()(
            "plugins:logs",
            (handle: string): PluginHandleRequest => ({ handle }),
        ),
    },
    updater: {
        state: defineChannel<UpdaterState>()("updater:state", () => undefined),
        check: defineChannel<UpdaterState>()("updater:check", () => undefined),
    },
    firmware: {
        getState: defineClientMethod<FirmwareState, "state">("state")(
            "firmware:getState",
            () => undefined,
        ),
        check: defineChannel<FirmwareState>()(
            "firmware:check",
            (request: FirmwareCheckRequest = {}): FirmwareCheckRequest => request,
        ),
        update: defineChannel<FirmwareState>()("firmware:update", () => undefined),
        flashLocal: defineChannel<FirmwareState | null>()(
            "firmware:flashLocal",
            (request: FlashLocalRequest = {}): FlashLocalRequest => request,
        ),
        retry: defineChannel<FirmwareState>()("firmware:retry", () => undefined),
        cancel: defineChannel<FirmwareState>()("firmware:cancel", () => undefined),
    },
} as const;

type ChannelSpecsByGroup = typeof channelMap;
type GroupName = keyof ChannelSpecsByGroup;
type MethodName<G extends GroupName> = keyof ChannelSpecsByGroup[G];
type AllChannelSpecs = {
    [G in GroupName]: ChannelSpecsByGroup[G][MethodName<G>];
}[GroupName];

type ChannelNameOf<S> = S extends { readonly name: infer N extends string } ? N : never;
type ChannelRequestOf<S> = S extends { readonly request: (...args: never[]) => infer R }
    ? R
    : never;
type ChannelDataOf<S> = S extends { readonly [channelDataBrand]: infer D } ? D : never;

export type RequestMap = {
    [S in AllChannelSpecs as ChannelNameOf<S>]: ChannelRequestOf<S>;
};

export type ResponseDataMap = {
    [S in AllChannelSpecs as ChannelNameOf<S>]: ChannelDataOf<S>;
};

export type ResponseMap = {
    [S in AllChannelSpecs as ChannelNameOf<S>]: IpcResponse<ChannelDataOf<S>>;
};

type ChannelNamesByGroup = {
    [G in GroupName]: {
        [M in keyof ChannelSpecsByGroup[G]]: ChannelSpecsByGroup[G][M] extends {
            readonly name: infer N;
        }
            ? N
            : never;
    };
};

function buildChannelNames(): ChannelNamesByGroup {
    const names: Record<string, Record<string, string>> = {};
    for (const [group, specs] of Object.entries(channelMap)) {
        const groupNames: Record<string, string> = {};
        for (const [method, spec] of Object.entries(
            specs as Record<string, ChannelSpec<string, unknown, unknown, unknown[]>>,
        )) {
            groupNames[method] = spec.name;
        }
        names[group] = groupNames;
    }
    return names as unknown as ChannelNamesByGroup;
}

/** Channel constants (single source of truth). */
export const channels: ChannelNamesByGroup = buildChannelNames();

/** All request channel names, for the uniqueness test and debug tooling. */
export function listChannels(): readonly IpcChannel[] {
    const names: IpcChannel[] = [];
    for (const group of Object.values(channelMap)) {
        for (const spec of Object.values(group)) {
            names.push(spec.name);
        }
    }
    return names;
}

/** All event channel names, for the uniqueness test and debug tooling. */
export function listEventChannels(): readonly string[] {
    return Object.values(eventChannels);
}

// ---------------------------------------------------------------------------
// Event payload types, keyed by event channel name.
// ---------------------------------------------------------------------------

/** `usb:event` payloads: connection state, `0xA0` actions, transfer progress. */
export interface UsbStatusEvent {
    type: "status";
    status: DeviceStatus;
}

export interface ActionTriggeredEvent {
    type: "action-triggered";
    action: string;
}

export interface TransferProgressEvent {
    type: "transfer-progress";
    phase: "start" | "chunk" | "end" | "retry" | "cancelled" | "failed";
    targetType: number;
    identity: string;
    sent: number;
    total: number;
    percent: number;
}

/** Live deck active-state change (`0xA1`); `null` clears an unknown/malformed state. */
export interface ActiveStateEvent {
    type: "active-state";
    active: ActiveState | null;
}

export type UsbEventPayload =
    UsbStatusEvent | ActionTriggeredEvent | TransferProgressEvent | ActiveStateEvent;

export interface EventPayloadMap {
    [eventChannels.usb]: UsbEventPayload;
    [eventChannels.toast]: ToastPayload;
    [eventChannels.syncProgress]: SyncProgressPayload;
    [eventChannels.plugin]: PluginEventPayload;
    [eventChannels.firmwareState]: FirmwareState;
    [eventChannels.flashProgress]: FlashProgressPayload;
}

// ---------------------------------------------------------------------------
// Typed bridge surface exposed as `window.lucyd` (see electron/preload.ts).
// ---------------------------------------------------------------------------

export type IpcChannel = keyof RequestMap;
export type EventChannel = keyof EventPayloadMap;

export type RequestFor<C extends IpcChannel> = RequestMap[C];
export type ResponseFor<C extends IpcChannel> = ResponseMap[C];
export type ResponseDataFor<C extends IpcChannel> = ResponseDataMap[C];
export type EventPayloadFor<E extends EventChannel> = EventPayloadMap[E];

export type {
    FirmwareCheckRequest,
    FirmwareErrorInfo,
    FirmwareImageInfo,
    FirmwarePhase,
    FirmwareReleaseInfo,
    FirmwareReleaseState,
    FirmwareReleaseStatus,
    FirmwareState,
} from "./firmware";
export type { FlashPhase, FlashProgressPayload } from "./firmware";

export interface LucydApi {
    invoke<C extends IpcChannel>(channel: C, payload: RequestFor<C>): Promise<ResponseFor<C>>;
    on<E extends EventChannel>(channel: E, handler: (payload: EventPayloadFor<E>) => void): number;
    off<E extends EventChannel>(channel: E, id: number): void;
}
