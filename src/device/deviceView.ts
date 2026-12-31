// ---------------------------------------------------------------------------
// Pure view projections for the Device view: header, info card and files.
// They own labels, tones, grouping and conditional copy so DeviceView only
// renders layout and calls store intents.
// ---------------------------------------------------------------------------

import type { ActiveState, DeviceInfo, SyncProgressPayload } from "@shared/ipc";
import { pageLabel } from "@shared/pages";
import type {
    InventoryKind,
    InventoryRow,
    InventoryState,
    InventorySummary,
} from "@shared/inventory";
import { boardLabel } from "@shared/boardLabel";
import type { SyncReading } from "./syncAction";

export type BadgeTone = "success" | "warning" | "info" | "error";

export interface DeviceHeaderInput {
    connected: boolean;
    stale: boolean;
    loading: boolean;
    usbBusy: boolean;
    syncing: boolean;
    firmwareInstalling: boolean;
    firmwareStageLabel: string;
    firmwareProgressPercent: number;
    syncAction: SyncReading;
    syncProgress: ProgressLineView;
}

export interface ProgressLineView {
    percent: number;
    label: string;
    ariaLabel: string;
}

export interface DeviceHeaderView {
    subtitle: string;
    connect: {
        label: "Connect" | "Disconnect";
        variant: "primary" | "secondary";
        loading: boolean;
        disabled: boolean;
    };
    refresh: {
        disabled: boolean;
        loading: boolean;
    };
    staleBanner: string | null;
    syncAction: SyncReading;
    firmwareProgress: ProgressLineView | null;
    syncProgress: ProgressLineView | null;
}

export function syncProgressView(progress: SyncProgressPayload | null): ProgressLineView {
    return {
        percent: progress?.percent ?? 0,
        label: progress?.message ?? progress?.phase ?? "Syncing…",
        ariaLabel: "Sync progress",
    };
}

export function deviceHeaderView(input: DeviceHeaderInput): DeviceHeaderView {
    return {
        subtitle: input.connected ? "Deck connected" : "No deck connected",
        connect: {
            label: input.connected ? "Disconnect" : "Connect",
            variant: input.connected ? "secondary" : "primary",
            loading: input.usbBusy,
            disabled: input.firmwareInstalling,
        },
        refresh: {
            disabled:
                !input.connected || input.loading || input.firmwareInstalling || input.syncing,
            loading: input.loading,
        },
        staleBanner: input.stale
            ? "The deck disconnected. Showing the last files from this session. Reconnect and refresh to sync or delete files again."
            : null,
        syncAction: input.syncAction,
        firmwareProgress: input.firmwareInstalling
            ? {
                  percent: input.firmwareProgressPercent,
                  label: input.firmwareStageLabel || "Updating the firmware…",
                  ariaLabel: "Firmware update progress",
              }
            : null,
        syncProgress: !input.firmwareInstalling && input.syncing ? input.syncProgress : null,
    };
}

export interface DeviceInfoInput {
    info: DeviceInfo | null;
    /** Profile and page the deck is showing, or `null` when unknown/offline. */
    active?: ActiveState | null;
    connected: boolean;
    loading: boolean;
}

export interface InfoRowView {
    key: "firmwareVersion" | "model" | "freeSpace" | "activeState";
    label: string;
    value: string;
}

export interface EmptyStateCopy {
    title: string;
    description: string;
}

export interface DeviceInfoView {
    title: string;
    statusBadge: { label: "Connected" | "Disconnected"; tone: "success" | "warning" };
    showLoading: boolean;
    loadingLabel: string;
    rows: readonly InfoRowView[];
    empty: EmptyStateCopy | null;
}

export function formatSpaceKb(kb: number): string {
    return kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`;
}

/** One deck-state line: the profile and page label, or `"Blank"` when no page shows. */
export function activeStateValue(active: ActiveState): string {
    if (active.page === null) {
        return "Blank";
    }
    return active.profile === ""
        ? pageLabel(active.page)
        : `${active.profile} · ${pageLabel(active.page)}`;
}

export function deviceInfoView(input: DeviceInfoInput): DeviceInfoView {
    const info = input.info;
    const active = input.connected ? (input.active ?? null) : null;
    return {
        title: "Deck information",
        statusBadge: input.connected
            ? { label: "Connected", tone: "success" }
            : { label: "Disconnected", tone: "warning" },
        showLoading: input.loading && info === null,
        loadingLabel: "Loading deck information…",
        rows:
            info === null
                ? []
                : [
                      {
                          key: "firmwareVersion",
                          label: "Deck firmware version",
                          value: info.firmwareVersion || "—",
                      },
                      {
                          key: "model",
                          label: "Deck model",
                          value: boardLabel(info.board),
                      },
                      {
                          key: "freeSpace",
                          label: "Free space",
                          value: formatSpaceKb(info.freeSpaceKb),
                      },
                      ...(active === null
                          ? []
                          : [
                                {
                                    key: "activeState" as const,
                                    label: "Showing on deck",
                                    value: activeStateValue(active),
                                },
                            ]),
                  ],
        empty:
            info !== null
                ? null
                : input.connected
                  ? {
                        title: "No deck information yet",
                        description:
                            "Refresh to read the firmware version, deck model and free space.",
                    }
                  : {
                        title: "No deck connected",
                        description:
                            "Connect the deck to read its firmware version, deck model and free space.",
                    },
    };
}

const STATE_LABEL: Record<InventoryState, string> = {
    "in-sync": "In sync",
    "local-only": "Only in library",
    "device-only": "Only on deck",
    "out-of-sync": "Changed",
};

const STATE_TONE: Record<InventoryState, BadgeTone> = {
    "in-sync": "success",
    "local-only": "warning",
    "device-only": "info",
    "out-of-sync": "error",
};

export interface InventoryRowView {
    row: InventoryRow;
    key: string;
    kind: InventoryKind;
    name: string;
    stateLabel: string;
    stateTone: BadgeTone;
    deletable: boolean;
    deleteDisabled: boolean;
    deleteLabel: string;
    deleteTooltip: string;
    deleting: boolean;
}

export interface ProfileGroupView {
    key: string;
    profile: InventoryRowView;
    pages: readonly InventoryRowView[];
}

export interface SummaryBadgeView {
    key: "inSync" | "localOnly" | "deviceOnly" | "outOfSync";
    label: string;
    tone: BadgeTone;
    visible: boolean;
}

export interface FilesInput {
    inventory: readonly InventoryRow[];
    summary: InventorySummary;
    connected: boolean;
    deleteDisabledReason?: string;
    deletingKey: string | null;
}

export interface FilesView {
    title: string;
    subtitle: string;
    countLabel: string;
    summaryBadges: readonly SummaryBadgeView[];
    profileGroups: readonly ProfileGroupView[];
    iconRows: readonly InventoryRowView[];
    profileGroupTitle: string;
    iconGroupTitle: string;
    columns: { library: string; deck: string };
    empty: EmptyStateCopy;
    iconEmpty: EmptyStateCopy;
    deviceOnlyNote: string | null;
}

function rowView(
    row: InventoryRow,
    deleteDisabledReason: string | undefined,
    deletingKey: string | null,
): InventoryRowView {
    return {
        row,
        key: row.key,
        kind: row.kind,
        name: row.name,
        stateLabel: STATE_LABEL[row.state],
        stateTone: STATE_TONE[row.state],
        deletable: row.kind !== "profile" && row.state === "device-only",
        deleteDisabled: deleteDisabledReason !== undefined,
        deleteLabel: `Delete ${row.name} from deck`,
        deleteTooltip: deleteDisabledReason ?? "Delete from deck",
        deleting: deletingKey === row.key,
    };
}

export function filesView(input: FilesInput): FilesView {
    const views = input.inventory.map((row) =>
        rowView(row, input.deleteDisabledReason, input.deletingKey),
    );
    const profileGroups = views
        .filter((view) => view.kind === "profile")
        .map((profile) => ({
            key: profile.key,
            profile,
            pages: views.filter(
                (view) => view.kind === "page" && view.row.profile === profile.name,
            ),
        }));
    const iconRows = views.filter((view) => view.kind === "icon");
    const deviceOnlyCount = views.filter(
        (view) => view.kind !== "profile" && view.row.state === "device-only",
    ).length;
    const deviceOnlyNote =
        deviceOnlyCount > 0
            ? `${deviceOnlyCount} ${deviceOnlyCount === 1 ? "file exists" : "files exist"} only on the deck. ${
                  input.deleteDisabledReason ??
                  "Delete them here, or let the next sync remove them."
              }`
            : null;

    return {
        title: "Files on the deck",
        subtitle: "Every profile, page and icon on the deck, compared with your library.",
        countLabel: `${input.inventory.length} items`,
        summaryBadges: [
            {
                key: "inSync",
                label: `${input.summary.inSync} in sync`,
                tone: "success",
                visible: true,
            },
            {
                key: "localOnly",
                label: `${input.summary.localOnly} only in library`,
                tone: "warning",
                visible: true,
            },
            {
                key: "deviceOnly",
                label: `${input.summary.deviceOnly} only on deck`,
                tone: "info",
                visible: true,
            },
            {
                key: "outOfSync",
                label: `${input.summary.outOfSync} changed`,
                tone: "error",
                visible: input.summary.outOfSync > 0,
            },
        ],
        profileGroups,
        iconRows,
        profileGroupTitle: "Profiles",
        iconGroupTitle: "Icons",
        columns: { library: "Library copy", deck: "Deck copy" },
        empty: {
            title: "No deck files yet",
            description: input.connected
                ? "Refresh to compare the deck with your library."
                : "Connect the deck to see its profiles, pages and icons.",
        },
        iconEmpty: {
            title: "No icons",
            description: "Import icons while editing a key to use them on the deck.",
        },
        deviceOnlyNote,
    };
}
