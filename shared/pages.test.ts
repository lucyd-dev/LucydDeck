import { describe, expect, it } from "vitest";
import {
    MAX_PAGE_NAME_LENGTH,
    clipPageNameInput,
    nextPageId,
    normalizePageName,
    pageLabel,
} from "./pages";

describe("pageLabel", () => {
    it("shows one-based labels for numeric ids when unnamed", () => {
        expect(pageLabel("0")).toBe("Page 1");
        expect(pageLabel(11)).toBe("Page 12");
        expect(pageLabel(255)).toBe("Page 256");
    });

    it("shows the page name when set", () => {
        expect(pageLabel("0", "Focus")).toBe("Focus");
        expect(pageLabel(11, "  Media  ")).toBe("Media");
    });

    it("falls back to Page N for an invalid or empty name", () => {
        expect(pageLabel("4", "")).toBe("Page 5");
        expect(pageLabel("4", "   ")).toBe("Page 5");
        expect(pageLabel("4", 42 as never)).toBe("Page 5");
    });

    it("falls back to the raw id for non-numeric input", () => {
        expect(pageLabel("main")).toBe("Page main");
    });
});

describe("normalizePageName", () => {
    it("ignores non-strings and empty names", () => {
        expect(normalizePageName(undefined)).toBeUndefined();
        expect(normalizePageName(null)).toBeUndefined();
        expect(normalizePageName(42)).toBeUndefined();
        expect(normalizePageName({})).toBeUndefined();
        expect(normalizePageName("")).toBeUndefined();
        expect(normalizePageName("   ")).toBeUndefined();
    });

    it("trims outer whitespace and keeps internal spaces", () => {
        expect(normalizePageName("  Media  Room  ")).toBe("Media  Room");
    });

    it("replaces control and line characters with spaces", () => {
        expect(normalizePageName("Focus\nMode")).toBe("Focus Mode");
        expect(normalizePageName("A\tB\u0007C")).toBe("A B C");
        expect(normalizePageName("Line\u2028Break")).toBe("Line Break");
    });

    it("limits the name to 40 Unicode codepoints", () => {
        expect(normalizePageName("x".repeat(40))).toBe("x".repeat(40));
        expect(normalizePageName("x".repeat(41))).toBe("x".repeat(40));
        const emoji = "🎨".repeat(40);
        expect(Array.from(normalizePageName(emoji)!).length).toBe(MAX_PAGE_NAME_LENGTH);
        expect(normalizePageName("🎨".repeat(41))).toBe("🎨".repeat(40));
    });

    it("drops a trailing space left by truncation", () => {
        expect(normalizePageName(`${"a".repeat(39)} b`)).toBe("a".repeat(39));
    });

    it("clips raw input by codepoints without trimming spaces for typing", () => {
        expect(clipPageNameInput("  Media  ")).toBe("  Media  ");
        expect(clipPageNameInput("x".repeat(60))).toBe("x".repeat(40));
        expect(clipPageNameInput("🎨".repeat(45))).toBe("🎨".repeat(40));
    });
});

describe("nextPageId", () => {
    it("finds the smallest free page id and null only when all 256 are used", () => {
        expect(nextPageId([])).toBe("0");
        expect(nextPageId([{ id: "0" }, { id: "2" }])).toBe("1");
        const full = Array.from({ length: 256 }, (_, index) => ({ id: String(index) }));
        expect(nextPageId(full)).toBeNull();
    });
});
