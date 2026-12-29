// ---------------------------------------------------------------------------
// Inspector projection: selection mode, bulk/key headers, action-step rows,
// plugin advisories, empty states, external-change copy and submit labels.
// Pure; the view owns only layout, dialog/drag state and the preview fetch.
// ---------------------------------------------------------------------------

import type { ButtonConfig, PageConfig } from "@shared/types";
import type { PluginMeta } from "@shared/ipc";
import { describeStep, parseStep } from "./actionSteps";
import type { StepCategory } from "./actionSteps";
import { pluginCommandProblem } from "./pluginCommandProblem";

export interface InspectorPreviewInput {
    resolved: boolean;
    dataUrl: string | null;
}

export interface InspectorInput {
    hasProfile: boolean;
    hasPage: boolean;
    page: Readonly<PageConfig>;
    selection: {
        keys: readonly string[];
        key: string | null;
        count: number;
        isMulti: boolean;
    };
    selected: {
        button?: ButtonConfig;
        steps: readonly string[];
    };
    externalChange: boolean;
    appendAfter: boolean;
    fallbackBackground: string;
    preview: InspectorPreviewInput;
    plugins: readonly PluginMeta[];
    version: string;
}

export interface InspectorStepRow {
    index: number;
    raw: string;
    label: string;
    detail: string;
    displayDetail: string;
    category: StepCategory;
    invalid: string | null;
    advisory: string | null;
}

export interface InspectorExternalBanner {
    text: string;
    reloadLabel: string;
    keepLabel: string;
}

export interface InspectorBulkView {
    title: string;
    clearLabel: string;
    meta: string;
    hint: string;
    color: string;
    hasColor: boolean;
    colorTitle: string;
    colorLabel: string;
    colorAriaLabel: string;
    resetTitle: string;
    resetAriaLabel: string;
    iconLabel: string;
    iconTitle: string;
}

export interface InspectorKeyView {
    label: string;
    labelPlaceholder: string;
    labelAriaLabel: string;
    backgroundColor: string;
    hasColor: boolean;
    imageName: string;
    previewDataUrl: string | null;
    missingIcon: boolean;
    missingIconTitle: string;
    clearLabel: string;
    clearTitle: string;
    previewTitle: string;
    colorTitle: string;
    colorLabel: string;
    colorAriaLabel: string;
    resetTitle: string;
    resetAriaLabel: string;
    iconLabel: string;
    iconTitle: string;
}

export interface InspectorActionsView {
    sectionTitle: "Action" | "Sequence";
    sectionMeta: string | null;
    emptyText: string;
    rows: readonly InspectorStepRow[];
    submitLabel: string;
    appendLabel: string | null;
    removeActionTitle: string;
    addStepAfterLabel: string;
    dragTitle: string;
    moveUpTitle: string;
    moveDownTitle: string;
    removeStepTitle: string;
}

export interface InspectorView {
    externalBanner: InspectorExternalBanner | null;
    mode: "bulk" | "key" | "empty";
    bulk: InspectorBulkView | null;
    key: InspectorKeyView | null;
    actions: InspectorActionsView | null;
    empty: { text: string } | null;
    footer: { versionLabel: string };
}

function actionRows(steps: readonly string[], plugins: readonly PluginMeta[]): InspectorStepRow[] {
    return steps.map((raw, index) => {
        const described = describeStep(raw);
        const parsed = parseStep(raw);
        let advisory: string | null = null;
        if (parsed !== null && parsed.namespace === "CMD") {
            const separator = parsed.args.indexOf(":");
            if (separator > 0) {
                const handle = parsed.args.slice(0, separator);
                const command = parsed.args.slice(separator + 1);
                advisory = pluginCommandProblem(
                    plugins.find((plugin) => plugin.handle === handle),
                    command,
                );
            }
        }
        return {
            index,
            raw,
            label: described.label,
            detail: described.detail,
            displayDetail: described.invalid ?? described.detail,
            category: described.category,
            invalid: described.invalid ?? null,
            advisory,
        };
    });
}

export function inspectorView(input: InspectorInput): InspectorView {
    const steps = input.selected.steps;
    const rows = actionRows(steps, input.plugins);
    const selectionMode =
        input.hasPage && input.selection.isMulti
            ? "bulk"
            : input.hasPage && input.selection.key !== null
              ? "key"
              : "empty";

    const externalBanner: InspectorExternalBanner | null = input.externalChange
        ? {
              text: "This page was changed outside the app.",
              reloadLabel: "Reload",
              keepLabel: "Keep my changes",
          }
        : null;

    let bulk: InspectorBulkView | null = null;
    if (selectionMode === "bulk") {
        const keys = input.selection.keys;
        const first = keys[0];
        const firstColor =
            first === undefined ? undefined : input.page.buttons[first]?.backgroundColor;
        const stepCount = keys.reduce(
            (total, key) => total + (input.page.buttons[key]?.click.length ?? 0),
            0,
        );
        bulk = {
            title: `${input.selection.count} keys selected`,
            clearLabel: "Clear",
            meta: `${stepCount} ${stepCount === 1 ? "step" : "steps"} · Shift-click or Shift-arrow to select more keys`,
            hint: "Colour and icon changes apply to every selected key. Undo restores the whole apply.",
            color: firstColor ?? input.fallbackBackground,
            hasColor: keys.some((key) => input.page.buttons[key]?.backgroundColor !== undefined),
            colorTitle: "Background color for all selected keys",
            colorLabel: "Color",
            colorAriaLabel: "Background color for selected keys",
            resetTitle: "Clear background color for selected keys",
            resetAriaLabel: "Clear background color for selected keys",
            iconLabel: "Icon",
            iconTitle: "Choose an icon for all selected keys",
        };
    }

    let key: InspectorKeyView | null = null;
    if (selectionMode === "key") {
        const button = input.selected.button;
        const imageName = button?.imageName ?? "";
        key = {
            label: button?.label ?? "",
            labelPlaceholder: "Unnamed key",
            labelAriaLabel: "Key label",
            backgroundColor: button?.backgroundColor ?? input.fallbackBackground,
            hasColor: button?.backgroundColor !== undefined && button.backgroundColor !== "",
            imageName,
            previewDataUrl: input.preview.dataUrl,
            missingIcon:
                imageName !== "" && input.preview.resolved && input.preview.dataUrl === null,
            missingIconTitle: "Icon not found",
            clearLabel: "Clear",
            clearTitle: "Clear key",
            previewTitle: "Change icon",
            colorTitle: "Background color",
            colorLabel: "Color",
            colorAriaLabel: "Background color",
            resetTitle: "Clear background color",
            resetAriaLabel: "Clear background color",
            iconLabel: "Icon",
            iconTitle: "Choose icon",
        };
    }

    const actions: InspectorActionsView | null =
        selectionMode === "key"
            ? {
                  sectionTitle: steps.length > 1 ? "Sequence" : "Action",
                  sectionMeta: steps.length > 1 ? `${steps.length} steps` : null,
                  emptyText: "No action assigned yet. Pick one below.",
                  rows,
                  submitLabel:
                      input.appendAfter || steps.length > 1
                          ? "Add step"
                          : steps.length === 1
                            ? "Replace"
                            : "Add",
                  appendLabel:
                      input.appendAfter && steps.length === 1 ? (rows[0]?.label ?? null) : null,
                  removeActionTitle: "Remove action",
                  addStepAfterLabel: "Add step after this",
                  dragTitle: "Drag to reorder",
                  moveUpTitle: "Move up",
                  moveDownTitle: "Move down",
                  removeStepTitle: "Remove step",
              }
            : null;

    const empty =
        selectionMode === "empty"
            ? {
                  text: !input.hasProfile
                      ? "Select a profile to start editing."
                      : !input.hasPage
                        ? "This profile has no pages yet."
                        : "Select a key on the deck to edit its label, appearance and actions.",
              }
            : null;

    return {
        externalBanner,
        mode: selectionMode,
        bulk,
        key,
        actions,
        empty,
        footer: { versionLabel: input.version === "" ? "dev" : `v${input.version}` },
    };
}
