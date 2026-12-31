import { describe, expect, it } from "vitest";
import {
    DIALOG_SELECTOR,
    NATIVE_EDIT_SELECTOR,
    SHORTCUT_LABELS,
    isNativeEditingTarget,
    resolveEditorShortcut,
    shortcutLabel,
} from "./editorShortcuts";

function roleTarget(role: string) {
    return { closest: (selector: string) => (selector.includes(role) ? {} : null) };
}

function fieldTarget() {
    return roleTarget("input");
}

function dialogTarget() {
    return roleTarget("dialog");
}

function plainTarget() {
    return { closest: () => null };
}

const base = { target: plainTarget() };

describe("editor shortcuts", () => {
    it("maps undo, redo, copy, cut, paste and duplicate", () => {
        expect(resolveEditorShortcut({ ...base, key: "z", ctrlKey: true })).toBe("undo");
        expect(resolveEditorShortcut({ ...base, key: "z", metaKey: true })).toBe("undo");
        expect(resolveEditorShortcut({ ...base, key: "Z", ctrlKey: true, shiftKey: true })).toBe(
            "redo",
        );
        expect(resolveEditorShortcut({ ...base, key: "y", ctrlKey: true })).toBe("redo");
        expect(resolveEditorShortcut({ ...base, key: "c", ctrlKey: true })).toBe("copy");
        expect(resolveEditorShortcut({ ...base, key: "x", ctrlKey: true })).toBe("cut");
        expect(resolveEditorShortcut({ ...base, key: "v", ctrlKey: true })).toBe("paste");
        expect(resolveEditorShortcut({ ...base, key: "d", ctrlKey: true })).toBe("duplicate");
    });

    it("maps clear, clear selection, select all, group move and page actions", () => {
        expect(resolveEditorShortcut({ ...base, key: "Delete" })).toBe("clear");
        expect(resolveEditorShortcut({ ...base, key: "Backspace" })).toBe("clear");
        expect(resolveEditorShortcut({ ...base, key: "Escape" })).toBe("clearSelection");
        expect(resolveEditorShortcut({ ...base, key: "a", ctrlKey: true })).toBe("selectAll");
        expect(resolveEditorShortcut({ ...base, key: "A", metaKey: true })).toBe("selectAll");
        expect(resolveEditorShortcut({ ...base, key: "ArrowUp", ctrlKey: true })).toBe("moveUp");
        expect(resolveEditorShortcut({ ...base, key: "ArrowDown", metaKey: true })).toBe(
            "moveDown",
        );
        expect(resolveEditorShortcut({ ...base, key: "ArrowLeft", ctrlKey: true })).toBe(
            "moveLeft",
        );
        expect(resolveEditorShortcut({ ...base, key: "ArrowRight", metaKey: true })).toBe(
            "moveRight",
        );
        expect(resolveEditorShortcut({ ...base, key: "PageUp", ctrlKey: true })).toBe(
            "previousPage",
        );
        expect(resolveEditorShortcut({ ...base, key: "PageDown", ctrlKey: true })).toBe("nextPage");
        expect(resolveEditorShortcut({ ...base, key: "n", ctrlKey: true, shiftKey: true })).toBe(
            "newPage",
        );
        expect(resolveEditorShortcut({ ...base, key: "N", metaKey: true, shiftKey: true })).toBe(
            "newPage",
        );
    });

    it("leaves inputs, text fields, dialogs and menu/listbox/combobox roles native", () => {
        for (const key of ["z", "c", "x", "a", "ArrowRight", "PageDown"]) {
            expect(resolveEditorShortcut({ key, ctrlKey: true, target: fieldTarget() })).toBeNull();
        }
        expect(resolveEditorShortcut({ key: "Delete", target: fieldTarget() })).toBeNull();
        expect(resolveEditorShortcut({ key: "Escape", target: fieldTarget() })).toBeNull();
        expect(
            resolveEditorShortcut({ key: "z", ctrlKey: true, target: dialogTarget() }),
        ).toBeNull();
        for (const role of ["dialog", "alertdialog", "menu", "menubar", "listbox", "combobox"]) {
            expect(isNativeEditingTarget(roleTarget(role))).toBe(true);
            expect(resolveEditorShortcut({ key: "Delete", target: roleTarget(role) })).toBeNull();
        }
        expect(isNativeEditingTarget(fieldTarget())).toBe(true);
        expect(isNativeEditingTarget(plainTarget())).toBe(false);
        expect(NATIVE_EDIT_SELECTOR).toContain("dialog[open]");
        expect(NATIVE_EDIT_SELECTOR).toContain("[role='alertdialog']");
        expect(DIALOG_SELECTOR).toBe("dialog[open], [role='dialog'], [role='alertdialog']");
    });

    it("ignores shortcuts while a dialog is open or the event was handled", () => {
        expect(resolveEditorShortcut({ ...base, key: "Delete", dialogOpen: true })).toBeNull();
        expect(
            resolveEditorShortcut({
                ...base,
                key: "z",
                ctrlKey: true,
                defaultPrevented: true,
            }),
        ).toBeNull();
    });

    it("ignores held-key repeats for cut, duplicate, new page and page switching", () => {
        expect(
            resolveEditorShortcut({ ...base, key: "x", ctrlKey: true, repeat: true }),
        ).toBeNull();
        expect(
            resolveEditorShortcut({ ...base, key: "d", ctrlKey: true, repeat: true }),
        ).toBeNull();
        expect(
            resolveEditorShortcut({
                ...base,
                key: "n",
                ctrlKey: true,
                shiftKey: true,
                repeat: true,
            }),
        ).toBeNull();
        expect(
            resolveEditorShortcut({ ...base, key: "PageUp", ctrlKey: true, repeat: true }),
        ).toBeNull();
        expect(
            resolveEditorShortcut({ ...base, key: "PageDown", ctrlKey: true, repeat: true }),
        ).toBeNull();
        expect(resolveEditorShortcut({ ...base, key: "Delete", repeat: true })).toBe("clear");
    });

    it("ignores unrelated keys and conflicting modifiers", () => {
        expect(resolveEditorShortcut({ ...base, key: "z" })).toBeNull();
        expect(resolveEditorShortcut({ ...base, key: "x" })).toBeNull();
        expect(
            resolveEditorShortcut({ ...base, key: "c", ctrlKey: true, shiftKey: true }),
        ).toBeNull();
        expect(
            resolveEditorShortcut({ ...base, key: "z", ctrlKey: true, altKey: true }),
        ).toBeNull();
        expect(resolveEditorShortcut({ ...base, key: "Delete", shiftKey: true })).toBeNull();
        expect(resolveEditorShortcut({ ...base, key: "Escape", ctrlKey: true })).toBeNull();
        expect(resolveEditorShortcut({ ...base, key: "ArrowUp" })).toBeNull();
    });

    it("shows platform modifiers and native key labels", () => {
        expect(shortcutLabel("undo")).toBe(SHORTCUT_LABELS.undo);
        expect(shortcutLabel("undo")).toBe("Ctrl+Z");
        expect(shortcutLabel("redo", true)).toBe("⇧⌘Z");
        expect(shortcutLabel("duplicate", true)).toBe("⌘D");
        expect(shortcutLabel("cut")).toBe("Ctrl+X");
        expect(shortcutLabel("cut", true)).toBe("⌘X");
        expect(shortcutLabel("clear")).toBe("Delete");
        expect(shortcutLabel("clearSelection")).toBe("Esc");
        expect(shortcutLabel("selectAll", true)).toBe("⌘A");
        expect(shortcutLabel("moveRight", true)).toBe("⌘→");
        expect(shortcutLabel("previousPage")).toBe("Ctrl+PageUp");
        expect(shortcutLabel("newPage", true)).toBe("⇧⌘N");
    });
});
