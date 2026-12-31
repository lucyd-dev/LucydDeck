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
    HID_HOST_ENTER_BOOTLOADER,
    HID_HOST_RESET_SEQUENCE,
    HID_REPORT_ID,
    OPENOCD_BOARD_CONFIG,
    RTC_CNTL_FORCE_DOWNLOAD_MASK,
    RTC_CNTL_OPTION1_REG,
    buildEsptoolBootArgs,
    buildEsptoolFlashArgs,
    buildHidReport,
    buildOpenOcdArgs,
    findRomPort,
    formatDuration,
    formatKiB,
    isDeckVendorHid,
    nextFlashFailureAction,
    parseArgs,
    parseHidFrame,
    pickRomByIdName,
    pollUntil,
    resolveRomPortFromNames,
    selectDeckHid,
    tailLines,
    validateFirmwareFile,
    verifyFlashResult,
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
        expect(validateFirmwareFile("fw.bin", statOf(APP_SLOT_SIZE + 1))).toMatchObject({
            ok: false,
            code: "size",
        });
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
        });
        expect(
            resolveRomPortFromNames([romJtag], "/dev/serial/by-id", () => {
                throw new Error("gone");
            }),
        ).toMatchObject({ port: `/dev/serial/by-id/${romJtag}` });
    });

    it("reads /dev/serial/by-id and tolerates a missing directory", () => {
        expect(
            findRomPort({ readDir: () => [appCdc, romJtag], realpath: () => "/dev/ttyACM0" }),
        ).toMatchObject({ port: "/dev/ttyACM0" });
        expect(
            findRomPort({
                readDir: () => {
                    throw new Error("ENOENT");
                },
            }),
        ).toBeNull();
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

    it("allows exactly one OpenOCD recovery", () => {
        expect(nextFlashFailureAction(0)).toBe("openocd-recovery");
        expect(nextFlashFailureAction(1)).toBe("fail");
        expect(nextFlashFailureAction(2)).toBe("fail");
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
