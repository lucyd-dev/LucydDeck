import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { APP_ICON_ICO, APP_ICON_PNG, appIconFileName, resolveAppIconPath } from "./appIcon";
import { resolveDesktopAssetPath } from "./desktopAssets";

const root = path.resolve(__dirname, "../../..");

function pngHeader(file: string): { width: number; height: number; colorType: number } {
    const bytes = fs.readFileSync(file);
    expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    return {
        width: bytes.readUInt32BE(16),
        height: bytes.readUInt32BE(20),
        colorType: bytes.readUInt8(25),
    };
}

function icoSizes(file: string): number[] {
    const bytes = fs.readFileSync(file);
    expect(bytes.readUInt16LE(0)).toBe(0);
    expect(bytes.readUInt16LE(2)).toBe(1);
    const count = bytes.readUInt16LE(4);
    expect(count).toBeGreaterThan(0);
    const sizes: number[] = [];
    for (let i = 0; i < count; i++) {
        const entry = 6 + i * 16;
        expect(bytes.readUInt32LE(entry + 8)).toBeGreaterThan(0);
        const width = bytes.readUInt8(entry) || 256;
        expect(bytes.readUInt8(entry + 1) || 256).toBe(width);
        sizes.push(width);
    }
    return sizes.sort((a, b) => a - b);
}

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

    it("ships the 512px RGBA app icon, multi-size Windows icon and favicon", () => {
        expect(pngHeader(path.join(root, "public", APP_ICON_PNG))).toEqual({
            width: 512,
            height: 512,
            colorType: 6,
        });
        expect(icoSizes(path.join(root, "public", APP_ICON_ICO))).toEqual([
            16, 24, 32, 48, 64, 128, 256,
        ]);
        expect(icoSizes(path.join(root, "public", "favicon.ico"))).toEqual([16, 32, 48]);
    });
});
