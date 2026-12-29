// One reading of the editor's save state for the toolbar and the inspector.

export type SaveState = "saved" | "dirty" | "saving" | "blocked" | "error";

export type SaveTone = "saved" | "info" | "warning" | "error";

export interface SaveStatus {
    label: string;
    tone: SaveTone;
    detail: string | null;
    busy: boolean;
}

export function describeSaveStatus(saveState: SaveState, invalidStepCount = 0): SaveStatus {
    if (invalidStepCount > 0) {
        const steps = `${invalidStepCount} action ${invalidStepCount === 1 ? "step" : "steps"}`;
        return {
            label: "Save blocked",
            tone: "error",
            detail: `${steps} ${invalidStepCount === 1 ? "needs" : "need"} fixing before this page can be saved.`,
            busy: false,
        };
    }
    switch (saveState) {
        case "saving":
            return {
                label: "Saving…",
                tone: "info",
                detail: "Writing your changes to the library.",
                busy: true,
            };
        case "dirty":
            return {
                label: "Unsaved",
                tone: "warning",
                detail: "Your changes save automatically in a moment.",
                busy: false,
            };
        case "blocked":
            return {
                label: "Save blocked",
                tone: "error",
                detail: "Fix the highlighted action steps to save this page.",
                busy: false,
            };
        case "error":
            return {
                label: "Save failed",
                tone: "error",
                detail: "Your changes are still in the editor. Try saving again.",
                busy: false,
            };
        default:
            return {
                label: "Saved",
                tone: "saved",
                detail: "This page is saved in your library.",
                busy: false,
            };
    }
}
