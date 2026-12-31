// ---------------------------------------------------------------------------
// Pure page-document operations for the board editor.
//
// Every helper returns a fresh PageConfig (or `null` when the action would do
// nothing), so the store can record one undo snapshot per user action and
// tests can check the resulting document without a renderer.
// ---------------------------------------------------------------------------

import {
    BOARD_COLS,
    BOARD_ROWS,
    BOARD_SIZE,
    emptyButtonConfig,
    isValidBoardIndex,
} from "@shared/schema";
import { iconBaseName } from "@shared/icons";
import type { ButtonConfig, PageConfig } from "@shared/types";
import { clonePageConfig } from "./clonePage";

export interface ClipboardCell {
    /** Row offset from the top-left copied key. */
    row: number;
    /** Column offset from the top-left copied key. */
    col: number;
    button: ButtonConfig;
}

export interface KeyClipboard {
    cells: ClipboardCell[];
}

function cloneButton(button: ButtonConfig): ButtonConfig {
    return JSON.parse(JSON.stringify(button)) as ButtonConfig;
}

function indexOfKey(key: string): number | null {
    if (!isValidBoardIndex(key)) {
        return null;
    }
    return Number(key);
}

/** A key is occupied when it holds any content; an empty shell is not. */
export function isKeyOccupied(page: PageConfig, key: string | number): boolean {
    const text = typeof key === "number" ? String(key) : key;
    if (!isValidBoardIndex(text)) {
        return false;
    }
    const button = page.buttons[text];
    if (button === undefined) {
        return false;
    }
    return (
        (button.label !== undefined && button.label !== "") ||
        (button.imageName !== undefined && button.imageName !== "") ||
        (button.backgroundColor !== undefined && button.backgroundColor !== "") ||
        button.click.length > 0
    );
}

/** Copy the occupied keys in the selection, normalised to their top-left cell. */
export function copyKeys(page: PageConfig, keys: readonly string[]): KeyClipboard | null {
    const entries: Array<{ row: number; col: number; button: ButtonConfig }> = [];
    const seen = new Set<string>();
    for (const key of keys) {
        if (!isKeyOccupied(page, key) || seen.has(key)) {
            continue;
        }
        seen.add(key);
        const index = Number(key);
        entries.push({
            row: Math.floor(index / BOARD_COLS),
            col: index % BOARD_COLS,
            button: cloneButton(page.buttons[key]!),
        });
    }
    if (entries.length === 0) {
        return null;
    }
    const minRow = Math.min(...entries.map((entry) => entry.row));
    const minCol = Math.min(...entries.map((entry) => entry.col));
    return {
        cells: entries.map((entry) => ({
            row: entry.row - minRow,
            col: entry.col - minCol,
            button: cloneButton(entry.button),
        })),
    };
}

export interface PasteTarget {
    key: string;
    button: ButtonConfig;
}

/** Resolve the clipboard cells to board keys at an anchor, skipping off-board cells. */
export function pasteTargets(clipboard: KeyClipboard, anchorKey: string): PasteTarget[] {
    const anchor = indexOfKey(anchorKey);
    if (anchor === null || clipboard.cells.length === 0) {
        return [];
    }
    const anchorRow = Math.floor(anchor / BOARD_COLS);
    const anchorCol = anchor % BOARD_COLS;
    const targets: PasteTarget[] = [];
    for (const cell of clipboard.cells) {
        const row = anchorRow + cell.row;
        const col = anchorCol + cell.col;
        if (row < 0 || row >= BOARD_ROWS || col < 0 || col >= BOARD_COLS) {
            continue;
        }
        targets.push({
            key: String(row * BOARD_COLS + col),
            button: cloneButton(cell.button),
        });
    }
    return targets;
}

export interface PasteOptions {
    /** Allow replacing occupied target keys; defaults to refusing. */
    overwrite?: boolean;
}

/**
 * Paste the clipboard at the anchor key, preserving relative positions.
 * Cells that fall outside the board are skipped. An occupied target refuses
 * the paste unless `overwrite` is explicit, so a paste never discards content
 * silently; the whole paste is one undoable change.
 */
export function pasteKeys(
    page: PageConfig,
    clipboard: KeyClipboard,
    anchorKey: string,
    options: PasteOptions = {},
): PageConfig | null {
    const targets = pasteTargets(clipboard, anchorKey);
    if (targets.length === 0) {
        return null;
    }
    if (options.overwrite !== true && targets.some((target) => isKeyOccupied(page, target.key))) {
        return null;
    }
    const next = clonePageConfig(page);
    for (const target of targets) {
        next.buttons[target.key] = cloneButton(target.button);
    }
    return next;
}

export interface DuplicateResult {
    page: PageConfig;
    /** Keys that received a copy. */
    placed: string[];
    /** Source keys that had no free key left to copy into. */
    skipped: string[];
}

/**
 * Duplicate the occupied selection into free keys. Each copy takes the next
 * free key after its source (wrapping around the board); sources are never
 * overwritten. When fewer free keys than sources exist, `skipped` names the
 * sources without a copy so the UI can tell the user.
 */
export function duplicateKeys(page: PageConfig, keys: readonly string[]): DuplicateResult | null {
    const sources = [...new Set(keys)]
        .filter((key) => isKeyOccupied(page, key))
        .sort((a, b) => Number(a) - Number(b));
    if (sources.length === 0) {
        return null;
    }
    const next = clonePageConfig(page);
    const placed: string[] = [];
    const skipped: string[] = [];
    for (const source of sources) {
        const start = Number(source);
        let target: number | null = null;
        for (let step = 1; step < BOARD_SIZE; step++) {
            const candidate = (start + step) % BOARD_SIZE;
            if (!isKeyOccupied(next, String(candidate))) {
                target = candidate;
                break;
            }
        }
        if (target === null) {
            skipped.push(source);
            continue;
        }
        const targetKey = String(target);
        next.buttons[targetKey] = cloneButton(page.buttons[source]!);
        placed.push(targetKey);
    }
    if (placed.length === 0) {
        return null;
    }
    return { page: next, placed, skipped };
}

export interface MoveKeyOptions {
    /** Swap with an occupied target instead of refusing the drop. */
    swap?: boolean;
}

/**
 * Move one key to another position. An occupied target is swapped only when
 * `swap` is explicit; otherwise the move is refused so a drop can never
 * silently discard content.
 */
export function moveKey(
    page: PageConfig,
    from: string,
    to: string,
    options: MoveKeyOptions = {},
): PageConfig | null {
    if (!isValidBoardIndex(from) || !isValidBoardIndex(to) || from === to) {
        return null;
    }
    if (!isKeyOccupied(page, from)) {
        return null;
    }
    const targetOccupied = isKeyOccupied(page, to);
    if (targetOccupied && options.swap !== true) {
        return null;
    }
    const next = clonePageConfig(page);
    const source = cloneButton(page.buttons[from]!);
    if (options.swap === true && page.buttons[to] !== undefined) {
        next.buttons[from] = cloneButton(page.buttons[to]);
        next.buttons[to] = source;
        return next;
    }
    delete next.buttons[from];
    delete next.buttons[to];
    next.buttons[to] = source;
    return next;
}

/** Put an icon on one key (empty name clears it). */
export function assignIconToKey(
    page: PageConfig,
    key: string,
    imageName: string,
): PageConfig | null {
    if (!isValidBoardIndex(key)) {
        return null;
    }
    const base = iconBaseName(imageName);
    const existing = page.buttons[key];
    if ((existing?.imageName ?? "") === base) {
        return null;
    }
    const next = clonePageConfig(page);
    const button = next.buttons[key] ?? emptyButtonConfig();
    if (base === "") {
        delete button.imageName;
    } else {
        button.imageName = base;
    }
    next.buttons[key] = button;
    return next;
}

/** Remove keys from a page (empty shell entries included). */
export function clearKeys(page: PageConfig, keys: readonly string[]): PageConfig | null {
    const next = clonePageConfig(page);
    let changed = false;
    for (const key of new Set(keys)) {
        if (next.buttons[key] !== undefined) {
            delete next.buttons[key];
            changed = true;
        }
    }
    return changed ? next : null;
}

export interface CutResult {
    clipboard: KeyClipboard;
    page: PageConfig;
}

/**
 * Copy the occupied selection and clear those keys in one step. Returns the
 * clipboard and the page without the cut keys, or `null` without occupied keys.
 */
export function cutKeys(page: PageConfig, keys: readonly string[]): CutResult | null {
    const clipboard = copyKeys(page, keys);
    if (clipboard === null) {
        return null;
    }
    const cut = [...new Set(keys)].filter((key) => isKeyOccupied(page, key));
    const next = clearKeys(page, cut);
    if (next === null) {
        return null;
    }
    return { clipboard, page: next };
}

export type MoveDirection = "up" | "down" | "left" | "right";

interface CellDelta {
    row: number;
    col: number;
}

function directionDelta(direction: MoveDirection): CellDelta {
    switch (direction) {
        case "up":
            return { row: -1, col: 0 };
        case "down":
            return { row: 1, col: 0 };
        case "left":
            return { row: 0, col: -1 };
        case "right":
            return { row: 0, col: 1 };
    }
}

/** Target key one cell in a direction, or `null` off the board. */
export function moveKeyTarget(key: string, direction: MoveDirection): string | null {
    if (!isValidBoardIndex(key)) {
        return null;
    }
    const index = Number(key);
    const delta = directionDelta(direction);
    const row = Math.floor(index / BOARD_COLS) + delta.row;
    const col = (index % BOARD_COLS) + delta.col;
    if (row < 0 || row >= BOARD_ROWS || col < 0 || col >= BOARD_COLS) {
        return null;
    }
    return String(row * BOARD_COLS + col);
}

/**
 * Move every occupied selected key one cell in `direction`, keeping their
 * relative layout. The move is refused unless every target is on the board
 * and either free or part of the moved selection; there is no swap.
 */
export function moveKeys(
    page: PageConfig,
    keys: readonly string[],
    direction: MoveDirection,
): PageConfig | null {
    const sources = [...new Set(keys)].filter(
        (key) => isValidBoardIndex(key) && isKeyOccupied(page, key),
    );
    if (sources.length === 0) {
        return null;
    }
    const moves: Array<{ from: string; to: string }> = [];
    for (const from of sources) {
        const to = moveKeyTarget(from, direction);
        if (to === null) {
            return null;
        }
        moves.push({ from, to });
    }
    const sourceSet = new Set(sources);
    for (const move of moves) {
        if (isKeyOccupied(page, move.to) && !sourceSet.has(move.to)) {
            return null;
        }
    }
    const next = clonePageConfig(page);
    for (const move of moves) {
        delete next.buttons[move.from];
        delete next.buttons[move.to];
    }
    for (const move of moves) {
        next.buttons[move.to] = cloneButton(page.buttons[move.from]!);
    }
    return next;
}
