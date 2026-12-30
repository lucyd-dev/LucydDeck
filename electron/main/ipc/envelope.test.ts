import { describe, expect, it } from "vitest";
import { failureEnvelope, successEnvelope } from "./envelope";

describe("IPC envelope", () => {
    it("wraps response data in one success shape", () => {
        expect(successEnvelope(undefined)).toEqual({ ok: true, data: undefined });
        expect(successEnvelope({ name: "Gaming" })).toEqual({
            ok: true,
            data: { name: "Gaming" },
        });
    });

    it("serializes an Error with its message", () => {
        expect(failureEnvelope(new Error("disk full"))).toEqual({
            ok: false,
            error: "disk full",
        });
    });

    it("serializes a non-Error value as text", () => {
        expect(failureEnvelope("plain failure")).toEqual({
            ok: false,
            error: "plain failure",
        });
        expect(failureEnvelope(42)).toEqual({ ok: false, error: "42" });
    });

    it("passes a stable error code through when present", () => {
        const error = Object.assign(new Error("deck busy"), { code: "DEVICE_BUSY" });
        expect(failureEnvelope(error)).toEqual({
            ok: false,
            error: "deck busy",
            code: "DEVICE_BUSY",
        });
    });

    it("omits code when the error has none or it is empty", () => {
        expect(failureEnvelope(new Error("plain"))).not.toHaveProperty("code");
        expect(failureEnvelope(Object.assign(new Error("empty"), { code: "" }))).toEqual({
            ok: false,
            error: "empty",
        });
    });
});
