import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const AUTOSTART_DESKTOP_FILE = "lucyddeck.desktop";
export const AUTOSTART_ALLOW_DEV_ENV = "LUCYD_AUTOSTART_ALLOW_DEV";

/**
 * OS sign-in registration is opt-out for development and isolated test runs:
 * unpackaged runs and runs with `LUCYD_DECK_DATA_DIR` never touch the user's
 * real autostart/login item unless `LUCYD_AUTOSTART_ALLOW_DEV=1` is set. A
 * normal packaged launch stays enabled by default.
 */
export function autostartRegistrationAllowed(input: {
    packaged: boolean;
    env?: Record<string, string | undefined>;
}): boolean {
    const env = input.env ?? process.env;
    if (env[AUTOSTART_ALLOW_DEV_ENV]?.trim() === "1") {
        return true;
    }
    if (!input.packaged) {
        return false;
    }
    if (env.LUCYD_DECK_DATA_DIR?.trim()) {
        return false;
    }
    return true;
}

export interface AutostartLog {
    info(message: string): void;
    warn(message: string): void;
}

export interface AutostartLaunchInput {
    platform?: NodeJS.Platform;
    packaged: boolean;
    env?: Record<string, string | undefined>;
    execPath?: string;
    appPath?: string;
}

export interface AutostartLaunchTarget {
    path: string;
    args: string[];
}

/**
 * Where the login start should launch: the AppImage on Linux when present,
 * the packaged executable otherwise; development runs point the Electron
 * binary at this app folder.
 */
export function resolveAutostartLaunch(input: AutostartLaunchInput): AutostartLaunchTarget {
    const platform = input.platform ?? process.platform;
    const env = input.env ?? process.env;
    const execPath = input.execPath ?? process.execPath;
    const appPath = input.appPath ?? process.cwd();
    if (platform === "linux") {
        const appImage = env.APPIMAGE?.trim();
        if (appImage) {
            return { path: appImage, args: ["--hidden"] };
        }
        if (input.packaged) {
            return { path: execPath, args: ["--hidden"] };
        }
        return { path: execPath, args: [appPath, "--hidden"] };
    }
    if (platform === "win32") {
        if (input.packaged) {
            return { path: execPath, args: ["--hidden"] };
        }
        return { path: execPath, args: [appPath, "--hidden"] };
    }
    return { path: execPath, args: ["--hidden"] };
}

/**
 * Quote one Desktop Entry Exec argument. Arguments with characters outside the
 * safe set are double-quoted and the characters the spec treats specially
 * inside double quotes are escaped; percent signs become field-code escapes.
 */
export function quoteDesktopExecArg(arg: string): string {
    const escaped = arg.replace(/%/g, "%%");
    if (escaped !== "" && /^[A-Za-z0-9_./:@+=,-]+$/.test(escaped)) {
        return escaped;
    }
    return `"${escaped.replace(/(["`$\\])/g, "\\$1")}"`;
}

export function buildDesktopEntry(command: readonly string[]): string {
    const exec = command.map(quoteDesktopExecArg).join(" ");
    return [
        "[Desktop Entry]",
        "Type=Application",
        "Name=LucydDeck",
        `Exec=${exec}`,
        "Terminal=false",
        "X-GNOME-Autostart-enabled=true",
        "",
    ].join("\n");
}

export interface LoginItemSettings {
    openAtLogin: boolean;
    path: string;
    args: string[];
}

/** Thin Windows login-item port; `main.ts` maps it to Electron's app API. */
export interface LoginItemPort {
    setLoginItem(settings: LoginItemSettings): void;
}

export interface AutostartOptions {
    /** Required: whether this is a packaged build (main passes `app.isPackaged`). */
    packaged: boolean;
    platform?: NodeJS.Platform;
    env?: Record<string, string | undefined>;
    execPath?: string;
    appPath?: string;
    homeDir?: string;
    loginItem?: LoginItemPort;
    log?: AutostartLog;
}

/**
 * Register or remove the app's sign-in entry. Linux writes the XDG autostart
 * `.desktop` file; Windows delegates to a thin login-item port. Both paths are
 * idempotent so the app can reconcile the stored preference on every start.
 */
export class Autostart {
    private readonly platform: NodeJS.Platform;
    private readonly packaged: boolean;
    private readonly env: Record<string, string | undefined>;
    private readonly execPath: string;
    private readonly appPath: string;
    private readonly homeDir: string;
    private readonly loginItem?: LoginItemPort;
    private readonly log: AutostartLog;
    private readonly osRegistrationAllowed: boolean;

    constructor(options: AutostartOptions) {
        this.platform = options.platform ?? process.platform;
        this.packaged = options.packaged;
        this.env = options.env ?? process.env;
        this.execPath = options.execPath ?? process.execPath;
        this.appPath = options.appPath ?? process.cwd();
        this.homeDir = options.homeDir ?? os.homedir();
        this.loginItem = options.loginItem;
        this.log = options.log ?? { info: () => undefined, warn: () => undefined };
        this.osRegistrationAllowed = autostartRegistrationAllowed({
            packaged: this.packaged,
            env: this.env,
        });
    }

    /** Linux XDG autostart file path (`$XDG_CONFIG_HOME` or `~/.config`). */
    desktopFilePath(): string {
        const configHome =
            this.env.XDG_CONFIG_HOME && this.env.XDG_CONFIG_HOME.trim() !== ""
                ? this.env.XDG_CONFIG_HOME
                : path.join(this.homeDir, ".config");
        return path.join(path.resolve(configHome), "autostart", AUTOSTART_DESKTOP_FILE);
    }

    /** Apply the desired state; callable on every start. */
    reconcile(enabled: boolean): void {
        this.apply(enabled);
    }

    setEnabled(enabled: boolean): void {
        this.apply(enabled);
    }

    enable(): void {
        this.apply(true);
    }

    disable(): void {
        this.apply(false);
    }

    private apply(enabled: boolean): void {
        if (!this.osRegistrationAllowed) {
            this.log.info(
                `[autostart] skipped OS registration for ${enabled ? "enable" : "disable"} (development or isolated data dir; set ${AUTOSTART_ALLOW_DEV_ENV}=1 to allow)`,
            );
            return;
        }
        if (this.platform === "win32") {
            this.applyWindows(enabled);
            return;
        }
        if (this.platform === "linux") {
            this.applyLinux(enabled);
            return;
        }
        // macOS and other platforms stay outside this wave; nothing changes.
    }

    private launchTarget(): AutostartLaunchTarget {
        return resolveAutostartLaunch({
            platform: this.platform,
            packaged: this.packaged,
            env: this.env,
            execPath: this.execPath,
            appPath: this.appPath,
        });
    }

    private applyLinux(enabled: boolean): void {
        const file = this.desktopFilePath();
        try {
            if (!enabled) {
                if (fs.existsSync(file)) {
                    fs.rmSync(file, { force: true });
                    this.log.info(`[autostart] disabled: removed ${file}`);
                }
                return;
            }
            const target = this.launchTarget();
            const content = buildDesktopEntry([target.path, ...target.args]);
            if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === content) {
                return;
            }
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, content, { encoding: "utf8", mode: 0o644 });
            this.log.info(`[autostart] enabled: wrote ${file}`);
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            this.log.warn(`[autostart] could not update ${file}: ${detail}`);
            throw new Error("Could not update the sign-in setting.", { cause: error });
        }
    }

    private applyWindows(enabled: boolean): void {
        if (!this.loginItem) {
            this.log.warn("[autostart] Windows login item port is not configured");
            throw new Error("Could not update the sign-in setting.");
        }
        try {
            const target = this.launchTarget();
            this.loginItem.setLoginItem({
                openAtLogin: enabled,
                path: target.path,
                args: target.args,
            });
            this.log.info(`[autostart] ${enabled ? "enabled" : "disabled"} login item`);
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            this.log.warn(`[autostart] could not update the login item: ${detail}`);
            throw new Error("Could not update the sign-in setting.", { cause: error });
        }
    }
}
