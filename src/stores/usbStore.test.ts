import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { DeviceState } from "@shared/ipc";
import { useUsbStore } from "./usbStore";

const mocks = vi.hoisted(() => ({
    listeners: new Map<string, (payload: unknown) => void>(),
    pushToast: vi.fn(),
    setDeviceStatus: vi.fn(),
    syncExecute: vi.fn(),
}));

vi.mock("@/ipc/client", () => ({
    usbClient: {},
    syncClient: { execute: mocks.syncExecute },
}));

vi.mock("@/ipc/events", () => ({
    eventChannels: { usb: "usb:event", syncProgress: "sync:progress" },
    on: (channel: string, handler: (payload: unknown) => void) => {
        mocks.listeners.set(channel, handler);
        return 1;
    },
}));

vi.mock("@/stores/appStore", () => ({
    useAppStore: () => ({
        pushToast: mocks.pushToast,
        setDeviceStatus: mocks.setDeviceStatus,
    }),
}));

function emit(channel: string, payload: unknown): void {
    mocks.listeners.get(channel)?.(payload);
}

function transfer(phase: string): void {
    emit("usb:event", {
        type: "transfer-progress",
        phase,
        targetType: 1,
        identity: "main/0",
        sent: 0,
        total: 10,
        percent: 0,
    });
}

describe("usbStore transfer state", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        mocks.listeners.clear();
        vi.clearAllMocks();
    });

    it("reports a standalone transfer until it ends, fails or is cancelled", () => {
        const usb = useUsbStore();
        expect(usb.transferring).toBe(false);

        transfer("start");
        expect(usb.transferring).toBe(true);

        transfer("chunk");
        expect(usb.transferring).toBe(true);

        transfer("end");
        expect(usb.transferring).toBe(false);

        transfer("start");
        transfer("failed");
        expect(usb.transferring).toBe(false);

        transfer("start");
        transfer("cancelled");
        expect(usb.transferring).toBe(false);
    });

    it("clears a transfer when the deck disconnects", () => {
        const usb = useUsbStore();
        transfer("start");

        emit("usb:event", {
            type: "status",
            status: { state: DeviceState.Disconnected, label: "Disconnected" },
        });

        expect(usb.transferring).toBe(false);
    });

    it("routes active-state events without disturbing status or transfer state", () => {
        const usb = useUsbStore();
        const status = { state: DeviceState.Connected, label: "Connected" };
        emit("usb:event", { type: "status", status });
        transfer("start");

        emit("usb:event", {
            type: "active-state",
            active: { profile: "Default", page: "0" },
        });
        emit("usb:event", { type: "active-state", active: null });

        expect(usb.status).toEqual(status);
        expect(usb.connected).toBe(true);
        expect(usb.transferring).toBe(true);
    });

    it("applies a status event so a background reconnect is visible", () => {
        const usb = useUsbStore();
        const status = {
            state: DeviceState.Connected,
            label: "LucydDeck (0x303a:0x1001)",
        };

        emit("usb:event", { type: "status", status });

        expect(usb.connected).toBe(true);
        expect(usb.status).toEqual(status);
        expect(mocks.setDeviceStatus).toHaveBeenCalledWith(status);
    });
    it("executes the snapshot plan by id without sending a plan", async () => {
        mocks.syncExecute.mockResolvedValue({
            ok: true,
            data: {
                createdProfiles: [],
                renamedProfiles: [],
                uploadedPages: [],
                uploadedIcons: [],
                removedPages: [],
                removedIcons: [],
                removedProfiles: [],
                activeProfile: null,
            },
        });
        const usb = useUsbStore();
        usb.setStatus({ state: DeviceState.Connected, label: "Connected" });

        const result = await usb.executePlan("plan-42");

        expect(mocks.syncExecute).toHaveBeenCalledWith("plan-42");
        expect(result).not.toBeNull();
        expect(usb.syncing).toBe(false);
    });
});
