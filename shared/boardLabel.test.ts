import { describe, expect, it } from "vitest";
import { boardLabel } from "./boardLabel";

describe("boardLabel", () => {
    it("names the known deck model", () => {
        expect(boardLabel("WAVESHARE_ESP32_S3_TOUCH_LCD_4_3")).toBe(
            "Waveshare ESP32-S3 Touch LCD 4.3",
        );
    });

    it("hides missing values and masks unknown ids", () => {
        expect(boardLabel(null)).toBe("—");
        expect(boardLabel("")).toBe("—");
        expect(boardLabel("OTHER_BOARD")).toBe("Unknown deck");
    });
});
