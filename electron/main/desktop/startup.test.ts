import { describe, expect, it, vi } from "vitest";
import { HIDDEN_FLAG, acquireSingleInstance, appUserModelId, parseStartHidden } from "./startup";

describe("desktop startup", () => {
    it("parses --hidden from argv", () => {
        expect(parseStartHidden(["/app", "."])).toBe(false);
        expect(parseStartHidden(["/app", ".", HIDDEN_FLAG])).toBe(true);
        expect(parseStartHidden(["--hidden=1"])).toBe(false);
    });

    it("acquires the lock and forwards second-instance to showWindow", () => {
        const listeners: Array<() => void> = [];
        const port = {
            requestLock: vi.fn(() => true),
            quit: vi.fn(),
            onSecondInstance: vi.fn((listener: () => void) => listeners.push(listener)),
        };
        const showWindow = vi.fn();

        expect(acquireSingleInstance(port, showWindow)).toBe(true);
        expect(port.requestLock).toHaveBeenCalledTimes(1);
        expect(port.onSecondInstance).toHaveBeenCalledTimes(1);
        expect(port.quit).not.toHaveBeenCalled();

        listeners[0]!();
        expect(showWindow).toHaveBeenCalledTimes(1);
    });

    it("quits without registering or showing when another instance holds the lock", () => {
        const port = {
            requestLock: vi.fn(() => false),
            quit: vi.fn(),
            onSecondInstance: vi.fn(),
        };
        const showWindow = vi.fn();

        expect(acquireSingleInstance(port, showWindow)).toBe(false);
        expect(port.quit).toHaveBeenCalledTimes(1);
        expect(port.onSecondInstance).not.toHaveBeenCalled();
        expect(showWindow).not.toHaveBeenCalled();
    });

    it("uses the packaged appId for packaged builds", () => {
        expect(appUserModelId(true)).toBe("com.lucyd.lucyddeck");
    });

    it("uses a separate identity for dev builds", () => {
        expect(appUserModelId(false)).toBe("com.lucyd.lucyddeck.dev");
        expect(appUserModelId(false)).not.toBe(appUserModelId(true));
    });
});
