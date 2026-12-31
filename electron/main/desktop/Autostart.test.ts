import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    AUTOSTART_ALLOW_DEV_ENV,
    AUTOSTART_DESKTOP_FILE,
    Autostart,
    autostartRegistrationAllowed,
    buildDesktopEntry,
    quoteDesktopExecArg,
    resolveAutostartLaunch,
} from "./Autostart";

const tempDirs: string[] = [];

function tempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lucyddeck-autostart-test-"));
    tempDirs.push(dir);
    return dir;
}

afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

describe("Autostart Linux desktop entry", () => {
    let configHome: string;

    beforeEach(() => {
        configHome = tempDir();
    });

    function linuxAutostart(overrides: Partial<ConstructorParameters<typeof Autostart>[0]> = {}) {
        return new Autostart({
            packaged: true,
            platform: "linux",
            env: { XDG_CONFIG_HOME: configHome },
            homeDir: tempDir(),
            execPath: "/opt/LucydDeck/lucyddeck",
            appPath: "/opt/LucydDeck/resources/app.asar",
            ...overrides,
        });
    }

    it("writes the XDG desktop file with Exec, --hidden and the required fields", () => {
        const autostart = linuxAutostart();
        const file = path.join(configHome, "autostart", AUTOSTART_DESKTOP_FILE);
        expect(autostart.desktopFilePath()).toBe(file);

        autostart.enable();

        expect(fs.readFileSync(file, "utf8")).toBe(
            [
                "[Desktop Entry]",
                "Type=Application",
                "Name=LucydDeck",
                "Exec=/opt/LucydDeck/lucyddeck --hidden",
                "Terminal=false",
                "X-GNOME-Autostart-enabled=true",
                "",
            ].join("\n"),
        );
    });

    it("uses APPIMAGE for AppImage builds and quotes paths containing spaces", () => {
        const autostart = linuxAutostart({
            env: {
                XDG_CONFIG_HOME: configHome,
                APPIMAGE: "/home/lucyd/My Apps/LucydDeck.AppImage",
            },
        });
        autostart.enable();

        const content = fs.readFileSync(autostart.desktopFilePath(), "utf8");
        expect(content).toContain('Exec="/home/lucyd/My Apps/LucydDeck.AppImage" --hidden');
        expect(content).not.toContain("/opt/LucydDeck");
    });

    it("starts the Electron binary with the app folder in development with opt-in", () => {
        const autostart = linuxAutostart({
            packaged: false,
            env: {
                XDG_CONFIG_HOME: configHome,
                [AUTOSTART_ALLOW_DEV_ENV]: "1",
            },
            execPath: "/repo/node_modules/electron/dist/electron",
            appPath: "/home/lucyd/Code/My Deck",
        });
        autostart.enable();

        const content = fs.readFileSync(autostart.desktopFilePath(), "utf8");
        expect(content).toContain(
            'Exec=/repo/node_modules/electron/dist/electron "/home/lucyd/Code/My Deck" --hidden',
        );
    });

    it("does not touch the real or isolated autostart folder in development by default", () => {
        const home = tempDir();
        const logs: string[] = [];
        const autostart = new Autostart({
            packaged: false,
            platform: "linux",
            env: { XDG_CONFIG_HOME: configHome, HOME: home },
            homeDir: home,
            execPath: "/repo/node_modules/electron/dist/electron",
            appPath: "/repo",
            log: {
                info: (message) => logs.push(message),
                warn: (message) => logs.push(message),
            },
        });
        const file = autostart.desktopFilePath();

        autostart.reconcile(true);
        autostart.setEnabled(true);
        autostart.disable();

        expect(fs.existsSync(file)).toBe(false);
        expect(fs.existsSync(path.join(home, ".config", "autostart"))).toBe(false);
        expect(logs.join(" ")).toContain("skipped OS registration");
    });

    it("does not touch the OS autostart entry when LUCYD_DECK_DATA_DIR is set unless opted in", () => {
        const isolatedFile = linuxAutostart({
            packaged: true,
            env: { XDG_CONFIG_HOME: configHome, LUCYD_DECK_DATA_DIR: "/tmp/test-data" },
        });
        isolatedFile.enable();
        isolatedFile.disable();
        expect(fs.existsSync(isolatedFile.desktopFilePath())).toBe(false);

        const optedIn = linuxAutostart({
            packaged: true,
            env: {
                XDG_CONFIG_HOME: configHome,
                LUCYD_DECK_DATA_DIR: "/tmp/test-data",
                [AUTOSTART_ALLOW_DEV_ENV]: "1",
            },
        });
        optedIn.enable();
        expect(fs.readFileSync(optedIn.desktopFilePath(), "utf8")).toContain("Exec=");
    });

    it("disables, reconciles and stays idempotent", () => {
        const autostart = linuxAutostart();
        const file = autostart.desktopFilePath();

        autostart.disable();
        expect(fs.existsSync(file)).toBe(false);

        autostart.reconcile(true);
        expect(fs.existsSync(file)).toBe(true);
        const first = fs.readFileSync(file, "utf8");
        autostart.reconcile(true);
        autostart.enable();
        expect(fs.readFileSync(file, "utf8")).toBe(first);

        autostart.setEnabled(false);
        expect(fs.existsSync(file)).toBe(false);
        autostart.disable();
        expect(fs.existsSync(file)).toBe(false);
    });

    it("falls back to ~/.config when XDG_CONFIG_HOME is absent", () => {
        const home = tempDir();
        const autostart = new Autostart({
            packaged: true,
            platform: "linux",
            env: {},
            homeDir: home,
            execPath: "/opt/LucydDeck/lucyddeck",
            appPath: "/opt/LucydDeck",
        });
        expect(autostart.desktopFilePath()).toBe(
            path.join(home, ".config", "autostart", AUTOSTART_DESKTOP_FILE),
        );
    });

    it("throws a user-facing error when the file cannot be written", () => {
        const blocked = path.join(tempDir(), "not-a-directory");
        fs.writeFileSync(blocked, "file");
        const autostart = linuxAutostart({ env: { XDG_CONFIG_HOME: blocked } });
        const warnings: string[] = [];
        const service = new Autostart({
            packaged: true,
            platform: "linux",
            env: { XDG_CONFIG_HOME: blocked },
            homeDir: tempDir(),
            execPath: "/opt/LucydDeck/lucyddeck",
            appPath: "/opt/LucydDeck",
            log: { info: () => undefined, warn: (message) => warnings.push(message) },
        });
        expect(autostart.desktopFilePath()).toContain(blocked);
        expect(() => service.enable()).toThrow("Could not update the sign-in setting.");
        expect(warnings[0]).toContain("[autostart]");
    });
});

describe("Autostart quoting and command resolution", () => {
    it("quotes reserved and whitespace characters and escapes percent field codes", () => {
        expect(quoteDesktopExecArg("--hidden")).toBe("--hidden");
        expect(quoteDesktopExecArg("/opt/LucydDeck/app")).toBe("/opt/LucydDeck/app");
        expect(quoteDesktopExecArg("/opt/My Deck/app")).toBe('"/opt/My Deck/app"');
        expect(quoteDesktopExecArg('a"b$c\\d`e')).toBe('"a\\"b\\$c\\\\d\\`e"');
        expect(quoteDesktopExecArg("100%/app")).toBe('"100%%/app"');
        expect(buildDesktopEntry(["/opt/My Deck/app", "--hidden"])).toContain(
            'Exec="/opt/My Deck/app" --hidden',
        );
    });

    it("resolves packaged, AppImage and development launch targets", () => {
        expect(
            resolveAutostartLaunch({
                platform: "linux",
                packaged: true,
                env: { APPIMAGE: "/tmp/LucydDeck.AppImage" },
                execPath: "/usr/bin/lucyddeck",
                appPath: "/app",
            }),
        ).toEqual({ path: "/tmp/LucydDeck.AppImage", args: ["--hidden"] });
        expect(
            resolveAutostartLaunch({
                platform: "linux",
                packaged: true,
                env: {},
                execPath: "/usr/bin/lucyddeck",
                appPath: "/app",
            }),
        ).toEqual({ path: "/usr/bin/lucyddeck", args: ["--hidden"] });
        expect(
            resolveAutostartLaunch({
                platform: "linux",
                packaged: false,
                env: {},
                execPath: "/repo/electron",
                appPath: "/repo/app",
            }),
        ).toEqual({ path: "/repo/electron", args: ["/repo/app", "--hidden"] });
    });
});

describe("Autostart Windows login item", () => {
    it("sets and removes the login item with --hidden for a packaged app", () => {
        const setLoginItem = vi.fn();
        const autostart = new Autostart({
            packaged: true,
            platform: "win32",
            execPath: "C:\\Program Files\\LucydDeck\\LucydDeck.exe",
            appPath: "C:\\Program Files\\LucydDeck\\resources\\app.asar",
            loginItem: { setLoginItem },
        });

        autostart.reconcile(true);
        autostart.setEnabled(false);

        expect(setLoginItem.mock.calls).toEqual([
            [
                {
                    openAtLogin: true,
                    path: "C:\\Program Files\\LucydDeck\\LucydDeck.exe",
                    args: ["--hidden"],
                },
            ],
            [
                {
                    openAtLogin: false,
                    path: "C:\\Program Files\\LucydDeck\\LucydDeck.exe",
                    args: ["--hidden"],
                },
            ],
        ]);
    });

    it("passes the app folder as an argument in development with opt-in", () => {
        const setLoginItem = vi.fn();
        const autostart = new Autostart({
            packaged: false,
            platform: "win32",
            env: { [AUTOSTART_ALLOW_DEV_ENV]: "1" },
            execPath: "C:\\repo\\node_modules\\electron\\dist\\electron.exe",
            appPath: "C:\\repo",
            loginItem: { setLoginItem },
        });

        autostart.enable();

        expect(setLoginItem).toHaveBeenCalledWith({
            openAtLogin: true,
            path: "C:\\repo\\node_modules\\electron\\dist\\electron.exe",
            args: ["C:\\repo", "--hidden"],
        });
    });

    it("skips Windows login item writes in development and isolated data dir by default", () => {
        const setLoginItem = vi.fn();
        const dev = new Autostart({
            packaged: false,
            platform: "win32",
            execPath: "C:\\repo\\node_modules\\electron\\dist\\electron.exe",
            appPath: "C:\\repo",
            loginItem: { setLoginItem },
        });
        dev.reconcile(true);
        dev.setEnabled(false);

        const isolated = new Autostart({
            packaged: true,
            platform: "win32",
            env: { LUCYD_DECK_DATA_DIR: "C:\\Temp\\lucyddeck-test" },
            execPath: "C:\\Program Files\\LucydDeck\\LucydDeck.exe",
            appPath: "C:\\Program Files\\LucydDeck\\resources\\app.asar",
            loginItem: { setLoginItem },
        });
        isolated.reconcile(true);

        expect(setLoginItem).not.toHaveBeenCalled();
    });

    it("applies the registration guard only to dev and isolated runs", () => {
        expect(autostartRegistrationAllowed({ packaged: false, env: {} })).toBe(false);
        expect(
            autostartRegistrationAllowed({
                packaged: false,
                env: { [AUTOSTART_ALLOW_DEV_ENV]: "1" },
            }),
        ).toBe(true);
        expect(autostartRegistrationAllowed({ packaged: true, env: {} })).toBe(true);
        expect(
            autostartRegistrationAllowed({
                packaged: true,
                env: { LUCYD_DECK_DATA_DIR: "/tmp/data" },
            }),
        ).toBe(false);
        expect(
            autostartRegistrationAllowed({
                packaged: true,
                env: {
                    LUCYD_DECK_DATA_DIR: "/tmp/data",
                    [AUTOSTART_ALLOW_DEV_ENV]: "1",
                },
            }),
        ).toBe(true);
        expect(
            autostartRegistrationAllowed({
                packaged: true,
                env: { LUCYD_DECK_DATA_DIR: "   " },
            }),
        ).toBe(true);
    });

    it("reports a missing or failing login-item port", () => {
        const missing = new Autostart({ packaged: true, platform: "win32" });
        expect(() => missing.enable()).toThrow("Could not update the sign-in setting.");

        const failing = new Autostart({
            packaged: true,
            platform: "win32",
            loginItem: {
                setLoginItem: () => {
                    throw new Error("access denied");
                },
            },
        });
        expect(() => failing.disable()).toThrow("Could not update the sign-in setting.");
    });
});
