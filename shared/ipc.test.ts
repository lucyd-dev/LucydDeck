import { describe, expect, expectTypeOf, it } from "vitest";
import { channelMap, channels, eventChannels, listChannels, listEventChannels } from "./ipc";
import type { ActiveStateEvent, UsbEventPayload } from "./ipc";

describe("shared/ipc contract", () => {
    it("derives channel constants from the channel map", () => {
        for (const [group, specs] of Object.entries(channelMap)) {
            for (const [method, spec] of Object.entries(
                specs as Record<string, { name: string }>,
            )) {
                expect(
                    (channels as unknown as Record<string, Record<string, string>>)[group]?.[
                        method
                    ],
                ).toBe(spec.name);
                expect(listChannels()).toContain(spec.name);
            }
        }
        expect(channelMap.firmware.getState.name).toBe("firmware:getState");
        expect(channelMap.firmware.getState.clientMethod).toBe("state");
        expect(channelMap.plugins.logs.name).toBe("plugins:logs");
        expect(channelMap.plugins.logs.request("hello")).toEqual({ handle: "hello" });
    });

    it("keeps request builders producing the documented wire payloads", () => {
        expect(channelMap.storage.listPages.request("Gaming")).toEqual({ name: "Gaming" });
        expect(channelMap.storage.duplicatePage.request("Gaming", "3")).toEqual({
            profile: "Gaming",
            id: "3",
        });
        expect(channelMap.storage.savePage.request("Gaming", "3", { buttons: {} })).toEqual({
            profile: "Gaming",
            id: "3",
            page: { buttons: {} },
        });
        expect(channelMap.icons.preview.request("github")).toEqual({ name: "github" });
        expect(channelMap.usb.setActivePage.request("3")).toEqual({ id: "3" });
        expect(channelMap.firmware.flashLocal.request()).toEqual({});
        expect(channelMap.firmware.flashLocal.request({ path: "/tmp/fw.bin" })).toEqual({
            path: "/tmp/fw.bin",
        });
    });

    it("types the active-state payload on the usb event channel", () => {
        const update: UsbEventPayload = {
            type: "active-state",
            active: { profile: "Default", page: "0" },
        };
        const cleared: UsbEventPayload = { type: "active-state", active: null };
        expect(update.type).toBe("active-state");
        expect(cleared.type).toBe("active-state");
        expectTypeOf<
            Extract<UsbEventPayload, { type: "active-state" }>
        >().toEqualTypeOf<ActiveStateEvent>();
    });

    it("keeps every request channel name unique", () => {
        const names = listChannels();
        expect(new Set(names).size).toBe(names.length);
    });

    it("keeps every event channel name unique", () => {
        const names = listEventChannels();
        expect(new Set(names).size).toBe(names.length);
    });

    it("does not collide request and event channel namespaces", () => {
        const requests = new Set<string>(listChannels());
        let collision: string | null = null;
        for (const event of listEventChannels()) {
            if (requests.has(event)) {
                collision = event;
                break;
            }
        }
        expect(collision).toBeNull();
    });

    it("exposes every storage domain channel", () => {
        expect(channels.storage.listProfiles).toBe("storage:listProfiles");
        expect(channels.storage.createProfile).toBe("storage:createProfile");
        expect(channels.storage.renameProfile).toBe("storage:renameProfile");
        expect(channels.storage.listPages).toBe("storage:listPages");
        expect(channels.storage.loadPage).toBe("storage:loadPage");
        expect(channels.storage.savePage).toBe("storage:savePage");
        expect(channels.storage.duplicatePage).toBe("storage:duplicatePage");
        expect(channels.storage.exportProfile).toBe("storage:exportProfile");
        expect(channels.storage.importProfile).toBe("storage:importProfile");
        expect(channels.storage.scanReferences).toBe("storage:scanReferences");
    });

    it("exposes every main-to-renderer event channel", () => {
        expect(eventChannels.usb).toBe("usb:event");
        expect(eventChannels.toast).toBe("app:toast");
        expect(eventChannels.syncProgress).toBe("sync:progress");
        expect(eventChannels.plugin).toBe("plugin:event");
        expect(eventChannels.firmwareState).toBe("firmware:state");
        expect(eventChannels.flashProgress).toBe("flash:progress");
    });

    it("exposes the icon-preview and sync channels", () => {
        expect(channels.icons.preview).toBe("icons:preview");
        expect(channels.sync.execute).toBe("sync:execute");
        expect(channels.deck.snapshot).toBe("deck:snapshot");
    });

    it("has no separate reconcile channel beside the snapshot plan", () => {
        expect(listChannels()).not.toContain("sync:reconcile");
    });

    it("exposes settings and the device-delete channels", () => {
        expect(channels.settings.get).toBe("settings:get");
        expect(channels.settings.set).toBe("settings:set");
        expect(channels.settings.revealDataFolder).toBe("settings:revealDataFolder");
        expect(channels.settings.openLogsFolder).toBe("settings:openLogsFolder");
        expect(channels.usb.deleteFile).toBe("usb:deleteFile");
    });

    it("exposes the one-owner delete channels", () => {
        expect(channels.delete.page).toBe("delete:page");
        expect(channels.delete.icon).toBe("delete:icon");
        expect(channels.delete.profile).toBe("delete:profile");
    });

    it("has no deck-only profile delete channel", () => {
        expect(listChannels()).not.toContain("usb:deleteProfile");
    });

    it("has no raw deck-read channels beside deck:snapshot", () => {
        const names = listChannels();
        expect(names).toContain("deck:snapshot");
        expect(names).not.toContain("usb:deviceInfo");
        expect(names).not.toContain("usb:listImages");
        expect(names).not.toContain("usb:listProfiles");
    });

    it("exposes the firmware channels and keeps updater reserved", () => {
        expect(channels.firmware.getState).toBe("firmware:getState");
        expect(channels.firmware.check).toBe("firmware:check");
        expect(channels.firmware.update).toBe("firmware:update");
        expect(channels.firmware.flashLocal).toBe("firmware:flashLocal");
        expect(channels.firmware.retry).toBe("firmware:retry");
        expect(channels.firmware.cancel).toBe("firmware:cancel");
        expect(channels.updater.state).toBe("updater:state");
        expect(channels.updater.check).toBe("updater:check");
    });
});
