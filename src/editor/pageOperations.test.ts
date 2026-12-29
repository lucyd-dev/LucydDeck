import { describe, expect, it } from "vitest";
import type { PageConfig } from "@shared/types";
import {
    assignIconToKey,
    copyKeys,
    duplicateKeys,
    isKeyOccupied,
    moveKey,
    pasteKeys,
    pasteTargets,
} from "./pageOperations";

function key(overrides: Partial<NonNullable<PageConfig["buttons"][string]>> = {}) {
    return { click: [], ...overrides };
}

describe("page operations", () => {
    it("treats a key with any content as occupied", () => {
        const page: PageConfig = {
            buttons: {
                "0": key({ label: "Home" }),
                "1": key({ imageName: "logo" }),
                "2": key({ backgroundColor: "#112233" }),
                "3": key({ click: ["PAGE:1"] }),
                "4": key(),
            },
        };
        expect(isKeyOccupied(page, "0")).toBe(true);
        expect(isKeyOccupied(page, "1")).toBe(true);
        expect(isKeyOccupied(page, "2")).toBe(true);
        expect(isKeyOccupied(page, "3")).toBe(true);
        expect(isKeyOccupied(page, "4")).toBe(false);
        expect(isKeyOccupied(page, "5")).toBe(false);
        expect(isKeyOccupied(page, "99")).toBe(false);
    });

    it("moves a full key into a free key without touching the source", () => {
        const source = key({
            label: "Greet",
            imageName: "hello",
            backgroundColor: "#123456",
            click: ["CMD:hello:greet"],
        });
        const page: PageConfig = { buttons: { "0": source } };
        const next = moveKey(page, "0", "7")!;

        expect(next.buttons["0"]).toBeUndefined();
        expect(next.buttons["7"]).toEqual(source);
        expect(page.buttons["0"]).toEqual(source);
    });

    it("refuses to overwrite an occupied target unless swap is explicit", () => {
        const page: PageConfig = {
            buttons: { "0": key({ label: "A", click: ["PAGE:1"] }), "1": key({ label: "B" }) },
        };

        expect(moveKey(page, "0", "1")).toBeNull();
        expect(moveKey(page, "0", "1", { swap: false })).toBeNull();

        const swapped = moveKey(page, "0", "1", { swap: true })!;
        expect(swapped.buttons["0"]?.label).toBe("B");
        expect(swapped.buttons["1"]?.label).toBe("A");
        expect(swapped.buttons["1"]?.click).toEqual(["PAGE:1"]);
        expect(page.buttons["0"]?.label).toBe("A");
    });

    it("refuses to move an empty key or onto itself", () => {
        const page: PageConfig = { buttons: { "0": key({ label: "A" }) } };
        expect(moveKey(page, "1", "2")).toBeNull();
        expect(moveKey(page, "0", "0")).toBeNull();
        expect(moveKey(page, "0", "15")).toBeNull();
    });

    it("copies occupied keys with their relative layout", () => {
        const page: PageConfig = {
            buttons: {
                "1": key({ label: "B" }),
                "6": key({ label: "G", click: ["PAGE:2"] }),
            },
        };
        const clipboard = copyKeys(page, ["1", "6", "0"])!;
        expect(clipboard.cells).toEqual([
            { row: 0, col: 0, button: key({ label: "B" }) },
            { row: 1, col: 0, button: key({ label: "G", click: ["PAGE:2"] }) },
        ]);
    });

    it("pastes at the anchor and skips cells outside the board", () => {
        const page: PageConfig = {
            buttons: {
                "1": key({ label: "B" }),
                "6": key({ label: "G" }),
            },
        };
        const clipboard = copyKeys(page, ["1", "6"])!;

        const pasted = pasteKeys(page, clipboard, "8")!;
        expect(pasted.buttons["8"]?.label).toBe("B");
        expect(pasted.buttons["13"]?.label).toBe("G");

        const clipped = pasteKeys(page, clipboard, "13")!;
        expect(clipped.buttons["13"]?.label).toBe("B");
        expect(Object.keys(clipped.buttons).sort()).toEqual(["1", "13", "6"]);
    });

    it("refuses to overwrite occupied keys on paste unless overwrite is explicit", () => {
        const page: PageConfig = {
            buttons: {
                "0": key({ label: "Source" }),
                "1": key({ label: "Target" }),
            },
        };
        const clipboard = copyKeys(page, ["0"])!;
        expect(pasteTargets(clipboard, "1").map((target) => target.key)).toEqual(["1"]);

        expect(pasteKeys(page, clipboard, "1")).toBeNull();
        expect(page.buttons["1"]?.label).toBe("Target");

        const replaced = pasteKeys(page, clipboard, "1", { overwrite: true })!;
        expect(replaced.buttons["1"]?.label).toBe("Source");
        expect(replaced.buttons["0"]?.label).toBe("Source");
    });

    it("duplicates into the next free keys and reports the placed keys", () => {
        const page: PageConfig = {
            buttons: {
                "0": key({ label: "A" }),
                "1": key({ label: "B" }),
                "2": key({ label: "C" }),
            },
        };
        const result = duplicateKeys(page, ["0", "1"])!;
        expect(result.placed).toEqual(["3", "4"]);
        expect(result.skipped).toEqual([]);
        expect(result.page.buttons["3"]?.label).toBe("A");
        expect(result.page.buttons["4"]?.label).toBe("B");
        expect(result.page.buttons["0"]?.label).toBe("A");
    });

    it("reports sources skipped when fewer free keys than copies exist", () => {
        const buttons: PageConfig["buttons"] = {};
        for (let index = 0; index < 13; index++) {
            buttons[String(index)] = key({ label: `K${index}` });
        }
        const result = duplicateKeys({ buttons }, ["0", "1", "2"])!;
        expect(result.placed).toEqual(["13", "14"]);
        expect(result.skipped).toEqual(["2"]);
        expect(result.page.buttons["13"]?.label).toBe("K0");
        expect(result.page.buttons["14"]?.label).toBe("K1");
        expect(result.page.buttons["2"]?.label).toBe("K2");
    });

    it("returns null when there is no free key to duplicate into", () => {
        const buttons: PageConfig["buttons"] = {};
        for (let index = 0; index < 15; index++) {
            buttons[String(index)] = key({ label: `K${index}` });
        }
        expect(duplicateKeys({ buttons }, ["0"])).toBeNull();
    });

    it("assigns and clears an icon on one key", () => {
        const page: PageConfig = { buttons: { "0": key({ label: "Home" }) } };
        const withIcon = assignIconToKey(page, "0", "logo.png")!;
        expect(withIcon.buttons["0"]).toEqual(key({ label: "Home", imageName: "logo" }));
        expect(assignIconToKey(withIcon, "0", "logo")).toBeNull();

        const cleared = assignIconToKey(withIcon, "0", "")!;
        expect(cleared.buttons["0"]?.imageName).toBeUndefined();
    });
});
