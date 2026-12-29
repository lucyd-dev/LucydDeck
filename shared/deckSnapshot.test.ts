import { describe, expect, it } from "vitest";
import type { DeviceImageEntry, DeviceProfileEntry } from "./protocol";
import { normalizeDeckInventory } from "./deckSnapshot";

function profile(
    name: string,
    pages: Array<{ id?: string | number; filename?: string; hash?: unknown }> = [],
): DeviceProfileEntry {
    return {
        name,
        pages: pages.map((page) => {
            const entry = {
                filename: page.filename ?? `${page.id ?? 0}.json`,
                hash: page.hash as never,
            };
            return page.id === undefined
                ? (entry as unknown as DeviceProfileEntry["pages"][number])
                : ({ id: page.id, ...entry } as DeviceProfileEntry["pages"][number]);
        }),
    };
}

describe("normalizeDeckInventory", () => {
    it("normalizes valid profiles, pages and icons without rewriting names", () => {
        const result = normalizeDeckInventory(
            [
                profile("v1.2", [
                    { id: 0, hash: 11 },
                    { id: "1", hash: "12" as never },
                ]),
                profile("Gaming Room", [{ filename: "7.json", hash: null }]),
            ],
            [
                { filename: "github.png", hash: 21 },
                { filename: "v1.2.png", hash: null },
            ],
        );

        expect(result.warnings).toEqual([]);
        expect(result.inventory).toEqual({
            profiles: [
                {
                    name: "v1.2",
                    pages: [
                        { id: "0", hash: 11 },
                        { id: "1", hash: null },
                    ],
                },
                { name: "Gaming Room", pages: [{ id: "7", hash: null }] },
            ],
            icons: [
                { name: "github", hash: 21 },
                { name: "v1.2", hash: null },
            ],
        });
    });

    it("discards an invalid profile without touching the valid ones", () => {
        const result = normalizeDeckInventory(
            [profile("../escape"), profile("main", [{ id: 0, hash: 1 }])],
            [],
        );

        expect(result.inventory.profiles).toEqual([
            { name: "main", pages: [{ id: "0", hash: 1 }] },
        ]);
        expect(result.warnings).toHaveLength(1);
        expect(result.warnings[0]).toMatchObject({ kind: "profile" });
    });

    it("discards an invalid page but keeps its profile and sibling pages", () => {
        const result = normalizeDeckInventory(
            [
                profile("main", [
                    { id: 0, hash: 1 },
                    { id: 999, hash: 2 },
                    { id: "not-a-page", hash: 3 },
                    { filename: "notes.txt", hash: 4 } as never,
                    { id: 1, hash: 5 },
                ]),
            ],
            [],
        );

        expect(result.inventory.profiles).toEqual([
            {
                name: "main",
                pages: [
                    { id: "0", hash: 1 },
                    { id: "1", hash: 5 },
                ],
            },
        ]);
        expect(result.warnings).toHaveLength(3);
        expect(result.warnings.every((warning) => warning.kind === "page")).toBe(true);
    });

    it("discards an invalid icon but keeps the valid icons", () => {
        const images: DeviceImageEntry[] = [
            { filename: "", hash: 1 },
            { filename: "../bad.png", hash: 2 },
            { filename: " spaced.png", hash: 4 },
            { filename: "space .png", hash: 5 },
            { filename: "good.png", hash: 3 },
        ];

        const result = normalizeDeckInventory([], images);

        expect(result.inventory.icons).toEqual([{ name: "good", hash: 3 }]);
        expect(result.warnings).toHaveLength(4);
        expect(result.warnings.every((warning) => warning.kind === "icon")).toBe(true);
    });
});
