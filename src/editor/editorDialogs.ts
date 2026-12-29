// ---------------------------------------------------------------------------
// Pure copy/models for the editor's confirmation dialogs and the move-key
// dialog. The views keep focus, dialog and selection interaction only.
// ---------------------------------------------------------------------------

import { BOARD_SIZE } from "@shared/schema";

export interface ConfirmCopy {
    title: string;
    message: string;
    confirmLabel: string;
    cancelLabel: string;
}

export function iconReplaceConfirm(input: {
    keyIndex: string | number;
    imageName: string;
}): ConfirmCopy {
    const number = Number(input.keyIndex) + 1;
    return {
        title: `Change the icon on Key ${number}?`,
        message: `Key ${number} already has content. Replace its icon with “${input.imageName}” and keep the label, colour and actions?`,
        confirmLabel: "Replace icon",
        cancelLabel: "Cancel",
    };
}

export function swapKeysConfirm(input: { keyIndex: string | number }): ConfirmCopy {
    const number = Number(input.keyIndex) + 1;
    return {
        title: "Swap keys?",
        message: `Key ${number} already has content. Swap the two keys, or cancel to keep both as they are.`,
        confirmLabel: "Swap",
        cancelLabel: "Cancel",
    };
}

export function pasteOverwriteConfirm(input: { conflicts: readonly string[] }): ConfirmCopy {
    const names = input.conflicts.map((key) => `Key ${Number(key) + 1}`).join(", ");
    return {
        title: "Replace keys with pasted content?",
        message: `Pasting will replace the content on ${names}.`,
        confirmLabel: "Replace",
        cancelLabel: "Cancel",
    };
}

export interface MoveKeyBoardCell {
    index: number;
    key: string;
    occupied: boolean;
}

export interface MoveKeyOption {
    value: string;
    label: string;
}

export interface MoveKeyDialogView {
    title: string;
    description: string;
    targetLabel: string;
    options: readonly MoveKeyOption[];
    note: string | null;
    swap: boolean;
    confirmLabel: string;
    cancelLabel: string;
}

function occupiedKeys(board: readonly MoveKeyBoardCell[]): Set<string> {
    return new Set(board.filter((cell) => cell.occupied).map((cell) => cell.key));
}

export function moveKeyOptions(from: string, board: readonly MoveKeyBoardCell[]): MoveKeyOption[] {
    const occupied = occupiedKeys(board);
    const options: MoveKeyOption[] = [];
    for (let index = 0; index < BOARD_SIZE; index++) {
        const key = String(index);
        if (key === from) {
            continue;
        }
        options.push({
            value: key,
            label: `Key ${index + 1} ${occupied.has(key) ? "(has content)" : "(empty)"}`,
        });
    }
    return options;
}

export function defaultMoveTarget(from: string, board: readonly MoveKeyBoardCell[]): string {
    const options = moveKeyOptions(from, board);
    const occupied = occupiedKeys(board);
    const firstFree = options.find((option) => !occupied.has(option.value));
    return firstFree?.value ?? options[0]?.value ?? "";
}

export function moveKeyDialogView(input: {
    from: string;
    board: readonly MoveKeyBoardCell[];
    target: string;
}): MoveKeyDialogView {
    const occupied = occupiedKeys(input.board);
    const options = moveKeyOptions(input.from, input.board);
    let note: string | null = null;
    let swap = false;
    let confirmLabel = "Move key";
    if (input.target !== "") {
        const number = Number(input.target) + 1;
        if (occupied.has(input.target)) {
            note = `Key ${number} already has content. Confirming swaps the two keys.`;
            swap = true;
            confirmLabel = "Swap keys";
        } else {
            note = `Key ${number} is free. Confirming moves the key there.`;
        }
    }
    return {
        title: `Move key ${Number(input.from) + 1}`,
        description:
            "Choose where this key goes. Moving onto a key with content swaps them, so nothing is overwritten silently.",
        targetLabel: "Target key",
        options,
        note,
        swap,
        confirmLabel,
        cancelLabel: "Cancel",
    };
}
