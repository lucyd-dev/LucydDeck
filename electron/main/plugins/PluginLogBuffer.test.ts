import { describe, expect, it } from "vitest";
import { maskSecrets, PluginLogBuffer, splitLogLines, truncateLogLine } from "./PluginLogBuffer";

describe("PluginLogBuffer", () => {
    it("assigns monotonic seq per handle and isolated buffers", () => {
        let now = 1000;
        const buffer = new PluginLogBuffer({ now: () => now++ });
        const a = buffer.record("a", {
            level: "info",
            source: "plugin",
            message: "first",
        });
        const b = buffer.record("b", {
            level: "warn",
            source: "plugin",
            message: "other",
        });
        const a2 = buffer.record("a", {
            level: "error",
            source: "host",
            message: "second",
        });

        expect(a).toEqual([
            { seq: 1, timestamp: 1000, level: "info", source: "plugin", message: "first" },
        ]);
        expect(b[0]).toMatchObject({ seq: 1, message: "other" });
        expect(a2[0]).toMatchObject({ seq: 2, timestamp: 1002, message: "second" });
        expect(buffer.snapshot("a").entries.map((entry) => entry.message)).toEqual([
            "first",
            "second",
        ]);
        expect(buffer.snapshot("b").entries.map((entry) => entry.message)).toEqual(["other"]);
    });

    it("evicts the oldest entries at 500 and counts them as dropped", () => {
        const buffer = new PluginLogBuffer({ now: () => 1 });
        for (let index = 1; index <= 502; index += 1) {
            buffer.record("a", { level: "info", source: "host", message: `line ${index}` });
        }

        const snapshot = buffer.snapshot("a");
        expect(snapshot.entries).toHaveLength(500);
        expect(snapshot.entries[0]).toMatchObject({ seq: 3, message: "line 3" });
        expect(snapshot.entries[499]).toMatchObject({ seq: 502, message: "line 502" });
        expect(snapshot.dropped).toBe(2);
        expect(buffer.dropped("a")).toBe(2);
    });

    it("splits multi-line messages into separate entries", () => {
        const buffer = new PluginLogBuffer({ now: () => 5 });
        const entries = buffer.record("a", {
            level: "error",
            source: "stderr",
            message: "one\r\ntwo\nthree\r\n",
        });

        expect(entries.map((entry) => entry.message)).toEqual(["one", "two", "three"]);
        expect(entries.map((entry) => entry.seq)).toEqual([1, 2, 3]);
        expect(entries.every((entry) => entry.timestamp === 5 && entry.level === "error")).toBe(
            true,
        );
    });

    it("masks secrets before truncating and replaces every exact occurrence", () => {
        const secret = "super-secret-token";
        const message = `token ${secret} twice ${secret}`;
        const masked = maskSecrets(message, [secret, ""]);
        expect(masked).toBe("token [redacted] twice [redacted]");
        expect(maskSecrets("abc", [])).toBe("abc");

        const long = `${secret} ${"x".repeat(3000)}`;
        const buffer = new PluginLogBuffer({ now: () => 1 });
        const [entry] = buffer.record("a", {
            level: "info",
            source: "plugin",
            message: long,
            secrets: [secret],
        });
        expect(entry!.message.startsWith("[redacted] ")).toBe(true);
        expect(entry!.message.endsWith("… (truncated)")).toBe(true);
        expect(entry!.message.length).toBeLessThanOrEqual(2000);
        expect(entry!.message).not.toContain(secret);
    });

    it("truncates a long line with the suffix inside the 2000 character limit", () => {
        const line = "a".repeat(2500);
        const truncated = truncateLogLine(line);
        expect(truncated.endsWith("… (truncated)")).toBe(true);
        expect(truncated.length).toBe(2000);
        expect(truncateLogLine("short")).toBe("short");
    });

    it("clears the buffer, dropped counter and seq on remove", () => {
        const buffer = new PluginLogBuffer({ now: () => 1, maxEntries: 2 });
        buffer.record("a", { level: "info", source: "host", message: "one" });
        buffer.record("a", { level: "info", source: "host", message: "two" });
        buffer.record("a", { level: "info", source: "host", message: "three" });
        expect(buffer.snapshot("a").dropped).toBe(1);

        buffer.clear("a");
        expect(buffer.snapshot("a")).toEqual({ handle: "a", entries: [], dropped: 0 });

        const [entry] = buffer.record("a", {
            level: "info",
            source: "host",
            message: "fresh",
        });
        expect(entry).toMatchObject({ seq: 1, message: "fresh" });
    });

    it("returns snapshots as copies", () => {
        const buffer = new PluginLogBuffer({ now: () => 1 });
        buffer.record("a", { level: "info", source: "host", message: "one" });
        const snapshot = buffer.snapshot("a");
        snapshot.entries[0]!.message = "changed";
        expect(buffer.snapshot("a").entries[0]!.message).toBe("one");
    });

    it("splits lines without keeping a trailing empty line", () => {
        expect(splitLogLines("a\nb")).toEqual(["a", "b"]);
        expect(splitLogLines("a\n")).toEqual(["a"]);
        expect(splitLogLines("")).toEqual([""]);
    });
});
