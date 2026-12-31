import { describe, expect, it } from "vitest";
import { emptyDiffPlan } from "@shared/sync";
import type { DiffPlan } from "@shared/sync";
import { reviewEmptyState, reviewRows } from "./review";

const SUMMARY = { inSync: 3, localOnly: 2, deviceOnly: 1, outOfSync: 1, total: 7 };

function plan(overrides: Partial<DiffPlan> = {}): DiffPlan {
    return { ...emptyDiffPlan(), ...overrides };
}

describe("reviewRows", () => {
    it("shows the plan error when the review could not be built", () => {
        const review = reviewRows({
            plan: null,
            planError: "Page main/0.json could not be read: invalid JSON",
            summary: SUMMARY,
        });
        expect(review.empty).toEqual({
            title: "Review unavailable",
            description: "Page main/0.json could not be read: invalid JSON",
        });
        expect(review.groups).toEqual([]);
        expect(review.warnings).toEqual([]);
        expect(review.footer).toBeNull();
        expect(review.badge).toEqual({ label: "0 changes", tone: "success" });
    });

    it("keeps the loaded prompt when no plan error was reported", () => {
        expect(reviewEmptyState(null)).toEqual({
            title: "No review loaded",
            description: "Connect and refresh the deck to plan the next sync.",
        });
        expect(reviewEmptyState("   ").title).toBe("No review loaded");
    });

    it("groups creates, renames, uploads and removals with labels and counts", () => {
        const review = reviewRows({
            plan: plan({
                profilesToCreate: ["work"],
                profileRenames: [{ from: "old", to: "new" }],
                pagesToUpload: [{ profile: "main", id: "0" }],
                iconsToUpload: [{ name: "github" }],
                pagesToDelete: [{ profile: "gaming", id: "3" }],
                iconsToDelete: [{ name: "stale" }],
                profilesToDelete: ["stale-profile"],
            }),
            planError: null,
            summary: SUMMARY,
        });
        expect(review.empty).toBeNull();
        expect(review.badge).toEqual({ label: "4 changes", tone: "info" });
        expect(review.groups.map((group) => [group.id, group.label, group.count])).toEqual([
            ["profilesToCreate", "Profiles to create", 1],
            ["profileRenames", "Profiles to rename", 1],
            ["pagesToUpload", "Pages to send", 1],
            ["iconsToUpload", "Icons to send", 1],
            ["removals", "Files and profiles to remove", 3],
        ]);
        expect(review.groups[0]!.rows).toEqual([{ key: "work", text: "work" }]);
        expect(review.groups[1]!.rows).toEqual([{ key: "old", text: "old → new" }]);
        expect(review.groups[2]!.rows).toEqual([{ key: "main/0", text: "main / Page 1" }]);
        expect(review.groups[3]!.rows).toEqual([{ key: "github", text: "github" }]);
        expect(review.groups[4]!.rows).toEqual([
            { key: "page:gaming/3", text: "gaming / Page 4" },
            { key: "icon:stale", text: "stale" },
            { key: "profile:stale-profile", text: "Profile “stale-profile”" },
        ]);
    });

    it("lists warnings for fallback renames, missing icons and unavailable plugin commands", () => {
        const review = reviewRows({
            plan: plan({
                profileRenameFallback:
                    "Page correspondence was ambiguous, so the profile is created and the old one is removed.",
                missingIcons: [{ name: "github" }, { name: "camera" }],
                missingPluginCommands: ["hello:greet"],
            }),
            planError: null,
            summary: SUMMARY,
        });
        expect(review.warnings).toEqual([
            {
                id: "renameFallback",
                text: "Page correspondence was ambiguous, so the profile is created and the old one is removed.",
            },
            {
                id: "missingIcons",
                text: "Missing icons: github, camera. Add them in Deck before syncing the pages that use them.",
            },
            {
                id: "missingPluginCommands",
                text: "Some steps on your pages belong to a plugin that is not installed, disabled or not running. Those steps do nothing until the plugin is available.",
            },
        ]);
    });

    it("shows local page names and keeps Page N for device-only pages", () => {
        const review = reviewRows({
            plan: plan({
                pagesToUpload: [
                    { profile: "main", id: "0" },
                    { profile: "main", id: "3" },
                ],
                pagesToDelete: [{ profile: "gaming", id: "4" }],
            }),
            planError: null,
            summary: SUMMARY,
            library: {
                profiles: [
                    {
                        name: "main",
                        pages: [
                            { id: "0", name: "Focus", hash: 1 },
                            { id: "3", hash: 2 },
                        ],
                    },
                ],
                icons: [],
            },
        });
        expect(review.groups[2]!.rows).toEqual([
            { key: "main/0", text: "main / Focus" },
            { key: "main/3", text: "main / Page 4" },
        ]);
        expect(review.groups[4]!.rows[0]).toEqual({
            key: "page:gaming/4",
            text: "gaming / Page 5",
        });
    });

    it("uses singular/plural footer copy and exposes the active-profile parts", () => {
        const one = reviewRows({
            plan: plan({
                profilesToCreate: ["work"],
                profileRenames: [{ from: "old", to: "new" }],
                pagesToDelete: [{ profile: "gaming", id: "3" }],
                setActiveProfile: "work",
            }),
            planError: null,
            summary: { ...SUMMARY, inSync: 1 },
        });
        expect(one.footer).toEqual({
            matchNote: "1 item already matches and stay untouched.",
            removalNote: "1 item that is only on the deck is removed by this sync.",
            renameNote: "The deck profile is renamed in place, so its pages stay intact.",
            activeProfile: {
                prefix: "The deck switches to profile ",
                profile: "work",
                suffix: " after the sync.",
            },
        });
        const many = reviewRows({
            plan: plan({
                pagesToDelete: [
                    { profile: "main", id: "0" },
                    { profile: "main", id: "1" },
                ],
            }),
            planError: null,
            summary: SUMMARY,
        });
        expect(many.footer?.matchNote).toBe("3 items already match and stay untouched.");
        expect(many.footer?.removalNote).toBe(
            "2 items that are only on the deck are removed by this sync.",
        );
        expect(many.footer?.renameNote).toBeNull();
        expect(many.footer?.activeProfile).toBeNull();
    });

    it("keeps the empty groups/groups zero counts when the plan is empty", () => {
        const review = reviewRows({ plan: plan(), planError: null, summary: SUMMARY });
        expect(review.badge).toEqual({ label: "0 changes", tone: "success" });
        expect(review.groups.every((group) => group.rows.length === 0)).toBe(true);
        expect(review.groups.map((group) => group.count)).toEqual([0, 0, 0, 0, 0]);
    });
});
