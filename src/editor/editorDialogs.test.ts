import { describe, expect, it } from "vitest";
import {
    DUPLICATE_PAGE_BLOCKED_MESSAGE,
    MOVE_SELECTION_BLOCKED_MESSAGE,
    defaultMoveTarget,
    duplicatedPageMessage,
    iconReplaceConfirm,
    moveKeyDialogView,
    moveKeyOptions,
    pasteOverwriteConfirm,
    swapKeysConfirm,
} from "./editorDialogs";

const BOARD = Array.from({ length: 15 }, (_, index) => ({
    index,
    key: String(index),
    occupied: index === 0 || index === 1,
}));

describe("editor confirmation copy", () => {
    it("keeps the icon replace dialog text", () => {
        expect(iconReplaceConfirm({ keyIndex: "0", imageName: "logo" })).toEqual({
            title: "Change the icon on Key 1?",
            message:
                "Key 1 already has content. Replace its icon with “logo” and keep the label, colour and actions?",
            confirmLabel: "Replace icon",
            cancelLabel: "Cancel",
        });
    });

    it("keeps the swap dialog text", () => {
        expect(swapKeysConfirm({ keyIndex: "1" })).toEqual({
            title: "Swap keys?",
            message:
                "Key 2 already has content. Swap the two keys, or cancel to keep both as they are.",
            confirmLabel: "Swap",
            cancelLabel: "Cancel",
        });
    });

    it("keeps the paste overwrite dialog text and lists conflicted keys", () => {
        expect(pasteOverwriteConfirm({ conflicts: ["0", "4"] })).toEqual({
            title: "Replace keys with pasted content?",
            message: "Pasting will replace the content on Key 1, Key 5.",
            confirmLabel: "Replace",
            cancelLabel: "Cancel",
        });
    });

    it("owns the move/duplicate warnings and duplicate success copy", () => {
        expect(MOVE_SELECTION_BLOCKED_MESSAGE).toBe("Those keys do not fit there.");
        expect(DUPLICATE_PAGE_BLOCKED_MESSAGE).toBe(
            "Fix or save the current page first, then duplicate it.",
        );
        expect(duplicatedPageMessage("Focus", "3")).toBe("Duplicated “Focus”");
        expect(duplicatedPageMessage(undefined, "3")).toBe("Duplicated Page 4");
    });
});

describe("move key dialog model", () => {
    it("lists every other key with its occupied state", () => {
        const options = moveKeyOptions("0", BOARD);
        expect(options).toHaveLength(14);
        expect(options[0]).toEqual({ value: "1", label: "Key 2 (has content)" });
        expect(options[1]).toEqual({ value: "2", label: "Key 3 (empty)" });
        expect(options.some((option) => option.value === "0")).toBe(false);
        expect(defaultMoveTarget("0", BOARD)).toBe("2");
    });

    it("describes swap/free/no target and keeps the move dialog copy", () => {
        const swap = moveKeyDialogView({ from: "0", board: BOARD, target: "1" });
        expect(swap).toMatchObject({
            title: "Move key 1",
            description:
                "Choose where this key goes. Moving onto a key with content swaps them, so nothing is overwritten silently.",
            targetLabel: "Target key",
            note: "Key 2 already has content. Confirming swaps the two keys.",
            swap: true,
            confirmLabel: "Swap keys",
            cancelLabel: "Cancel",
        });
        const free = moveKeyDialogView({ from: "0", board: BOARD, target: "2" });
        expect(free).toMatchObject({
            note: "Key 3 is free. Confirming moves the key there.",
            swap: false,
            confirmLabel: "Move key",
        });
        const empty = moveKeyDialogView({ from: "0", board: BOARD, target: "" });
        expect(empty).toMatchObject({ note: null, swap: false, confirmLabel: "Move key" });
    });

    it("falls back to the first option when every other key is occupied", () => {
        const full = BOARD.map((cell) => ({ ...cell, occupied: true }));
        expect(defaultMoveTarget("0", full)).toBe("1");
    });
});
