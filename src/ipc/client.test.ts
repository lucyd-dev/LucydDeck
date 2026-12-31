import { describe, expect, it, vi } from "vitest";
import { channelMap } from "@shared/ipc";
import type { IpcChannel } from "@shared/ipc";
import { createClient, storageClient, iconsClient } from "./client";

interface Sample {
    args: unknown[];
    payload: unknown;
}

const samples: Record<IpcChannel, Sample> = {
    "storage:listProfiles": { args: [], payload: undefined },
    "storage:createProfile": { args: ["Gaming"], payload: { name: "Gaming" } },
    "storage:renameProfile": {
        args: ["Gaming", "Retro"],
        payload: { oldName: "Gaming", newName: "Retro" },
    },
    "storage:listPages": { args: ["Gaming"], payload: { name: "Gaming" } },
    "storage:loadPage": { args: ["Gaming", "3"], payload: { profile: "Gaming", id: "3" } },
    "storage:savePage": {
        args: ["Gaming", "3", { buttons: {} }],
        payload: { profile: "Gaming", id: "3", page: { buttons: {} } },
    },
    "storage:duplicatePage": {
        args: ["Gaming", "3"],
        payload: { profile: "Gaming", id: "3" },
    },
    "storage:exportProfile": { args: ["Gaming"], payload: { name: "Gaming" } },
    "storage:importProfile": { args: [], payload: undefined },
    "storage:getDefaultProfile": { args: [], payload: undefined },
    "storage:setDefaultProfile": { args: [null], payload: { name: null } },
    "storage:scanReferences": {
        args: [{ kind: "icon", name: "github" }],
        payload: { kind: "icon", name: "github" },
    },
    "delete:page": { args: ["Gaming", "3"], payload: { profile: "Gaming", id: "3" } },
    "delete:icon": { args: ["github"], payload: { name: "github" } },
    "delete:profile": { args: ["Gaming"], payload: { name: "Gaming" } },
    "icons:list": { args: [], payload: undefined },
    "icons:import": { args: [["/tmp/a.png"]], payload: { paths: ["/tmp/a.png"] } },
    "icons:importData": {
        args: ["github", "data:image/png;base64,AA=="],
        payload: { name: "github", dataUrl: "data:image/png;base64,AA==" },
    },
    "icons:preview": { args: ["github"], payload: { name: "github" } },
    "sync:execute": { args: ["plan-1"], payload: { planId: "plan-1" } },
    "deck:snapshot": { args: [], payload: undefined },
    "usb:status": { args: [], payload: undefined },
    "usb:connect": { args: [], payload: undefined },
    "usb:disconnect": { args: [], payload: undefined },
    "usb:createProfile": { args: ["Gaming"], payload: { name: "Gaming" } },
    "usb:renameProfile": {
        args: ["Gaming", "Retro"],
        payload: { oldName: "Gaming", newName: "Retro" },
    },
    "usb:setActiveProfile": { args: ["Gaming"], payload: { name: "Gaming" } },
    "usb:setActivePage": { args: ["3"], payload: { id: "3" } },
    "usb:uploadPage": { args: ["Gaming", "3"], payload: { profile: "Gaming", id: "3" } },
    "usb:uploadIcon": { args: ["github"], payload: { name: "github" } },
    "usb:deleteFile": {
        args: [{ kind: "icon", name: "github", allowMissing: true }],
        payload: { kind: "icon", name: "github", allowMissing: true },
    },
    "settings:get": { args: [], payload: undefined },
    "settings:set": {
        args: [{ theme: "dark" }],
        payload: { settings: { theme: "dark" } },
    },
    "settings:revealDataFolder": { args: [], payload: undefined },
    "settings:openLogsFolder": { args: [], payload: undefined },
    "plugins:list": { args: [], payload: undefined },
    "plugins:inspect": { args: [], payload: {} },
    "plugins:install": { args: ["/tmp/plugin"], payload: { path: "/tmp/plugin" } },
    "plugins:setEnabled": {
        args: ["hello", true],
        payload: { handle: "hello", enabled: true },
    },
    "plugins:restart": { args: ["hello"], payload: { handle: "hello" } },
    "plugins:remove": { args: ["hello"], payload: { handle: "hello" } },
    "plugins:getConfig": { args: ["hello"], payload: { handle: "hello" } },
    "plugins:setConfig": {
        args: ["hello", { greeting: "Hi" }],
        payload: { handle: "hello", values: { greeting: "Hi" } },
    },
    "plugins:invoke": {
        args: ["hello", "greet"],
        payload: { handle: "hello", command: "greet" },
    },
    "plugins:logs": { args: ["hello"], payload: { handle: "hello" } },
    "updater:state": { args: [], payload: undefined },
    "updater:check": { args: [], payload: undefined },
    "firmware:getState": { args: [], payload: undefined },
    "firmware:check": { args: [{ silent: true }], payload: { silent: true } },
    "firmware:update": { args: [], payload: undefined },
    "firmware:flashLocal": { args: [{ path: "/tmp/fw.bin" }], payload: { path: "/tmp/fw.bin" } },
    "firmware:retry": { args: [], payload: undefined },
    "firmware:cancel": { args: [], payload: undefined },
};

describe("derived IPC clients", () => {
    it("covers every channel with a derived method and forwards the built payload", async () => {
        const covered = new Set<string>();
        for (const [group, rawSpecs] of Object.entries(channelMap)) {
            const specs = rawSpecs as unknown as Record<
                string,
                { name: IpcChannel; clientMethod?: string }
            >;
            const invoke = vi.fn(async () => ({ ok: true, data: undefined }));
            const client = createClient(
                group as keyof typeof channelMap,
                invoke as never,
            ) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
            const expectedMethods = Object.values(specs).map(
                (spec) =>
                    spec.clientMethod ?? Object.keys(specs).find((key) => specs[key] === spec),
            );
            expect(Object.keys(client).sort()).toEqual(expectedMethods.sort());
            for (const [key, spec] of Object.entries(specs)) {
                const method = spec.clientMethod ?? key;
                const sample = samples[spec.name];
                expect(sample, `${group}.${method} sample`).toBeDefined();
                covered.add(spec.name);
                invoke.mockClear();
                await client[method]!(...sample.args);
                expect(invoke).toHaveBeenCalledTimes(1);
                expect(invoke).toHaveBeenCalledWith(spec.name, sample.payload);
            }
        }
        expect(covered.size).toBe(Object.keys(samples).length);
    });

    it("keeps the existing wrapper aliases and optional-argument builders", async () => {
        const invoke = vi.fn(async () => ({ ok: true, data: undefined }));
        const icons = createClient("icons", invoke as never);
        await icons.import();
        expect(invoke).toHaveBeenLastCalledWith("icons:import", {});

        const plugins = createClient("plugins", invoke as never);
        await plugins.install("/tmp/plugin", true);
        expect(invoke).toHaveBeenLastCalledWith("plugins:install", {
            path: "/tmp/plugin",
            replace: true,
        });
        await plugins.inspect();
        expect(invoke).toHaveBeenLastCalledWith("plugins:inspect", {});

        const firmware = createClient("firmware", invoke as never);
        await firmware.state();
        expect(invoke).toHaveBeenLastCalledWith("firmware:getState", undefined);
        await firmware.check();
        expect(invoke).toHaveBeenLastCalledWith("firmware:check", {});
        await firmware.flashLocal();
        expect(invoke).toHaveBeenLastCalledWith("firmware:flashLocal", {});
    });

    it("uses window.lucyd.invoke as the default bridge", async () => {
        const invoke = vi.fn(async () => ({ ok: true, data: [] }));
        vi.stubGlobal("window", { lucyd: { invoke } });
        try {
            await storageClient.listProfiles();
            expect(invoke).toHaveBeenCalledWith("storage:listProfiles", undefined);
            await iconsClient.preview("github");
            expect(invoke).toHaveBeenLastCalledWith("icons:preview", { name: "github" });
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
