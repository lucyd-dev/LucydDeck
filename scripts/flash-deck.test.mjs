import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { enterBootloaderViaHid, isMain, main, runProcess } from "./flash-deck.mjs";
import {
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
    RECOVERY_PORT_TIMEOUT_MS,
    buildOpenOcdBootArgs,
} from "./lib/flashDeck.mjs";

const ROM_NAME = "usb-Espressif_USB_JTAG_serial_debug_unit_80:65:99:A5:03:8C-if00";
const DECK_SERIAL = "80:65:99:A5:03:8C";

function captureStream() {
    return {
        chunks: [],
        write(chunk) {
            this.chunks.push(String(chunk));
            return true;
        },
        get text() {
            return this.chunks.join("");
        },
    };
}

class FakeChild extends EventEmitter {
    constructor({ pid = 4242 } = {}) {
        super();
        this.pid = pid;
        this.stdout = new EventEmitter();
        this.stderr = new EventEmitter();
        this.kills = [];
    }

    kill(signal) {
        this.kills.push(signal);
        return true;
    }
}

describe("runProcess", () => {
    it("streams stdout/stderr and returns the exit code and output", async () => {
        const child = new FakeChild();
        const stdout = captureStream();
        const stderr = captureStream();
        const promise = runProcess("esptool", ["--chip", "esp32s3"], {
            timeoutMs: 1000,
            label: "esptool",
            spawnImpl: () => child,
            stdout,
            stderr,
            platform: "linux",
            killImpl: () => {},
        });
        child.stdout.emit("data", Buffer.from("hello\n"));
        child.stderr.emit("data", Buffer.from("warn\n"));
        child.emit("close", 0, null);
        const result = await promise;
        expect(result).toMatchObject({
            exitCode: 0,
            signal: null,
            timedOut: false,
            output: "hello\nwarn\n",
        });
        expect(result.spawnError).toBeUndefined();
        expect(stdout.text).toBe("hello\n");
        expect(stderr.text).toBe("warn\n");
    });

    it("returns spawn errors when spawn throws or emits error", async () => {
        const thrown = await runProcess("missing", [], {
            timeoutMs: 100,
            label: "missing",
            spawnImpl: () => {
                throw new Error("ENOENT");
            },
            stdout: captureStream(),
            stderr: captureStream(),
        });
        expect(thrown.spawnError).toBeInstanceOf(Error);
        expect(thrown.spawnError.message).toBe("ENOENT");

        const child = new FakeChild();
        const emitted = runProcess("missing", [], {
            timeoutMs: 100,
            label: "missing",
            spawnImpl: () => child,
            stdout: captureStream(),
            stderr: captureStream(),
        });
        child.emit("error", new Error("spawn failed"));
        const result = await emitted;
        expect(result.spawnError.message).toBe("spawn failed");
        expect(result.exitCode).toBeNull();
    });

    it("returns a non-zero exit code", async () => {
        const child = new FakeChild();
        const promise = runProcess("esptool", [], {
            timeoutMs: 1000,
            label: "esptool",
            spawnImpl: () => child,
            stdout: captureStream(),
            stderr: captureStream(),
        });
        child.emit("close", 3, null);
        await expect(promise).resolves.toMatchObject({ exitCode: 3, timedOut: false });
    });

    it("kills the process group with SIGTERM then SIGKILL on timeout", async () => {
        const child = new FakeChild({ pid: 999 });
        const stderr = captureStream();
        const kills = [];
        const promise = runProcess("esptool", [], {
            timeoutMs: 5,
            label: "esptool",
            spawnImpl: () => child,
            stdout: captureStream(),
            stderr,
            platform: "linux",
            hardKillDelayMs: 10,
            killImpl: (pid, signal) => {
                kills.push([pid, signal]);
                if (signal === "SIGKILL") {
                    queueMicrotask(() => child.emit("close", null, "SIGKILL"));
                }
            },
        });
        const result = await promise;
        expect(result).toMatchObject({ timedOut: true, exitCode: null, signal: "SIGKILL" });
        expect(kills).toEqual([
            [-999, "SIGTERM"],
            [-999, "SIGKILL"],
        ]);
        expect(stderr.text).toContain("no completion after");
    });

    it("forwards SIGINT and SIGTERM to the process group and waits for close", async () => {
        const child = new FakeChild({ pid: 321 });
        const kills = [];
        const signalSource = new EventEmitter();
        const promise = runProcess("esptool", [], {
            timeoutMs: 5000,
            label: "esptool",
            spawnImpl: () => child,
            stdout: captureStream(),
            stderr: captureStream(),
            platform: "linux",
            killImpl: (pid, signal) => {
                kills.push([pid, signal]);
                if (signal === "SIGTERM") {
                    queueMicrotask(() => child.emit("close", null, "SIGTERM"));
                }
            },
            signalSource,
        });
        signalSource.emit("SIGTERM");
        const result = await promise;
        expect(kills).toEqual([[-321, "SIGTERM"]]);
        expect(result).toMatchObject({
            timedOut: false,
            interrupted: "SIGTERM",
            signal: "SIGTERM",
        });
        expect(signalSource.listenerCount("SIGINT")).toBe(0);
        expect(signalSource.listenerCount("SIGTERM")).toBe(0);

        const secondChild = new FakeChild({ pid: 654 });
        const secondKills = [];
        const secondSource = new EventEmitter();
        const second = runProcess("openocd", [], {
            timeoutMs: 5000,
            label: "openocd",
            spawnImpl: () => secondChild,
            stdout: captureStream(),
            stderr: captureStream(),
            platform: "linux",
            killImpl: (pid, signal) => {
                secondKills.push([pid, signal]);
                if (signal === "SIGINT") {
                    queueMicrotask(() => secondChild.emit("close", null, "SIGINT"));
                }
            },
            signalSource: secondSource,
        });
        secondSource.emit("SIGINT");
        const secondResult = await second;
        expect(secondKills).toEqual([[-654, "SIGINT"]]);
        expect(secondResult).toMatchObject({ interrupted: "SIGINT" });
    });

    it("does not send SIGKILL when SIGTERM ends the process", async () => {
        const child = new FakeChild({ pid: 999 });
        const kills = [];
        const promise = runProcess("esptool", [], {
            timeoutMs: 5,
            label: "esptool",
            spawnImpl: () => child,
            stdout: captureStream(),
            stderr: captureStream(),
            platform: "linux",
            hardKillDelayMs: 50,
            killImpl: (pid, signal) => {
                kills.push([pid, signal]);
                if (signal === "SIGTERM") {
                    queueMicrotask(() => child.emit("close", null, "SIGTERM"));
                }
            },
        });
        const result = await promise;
        expect(result).toMatchObject({ timedOut: true, signal: "SIGTERM" });
        expect(kills).toEqual([[-999, "SIGTERM"]]);
    });
});

class FakeHidDevice extends EventEmitter {
    constructor(responder) {
        super();
        this.responder = responder;
        this.writes = [];
        this.closed = false;
    }

    write(buffer) {
        const bytes = new Uint8Array(buffer);
        const opcode = bytes[1];
        const sequence = (bytes[2] << 8) | bytes[3];
        const writeNumber = this.writes.length + 1;
        this.writes.push({ opcode, sequence });
        const response = this.responder(opcode, writeNumber);
        if (response === "timeout") {
            return Promise.resolve();
        }
        queueMicrotask(() => {
            const raw = new Uint8Array(64);
            raw[0] = HID_REPORT_ID;
            raw[1] = response.opcode ?? HID_DEVICE_ACK;
            raw[2] = (sequence >> 8) & 0xff;
            raw[3] = sequence & 0xff;
            if (response.code !== undefined) {
                raw[4] = response.code;
            }
            this.emit("data", Buffer.from(raw));
        });
        return Promise.resolve();
    }

    close() {
        this.closed = true;
        return Promise.resolve();
    }
}

const DECK_HID = {
    vendorId: 0x303a,
    productId: 0x1001,
    usagePage: 0xff00,
    usage: 0x01,
    product: "LucydDeck",
    path: "/dev/hidraw0",
    serialNumber: DECK_SERIAL,
};

function captureLogger() {
    return {
        logs: [],
        warns: [],
        log(message) {
            this.logs.push(message);
        },
        warn(message) {
            this.warns.push(message);
        },
    };
}

async function runHandshake(responder, { ackTimeoutMs = 100 } = {}) {
    const device = new FakeHidDevice(responder);
    const logger = captureLogger();
    const descriptor = await enterBootloaderViaHid({
        listHidDevices: async () => [DECK_HID],
        openHidDevice: async () => device,
        logger,
        ackTimeoutMs,
    });
    return { descriptor, device, logger };
}

describe("HID bootloader handoff", () => {
    it("resets sequence, cancels transfer and enters bootloader with rising sequence", async () => {
        const { descriptor, device, logger } = await runHandshake(() => ({
            opcode: HID_DEVICE_ACK,
        }));
        expect(descriptor).toBe(DECK_HID);
        expect(device.writes.map((entry) => entry.opcode)).toEqual([
            HID_HOST_RESET_SEQUENCE,
            HID_HOST_FILE_CANCEL,
            HID_HOST_ENTER_BOOTLOADER,
        ]);
        expect(device.writes.map((entry) => entry.sequence)).toEqual([1, 2, 3]);
        expect(device.closed).toBe(true);
        expect(logger.logs).toContain("[hid] EnterBootloader acknowledged");
    });

    it("ignores ERR_NO_TRANSFER on CMD_FILE_CANCEL", async () => {
        const { device } = await runHandshake((opcode) =>
            opcode === HID_HOST_FILE_CANCEL
                ? { opcode: HID_DEVICE_ERROR, code: HID_ERROR_NO_TRANSFER }
                : { opcode: HID_DEVICE_ACK },
        );
        expect(device.writes.map((entry) => entry.opcode)).toEqual([
            HID_HOST_RESET_SEQUENCE,
            HID_HOST_FILE_CANCEL,
            HID_HOST_ENTER_BOOTLOADER,
        ]);
        expect(device.closed).toBe(true);
    });

    it("retries Reset+Enter once on ERR_SEQUENCE with continued sequence numbers", async () => {
        const { device, logger } = await runHandshake((opcode, writeNumber) => {
            if (writeNumber === 2) {
                return { opcode: HID_DEVICE_ERROR, code: HID_ERROR_NO_TRANSFER };
            }
            if (writeNumber === 3) {
                return { opcode: HID_DEVICE_ERROR, code: HID_ERROR_SEQUENCE };
            }
            return { opcode: HID_DEVICE_ACK };
        });
        expect(device.writes.map((entry) => entry.opcode)).toEqual([
            HID_HOST_RESET_SEQUENCE,
            HID_HOST_FILE_CANCEL,
            HID_HOST_ENTER_BOOTLOADER,
            HID_HOST_RESET_SEQUENCE,
            HID_HOST_ENTER_BOOTLOADER,
        ]);
        expect(device.writes.map((entry) => entry.sequence)).toEqual([1, 2, 3, 4, 5]);
        expect(logger.logs).toContain("[hid] EnterBootloader acknowledged on retry");
        expect(logger.warns.some((line) => line.includes("ERR_SEQUENCE"))).toBe(true);
        expect(device.closed).toBe(true);
    });

    it("aborts after a second ERR_SEQUENCE instead of looping", async () => {
        const device = new FakeHidDevice((opcode, writeNumber) => {
            if (opcode === HID_HOST_ENTER_BOOTLOADER) {
                return { opcode: HID_DEVICE_ERROR, code: HID_ERROR_SEQUENCE };
            }
            if (opcode === HID_HOST_FILE_CANCEL && writeNumber === 2) {
                return { opcode: HID_DEVICE_ERROR, code: HID_ERROR_NO_TRANSFER };
            }
            return { opcode: HID_DEVICE_ACK };
        });
        await expect(
            enterBootloaderViaHid({
                listHidDevices: async () => [DECK_HID],
                openHidDevice: async () => device,
                logger: captureLogger(),
                ackTimeoutMs: 100,
            }),
        ).rejects.toThrow(/rejected CMD_ENTER_BOOTLOADER: ERR_SEQUENCE/);
        expect(device.writes).toHaveLength(5);
        expect(device.closed).toBe(true);
    });

    it("aborts immediately on a definitive device error", async () => {
        const device = new FakeHidDevice((opcode) => {
            if (opcode === HID_HOST_ENTER_BOOTLOADER) {
                return { opcode: HID_DEVICE_ERROR, code: HID_ERROR_NO_TRANSFER };
            }
            return { opcode: HID_DEVICE_ACK };
        });
        await expect(
            enterBootloaderViaHid({
                listHidDevices: async () => [DECK_HID],
                openHidDevice: async () => device,
                logger: captureLogger(),
                ackTimeoutMs: 100,
            }),
        ).rejects.toThrow(/rejected CMD_ENTER_BOOTLOADER: ERR_NO_TRANSFER/);
        expect(device.writes).toHaveLength(3);
        expect(device.closed).toBe(true);
    });

    it("reports old firmware without retrying", async () => {
        const device = new FakeHidDevice((opcode) => {
            if (opcode === HID_HOST_ENTER_BOOTLOADER) {
                return { opcode: HID_DEVICE_ERROR, code: HID_ERROR_UNKNOWN_COMMAND };
            }
            return { opcode: HID_DEVICE_ACK };
        });
        await expect(
            enterBootloaderViaHid({
                listHidDevices: async () => [DECK_HID],
                openHidDevice: async () => device,
                logger: captureLogger(),
                ackTimeoutMs: 100,
            }),
        ).rejects.toThrow(/predates CMD_ENTER_BOOTLOADER/);
        expect(device.writes).toHaveLength(3);
        expect(device.closed).toBe(true);
    });

    it("treats a CMD_RESET_SEQUENCE timeout as a handshake failure", async () => {
        const device = new FakeHidDevice((opcode) =>
            opcode === HID_HOST_RESET_SEQUENCE ? "timeout" : { opcode: HID_DEVICE_ACK },
        );
        await expect(
            enterBootloaderViaHid({
                listHidDevices: async () => [DECK_HID],
                openHidDevice: async () => device,
                logger: captureLogger(),
                ackTimeoutMs: 5,
            }),
        ).rejects.toThrow(
            /CMD_RESET_SEQUENCE.*timed out.*Close the deck app and any serial monitor/,
        );
        expect(device.writes.map((entry) => entry.opcode)).toEqual([HID_HOST_RESET_SEQUENCE]);
        expect(device.closed).toBe(true);
    });
});

const ROM_ENTRY = {
    name: ROM_NAME,
    link: `/dev/serial/by-id/${ROM_NAME}`,
    port: "/dev/ttyACM0",
    serial: "806599A5038C",
};

function createMainHarness(overrides = {}) {
    const stdout = captureStream();
    const stderr = captureStream();
    const clock = { value: 0 };
    const calls = [];
    const state = {
        romCandidates: [ROM_ENTRY],
        hidDevices: [DECK_HID],
        flashResults: [],
        bootResetResult: { exitCode: 0, output: "" },
        openocdResult: { exitCode: 0, output: "" },
        openocdBootResult: { exitCode: 0, output: "" },
        ...overrides.state,
    };
    const deps = {
        stdout,
        stderr,
        stdin: { isTTY: false },
        cwd: "/tmp",
        now: () => clock.value,
        sleep: async (ms) => {
            clock.value += ms;
        },
        validateFirmwareFile: () => ({ ok: true, size: 1024 }),
        resolveEsptool: () => "/fake/esptool",
        resolveOpenOcd: () => "/fake/openocd",
        resolveOpenOcdScripts: () => "/fake/scripts",
        checkExecutable: () => {},
        listHidDevices: async () => state.hidDevices,
        openHidDevice: async () => {
            throw new Error("unexpected HID open");
        },
        listRomCandidates: () => state.romCandidates,
        existsSync: () => true,
        confirmRomPort: async () => false,
        runProcess: async (command, args, options) => {
            calls.push({ command, args, options });
            if (command === "/fake/openocd") {
                if (options.label === "openocd-boot") {
                    return state.openocdBootResult;
                }
                return state.openocdResult;
            }
            if (options.label === "esptool-reset") {
                return state.bootResetResult;
            }
            if (options.label === "esptool") {
                return (
                    state.flashResults.shift() ?? { exitCode: 0, output: "Hash of data verified" }
                );
            }
            throw new Error(`unexpected command ${command}`);
        },
        ...overrides.deps,
    };
    return { deps, state, stdout, stderr, clock, calls };
}

describe("flash runner main", () => {
    it("flashes, verifies the hash and boots back into the app", async () => {
        const { deps, stdout, calls } = createMainHarness();
        const code = await main(["/tmp/fw.bin"], deps);
        expect(code).toBe(0);
        expect(calls).toHaveLength(2);
        expect(calls[0].args).toContain("write-flash");
        expect(calls[0].args).toContain("/dev/ttyACM0");
        expect(calls[1].args).toContain("watchdog-reset");
        expect(calls[1].args).toContain("write-mem");
        expect(stdout.text).toContain("[flash] Hash of data verified.");
        expect(stdout.text).toContain("Done in 0.0 s");
    });

    it("runs one OpenOCD recovery and retries after a connection failure", async () => {
        const { deps, state, calls, stdout } = createMainHarness();
        state.flashResults = [
            { exitCode: 1, output: "A fatal error occurred: Failed to connect to ESP32-S3" },
            { exitCode: 0, output: "Wrote...\nHash of data verified." },
        ];
        const code = await main(["/tmp/fw.bin"], deps);
        expect(code).toBe(0);
        const flashCalls = calls.filter((call) => call.options.label === "esptool");
        const openocdCalls = calls.filter((call) => call.options.label === "openocd");
        expect(flashCalls).toHaveLength(2);
        expect(openocdCalls).toHaveLength(1);
        expect(openocdCalls[0].args).toContain(OPENOCD_BOARD_CONFIG);
        expect(openocdCalls[0].args).toContain("init; reset; shutdown");
        expect(stdout.text).toContain("[recovery] ROM bootloader port ready: /dev/ttyACM0");
    });

    it("reuses a still-present ROM port with unchanged identity after OpenOCD reset", async () => {
        const { deps, state, calls, stdout } = createMainHarness();
        state.flashResults = [
            { exitCode: 1, output: "Write timeout" },
            { exitCode: 0, output: "Wrote...\nHash of data verified." },
        ];
        const events = [];
        const originalRunProcess = deps.runProcess;
        deps.runProcess = async (command, args, options) => {
            events.push(`run:${options.label}`);
            return originalRunProcess(command, args, options);
        };
        deps.existsSync = (port) => {
            events.push(`exists:${port}`);
            return true;
        };
        const code = await main(["/tmp/fw.bin"], deps);
        expect(code).toBe(0);
        const openocdIndex = events.indexOf("run:openocd");
        const existsIndex = events.indexOf("exists:/dev/ttyACM0");
        expect(openocdIndex).toBeGreaterThanOrEqual(0);
        expect(existsIndex).toBeGreaterThan(openocdIndex);
        const flashCalls = calls.filter((call) => call.options.label === "esptool");
        expect(flashCalls).toHaveLength(2);
        expect(flashCalls[1].args).toContain("/dev/ttyACM0");
        expect(stdout.text).toContain("[recovery] ROM bootloader port ready: /dev/ttyACM0");
    });

    it("waits for a missing ROM port after OpenOCD reset and reports the timeout", async () => {
        const { deps, state, stderr, clock, calls } = createMainHarness();
        state.flashResults = [{ exitCode: 1, output: "Write timeout" }];
        deps.existsSync = (filePath) => filePath !== "/dev/ttyACM0";
        const code = await main(["/tmp/fw.bin"], deps);
        expect(code).toBe(1);
        expect(calls.filter((call) => call.options.label === "esptool")).toHaveLength(1);
        expect(clock.value).toBeGreaterThanOrEqual(RECOVERY_PORT_TIMEOUT_MS);
        expect(stderr.text).toContain(
            "The ROM bootloader port /dev/ttyACM0 was not available after the OpenOCD reset",
        );
    });

    it("runs one OpenOCD recovery and retries when esptool exits 2 on a connect error", async () => {
        const { deps, state, calls, stdout } = createMainHarness();
        state.flashResults = [
            {
                exitCode: 2,
                output: "esptool v5.6.0\nA fatal error occurred: Failed to connect to ESP32-S3: No serial data received.",
            },
            { exitCode: 0, output: "Wrote...\nHash of data verified." },
        ];
        const code = await main(["/tmp/fw.bin"], deps);
        expect(code).toBe(0);
        const flashCalls = calls.filter((call) => call.options.label === "esptool");
        const openocdCalls = calls.filter((call) => call.options.label === "openocd");
        expect(flashCalls).toHaveLength(2);
        expect(openocdCalls).toHaveLength(1);
        expect(stdout.text).toContain("[recovery] ROM bootloader port ready: /dev/ttyACM0");
    });

    it("stops without recovery when esptool is interrupted by a signal", async () => {
        const { deps, state, stderr, calls } = createMainHarness();
        state.flashResults = [{ exitCode: null, interrupted: "SIGINT", output: "" }];
        const code = await main(["/tmp/fw.bin"], deps);
        expect(code).toBe(130);
        expect(calls.filter((call) => call.options.label === "esptool")).toHaveLength(1);
        expect(calls.filter((call) => call.options.label === "openocd")).toHaveLength(0);
        expect(stderr.text).toContain("interrupted by SIGINT");
    });

    it("treats a missing hash as a failed attempt and recovers once", async () => {
        const { deps, state, calls } = createMainHarness();
        state.flashResults = [
            { exitCode: 0, output: "Wrote 1024 bytes, no verification line" },
            { exitCode: 0, output: "Hash of data verified" },
        ];
        const code = await main(["/tmp/fw.bin"], deps);
        expect(code).toBe(0);
        expect(calls.filter((call) => call.options.label === "esptool")).toHaveLength(2);
        expect(calls.filter((call) => call.options.label === "openocd")).toHaveLength(1);
    });

    it("fails non-zero after a second failed attempt", async () => {
        const { deps, state, stderr, calls } = createMainHarness();
        state.flashResults = [
            { exitCode: 1, output: "Failed to connect" },
            { exitCode: 1, output: "Failed to connect again" },
        ];
        const code = await main(["/tmp/fw.bin"], deps);
        expect(code).toBe(1);
        expect(calls.filter((call) => call.options.label === "esptool")).toHaveLength(2);
        expect(calls.filter((call) => call.options.label === "esptool-reset")).toHaveLength(0);
        expect(stderr.text).toContain("after one OpenOCD recovery");
        expect(stderr.text).toContain("Failed to connect again");
    });

    it("skips OpenOCD recovery for permission and argument failures", async () => {
        for (const output of [
            "PermissionError: [Errno 13] Permission denied: '/dev/ttyACM0'",
            "usage: esptool [-h] ...",
        ]) {
            const { deps, state, stderr, calls } = createMainHarness();
            state.flashResults = [{ exitCode: 1, output }];
            const code = await main(["/tmp/fw.bin"], deps);
            expect(code).toBe(1);
            expect(calls.filter((call) => call.options.label === "esptool")).toHaveLength(1);
            expect(calls.filter((call) => call.options.label === "openocd")).toHaveLength(0);
            expect(stderr.text).toContain("OpenOCD recovery not attempted");
        }
    });

    it("falls back to OpenOCD boot with read-modify-write after a failed esptool reset", async () => {
        const { deps, state, stdout, stderr, calls } = createMainHarness();
        state.bootResetResult = { exitCode: 1, output: "write-mem failed" };
        const code = await main(["/tmp/fw.bin"], deps);
        expect(code).toBe(0);
        const bootCall = calls.find((call) => call.options.label === "openocd-boot");
        expect(bootCall).toBeDefined();
        expect(bootCall.args).toEqual(buildOpenOcdBootArgs({ scriptsDir: "/fake/scripts" }));
        expect(bootCall.args.at(-1)).toContain("mrw 0x6000812c");
        expect(bootCall.args.at(-1)).toContain("mww 0x6000812c");
        expect(bootCall.args.at(-1)).toContain("& 0xfffffffe");
        expect(stderr.text).toContain("esptool reset failed (exit code 1)");
        expect(stdout.text).toContain("[deck] OpenOCD cleared the force-download bit");
    });

    it("distinguishes esptool and OpenOCD boot fallback failures when the app does not return", async () => {
        const { deps, state, stderr, clock } = createMainHarness({
            deps: {
                listHidDevices: async () => {
                    // First call reads the deck identity; later boot probes see no app.
                    return state.hidReads++ === 0 ? [DECK_HID] : [];
                },
            },
        });
        state.hidReads = 0;
        state.bootResetResult = { exitCode: 1, output: "write-mem failed" };
        state.openocdBootResult = { exitCode: 1, output: "openocd could not attach" };
        const code = await main(["/tmp/fw.bin"], deps);
        expect(code).toBe(1);
        expect(clock.value).toBeGreaterThanOrEqual(20000);
        expect(stderr.text).toContain("esptool write-mem reset failed (exit code 1)");
        expect(stderr.text).toContain("OpenOCD boot fallback failed with exit code 1");
    });

    it("rejects a ROM candidate with a different serial", async () => {
        const { deps, state, stderr, calls } = createMainHarness();
        state.romCandidates = [
            {
                ...ROM_ENTRY,
                serial: "112233445566",
                name: "usb-Espressif_USB_JTAG_serial_debug_unit_11:22:33:44:55:66-if00",
            },
        ];
        const code = await main(["/tmp/fw.bin"], deps);
        expect(code).toBe(1);
        expect(calls).toHaveLength(0);
        expect(stderr.text).toContain("does not match the deck's serial");
        expect(stderr.text).toContain("--port /dev/ttyACM0");
    });

    it("rejects multiple ROM candidates", async () => {
        const { deps, state, stderr, calls } = createMainHarness();
        state.romCandidates = [
            ROM_ENTRY,
            {
                ...ROM_ENTRY,
                port: "/dev/ttyACM1",
                name: "usb-Espressif_USB_JTAG_serial_debug_unit_11:22:33:44:55:66-if00",
                serial: "112233445566",
            },
        ];
        const code = await main(["/tmp/fw.bin"], deps);
        expect(code).toBe(1);
        expect(calls).toHaveLength(0);
        expect(stderr.text).toContain("Multiple ROM bootloader candidates");
    });

    it("requires confirmation when the deck serial is unknown, and accepts --port", async () => {
        const declined = createMainHarness({
            state: { hidDevices: [], romCandidates: [ROM_ENTRY] },
        });
        const declinedCode = await main(["/tmp/fw.bin"], declined.deps);
        expect(declinedCode).toBe(1);
        expect(declined.calls).toHaveLength(0);
        expect(declined.stderr.text).toContain("unidentified device");
        expect(declined.stderr.text).toContain("--port /dev/ttyACM0");

        let confirmedHidReads = 0;
        const confirmed = createMainHarness({
            state: { hidDevices: [], romCandidates: [ROM_ENTRY] },
            deps: {
                confirmRomPort: async () => true,
                listHidDevices: async () => (++confirmedHidReads === 1 ? [] : [DECK_HID]),
            },
        });
        const confirmedCode = await main(["/tmp/fw.bin"], confirmed.deps);
        expect(confirmedCode).toBe(0);
        expect(confirmed.calls.filter((call) => call.options.label === "esptool")).toHaveLength(1);

        let explicitHidReads = 0;
        const explicit = createMainHarness({
            state: {
                hidDevices: [],
                romCandidates: [{ ...ROM_ENTRY, serial: "112233445566" }],
            },
            deps: {
                listHidDevices: async () => (++explicitHidReads === 1 ? [] : [DECK_HID]),
            },
        });
        const explicitCode = await main(["/tmp/fw.bin", "--port", "/dev/ttyACM0"], explicit.deps);
        expect(explicitCode).toBe(0);
    });

    it("re-resolves an explicit --port through its by-id entry during recovery", async () => {
        const moved = { ...ROM_ENTRY, port: "/dev/ttyACM1" };
        const { deps, state, calls } = createMainHarness();
        state.romCandidates = [ROM_ENTRY];
        state.flashResults = [
            { exitCode: 1, output: "Failed to connect" },
            { exitCode: 0, output: "Hash of data verified" },
        ];
        const originalRunProcess = deps.runProcess;
        deps.runProcess = async (command, args, options) => {
            const result = await originalRunProcess(command, args, options);
            if (options.label === "openocd") {
                state.romCandidates = [moved];
            }
            return result;
        };
        const code = await main(["/tmp/fw.bin", "--port", "/dev/ttyACM0"], deps);
        expect(code).toBe(0);
        const flashCalls = calls.filter((call) => call.options.label === "esptool");
        expect(flashCalls[0].args).toContain("/dev/ttyACM0");
        expect(flashCalls[1].args).toContain("/dev/ttyACM1");
        const resetCall = calls.find((call) => call.options.label === "esptool-reset");
        expect(resetCall.args).toContain("/dev/ttyACM1");
    });

    it("does not wait for the ROM port after a definitive HID handoff error", async () => {
        const { deps, state, stderr, clock, calls } = createMainHarness({
            deps: {
                listHidDevices: async () => [DECK_HID],
                openHidDevice: async () =>
                    new FakeHidDevice((opcode) =>
                        opcode === HID_HOST_ENTER_BOOTLOADER
                            ? { opcode: HID_DEVICE_ERROR, code: HID_ERROR_UNKNOWN_COMMAND }
                            : { opcode: HID_DEVICE_ACK },
                    ),
            },
        });
        state.romCandidates = [];
        const code = await main(["/tmp/fw.bin"], deps);
        expect(code).toBe(1);
        expect(calls).toHaveLength(0);
        expect(clock.value).toBe(0);
        expect(stderr.text).toContain("predates CMD_ENTER_BOOTLOADER");
    });

    it("hands off through HID and flashes after the ROM port appears", async () => {
        const writes = [];
        const device = new FakeHidDevice((opcode) => {
            writes.push(opcode);
            if (opcode === HID_HOST_FILE_CANCEL) {
                return { opcode: HID_DEVICE_ERROR, code: HID_ERROR_NO_TRANSFER };
            }
            return { opcode: HID_DEVICE_ACK };
        });
        const { deps, state } = createMainHarness({
            deps: {
                listHidDevices: async () => [DECK_HID],
                openHidDevice: async () => device,
                waitForRomSelection: async () => ({ status: "matched", entry: ROM_ENTRY }),
            },
        });
        state.romCandidates = [];
        const code = await main(["/tmp/fw.bin"], deps);
        expect(code).toBe(0);
        expect(writes).toEqual([
            HID_HOST_RESET_SEQUENCE,
            HID_HOST_FILE_CANCEL,
            HID_HOST_ENTER_BOOTLOADER,
        ]);
    });

    it("isMain detects the direct CLI invocation only", () => {
        expect(isMain(import.meta.url, process.argv[1])).toBe(false);
        expect(isMain(import.meta.url, "")).toBe(false);
    });
});
