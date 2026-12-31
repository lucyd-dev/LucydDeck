import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS_SECTION, SETTINGS_SECTION_IDS } from "./settingsSections";
import { DEFAULT_DEVICE_SECTION, DEVICE_SECTION_IDS } from "./deviceSections";

describe("sidebar sections", () => {
    it("lists the settings sections including advanced options", () => {
        expect(SETTINGS_SECTION_IDS).toEqual([
            "general",
            "appearance",
            "data",
            "about",
            "advanced",
        ]);
        expect(DEFAULT_SETTINGS_SECTION).toBe("general");
        expect(SETTINGS_SECTION_IDS).toContain(DEFAULT_SETTINGS_SECTION);
    });

    it("keeps the device sections linkable", () => {
        expect(DEVICE_SECTION_IDS).toEqual(["info", "files", "review", "firmware"]);
        expect(DEVICE_SECTION_IDS).toContain(DEFAULT_DEVICE_SECTION);
    });
});
