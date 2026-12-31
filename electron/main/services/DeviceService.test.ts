import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { createPageArtifact, type PageArtifact } from "@shared/artifact";
import { DeviceResponse, ErrorCode, HostCommand } from "@shared/protocol";
import { DeviceError, DeviceService } from "./DeviceService";
import { UsbError, UsbErrorCodes } from "./UsbService";
import type { FileTransfer, UsbCommandClient } from "./FileTransfer";

vi.mock("electron-log/main", () => ({
    default: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
}));

class MockUsb implements UsbCommandClient {
    readonly calls: Array<{ opcode: HostCommand; payload: Uint8Array; expect?: DeviceResponse }> =
        [];
    response: Uint8Array = new Uint8Array();
    failError: Error | null = null;

    command(
        opcode: HostCommand,
        payload: Uint8Array,
        expect?: DeviceResponse,
    ): Promise<Uint8Array> {
        this.calls.push({ opcode, payload, expect });
        if (this.failError !== null) {
            return Promise.reject(this.failError);
        }
        return Promise.resolve(this.response);
    }

    lastPayload(): Uint8Array {
        return this.calls.at(-1)?.payload ?? new Uint8Array();
    }
}

function encode(value: unknown): Uint8Array {
    return new TextEncoder().encode(JSON.stringify(value));
}

function makeService() {
    const usb = new MockUsb();
    const upload = vi.fn(async () => undefined);
    const transfer = { upload } as unknown as FileTransfer;
    const device = new DeviceService(usb, transfer);
    return { usb, upload, device };
}

function pageArtifact(profile: string, id: string): PageArtifact {
    const result = createPageArtifact(profile, id, { buttons: {} });
    if (!result.ok) {
        throw new Error(result.errors.join("; "));
    }
    return result.artifact;
}

describe("DeviceService queries", () => {
    it("normalizes RESP_DEVICE_INFO", async () => {
        const { usb, device } = makeService();
        usb.response = encode({
            fw_version: "v0.1.0",
            protocol_version: 1,
            board: "WAVESHARE_ESP32_S3_TOUCH_LCD_4_3",
            free_space_kb: 1234,
        });
        await expect(device.getDeviceInfo()).resolves.toEqual({
            firmwareVersion: "v0.1.0",
            protocolVersion: "1",
            board: "WAVESHARE_ESP32_S3_TOUCH_LCD_4_3",
            freeSpaceKb: 1234,
        });
        expect(usb.calls[0].opcode).toBe(HostCommand.GetDeviceInfo);
    });

    it("parses the image and profile lists", async () => {
        const { usb, device } = makeService();
        usb.response = encode([{ filename: "github.png", hash: 305419896 }]);
        await expect(device.listImages()).resolves.toEqual([
            { filename: "github.png", hash: 305419896 },
        ]);

        usb.response = encode([
            { name: "gaming", pages: [{ id: 3, filename: "3.json", hash: 1 }] },
        ]);
        await expect(device.listProfiles()).resolves.toEqual([
            { name: "gaming", pages: [{ id: 3, filename: "3.json", hash: 1 }] },
        ]);
    });

    it("normalizes the list hashes, the one unchecked boundary", async () => {
        const { usb, device } = makeService();
        usb.response = encode([
            { filename: "numeric.png", hash: 305419896 },
            { filename: "string.png", hash: "305419896" },
            { filename: "missing.png" },
            { filename: "junk.png", hash: "not-a-hash" },
        ]);
        await expect(device.listImages()).resolves.toEqual([
            { filename: "numeric.png", hash: 305419896 },
            { filename: "string.png", hash: 305419896 },
            { filename: "missing.png", hash: null },
            { filename: "junk.png", hash: null },
        ]);

        usb.response = encode([
            {
                name: "gaming",
                pages: [
                    { id: 0, filename: "0.json", hash: "11" },
                    { id: 1, filename: "1.json", hash: null },
                ],
            },
        ]);
        await expect(device.listProfiles()).resolves.toEqual([
            {
                name: "gaming",
                pages: [
                    { id: 0, filename: "0.json", hash: 11 },
                    { id: 1, filename: "1.json", hash: null },
                ],
            },
        ]);
    });

    it("rejects malformed JSON", async () => {
        const { usb, device } = makeService();
        usb.response = new TextEncoder().encode("{not json");
        await expect(device.getDeviceInfo()).rejects.toBeInstanceOf(DeviceError);
    });

    it("reads the active state with the query opcode and maps page to a string", async () => {
        const { usb, device } = makeService();
        usb.response = encode({ profile: "Default", page: 0 });

        await expect(device.getActiveState()).resolves.toEqual({ profile: "Default", page: "0" });
        expect(usb.calls[0]).toMatchObject({
            opcode: HostCommand.GetActiveState,
            expect: DeviceResponse.ActiveState,
        });
        expect(usb.calls[0]!.payload).toHaveLength(0);
    });

    it("reads a blank active state without inventing a page", async () => {
        const { usb, device } = makeService();
        usb.response = encode({ profile: "", page: null });
        await expect(device.getActiveState()).resolves.toEqual({ profile: "", page: null });

        usb.response = encode({ profile: "Default", page: null });
        await expect(device.getActiveState()).resolves.toEqual({
            profile: "Default",
            page: null,
        });
    });

    it("parses a long streamed profile name", async () => {
        const { usb, device } = makeService();
        const profile = "Long Profile Name ".repeat(3).trim().slice(0, 64);
        usb.response = encode({ profile, page: 12 });
        expect(usb.response.length).toBeGreaterThan(60);
        await expect(device.getActiveState()).resolves.toEqual({ profile, page: "12" });
    });

    it("rejects malformed and partial active-state payloads", async () => {
        const { usb, device } = makeService();
        usb.response = new TextEncoder().encode("{not json");
        await expect(device.getActiveState()).rejects.toMatchObject({
            code: "DEVICE_BAD_RESPONSE",
        });

        for (const payload of [
            { profile: "Default" },
            { page: 0 },
            { profile: 7, page: 0 },
            { profile: "Default", page: 256 },
            { profile: "Default", page: -1 },
            { profile: "Default", page: "0" },
        ]) {
            usb.response = encode(payload);
            await expect(device.getActiveState()).rejects.toMatchObject({
                code: "DEVICE_BAD_RESPONSE",
            });
        }
    });

    it("propagates a timeout without retrying", async () => {
        const { usb, device } = makeService();
        usb.failError = new UsbError("Timed out waiting", UsbErrorCodes.Timeout);
        await expect(device.getActiveState()).rejects.toMatchObject({
            code: UsbErrorCodes.Timeout,
        });
        expect(usb.calls).toHaveLength(1);
    });
});

describe("DeviceService mutations", () => {
    it("encodes profile commands per OpCodes.hpp", async () => {
        const { usb, device } = makeService();

        await device.createProfile("gaming");
        expect(usb.calls.at(-1)?.opcode).toBe(HostCommand.ProfileCreate);
        expect(new TextDecoder().decode(usb.lastPayload())).toBe("gaming");

        await device.renameProfile("gaming", "retro");
        expect(usb.calls.at(-1)?.opcode).toBe(HostCommand.ProfileRename);
        expect(new TextDecoder().decode(usb.lastPayload())).toBe("gaming:retro");

        await device.deleteProfile("retro");
        expect(usb.calls.at(-1)?.opcode).toBe(HostCommand.ProfileDelete);

        await device.setActiveProfile("retro");
        expect(usb.calls.at(-1)?.opcode).toBe(HostCommand.SetActiveProfile);

        await device.setActivePage(7);
        expect(usb.calls.at(-1)?.opcode).toBe(HostCommand.SetActivePage);
        expect(new TextDecoder().decode(usb.lastPayload())).toBe("7");
    });

    it("validates new names with the entity grammar and old names with path safety", async () => {
        const { usb, device } = makeService();
        await expect(device.createProfile("../evil")).rejects.toMatchObject({
            code: "DEVICE_INVALID_NAME",
        });
        await expect(device.createProfile("v1.2")).rejects.toMatchObject({
            code: "DEVICE_INVALID_NAME",
        });
        await expect(device.createProfile(" Gaming ")).rejects.toMatchObject({
            code: "DEVICE_INVALID_NAME",
        });
        await expect(device.renameProfile("gaming", "Gaming: Room")).rejects.toMatchObject({
            code: "DEVICE_INVALID_NAME",
        });

        // The old half is a lookup, so a profile from before the grammar still
        // renames, activates and deletes.
        await device.renameProfile("v1.2", "Gaming Room");
        expect(new TextDecoder().decode(usb.lastPayload())).toBe("v1.2:Gaming Room");
        await expect(device.deleteProfile("v1.2")).resolves.toBe("deleted");
        await expect(device.setActiveProfile("v1.2")).resolves.toBeUndefined();

        await expect(device.setActivePage("300")).rejects.toMatchObject({
            code: "DEVICE_INVALID_PAGE_ID",
        });
        await expect(device.setActivePage("x")).rejects.toMatchObject({
            code: "DEVICE_INVALID_PAGE_ID",
        });
    });

    it("uploads a page artifact by its identity so the firmware appends .json", async () => {
        const { upload, device } = makeService();
        const artifact = pageArtifact("gaming", "3");
        await device.uploadPage(artifact);
        expect(upload).toHaveBeenCalledWith(artifact.identity, artifact.bytes);
    });

    it("uploads an icon by base name so the firmware appends .png", async () => {
        const { upload, device } = makeService();
        await device.uploadIcon("github.png", Uint8Array.from([1, 2, 3]));
        expect(upload).toHaveBeenCalledWith(
            { kind: "icon", name: "github", identity: "github" },
            Uint8Array.from([1, 2, 3]),
        );
    });

    it("rejects a new icon name outside the entity grammar", async () => {
        const { device } = makeService();
        await expect(device.uploadIcon("v1.2", new Uint8Array())).rejects.toMatchObject({
            code: "DEVICE_INVALID_NAME",
        });
        await expect(device.uploadIcon("bad/name", new Uint8Array())).rejects.toMatchObject({
            code: "DEVICE_INVALID_NAME",
        });
    });

    it("lets a legacy icon name be overwritten when the deck already has it", async () => {
        const { upload, device } = makeService();
        await device.uploadIcon("v1.2.png", Uint8Array.from([1]), { allowLegacyName: true });
        expect(upload).toHaveBeenCalledWith(
            { kind: "icon", name: "v1.2", identity: "v1.2" },
            Uint8Array.from([1]),
        );
    });

    it("rejects a page artifact whose profile is not a path-safe name", async () => {
        const { upload, device } = makeService();
        await expect(device.uploadPage(pageArtifact("bad/name", "3"))).rejects.toMatchObject({
            code: "DEVICE_INVALID_NAME",
        });
        expect(upload).not.toHaveBeenCalled();
    });

    it("accepts only a page artifact, not loose upload arguments", () => {
        expectTypeOf<Parameters<DeviceService["uploadPage"]>>().toEqualTypeOf<
            [artifact: PageArtifact]
        >();
    });

    it("builds the rename identity once, in the builder", async () => {
        const { usb, device } = makeService();
        await device.renameProfile("v1.2", "Gaming Room");
        expect(new TextDecoder().decode(usb.lastPayload())).toBe("v1.2:Gaming Room");

        // 30 + ":" + 30 = 61 bytes does not fit one frame.
        await expect(device.renameProfile("a".repeat(30), "b".repeat(30))).rejects.toMatchObject({
            code: "DEVICE_INVALID_IDENTITY",
        });
    });
});

describe("DeviceService file deletion", () => {
    it("encodes CMD_PAGE_DELETE and CMD_ICON_DELETE with an identity payload", async () => {
        const { usb, device } = makeService();

        await expect(device.deletePage("gaming", 3)).resolves.toBe("deleted");
        expect(usb.calls.at(-1)?.opcode).toBe(HostCommand.PageDelete);
        expect(new TextDecoder().decode(usb.lastPayload())).toBe("gaming/3");

        await device.deleteIcon("github.png");
        expect(usb.calls.at(-1)?.opcode).toBe(HostCommand.IconDelete);
        expect(new TextDecoder().decode(usb.lastPayload())).toBe("github");
    });

    it("validates page ids, names and the one-frame identity limit", async () => {
        const { device } = makeService();
        await expect(device.deletePage("gaming", "300")).rejects.toMatchObject({
            code: "DEVICE_INVALID_PAGE_ID",
        });
        await expect(device.deleteIcon("bad/name")).rejects.toMatchObject({
            code: "DEVICE_INVALID_NAME",
        });
        await expect(device.deleteIcon("x".repeat(61))).rejects.toMatchObject({
            code: "DEVICE_INVALID_IDENTITY",
        });
        await expect(device.deletePage("x".repeat(61), 3)).rejects.toMatchObject({
            code: "DEVICE_INVALID_IDENTITY",
        });
    });

    it("treats a missing deck file as success when asked", async () => {
        const { usb, device } = makeService();
        usb.failError = new UsbError(
            "CMD_ICON_DELETE failed: ERR_FILE_NOT_FOUND",
            "ERR_FILE_NOT_FOUND",
            ErrorCode.FileNotFound,
        );

        await expect(device.deleteIcon("github", { allowMissing: true })).resolves.toBe("missing");
        await expect(device.deletePage("gaming", 3, { allowMissing: true })).resolves.toBe(
            "missing",
        );

        // Without the flag the same answer stays an error.
        await expect(device.deleteIcon("github")).rejects.toMatchObject({
            code: "ERR_FILE_NOT_FOUND",
        });
    });

    it("treats a page in a profile the deck never received as already gone", async () => {
        const { usb, device } = makeService();
        usb.failError = new UsbError(
            "CMD_PAGE_DELETE failed: ERR_PROFILE_NOT_FOUND",
            "ERR_PROFILE_NOT_FOUND",
            ErrorCode.ProfileNotFound,
        );

        await expect(device.deletePage("draft", 0, { allowMissing: true })).resolves.toBe(
            "missing",
        );
        await expect(device.deletePage("draft", 0)).rejects.toMatchObject({
            code: "ERR_PROFILE_NOT_FOUND",
        });
    });

    it("treats an already-removed profile as gone when asked", async () => {
        const { usb, device } = makeService();
        usb.failError = new UsbError(
            "CMD_PROFILE_DELETE failed: ERR_PROFILE_NOT_FOUND",
            "ERR_PROFILE_NOT_FOUND",
            ErrorCode.ProfileNotFound,
        );

        await expect(device.deleteProfile("stale", { allowMissing: true })).resolves.toBe(
            "missing",
        );
        await expect(device.deleteProfile("stale")).rejects.toMatchObject({
            code: "ERR_PROFILE_NOT_FOUND",
        });
    });

    it("still reports other deck errors when missing files are allowed", async () => {
        const { usb, device } = makeService();
        usb.failError = new UsbError(
            "CMD_PAGE_DELETE failed: ERR_DELETE",
            "ERR_DELETE",
            ErrorCode.Delete,
        );

        await expect(device.deletePage("gaming", 3, { allowMissing: true })).rejects.toMatchObject({
            code: "ERR_DELETE",
        });
    });
});
