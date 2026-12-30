// ---------------------------------------------------------------------------
// Wait for the bootloader port after the deck's HID interface drops.
// ---------------------------------------------------------------------------

import { deckUsbFingerprint, resolveLinuxUsbPath, selectRomPort } from "./PortFingerprint";
import type { DeckUsbFingerprint, SerialPortInfoLike } from "./PortFingerprint";
import { listSerialPorts } from "./SerialPortAdapter";
import type { HidDescriptorLike } from "@shared/protocol";
import { delay } from "./delay";

export interface RomPortLocatorOptions {
    /** Test seam: available serial ports. */
    listPorts?: () => Promise<SerialPortInfoLike[]>;
    /** Test seam: physical USB path for a device node. */
    resolveUsbPath?: (devicePath: string) => string | null;
    /** How often to look for the bootloader port. */
    pollMs?: number;
    /** How long to wait for it. */
    timeoutMs?: number;
    /** Test seams for time. */
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    /** Platform whose port serial rules apply; defaults to this process. */
    platform?: NodeJS.Platform;
}

/**
 * Records the running deck's identity and the serial ports present before the
 * handoff, then finds the one port that appears with that identity. On Linux
 * that is the serial number plus the sysfs path. On Windows the COM port's
 * serial is a PnP instance id, not the HID's USB serial, so the identity is the
 * pre-handoff snapshot plus the recorded `303A:1001` on a port that was absent
 * before the handoff. A pre-existing port is never chosen by PID, because the
 * app's own CDC interface shares that PID.
 */
export class RomPortLocator {
    private readonly listPorts: () => Promise<SerialPortInfoLike[]>;
    private readonly resolveUsbPath: (devicePath: string) => string | null;
    private readonly pollMs: number;
    private readonly timeoutMs: number;
    private readonly now: () => number;
    private readonly sleep: (ms: number) => Promise<void>;
    private readonly platform: NodeJS.Platform;
    /** Pre-handoff ports seen gone or replaced since the fingerprint was taken. */
    private readonly replacedPreHandoff = new Set<string>();

    constructor(options: RomPortLocatorOptions = {}) {
        this.listPorts = options.listPorts ?? listSerialPorts;
        this.resolveUsbPath = options.resolveUsbPath ?? resolveLinuxUsbPath;
        this.pollMs = options.pollMs ?? 250;
        this.timeoutMs = options.timeoutMs ?? 15000;
        this.now = options.now ?? Date.now;
        this.sleep = options.sleep ?? delay;
        this.platform = options.platform ?? process.platform;
    }

    /** Record the deck identity and every serial port present before the handoff. */
    async fingerprintFor(device: HidDescriptorLike): Promise<DeckUsbFingerprint> {
        const ports = await this.listPorts();
        this.replacedPreHandoff.clear();
        return deckUsbFingerprint(device, this.resolveUsbPath, ports, this.platform);
    }

    /** Look for the bootloader port once, without waiting. */
    async find(fingerprint: DeckUsbFingerprint): Promise<SerialPortInfoLike | null> {
        return this.scan(fingerprint);
    }

    /** Poll until the bootloader port appears, or return `null` after the timeout. */
    async waitFor(fingerprint: DeckUsbFingerprint): Promise<SerialPortInfoLike | null> {
        const deadline = this.now() + this.timeoutMs;
        for (;;) {
            const match = await this.scan(fingerprint);
            if (match !== null) {
                return match;
            }
            if (this.now() >= deadline) {
                return null;
            }
            await this.sleep(this.pollMs);
        }
    }

    private async scan(fingerprint: DeckUsbFingerprint): Promise<SerialPortInfoLike | null> {
        const ports = await this.listPorts();
        this.trackReplacedPreHandoff(fingerprint, ports);
        const preHandoffPorts = fingerprint.preHandoffPorts.filter(
            (port) => !this.replacedPreHandoff.has(port.path),
        );
        const activeFingerprint =
            preHandoffPorts.length === fingerprint.preHandoffPorts.length
                ? fingerprint
                : { ...fingerprint, preHandoffPorts };
        const enriched = ports.map((port) => ({
            ...port,
            usbPath: port.usbPath ?? this.resolveUsbPath(port.path) ?? undefined,
        }));
        return selectRomPort(activeFingerprint, enriched);
    }

    /**
     * Drop a pre-handoff port once it has left the bus or re-enumerated with a
     * new by-id identity. That releases its path for the ROM bootloader, which
     * commonly reuses the same `/dev/ttyACMN` node after the handoff.
     */
    private trackReplacedPreHandoff(
        fingerprint: DeckUsbFingerprint,
        ports: readonly SerialPortInfoLike[],
    ): void {
        for (const pre of fingerprint.preHandoffPorts) {
            if (this.replacedPreHandoff.has(pre.path)) {
                continue;
            }
            const current = ports.find((port) => port.path === pre.path);
            if (current === undefined) {
                this.replacedPreHandoff.add(pre.path);
                continue;
            }
            const currentPnpId =
                typeof current.pnpId === "string" && current.pnpId !== "" ? current.pnpId : null;
            if (pre.pnpId !== null && currentPnpId !== null && currentPnpId !== pre.pnpId) {
                this.replacedPreHandoff.add(pre.path);
            }
        }
    }
}
