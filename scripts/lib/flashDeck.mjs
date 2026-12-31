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
export const RECOVERY_DISAPPEAR_TIMEOUT_MS = 5000;
export const RECOVERY_SETTLE_MS = 300;
export const BOOT_RESET_TIMEOUT_MS = 20000;

export const ROM_BY_ID_DIR = "/dev/serial/by-id";
export const ROM_BY_ID_PATTERN = /^usb-Espressif_USB_JTAG_serial_debug_unit_(.+)-if00$/;

export const HID_REPORT_ID = 0x06;
export const HID_HOST_RESET_SEQUENCE = 0x04;
export const HID_HOST_ENTER_BOOTLOADER = 0x05;
export const HID_HOST_FILE_CANCEL = 0x33;
export const HID_DEVICE_ERROR = 0xfe;
export const HID_DEVICE_ACK = 0xff;
export const HID_EVENT_ACTION = 0xa0;
export const HID_EVENT_ACTIVE_STATE = 0xa1;
export const HID_ACK_TIMEOUT_MS = 2500;

/** Firmware error codes the handoff CLI reacts to. */
export const HID_ERROR_SEQUENCE = 0x01;
export const HID_ERROR_UNKNOWN_COMMAND = 0x02;
export const HID_ERROR_NO_TRANSFER = 0x26;

const HID_ERROR_NAMES = {
    [HID_ERROR_SEQUENCE]: "ERR_SEQUENCE",
    [HID_ERROR_UNKNOWN_COMMAND]: "ERR_UNKNOWN_COMMAND",
    [HID_ERROR_NO_TRANSFER]: "ERR_NO_TRANSFER",
};

/** Human-readable name for a firmware `RESP_ERROR` code. */
export function describeHidError(code) {
    if (typeof code !== "number" || Number.isNaN(code)) {
        return "ERR_UNKNOWN";
    }
    return HID_ERROR_NAMES[code] ?? `ERR_UNKNOWN(0x${code.toString(16).padStart(2, "0")})`;
}

export const ESPTOOL_CHIP = "esp32s3";
export const OPENOCD_BOARD_CONFIG = "board/esp32s3-builtin.cfg";
export const OPENOCD_RESET_COMMANDS = "init; reset; shutdown";

/** ESP32-S3 RTC_CNTL_OPTION1 bit 0: force download boot, set by 0x05. */
export const RTC_CNTL_OPTION1_REG = 0x6000812c;
export const RTC_CNTL_FORCE_DOWNLOAD_MASK = 0x1;
const RTC_CNTL_FORCE_DOWNLOAD_CLEAR_MASK = (0xffffffff & ~RTC_CNTL_FORCE_DOWNLOAD_MASK) >>> 0;

/**
 * OpenOCD fallback boot: clear the force-download bit with a read-modify-write
 * (keeping the other RTC_CNTL_OPTION1 bits) before resetting the chip.
 */
export const OPENOCD_BOOT_COMMANDS =
    `init; set v [mrw 0x${RTC_CNTL_OPTION1_REG.toString(16)}]; ` +
    `mww 0x${RTC_CNTL_OPTION1_REG.toString(16)} ` +
    `[expr {$v & 0x${RTC_CNTL_FORCE_DOWNLOAD_CLEAR_MASK.toString(16)}}]; reset; shutdown`;

export const USAGE = `Usage: node scripts/flash-deck.mjs <firmware.bin> [options]

Flash a LucydDeck app image at 0x10000 from WSL and boot the deck back into
the app. Never erases or writes the bootloader, partition table or data.
Close the deck app and any serial monitor before running this script.

Without --port the ROM bootloader by-id serial is matched against the running
app's HID serial. If no deck serial is known, the script asks for confirmation;
in a non-interactive shell pass --port explicitly.

Options:
  --port <path>   ROM bootloader serial port (skip identity check/handoff)
  --baud <rate>   esptool baud rate (default: ${DEFAULT_BAUD})
  --              End of options (for firmware paths starting with -)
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
                `Firmware image is ${info.size} bytes and exceeds the app slot limit of ` +
                `${APP_SLOT_SIZE} bytes (${formatKiB(APP_SLOT_SIZE)}) at ` +
                `0x${APP_SLOT_ADDRESS.toString(16)}.`,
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

/** Strip separators and case from a USB serial number. */
export function normalizeSerial(value) {
    if (typeof value !== "string") {
        return null;
    }
    const normalized = value.replace(/[^0-9a-z]/gi, "").toUpperCase();
    return normalized === "" ? null : normalized;
}

/** Serial part of a ROM bootloader by-id name, e.g. `80:65:99:A5:03:8C`. */
export function romSerialFromByIdName(name) {
    const match = ROM_BY_ID_PATTERN.exec(String(name));
    return match ? match[1] : null;
}

/** All ROM bootloader by-id entries, with normalized USB serials. */
export function romCandidatesFromNames(names, byIdDir = ROM_BY_ID_DIR, realpath = fs.realpathSync) {
    const candidates = [];
    for (const name of names) {
        const rawSerial = romSerialFromByIdName(name);
        if (rawSerial === null) {
            continue;
        }
        const serial = normalizeSerial(rawSerial);
        if (serial === null) {
            continue;
        }
        const link = path.join(byIdDir, name);
        let port;
        try {
            port = realpath(link);
        } catch {
            port = link;
        }
        candidates.push({ name, link, port, serial });
    }
    return candidates;
}

/** Choose the one ROM bootloader by-id name, ignoring the app's own CDC by-id. */
export function pickRomByIdName(names) {
    const matches = names.filter((name) => ROM_BY_ID_PATTERN.test(name)).sort();
    return matches.length === 1 ? matches[0] : null;
}

/** Resolve a single ROM by-id name to a usable serial path. */
export function resolveRomPortFromNames(
    names,
    byIdDir = ROM_BY_ID_DIR,
    realpath = fs.realpathSync,
) {
    const candidates = romCandidatesFromNames(names, byIdDir, realpath);
    return candidates.length === 1 ? candidates[0] : null;
}

/** Read `/dev/serial/by-id` and list every ROM bootloader entry. */
export function findRomPortCandidates({
    byIdDir = ROM_BY_ID_DIR,
    readDir = fs.readdirSync,
    realpath = fs.realpathSync,
} = {}) {
    let names;
    try {
        names = readDir(byIdDir);
    } catch {
        return [];
    }
    return romCandidatesFromNames(names, byIdDir, realpath);
}

/**
 * Read `/dev/serial/by-id` and return the single ROM bootloader entry, or
 * `null` when there is none or more than one candidate.
 */
export function findRomPort(options = {}) {
    const candidates = findRomPortCandidates(options);
    return candidates.length === 1 ? candidates[0] : null;
}

/**
 * Decide whether a ROM candidate belongs to the deck.
 *
 * Multiple ROM candidates are always rejected. A known deck serial must match
 * the ROM by-id serial after normalization; without a known serial the caller
 * has to confirm or pass an explicit port.
 */
export function selectRomCandidate(candidates, { deckSerial = null } = {}) {
    if (!Array.isArray(candidates) || candidates.length === 0) {
        return { status: "none" };
    }
    if (candidates.length > 1) {
        return { status: "ambiguous", candidates };
    }
    const entry = candidates[0];
    const wanted = normalizeSerial(deckSerial);
    if (wanted === null) {
        return { status: "unidentified", entry };
    }
    if (entry.serial === wanted) {
        return { status: "matched", entry, deckSerial: wanted };
    }
    return { status: "mismatch", entry, deckSerial: wanted };
}

/** Wait until a ROM candidate appears (or an ambiguous/mismatched one is found). */
export async function waitForRomSelection({
    timeoutMs,
    pollMs = 250,
    deckSerial = null,
    listCandidates,
    now = Date.now,
    sleep = defaultSleep,
}) {
    const deadline = now() + timeoutMs;
    for (;;) {
        let candidates;
        try {
            candidates = listCandidates();
        } catch {
            candidates = [];
        }
        const selection = selectRomCandidate(candidates, { deckSerial });
        if (selection.status !== "none") {
            return selection;
        }
        if (now() >= deadline) {
            return { status: "timeout" };
        }
        await sleep(Math.min(pollMs, Math.max(0, deadline - now())));
    }
}

/**
 * Identify a device node so a re-enumerated port at the same path (new dev/ino
 * or timestamps) is not mistaken for the stale pre-reset node.
 */
export function readPortIdentity(port, stat = fs.statSync) {
    try {
        const info = stat(port);
        const parts = [info.dev, info.ino, info.rdev, info.mtimeMs, info.ctimeMs];
        if (parts.every((value) => value === undefined)) {
            return null;
        }
        return parts.map((value) => String(value ?? "")).join(":");
    } catch {
        return null;
    }
}

/**
 * Wait for the ROM port to vanish and come back after an OpenOCD reset.
 *
 * A node that still exists right after the reset with the same identity is
 * stale and must not be reused. A fresh node that re-enumerated at the same
 * path (different identity) is accepted without waiting for it to disappear
 * again. When the by-id identity is known, the fresh entry is re-resolved from
 * `/dev/serial/by-id` so a new `/dev/ttyACMN` path is picked up as well.
 */
export async function waitForRomPortAfterReset({
    port,
    name = null,
    serial = null,
    wasPresent = true,
    previousIdentity = null,
    exists = fs.existsSync,
    readIdentity = (pathToRead) => readPortIdentity(pathToRead),
    listCandidates = () => [],
    timeoutMs = RECOVERY_PORT_TIMEOUT_MS,
    disappearTimeoutMs = RECOVERY_DISAPPEAR_TIMEOUT_MS,
    settleMs = RECOVERY_SETTLE_MS,
    pollMs = 100,
    now = Date.now,
    sleep = defaultSleep,
}) {
    if (wasPresent) {
        const currentIdentity = () => {
            try {
                return readIdentity(port) ?? null;
            } catch {
                return null;
            }
        };
        const gone = await pollUntil(
            () => {
                if (!exists(port)) {
                    return "gone";
                }
                if (previousIdentity !== null) {
                    const current = currentIdentity();
                    if (current !== null && current !== previousIdentity) {
                        return "replaced";
                    }
                }
                return null;
            },
            {
                timeoutMs: disappearTimeoutMs,
                pollMs,
                now,
                sleep,
            },
        );
        if (!gone.ok) {
            return { ok: false, reason: "stale", port };
        }
    }

    const wantedSerial = normalizeSerial(serial);
    if (name !== null || wantedSerial !== null) {
        const deadline = now() + timeoutMs;
        for (;;) {
            let candidates;
            try {
                candidates = listCandidates();
            } catch {
                candidates = [];
            }
            if (candidates.length > 1) {
                return { ok: false, reason: "ambiguous", candidates };
            }
            if (candidates.length === 1) {
                const entry = candidates[0];
                const matches =
                    wantedSerial !== null ? entry.serial === wantedSerial : entry.name === name;
                if (!matches) {
                    return {
                        ok: false,
                        reason: "mismatch",
                        entry,
                        expectedSerial: wantedSerial,
                    };
                }
                if (exists(entry.port)) {
                    if (settleMs > 0) {
                        await sleep(settleMs);
                    }
                    if (exists(entry.port)) {
                        return { ok: true, port: entry.port, entry };
                    }
                }
            }
            if (now() >= deadline) {
                return { ok: false, reason: "missing", port };
            }
            await sleep(Math.min(pollMs, Math.max(0, deadline - now())));
        }
    }

    const back = await pollUntil(() => (exists(port) ? port : null), {
        timeoutMs,
        pollMs,
        now,
        sleep,
    });
    if (!back.ok) {
        return { ok: false, reason: "missing", port };
    }
    if (settleMs > 0) {
        await sleep(settleMs);
    }
    if (!exists(port)) {
        return { ok: false, reason: "missing", port };
    }
    return { ok: true, port, entry: null };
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

/** OpenOCD command line that clears force-download and resets into the app. */
export function buildOpenOcdBootArgs({ scriptsDir, boardConfig = OPENOCD_BOARD_CONFIG }) {
    return buildOpenOcdArgs({
        scriptsDir,
        boardConfig,
        commands: OPENOCD_BOOT_COMMANDS,
    });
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

/**
 * Classify why esptool failed. Only connection, handshake, timeout and port
 * failures benefit from an OpenOCD reset; argument, permission and file read
 * errors need the user to fix the invocation or environment.
 */
export function classifyFlashFailure({ timedOut, output }, { firmwarePath } = {}) {
    if (timedOut) {
        return "connection";
    }
    const text = String(output ?? "");
    const lower = text.toLowerCase();
    if (/permission denied|access is denied|\berrno\s*13\b|\beacces\b/.test(lower)) {
        return "permission";
    }
    // esptool (argparse/Click) exits with code 2 on fatal errors too, so the
    // exit code alone must not mean "bad arguments". Require positive markers.
    if (
        /unrecognized arguments|usage:\s*(?:esptool|flash|write[_-]flash)|esptool(?:\.py)?:\s*error:|invalid choice|no such option|unknown option|error:\s*argument/.test(
            lower,
        )
    ) {
        return "argument";
    }
    if (
        /filenotfounderror|isadirectoryerror|notadirectoryerror|failed to read|unable to read|could not read|error reading|error while reading/.test(
            lower,
        )
    ) {
        return "read";
    }
    if (firmwarePath) {
        const needle = String(firmwarePath).toLowerCase();
        if (
            lower.includes(needle) &&
            /no such file or directory|permission denied|is a directory/.test(lower)
        ) {
            return "read";
        }
    }
    return "connection";
}

/**
 * One OpenOCD recovery after the first recoverable failure, then give up.
 * Non-recoverable failures go straight to "fail".
 */
export function nextFlashFailureAction(attempt, failureKind = "connection") {
    if (attempt === 0 && failureKind === "connection") {
        return "openocd-recovery";
    }
    return "fail";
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
