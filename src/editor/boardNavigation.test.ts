import { describe, expect, it } from "vitest";
import { directionFromKey, moveBoardIndex, parseBoardIndex } from "./boardNavigation";

describe("board keyboard navigation", () => {
    it("maps arrow keys to grid directions", () => {
        expect(directionFromKey("ArrowLeft")).toBe("left");
        expect(directionFromKey("ArrowRight")).toBe("right");
        expect(directionFromKey("ArrowUp")).toBe("up");
        expect(directionFromKey("ArrowDown")).toBe("down");
        expect(directionFromKey("Enter")).toBeNull();
    });

    it("moves within the 5x3 grid and clamps at the edges", () => {
        expect(moveBoardIndex(0, "right")).toBe(1);
        expect(moveBoardIndex(4, "right")).toBe(4);
        expect(moveBoardIndex(0, "left")).toBe(0);
        expect(moveBoardIndex(0, "down")).toBe(5);
        expect(moveBoardIndex(12, "down")).toBe(12);
        expect(moveBoardIndex(2, "up")).toBe(2);
        expect(moveBoardIndex(7, "left")).toBe(6);
        expect(moveBoardIndex(7, "up")).toBe(2);
    });

    it("parses only canonical board indexes from drag data", () => {
        expect(parseBoardIndex("0")).toBe(0);
        expect(parseBoardIndex("14")).toBe(14);
        expect(parseBoardIndex("15")).toBeNull();
        expect(parseBoardIndex("01")).toBeNull();
        expect(parseBoardIndex("")).toBeNull();
    });
});
