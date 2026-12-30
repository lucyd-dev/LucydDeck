import { describe, expect, it, vi } from "vitest";
import { RomPortLocator } from "./RomPortLocator";
import type { DeckUsbFingerprint, SerialPortInfoLike } from "./PortFingerprint";

const fingerprint: DeckUsbFingerprint = {
    serialNumber: "806599A5038C",
    usbPath: "1-2",
    product: "LucydDeck",
    bootloaderVendorId: 0x303a,
    bootloaderProductId: 0x1001,
    preHandoffPorts: [],
};

function loaderPort(): SerialPortInfoLike {
    return {
        path: "/dev/ttyACM1",
        serialNumber: "80:65:99:A5:03:8C",
        usbPath: "1-2",
    };
}

describe("RomPortLocator", () => {
    it("records the HID descriptor, the platform USB path and pre-handoff ports", async () => {
        const locator = new RomPortLocator({
            listPorts: async () => [{ path: "/dev/ttyACM0" }],
            resolveUsbPath: () => "1-2",
            platform: "linux",
        });
        await expect(
            locator.fingerprintFor({
                vendorId: 0x303a,
                productId: 0x1001,
                path: "/dev/hidraw0",
                serialNumber: "806599A5038C",
                product: "LucydDeck",
            }),
        ).resolves.toEqual({
            ...fingerprint,
            preHandoffPorts: [{ path: "/dev/ttyACM0", pnpId: null }],
        });
    });

    it("excludes the running CDC and finds the new Windows loader", async () => {
        const com9: SerialPortInfoLike = {
            path: "COM9",
            vendorId: "303A",
            productId: "1001",
        };
        const com4: SerialPortInfoLike = {
            path: "COM4",
            serialNumber: "7&3B2CBCB7&2&0000",
            pnpId: "USB\\VID_303A&PID_1001&MI_00\\7&3B2CBCB7&2&0000",
            vendorId: "303A",
            productId: "1001",
        };
        const listPorts = vi
            .fn<() => Promise<SerialPortInfoLike[]>>()
            .mockResolvedValueOnce([com9])
            .mockResolvedValueOnce([com9, com4]);
        const locator = new RomPortLocator({
            listPorts,
            resolveUsbPath: () => null,
            platform: "win32",
        });

        const recorded = await locator.fingerprintFor({
            vendorId: 0x303a,
            productId: 0x1001,
            path: "\\\\?\\hid#vid_303a&pid_1001",
            serialNumber: "806599A5038C",
            product: "LucydDeck",
        });

        expect(recorded).toMatchObject({
            serialNumber: null,
            usbPath: null,
            bootloaderVendorId: 0x303a,
            bootloaderProductId: 0x1001,
            preHandoffPorts: [{ path: "COM9", pnpId: null }],
        });
        await expect(locator.find(recorded)).resolves.toMatchObject(com4);
    });

    it("finds the bootloader port once without waiting", async () => {
        const listPorts = vi
            .fn<() => Promise<SerialPortInfoLike[]>>()
            .mockResolvedValue([loaderPort()]);
        const locator = new RomPortLocator({
            listPorts,
            resolveUsbPath: () => null,
            platform: "linux",
        });

        await expect(locator.find(fingerprint)).resolves.toEqual(loaderPort());
        expect(listPorts).toHaveBeenCalledTimes(1);
    });

    it("returns no port when the fingerprint no longer matches", async () => {
        const locator = new RomPortLocator({
            listPorts: async () => [
                {
                    path: "/dev/ttyACM1",
                    serialNumber: "11:22:33:44:55:66",
                    usbPath: "1-2",
                },
            ],
            resolveUsbPath: () => null,
            platform: "linux",
        });

        await expect(locator.find(fingerprint)).resolves.toBeNull();
    });

    it("polls until the bootloader port appears on the recorded fingerprint", async () => {
        const listPorts = vi
            .fn<() => Promise<SerialPortInfoLike[]>>()
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([loaderPort()]);
        let clock = 0;
        const locator = new RomPortLocator({
            listPorts,
            resolveUsbPath: () => null,
            platform: "linux",
            pollMs: 100,
            timeoutMs: 1000,
            now: () => clock,
            sleep: async (ms) => {
                clock += ms;
            },
        });

        await expect(locator.waitFor(fingerprint)).resolves.toEqual(loaderPort());
        expect(listPorts).toHaveBeenCalledTimes(2);
    });

    it("skips the still-listed pre-handoff CDC and finds the ROM port after a gap at the same path", async () => {
        const appCdc: SerialPortInfoLike = {
            path: "/dev/ttyACM0",
            serialNumber: "806599A5038C",
            pnpId: "usb-Espressif_Systems_LucydDeck_806599A5038C-if01",
            usbPath: "1-2",
        };
        const romLoader: SerialPortInfoLike = {
            path: "/dev/ttyACM0",
            serialNumber: "80:65:99:A5:03:8C",
            pnpId: "usb-Espressif_USB_JTAG_serial_debug_unit_80:65:99:A5:03:8C-if00",
            usbPath: "1-2",
        };
        const responses: SerialPortInfoLike[][] = [[appCdc], [], [romLoader]];
        let clock = 0;
        const locator = new RomPortLocator({
            listPorts: async () => responses.shift() ?? [romLoader],
            resolveUsbPath: () => null,
            platform: "linux",
            pollMs: 100,
            timeoutMs: 1000,
            now: () => clock,
            sleep: async (ms) => {
                clock += ms;
            },
        });
        const recorded: DeckUsbFingerprint = {
            ...fingerprint,
            usbPath: "1-2",
            preHandoffPorts: [{ path: appCdc.path, pnpId: appCdc.pnpId! }],
        };

        await expect(locator.waitFor(recorded)).resolves.toEqual(romLoader);
        // Retry re-checks the retained port with a single find after the write failed.
        await expect(locator.find(recorded)).resolves.toEqual(romLoader);
    });

    it("accepts a same-path ROM bootloader when its by-id name replaces the app CDC", async () => {
        const appCdc: SerialPortInfoLike = {
            path: "/dev/ttyACM0",
            serialNumber: "806599A5038C",
            pnpId: "usb-Espressif_Systems_LucydDeck_806599A5038C-if01",
            usbPath: "1-2",
        };
        const romLoader: SerialPortInfoLike = {
            path: "/dev/ttyACM0",
            serialNumber: "80:65:99:A5:03:8C",
            pnpId: "usb-Espressif_USB_JTAG_serial_debug_unit_80:65:99:A5:03:8C-if00",
            usbPath: "1-2",
        };
        const responses: SerialPortInfoLike[][] = [[appCdc], [romLoader]];
        const locator = new RomPortLocator({
            listPorts: async () => responses.shift() ?? [romLoader],
            resolveUsbPath: () => null,
            platform: "linux",
        });
        const recorded: DeckUsbFingerprint = {
            ...fingerprint,
            usbPath: "1-2",
            preHandoffPorts: [{ path: appCdc.path, pnpId: appCdc.pnpId! }],
        };

        await expect(locator.find(recorded)).resolves.toBeNull();
        await expect(locator.find(recorded)).resolves.toEqual(romLoader);
    });

    it("waits for the pre-handoff path to vanish when no by-id name is available", async () => {
        const appCdc: SerialPortInfoLike = {
            path: "/dev/ttyACM0",
            serialNumber: "806599A5038C",
            usbPath: "1-2",
        };
        const romLoader: SerialPortInfoLike = {
            path: "/dev/ttyACM0",
            serialNumber: "80:65:99:A5:03:8C",
            usbPath: "1-2",
        };
        const responses: SerialPortInfoLike[][] = [[appCdc], [], [romLoader]];
        let clock = 0;
        const locator = new RomPortLocator({
            listPorts: async () => responses.shift() ?? [romLoader],
            resolveUsbPath: () => null,
            platform: "linux",
            pollMs: 100,
            timeoutMs: 1000,
            now: () => clock,
            sleep: async (ms) => {
                clock += ms;
            },
        });
        const recorded: DeckUsbFingerprint = {
            ...fingerprint,
            usbPath: "1-2",
            preHandoffPorts: [{ path: appCdc.path, pnpId: null }],
        };

        await expect(locator.waitFor(recorded)).resolves.toEqual(romLoader);
    });

    it("stops a cancelled poll and keeps replacement state per fingerprint", async () => {
        const appCdc: SerialPortInfoLike = {
            path: "/dev/ttyACM0",
            serialNumber: "806599A5038C",
            pnpId: "usb-Espressif_Systems_LucydDeck_806599A5038C-if01",
            usbPath: "1-2",
        };
        const device = {
            vendorId: 0x303a,
            productId: 0x1001,
            path: "/dev/hidraw0",
            serialNumber: "806599A5038C",
            product: "LucydDeck",
        };
        let releaseSleep: (() => void) | null = null;
        const listPorts = vi
            .fn<() => Promise<SerialPortInfoLike[]>>()
            .mockResolvedValueOnce([appCdc])
            .mockResolvedValueOnce([appCdc])
            .mockResolvedValueOnce([appCdc])
            .mockResolvedValueOnce([appCdc]);
        const locator = new RomPortLocator({
            listPorts,
            resolveUsbPath: () => "1-2",
            platform: "linux",
            pollMs: 100,
            timeoutMs: 15000,
            sleep: () =>
                new Promise<void>((resolve) => {
                    releaseSleep = resolve;
                }),
        });
        let cancelled = false;
        let wake: (() => void) | null = null;
        const cancel = {
            get cancelled() {
                return cancelled;
            },
            waitForCancel(): Promise<void> {
                if (cancelled) {
                    return Promise.resolve();
                }
                return new Promise<void>((resolve) => {
                    wake = resolve;
                });
            },
            cancel(): void {
                cancelled = true;
                wake?.();
            },
        };

        const first = await locator.fingerprintFor(device);
        const polling = locator.waitFor(first, cancel);
        await vi.waitFor(() => expect(listPorts).toHaveBeenCalledTimes(2));
        await vi.waitFor(() => expect(releaseSleep).not.toBeNull());

        // The next operation records a fresh fingerprint while the old poll
        // still waits for its sleep, then cancels the old poll.
        const second = await locator.fingerprintFor(device);
        cancel.cancel();
        releaseSleep!();
        await expect(polling).resolves.toBeNull();

        // The old poll did not continue into another scan after the cancel.
        expect(listPorts).toHaveBeenCalledTimes(3);
        // The fresh fingerprint still treats the same running CDC as
        // pre-handoff instead of filtering it as replaced.
        await expect(locator.find(second)).resolves.toBeNull();
        expect(listPorts).toHaveBeenCalledTimes(4);
    });

    it("gives up after the timeout", async () => {
        let clock = 0;
        const locator = new RomPortLocator({
            listPorts: async () => [],
            resolveUsbPath: () => null,
            platform: "linux",
            pollMs: 100,
            timeoutMs: 300,
            now: () => clock,
            sleep: async (ms) => {
                clock += ms;
            },
        });

        await expect(locator.waitFor(fingerprint)).resolves.toBeNull();
        expect(clock).toBeGreaterThanOrEqual(300);
    });
});
