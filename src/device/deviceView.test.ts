import { describe, expect, it } from "vitest";
import type { DeviceInfo, SyncProgressPayload } from "@shared/ipc";
import type { InventoryRow, InventorySummary } from "@shared/inventory";
import {
    deviceHeaderView,
    deviceInfoView,
    filesView,
    formatSpaceKb,
    syncProgressView,
} from "./deviceView";

const INFO: DeviceInfo = {
    firmwareVersion: "0.4.0",
    protocolVersion: "1",
    board: "WAVESHARE_ESP32_S3_TOUCH_LCD_4_3",
    freeSpaceKb: 2048,
};

const SUMMARY: InventorySummary = {
    inSync: 2,
    localOnly: 1,
    deviceOnly: 1,
    outOfSync: 1,
    total: 5,
};

const ROWS: InventoryRow[] = [
    {
        key: "profile:main",
        kind: "profile",
        name: "main",
        state: "in-sync",
        localHash: "1",
        deviceHash: "1",
    },
    {
        key: "page:main:0",
        kind: "page",
        name: "Page 1",
        profile: "main",
        pageId: "0",
        state: "device-only",
        localHash: null,
        deviceHash: "2",
    },
    {
        key: "page:main:1",
        kind: "page",
        name: "Page 2",
        profile: "main",
        pageId: "1",
        state: "out-of-sync",
        localHash: "3",
        deviceHash: "4",
    },
    {
        key: "icon:github",
        kind: "icon",
        name: "github",
        state: "local-only",
        localHash: "5",
        deviceHash: null,
    },
    {
        key: "icon:stale",
        kind: "icon",
        name: "stale",
        state: "device-only",
        localHash: null,
        deviceHash: "6",
    },
];

const SYNC = {
    label: "Sync 1 change",
    hint: "1 pending change will be sent to the deck.",
    disabled: false,
};

describe("deviceHeaderView", () => {
    it("derives connection, refresh, stale and progress copy", () => {
        const view = deviceHeaderView({
            connected: true,
            stale: false,
            loading: false,
            usbBusy: true,
            syncing: false,
            firmwareInstalling: false,
            firmwareStageLabel: "",
            firmwareProgressPercent: 0,
            syncAction: SYNC,
            syncProgress: syncProgressView(null),
        });
        expect(view).toMatchObject({
            subtitle: "Deck connected",
            connect: { label: "Disconnect", variant: "secondary", loading: true },
            refresh: { disabled: false, loading: false },
            staleBanner: null,
            syncAction: SYNC,
            firmwareProgress: null,
            syncProgress: null,
        });
        expect(
            deviceHeaderView({
                connected: false,
                stale: true,
                loading: true,
                usbBusy: false,
                syncing: false,
                firmwareInstalling: false,
                firmwareStageLabel: "",
                firmwareProgressPercent: 0,
                syncAction: SYNC,
                syncProgress: syncProgressView(null),
            }),
        ).toMatchObject({
            subtitle: "No deck connected",
            connect: { label: "Connect", variant: "primary", loading: false },
            refresh: { disabled: true, loading: true },
            staleBanner:
                "The deck disconnected. Showing the last files from this session. Reconnect and refresh to sync or delete files again.",
        });
    });

    it("shows firmware progress before sync progress and uses fallbacks", () => {
        const firmware = deviceHeaderView({
            connected: true,
            stale: false,
            loading: false,
            usbBusy: false,
            syncing: true,
            firmwareInstalling: true,
            firmwareStageLabel: "",
            firmwareProgressPercent: 42,
            syncAction: SYNC,
            syncProgress: syncProgressView({ phase: "upload", percent: 10 } as SyncProgressPayload),
        });
        expect(firmware.firmwareProgress).toEqual({
            percent: 42,
            label: "Updating the firmware…",
            ariaLabel: "Firmware update progress",
        });
        expect(firmware.syncProgress).toBeNull();

        const syncing = deviceHeaderView({
            connected: true,
            stale: false,
            loading: false,
            usbBusy: false,
            syncing: true,
            firmwareInstalling: false,
            firmwareStageLabel: "",
            firmwareProgressPercent: 0,
            syncAction: SYNC,
            syncProgress: syncProgressView({ phase: "upload", percent: 10 } as SyncProgressPayload),
        });
        expect(syncing.syncProgress).toEqual({
            percent: 10,
            label: "upload",
            ariaLabel: "Sync progress",
        });
        expect(
            syncProgressView({
                phase: "upload",
                percent: 25,
                message: "Sending pages",
            } as SyncProgressPayload).label,
        ).toBe("Sending pages");
        expect(syncProgressView(null)).toEqual({
            percent: 0,
            label: "Syncing…",
            ariaLabel: "Sync progress",
        });
    });
});

describe("deviceInfoView", () => {
    it("formats info rows, badges and loading state", () => {
        const view = deviceInfoView({ info: INFO, connected: true, loading: true });
        expect(view).toMatchObject({
            title: "Deck information",
            statusBadge: { label: "Connected", tone: "success" },
            showLoading: false,
            loadingLabel: "Loading deck information…",
            empty: null,
        });
        expect(view.rows).toEqual([
            { key: "firmwareVersion", label: "Deck firmware version", value: "0.4.0" },
            { key: "model", label: "Deck model", value: "Waveshare ESP32-S3 Touch LCD 4.3" },
            { key: "freeSpace", label: "Free space", value: "2.0 MB" },
        ]);
        expect(deviceInfoView({ info: null, connected: true, loading: true }).showLoading).toBe(
            true,
        );
        expect(formatSpaceKb(512)).toBe("512 KB");
        expect(formatSpaceKb(1536)).toBe("1.5 MB");
    });

    it("shows the active profile and page label, or Blank when no page shows", () => {
        const active = deviceInfoView({
            info: INFO,
            active: { profile: "Default", page: "0" },
            connected: true,
            loading: false,
        });
        expect(active.rows.find((row) => row.key === "activeState")).toEqual({
            key: "activeState",
            label: "Showing on deck",
            value: "Default · Page 1",
        });

        const blankPage = deviceInfoView({
            info: INFO,
            active: { profile: "Default", page: null },
            connected: true,
            loading: false,
        });
        expect(blankPage.rows.find((row) => row.key === "activeState")).toEqual({
            key: "activeState",
            label: "Showing on deck",
            value: "Blank",
        });

        const noProfile = deviceInfoView({
            info: INFO,
            active: { profile: "", page: null },
            connected: true,
            loading: false,
        });
        expect(noProfile.rows.find((row) => row.key === "activeState")?.value).toBe("Blank");
    });

    it("leaves the active-state row out when the state is unknown or offline", () => {
        const unknown = deviceInfoView({
            info: INFO,
            active: null,
            connected: true,
            loading: false,
        });
        expect(unknown.rows.some((row) => row.key === "activeState")).toBe(false);

        const offline = deviceInfoView({
            info: INFO,
            active: { profile: "Default", page: "0" },
            connected: false,
            loading: false,
        });
        expect(offline.rows.some((row) => row.key === "activeState")).toBe(false);
        expect(offline.rows).toHaveLength(3);
    });

    it("uses connected/disconnected empty-state copy", () => {
        expect(deviceInfoView({ info: null, connected: true, loading: false }).empty).toEqual({
            title: "No deck information yet",
            description: "Refresh to read the firmware version, deck model and free space.",
        });
        const offline = deviceInfoView({ info: null, connected: false, loading: false });
        expect(offline.statusBadge).toEqual({ label: "Disconnected", tone: "warning" });
        expect(offline.empty).toEqual({
            title: "No deck connected",
            description:
                "Connect the deck to read its firmware version, deck model and free space.",
        });
    });
});

describe("filesView", () => {
    it("groups profiles/pages/icons and maps every row state", () => {
        const view = filesView({
            inventory: ROWS,
            summary: SUMMARY,
            connected: true,
            deletingKey: "page:main:0",
        });
        expect(view.title).toBe("Files on the deck");
        expect(view.countLabel).toBe("5 items");
        expect(view.profileGroups).toHaveLength(1);
        expect(view.profileGroups[0]!.profile.stateLabel).toBe("In sync");
        expect(view.profileGroups[0]!.profile.stateTone).toBe("success");
        expect(view.profileGroups[0]!.profile.deletable).toBe(false);
        expect(view.profileGroups[0]!.pages.map((row) => [row.name, row.stateLabel])).toEqual([
            ["Page 1", "Only on deck"],
            ["Page 2", "Changed"],
        ]);
        const deviceOnlyPage = view.profileGroups[0]!.pages[0]!;
        expect(deviceOnlyPage.deletable).toBe(true);
        expect(deviceOnlyPage.deleteLabel).toBe("Delete Page 1 from deck");
        expect(deviceOnlyPage.deleteTooltip).toBe("Delete from deck");
        expect(deviceOnlyPage.deleting).toBe(true);
        expect(view.profileGroups[0]!.pages[1]).toMatchObject({
            stateLabel: "Changed",
            stateTone: "error",
            deletable: false,
        });
        expect(view.iconRows.map((row) => [row.name, row.stateLabel, row.deletable])).toEqual([
            ["github", "Only in library", false],
            ["stale", "Only on deck", true],
        ]);
        expect(view.summaryBadges.map((badge) => [badge.key, badge.label, badge.visible])).toEqual([
            ["inSync", "2 in sync", true],
            ["localOnly", "1 only in library", true],
            ["deviceOnly", "1 only on deck", true],
            ["outOfSync", "1 changed", true],
        ]);
    });

    it("uses a local page name in the row and the delete label", () => {
        const view = filesView({
            inventory: [
                {
                    key: "profile:main",
                    kind: "profile",
                    name: "main",
                    state: "in-sync",
                    localHash: null,
                    deviceHash: null,
                },
                {
                    key: "page:main:0",
                    kind: "page",
                    name: "Focus",
                    profile: "main",
                    pageId: "0",
                    state: "device-only",
                    localHash: null,
                    deviceHash: "2",
                },
            ],
            summary: SUMMARY,
            connected: true,
            deletingKey: null,
        });
        expect(view.profileGroups[0]!.pages[0]).toMatchObject({
            name: "Focus",
            deleteLabel: "Delete Focus from deck",
        });
    });

    it("owns empty-state, blocked delete and device-only note copy", () => {
        const blocked = filesView({
            inventory: ROWS,
            summary: { ...SUMMARY, outOfSync: 0 },
            connected: false,
            deleteDisabledReason: "Wait for the sync to finish",
            deletingKey: null,
        });
        const deviceOnlyPage = blocked.profileGroups[0]!.pages[0]!;
        expect(deviceOnlyPage.deleteDisabled).toBe(true);
        expect(deviceOnlyPage.deleteTooltip).toBe("Wait for the sync to finish");
        expect(blocked.summaryBadges[3]!.visible).toBe(false);
        expect(blocked.deviceOnlyNote).toBe(
            "2 files exist only on the deck. Wait for the sync to finish",
        );
        expect(blocked.empty).toEqual({
            title: "No deck files yet",
            description: "Connect the deck to see its profiles, pages and icons.",
        });
        expect(blocked.iconEmpty).toEqual({
            title: "No icons",
            description: "Import icons while editing a key to use them on the deck.",
        });

        const one = filesView({
            inventory: [ROWS[1]!],
            summary: { ...SUMMARY, inSync: 0, localOnly: 0, deviceOnly: 1, outOfSync: 0 },
            connected: true,
            deletingKey: null,
        });
        expect(one.deviceOnlyNote).toBe(
            "1 file exists only on the deck. Delete them here, or let the next sync remove them.",
        );
        expect(one.empty.description).toBe("Refresh to compare the deck with your library.");
    });
});
