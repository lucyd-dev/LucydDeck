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
        const start = session.indexOf("export interface FirmwareSession");
        const end = session.indexOf("export interface FirmwareSessionOptions");
        expect(start).toBeGreaterThanOrEqual(0);
        expect(end).toBeGreaterThan(start);
        const iface = session.slice(start, end);
        expect(iface).toMatch(/state\(\): Promise<FirmwareState>/);
        expect(iface).toMatch(/check\(request\?: FirmwareCheckRequest\)/);
        expect(iface.match(/start\(/g)).toHaveLength(2);
        expect(iface).toMatch(/cancel\(\): Promise<FirmwareState>/);
        expect(iface).toMatch(/retry\(\): Promise<FirmwareState>/);
        expect(iface).not.toMatch(
            /\b(isBusy|isActive|refreshDeckInfo|checkForUpdate|selectLocal|flashLocal|update)\b/,
        );
    });

    it("drives the quit guard from transitions, not a phase string", () => {
        const main = read("electron/main.ts");
        expect(main).not.toContain("state.phase");
        expect(main).not.toContain(".isBusy(");
        expect(main).not.toContain("FirmwareService");
        expect(main).toContain("onTransition: (change) => quitGuard.applyStatusChange(change)");
        expect(main).toContain("quitDuringFlashDialog");
        const coordinator = read("electron/main/desktop/QuitCoordinator.ts");
        expect(coordinator).toContain("quitGuard.isBlocking()");

        const guard = read("electron/main/services/flash/QuitGuard.ts");
        expect(guard).toContain("applyStatusChange");
        expect(guard).not.toContain("phase");
    });

    it("keeps stage modules free of Electron, electron-log and release-adapter runtime imports", () => {
        for (const file of [
            "ImageStage.ts",
            "ReleaseStage.ts",
            "FlashSession.ts",
            "ReturnStage.ts",
            "DeckInfoReader.ts",
            "errors.ts",
            "CancelScope.ts",
            "types.ts",
            "logger.ts",
        ]) {
            const source = read(`electron/main/services/firmware/${file}`);
            expect(source, file).not.toContain("electron-log");
            expect(source, file).not.toMatch(
                /^\s*import\s+(?!type\s)[^;]*from\s+["'](?:electron|electron-log\/main|\.\.\/ReleaseSource)["']/m,
            );
        }
    });

    it("maps the six IPC channels to the five session methods", () => {
        const register = read("electron/main/ipc/register.ts");
        expect(register).toContain(
            'import type { FirmwareSession } from "../services/firmware/FirmwareSession"',
        );
        expect(register).toContain("[channels.firmware.getState]: () => firmware.state()");
        expect(register).toContain(
            "[channels.firmware.check]: (request) => firmware.check(request ?? {})",
        );
        expect(register).toContain(
            '[channels.firmware.update]: () => firmware.start({ kind: "release" })',
        );
        expect(register).toMatch(
            /firmware\.start\(\{\s*\.\.\.\(request \?\? \{\}\),\s*kind: "local"\s*\}\)/,
        );
        expect(register).toContain("[channels.firmware.retry]: () => firmware.retry()");
        expect(register).toContain("[channels.firmware.cancel]: () => firmware.cancel()");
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
