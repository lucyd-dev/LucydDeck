import { describe, expect, it } from "vitest";
import { nextPageId, pageHistoryKey } from "./pageIds";

describe("page ids", () => {
    it("builds the stable history key for a profile page", () => {
        expect(pageHistoryKey("main", "3")).toBe("main/3");
    });

    it("finds the smallest free page id and null only when all 256 are used", () => {
        expect(nextPageId([])).toBe("0");
        expect(nextPageId([{ id: "0" }, { id: "2" }])).toBe("1");
        const full = Array.from({ length: 256 }, (_, index) => ({ id: String(index) }));
        expect(nextPageId(full)).toBeNull();
    });
});
