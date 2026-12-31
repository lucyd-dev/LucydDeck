#!/usr/bin/env node
// ---------------------------------------------------------------------------
// One-command firmware flash for the deck in WSL.
//
// Flow: validate image -> find the deck's ROM port or hand off from app HID ->
// esptool CLI write-flash at 0x10000 -> verify hash -> boot back into the app.
// One OpenOCD reset recovery is attempted when the first handshake fails.
// ---------------------------------------------------------------------------

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import {
    APP_RETURN_TIMEOUT_MS,
    APP_SLOT_ADDRESS,
    BOOT_RESET_TIMEOUT_MS,
    FLASH_TIMEOUT_MS,
    HID_ACK_TIMEOUT_MS,
    HID_DEVICE_ACK,
    HID_DEVICE_ERROR,
    HID_ERROR_NO_TRANSFER,
    HID_ERROR_SEQUENCE,
    HID_ERROR_UNKNOWN_COMMAND,
    HID_EVENT_ACTION,
    HID_EVENT_ACTIVE_STATE,
    HID_HOST_ENTER_BOOTLOADER,
    HID_HOST_FILE_CANCEL,
    HID_HOST_RESET_SEQUENCE,
    RECOVERY_PORT_TIMEOUT_MS,
    RECOVERY_TIMEOUT_MS,
    ROM_WAIT_TIMEOUT_MS,
    USAGE,
    buildEsptoolBootArgs,
    buildEsptoolFlashArgs,
    buildHidReport,
    buildOpenOcdArgs,
    buildOpenOcdBootArgs,
    classifyFlashFailure,
    describeHidError,
    findRomPortCandidates,
    formatDuration,
    formatKiB,
    nextFlashFailureAction,
    normalizeSerial,
    parseArgs,
    parseHidFrame,
    pollUntil,
    readPortIdentity,
    selectDeckHid,
    selectRomCandidate,
    tailLines,
    validateFirmwareFile,
    verifyFlashResult,
    waitForRomPortAfterReset,
    waitForRomSelection,
} from "./lib/flashDeck.mjs";

let cachedNodeHid = null;

function loadNodeHid() {
    if (cachedNodeHid === null) {
        const require = createRequire(import.meta.url);
        cachedNodeHid = require("node-hid");
    }
    return cachedNodeHid;
}

export function isMain(moduleUrl, argv1 = process.argv[1]) {
    if (!argv1) {
        return false;
    }
    try {
        return path.resolve(argv1) === fileURLToPath(moduleUrl);
    } catch {
        return false;
    }
}

function resolveEsptool(env = process.env) {
    if (env.ESPTOOL) {
        return env.ESPTOOL;
    }
    const candidate = path.join(os.homedir(), ".platformio", "penv", "bin", "esptool");
    return fs.existsSync(candidate) ? candidate : "esptool";
}

function resolveOpenOcd(env = process.env) {
    if (env.OPENOCD) {
        return env.OPENOCD;
    }
    const candidate = path.join(
        os.homedir(),
        ".platformio",
        "packages",
        "tool-openocd-esp32",
        "bin",
        "openocd",
    );
    return fs.existsSync(candidate) ? candidate : "openocd";
}

function resolveOpenOcdScripts(env = process.env) {
    if (env.OPENOCD_SCRIPTS) {
        return env.OPENOCD_SCRIPTS;
    }
    return path.join(
        os.homedir(),
        ".platformio",
        "packages",
        "tool-openocd-esp32",
        "share",
        "openocd",
        "scripts",
    );
}

function checkExecutable(command, label, hint) {
    if (!command.includes(path.sep)) {
        return;
    }
    try {
        fs.accessSync(command, fs.constants.X_OK);
    } catch {
        throw new Error(`${label} is not executable or missing at ${command}. ${hint}`);
    }
}

/**
 * Spawn one process, stream its output and enforce a timeout with SIGTERM
 * followed by SIGKILL. Injectable spawn/kill/streams keep it unit-testable.
 */
export function runProcess(
    command,
    args,
    {
        timeoutMs,
        label,
        spawnImpl = spawn,
        stdout = process.stdout,
        stderr = process.stderr,
        platform = process.platform,
        killImpl = process.kill,
        hardKillDelayMs = 3000,
        signalSource = process,
    },
) {
    return new Promise((resolve) => {
        let child;
        const detached = platform !== "win32";
        try {
            child = spawnImpl(command, args, {
                stdio: ["ignore", "pipe", "pipe"],
                detached,
            });
        } catch (error) {
            resolve({
                exitCode: null,
                signal: null,
                timedOut: false,
                output: "",
                spawnError: error,
            });
            return;
        }

        let output = "";
        let timedOut = false;
        let interrupted = null;
        let settled = false;
        let hardKillTimer = null;
        let signalHardKillTimer = null;
        const signalListeners = [];

        const signalChild = (signal) => {
            if (
                detached &&
                typeof child.pid === "number" &&
                child.pid > 0 &&
                typeof killImpl === "function"
            ) {
                try {
                    killImpl(-child.pid, signal);
                    return;
                } catch (error) {
                    if (error !== null && typeof error === "object" && error.code === "ESRCH") {
                        return;
                    }
                }
            }
            try {
                child.kill(signal);
            } catch {
                // Already gone.
            }
        };

        const finish = (result) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timeoutTimer);
            if (hardKillTimer !== null) {
                clearTimeout(hardKillTimer);
            }
            if (signalHardKillTimer !== null) {
                clearTimeout(signalHardKillTimer);
            }
            for (const [source, signal, handler] of signalListeners) {
                if (typeof source.off === "function") {
                    source.off(signal, handler);
                } else if (typeof source.removeListener === "function") {
                    source.removeListener(signal, handler);
                }
            }
            resolve(result);
        };

        // Forward terminal signals to the whole child process group so esptool
        // or OpenOCD cannot survive as an orphan, then wait for it to close.
        const onSignal = (signal) => {
            if (interrupted === null) {
                interrupted = signal;
            }
            signalChild(signal);
            if (signalHardKillTimer === null) {
                signalHardKillTimer = setTimeout(() => {
                    signalChild("SIGKILL");
                }, hardKillDelayMs);
            }
        };
        if (platform !== "win32" && typeof signalSource?.on === "function") {
            for (const signal of ["SIGINT", "SIGTERM"]) {
                const handler = () => onSignal(signal);
                signalSource.on(signal, handler);
                signalListeners.push([signalSource, signal, handler]);
            }
        }

        const timeoutTimer = setTimeout(() => {
            timedOut = true;
            stderr.write(
                `\n[${label}] no completion after ${formatDuration(timeoutMs)}; killing process\n`,
            );
            signalChild("SIGTERM");
            hardKillTimer = setTimeout(() => {
                signalChild("SIGKILL");
            }, hardKillDelayMs);
        }, timeoutMs);

        const forward = (chunk, stream) => {
            output += chunk.toString("utf8");
            stream.write(chunk);
        };
        child.stdout.on("data", (chunk) => forward(chunk, stdout));
        child.stderr.on("data", (chunk) => forward(chunk, stderr));
        child.on("error", (error) => {
            finish({
                exitCode: null,
                signal: null,
                timedOut,
                output,
                spawnError: error,
            });
        });
        child.on("close", (code, signal) => {
            finish({ exitCode: code, signal, timedOut, interrupted, output });
        });
    });
}

function handoffHint() {
    return "Close the deck app and any serial monitor before running this script.";
}

function enterHandoffError(error, hint) {
    if (error.hidErrorCode === HID_ERROR_UNKNOWN_COMMAND) {
        return new Error(
            "This deck's firmware predates CMD_ENTER_BOOTLOADER (0x05). " +
                "Do the one-time PlatformIO bootstrap flash described in docs/wsl-usb.md.",
            { cause: error },
        );
    }
    if (error.hidErrorCode !== undefined) {
        return new Error(
            `The deck rejected CMD_ENTER_BOOTLOADER: ${describeHidError(error.hidErrorCode)}. ${hint}`,
            { cause: error },
        );
    }
    return new Error(`HID handshake failed: CMD_ENTER_BOOTLOADER ${error.message}. ${hint}`, {
        cause: error,
    });
}

/**
 * Ask the running deck app to restart into the ROM bootloader.
 *
 * Sends CMD_RESET_SEQUENCE, cancels any open transfer (best effort) and
 * CMD_ENTER_BOOTLOADER. An ERR_SEQUENCE on enter is retried once after another
 * reset with continued sequence numbers; definitive device errors abort at once.
 */
export async function enterBootloaderViaHid({
    listHidDevices,
    openHidDevice,
    logger = console,
    ackTimeoutMs = HID_ACK_TIMEOUT_MS,
} = {}) {
    const devices = await listHidDevices();
    const descriptor = selectDeckHid(devices);
    if (descriptor === null || typeof descriptor.path !== "string") {
        throw new Error(
            "No LucydDeck app HID interface (303a:1001, usage 0xff00/0x01) found. " +
                "Check that the deck is attached to WSL (usbipd attach --wsl --auto-attach --busid <busid>) " +
                "or pass --port <rom-port> when it is already in the bootloader. " +
                handoffHint(),
        );
    }

    logger.log(`[hid] opening ${descriptor.path} (${descriptor.product ?? "LucydDeck"})`);
    const device = await openHidDevice(descriptor.path);
    let sequence = 0;
    let pending = null;

    const onData = (raw) => {
        const { opcode, payload } = parseHidFrame(new Uint8Array(raw));
        if (opcode === HID_EVENT_ACTION || opcode === HID_EVENT_ACTIVE_STATE) {
            return;
        }
        if (pending === null || (opcode !== HID_DEVICE_ACK && opcode !== HID_DEVICE_ERROR)) {
            return;
        }
        const entry = pending;
        pending = null;
        if (opcode === HID_DEVICE_ERROR) {
            const code = payload[0] ?? 0;
            const error = new Error(`deck rejected command with ${describeHidError(code)}`);
            error.hidErrorCode = code;
            entry.reject(error);
            return;
        }
        entry.resolve(payload);
    };
    const onError = (error) => {
        if (pending !== null) {
            const entry = pending;
            pending = null;
            entry.reject(error);
        }
    };
    device.on("data", onData);
    device.on("error", onError);

    const send = (opcode, timeoutMs = ackTimeoutMs) => {
        return new Promise((resolve, reject) => {
            if (pending !== null) {
                reject(new Error("HID command already pending"));
                return;
            }
            sequence = (sequence + 1) & 0x7fff;
            if (sequence === 0) {
                sequence = 1;
            }
            const report = buildHidReport(opcode, sequence);
            const timer = setTimeout(() => {
                if (pending === entry) {
                    pending = null;
                    reject(
                        new Error(
                            `HID command 0x${opcode.toString(16)} timed out after ${timeoutMs} ms`,
                        ),
                    );
                }
            }, timeoutMs);
            const entry = {
                resolve: (value) => {
                    clearTimeout(timer);
                    resolve(value);
                },
                reject: (error) => {
                    clearTimeout(timer);
                    reject(error);
                },
            };
            pending = entry;
            Promise.resolve(device.write(Buffer.from(report))).catch((error) => {
                if (pending === entry) {
                    pending = null;
                    clearTimeout(timer);
                    reject(error);
                }
            });
        });
    };

    try {
        try {
            await send(HID_HOST_RESET_SEQUENCE, ackTimeoutMs);
        } catch (error) {
            if (error.hidErrorCode === HID_ERROR_UNKNOWN_COMMAND) {
                logger.warn(
                    "[hid] deck firmware predates CMD_RESET_SEQUENCE (0x04); using the running sequence",
                );
            } else if (error.hidErrorCode !== undefined) {
                throw new Error(
                    `HID handshake failed: CMD_RESET_SEQUENCE rejected with ${describeHidError(error.hidErrorCode)}. ` +
                        handoffHint(),
                    { cause: error },
                );
            } else {
                throw new Error(
                    `HID handshake failed: CMD_RESET_SEQUENCE ${error.message}. ${handoffHint()}`,
                    { cause: error },
                );
            }
        }

        try {
            await send(HID_HOST_FILE_CANCEL, ackTimeoutMs);
        } catch (error) {
            if (
                error.hidErrorCode === HID_ERROR_NO_TRANSFER ||
                error.hidErrorCode === HID_ERROR_UNKNOWN_COMMAND
            ) {
                // Nothing to cancel, or firmware predating CMD_FILE_CANCEL.
            } else if (error.hidErrorCode === HID_ERROR_SEQUENCE) {
                logger.warn(
                    "[hid] CMD_FILE_CANCEL answered ERR_SEQUENCE; resetting and retrying once",
                );
                try {
                    await send(HID_HOST_RESET_SEQUENCE, ackTimeoutMs);
                } catch (resetError) {
                    throw new Error(
                        `HID handshake failed after ERR_SEQUENCE: CMD_RESET_SEQUENCE ${resetError.message}. ` +
                            handoffHint(),
                        { cause: resetError },
                    );
                }
                try {
                    await send(HID_HOST_FILE_CANCEL, ackTimeoutMs);
                } catch (retryError) {
                    if (
                        retryError.hidErrorCode !== HID_ERROR_NO_TRANSFER &&
                        retryError.hidErrorCode !== HID_ERROR_UNKNOWN_COMMAND
                    ) {
                        logger.warn(`[hid] CMD_FILE_CANCEL warning: ${retryError.message}`);
                    }
                }
            } else {
                logger.warn(`[hid] CMD_FILE_CANCEL warning: ${error.message}`);
            }
        }

        try {
            await send(HID_HOST_ENTER_BOOTLOADER, ackTimeoutMs);
            logger.log("[hid] EnterBootloader acknowledged");
            return descriptor;
        } catch (error) {
            if (error.hidErrorCode === HID_ERROR_SEQUENCE) {
                logger.warn(
                    "[hid] EnterBootloader answered ERR_SEQUENCE; resetting the sequence baseline and retrying once",
                );
                try {
                    await send(HID_HOST_RESET_SEQUENCE, ackTimeoutMs);
                } catch (resetError) {
                    throw new Error(
                        `HID handshake failed after ERR_SEQUENCE: CMD_RESET_SEQUENCE ${resetError.message}. ` +
                            handoffHint(),
                        { cause: resetError },
                    );
                }
                try {
                    await send(HID_HOST_ENTER_BOOTLOADER, ackTimeoutMs);
                    logger.log("[hid] EnterBootloader acknowledged on retry");
                    return descriptor;
                } catch (retryError) {
                    throw enterHandoffError(retryError, handoffHint());
                }
            }
            throw enterHandoffError(error, handoffHint());
        }
    } finally {
        try {
            await device.close();
        } catch {
            // Closing a vanished HID handle can report an error; the handoff worked.
        }
    }
}

async function confirmRomPortInteractive(entry, deps) {
    if (!deps.stdin?.isTTY || !deps.stdout?.isTTY) {
        return false;
    }
    const rl = createInterface({ input: deps.stdin, output: deps.stdout });
    try {
        const answer = await rl.question(
            `Found ROM bootloader port ${entry.port} (${entry.name}) but no deck serial is known. Type yes to flash this device: `,
        );
        return /^(y|yes)$/i.test(answer.trim());
    } finally {
        rl.close();
    }
}

function recoveryWaitError(result, port) {
    switch (result.reason) {
        case "stale":
            return `Serial port ${port} did not disappear after the OpenOCD reset; refusing to reuse a possibly stale node.`;
        case "ambiguous":
            return (
                "Multiple ROM bootloader candidates appeared after the OpenOCD reset: " +
                result.candidates.map((entry) => `${entry.port} (${entry.name})`).join(", ") +
                ". Refusing to guess; pass --port <path>."
            );
        case "mismatch":
            return (
                `ROM bootloader port ${result.entry.port} (${result.entry.name}) appeared with serial ` +
                `${result.entry.serial ?? "unknown"}, not ${result.expectedSerial ?? "the expected deck"}. ` +
                "Refusing to flash a different device; pass --port <path> if it is the deck."
            );
        default:
            return (
                "The ROM bootloader port did not reappear after OpenOCD reset. " +
                "Check usbipd auto-attach for the bootloader device (303A:1001) and retry."
            );
    }
}

function signalExitCode(signal) {
    return signal === "SIGINT" ? 130 : 143;
}

async function recoverWithOpenOcd({ port, entry, deckSerial, deps, log, listCandidates }) {
    const openocd = deps.resolveOpenOcd();
    const scriptsDir = deps.resolveOpenOcdScripts();
    deps.checkExecutable(openocd, "OpenOCD", "Install PlatformIO or set OPENOCD=/path/to/openocd.");
    if (!deps.existsSync(scriptsDir)) {
        throw new Error(
            `OpenOCD scripts directory not found: ${scriptsDir}. Set OPENOCD_SCRIPTS=/path/to/scripts.`,
        );
    }

    // Sample presence and identity before the reset: the ESP32-S3 can
    // re-enumerate and udev can recreate the same /dev/ttyACMN path before
    // OpenOCD has even exited, so sampling afterwards would misclassify the
    // fresh node as stale.
    const wasPresent = deps.existsSync(port);
    const previousIdentity = wasPresent ? deps.readPortIdentity(port) : null;

    log("[recovery] resetting the ESP32-S3 through OpenOCD...");
    const args = buildOpenOcdArgs({ scriptsDir });
    const result = await deps.runProcess(openocd, args, {
        timeoutMs: RECOVERY_TIMEOUT_MS,
        label: "openocd",
    });
    if (result.interrupted) {
        const error = new Error(`Interrupted by ${result.interrupted}`);
        error.interruptedSignal = result.interrupted;
        throw error;
    }
    if (result.spawnError) {
        throw new Error(
            `Could not start OpenOCD (${openocd}): ${result.spawnError.message}. ` +
                "Set OPENOCD=/path/to/openocd.",
        );
    }
    if (result.timedOut) {
        throw new Error("OpenOCD reset timed out.");
    }
    if (result.exitCode !== 0) {
        throw new Error(
            `OpenOCD reset failed with exit code ${result.exitCode}.\n${tailLines(result.output, 6)}`,
        );
    }

    const waited = await deps.waitForRomPortAfterReset({
        port,
        name: entry?.name ?? null,
        serial: entry?.serial ?? deckSerial ?? null,
        wasPresent,
        previousIdentity,
        timeoutMs: RECOVERY_PORT_TIMEOUT_MS,
        pollMs: 100,
        exists: deps.existsSync,
        readIdentity: deps.readPortIdentity,
        listCandidates,
    });
    if (!waited.ok) {
        throw new Error(recoveryWaitError(waited, port));
    }
    log(
        `[recovery] ROM bootloader port ready: ${waited.port}` +
            (waited.entry ? ` (${waited.entry.name})` : ""),
    );
    return { port: waited.port, entry: waited.entry ?? entry };
}

async function bootToApp({ esptool, port, baud, deps, log, warn }) {
    log("[deck] clearing force-download flag and resetting into the app...");
    const result = await deps.runProcess(esptool, buildEsptoolBootArgs({ port, baud }), {
        timeoutMs: BOOT_RESET_TIMEOUT_MS,
        label: "esptool-reset",
    });
    if (result.interrupted) {
        return { app: null, resetError: null, interrupted: result.interrupted };
    }
    const resetOk = !result.spawnError && !result.timedOut && result.exitCode === 0;
    let resetError = null;
    if (!resetOk) {
        const reason = result.spawnError
            ? result.spawnError.message
            : result.timedOut
              ? "timed out"
              : `exit code ${result.exitCode}`;
        warn(
            `[deck] esptool reset failed (${reason}); trying OpenOCD fallback to clear the force-download bit and reset...`,
        );
        const openocd = deps.resolveOpenOcd();
        const scriptsDir = deps.resolveOpenOcdScripts();
        try {
            deps.checkExecutable(
                openocd,
                "OpenOCD",
                "Install PlatformIO or set OPENOCD=/path/to/openocd.",
            );
            if (!deps.existsSync(scriptsDir)) {
                throw new Error(
                    `OpenOCD scripts directory not found: ${scriptsDir}. Set OPENOCD_SCRIPTS=/path/to/scripts.`,
                );
            }
            const ocd = await deps.runProcess(openocd, buildOpenOcdBootArgs({ scriptsDir }), {
                timeoutMs: RECOVERY_TIMEOUT_MS,
                label: "openocd-boot",
            });
            if (ocd.interrupted) {
                const error = new Error(`Interrupted by ${ocd.interrupted}`);
                error.interruptedSignal = ocd.interrupted;
                throw error;
            }
            if (ocd.spawnError) {
                throw new Error(`Could not start OpenOCD (${openocd}): ${ocd.spawnError.message}.`);
            }
            if (ocd.timedOut) {
                throw new Error("OpenOCD boot fallback timed out.");
            }
            if (ocd.exitCode !== 0) {
                throw new Error(
                    `OpenOCD boot fallback failed with exit code ${ocd.exitCode}.\n${tailLines(ocd.output, 6)}`,
                );
            }
            log("[deck] OpenOCD cleared the force-download bit and reset the chip");
        } catch (error) {
            if (error?.interruptedSignal) {
                return { app: null, resetError: null, interrupted: error.interruptedSignal };
            }
            resetError = `esptool write-mem reset failed (${reason}); OpenOCD boot fallback failed: ${error.message}`;
            warn(`[deck] ${resetError}`);
        }
    }

    log(`[deck] waiting up to ${APP_RETURN_TIMEOUT_MS / 1000} s for the deck app...`);
    const returned = await pollUntil(async () => selectDeckHid(await deps.listHidDevices()), {
        timeoutMs: APP_RETURN_TIMEOUT_MS,
        pollMs: 250,
        now: deps.now,
        sleep: deps.sleep,
    });
    if (!returned.ok) {
        return { app: null, resetError };
    }
    return { app: returned.value, resetError };
}

export function createDefaultDeps(overrides = {}) {
    const stdout = overrides.stdout ?? process.stdout;
    const stderr = overrides.stderr ?? process.stderr;
    const stdin = overrides.stdin ?? process.stdin;
    const env = overrides.env ?? process.env;
    const deps = {
        stdout,
        stderr,
        stdin,
        env,
        cwd: process.cwd(),
        now: Date.now,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        spawnImpl: spawn,
        platform: process.platform,
        killImpl: process.kill,
        hardKillDelayMs: 3000,
        checkExecutable,
        validateFirmwareFile,
        resolveEsptool: () => resolveEsptool(env),
        resolveOpenOcd: () => resolveOpenOcd(env),
        resolveOpenOcdScripts: () => resolveOpenOcdScripts(env),
        listHidDevices: async () => loadNodeHid().devicesAsync(),
        openHidDevice: async (hidPath) => loadNodeHid().HIDAsync.open(hidPath),
        listRomCandidates: () => findRomPortCandidates(),
        existsSync: (filePath) => fs.existsSync(filePath),
        readPortIdentity: (filePath) => readPortIdentity(filePath),
        ...overrides,
    };
    deps.logger = {
        log: (message) => deps.stdout.write(`${message}\n`),
        warn: (message) => deps.stderr.write(`${message}\n`),
    };
    if (!overrides.confirmRomPort) {
        deps.confirmRomPort = (entry) => confirmRomPortInteractive(entry, deps);
    }
    if (!overrides.runProcess) {
        deps.runProcess = (command, args, options) =>
            runProcess(command, args, {
                ...options,
                spawnImpl: deps.spawnImpl,
                stdout: deps.stdout,
                stderr: deps.stderr,
                platform: deps.platform,
                killImpl: deps.killImpl,
                hardKillDelayMs: deps.hardKillDelayMs,
            });
    }
    if (!overrides.enterBootloaderViaHid) {
        deps.enterBootloaderViaHid = () =>
            enterBootloaderViaHid({
                listHidDevices: deps.listHidDevices,
                openHidDevice: deps.openHidDevice,
                logger: deps.logger,
                ackTimeoutMs: deps.hidAckTimeoutMs ?? HID_ACK_TIMEOUT_MS,
            });
    }
    if (!overrides.waitForRomSelection) {
        deps.waitForRomSelection = (options) =>
            waitForRomSelection({
                ...options,
                now: deps.now,
                sleep: deps.sleep,
                listCandidates: options.listCandidates ?? deps.listRomCandidates,
            });
    }
    if (!overrides.waitForRomPortAfterReset) {
        deps.waitForRomPortAfterReset = (options) =>
            waitForRomPortAfterReset({
                ...options,
                now: deps.now,
                sleep: deps.sleep,
                exists: options.exists ?? deps.existsSync,
                readIdentity: options.readIdentity ?? deps.readPortIdentity,
                listCandidates: options.listCandidates ?? deps.listRomCandidates,
            });
    }
    return deps;
}

export async function main(argv, overrides = {}) {
    const deps = createDefaultDeps(overrides);
    const log = (message) => deps.stdout.write(`${message}\n`);
    const warn = (message) => deps.stderr.write(`${message}\n`);
    const fail = (message) => {
        deps.stderr.write(`\nERROR: ${message}\n`);
        return 1;
    };
    const listCandidates = () => {
        try {
            return deps.listRomCandidates();
        } catch {
            return [];
        }
    };

    let options;
    try {
        options = parseArgs(argv);
    } catch (error) {
        deps.stderr.write(`ERROR: ${error.message}\n\n${USAGE}`);
        return 2;
    }
    if (options.help) {
        deps.stdout.write(USAGE);
        return 0;
    }

    const startedAt = deps.now();
    const firmwarePath = path.resolve(deps.cwd, options.firmwarePath);
    const image = deps.validateFirmwareFile(firmwarePath);
    if (!image.ok) {
        return fail(image.message);
    }
    log(
        `[image] ${firmwarePath} (${image.size} bytes, ${formatKiB(image.size)}) -> 0x${APP_SLOT_ADDRESS.toString(16)}`,
    );

    let esptool;
    try {
        esptool = deps.resolveEsptool();
        deps.checkExecutable(
            esptool,
            "esptool",
            "Install PlatformIO or set ESPTOOL=/path/to/esptool.",
        );
    } catch (error) {
        return fail(error.message);
    }

    const readDeckApp = async () => {
        try {
            const devices = await deps.listHidDevices();
            const descriptor = selectDeckHid(devices);
            return { descriptor, serial: normalizeSerial(descriptor?.serialNumber) };
        } catch (error) {
            warn(`[hid] could not enumerate the deck app interface: ${error.message}`);
            return { descriptor: null, serial: null };
        }
    };

    const acceptSelection = async (selection) => {
        if (selection.status === "matched") {
            log(
                `[deck] ROM bootloader port: ${selection.entry.port} (${selection.entry.name}, serial ${selection.entry.serial})`,
            );
            return { ok: true, entry: selection.entry };
        }
        if (selection.status === "ambiguous") {
            const list = selection.candidates
                .map((entry) => `${entry.port} (${entry.name})`)
                .join(", ");
            return {
                ok: false,
                message: `Multiple ROM bootloader candidates found: ${list}. Refusing to guess; pass --port <path>.`,
            };
        }
        if (selection.status === "mismatch") {
            return {
                ok: false,
                message:
                    `ROM bootloader port ${selection.entry.port} (${selection.entry.name}) has serial ` +
                    `${selection.entry.serial ?? "unknown"}, which does not match the deck's serial ` +
                    `${selection.deckSerial}. Refusing to flash a different device. ` +
                    `Pass --port ${selection.entry.port} only if you are sure it is the deck.`,
            };
        }
        if (selection.status === "unidentified") {
            const confirmed = await deps.confirmRomPort(selection.entry);
            if (!confirmed) {
                return {
                    ok: false,
                    message:
                        `Found ROM bootloader port ${selection.entry.port} (${selection.entry.name}), ` +
                        "but the deck's serial number is unknown (the app HID interface is not present). " +
                        `Refusing to flash an unidentified device. Re-run with --port ${selection.entry.port} if this is the deck.`,
                };
            }
            log(
                `[deck] confirmed unidentified ROM bootloader port: ${selection.entry.port} (${selection.entry.name})`,
            );
            return { ok: true, entry: selection.entry };
        }
        return { ok: false, message: "No ROM bootloader port found." };
    };

    let port;
    let currentEntry = null;
    let deckSerial = null;

    if (options.port !== undefined) {
        port = options.port;
        log(`[deck] using explicit ROM port ${port}`);
        const candidates = listCandidates();
        if (candidates.length === 1) {
            const candidate = candidates[0];
            if (
                candidate.port === port ||
                candidate.link === port ||
                candidate.name === path.basename(port)
            ) {
                currentEntry = candidate;
            }
        }
    } else {
        const app = await readDeckApp();
        deckSerial = app.serial;
        const initial = selectRomCandidate(listCandidates(), { deckSerial });
        if (initial.status !== "none") {
            const accepted = await acceptSelection(initial);
            if (!accepted.ok) {
                return fail(accepted.message);
            }
            currentEntry = accepted.entry;
            port = accepted.entry.port;
        } else {
            log("[deck] no ROM port yet; asking the deck app to enter bootloader...");
            let descriptor;
            try {
                descriptor = await deps.enterBootloaderViaHid();
            } catch (error) {
                return fail(error.message);
            }
            const handoffSerial = normalizeSerial(descriptor?.serialNumber);
            if (handoffSerial !== null) {
                deckSerial = handoffSerial;
            }
            log(
                `[deck] waiting up to ${ROM_WAIT_TIMEOUT_MS / 1000} s for the ROM bootloader port...`,
            );
            const waited = await deps.waitForRomSelection({
                timeoutMs: ROM_WAIT_TIMEOUT_MS,
                pollMs: 250,
                deckSerial,
                listCandidates,
            });
            if (waited.status === "timeout" || waited.status === "none") {
                return fail(
                    `The ROM bootloader port (usb-Espressif_USB_JTAG_serial_debug_unit_*-if00) ` +
                        `did not appear within ${ROM_WAIT_TIMEOUT_MS / 1000} s. ` +
                        "Make sure usbipd auto-attach is running and the bootloader device " +
                        "(303A:1001) is bound and attached: usbipd attach --wsl --auto-attach --busid <busid>. " +
                        "If the app still holds the HID interface, close the deck app and any serial monitor and retry, " +
                        "or pass --port <rom-port>.",
                );
            }
            const accepted = await acceptSelection(waited);
            if (!accepted.ok) {
                return fail(accepted.message);
            }
            currentEntry = accepted.entry;
            port = accepted.entry.port;
        }
    }

    let flashed = false;
    let lastResult = null;
    let lastKind = null;
    let recoveryAttempted = false;
    for (let attempt = 0; attempt <= 1; attempt++) {
        log(
            `\n[flash] attempt ${attempt + 1}: esptool write-flash 0x${APP_SLOT_ADDRESS.toString(16)} on ${port} (${options.baud} baud)`,
        );
        const result = await deps.runProcess(
            esptool,
            buildEsptoolFlashArgs({
                port,
                baud: options.baud,
                firmwarePath,
            }),
            { timeoutMs: FLASH_TIMEOUT_MS, label: "esptool" },
        );
        lastResult = result;
        if (result.interrupted) {
            deps.stderr.write(`\n[flash] interrupted by ${result.interrupted}\n`);
            return signalExitCode(result.interrupted);
        }
        if (result.spawnError) {
            return fail(
                `Could not start esptool (${esptool}): ${result.spawnError.message}. ` +
                    "Set ESPTOOL=/path/to/esptool.",
            );
        }
        const verdict = verifyFlashResult({
            exitCode: result.exitCode,
            signal: result.signal,
            timedOut: result.timedOut,
            output: result.output,
        });
        if (verdict.ok) {
            flashed = true;
            break;
        }
        lastKind = classifyFlashFailure(result, { firmwarePath });
        deps.stderr.write(`\n[flash] attempt ${attempt + 1} failed: ${verdict.message}\n`);
        const action = nextFlashFailureAction(attempt, lastKind);
        if (action !== "openocd-recovery") {
            if (lastKind !== "connection") {
                deps.stderr.write(
                    `[flash] not attempting OpenOCD recovery for ${lastKind} failure\n`,
                );
            }
            break;
        }
        recoveryAttempted = true;
        try {
            const recovered = await recoverWithOpenOcd({
                port,
                entry: currentEntry,
                deckSerial,
                deps,
                log,
                listCandidates,
            });
            port = recovered.port;
            if (recovered.entry !== null) {
                currentEntry = recovered.entry;
            }
        } catch (error) {
            if (error?.interruptedSignal) {
                deps.stderr.write(`\n[flash] interrupted by ${error.interruptedSignal}\n`);
                return signalExitCode(error.interruptedSignal);
            }
            return fail(`Flash failed and OpenOCD recovery failed: ${error.message}`);
        }
    }

    if (!flashed) {
        const tail = lastResult ? tailLines(lastResult.output) : "";
        const how = recoveryAttempted
            ? "esptool could not flash the deck after one OpenOCD recovery."
            : lastKind !== null && lastKind !== "connection"
              ? `esptool could not flash the deck (${lastKind} failure; OpenOCD recovery not attempted).`
              : "esptool could not flash the deck.";
        return fail(
            `${how} Check that the ROM bootloader port ${port} is attached through usbipd and not held by another tool.` +
                (tail ? `\nLast esptool output:\n${tail}` : ""),
        );
    }

    log("\n[flash] Hash of data verified.");
    const boot = await bootToApp({
        esptool,
        port,
        baud: options.baud,
        deps,
        log,
        warn,
    });
    if (boot.interrupted) {
        deps.stderr.write(`\n[flash] interrupted by ${boot.interrupted}\n`);
        return signalExitCode(boot.interrupted);
    }
    if (boot.app === null) {
        return fail(
            `The image was written and verified, but the deck did not return as a LucydDeck HID ` +
                `interface (303a:1001) within ${APP_RETURN_TIMEOUT_MS / 1000} s.` +
                (boot.resetError ? ` Reset failure: ${boot.resetError}.` : "") +
                " Check usbipd auto-attach for the app device, or unplug and replug the deck.",
        );
    }

    const duration = formatDuration(deps.now() - startedAt);
    log(
        `\nDone in ${duration}: wrote ${image.size} bytes (${formatKiB(image.size)}) at ` +
            `0x${APP_SLOT_ADDRESS.toString(16)}, hash verified, deck app is back` +
            `${boot.app.product ? ` (${boot.app.product})` : ""}.`,
    );
    return 0;
}

if (isMain(import.meta.url)) {
    main(process.argv.slice(2))
        .then((code) => {
            process.exitCode = code;
        })
        .catch((error) => {
            console.error(`\nERROR: ${error?.stack ?? String(error)}`);
            process.exitCode = 1;
        });
}
