import { describe, expect, it } from "vitest";
import {
    SHORTCUT_LABELS,
    isNativeEditingTarget,
    resolveEditorShortcut,
    shortcutLabel,
} from "./editorShortcuts";

function fieldTarget() {
    return { closest: (selector: string) => (selector.includes("input") ? {} : null) };
}

function dialogTarget() {
    return { closest: (selector: string) => (selector.includes("dialog") ? {} : null) };
}

function plainTarget() {
    return { closest: () => null };
}

describe("editor shortcuts", () => {
    it("maps undo, redo, copy, paste and duplicate", () => {
        const base = { target: plainTarget() };
        expect(resolveEditorShortcut({ ...base, key: "z", ctrlKey: true })).toBe("undo");
        expect(resolveEditorShortcut({ ...base, key: "z", metaKey: true })).toBe("undo");
        expect(resolveEditorShortcut({ ...base, key: "Z", ctrlKey: true, shiftKey: true })).toBe(
            "redo",
        );
        expect(resolveEditorShortcut({ ...base, key: "y", ctrlKey: true })).toBe("redo");
        expect(resolveEditorShortcut({ ...base, key: "c", ctrlKey: true })).toBe("copy");
        expect(resolveEditorShortcut({ ...base, key: "v", ctrlKey: true })).toBe("paste");
        expect(resolveEditorShortcut({ ...base, key: "d", ctrlKey: true })).toBe("duplicate");
    });

    it("leaves inputs, text fields and dialogs their native shortcuts", () => {
        expect(
            resolveEditorShortcut({ key: "z", ctrlKey: true, target: fieldTarget() }),
        ).toBeNull();
        expect(
            resolveEditorShortcut({ key: "c", ctrlKey: true, target: fieldTarget() }),
        ).toBeNull();
        expect(
            resolveEditorShortcut({ key: "v", ctrlKey: true, target: fieldTarget() }),
        ).toBeNull();
        expect(
            resolveEditorShortcut({ key: "z", ctrlKey: true, target: dialogTarget() }),
        ).toBeNull();
        expect(isNativeEditingTarget(fieldTarget())).toBe(true);
        expect(isNativeEditingTarget(plainTarget())).toBe(false);
    });

    it("ignores unrelated keys and conflicting modifiers", () => {
        const base = { target: plainTarget() };
        expect(resolveEditorShortcut({ ...base, key: "z" })).toBeNull();
        expect(resolveEditorShortcut({ ...base, key: "x", ctrlKey: true })).toBeNull();
        expect(
            resolveEditorShortcut({ ...base, key: "c", ctrlKey: true, shiftKey: true }),
        ).toBeNull();
        expect(
            resolveEditorShortcut({ ...base, key: "z", ctrlKey: true, altKey: true }),
        ).toBeNull();
    });

    it("shows the platform modifier in toolbar labels", () => {
        expect(shortcutLabel("undo")).toBe(SHORTCUT_LABELS.undo);
        expect(shortcutLabel("redo", true)).toBe("⇧⌘Z");
        expect(shortcutLabel("duplicate", true)).toBe("⌘D");
    });
});
