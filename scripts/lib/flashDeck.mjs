// ---------------------------------------------------------------------------
// Pure helpers for scripts/flash-deck.mjs.
//
// No Electron, no HID, no process spawning here: argument parsing, firmware
// checks, port selection, command lines and retry decisions stay unit-testable.
// ---------------------------------------------------------------------------

import fs from "node:fs";
import path from "node:path";

/** Fixed app slot in the deck's `max_app_8MB` layout (mirrors shared/firmware.ts). */
export const APP_SLOT_ADDRESS = 0x10000;
/** 8064 KiB, the complete `app0` partition. */
export const APP_SLOT_SIZE = 0x7e0000;

export const DEFAULT_BAUD = 921600;
export const ROM_WAIT_TIMEOUT_MS = 25000;
export const APP_RETURN_TIMEOUT_MS = 20000;
export const FLASH_TIMEOUT_MS = 120000;
export const RECOVERY_TIMEOUT_MS = 20000;
export const RECOVERY_PORT_TIMEOUT_MS = 15000;
export const BOOT_RESET_TIMEOUT_MS = 20000;

export const ROM_BY_ID_DIR = "/dev/serial/by-id";
export const ROM_BY_ID_PATTERN = /^usb-Espressif_USB_JTAG_serial_debug_unit_.*-if00$/;

export const HID_REPORT_ID = 0x06;
export const HID_HOST_RESET_SEQUENCE = 0x04;
export const HID_HOST_ENTER_BOOTLOADER = 0x05;
export const HID_DEVICE_ERROR = 0xfe;
export const HID_DEVICE_ACK = 0xff;
export const HID_EVENT_ACTION = 0xa0;
export const HID_EVENT_ACTIVE_STATE = 0xa1;
export const HID_ACK_TIMEOUT_MS = 2500;

export const ESPTOOL_CHIP = "esp32s3";
export const OPENOCD_BOARD_CONFIG = "board/esp32s3-builtin.cfg";
export const OPENOCD_RESET_COMMANDS = "init; reset; shutdown";

/** ESP32-S3 RTC_CNTL_OPTION1 bit 0: force download boot, set by 0x05. */
export const RTC_CNTL_OPTION1_REG = 0x6000812c;
export const RTC_CNTL_FORCE_DOWNLOAD_MASK = 0x1;

export const USAGE = `Usage: node scripts/flash-deck.mjs <firmware.bin> [options]

Flash a LucydDeck app image at 0x10000 from WSL and boot the deck back into
the app. Never erases or writes the bootloader, partition table or data.

Options:
  --port <path>   ROM bootloader serial port (skip auto-detection/handoff)
  --baud <rate>   esptool baud rate (default: ${DEFAULT_BAUD})
  -h, --help      Show this help

Environment overrides:
  ESPTOOL         Path to the esptool CLI
  OPENOCD         Path to the OpenOCD binary
  OPENOCD_SCRIPTS Path to OpenOCD's scripts directory
`;

/** Parse CLI arguments; throws with a user-facing message on invalid input. */
export function parseArgs(argv) {
    const result = {
        help: false,
        firmwarePath: undefined,
        port: undefined,
        baud: DEFAULT_BAUD,
    };
    const paths = [];

    const readValue = (option, inline, index) => {
        if (inline !== undefined) {
            if (inline === "") {
                throw new Error(`${option} needs a value`);
            }
            return { value: inline, nextIndex: index };
        }
        const value = argv[index + 1];
        if (value === undefined || value.startsWith("-")) {
            throw new Error(`${option} needs a value`);
        }
        return { value, nextIndex: index + 1 };
    };

    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index];
        if (arg === "--help" || arg === "-h") {
            result.help = true;
            continue;
        }
        if (arg === "--port" || arg.startsWith("--port=")) {
            const inline = arg.startsWith("--port=") ? arg.slice("--port=".length) : undefined;
            const { value, nextIndex } = readValue("--port", inline, index);
            result.port = value;
            index = nextIndex;
            continue;
        }
        if (arg === "--baud" || arg.startsWith("--baud=")) {
            const inline = arg.startsWith("--baud=") ? arg.slice("--baud=".length) : undefined;
            const { value, nextIndex } = readValue("--baud", inline, index);
            result.baud = parseBaud(value);
            index = nextIndex;
            continue;
        }
        if (arg === "--") {
            paths.push(...argv.slice(index + 1));
            break;
        }
        if (arg.startsWith("-")) {
            throw new Error(`Unknown option: ${arg}`);
        }
        paths.push(arg);
    }

    if (paths.length > 1) {
        throw new Error(`Expected one firmware image path, got ${paths.length}`);
    }
    if (!result.help && paths.length === 0) {
        throw new Error("Missing firmware image path");
    }
    result.firmwarePath = paths[0];
    return result;
}

export function parseBaud(value) {
    if (typeof value !== "string" || !/^\d+$/.test(value)) {
        throw new Error(`Invalid baud rate: ${String(value)}`);
    }
    const baud = Number.parseInt(value, 10);
    if (!Number.isSafeInteger(baud) || baud < 9600 || baud > 3000000) {
        throw new Error(`Baud rate must be between 9600 and 3000000: ${value}`);
    }
    return baud;
}

/**
 * Check that the image is a regular non-empty file that fits the app slot.
 * `stat` is injectable for tests.
 */
export function validateFirmwareFile(filePath, stat = fs.statSync) {
    let info;
    try {
        info = stat(filePath);
    } catch {
        return {
            ok: false,
            code: "missing",
            message: `Firmware image not found: ${filePath}`,
        };
    }
    if (!info.isFile()) {
        return {
            ok: false,
            code: "not-file",
            message: `Firmware image is not a regular file: ${filePath}`,
        };
    }
    if (!Number.isFinite(info.size) || info.size <= 0) {
        return {
            ok: false,
            code: "empty",
            message: `Firmware image is empty: ${filePath}`,
        };
    }
    if (info.size > APP_SLOT_SIZE) {
        return {
            ok: false,
            code: "size",
            message:
                `Firmware image is ${info.size} bytes (${formatKiB(info.size)}); ` +
                `the app slot at 0x${APP_SLOT_ADDRESS.toString(16)} accepts at most ` +
                `${APP_SLOT_SIZE} bytes (${formatKiB(APP_SLOT_SIZE)}).`,
        };
    }
    return { ok: true, size: info.size };
}

export function formatKiB(bytes) {
    return `${(bytes / 1024).toFixed(0)} KiB`;
}

export function formatDuration(ms) {
    return `${(ms / 1000).toFixed(1)} s`;
}

/** Choose the ROM bootloader by-id name, ignoring the app's own CDC by-id. */
export function pickRomByIdName(names) {
    const matches = names.filter((name) => ROM_BY_ID_PATTERN.test(name)).sort();
    return matches.length > 0 ? matches[0] : null;
}

/** Resolve the ROM by-id name to a usable serial path. */
export function resolveRomPortFromNames(
    names,
    byIdDir = ROM_BY_ID_DIR,
    realpath = fs.realpathSync,
) {
    const name = pickRomByIdName(names);
    if (name === null) {
        return null;
    }
    const link = path.join(byIdDir, name);
    let port;
    try {
        port = realpath(link);
    } catch {
        port = link;
    }
    return { name, link, port };
}

/** Read `/dev/serial/by-id` and return the ROM bootloader entry, if present. */
export function findRomPort({
    byIdDir = ROM_BY_ID_DIR,
    readDir = fs.readdirSync,
    realpath = fs.realpathSync,
} = {}) {
    let names;
    try {
        names = readDir(byIdDir);
    } catch {
        return null;
    }
    return resolveRomPortFromNames(names, byIdDir, realpath);
}

/** Match the running app's vendor HID interface, never the ROM debug unit. */
export function isDeckVendorHid(device) {
    if (device === null || typeof device !== "object") {
        return false;
    }
    if (device.vendorId !== 0x303a) {
        return false;
    }
    if (device.productId !== 0x1001 && device.productId !== 0x822e) {
        return false;
    }
    if (
        typeof device.product === "string" &&
        /(usb jtag|serial debug unit)/i.test(device.product)
    ) {
        return false;
    }
    const hasUsage = device.usagePage !== undefined || device.usage !== undefined;
    if (hasUsage && (device.usagePage !== 0xff00 || device.usage !== 0x01)) {
        return false;
    }
    return true;
}

export function selectDeckHid(devices) {
    return devices.find((device) => isDeckVendorHid(device)) ?? null;
}

export function buildHidReport(opcode, sequence, payload = new Uint8Array()) {
    const report = new Uint8Array(64);
    report[0] = HID_REPORT_ID;
    report[1] = opcode;
    const seq = sequence & 0x7fff;
    report[2] = (seq >> 8) & 0xff;
    report[3] = seq & 0xff;
    report.set(payload.subarray(0, 60), 4);
    return report;
}

export function parseHidFrame(raw) {
    const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    const frame = bytes.length === 64 && bytes[0] === HID_REPORT_ID ? bytes.subarray(1) : bytes;
    return {
        opcode: frame[0] ?? 0,
        sequence: ((frame[1] ?? 0) << 8) | (frame[2] ?? 0),
        payload: frame.subarray(3),
    };
}

/** Exact esptool v5 write-flash command line. */
export function buildEsptoolFlashArgs({ port, baud = DEFAULT_BAUD, firmwarePath }) {
    return [
        "--chip",
        ESPTOOL_CHIP,
        "--port",
        String(port),
        "--baud",
        String(baud),
        "--before",
        "no-reset",
        "--after",
        "no-reset",
        "write-flash",
        `0x${APP_SLOT_ADDRESS.toString(16)}`,
        firmwarePath,
    ];
}

/**
 * Clear bit 0 of RTC_CNTL_OPTION1 with a mask (keeping other bits) and let
 * esptool trigger its RTC watchdog reset, so the chip boots the new app.
 */
export function buildEsptoolBootArgs({ port, baud = DEFAULT_BAUD }) {
    return [
        "--chip",
        ESPTOOL_CHIP,
        "--port",
        String(port),
        "--baud",
        String(baud),
        "--before",
        "no-reset",
        "--after",
        "watchdog-reset",
        "write-mem",
        `0x${RTC_CNTL_OPTION1_REG.toString(16)}`,
        "0",
        String(RTC_CNTL_FORCE_DOWNLOAD_MASK),
    ];
}

export function buildOpenOcdArgs({
    scriptsDir,
    boardConfig = OPENOCD_BOARD_CONFIG,
    commands = OPENOCD_RESET_COMMANDS,
}) {
    return ["-s", scriptsDir, "-f", boardConfig, "-c", commands];
}

/** Decide whether an esptool run succeeded, including hash verification. */
export function verifyFlashResult({ exitCode, signal, timedOut, output }) {
    if (timedOut) {
        return { ok: false, reason: "timeout", message: "esptool timed out and was killed" };
    }
    if (exitCode !== 0) {
        const detail =
            exitCode === null ? (signal ? `signal ${signal}` : "no exit code") : `code ${exitCode}`;
        return { ok: false, reason: "exit", message: `esptool failed with ${detail}` };
    }
    if (!String(output).includes("Hash of data verified")) {
        return {
            ok: false,
            reason: "missing-hash",
            message: "esptool finished without confirming 'Hash of data verified'",
        };
    }
    return { ok: true };
}

/** One OpenOCD recovery after the first failed attempt, then give up. */
export function nextFlashFailureAction(attempt) {
    return attempt === 0 ? "openocd-recovery" : "fail";
}

export async function pollUntil(
    probe,
    { timeoutMs, pollMs = 250, now = Date.now, sleep = defaultSleep },
) {
    const deadline = now() + timeoutMs;
    for (;;) {
        let value;
        try {
            value = await probe();
        } catch {
            value = null;
        }
        if (value !== null && value !== undefined) {
            return { ok: true, value };
        }
        if (now() >= deadline) {
            return { ok: false };
        }
        await sleep(Math.min(pollMs, Math.max(0, deadline - now())));
    }
}

function defaultSleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export function tailLines(text, count = 12) {
    const lines = String(text)
        .split(/[\r\n]+/)
        .map((line) => line.trim())
        .filter((line) => line !== "");
    return lines.slice(-count).join("\n");
}
