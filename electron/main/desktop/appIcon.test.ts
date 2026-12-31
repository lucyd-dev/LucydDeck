import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { APP_ICON_ICO, APP_ICON_PNG, appIconFileName, resolveAppIconPath } from "./appIcon";
import { resolveDesktopAssetPath } from "./desktopAssets";

const root = path.resolve(__dirname, "../../..");

describe("app icon resolution", () => {
    it("picks the platform file name", () => {
        expect(appIconFileName("win32")).toBe(APP_ICON_ICO);
        expect(appIconFileName("linux")).toBe(APP_ICON_PNG);
        expect(appIconFileName("darwin")).toBe(APP_ICON_PNG);
    });

    it("loads dev icons from public/ and packaged icons from resources per platform", () => {
        expect(
            resolveAppIconPath({
                appRoot: "/checkout",
                resourcesPath: "/opt/resources",
                packaged: false,
                platform: "linux",
            }),
        ).toBe(path.join("/checkout", "public", "icon.png"));
        expect(
            resolveAppIconPath({
                appRoot: "/checkout",
                resourcesPath: "/opt/resources",
                packaged: false,
                platform: "win32",
            }),
        ).toBe(path.join("/checkout", "public", "icon.ico"));
        expect(
            resolveAppIconPath({
                appRoot: "/checkout",
                resourcesPath: "/opt/resources",
                packaged: true,
                platform: "linux",
            }),
        ).toBe(path.join("/opt/resources", "icon.png"));
        expect(
            resolveAppIconPath({
                appRoot: "/checkout",
                resourcesPath: "/opt/resources",
                packaged: true,
                platform: "win32",
            }),
        ).toBe(path.join("/opt/resources", "icon.ico"));
    });

    it("uses the same public/resources rule for generic desktop assets", () => {
        expect(
            resolveDesktopAssetPath({
                appRoot: "/checkout",
                resourcesPath: "/opt/resources",
                packaged: false,
                fileName: "future.png",
            }),
        ).toBe(path.join("/checkout", "public", "future.png"));
        expect(
            resolveDesktopAssetPath({
                appRoot: "/checkout",
                resourcesPath: "/opt/resources",
                packaged: true,
                fileName: "future.png",
            }),
        ).toBe(path.join("/opt/resources", "future.png"));
    });

    it("ships the app icons and lists them in electron-builder extraResources", () => {
        for (const file of [APP_ICON_PNG, APP_ICON_ICO]) {
            const full = path.join(root, "public", file);
            expect(fs.existsSync(full)).toBe(true);
            expect(fs.statSync(full).size).toBeGreaterThan(0);
        }
        const builder = JSON.parse(
            fs.readFileSync(path.join(root, "config", "electron-builder.json"), "utf8"),
        ) as { extraResources?: Array<{ from: string; to: string }> };
        for (const file of [APP_ICON_PNG, APP_ICON_ICO]) {
            expect(builder.extraResources).toContainEqual({
                from: `public/${file}`,
                to: file,
            });
        }
    });
});
