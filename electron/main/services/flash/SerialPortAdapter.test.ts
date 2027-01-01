import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { SerialPortAdapter } from "./SerialPortAdapter";

class FakePort extends EventEmitter {
    readonly written: Buffer[] = [];
    opened = false;
    closed = false;
    signals: unknown = null;
    baudRate: number | null = null;
    drainCalls = 0;
    writeError: Error | null = null;
    openError: Error | null = null;
    deferOpen = false;
    closeCalls = 0;
    private pendingOpen: ((error: Error | null) => void) | null = null;

    open(callback: (error: Error | null) => void): void {
        this.opened = true;
        if (this.deferOpen) {
            this.pendingOpen = callback;
            return;
        }
        callback(this.openError);
    }

    resolveOpen(error: Error | null = null): void {
        const callback = this.pendingOpen;
        this.pendingOpen = null;
        callback?.(error);
    }

    close(callback: () => void): void {
        this.closeCalls += 1;
        this.closed = true;
        callback();
    }

    write(data: Buffer, callback: (error: Error | null) => void): void {
        this.written.push(data);
        callback(this.writeError);
    }

    drain(): void {
        // Never calls back: a write that waits on drain would hang forever on
        // a USB-CDC port that is not ready yet.
        this.drainCalls += 1;
    }

    set(options: unknown, callback: (error: Error | null) => void): void {
        this.signals = options;
        callback(null);
    }

    update(options: { baudRate: number }, callback: (error: Error | null) => void): void {
        this.baudRate = options.baudRate;
        callback(null);
    }
}

function makeAdapter() {
    const port = new FakePort();
    const adapter = new SerialPortAdapter(
        "/dev/ttyACM1",
        () => port as unknown as import("serialport").SerialPort,
    );
    return { port, adapter };
}

describe("SerialPortAdapter", () => {
    it("opens the native port and forwards read data", async () => {
        const { port, adapter } = makeAdapter();
        await adapter.open({ baudRate: 115200 });
        expect(port.opened).toBe(true);

        const reader = adapter.readable!.getReader();
        port.emit("data", Buffer.from([1, 2, 3]));
        await expect(reader.read()).resolves.toEqual({
            value: new Uint8Array([1, 2, 3]),
            done: false,
        });
        reader.releaseLock();
        await adapter.close();
    });

    it("writes through the port without draining", async () => {
        const { port, adapter } = makeAdapter();
        await adapter.open();

        const writer = adapter.writable!.getWriter();
        await writer.write(new Uint8Array([4, 5]));
        writer.releaseLock();

        expect(port.written).toEqual([Buffer.from([4, 5])]);
        expect(port.drainCalls).toBe(0);
        await adapter.close();
    });

    it("rejects the write when the port reports an error", async () => {
        const { port, adapter } = makeAdapter();
        await adapter.open();
        port.writeError = new Error("write failed");

        const writer = adapter.writable!.getWriter();
        await expect(writer.write(new Uint8Array([1]))).rejects.toThrow("write failed");
        writer.releaseLock();

        expect(port.drainCalls).toBe(0);
        await adapter.close();
    });

    it("maps control signals and in-place baud changes", async () => {
        const { port, adapter } = makeAdapter();
        await adapter.open();

        await adapter.setSignals({ dataTerminalReady: true, requestToSend: false });
        await adapter.setBaudRate(460800);

        expect(port.signals).toEqual({ dtr: true, rts: false, brk: undefined });
        expect(port.baudRate).toBe(460800);
        await adapter.close();
    });

    it("closes a pending reader with the port", async () => {
        const { port, adapter } = makeAdapter();
        await adapter.open();
        const reader = adapter.readable!.getReader();
        const pending = reader.read();

        await adapter.close();

        await expect(pending).resolves.toEqual({ value: undefined, done: true });
        expect(port.closed).toBe(true);
        reader.releaseLock();
    });

    it("closes a port whose open completes after close()", async () => {
        const port = new FakePort();
        port.deferOpen = true;
        const adapter = new SerialPortAdapter(
            "/dev/ttyACM1",
            () => port as unknown as import("serialport").SerialPort,
        );

        const opening = adapter.open();
        expect(port.opened).toBe(true);

        // Simulates the connect timeout calling close() while open() hangs.
        await adapter.close();
        expect(port.closed).toBe(true);

        port.resolveOpen();
        await opening;

        expect(port.closed).toBe(true);
        expect(port.closeCalls).toBeGreaterThanOrEqual(2);
        expect(adapter.readable).toBeNull();
        expect(adapter.writable).toBeNull();
        expect(port.listenerCount("data")).toBe(0);
    });

    it("rolls back the port when the native open fails", async () => {
        const first = new FakePort();
        first.openError = new Error("open failed");
        const second = new FakePort();
        const ports = [first, second];
        const adapter = new SerialPortAdapter(
            "/dev/ttyACM1",
            () => ports.shift()! as unknown as import("serialport").SerialPort,
        );

        await expect(adapter.open()).rejects.toThrow("open failed");
        expect(adapter.readable).toBeNull();
        expect(adapter.writable).toBeNull();

        await adapter.open();
        expect(second.opened).toBe(true);
        expect(adapter.writable).not.toBeNull();
        await adapter.close();
        expect(second.closed).toBe(true);
    });
});
