// Keyboard navigation for the 3x5 board grid.

import { BOARD_COLS, BOARD_ROWS, BOARD_SIZE } from "@shared/schema";

export type BoardDirection = "left" | "right" | "up" | "down";

/** Map an arrow key to a grid direction, or `null` for any other key. */
export function directionFromKey(key: string): BoardDirection | null {
    switch (key) {
        case "ArrowLeft":
            return "left";
        case "ArrowRight":
            return "right";
        case "ArrowUp":
            return "up";
        case "ArrowDown":
            return "down";
        default:
            return null;
    }
}

/** Move one cell in a direction, clamped at the board edges. */
export function moveBoardIndex(index: number, direction: BoardDirection): number {
    if (!Number.isInteger(index) || index < 0 || index >= BOARD_SIZE) {
        return index;
    }
    const row = Math.floor(index / BOARD_COLS);
    const col = index % BOARD_COLS;
    switch (direction) {
        case "left":
            return row * BOARD_COLS + Math.max(0, col - 1);
        case "right":
            return row * BOARD_COLS + Math.min(BOARD_COLS - 1, col + 1);
        case "up":
            return Math.max(0, row - 1) * BOARD_COLS + col;
        case "down":
            return Math.min(BOARD_ROWS - 1, row + 1) * BOARD_COLS + col;
    }
}

/** Parse a board index carried in drag data. */
export function parseBoardIndex(value: string): number | null {
    if (!/^(0|[1-9]|1[0-4])$/.test(value)) {
        return null;
    }
    const index = Number(value);
    return index >= 0 && index < BOARD_SIZE ? index : null;
}
