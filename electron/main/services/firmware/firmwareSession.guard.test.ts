import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../../../..");

function read(relative: string): string {
    return fs.readFileSync(path.join(root, relative), "utf8");
}

describe("firmware session wiring guards", () => {
    it("keeps the old god object and its ten entry points gone", () => {
        expect(fs.existsSync(path.join(root, "electron/main/services/FirmwareService.ts"))).toBe(
            false,
        );
        const session = read("electron/main/services/firmware/FirmwareSession.ts");
        expect(session).toContain("export interface FirmwareSession");
        expect(session).toContain("state(): Promise<FirmwareState>");
        expect(session).toContain("check(request?: FirmwareCheckRequest)");
        expect(session).toContain('start(request: { kind: "release" })');
        expect(session).toContain("cancel(): Promise<FirmwareState>");
        expect(session).toContain("retry(): Promise<FirmwareState>");
        expect(session).not.toContain("isBusy()");
        expect(session).not.toContain("isActive()");
    });

    it("drives the quit guard from transitions, not a phase string", () => {
        const main = read("electron/main.ts");
        expect(main).not.toContain("state.phase");
        expect(main).not.toContain(".isBusy(");
        expect(main).not.toContain("FirmwareService");
        expect(main).toContain("onTransition: (change) => quitGuard.applyStatusChange(change)");
        expect(main).toContain("quitGuard.isBlocking()");
        expect(main).toContain("quitDuringFlashDialog");

        const guard = read("electron/main/services/flash/QuitGuard.ts");
        expect(guard).toContain("applyStatusChange");
        expect(guard).not.toContain("phase");
    });

    it("maps the six IPC channels to the five session methods", () => {
        const register = read("electron/main/ipc/register.ts");
        expect(register).toContain(
            'import type { FirmwareSession } from "../services/firmware/FirmwareSession"',
        );
        expect(register).toContain("data: await firmware.state()");
        expect(register).toContain("data: await firmware.check(request ?? {})");
        expect(register).toContain('data: await firmware.start({ kind: "release" })');
        expect(register).toContain(
            'data: await firmware.start({ kind: "local", ...(request ?? {}) })',
        );
        expect(register).toContain("data: await firmware.retry()");
        expect(register).toContain("data: await firmware.cancel()");
        expect(register).not.toContain("refreshDeckInfo");
        expect(register).not.toContain("checkForUpdate");
        expect(register).not.toContain("flashLocal(");
    });

    it("keeps the shared status projection as the one source for busy and blocked copy", () => {
        const presentation = read("shared/firmwarePresentation.ts");
        expect(presentation).toContain("export function firmwareStatus");
        expect(presentation).toContain("export function firmwareStatusChange");
        expect(presentation).toContain("FIRMWARE_UPDATE_RUNNING_NOTE");
        expect(presentation).toContain("FIRMWARE_DECK_WRITE_BLOCKED");
        expect(presentation).toContain("FIRMWARE_SYNC_BLOCKED_HINT");
        expect(presentation).toContain("quitDuringFlashDialog");

        const main = read("electron/main.ts");
        expect(main).toContain("@shared/firmwarePresentation");
    });
});
