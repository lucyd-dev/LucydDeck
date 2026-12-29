/**
 * Copy for the Review empty state. A snapshot with a failed plan carries the
 * reason; show it explicitly instead of saying the review merely has not
 * loaded, so the user knows the plan is unavailable and the sync is disabled.
 */
export interface ReviewEmptyCopy {
    title: string;
    description: string;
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
