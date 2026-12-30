import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../../..");

function read(relative: string): string {
    return fs.readFileSync(path.join(root, relative), "utf8");
}

describe("thin transport guards", () => {
    it("keeps register.ts to channel mapping and the error envelope", () => {
        const register = read("electron/main/ipc/register.ts");
        expect(register).toContain("successEnvelope");
        expect(register).toContain("failureEnvelope");
        expect(register).toContain("[channels.storage.savePage]");
        for (const forbidden of [
            "broadcastEvent",
            "eventChannels",
            "toast",
            "toastOnError",
            "iconHashCache",
            "validatePageConfig",
            "serializePageConfig",
            "decodeImageDataUrl",
            "validateIconSources",
            "withDeckWrite",
            "beginWrite",
            "planFor",
            "completePlan",
            "fs.",
            "path.",
            "os.",
            "dialog",
            "shell",
        ]) {
            expect(register, forbidden).not.toContain(forbidden);
        }
    });

    it("keeps the icon CRC cache inside the icon pipeline, not module state", () => {
        const pipeline = read("electron/main/services/ImagePipelineService.ts");
        const register = read("electron/main/ipc/register.ts");
        expect(pipeline).toMatch(/private readonly iconHashCache = new Map/);
        expect(register).not.toContain("iconHashCache");
    });

    it("derives renderer clients from the channel map instead of spelling channels by hand", () => {
        const client = read("src/ipc/client.ts");
        expect(client).toContain('from "@shared/ipc"');
        expect(client).toContain("channelMap");
        expect(client).toContain("createClient");
        expect(client).not.toContain("invoke(channels.");
        expect(client).not.toContain("channels.storage");
        expect(client).not.toContain("channels.icons");
        expect(client).not.toContain("channels.firmware");
    });

    it("keeps preload exposing the same window.lucyd surface", () => {
        const preload = read("electron/preload.ts");
        expect(preload).toContain('contextBridge.exposeInMainWorld("lucyd", {');
        expect(preload).toMatch(/\n\s*invoke\(/);
        expect(preload).toMatch(/\n\s*on\(/);
        expect(preload).toMatch(/\n\s*off\(/);
    });
});
