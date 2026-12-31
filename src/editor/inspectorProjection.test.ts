import { describe, expect, it } from "vitest";
import type { PluginMeta } from "@shared/ipc";
import type { PageConfig } from "@shared/types";
import { inspectorView } from "./inspectorProjection";
import type { InspectorInput } from "./inspectorProjection";

const PAGE: PageConfig = {
    buttons: {
        "0": {
            click: ["PAGE:1", "CMD:hello:greet"],
            backgroundColor: "#112233",
            label: "One",
        },
        "1": { click: ["HID_KEY:CTRL+C"], label: "Two" },
    },
};

const PLUGIN: PluginMeta = {
    handle: "hello",
    name: "Hello",
    description: "Example",
    version: "1.0.0",
    apiVersion: 1,
    iconDataUrl: null,
    enabled: true,
    status: "running",
    error: null,
    commands: [{ name: "greet", title: "Say hello" }],
    hasConfig: false,
};

function input(overrides: Partial<InspectorInput> = {}): InspectorInput {
    return {
        hasProfile: true,
        hasPage: true,
        page: PAGE,
        selection: {
            keys: ["0"],
            key: "0",
            count: 1,
            isMulti: false,
        },
        selected: {
            button: PAGE.buttons["0"],
            steps: PAGE.buttons["0"]!.click,
        },
        externalChange: false,
        appendAfter: false,
        fallbackBackground: "#1c2129",
        preview: { resolved: true, dataUrl: null },
        plugins: [PLUGIN],
        version: "0.2.0",
        ...overrides,
    };
}

describe("inspectorView", () => {
    it("projects the key mode headers, preview and action rows", () => {
        const view = inspectorView(input());
        expect(view.mode).toBe("key");
        expect(view.bulk).toBeNull();
        expect(view.key).toMatchObject({
            label: "One",
            labelPlaceholder: "Unnamed key",
            labelAriaLabel: "Key label",
            backgroundColor: "#112233",
            hasColor: true,
            imageName: "",
            missingIcon: false,
            clearLabel: "Clear",
            clearTitle: "Clear key",
            colorTitle: "Background color",
            iconTitle: "Choose icon",
        });
        expect(view.actions).toMatchObject({
            sectionTitle: "Sequence",
            sectionMeta: "2 steps",
            emptyText: "No action assigned yet. Pick one below.",
            submitLabel: "Add step",
            appendLabel: null,
            removeActionTitle: "Remove action",
            addStepAfterLabel: "Add step after this",
            dragTitle: "Drag to reorder",
            moveUpTitle: "Move up",
            moveDownTitle: "Move down",
            removeStepTitle: "Remove step",
        });
        expect(view.actions?.rows).toHaveLength(2);
        expect(view.actions?.rows[0]).toMatchObject({
            index: 0,
            raw: "PAGE:1",
            label: "Switch to page 2",
            detail: "Page 2",
            displayDetail: "Page 2",
            category: "deck",
            invalid: null,
            advisory: null,
        });
        expect(view.actions?.rows[1]).toMatchObject({
            raw: "CMD:hello:greet",
            label: "Run hello · greet",
            advisory: null,
        });
        expect(view.footer).toEqual({ versionLabel: "v0.2.0" });
    });

    it("owns bulk selection copy, counts and color fallback", () => {
        const view = inspectorView(
            input({
                selection: { keys: ["0", "1"], key: null, count: 2, isMulti: true },
                selected: { steps: [] },
            }),
        );
        expect(view.mode).toBe("bulk");
        expect(view.key).toBeNull();
        expect(view.bulk).toEqual({
            title: "2 keys selected",
            clearLabel: "Clear",
            meta: "3 steps · Shift-click or Shift-arrow to select more keys",
            hint: "Label, colour, icon and clearing apply to every selected key. Undo restores the whole apply. Ctrl+A selects all filled keys, Esc clears the selection, Ctrl+Arrow moves the selection.",
            label: "",
            labelPlaceholder: "Label for selected keys",
            labelAriaLabel: "Label for selected keys",
            labelTitle: "Key label for all selected keys",
            color: "#112233",
            hasColor: true,
            colorTitle: "Background color for all selected keys",
            colorLabel: "Color",
            colorAriaLabel: "Background color for selected keys",
            resetTitle: "Clear background color for selected keys",
            resetAriaLabel: "Clear background color for selected keys",
            iconLabel: "Icon",
            iconTitle: "Choose an icon for all selected keys",
        });
        const noColor = inspectorView(
            input({
                selection: { keys: ["2"], key: "2", count: 1, isMulti: false },
                selected: { steps: [] },
            }),
        );
        expect(noColor.key).toMatchObject({
            backgroundColor: "#1c2129",
            hasColor: false,
            label: "",
        });
        expect(noColor.bulk).toBeNull();
        expect(
            inspectorView(
                input({
                    selection: { keys: ["0"], key: "0", count: 1, isMulti: false },
                    selected: { button: PAGE.buttons["0"], steps: ["PAGE:1"] },
                    appendAfter: true,
                }),
            ).actions?.appendLabel,
        ).toBe("Switch to page 2");
    });

    it("shows shared bulk labels and singular/plural bulk titles", () => {
        const shared = inspectorView(
            input({
                page: {
                    buttons: {
                        "0": { click: [], label: "Same" },
                        "1": { click: [], label: "Same" },
                    },
                },
                selection: { keys: ["0", "1"], key: null, count: 2, isMulti: true },
                selected: { steps: [] },
            }),
        );
        expect(shared.bulk?.label).toBe("Same");
        const mixed = inspectorView(
            input({
                page: {
                    buttons: {
                        "0": { click: [], label: "One" },
                        "1": { click: [], label: "Two" },
                    },
                },
                selection: { keys: ["0", "1"], key: null, count: 2, isMulti: true },
                selected: { steps: [] },
            }),
        );
        expect(mixed.bulk?.label).toBe("");
        const one = inspectorView(
            input({
                selection: { keys: ["0"], key: null, count: 1, isMulti: true },
                selected: { steps: [] },
            }),
        );
        expect(one.bulk?.title).toBe("1 key selected");
    });

    it("uses local page names in PAGE step descriptions", () => {
        const named = inspectorView(
            input({
                pages: [
                    { id: "0", name: "Home" },
                    { id: "1", name: "Focus" },
                ],
                selected: { button: PAGE.buttons["0"], steps: ["PAGE:1", "PAGE:2"] },
            }),
        );
        expect(named.actions?.rows[0]).toMatchObject({
            label: "Switch to Focus",
            detail: "Focus",
        });
        expect(named.actions?.rows[1]).toMatchObject({
            label: "Switch to page 3",
            detail: "Page 3",
        });
    });

    it("handles missing previews, invalid steps and plugin advisories", () => {
        const missing = inspectorView(
            input({
                selected: {
                    button: { ...PAGE.buttons["0"]!, imageName: "gone" },
                    steps: ["nocolon", "HID_KEY:CTRL+NOPE", "CMD:Hello:greet", "CMD:hello:greet"],
                },
                plugins: [{ ...PLUGIN, enabled: false }],
            }),
        );
        expect(missing.key).toMatchObject({
            imageName: "gone",
            missingIcon: true,
            missingIconTitle: "Icon not found",
        });
        expect(missing.actions?.rows[0]).toMatchObject({
            label: "Invalid step",
            invalid: 'Expected "namespace:args"',
            displayDetail: 'Expected "namespace:args"',
        });
        expect(missing.actions?.rows[1]?.invalid).toMatch(/Unknown HID key/);
        expect(missing.actions?.rows[2]?.advisory).toBe(
            "This action needs a plugin that is not installed.",
        );
        expect(missing.actions?.rows[3]?.advisory).toBe(
            "This action needs Hello, which is disabled.",
        );
        expect(
            inspectorView(input({ preview: { resolved: false, dataUrl: null } })).key?.missingIcon,
        ).toBe(false);
    });

    it("derives action labels for single/empty and append-after modes", () => {
        const one = inspectorView(
            input({
                selected: { button: PAGE.buttons["0"], steps: ["PAGE:1"] },
            }),
        );
        expect(one.actions).toMatchObject({
            sectionTitle: "Action",
            sectionMeta: null,
            submitLabel: "Replace",
        });
        const appended = inspectorView(
            input({
                selected: { button: PAGE.buttons["0"], steps: ["PAGE:1"] },
                appendAfter: true,
            }),
        );
        expect(appended.actions).toMatchObject({
            submitLabel: "Add step",
            appendLabel: "Switch to page 2",
        });
        const emptyActions = inspectorView(
            input({ selected: { button: PAGE.buttons["0"], steps: [] } }),
        );
        expect(emptyActions.actions).toMatchObject({
            sectionTitle: "Action",
            sectionMeta: null,
            submitLabel: "Add",
            appendLabel: null,
        });
    });

    it("projects external-change banner, empty states and version fallback", () => {
        const banner = inspectorView(input({ externalChange: true, version: "" }));
        expect(banner.externalBanner).toEqual({
            text: "This page was changed outside the app.",
            reloadLabel: "Reload",
            keepLabel: "Keep my changes",
        });
        expect(banner.footer).toEqual({ versionLabel: "dev" });
        expect(inspectorView(input({ hasProfile: false, hasPage: false })).empty?.text).toBe(
            "Select a profile to start editing.",
        );
        expect(inspectorView(input({ hasPage: false })).empty?.text).toBe(
            "This profile has no pages yet.",
        );
        expect(
            inspectorView(
                input({
                    selection: { keys: [], key: null, count: 0, isMulti: false },
                    selected: { steps: [] },
                }),
            ).empty?.text,
        ).toBe("Select a key on the deck to edit its label, appearance and actions.");
    });
});
