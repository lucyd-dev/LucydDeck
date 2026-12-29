// ---------------------------------------------------------------------------
// Why a `CMD:<handle>:<command>` step would do nothing, or `null` when it is
// ready to run. Pure; shared by the plugin store and the inspector projection.
// ---------------------------------------------------------------------------

import type { PluginMeta } from "@shared/ipc";

export function pluginCommandProblem(
    plugin: PluginMeta | undefined,
    command: string,
): string | null {
    if (plugin === undefined) {
        return "This action needs a plugin that is not installed.";
    }
    if (!plugin.enabled) {
        return `This action needs ${plugin.name}, which is disabled.`;
    }
    if (plugin.status === "failed") {
        return `This action needs ${plugin.name}, which failed to start.`;
    }
    if (plugin.status === "starting") {
        return null;
    }
    if (plugin.status !== "running") {
        return `This action needs ${plugin.name}, which is not running.`;
    }
    if (!plugin.commands.some((item) => item.name === command)) {
        return `${plugin.name} does not offer this action anymore.`;
    }
    return null;
}
