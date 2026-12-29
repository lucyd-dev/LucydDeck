import { describe, expect, it } from "vitest";
import { sectionTarget } from "./navigation";
import { TOP_LEVEL_VIEWS, parseSection, viewShowsFirmwareUpdate } from "./navigation";

describe("top-level navigation", () => {
    it("names every view and keeps a direct route for it", () => {
        expect(TOP_LEVEL_VIEWS).toEqual([
            { name: "deck", label: "Deck", to: "/" },
            { name: "plugins", label: "Plugins", to: "/plugins" },
            { name: "device", label: "Device", to: "/device" },
            { name: "settings", label: "Settings", to: "/settings" },
        ]);
    });

    it("puts the firmware update indicator on Device only", () => {
        expect(viewShowsFirmwareUpdate("device", true)).toBe(true);
        expect(viewShowsFirmwareUpdate("device", false)).toBe(false);
        expect(viewShowsFirmwareUpdate("settings", true)).toBe(false);
    });
});

describe("section query navigation", () => {
    const allowed = ["appearance", "data", "about", "advanced"] as const;

    it("reads a valid section and falls back for missing or unknown values", () => {
        expect(parseSection("data", allowed, "appearance")).toBe("data");
        expect(parseSection(undefined, allowed, "appearance")).toBe("appearance");
        expect(parseSection("", allowed, "appearance")).toBe("appearance");
        expect(parseSection("unknown", allowed, "appearance")).toBe("appearance");
        expect(parseSection(["about", "data"], allowed, "appearance")).toBe("about");
    });

    it("builds a linkable router target for a section", () => {
        expect(sectionTarget("settings", "advanced")).toEqual({
            name: "settings",
            query: { section: "advanced" },
        });
    });
});
