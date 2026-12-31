import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createPinia, setActivePinia } from "pinia";
import { useProfileStore } from "./profileStore";

const ROOT = process.cwd();

function filesUnder(directory: string): string[] {
    const absolute = path.join(ROOT, directory);
    const entries = readdirSync(absolute, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
        const relative = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            files.push(...filesUnder(relative));
        } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".vue")) {
            files.push(relative);
        }
    }
    return files;
}

function violations(pattern: RegExp, files: readonly string[]): string[] {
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

describe("profile surface guard", () => {
    const sourceFiles = [...filesUnder("src/views"), ...filesUnder("src/components")];
    const testFiles = [
        ...filesUnder("src/views"),
        ...filesUnder("src/components"),
        ...filesUnder("src/stores"),
        "src/router.test.ts",
        "src/navigation.test.ts",
    ].filter((file) => file.endsWith(".test.ts"));

    it("keeps views free of raw page/store mutations", () => {
        expect(
            violations(/profile\.(currentPage|selectedKeys|profiles|pages)\b/, sourceFiles),
        ).toEqual([]);
        expect(
            violations(/profile\.(session|editor)\.[A-Za-z0-9_.]+\s*=[^=]/, sourceFiles),
        ).toEqual([]);
        expect(violations(/\.buttons\[[^\]]+\](?:\.[A-Za-z0-9_]+)?\s*=[^=]/, sourceFiles)).toEqual(
            [],
        );
        expect(violations(/storageClient/, ["src/views/DeckSidebar.vue"])).toEqual([]);
    });

    it("documents the complete intent list", () => {
        setActivePinia(createPinia());
        const store = useProfileStore();
        expect(Object.keys(store.intents).sort()).toEqual(
            [
                "addKeyToSelection",
                "addStep",
                "applyPageDeleted",
                "applyProfileDeleted",
                "assignIcon",
                "beginPageNameEdit",
                "cancelPageNameEdit",
                "checkExternalChanges",
                "clearKeys",
                "clearSelection",
                "copySelection",
                "createPage",
                "createProfile",
                "cutSelection",
                "duplicatePage",
                "duplicateSelection",
                "endPageNameEdit",
                "exportProfile",
                "flushPending",
                "importProfile",
                "init",
                "keepLocalPage",
                "moveKey",
                "moveSelection",
                "moveStep",
                "pasteSelection",
                "redo",
                "reloadExternalPage",
                "removeStep",
                "renameProfile",
                "saveNow",
                "selectAllKeys",
                "selectKey",
                "selectPage",
                "selectProfile",
                "setBackgroundColor",
                "setDefaultProfile",
                "setImageName",
                "setLabel",
                "setPageName",
                "settleProfileWrites",
                "undo",
                "updateStep",
            ].sort(),
        );
    });

    it("keeps tests free of raw page-button/store-ref writes", () => {
        const allowed = testFiles.filter((file) => !file.endsWith("profileStore.guard.test.ts"));
        expect(violations(/\.buttons\[[^\]]+\](?:\.[A-Za-z0-9_]+)?\s*=[^=]/, allowed)).toEqual([]);
        expect(violations(/\.currentPage(?:\.buttons\b|\s*=)/, allowed)).toEqual([]);
        expect(violations(/profile\.(session|editor)\.[A-Za-z0-9_.]+\s*=[^=]/, allowed)).toEqual(
            [],
        );
    });
});
