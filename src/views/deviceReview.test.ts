import { describe, expect, it } from "vitest";
import { reviewEmptyState } from "./deviceReview";

describe("reviewEmptyState", () => {
    it("shows the plan error when the review could not be built", () => {
        expect(reviewEmptyState("Page main/0.json could not be read: invalid JSON")).toEqual({
            title: "Review unavailable",
            description: "Page main/0.json could not be read: invalid JSON",
        });
    });

    it("keeps the loaded prompt when no plan error was reported", () => {
        expect(reviewEmptyState(null)).toEqual({
            title: "No review loaded",
            description: "Connect and refresh the deck to plan the next sync.",
        });
        expect(reviewEmptyState("   ").title).toBe("No review loaded");
    });
});
