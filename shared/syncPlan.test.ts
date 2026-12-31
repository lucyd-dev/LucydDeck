import { describe, expect, it } from "vitest";
import { createPageArtifact } from "./artifact";
import type { LibraryScan } from "./deckSnapshot";
import type { DeckInventory } from "./inventory";
import { SyncPlanError, SyncPlanErrorCodes, planSync, type SyncPolicy } from "./syncPlan";

function library(
    profiles: Record<string, Record<string, number | undefined>>,
    icons: Record<string, number | null> = {},
    extra: Partial<LibraryScan> = {},
): LibraryScan {
    return {
        inventory: {
            profiles: Object.entries(profiles).map(([name, pages]) => ({
                name,
                pages: Object.entries(pages).map(([id, hash]) =>
                    hash === undefined ? { id } : { id, hash },
                ),
            })),
            icons: Object.entries(icons).map(([name, hash]) => ({ name, hash })),
        },
        referencedIcons: [],
        pluginCommands: [],
        pageErrors: [],
        iconErrors: [],
        ...extra,
    };
}

function deck(
    profiles: Record<string, Record<string, number | null>>,
    icons: Record<string, number | null> = {},
): DeckInventory {
    return {
        profiles: Object.entries(profiles).map(([name, pages]) => ({
            name,
            pages: Object.entries(pages).map(([id, hash]) => ({ id, hash })),
        })),
        icons: Object.entries(icons).map(([name, hash]) => ({ name, hash })),
    };
}

function policy(overrides: Partial<SyncPolicy> = {}): SyncPolicy {
    return {
        pluginCommands: [],
        removals: "include",
        ...overrides,
    };
}

describe("planSync", () => {
    it("plans nothing when local and deck match", () => {
        const plan = planSync(
            library({ main: { "0": 100 } }, { github: 200 }),
            deck({ main: { "0": 100 } }, { github: 200 }),
            policy(),
        );

        expect(plan).toEqual({
            profilesToCreate: [],
            profileRenames: [],
            profileRenameFallback: null,
            pagesToUpload: [],
            iconsToUpload: [],
            pagesToDelete: [],
            iconsToDelete: [],
            profilesToDelete: [],
            missingIcons: [],
            missingPluginCommands: [],
            setActiveProfile: null,
        });
    });

    it("plans a page upload when the deck hash differs or is unreadable", () => {
        expect(
            planSync(library({ main: { "0": 100 } }), deck({ main: { "0": 101 } }), policy())
                .pagesToUpload,
        ).toEqual([{ profile: "main", id: "0" }]);

        expect(
            planSync(library({ main: { "0": 100 } }), deck({ main: { "0": null } }), policy())
                .pagesToUpload,
        ).toEqual([{ profile: "main", id: "0" }]);
    });

    it("plans a renamed page for upload after its artifact CRC changes", () => {
        const buttons = { "0": { label: "Home", click: [] } };
        const unnamed = createPageArtifact("main", "0", { buttons });
        const named = createPageArtifact("main", "0", { name: "Focus", buttons });
        if (!unnamed.ok || !named.ok) {
            throw new Error("expected valid page artifacts");
        }
        expect(named.artifact.crc32).not.toBe(unnamed.artifact.crc32);
        const plan = planSync(
            library({ main: { "0": named.artifact.crc32 } }),
            deck({ main: { "0": unnamed.artifact.crc32 } }),
            policy(),
        );
        expect(plan.pagesToUpload).toEqual([{ profile: "main", id: "0" }]);
        expect(plan.pagesToDelete).toEqual([]);
    });

    it("plans removal by presence even when the deck hash is unreadable", () => {
        const plan = planSync(
            library({ main: { "0": 100 } }, { github: 200 }),
            deck({ main: { "0": 100, "9": null } }, { github: null, ghost: null }),
            policy(),
        );

        expect(plan.pagesToDelete).toEqual([{ profile: "main", id: "9" }]);
        expect(plan.iconsToUpload).toEqual([{ name: "github" }]);
        expect(plan.iconsToDelete).toEqual([{ name: "ghost" }]);
    });

    it("plans profile creation and page uploads for a missing profile", () => {
        const plan = planSync(library({ new: { "0": 100 } }), deck({}), policy());

        expect(plan.profilesToCreate).toEqual(["new"]);
        expect(plan.pagesToUpload).toEqual([{ profile: "new", id: "0" }]);
        expect(plan.profilesToDelete).toEqual([]);
    });

    it("plans icons by CRC-32 and skips a legacy name the deck does not have", () => {
        const plan = planSync(
            library({}, { github: 100, "v1.2": 200 }),
            deck({}, { github: 101, stale: 5 }),
            policy(),
        );

        expect(plan.iconsToUpload).toEqual([{ name: "github" }]);
        expect(plan.iconsToDelete).toEqual([{ name: "stale" }]);
    });

    it("plans an overwrite for a legacy icon the deck already has", () => {
        const plan = planSync(library({}, { "v1.2": 200 }), deck({}, { "v1.2": 199 }), policy());

        expect(plan.iconsToUpload).toEqual([{ name: "v1.2", allowLegacyName: true }]);
    });

    it("keeps a profile whose name predates the entity grammar", () => {
        const plan = planSync(
            library({ "v1.2": { "0": 100 } }),
            deck({ "v1.2": { "0": 100 } }),
            policy(),
        );

        expect(plan.profilesToCreate).toEqual([]);
        expect(plan.pagesToUpload).toEqual([]);
        expect(plan.profilesToDelete).toEqual([]);
    });

    it("reports missing icons and missing plugin commands", () => {
        const scan = library(
            { main: { "0": 100 } },
            {},
            {
                referencedIcons: ["ghost", "github"],
                pluginCommands: ["hello:other", "hello:greet"],
            },
        );
        const plan = planSync(
            scan,
            deck({ main: { "0": 100 } }, { github: 5 }),
            policy({ pluginCommands: ["hello:greet"] }),
        );

        expect(plan.missingIcons).toEqual([{ name: "ghost" }]);
        expect(plan.missingPluginCommands).toEqual(["hello:other"]);
    });

    it("reports every plugin command when no plugin registers it", () => {
        const scan = library(
            { main: { "0": 100 } },
            {},
            {
                pluginCommands: ["hello:other", "hello:greet"],
            },
        );
        const plan = planSync(scan, deck({ main: { "0": 100 } }), policy());

        expect(plan.missingPluginCommands).toEqual(["hello:greet", "hello:other"]);
    });

    it("includes activeProfile only when the profile exists and stays", () => {
        expect(
            planSync(
                library({ main: { "0": 100 } }),
                deck({ main: { "0": 100 } }),
                policy({ activeProfile: "main" }),
            ).setActiveProfile,
        ).toBe("main");
        expect(
            planSync(
                library({ main: { "0": 100 } }),
                deck({ main: { "0": 100 } }),
                policy({ activeProfile: "ghost" }),
            ).setActiveProfile,
        ).toBeNull();
        expect(
            planSync(
                library({ main: { "0": 100 } }),
                deck({ main: { "0": 100 }, old: { "0": 5 } }),
                policy({ activeProfile: "old" }),
            ).setActiveProfile,
        ).toBeNull();
    });

    it("fails closed on an unreadable local page", () => {
        const scan = library(
            { main: { "0": undefined } },
            {},
            {
                pageErrors: [
                    {
                        profile: "main",
                        id: "0",
                        message: "Page main/0.json could not be read: invalid JSON",
                    },
                ],
            },
        );

        expect(() => planSync(scan, deck({}), policy())).toThrow(SyncPlanError);
        try {
            planSync(scan, deck({}), policy());
        } catch (error) {
            expect(error).toMatchObject({
                code: SyncPlanErrorCodes.InvalidPage,
                message: "Page main/0.json could not be read: invalid JSON",
            });
        }
    });

    it("keeps the invalid-page text for a config validation error", () => {
        const scan = library(
            { main: { "0": undefined } },
            {},
            {
                pageErrors: [
                    {
                        profile: "main",
                        id: "0",
                        message: "Page main/0.json is invalid: buttons.99 is not a key",
                    },
                ],
            },
        );

        try {
            planSync(scan, deck({}), policy());
            throw new Error("expected planSync to throw");
        } catch (error) {
            expect(error).toBeInstanceOf(SyncPlanError);
            expect(error).toMatchObject({
                code: SyncPlanErrorCodes.InvalidPage,
                message: expect.stringContaining("Page main/0.json is invalid:"),
            });
        }
    });

    it("fails closed when a page has no hash and no recorded error", () => {
        expect(() => planSync(library({ main: { "0": undefined } }), deck({}), policy())).toThrow(
            /Page main\/0\.json could not be read/,
        );
    });

    it("skips a local icon that could not be hashed and records it as unusable", () => {
        const plan = planSync(
            library({}, { broken: null }, { iconErrors: [{ name: "broken", message: "EACCES" }] }),
            deck({}),
            policy(),
        );

        expect(plan.iconsToUpload).toEqual([]);
    });

    describe("prune safety", () => {
        it("never prunes profiles from an empty library", () => {
            const plan = planSync(
                library({}),
                deck({ work: { "0": 1 }, game: { "0": 2 } }),
                policy(),
            );

            expect(plan.profilesToDelete).toEqual([]);
            expect(plan.pagesToDelete).toEqual([]);
        });

        it("prunes deck-only profiles under the looser stored-name rule", () => {
            const plan = planSync(
                library({ main: { "0": 100 } }),
                deck({ main: { "0": 100 }, "v1.2": { "0": 1 } }),
                policy(),
            );

            expect(plan.profilesToDelete).toEqual(["v1.2"]);
            expect(plan.profileRenames).toEqual([]);
        });

        it("leaves device-only removals out when the policy skips removals", () => {
            const plan = planSync(
                library({ main: { "0": 100 } }, { github: 200 }),
                deck({ main: { "0": 100, "9": 5 }, stale: { "0": 1 } }, { github: 200, old: 3 }),
                policy({ removals: "skip" }),
            );

            expect(plan.pagesToDelete).toEqual([]);
            expect(plan.iconsToDelete).toEqual([]);
            expect(plan.profilesToDelete).toEqual([]);
        });
    });

    describe("rename rule", () => {
        it("turns one deck-only and one library-only profile into a rename", () => {
            const plan = planSync(
                library({ renamed: { "0": 100, "1": 200 } }),
                deck({ old: { "0": 100 } }),
                policy(),
            );

            expect(plan.profileRenames).toEqual([{ from: "old", to: "renamed" }]);
            expect(plan.profilesToCreate).toEqual([]);
            expect(plan.profilesToDelete).toEqual([]);
            expect(plan.pagesToUpload).toEqual([{ profile: "renamed", id: "1" }]);
            expect(plan.pagesToDelete).toEqual([]);
            expect(plan.profileRenameFallback).toBeNull();
        });

        it("uses create plus remove when the pages do not correspond", () => {
            const plan = planSync(
                library({ renamed: { "0": 999 } }),
                deck({ old: { "0": 100 } }),
                policy(),
            );

            expect(plan.profileRenames).toEqual([]);
            expect(plan.profileRenameFallback).toBeNull();
            expect(plan.profilesToCreate).toEqual(["renamed"]);
            expect(plan.profilesToDelete).toEqual(["old"]);
            expect(plan.pagesToUpload).toEqual([{ profile: "renamed", id: "0" }]);
        });

        it("falls back when another local profile also matches the deck pages", () => {
            const plan = planSync(
                library({ copy: { "0": 100 }, renamed: { "0": 100 } }),
                deck({ copy: { "0": 100 }, old: { "0": 100 } }),
                policy(),
            );

            expect(plan.profileRenames).toEqual([]);
            expect(plan.profileRenameFallback).toEqual(expect.stringContaining("not one-to-one"));
            expect(plan.profilesToCreate).toEqual(["renamed"]);
            expect(plan.profilesToDelete).toEqual(["old"]);
        });

        it("describes the fallback without removals when the policy skips them", () => {
            const plan = planSync(
                library({ copy: { "0": 100 }, renamed: { "0": 100 } }),
                deck({ copy: { "0": 100 }, old: { "0": 100 } }),
                policy({ removals: "skip" }),
            );

            expect(plan.profileRenames).toEqual([]);
            expect(plan.profileRenameFallback).toContain("leaves the deck one in place");
            expect(plan.profileRenameFallback).not.toContain("removes the deck one");
            expect(plan.profilesToCreate).toEqual(["renamed"]);
            expect(plan.profilesToDelete).toEqual([]);
        });

        it("falls back when two library profiles could swap names", () => {
            const plan = planSync(
                library({ delta: { "0": 100 }, gamma: { "0": 200 } }),
                deck({ alpha: { "0": 100 }, beta: { "0": 200 } }),
                policy(),
            );

            expect(plan.profileRenames).toEqual([]);
            expect(plan.profileRenameFallback).toEqual(expect.stringContaining("not one-to-one"));
            expect(plan.profilesToCreate).toEqual(["delta", "gamma"]);
            expect(plan.profilesToDelete).toEqual(["alpha", "beta"]);
        });

        it("does not rename when the deck profile has no pages to compare", () => {
            const plan = planSync(library({ renamed: { "0": 100 } }), deck({ old: {} }), policy());

            expect(plan.profileRenames).toEqual([]);
            expect(plan.profileRenameFallback).toBeNull();
            expect(plan.profilesToCreate).toEqual(["renamed"]);
            expect(plan.profilesToDelete).toEqual(["old"]);
        });
    });
});
