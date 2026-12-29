import { describe, expect, it, vi } from "vitest";
import { idleFirmwareState } from "@shared/firmware";
import { firmwareStatusChange } from "@shared/firmwarePresentation";
import type { FirmwareState } from "@shared/firmware";
import { QuitGuard } from "./QuitGuard";

function state(phase: FirmwareState["phase"]): FirmwareState {
    return { ...idleFirmwareState(), phase };
}

describe("QuitGuard", () => {
    it("arms on the transition into busy and blocks quitting until the user confirms", async () => {
        const guard = new QuitGuard();
        const ask = vi.fn(async () => true);
        guard.applyStatusChange(firmwareStatusChange(state("ready"), state("handoff")));

        expect(guard.isBlocking()).toBe(true);
        expect(guard.isConfirmed()).toBe(false);
        await expect(guard.confirm(ask)).resolves.toBe(true);
        expect(guard.isConfirmed()).toBe(true);
        expect(guard.isBlocking()).toBe(false);
        await expect(guard.confirm(ask)).resolves.toBe(true);
        expect(ask).toHaveBeenCalledTimes(1);
    });

    it("does not re-arm on transitions inside the flash or unblock before it ends", () => {
        const guard = new QuitGuard();
        guard.applyStatusChange(firmwareStatusChange(state("ready"), state("handoff")));
        guard.applyStatusChange(firmwareStatusChange(state("handoff"), state("writing")));

        expect(guard.isBlocking()).toBe(true);

        guard.applyStatusChange(firmwareStatusChange(state("writing"), state("done")));
        expect(guard.isBlocking()).toBe(false);
    });

    it("asks again for the next flash in the same session, including a Retry write", async () => {
        const guard = new QuitGuard();
        const ask = vi
            .fn<() => Promise<boolean>>()
            .mockResolvedValueOnce(true)
            .mockResolvedValueOnce(false);

        guard.applyStatusChange(firmwareStatusChange(state("ready"), state("handoff")));
        await expect(guard.confirm(ask)).resolves.toBe(true);

        // Error ends the flash, then Retry enters writing: a new busy transition.
        guard.applyStatusChange(firmwareStatusChange(state("writing"), state("error")));
        expect(guard.isBlocking()).toBe(false);
        guard.applyStatusChange(firmwareStatusChange(state("error"), state("writing")));
        expect(guard.isConfirmed()).toBe(false);
        expect(guard.isBlocking()).toBe(true);
        await expect(guard.confirm(ask)).resolves.toBe(false);
        expect(ask).toHaveBeenCalledTimes(2);
    });

    it("keeps the confirm answer during the same flash", async () => {
        const guard = new QuitGuard();
        guard.applyStatusChange(firmwareStatusChange(state("ready"), state("handoff")));
        guard.applyStatusChange(firmwareStatusChange(state("handoff"), state("writing")));
        await expect(guard.confirm(async () => true)).resolves.toBe(true);
        // A second busy-keeping transition must not reset confirmation.
        guard.applyStatusChange(firmwareStatusChange(state("writing"), state("returning")));
        expect(guard.isConfirmed()).toBe(true);
        expect(guard.isBlocking()).toBe(false);
    });

    it("ignores a status change that is not busy", () => {
        const guard = new QuitGuard();
        guard.applyStatusChange(firmwareStatusChange(state("idle"), state("ready")));
        expect(guard.isBlocking()).toBe(false);
        expect(guard.isConfirmed()).toBe(false);
    });
});
