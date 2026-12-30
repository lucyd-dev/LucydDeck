// ---------------------------------------------------------------------------
// Which serial port is the deck's bootloader port?
//
// The running deck and its bootloader both report Espressif `303A:1001`, and
// the app's own CDC interface is a serial port too. The locator records the
// deck's identity and the serial ports present **before** the handoff, then
// accepts only a port that was not there before:
//
// - on Linux, match the USB serial number and the physical port path resolved
//   from sysfs;
// - on Windows the COM port reports a PnP instance id as its serial, not the
//   HID's USB serial, so the recorded serial is ignored and the bootloader's
//   vendor/product IDs are matched on a port that appeared after the handoff.
//   A port that existed before the handoff is never selected by PID.
//
// Under usbipd the bootloader can re-enumerate on a different vhci path, so the
// path alone cannot be the identity there. The serial number survives that
// re-enumeration; the path is a corroborating match on native Linux.
// ---------------------------------------------------------------------------

import fs from "node:fs";
import path from "node:path";
import { BOOTLOADER_PID } from "@shared/protocol";
import type { HidDescriptorLike } from "@shared/protocol";

export interface SerialPortInfoLike {
    /** OS path used to open the port (`/dev/ttyACM1`, `COM4`). */
    path: string;
    serialNumber?: string;
    locationId?: string;
    pnpId?: string;
    /** USB vendor/product IDs as serialport reports them (`"303A"`, `"1001"`). */
    vendorId?: string;
    productId?: string;
    /** Filled by the locator from `resolveUsbPath` when the platform knows it. */
    usbPath?: string;
}

export interface PreHandoffPort {
    /** OS path recorded before the handoff (`/dev/ttyACM0`, `COM9`). */
    path: string;
    /**
     * Stable port identity when the platform exposes one. On Linux serialport
     * reports the `/dev/serial/by-id` link name here; the running app's CDC
     * port and the ROM bootloader have different by-id names even when they
     * reuse the same `/dev/ttyACMN` path.
     */
    pnpId: string | null;
}

export interface DeckUsbFingerprint {
    /** Normalized USB serial number; null on Windows, where the COM serial is a PnP id. */
    serialNumber: string | null;
    /** Physical USB port path, e.g. `1-2`, when the platform exposes it. */
    usbPath: string | null;
    /** HID product string, for the log only. */
    product: string | null;
    /** USB vendor/product IDs the ROM bootloader re-enumerates with. */
    bootloaderVendorId: number;
    bootloaderProductId: number;
    /** Serial ports present before the handoff, with their stable identity. */
    preHandoffPorts: readonly PreHandoffPort[];
}

/** Strip separators and case from a USB serial number. */
export function normalizeSerialNumber(value: string | null | undefined): string | null {
    if (typeof value !== "string") {
        return null;
    }
    const normalized = value.replace(/[^0-9a-z]/gi, "").toUpperCase();
    return normalized === "" ? null : normalized;
}

/** Normalize a physical USB path (`1-2`) or a Windows location id. */
export function normalizeUsbPath(value: string | null | undefined): string | null {
    if (typeof value !== "string") {
        return null;
    }
    const normalized = value
        .trim()
        .toLowerCase()
        .replace(/^\/dev\//, "");
    return normalized === "" ? null : normalized;
}

/** Parse serialport's hex USB id strings (`"303A"`, `"0x1001"`). */
function parseUsbId(value: string | undefined): number | null {
    if (typeof value !== "string") {
        return null;
    }
    const hex = value.trim().replace(/^0x/i, "");
    if (hex === "" || !/^[0-9a-f]+$/i.test(hex)) {
        return null;
    }
    return Number.parseInt(hex, 16);
}

function portUsbIds(port: SerialPortInfoLike): { vendorId: number; productId: number } | null {
    const vendorId = parseUsbId(port.vendorId);
    const productId = parseUsbId(port.productId);
    if (vendorId !== null && productId !== null) {
        return { vendorId, productId };
    }
    const match = /VID_([0-9A-F]{4})&PID_([0-9A-F]{4})/i.exec(port.pnpId ?? "");
    if (match === null) {
        return null;
    }
    return {
        vendorId: Number.parseInt(match[1]!, 16),
        productId: Number.parseInt(match[2]!, 16),
    };
}

function portMatchesBootloaderIds(
    fingerprint: DeckUsbFingerprint,
    port: SerialPortInfoLike,
): boolean {
    const ids = portUsbIds(port);
    return (
        ids !== null &&
        ids.vendorId === fingerprint.bootloaderVendorId &&
        ids.productId === fingerprint.bootloaderProductId
    );
}

function hadPreHandoffPath(fingerprint: DeckUsbFingerprint, port: SerialPortInfoLike): boolean {
    return fingerprint.preHandoffPorts.some((pre) => pre.path === port.path);
}

/**
 * True while this port still carries the identity recorded before the handoff.
 * A different by-id name on the same `/dev/ttyACMN` path is a re-enumerated
 * device (the ROM bootloader), not the disappearing app CDC interface.
 */
function isPreHandoffPort(fingerprint: DeckUsbFingerprint, port: SerialPortInfoLike): boolean {
    return fingerprint.preHandoffPorts.some((pre) => {
        if (pre.path !== port.path) {
            return false;
        }
        const currentPnpId =
            typeof port.pnpId === "string" && port.pnpId !== "" ? port.pnpId : null;
        // Without a by-id name on both sides there is no evidence the port
        // re-enumerated; a missing name on either side cannot prove it is a
        // new device, so keep treating the port as pre-handoff rather than
        // risking acceptance of the still-listed CDC interface.
        if (pre.pnpId !== null && currentPnpId !== null) {
            return pre.pnpId === currentPnpId;
        }
        return true;
    });
}

/** A PID match is only accepted on a port that was absent before the handoff. */
function isNewDeckPort(fingerprint: DeckUsbFingerprint, port: SerialPortInfoLike): boolean {
    return !hadPreHandoffPath(fingerprint, port) && portMatchesBootloaderIds(fingerprint, port);
}

const USB_BUS_PORT = /(?:^|\/)(\d+-[\d.]+)(?=\/|$)/g;

/**
 * Resolve a `/dev/hidrawN` or `/dev/ttyACMN` node to its physical USB bus-port
 * path through sysfs (`1-2`). Returns `null` on platforms without sysfs or when
 * the path is not a USB device.
 */
export function usbBusPortFromSysfsPath(resolved: string): string | null {
    const matches = [...resolved.matchAll(USB_BUS_PORT)];
    return matches.at(-1)?.[1] ?? null;
}

export function resolveLinuxUsbPath(devicePath: string): string | null {
    if (process.platform !== "linux" || !devicePath.startsWith("/dev/")) {
        return null;
    }
    const name = path.basename(devicePath);
    const classDir = name.startsWith("hidraw")
        ? "hidraw"
        : name.startsWith("ttyACM") || name.startsWith("ttyUSB")
          ? "tty"
          : null;
    if (classDir === null) {
        return null;
    }
    try {
        const resolved = fs.realpathSync(`/sys/class/${classDir}/${name}/device`);
        return usbBusPortFromSysfsPath(resolved);
    } catch {
        return null;
    }
}

/** Record what makes this deck's loader distinguishable from any other port. */
export function deckUsbFingerprint(
    device: HidDescriptorLike,
    resolveUsbPath: (devicePath: string) => string | null,
    preHandoffPorts: readonly Pick<SerialPortInfoLike, "path" | "pnpId">[],
    platform: NodeJS.Platform,
): DeckUsbFingerprint {
    // A Windows COM port reports a PnP instance id as its serial, never the
    // USB serial the HID interface carries. The two cannot be compared, so the
    // Windows identity is the pre-handoff snapshot plus the loader's VID/PID.
    const usesUsbSerial = platform !== "win32";
    return {
        serialNumber: usesUsbSerial ? normalizeSerialNumber(device.serialNumber) : null,
        usbPath:
            usesUsbSerial && device.path ? normalizeUsbPath(resolveUsbPath(device.path)) : null,
        product: device.product ?? null,
        bootloaderVendorId: device.vendorId,
        bootloaderProductId: BOOTLOADER_PID,
        preHandoffPorts: preHandoffPorts.map((port) => ({
            path: port.path,
            pnpId: typeof port.pnpId === "string" && port.pnpId !== "" ? port.pnpId : null,
        })),
    };
}

/** Does this port still carry the identity recorded from the deck's HID interface? */
export function portMatchesFingerprint(
    fingerprint: DeckUsbFingerprint,
    port: SerialPortInfoLike,
): boolean {
    const serial = fingerprint.serialNumber;
    const usbPath = fingerprint.usbPath;
    if (serial === null && usbPath === null) {
        return isNewDeckPort(fingerprint, port);
    }
    if (serial !== null && normalizeSerialNumber(port.serialNumber) !== serial) {
        return false;
    }
    if (usbPath !== null && normalizeUsbPath(port.usbPath ?? port.locationId) !== usbPath) {
        return false;
    }
    return true;
}

/**
 * Pick the one serial port that carries the recorded identity.
 *
 * On Linux the serial number and the sysfs path carry the identity, and either
 * can be missing. On Windows the COM port's serial is a PnP instance id, so the
 * locator records no serial and the fallback is the recorded bootloader VID/PID
 * on a port that was not present before the handoff. A pre-existing port is
 * never accepted by PID, because the running deck's own CDC interface shares
 * `303A:1001`. If two candidates match by different criteria the answer is
 * ambiguous and the caller gets `null` rather than a guess.
 */
export function selectRomPort(
    fingerprint: DeckUsbFingerprint,
    ports: readonly SerialPortInfoLike[],
): SerialPortInfoLike | null {
    const serial = fingerprint.serialNumber;
    const usbPath = fingerprint.usbPath;

    if (serial === null && usbPath === null) {
        const matches = ports.filter((port) => isNewDeckPort(fingerprint, port));
        return matches.length === 1 ? matches[0] : null;
    }

    const candidates = ports.map((port) => ({
        port,
        serialMatch: serial !== null && normalizeSerialNumber(port.serialNumber) === serial,
        pathMatch:
            usbPath !== null && normalizeUsbPath(port.usbPath ?? port.locationId) === usbPath,
    }));

    if (serial !== null) {
        // A known serial number is authoritative. The path cannot carry the
        // identity across usbipd, and a different serial on the same path is a
        // different device.
        const serialMatches = candidates.filter(
            (entry) => entry.serialMatch && !isPreHandoffPort(fingerprint, entry.port),
        );
        const only = serialMatches.length === 1 ? serialMatches[0] : undefined;
        if (only !== undefined) {
            return only.port;
        }
        if (serialMatches.length > 1) {
            const both = serialMatches.filter((entry) => entry.pathMatch);
            return both.length === 1 ? both[0].port : null;
        }
        return null;
    }

    const pathMatches = candidates.filter(
        (entry) => entry.pathMatch && !isPreHandoffPort(fingerprint, entry.port),
    );
    return pathMatches.length === 1 ? pathMatches[0].port : null;
}
