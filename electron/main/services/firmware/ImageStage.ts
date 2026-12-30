// ---------------------------------------------------------------------------
// Local and downloaded firmware image validation. Stateless: only filesystem
// and picker ports, no deck, network, flash or session state.
// ---------------------------------------------------------------------------

import fs from "node:fs";
import path from "node:path";
import { APP_SLOT_ADDRESS, FirmwareErrorCodes, validateFlashSize } from "@shared/firmware";
import type { FirmwareImageInfo } from "@shared/firmware";
import type { FirmwareBoardEntry } from "@shared/firmwareRelease";
import { FirmwareFlashError } from "./errors";
import { silentFirmwareLogger } from "./logger";
import type { FirmwareLogger } from "./logger";
import type { LoadedImage } from "./types";

export interface ImageStageOptions {
    pickImage: () => Promise<string | null>;
    readFile?: (file: string) => Uint8Array;
    statFile?: (file: string) => {
        size: number;
        isFile: () => boolean;
        isSymbolicLink: () => boolean;
    };
    log?: FirmwareLogger;
}

export class ImageStage {
    private readonly pickImage: () => Promise<string | null>;
    private readonly readFile: (file: string) => Uint8Array;
    private readonly statFile: NonNullable<ImageStageOptions["statFile"]>;
    private readonly log: FirmwareLogger;

    constructor(options: ImageStageOptions) {
        this.pickImage = options.pickImage;
        this.readFile = options.readFile ?? ((file) => readFileSyncDefault(file));
        this.statFile = options.statFile ?? ((file) => statFileDefault(file));
        this.log = options.log ?? silentFirmwareLogger;
    }

    /** The native picker can fail without its message being safe to show. */
    async pick(): Promise<string | null> {
        try {
            return await this.pickImage();
        } catch (error) {
            this.log.error(`[firmware] the image picker failed: ${String(error)}`);
            throw new FirmwareFlashError(
                "The app could not open the file picker. Try again.",
                FirmwareErrorCodes.ImageRejected,
            );
        }
    }

    /** Validate and read a local `.bin` image into the app slot. */
    loadLocal(filePath: string): LoadedImage {
        try {
            return this.readLocal(filePath);
        } catch (error) {
            if (error instanceof FirmwareFlashError) {
                throw error;
            }
            this.log.error(`[firmware] could not read ${filePath}: ${String(error)}`);
            throw new FirmwareFlashError(
                "The app could not read that image. Choose it again.",
                FirmwareErrorCodes.ImageRejected,
            );
        }
    }

    /** Validate the staged release file against its manifest entry. */
    loadStaged(file: string, entry: FirmwareBoardEntry): LoadedImage {
        const bytes = this.readFile(file);
        if (bytes.length !== entry.size) {
            throw new FirmwareFlashError(
                "The downloaded update did not finish saving. Try again.",
                FirmwareErrorCodes.Checksum,
            );
        }
        const sizeCheck = validateFlashSize(bytes.length);
        if (!sizeCheck.ok) {
            throw new FirmwareFlashError(sizeCheck.message, FirmwareErrorCodes.ImageRejected);
        }
        const info: FirmwareImageInfo = {
            path: file,
            name: entry.asset,
            size: bytes.length,
            address: entry.address,
        };
        return { info, bytes };
    }

    private readLocal(filePath: string): LoadedImage {
        const resolved = path.resolve(filePath);
        const stats = this.statFile(resolved);
        if (stats.isSymbolicLink() || !stats.isFile()) {
            throw new FirmwareFlashError(
                "Choose a regular .bin file.",
                FirmwareErrorCodes.ImageRejected,
            );
        }
        if (path.extname(resolved).toLowerCase() !== ".bin") {
            throw new FirmwareFlashError(
                "Choose a .bin firmware image.",
                FirmwareErrorCodes.ImageRejected,
            );
        }
        const check = validateFlashSize(stats.size);
        if (!check.ok) {
            throw new FirmwareFlashError(check.message, FirmwareErrorCodes.ImageRejected);
        }
        const info: FirmwareImageInfo = {
            path: resolved,
            name: path.basename(resolved),
            size: stats.size,
            address: APP_SLOT_ADDRESS,
        };
        const bytes = this.readFile(resolved);
        if (bytes.length !== stats.size) {
            throw new FirmwareFlashError(
                "The image changed while it was being read. Choose it again.",
                FirmwareErrorCodes.ImageRejected,
            );
        }
        return { info, bytes };
    }
}

function readFileSyncDefault(file: string): Uint8Array {
    return fs.readFileSync(file);
}

function statFileDefault(file: string) {
    return fs.lstatSync(file);
}
