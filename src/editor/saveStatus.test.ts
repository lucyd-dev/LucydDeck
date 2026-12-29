import { describe, expect, it } from "vitest";
import { describeSaveStatus } from "./saveStatus";

describe("editor save status", () => {
    it("describes every save state in user terms", () => {
        expect(describeSaveStatus("saved")).toMatchObject({ label: "Saved", tone: "saved" });
        expect(describeSaveStatus("dirty")).toMatchObject({ label: "Unsaved", tone: "warning" });
        expect(describeSaveStatus("saving")).toMatchObject({
            label: "Saving…",
            tone: "info",
            busy: true,
        });
        expect(describeSaveStatus("error")).toMatchObject({
            label: "Save failed",
            tone: "error",
        });
        expect(describeSaveStatus("blocked")).toMatchObject({
            label: "Save blocked",
            tone: "error",
        });
    });

    it("explains blocked saves in terms of the steps that need fixing", () => {
        expect(describeSaveStatus("saved", 2)).toMatchObject({
            label: "Save blocked",
            tone: "error",
            detail: "2 action steps need fixing before this page can be saved.",
        });
        expect(describeSaveStatus("blocked", 1).detail).toBe(
            "1 action step needs fixing before this page can be saved.",
        );
    });
});
