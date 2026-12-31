// ---------------------------------------------------------------------------
// Editor keyboard shortcuts. Inputs, textareas, selects, contenteditable
// fields, open dialogs and menu/listbox/combobox roles keep their native keys.
// ---------------------------------------------------------------------------

export type EditorShortcut =
    | "undo"
    | "redo"
    | "copy"
    | "cut"
    | "paste"
    | "duplicate"
    | "clear"
    | "clearSelection"
    | "selectAll"
    | "moveUp"
    | "moveDown"
    | "moveLeft"
    | "moveRight"
    | "previousPage"
    | "nextPage"
    | "newPage";

export interface ShortcutTarget {
    closest?: (selector: string) => unknown;
}

export interface ShortcutInput {
    key: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
    /** A held key repeating its keydown event. */
    repeat?: boolean;
    /** The event was already handled by a child element. */
    defaultPrevented?: boolean;
    /** A modal dialog is open anywhere in the document. */
    dialogOpen?: boolean;
    target?: ShortcutTarget | null;
}

/** Modal dialogs that block board shortcuts globally, whatever the target. */
export const DIALOG_SELECTOR = "dialog[open], [role='dialog'], [role='alertdialog']";

export const NATIVE_EDIT_SELECTOR = [
    "input",
    "textarea",
    "select",
    "[contenteditable='true']",
    "[contenteditable='']",
    DIALOG_SELECTOR,
    "[role='menu']",
    "[role='menubar']",
    "[role='listbox']",
    "[role='combobox']",
].join(", ");

/** True when a field, dialog or menu/listbox/combobox owns the keyboard event. */
export function isNativeEditingTarget(target: ShortcutTarget | null | undefined): boolean {
    if (target === null || target === undefined || typeof target.closest !== "function") {
        return false;
    }
    return target.closest(NATIVE_EDIT_SELECTOR) != null;
}

/** Actions whose held-key repeat is ignored (one action per press). */
const IGNORE_REPEAT: ReadonlySet<EditorShortcut> = new Set([
    "cut",
    "duplicate",
    "previousPage",
    "nextPage",
    "newPage",
]);

/** Resolve a keyboard event to an editor action, or `null` when it is not ours. */
export function resolveEditorShortcut(input: ShortcutInput): EditorShortcut | null {
    if (input.defaultPrevented === true || input.dialogOpen === true) {
        return null;
    }
    if (isNativeEditingTarget(input.target)) {
        return null;
    }
    if (input.altKey === true) {
        return null;
    }
    const modifier = input.ctrlKey === true || input.metaKey === true;
    const shift = input.shiftKey === true;
    const key = input.key;
    let action: EditorShortcut;

    if (!modifier) {
        if (shift) {
            return null;
        }
        if (key === "Delete" || key === "Backspace") {
            action = "clear";
        } else if (key === "Escape") {
            action = "clearSelection";
        } else {
            return null;
        }
    } else {
        const lower = key.toLowerCase();
        if (shift) {
            if (lower === "z") {
                action = "redo";
            } else if (lower === "n") {
                action = "newPage";
            } else {
                return null;
            }
        } else {
            switch (lower) {
                case "z":
                    action = "undo";
                    break;
                case "y":
                    action = "redo";
                    break;
                case "c":
                    action = "copy";
                    break;
                case "x":
                    action = "cut";
                    break;
                case "v":
                    action = "paste";
                    break;
                case "d":
                    action = "duplicate";
                    break;
                case "a":
                    action = "selectAll";
                    break;
                case "arrowup":
                    action = "moveUp";
                    break;
                case "arrowdown":
                    action = "moveDown";
                    break;
                case "arrowleft":
                    action = "moveLeft";
                    break;
                case "arrowright":
                    action = "moveRight";
                    break;
                case "pageup":
                    action = "previousPage";
                    break;
                case "pagedown":
                    action = "nextPage";
                    break;
                default:
                    return null;
            }
        }
    }
    if (input.repeat === true && IGNORE_REPEAT.has(action)) {
        return null;
    }
    return action;
}

export const SHORTCUT_LABELS: Record<EditorShortcut, string> = {
    undo: "Ctrl+Z",
    redo: "Ctrl+Shift+Z",
    copy: "Ctrl+C",
    cut: "Ctrl+X",
    paste: "Ctrl+V",
    duplicate: "Ctrl+D",
    clear: "Delete",
    clearSelection: "Esc",
    selectAll: "Ctrl+A",
    moveUp: "Ctrl+↑",
    moveDown: "Ctrl+↓",
    moveLeft: "Ctrl+←",
    moveRight: "Ctrl+→",
    previousPage: "Ctrl+PageUp",
    nextPage: "Ctrl+PageDown",
    newPage: "Ctrl+Shift+N",
};

/** Toolbar/tooltip label with the platform modifier shown. */
export function shortcutLabel(shortcut: EditorShortcut, isMac = false): string {
    if (!isMac) {
        return SHORTCUT_LABELS[shortcut];
    }
    return SHORTCUT_LABELS[shortcut].replace("Ctrl+Shift+", "⇧⌘").replace("Ctrl+", "⌘");
}
