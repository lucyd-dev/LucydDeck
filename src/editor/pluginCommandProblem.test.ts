import { describe, expect, it } from "vitest";
import type { PluginMeta } from "@shared/ipc";
import { pluginCommandProblem } from "./pluginCommandProblem";

function plugin(overrides: Partial<PluginMeta> = {}): PluginMeta {
    return {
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
        ...overrides,
    };
}

describe("pluginCommandProblem", () => {
    it("names the missing, disabled, failed, stopped and missing-command states", () => {
        expect(pluginCommandProblem(undefined, "greet")).toBe(
            "This action needs a plugin that is not installed.",
        );
        expect(pluginCommandProblem(plugin({ enabled: false }), "greet")).toBe(
            "This action needs Hello, which is disabled.",
        );
        expect(pluginCommandProblem(plugin({ status: "failed" }), "greet")).toBe(
            "This action needs Hello, which failed to start.",
        );
        expect(pluginCommandProblem(plugin({ status: "stopped" }), "greet")).toBe(
            "This action needs Hello, which is not running.",
        );
        expect(pluginCommandProblem(plugin(), "other")).toBe(
            "Hello does not offer this action anymore.",
        );
    });

    it("stays quiet while starting and when the command is available", () => {
        expect(pluginCommandProblem(plugin({ status: "starting" }), "greet")).toBeNull();
        expect(pluginCommandProblem(plugin(), "greet")).toBeNull();
    });
});
