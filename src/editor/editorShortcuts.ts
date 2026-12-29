// ---------------------------------------------------------------------------
// Editor keyboard shortcuts. Inputs, textareas, selects, contenteditable
// fields and dialogs keep their native editing shortcuts.
// ---------------------------------------------------------------------------

export type EditorShortcut = "undo" | "redo" | "copy" | "paste" | "duplicate";

export interface ShortcutTarget {
    closest?: (selector: string) => unknown;
}

export interface ShortcutInput {
    key: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
    target?: ShortcutTarget | null;
}

export const NATIVE_EDIT_SELECTOR =
    "input, textarea, select, [contenteditable='true'], [contenteditable=''], [role='dialog'], [role='alertdialog']";

/** True when a field or dialog owns the keyboard event. */
export function isNativeEditingTarget(target: ShortcutTarget | null | undefined): boolean {
    if (target === null || target === undefined || typeof target.closest !== "function") {
        return false;
    }
    return target.closest(NATIVE_EDIT_SELECTOR) != null;
}

/** Resolve a keyboard event to an editor action, or `null` when it is not ours. */
export function resolveEditorShortcut(input: ShortcutInput): EditorShortcut | null {
    if (!(input.ctrlKey === true || input.metaKey === true) || input.altKey === true) {
        return null;
    }
    if (isNativeEditingTarget(input.target)) {
        return null;
    }
    const key = input.key.toLowerCase();
    const shift = input.shiftKey === true;
    if (key === "z") {
        return shift ? "redo" : "undo";
    }
    if (key === "y" && !shift) {
        return "redo";
    }
    if (shift) {
        return null;
    }
    if (key === "c") {
        return "copy";
    }
    if (key === "v") {
        return "paste";
    }
    if (key === "d") {
        return "duplicate";
    }
    return null;
}

export const SHORTCUT_LABELS: Record<EditorShortcut, string> = {
    undo: "Ctrl+Z",
    redo: "Ctrl+Shift+Z",
    copy: "Ctrl+C",
    paste: "Ctrl+V",
    duplicate: "Ctrl+D",
};

/** Toolbar label with the platform modifier shown. */
export function shortcutLabel(shortcut: EditorShortcut, isMac = false): string {
    if (!isMac) {
        return SHORTCUT_LABELS[shortcut];
    }
    return SHORTCUT_LABELS[shortcut].replace("Ctrl+Shift+", "⇧⌘").replace("Ctrl+", "⌘");
}
