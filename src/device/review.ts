// ---------------------------------------------------------------------------
// Review projection: groups, rows, counts, warnings and footer copy for the
// next sync, plus the review empty state. Pure; the view renders this model.
// ---------------------------------------------------------------------------

import type { InventorySummary } from "@shared/inventory";
import { pageLabel } from "@shared/pages";
import { diffPlanDeletions, diffPlanOperations } from "@shared/sync";
import type { DiffPlan, SyncIconRef, SyncPageRef } from "@shared/sync";

export interface ReviewEmptyCopy {
    title: string;
    description: string;
}

export interface ReviewRow {
    key: string;
    text: string;
}

export interface ReviewGroup {
    id: "profilesToCreate" | "profileRenames" | "pagesToUpload" | "iconsToUpload" | "removals";
    label: string;
    count: number;
    rows: readonly ReviewRow[];
}

export interface ReviewWarning {
    id: "renameFallback" | "missingIcons" | "missingPluginCommands";
    text: string;
}

export interface ReviewActiveProfileNote {
    prefix: string;
    profile: string;
    suffix: string;
}

export interface ReviewFooter {
    matchNote: string;
    removalNote: string | null;
    renameNote: string | null;
    activeProfile: ReviewActiveProfileNote | null;
}

export interface ReviewProjection {
    title: string;
    badge: {
        label: string;
        tone: "success" | "info";
    };
    empty: ReviewEmptyCopy | null;
    groups: readonly ReviewGroup[];
    warnings: readonly ReviewWarning[];
    footer: ReviewFooter | null;
}

export interface ReviewInput {
    plan: DiffPlan | null;
    planError: string | null;
    /** Inventory summary from the same snapshot. */
    summary: InventorySummary;
}

export function reviewEmptyState(planError: string | null | undefined): ReviewEmptyCopy {
    if (typeof planError === "string" && planError.trim() !== "") {
        return { title: "Review unavailable", description: planError };
    }
    return {
        title: "No review loaded",
        description: "Connect and refresh the deck to plan the next sync.",
    };
}

function pageName(ref: SyncPageRef): string {
    return `${ref.profile} / ${pageLabel(ref.id)}`;
}

function iconName(ref: SyncIconRef): string {
    return ref.name;
}

function names(items: readonly (SyncPageRef | SyncIconRef)[]): string[] {
    return items.map((item) => ("id" in item ? pageName(item) : iconName(item as SyncIconRef)));
}

export function reviewRows(input: ReviewInput): ReviewProjection {
    const plan = input.plan;
    const operations = plan === null ? 0 : diffPlanOperations(plan);
    const badge = {
        label: `${operations} ${operations === 1 ? "change" : "changes"}`,
        tone: operations === 0 ? ("success" as const) : ("info" as const),
    };
    if (plan === null) {
        return {
            title: "Review changes",
            badge,
            empty: reviewEmptyState(input.planError),
            groups: [],
            warnings: [],
            footer: null,
        };
    }

    const plannedRemovals = diffPlanDeletions(plan);
    const rows = (
        groupId: ReviewGroup["id"],
        items: readonly { key: string; text: string }[],
    ): ReviewGroup => ({
        id: groupId,
        label: "",
        count: items.length,
        rows: items,
    });

    const groups: ReviewGroup[] = [
        {
            ...rows(
                "profilesToCreate",
                plan.profilesToCreate.map((name) => ({ key: name, text: name })),
            ),
            label: "Profiles to create",
        },
        {
            ...rows(
                "profileRenames",
                plan.profileRenames.map((rename) => ({
                    key: rename.from,
                    text: `${rename.from} → ${rename.to}`,
                })),
            ),
            label: "Profiles to rename",
        },
        {
            ...rows(
                "pagesToUpload",
                plan.pagesToUpload.map((page) => ({
                    key: `${page.profile}/${page.id}`,
                    text: pageName(page),
                })),
            ),
            label: "Pages to send",
        },
        {
            ...rows(
                "iconsToUpload",
                plan.iconsToUpload.map((icon) => ({
                    key: icon.name,
                    text: iconName(icon),
                })),
            ),
            label: "Icons to send",
        },
        {
            ...rows("removals", [
                ...plan.pagesToDelete.map((page) => ({
                    key: `page:${page.profile}/${page.id}`,
                    text: pageName(page),
                })),
                ...plan.iconsToDelete.map((icon) => ({
                    key: `icon:${icon.name}`,
                    text: iconName(icon),
                })),
                ...plan.profilesToDelete.map((name) => ({
                    key: `profile:${name}`,
                    text: `Profile “${name}”`,
                })),
            ]),
            label: "Files and profiles to remove",
        },
    ];

    const warnings: ReviewWarning[] = [];
    if (typeof plan.profileRenameFallback === "string" && plan.profileRenameFallback !== "") {
        warnings.push({ id: "renameFallback", text: plan.profileRenameFallback });
    }
    if (plan.missingIcons.length > 0) {
        warnings.push({
            id: "missingIcons",
            text: `Missing icons: ${names(plan.missingIcons).join(", ")}. Add them in Deck before syncing the pages that use them.`,
        });
    }
    if (plan.missingPluginCommands.length > 0) {
        warnings.push({
            id: "missingPluginCommands",
            text: "Some steps on your pages belong to a plugin that is not installed, disabled or not running. Those steps do nothing until the plugin is available.",
        });
    }

    const inSync = input.summary.inSync;
    const matchBase = `${inSync} ${inSync === 1 ? "item already matches" : "items already match"} and stay untouched.`;
    const removalNote =
        plannedRemovals > 0
            ? `${plannedRemovals} ${plannedRemovals === 1 ? "item" : "items"} that ${
                  plannedRemovals === 1 ? "is" : "are"
              } only on the deck ${plannedRemovals === 1 ? "is" : "are"} removed by this sync.`
            : null;
    const footer: ReviewFooter = {
        matchNote: matchBase,
        removalNote,
        renameNote:
            plan.profileRenames.length > 0
                ? "The deck profile is renamed in place, so its pages stay intact."
                : null,
        activeProfile:
            plan.setActiveProfile === null
                ? null
                : {
                      prefix: "The deck switches to profile ",
                      profile: plan.setActiveProfile,
                      suffix: " after the sync.",
                  },
    };

    return { title: "Review changes", badge, empty: null, groups, warnings, footer };
}
