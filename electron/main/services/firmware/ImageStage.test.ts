import { describe, expect, it, vi } from "vitest";
import { APP_SLOT_ADDRESS, APP_SLOT_SIZE, FirmwareErrorCodes } from "@shared/firmware";
import type { FirmwareBoardEntry } from "@shared/firmwareRelease";
import { ImageStage } from "./ImageStage";

vi.mock("electron-log/main", () => ({
    default: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
}));

const FILE = "/tmp/LucydDeck-firmware-v0.4.0.bin";
const ENTRY: FirmwareBoardEntry = {
    asset: "LucydDeck-firmware-v0.4.0.bin",
    size: 4096,
    sha256: "a".repeat(64),
    chip: "esp32s3",
    address: APP_SLOT_ADDRESS,
    layout: "max_app_8MB",
};

function make(
    options: {
        size?: number;
        bytes?: Uint8Array;
        isFile?: boolean;
        isSymbolicLink?: boolean;
        readError?: Error;
        statError?: Error;
        pick?: () => Promise<string | null>;
    } = {},
) {
    const size = options.size ?? 4096;
    const bytes = options.bytes ?? new Uint8Array(size);
    const readFile = vi.fn(() => {
        if (options.readError !== undefined) {
            throw options.readError;
        }
        return bytes;
    });
    const statFile = vi.fn(() => {
        if (options.statError !== undefined) {
            throw options.statError;
        }
        return {
            size,
            isFile: () => options.isFile ?? true,
            isSymbolicLink: () => options.isSymbolicLink ?? false,
        };
    });
    const stage = new ImageStage({
        pickImage: options.pick ?? (async () => FILE),
        readFile,
        statFile,
    });
    return { stage, readFile, statFile };
}

describe("ImageStage local images", () => {
    it("loads a regular .bin image with the app-slot address", () => {
        const { stage } = make();
        const image = stage.loadLocal(FILE);
        expect(image.info).toEqual({
            path: FILE,
            name: "LucydDeck-firmware-v0.4.0.bin",
            size: 4096,
            address: APP_SLOT_ADDRESS,
        });
        expect(image.bytes).toHaveLength(4096);
    });

    it("accepts exactly one app slot and refuses one byte more or an empty file", () => {
        expect(make({ size: APP_SLOT_SIZE }).stage.loadLocal(FILE).info.size).toBe(APP_SLOT_SIZE);
        expect(() => make({ size: APP_SLOT_SIZE + 1 }).stage.loadLocal(FILE)).toThrowError(
            expect.objectContaining({ code: FirmwareErrorCodes.ImageRejected }),
        );
        expect(() => make({ size: 0 }).stage.loadLocal(FILE)).toThrowError(
            expect.objectContaining({
                code: FirmwareErrorCodes.ImageRejected,
                message: "That image is empty. Choose the app image built for this deck.",
            }),
        );
    });

    it("refuses symlinks, non-files and other extensions before reading", () => {
        const symlink = make({ isSymbolicLink: true });
        expect(() => symlink.stage.loadLocal(FILE)).toThrow("Choose a regular .bin file.");
        expect(symlink.readFile).not.toHaveBeenCalled();

        expect(() => make({ isFile: false }).stage.loadLocal(FILE)).toThrow(
            "Choose a regular .bin file.",
        );
        expect(() => make().stage.loadLocal("/tmp/fw.elf")).toThrow(
            "Choose a .bin firmware image.",
        );
        expect(make().stage.loadLocal("/tmp/FW.BIN").info.path).toBe("/tmp/FW.BIN");
    });

    it("turns a size change during read and filesystem errors into sentences", () => {
        expect(() =>
            make({ size: 4096, bytes: new Uint8Array(1024) }).stage.loadLocal(FILE),
        ).toThrow("The image changed while it was being read. Choose it again.");
        expect(() =>
            make({
                readError: Object.assign(new Error("EACCES"), { code: "EACCES" }),
            }).stage.loadLocal(FILE),
        ).toThrow("The app could not read that image. Choose it again.");
        expect(() => make({ statError: new Error("ENOENT") }).stage.loadLocal(FILE)).toThrow(
            "The app could not read that image. Choose it again.",
        );
    });

    it("maps picker failures to the image copy and returns null when cancelled", async () => {
        await expect(
            make({
                pick: async () => {
                    throw new Error("native dialog failed");
                },
            }).stage.pick(),
        ).rejects.toMatchObject({
            code: FirmwareErrorCodes.ImageRejected,
            message: "The app could not open the file picker. Try again.",
        });
        await expect(make({ pick: async () => null }).stage.pick()).resolves.toBeNull();
        await expect(make({ pick: async () => FILE }).stage.pick()).resolves.toBe(FILE);
    });
});

describe("ImageStage staged release images", () => {
    it("validates the staged file against the manifest entry", () => {
        const { stage } = make();
        const image = stage.loadStaged("/tmp/staged/fw.bin", ENTRY);
        expect(image.info).toEqual({
            path: "/tmp/staged/fw.bin",
            name: ENTRY.asset,
            size: 4096,
            address: APP_SLOT_ADDRESS,
        });
    });

    it("refuses a truncated download, oversized download and read failure", () => {
        expect(() =>
            make({ bytes: new Uint8Array(100) }).stage.loadStaged("/tmp/staged/fw.bin", ENTRY),
        ).toThrowError(
            expect.objectContaining({
                code: FirmwareErrorCodes.Checksum,
                message: "The downloaded update did not finish saving. Try again.",
            }),
        );
        expect(() =>
            make({
                size: APP_SLOT_SIZE + 1,
                bytes: new Uint8Array(APP_SLOT_SIZE + 1),
            }).stage.loadStaged("/tmp/staged/fw.bin", { ...ENTRY, size: APP_SLOT_SIZE + 1 }),
        ).toThrowError(expect.objectContaining({ code: FirmwareErrorCodes.ImageRejected }));
        expect(() =>
            make({ readError: new Error("read failed") }).stage.loadStaged(
                "/tmp/staged/fw.bin",
                ENTRY,
            ),
        ).toThrow("read failed");
    });
});
