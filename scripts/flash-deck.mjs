#!/usr/bin/env node
// ---------------------------------------------------------------------------
// One-command firmware flash for the deck in WSL.
//
// Flow: validate image -> find ROM port or hand off from app HID -> esptool
// CLI write-flash at 0x10000 -> verify hash -> boot back into the app. One
// OpenOCD reset recovery is attempted when the first handshake fails.
// ---------------------------------------------------------------------------

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import {
    APP_RETURN_TIMEOUT_MS,
    APP_SLOT_ADDRESS,
    BOOT_RESET_TIMEOUT_MS,
    FLASH_TIMEOUT_MS,
    HID_ACK_TIMEOUT_MS,
    HID_DEVICE_ACK,
    HID_DEVICE_ERROR,
    HID_EVENT_ACTION,
    HID_EVENT_ACTIVE_STATE,
    HID_HOST_ENTER_BOOTLOADER,
    HID_HOST_RESET_SEQUENCE,
    RECOVERY_PORT_TIMEOUT_MS,
    RECOVERY_TIMEOUT_MS,
    ROM_WAIT_TIMEOUT_MS,
    USAGE,
    buildEsptoolBootArgs,
    buildEsptoolFlashArgs,
    buildHidReport,
    buildOpenOcdArgs,
    findRomPort,
    formatDuration,
    formatKiB,
    nextFlashFailureAction,
    parseArgs,
    parseHidFrame,
    pollUntil,
    selectDeckHid,
    tailLines,
    validateFirmwareFile,
    verifyFlashResult,
} from "./lib/flashDeck.mjs";

const require = createRequire(import.meta.url);
const nodeHid = require("node-hid");

function resolveEsptool() {
    if (process.env.ESPTOOL) {
        return process.env.ESPTOOL;
    }
    const candidate = path.join(os.homedir(), ".platformio", "penv", "bin", "esptool");
    return fs.existsSync(candidate) ? candidate : "esptool";
}

function resolveOpenOcd() {
    if (process.env.OPENOCD) {
        return process.env.OPENOCD;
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

function resolveOpenOcdScripts() {
    if (process.env.OPENOCD_SCRIPTS) {
        return process.env.OPENOCD_SCRIPTS;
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

function runProcess(command, args, { timeoutMs, label }) {
    return new Promise((resolve) => {
        let child;
        try {
            child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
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
        let settled = false;
        let hardKillTimer = null;

        const finish = (result) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timeoutTimer);
            if (hardKillTimer !== null) {
                clearTimeout(hardKillTimer);
            }
            resolve(result);
        };

        const timeoutTimer = setTimeout(() => {
            timedOut = true;
            process.stderr.write(
                `\n[${label}] no completion after ${formatDuration(timeoutMs)}; killing process\n`,
            );
            try {
                child.kill("SIGTERM");
            } catch {
                // Already gone.
            }
            hardKillTimer = setTimeout(() => {
                try {
                    child.kill("SIGKILL");
                } catch {
                    // Already gone.
                }
            }, 3000);
        }, timeoutMs);

        const forward = (chunk, stream) => {
            output += chunk.toString("utf8");
            stream.write(chunk);
        };
        child.stdout.on("data", (chunk) => forward(chunk, process.stdout));
        child.stderr.on("data", (chunk) => forward(chunk, process.stderr));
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
            finish({ exitCode: code, signal, timedOut, output });
        });
    });
}

async function enterBootloaderViaHid() {
    const devices = await nodeHid.devicesAsync();
    const descriptor = selectDeckHid(devices);
    if (descriptor === null || typeof descriptor.path !== "string") {
        throw new Error(
            "No LucydDeck app HID interface (303a:1001, usage 0xff00/0x01) found. " +
                "Check that the deck is attached to WSL (usbipd attach --wsl --auto-attach --busid <busid>) " +
                "or pass --port <rom-port> when it is already in the bootloader.",
        );
    }

    console.log(`[hid] opening ${descriptor.path} (${descriptor.product ?? "LucydDeck"})`);
    const device = await nodeHid.HIDAsync.open(descriptor.path);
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
            const error = new Error(
                `deck rejected command with error 0x${(payload[0] ?? 0).toString(16)}`,
            );
            error.hidErrorCode = payload[0];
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

    const send = (opcode, timeoutMs) => {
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

    let handoffError = null;
    try {
        try {
            await send(HID_HOST_RESET_SEQUENCE, HID_ACK_TIMEOUT_MS);
        } catch (error) {
            console.warn(`[hid] sequence reset warning: ${error.message}`);
        }
        await send(HID_HOST_ENTER_BOOTLOADER, HID_ACK_TIMEOUT_MS);
        console.log("[hid] EnterBootloader acknowledged");
    } catch (error) {
        if (error.hidErrorCode === 0x02) {
            throw new Error(
                "This deck's firmware predates CMD_ENTER_BOOTLOADER (0x05). " +
                    "Do the one-time PlatformIO bootstrap flash described in docs/wsl-usb.md.",
                { cause: error },
            );
        }
        handoffError = error;
        console.log(`[hid] EnterBootloader ended: ${error.message}`);
    } finally {
        try {
            await device.close();
        } catch {
            // Closing a vanished HID handle can report an error; the handoff worked.
        }
    }
    return handoffError;
}

async function waitForRomPort(timeoutMs) {
    const result = await pollUntil(() => findRomPort(), { timeoutMs, pollMs: 250 });
    if (!result.ok) {
        return null;
    }
    const entry = result.value;
    console.log(`[deck] ROM bootloader port: ${entry.port} (${entry.name})`);
    return entry;
}

async function recoverWithOpenOcd(portOverride) {
    const openocd = resolveOpenOcd();
    const scriptsDir = resolveOpenOcdScripts();
    checkExecutable(openocd, "OpenOCD", "Install PlatformIO or set OPENOCD=/path/to/openocd.");
    if (!fs.existsSync(scriptsDir)) {
        throw new Error(
            `OpenOCD scripts directory not found: ${scriptsDir}. Set OPENOCD_SCRIPTS=/path/to/scripts.`,
        );
    }

    console.log("[recovery] resetting the ESP32-S3 through OpenOCD...");
    const args = buildOpenOcdArgs({ scriptsDir });
    const result = await runProcess(openocd, args, {
        timeoutMs: RECOVERY_TIMEOUT_MS,
        label: "openocd",
    });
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

    if (portOverride !== undefined) {
        const found = await pollUntil(() => (fs.existsSync(portOverride) ? portOverride : null), {
            timeoutMs: RECOVERY_PORT_TIMEOUT_MS,
            pollMs: 250,
        });
        if (!found.ok) {
            throw new Error(`Serial port ${portOverride} did not return after OpenOCD reset.`);
        }
        console.log(`[recovery] ROM bootloader port ready: ${portOverride}`);
        return portOverride;
    }

    // Give the USB reset a beat, then wait for the ROM by-id link again.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const entry = await waitForRomPort(RECOVERY_PORT_TIMEOUT_MS);
    if (entry === null) {
        throw new Error(
            "The ROM bootloader port did not reappear after OpenOCD reset. " +
                "Check usbipd auto-attach for the bootloader device (303A:1001) and retry.",
        );
    }
    return entry.port;
}

async function bootToApp(esptool, port, baud) {
    console.log("[deck] clearing force-download flag and resetting into the app...");
    const result = await runProcess(esptool, buildEsptoolBootArgs({ port, baud }), {
        timeoutMs: BOOT_RESET_TIMEOUT_MS,
        label: "esptool-reset",
    });
    const resetOk = !result.spawnError && !result.timedOut && result.exitCode === 0;
    if (!resetOk) {
        const reason = result.spawnError
            ? result.spawnError.message
            : result.timedOut
              ? "timed out"
              : `exit code ${result.exitCode}`;
        console.warn(
            `[deck] esptool reset did not finish cleanly (${reason}); trying OpenOCD reset...`,
        );
        try {
            const openocd = resolveOpenOcd();
            const scriptsDir = resolveOpenOcdScripts();
            const ocd = await runProcess(openocd, buildOpenOcdArgs({ scriptsDir }), {
                timeoutMs: RECOVERY_TIMEOUT_MS,
                label: "openocd-reset",
            });
            if (ocd.spawnError || ocd.timedOut || ocd.exitCode !== 0) {
                console.warn("[deck] OpenOCD reset fallback did not complete cleanly");
            }
        } catch (error) {
            console.warn(`[deck] OpenOCD reset fallback failed: ${error.message}`);
        }
    }

    console.log(`[deck] waiting up to ${APP_RETURN_TIMEOUT_MS / 1000} s for the deck app...`);
    const returned = await pollUntil(async () => selectDeckHid(await nodeHid.devicesAsync()), {
        timeoutMs: APP_RETURN_TIMEOUT_MS,
        pollMs: 250,
    });
    if (!returned.ok) {
        return null;
    }
    return returned.value;
}

function fail(message) {
    console.error(`\nERROR: ${message}`);
    return 1;
}

async function main(argv) {
    let options;
    try {
        options = parseArgs(argv);
    } catch (error) {
        console.error(`ERROR: ${error.message}\n\n${USAGE}`);
        return 2;
    }
    if (options.help) {
        process.stdout.write(USAGE);
        return 0;
    }
    if (options.firmwarePath === undefined) {
        console.error(USAGE);
        return 2;
    }

    const startedAt = Date.now();
    const firmwarePath = path.resolve(process.cwd(), options.firmwarePath);
    const image = validateFirmwareFile(firmwarePath);
    if (!image.ok) {
        return fail(image.message);
    }
    console.log(
        `[image] ${firmwarePath} (${image.size} bytes, ${formatKiB(image.size)}) -> 0x${APP_SLOT_ADDRESS.toString(16)}`,
    );

    const esptool = resolveEsptool();
    try {
        checkExecutable(esptool, "esptool", "Install PlatformIO or set ESPTOOL=/path/to/esptool.");
    } catch (error) {
        return fail(error.message);
    }

    let port;
    if (options.port !== undefined) {
        port = options.port;
        console.log(`[deck] using explicit ROM port ${port}`);
    } else {
        const existing = findRomPort();
        if (existing !== null) {
            port = existing.port;
            console.log(`[deck] ROM bootloader already present: ${port} (${existing.name})`);
        } else {
            console.log("[deck] no ROM port yet; asking the deck app to enter bootloader...");
            let handoffError;
            try {
                handoffError = await enterBootloaderViaHid();
            } catch (error) {
                return fail(error.message);
            }
            console.log(
                `[deck] waiting up to ${ROM_WAIT_TIMEOUT_MS / 1000} s for the ROM bootloader port...`,
            );
            const entry = await waitForRomPort(ROM_WAIT_TIMEOUT_MS);
            if (entry === null) {
                const detail = handoffError ? ` (handoff: ${handoffError.message})` : "";
                return fail(
                    `The ROM bootloader port (usb-Espressif_USB_JTAG_serial_debug_unit_*-if00) ` +
                        `did not appear within ${ROM_WAIT_TIMEOUT_MS / 1000} s${detail}. ` +
                        "Make sure usbipd auto-attach is running and the bootloader device " +
                        "(303A:1001) is bound and attached: usbipd attach --wsl --auto-attach --busid <busid>.",
                );
            }
            port = entry.port;
        }
    }

    let flashed = false;
    let lastResult = null;
    for (let attempt = 0; attempt <= 1; attempt++) {
        console.log(
            `\n[flash] attempt ${attempt + 1}: esptool write-flash 0x${APP_SLOT_ADDRESS.toString(16)} on ${port} (${options.baud} baud)`,
        );
        const result = await runProcess(
            esptool,
            buildEsptoolFlashArgs({
                port,
                baud: options.baud,
                firmwarePath,
            }),
            { timeoutMs: FLASH_TIMEOUT_MS, label: "esptool" },
        );
        lastResult = result;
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
        console.error(`\n[flash] attempt ${attempt + 1} failed: ${verdict.message}`);
        if (nextFlashFailureAction(attempt) !== "openocd-recovery") {
            break;
        }
        try {
            port = await recoverWithOpenOcd(options.port);
        } catch (error) {
            return fail(`Flash failed and OpenOCD recovery failed: ${error.message}`);
        }
    }

    if (!flashed) {
        const tail = lastResult ? tailLines(lastResult.output) : "";
        return fail(
            `esptool could not flash the deck after one OpenOCD recovery. ` +
                `Check that the ROM bootloader port ${port} is attached through usbipd and not held by another tool.` +
                (tail ? `\nLast esptool output:\n${tail}` : ""),
        );
    }

    console.log("\n[flash] Hash of data verified.");
    const app = await bootToApp(esptool, port, options.baud);
    if (app === null) {
        return fail(
            `The image was written and verified, but the deck did not return as a LucydDeck HID ` +
                `interface (303a:1001) within ${APP_RETURN_TIMEOUT_MS / 1000} s. ` +
                "Check usbipd auto-attach for the app device, or unplug and replug the deck.",
        );
    }

    const duration = formatDuration(Date.now() - startedAt);
    console.log(
        `\nDone in ${duration}: wrote ${image.size} bytes (${formatKiB(image.size)}) at ` +
            `0x${APP_SLOT_ADDRESS.toString(16)}, hash verified, deck app is back` +
            `${app.product ? ` (${app.product})` : ""}.`,
    );
    return 0;
}

main(process.argv.slice(2))
    .then((code) => {
        process.exitCode = code;
    })
    .catch((error) => {
        console.error(`\nERROR: ${error?.stack ?? String(error)}`);
        process.exitCode = 1;
    });
