import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveTrayIconPath } from "./trayIcon";

const root = path.resolve(__dirname, "../../..");

describe("tray icon resolution", () => {
    it("loads the dev icon from public/ and the packaged icon from resources", () => {
        const dev = resolveTrayIconPath({
            appRoot: "/checkout",
            resourcesPath: "/opt/resources",
            packaged: false,
            platform: "linux",
        });
        expect(dev).toBe(path.join("/checkout", "public", "tray.png"));

        const packaged = resolveTrayIconPath({
            appRoot: "/checkout",
            resourcesPath: "/opt/resources",
            packaged: true,
            platform: "win32",
        });
        expect(packaged).toBe(path.join("/opt/resources", "tray.png"));
    });

    it("ships the tray asset and lists it in the electron-builder extraResources", () => {
        const file = path.join(root, "public", "tray.png");
        expect(fs.existsSync(file)).toBe(true);
        const stats = fs.statSync(file);
        expect(stats.size).toBeGreaterThan(0);
        const builder = JSON.parse(
            fs.readFileSync(path.join(root, "config", "electron-builder.json"), "utf8"),
        ) as { extraResources?: Array<{ from: string; to: string }> };
        expect(builder.extraResources).toContainEqual({
            from: "public/tray.png",
            to: "tray.png",
        });
    });
});
