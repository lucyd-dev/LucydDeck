import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    APP_SLOT_ADDRESS,
    APP_SLOT_SIZE,
    DEFAULT_BAUD,
    HID_DEVICE_ACK,
    HID_DEVICE_ERROR,
    HID_ERROR_NO_TRANSFER,
    HID_ERROR_SEQUENCE,
    HID_ERROR_UNKNOWN_COMMAND,
    HID_HOST_ENTER_BOOTLOADER,
    HID_HOST_FILE_CANCEL,
    HID_HOST_RESET_SEQUENCE,
    HID_REPORT_ID,
    OPENOCD_BOARD_CONFIG,
    RTC_CNTL_FORCE_DOWNLOAD_MASK,
    RTC_CNTL_OPTION1_REG,
    USAGE,
    buildEsptoolBootArgs,
    buildEsptoolFlashArgs,
    buildHidReport,
    buildOpenOcdArgs,
    buildOpenOcdBootArgs,
    classifyFlashFailure,
    describeHidError,
    findRomPort,
    findRomPortCandidates,
    formatDuration,
    formatKiB,
    isDeckVendorHid,
    nextFlashFailureAction,
    normalizeSerial,
    parseArgs,
    parseHidFrame,
    pickRomByIdName,
    pollUntil,
    readPortIdentity,
    resolveRomPortFromNames,
    romCandidatesFromNames,
    romSerialFromByIdName,
    selectDeckHid,
    selectRomCandidate,
    tailLines,
    validateFirmwareFile,
    verifyFlashResult,
    waitForRomPortAfterReset,
    waitForRomSelection,
} from "./flashDeck.mjs";

describe("parseArgs", () => {
    it("accepts one relative or absolute firmware path with defaults", () => {
        expect(parseArgs(["firmware.bin"])).toEqual({
            help: false,
            firmwarePath: "firmware.bin",
            port: undefined,
            baud: DEFAULT_BAUD,
        });
        expect(parseArgs(["/tmp/fw.bin"]).firmwarePath).toBe("/tmp/fw.bin");
    });

    it("parses --port and --baud in both forms", () => {
        expect(parseArgs(["fw.bin", "--port", "/dev/ttyACM1", "--baud", "460800"])).toMatchObject({
            firmwarePath: "fw.bin",
            port: "/dev/ttyACM1",
            baud: 460800,
        });
        expect(parseArgs(["--port=/dev/ttyACM2", "--baud=115200", "fw.bin"])).toMatchObject({
            port: "/dev/ttyACM2",
            baud: 115200,
        });
    });

    it("allows --help without a path and ends options at --", () => {
        expect(parseArgs(["--help"])).toMatchObject({ help: true, firmwarePath: undefined });
        expect(parseArgs(["--", "-weird-name.bin"]).firmwarePath).toBe("-weird-name.bin");
        expect(USAGE).toContain("  --              End of options");
    });

    it("rejects missing paths, extra paths and bad options", () => {
        expect(() => parseArgs([])).toThrow(/Missing firmware image path/);
        expect(() => parseArgs(["a.bin", "b.bin"])).toThrow(/Expected one firmware image path/);
        expect(() => parseArgs(["--unknown", "fw.bin"])).toThrow(/Unknown option/);
        expect(() => parseArgs(["fw.bin", "--port"])).toThrow(/--port needs a value/);
        expect(() => parseArgs(["fw.bin", "--baud"])).toThrow(/--baud needs a value/);
        expect(() => parseArgs(["fw.bin", "--baud", "abc"])).toThrow(/Invalid baud rate/);
        expect(() => parseArgs(["fw.bin", "--baud", "10"])).toThrow(/between 9600 and 3000000/);
        expect(() => parseArgs(["fw.bin", "--baud", "999999999"])).toThrow(
            /between 9600 and 3000000/,
        );
    });
});

describe("validateFirmwareFile", () => {
    const statOf =
        (size, isFile = true) =>
        () => ({ isFile: () => isFile, size });

    it("accepts a non-empty image up to exactly 8064 KiB", () => {
        expect(validateFirmwareFile("fw.bin", statOf(1))).toEqual({ ok: true, size: 1 });
        expect(validateFirmwareFile("fw.bin", statOf(APP_SLOT_SIZE))).toEqual({
            ok: true,
            size: APP_SLOT_SIZE,
        });
    });

    it("rejects empty, oversized and non-regular files", () => {
        expect(validateFirmwareFile("fw.bin", statOf(0))).toMatchObject({
            ok: false,
            code: "empty",
        });
        const oversized = validateFirmwareFile("fw.bin", statOf(APP_SLOT_SIZE + 1));
        expect(oversized).toMatchObject({ ok: false, code: "size" });
        expect(oversized.message).toContain(`${APP_SLOT_SIZE + 1} bytes`);
        expect(oversized.message).toContain("exceeds");
        expect(oversized.message).not.toContain(
            `${APP_SLOT_SIZE + 1} bytes (${formatKiB(APP_SLOT_SIZE + 1)})`,
        );
        expect(oversized.message).toContain("(8064 KiB)");
        expect(validateFirmwareFile("fw.bin", statOf(100, false))).toMatchObject({
            ok: false,
            code: "not-file",
        });
        expect(
            validateFirmwareFile("fw.bin", () => {
                throw new Error("ENOENT");
            }),
        ).toMatchObject({ ok: false, code: "missing" });
    });

    it("works with the default stat on a real file", () => {
        const dir = mkdtempSync(path.join(os.tmpdir(), "flash-deck-test-"));
        try {
            const file = path.join(dir, "firmware.bin");
            writeFileSync(file, Buffer.alloc(16, 0xaa));
            expect(validateFirmwareFile(file)).toEqual({ ok: true, size: 16 });
            expect(validateFirmwareFile(path.join(dir, "missing.bin"))).toMatchObject({
                ok: false,
                code: "missing",
            });
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe("ROM bootloader port selection", () => {
    const appCdc = "usb-Espressif_Systems_LucydDeck_806599A5038C-if01";
    const romJtag = "usb-Espressif_USB_JTAG_serial_debug_unit_80:65:99:A5:03:8C-if00";

    it("picks the ROM by-id JTAG name and never the app CDC", () => {
        expect(pickRomByIdName([appCdc])).toBeNull();
        expect(pickRomByIdName([appCdc, romJtag])).toBe(romJtag);
        expect(pickRomByIdName([romJtag, "usb-Espressif_USB_JTAG_serial_debug_unit_x-if01"])).toBe(
            romJtag,
        );
    });

    it("resolves the by-id link to its device path, falling back to the link", () => {
        expect(
            resolveRomPortFromNames([appCdc, romJtag], "/dev/serial/by-id", () => "/dev/ttyACM0"),
        ).toEqual({
            name: romJtag,
            link: `/dev/serial/by-id/${romJtag}`,
            port: "/dev/ttyACM0",
            serial: "806599A5038C",
        });
        expect(
            resolveRomPortFromNames([romJtag], "/dev/serial/by-id", () => {
                throw new Error("gone");
            }),
        ).toMatchObject({ port: `/dev/serial/by-id/${romJtag}` });
    });

    it("reads /dev/serial/by-id and rejects multiple ROM candidates", () => {
        expect(
            findRomPort({ readDir: () => [appCdc, romJtag], realpath: () => "/dev/ttyACM0" }),
        ).toMatchObject({ port: "/dev/ttyACM0", serial: "806599A5038C" });
        const otherRom = "usb-Espressif_USB_JTAG_serial_debug_unit_11:22:33:44:55:66-if00";
        expect(
            findRomPort({
                readDir: () => [romJtag, otherRom],
                realpath: () => "/dev/ttyACM0",
            }),
        ).toBeNull();
        expect(
            findRomPortCandidates({
                readDir: () => [romJtag, otherRom],
                realpath: (link) => (link.endsWith("66-if00") ? "/dev/ttyACM1" : "/dev/ttyACM0"),
            }),
        ).toHaveLength(2);
        expect(
            findRomPort({
                readDir: () => {
                    throw new Error("ENOENT");
                },
            }),
        ).toBeNull();
    });

    it("extracts and normalizes the ROM serial from the by-id name", () => {
        expect(romSerialFromByIdName(romJtag)).toBe("80:65:99:A5:03:8C");
        expect(romSerialFromByIdName(appCdc)).toBeNull();
        expect(normalizeSerial("80:65:99:a5:03:8c")).toBe("806599A5038C");
        expect(normalizeSerial("  ")).toBeNull();
        expect(
            romCandidatesFromNames([romJtag], "/dev/serial/by-id", () => "/dev/ttyACM0"),
        ).toEqual([
            {
                name: romJtag,
                link: `/dev/serial/by-id/${romJtag}`,
                port: "/dev/ttyACM0",
                serial: "806599A5038C",
            },
        ]);
    });

    it("matches a ROM candidate against the app HID serial and rejects ambiguity", () => {
        const entry = {
            name: romJtag,
            link: `/dev/serial/by-id/${romJtag}`,
            port: "/dev/ttyACM0",
            serial: "806599A5038C",
        };
        const foreign = {
            ...entry,
            name: "usb-Espressif_USB_JTAG_serial_debug_unit_11:22:33:44:55:66-if00",
            serial: "112233445566",
        };
        expect(selectRomCandidate([], { deckSerial: "80:65:99:A5:03:8C" })).toEqual({
            status: "none",
        });
        expect(selectRomCandidate([entry], { deckSerial: "80:65:99:A5:03:8C" })).toMatchObject({
            status: "matched",
            entry,
        });
        expect(selectRomCandidate([entry], { deckSerial: null })).toEqual({
            status: "unidentified",
            entry,
        });
        expect(selectRomCandidate([foreign], { deckSerial: "806599A5038C" })).toMatchObject({
            status: "mismatch",
            entry: foreign,
        });
        expect(selectRomCandidate([entry, foreign], { deckSerial: "806599A5038C" })).toMatchObject({
            status: "ambiguous",
        });
    });

    it("waits for a ROM selection and times out on an empty list", async () => {
        let clock = 0;
        let calls = 0;
        const entry = { name: romJtag, port: "/dev/ttyACM0", serial: "806599A5038C" };
        const found = await waitForRomSelection({
            timeoutMs: 1000,
            pollMs: 100,
            deckSerial: "806599A5038C",
            listCandidates: () => (++calls === 3 ? [entry] : []),
            now: () => clock,
            sleep: async (ms) => {
                clock += ms;
            },
        });
        expect(found).toMatchObject({ status: "matched", entry });

        const timedOut = await waitForRomSelection({
            timeoutMs: 300,
            pollMs: 100,
            listCandidates: () => [],
            now: () => clock,
            sleep: async (ms) => {
                clock += ms;
            },
        });
        expect(timedOut).toEqual({ status: "timeout" });
    });
});

describe("OpenOCD port reappearance wait", () => {
    const romJtag = "usb-Espressif_USB_JTAG_serial_debug_unit_80:65:99:A5:03:8C-if00";
    const entry = {
        name: romJtag,
        link: `/dev/serial/by-id/${romJtag}`,
        port: "/dev/ttyACM0",
        serial: "806599A5038C",
    };

    const fakeClock = () => {
        const state = { clock: 0 };
        return {
            now: () => state.clock,
            sleep: async (ms) => {
                state.clock += ms;
            },
        };
    };

    it("waits for the stale node to disappear before accepting the port", async () => {
        const { now, sleep } = fakeClock();
        let checks = 0;
        const result = await waitForRomPortAfterReset({
            port: "/dev/ttyACM0",
            name: romJtag,
            serial: entry.serial,
            wasPresent: true,
            // stale node exists twice, then disappears, then reappears
            exists: () => {
                checks++;
                return checks <= 2 || checks >= 5;
            },
            listCandidates: () => [entry],
            timeoutMs: 5000,
            disappearTimeoutMs: 2000,
            settleMs: 100,
            pollMs: 50,
            now,
            sleep,
        });
        expect(result).toEqual({ ok: true, port: "/dev/ttyACM0", entry });
        expect(checks).toBeGreaterThanOrEqual(5);
    });

    it("re-resolves a new ttyACM path through the by-id entry", async () => {
        const { now, sleep } = fakeClock();
        let gone = false;
        const moved = { ...entry, port: "/dev/ttyACM1" };
        let existsCalls = 0;
        const result = await waitForRomPortAfterReset({
            port: "/dev/ttyACM0",
            name: romJtag,
            serial: entry.serial,
            wasPresent: true,
            exists: (port) => {
                existsCalls++;
                if (port === "/dev/ttyACM0") {
                    if (existsCalls >= 2) gone = true;
                    return !gone;
                }
                return gone;
            },
            listCandidates: () => (gone ? [moved] : []),
            timeoutMs: 5000,
            disappearTimeoutMs: 2000,
            settleMs: 100,
            pollMs: 50,
            now,
            sleep,
        });
        expect(result).toEqual({ ok: true, port: "/dev/ttyACM1", entry: moved });
    });

    it("accepts a fresh node that re-enumerated at the same path after reset", async () => {
        const { now, sleep } = fakeClock();
        let identityReads = 0;
        const result = await waitForRomPortAfterReset({
            port: "/dev/ttyACM0",
            name: romJtag,
            serial: entry.serial,
            wasPresent: true,
            previousIdentity: "1:100:0:1000:1000",
            exists: () => true,
            readIdentity: () => {
                identityReads++;
                return "1:101:0:2000:2000";
            },
            listCandidates: () => [entry],
            timeoutMs: 5000,
            disappearTimeoutMs: 300,
            settleMs: 0,
            pollMs: 100,
            now,
            sleep,
        });
        expect(result).toEqual({ ok: true, port: "/dev/ttyACM0", entry });
        expect(identityReads).toBeGreaterThanOrEqual(1);
    });

    it("fails on a stale port that never disappears", async () => {
        const { now, sleep } = fakeClock();
        const result = await waitForRomPortAfterReset({
            port: "/dev/ttyACM0",
            exists: () => true,
            timeoutMs: 5000,
            disappearTimeoutMs: 300,
            settleMs: 0,
            pollMs: 100,
            now,
            sleep,
        });
        expect(result).toMatchObject({ ok: false, reason: "stale" });
    });

    it("rejects an unchanged node when its identity matches the pre-reset port", async () => {
        const { now, sleep } = fakeClock();
        const result = await waitForRomPortAfterReset({
            port: "/dev/ttyACM0",
            name: romJtag,
            serial: entry.serial,
            wasPresent: true,
            previousIdentity: "1:100:0:1000:1000",
            exists: () => true,
            readIdentity: () => "1:100:0:1000:1000",
            listCandidates: () => [entry],
            timeoutMs: 5000,
            disappearTimeoutMs: 300,
            settleMs: 0,
            pollMs: 100,
            now,
            sleep,
        });
        expect(result).toMatchObject({ ok: false, reason: "stale" });
    });

    it("extracts a stable identity from stat data and returns null when missing", () => {
        const identity = readPortIdentity("/dev/ttyACM0", () => ({
            dev: 6,
            ino: 42,
            rdev: 10,
            mtimeMs: 1000,
            ctimeMs: 1000,
        }));
        expect(identity).toBe("6:42:10:1000:1000");
        expect(
            readPortIdentity("/dev/ttyACM0", () => {
                throw new Error("ENOENT");
            }),
        ).toBeNull();
    });

    it("rejects multiple candidates and a different serial", async () => {
        const { now, sleep } = fakeClock();
        const other = {
            ...entry,
            name: "usb-Espressif_USB_JTAG_serial_debug_unit_11:22:33:44:55:66-if00",
            port: "/dev/ttyACM1",
            serial: "112233445566",
        };
        const ambiguous = await waitForRomPortAfterReset({
            port: "/dev/ttyACM0",
            serial: entry.serial,
            wasPresent: false,
            exists: () => true,
            listCandidates: () => [entry, other],
            timeoutMs: 1000,
            settleMs: 0,
            pollMs: 50,
            now,
            sleep,
        });
        expect(ambiguous).toMatchObject({ ok: false, reason: "ambiguous" });

        const mismatch = await waitForRomPortAfterReset({
            port: "/dev/ttyACM0",
            serial: entry.serial,
            wasPresent: false,
            exists: () => true,
            listCandidates: () => [other],
            timeoutMs: 1000,
            settleMs: 0,
            pollMs: 50,
            now,
            sleep,
        });
        expect(mismatch).toMatchObject({ ok: false, reason: "mismatch" });
    });

    it("uses the path cycle for a custom port without by-id identity", async () => {
        const { now, sleep } = fakeClock();
        let phase = "present";
        const result = await waitForRomPortAfterReset({
            port: "/dev/ttyUSB9",
            wasPresent: true,
            exists: () => {
                if (phase === "present") {
                    phase = "gone";
                    return true;
                }
                if (phase === "gone") {
                    phase = "back";
                    return false;
                }
                return true;
            },
            timeoutMs: 1000,
            disappearTimeoutMs: 1000,
            settleMs: 50,
            pollMs: 50,
            now,
            sleep,
        });
        expect(result).toMatchObject({ ok: true, port: "/dev/ttyUSB9" });
    });
});

describe("HID helpers", () => {
    const deck = {
        vendorId: 0x303a,
        productId: 0x1001,
        usagePage: 0xff00,
        usage: 0x01,
        product: "LucydDeck",
        path: "/dev/hidraw0",
    };

    it("matches the vendor HID interface and rejects other devices", () => {
        expect(isDeckVendorHid(deck)).toBe(true);
        expect(isDeckVendorHid({ ...deck, usagePage: undefined, usage: undefined })).toBe(true);
        expect(isDeckVendorHid({ ...deck, vendorId: 0x1234 })).toBe(false);
        expect(isDeckVendorHid({ ...deck, productId: 0x2341 })).toBe(false);
        expect(isDeckVendorHid({ ...deck, usagePage: 0x0001 })).toBe(false);
        expect(isDeckVendorHid({ ...deck, product: "USB JTAG/serial debug unit" })).toBe(false);
        expect(isDeckVendorHid(null)).toBe(false);
    });

    it("selects the first matching descriptor", () => {
        const other = { vendorId: 0x303a, productId: 0x1001, usagePage: 0x0001, usage: 0x01 };
        expect(selectDeckHid([other, deck])).toBe(deck);
        expect(selectDeckHid([other])).toBeNull();
    });

    it("builds 64-byte vendor reports and parses framed responses", () => {
        const report = buildHidReport(HID_HOST_ENTER_BOOTLOADER, 0x1234, new Uint8Array([1, 2]));
        expect(report).toHaveLength(64);
        expect(Array.from(report.slice(0, 6))).toEqual([
            HID_REPORT_ID,
            HID_HOST_ENTER_BOOTLOADER,
            0x12,
            0x34,
            1,
            2,
        ]);
        expect(Array.from(buildHidReport(HID_HOST_RESET_SEQUENCE, 0x8001).slice(2, 4))).toEqual([
            0x00, 0x01,
        ]);

        const raw = new Uint8Array(64);
        raw[0] = HID_REPORT_ID;
        raw[1] = HID_DEVICE_ACK;
        raw[2] = 0x12;
        raw[3] = 0x34;
        raw[4] = 0xaa;
        const parsed = parseHidFrame(raw);
        expect(parsed.opcode).toBe(HID_DEVICE_ACK);
        expect(parsed.sequence).toBe(0x1234);
        expect(Array.from(parsed.payload.slice(0, 3))).toEqual([0xaa, 0, 0]);
        const unframed = new Uint8Array([HID_DEVICE_ERROR, 0x00, 0x02, 0x01]);
        expect(parseHidFrame(unframed)).toMatchObject({
            opcode: HID_DEVICE_ERROR,
            sequence: 2,
        });
        expect(describeHidError(HID_ERROR_SEQUENCE)).toBe("ERR_SEQUENCE");
        expect(describeHidError(HID_ERROR_UNKNOWN_COMMAND)).toBe("ERR_UNKNOWN_COMMAND");
        expect(describeHidError(HID_ERROR_NO_TRANSFER)).toBe("ERR_NO_TRANSFER");
        expect(describeHidError(0x99)).toBe("ERR_UNKNOWN(0x99)");
    });
});

describe("command builders", () => {
    it("builds the exact esptool v5 write-flash command", () => {
        expect(
            buildEsptoolFlashArgs({
                port: "/dev/ttyACM0",
                baud: 921600,
                firmwarePath: "/tmp/fw.bin",
            }),
        ).toEqual([
            "--chip",
            "esp32s3",
            "--port",
            "/dev/ttyACM0",
            "--baud",
            "921600",
            "--before",
            "no-reset",
            "--after",
            "no-reset",
            "write-flash",
            "0x10000",
            "/tmp/fw.bin",
        ]);
        expect(APP_SLOT_ADDRESS).toBe(0x10000);
    });

    it("builds the force-download clear and watchdog reset command", () => {
        expect(buildEsptoolBootArgs({ port: "/dev/ttyACM0" })).toEqual([
            "--chip",
            "esp32s3",
            "--port",
            "/dev/ttyACM0",
            "--baud",
            "921600",
            "--before",
            "no-reset",
            "--after",
            "watchdog-reset",
            "write-mem",
            "0x6000812c",
            "0",
            "1",
        ]);
        expect(RTC_CNTL_OPTION1_REG).toBe(0x6000812c);
        expect(RTC_CNTL_FORCE_DOWNLOAD_MASK).toBe(1);
    });

    it("builds the OpenOCD recovery command", () => {
        expect(buildOpenOcdArgs({ scriptsDir: "/opt/openocd/scripts" })).toEqual([
            "-s",
            "/opt/openocd/scripts",
            "-f",
            OPENOCD_BOARD_CONFIG,
            "-c",
            "init; reset; shutdown",
        ]);
    });

    it("builds the OpenOCD boot fallback with force-download read-modify-write", () => {
        const args = buildOpenOcdBootArgs({ scriptsDir: "/opt/openocd/scripts" });
        expect(args.slice(0, 4)).toEqual([
            "-s",
            "/opt/openocd/scripts",
            "-f",
            OPENOCD_BOARD_CONFIG,
        ]);
        const commands = args.at(-1);
        expect(commands).toContain("mrw 0x6000812c");
        expect(commands).toContain("mww 0x6000812c");
        expect(commands).toContain("& 0xfffffffe");
        expect(commands).toContain("reset; shutdown");
        expect(HID_HOST_FILE_CANCEL).toBe(0x33);
    });
});

describe("flash result and retry decisions", () => {
    it("requires exit code 0 and the hash verification line", () => {
        expect(
            verifyFlashResult({
                exitCode: 0,
                signal: null,
                timedOut: false,
                output: "Wrote ...\nHash of data verified.\nStaying in bootloader.",
            }),
        ).toEqual({ ok: true });
        expect(
            verifyFlashResult({
                exitCode: 0,
                signal: null,
                timedOut: false,
                output: "Wrote ...",
            }),
        ).toMatchObject({ ok: false, reason: "missing-hash" });
        expect(
            verifyFlashResult({
                exitCode: 1,
                signal: null,
                timedOut: false,
                output: "Hash of data verified",
            }),
        ).toMatchObject({ ok: false, reason: "exit" });
        expect(
            verifyFlashResult({
                exitCode: null,
                signal: null,
                timedOut: true,
                output: "Connecting...",
            }),
        ).toMatchObject({ ok: false, reason: "timeout" });
    });

    it("allows exactly one OpenOCD recovery only for connection failures", () => {
        expect(nextFlashFailureAction(0)).toBe("openocd-recovery");
        expect(nextFlashFailureAction(1)).toBe("fail");
        expect(nextFlashFailureAction(2)).toBe("fail");
        expect(nextFlashFailureAction(0, "permission")).toBe("fail");
        expect(nextFlashFailureAction(0, "argument")).toBe("fail");
        expect(nextFlashFailureAction(0, "read")).toBe("fail");
    });

    it("classifies esptool failures to decide recovery", () => {
        const fail = (output, exitCode = 1) => ({ exitCode, timedOut: false, output });
        expect(
            classifyFlashFailure({
                exitCode: null,
                timedOut: true,
                output: "Connecting...",
            }),
        ).toBe("connection");
        expect(
            classifyFlashFailure(fail("A fatal error occurred: Failed to connect to ESP32-S3")),
        ).toBe("connection");
        expect(
            classifyFlashFailure(
                fail("Could not open port /dev/ttyACM0: No such file or directory"),
            ),
        ).toBe("connection");
        expect(
            classifyFlashFailure(
                fail("PermissionError: [Errno 13] Permission denied: '/dev/ttyACM0'"),
            ),
        ).toBe("permission");
        expect(
            classifyFlashFailure(fail("A fatal error occurred: Failed to connect to ESP32-S3", 2)),
        ).toBe("connection");
        expect(
            classifyFlashFailure(
                fail("A fatal error occurred: Timed out waiting for packet header", 2),
            ),
        ).toBe("connection");
        expect(
            classifyFlashFailure(fail("A fatal error occurred: MD5 of file does not match", 2)),
        ).toBe("connection");
        expect(classifyFlashFailure(fail("usage: esptool [-h] ...", 2))).toBe("argument");
        expect(
            classifyFlashFailure(fail("esptool: error: argument --port: expected one argument")),
        ).toBe("argument");
        expect(
            classifyFlashFailure(
                fail("usage: esptool [-h] ...\nesptool: error: unrecognized arguments: --fast", 2),
            ),
        ).toBe("argument");
        expect(
            classifyFlashFailure(fail("FileNotFoundError: [Errno 2] No such file or directory")),
        ).toBe("read");
        expect(
            classifyFlashFailure(fail("Failed to read /tmp/fw.bin", 1), {
                firmwarePath: "/tmp/fw.bin",
            }),
        ).toBe("read");
    });
});

describe("pollUntil and formatting", () => {
    it("polls until a value appears and gives up at the deadline", async () => {
        let clock = 0;
        let calls = 0;
        const result = await pollUntil(async () => (++calls === 3 ? "found" : null), {
            timeoutMs: 1000,
            pollMs: 100,
            now: () => clock,
            sleep: async (ms) => {
                clock += ms;
            },
        });
        expect(result).toEqual({ ok: true, value: "found" });
        expect(calls).toBe(3);

        const timedOut = await pollUntil(async () => null, {
            timeoutMs: 300,
            pollMs: 100,
            now: () => clock,
            sleep: async (ms) => {
                clock += ms;
            },
        });
        expect(timedOut).toEqual({ ok: false });
    });

    it("treats a throwing probe as absent", async () => {
        let clock = 0;
        let calls = 0;
        const result = await pollUntil(
            async () => {
                calls++;
                if (calls === 1) {
                    throw new Error("busy");
                }
                return 42;
            },
            {
                timeoutMs: 1000,
                pollMs: 100,
                now: () => clock,
                sleep: async (ms) => {
                    clock += ms;
                },
            },
        );
        expect(result).toEqual({ ok: true, value: 42 });
    });

    it("formats sizes, durations and output tails", () => {
        expect(formatKiB(APP_SLOT_SIZE)).toBe("8064 KiB");
        expect(formatDuration(6543)).toBe("6.5 s");
        expect(tailLines("a\n\nb\rc\nd", 3)).toBe("b\nc\nd");
    });
});
