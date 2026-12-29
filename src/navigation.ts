// ---------------------------------------------------------------------------
// Top-level navigation. One list drives the sidebar links and its labels so
// the visible names stay in the product vocabulary.
// ---------------------------------------------------------------------------

export type ViewName = "deck" | "plugins" | "device" | "settings";

export interface TopLevelView {
    name: ViewName;
    label: string;
    to: string;
}

export const TOP_LEVEL_VIEWS: readonly TopLevelView[] = [
    { name: "deck", label: "Deck", to: "/" },
    { name: "plugins", label: "Plugins", to: "/plugins" },
    { name: "device", label: "Device", to: "/device" },
    { name: "settings", label: "Settings", to: "/settings" },
];

/** The Device view carries the firmware update dot when a newer release exists. */
export function viewShowsFirmwareUpdate(viewName: ViewName, updateAvailable: boolean): boolean {
    return viewName === "device" && updateAvailable;
}

/** Read a section id from an untrusted query value, falling back when invalid. */
export function parseSection(value: unknown, allowed: readonly string[], fallback: string): string {
    const text = Array.isArray(value) ? value[0] : value;
    return typeof text === "string" && allowed.includes(text) ? text : fallback;
}

/** Router target for a section link; the route name and query stay linkable. */
export function sectionTarget(
    routeName: ViewName,
    section: string,
): { name: ViewName; query: { section: string } } {
    return { name: routeName, query: { section } };
}
