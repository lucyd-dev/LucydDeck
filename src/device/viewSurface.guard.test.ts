import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

function filesUnder(directory: string): string[] {
    const absolute = path.join(ROOT, directory);
    const entries = readdirSync(absolute, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
        const relative = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            files.push(...filesUnder(relative));
        } else if (
            (entry.name.endsWith(".ts") || entry.name.endsWith(".vue")) &&
            !entry.name.endsWith(".test.ts")
        ) {
            files.push(relative);
        }
    }
    return files;
}

function matches(pattern: RegExp, files: readonly string[]): string[] {
    const found: string[] = [];
    for (const file of files) {
        const lines = readFileSync(path.join(ROOT, file), "utf8").split("\n");
        lines.forEach((line, index) => {
            if (pattern.test(line)) {
                found.push(`${file}:${index + 1}: ${line.trim()}`);
            }
        });
    }
    return found;
}

function source(file: string): string {
    return readFileSync(path.join(ROOT, file), "utf8");
}

describe("view surface guards", () => {
    const viewFiles = [...filesUnder("src/views"), ...filesUnder("src/components")];

    it("keeps IPC clients and reference scans out of views/components", () => {
        expect(matches(/@\/ipc\/client/, viewFiles)).toEqual([]);
        expect(matches(/\bscanReferences\b|\breferenceNotes\b/, viewFiles)).toEqual([]);
    });

    it("keeps DeviceView free of inventory constants, plan grouping and delete dialogs", () => {
        const deviceView = source("src/views/DeviceView.vue");
        expect(deviceView).not.toMatch(/STATE_LABEL|STATE_TONE|plannedRemovalNames/);
        expect(deviceView).not.toMatch(/reviewNames\(/);
        expect(deviceView).not.toMatch(/confirm\.ask/);
        expect(deviceView).not.toMatch(/from "@shared\/pages"/);
    });

    it("keeps DeckSidebar free of page preview loading", () => {
        const sidebar = source("src/views/DeckSidebar.vue");
        expect(sidebar).not.toMatch(/storageClient|loadPage|previews\b/);
        expect(sidebar).toMatch(/profile\.editor\.thumbnails/);
    });

    it("keeps the quit-guard copy in the shared firmware projection", () => {
        const main = source("electron/main.ts");
        expect(main).toMatch(/quitDuringFlashDialog/);
        expect(main).not.toMatch(/Firmware flash in progress|Keep flashing|Quit anyway/);
        expect(main).not.toMatch(/A firmware flash is running right now/);
    });
});
