import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import log from "electron-log/main";
import { resolveEntityName } from "@shared/names";
import { iconBaseName } from "@shared/icons";
import { crc32Upload } from "@shared/crc32";
import type { Crc32 } from "@shared/types";
import type { IconMeta, IconPreview } from "@shared/ipc";
import type { StorageService } from "./StorageService";

/** Device button geometry (px); icons are stored square at this size. */
export const ICON_SIZE = 140;

/** Image formats the pipeline accepts as input. */
export const SUPPORTED_IMAGE_FORMATS = ["png", "jpeg", "jpg", "webp"] as const;

export const ImagePipelineErrorCodes = {
    SourceMissing: "PIPELINE_SOURCE_MISSING",
    UnsupportedFormat: "PIPELINE_UNSUPPORTED_FORMAT",
    Unavailable: "PIPELINE_UNAVAILABLE",
    WriteFailed: "PIPELINE_WRITE_FAILED",
} as const;

export class ImagePipelineError extends Error {
    readonly code: string;

    constructor(message: string, code: string) {
        super(message);
        this.name = "ImagePipelineError";
        this.code = code;
    }
}

export interface ImportedIcon {
    /** Base name without extension (stored as `icons/<name>.png`). */
    name: string;
    /** Absolute path of the stored PNG. */
    path: string;
    /** Stored PNG size in bytes. */
    bytes: number;
    /** CRC-32 of the stored PNG (matches the device's list hash). */
    crc32: Crc32;
}

/** Native picker port for the icon import use case. */
export interface ImageDialogs {
    /** Absolute paths of the picked image files; `[]` when cancelled. */
    pickIconSources: () => Promise<string[]>;
}

export interface ImagePipelineServiceOptions {
    size?: number;
    /** Override for tests; defaults to `<dataDir>/icons`. */
    iconsDir?: string;
    dialogs?: ImageDialogs;
}

const ICON_SOURCE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const MAX_ICON_IMPORTS = 20;
const MAX_ICON_SOURCE_BYTES = 25 * 1024 * 1024;
const DATA_URL_IMAGE_PATTERN = /^data:image\/(?:png|jpe?g|webp);base64,([A-Za-z0-9+/=\s]+)$/;

/**
 * Turn a user-supplied image into a device-ready 140×140 RGBA PNG, and own the
 * icon-library use cases behind the IPC channels: listing with a per-instance
 * CRC cache, preview, import and cropped data-URL import.
 *
 * Pure name handling lives in `slugifyIconName`/`resolveIconName` so it can be
 * unit-tested without the native `sharp` dependency; `importImage` loads sharp
 * lazily and reports `PIPELINE_UNAVAILABLE` if the native install is missing.
 */
export class ImagePipelineService {
    private readonly storage: StorageService;
    private readonly iconsDir: string;
    private readonly size: number;
    private readonly dialogs?: ImageDialogs;
    /** Per-instance icon CRC cache: `<path> -> {mtimeMs, size, crc32}`. */
    private readonly iconHashCache = new Map<
        string,
        { mtimeMs: number; size: number; crc32: Crc32 }
    >();

    constructor(storage: StorageService, options: ImagePipelineServiceOptions = {}) {
        this.storage = storage;
        this.iconsDir = options.iconsDir ?? storage.iconsDir();
        this.size = options.size ?? ICON_SIZE;
        this.dialogs = options.dialogs;
    }

    /**
     * List stored `icons/*.png` as `{name (base), hash (CRC32)}`, sorted by
     * name, without re-hashing unchanged files in this pipeline instance.
     */
    listIcons(): IconMeta[] {
        const dir = this.iconsDir;
        if (!fs.existsSync(dir)) {
            return [];
        }
        return fs
            .readdirSync(dir, { withFileTypes: true })
            .filter((entry) => entry.isFile() && /\.png$/i.test(entry.name))
            .map((entry) => {
                const base = iconBaseName(entry.name);
                const file = path.join(dir, entry.name);
                return { name: base, hash: this.cachedIconHash(file) };
            })
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    /** Data URL preview of one stored icon; `null` when the file is missing. */
    previewIcon(name: string): IconPreview | null {
        const base = iconBaseName(name);
        const file = this.iconFile(base);
        if (file === null) {
            return null;
        }
        const bytes = fs.readFileSync(file);
        return {
            name: base,
            dataUrl: `data:image/png;base64,${bytes.toString("base64")}`,
        };
    }

    /** Stored PNG bytes of one icon, or `null` when the file is missing. */
    iconBytes(name: string): Uint8Array | null {
        const base = iconBaseName(name);
        const file = this.iconFile(base);
        return file === null ? null : new Uint8Array(fs.readFileSync(file));
    }

    /**
     * Import one or more user images. Omitted paths open the injected native
     * picker; an empty pick returns `[]`. Renderer-supplied paths are bounded
     * and validated as absolute regular image files.
     */
    async importIcons(paths?: string[]): Promise<IconMeta[]> {
        let sources: string[];
        if (paths === undefined) {
            if (!this.dialogs) {
                throw new Error("No icon picker configured");
            }
            const picked = await this.dialogs.pickIconSources();
            if (picked.length === 0) {
                return [];
            }
            sources = validateIconSources(picked);
        } else {
            sources = validateIconSources(paths);
        }
        const imported: IconMeta[] = [];
        for (const src of sources) {
            const icon = await this.importImage(src);
            imported.push({ name: icon.name, hash: icon.crc32 });
        }
        return imported;
    }

    /**
     * Import a renderer-supplied base64 image data URL (canvas crop output):
     * decode with the same size cap as file imports, stage it as a temporary
     * file for sharp, import and clean up.
     */
    async importIconData(name: string, dataUrl: string): Promise<IconMeta> {
        const bytes = decodeImageDataUrl(dataUrl);
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lucyddeck-crop-"));
        const temp = path.join(tempDir, "crop.png");
        try {
            fs.writeFileSync(temp, bytes);
            const icon = await this.importImage(temp, name);
            return { name: icon.name, hash: icon.crc32 };
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    }

    /**
     * Validate, resize (`cover`, 140×140), flatten to RGBA, encode as PNG, and
     * store under `icons/<name>.png`. Returns `{name, path, bytes, crc32}`.
     */
    async importImage(src: string, desiredName?: string): Promise<ImportedIcon> {
        if (!src || !fs.existsSync(src)) {
            throw new ImagePipelineError(
                `Image not found: "${src}"`,
                ImagePipelineErrorCodes.SourceMissing,
            );
        }

        const sharp = await loadSharp();
        let metadata: { format?: string };
        try {
            metadata = await sharp(src, { failOn: "error" }).metadata();
        } catch (error) {
            throw new ImagePipelineError(
                `Unsupported or unreadable image: ${String(error)}`,
                ImagePipelineErrorCodes.UnsupportedFormat,
            );
        }
        const format = metadata.format ?? "";
        if (!SUPPORTED_IMAGE_FORMATS.includes(format as (typeof SUPPORTED_IMAGE_FORMATS)[number])) {
            throw new ImagePipelineError(
                `Unsupported image format: "${format}" (expected ${SUPPORTED_IMAGE_FORMATS.join(
                    "/",
                )})`,
                ImagePipelineErrorCodes.UnsupportedFormat,
            );
        }

        const output = await sharp(src, { failOn: "error" })
            .resize(this.size, this.size, { fit: "cover", position: "centre" })
            .ensureAlpha()
            .png()
            .toBuffer();

        const name = resolveIconName(desiredName, src);
        const dest = path.join(this.iconsDir, `${name}.png`);
        try {
            fs.mkdirSync(this.iconsDir, { recursive: true });
            fs.writeFileSync(dest, output);
        } catch (error) {
            throw new ImagePipelineError(
                `Could not store icon "${name}": ${String(error)}`,
                ImagePipelineErrorCodes.WriteFailed,
            );
        }
        log.info(`[icons] imported ${src} -> ${dest} (${output.length} bytes)`);
        return { name, path: dest, bytes: output.length, crc32: crc32Upload(output) };
    }

    private iconFile(base: string): string | null {
        // Validate the name through the storage boundary, then address the
        // pipeline's own icons directory (the same one in production).
        this.storage.iconFilePath(base);
        const file = path.join(this.iconsDir, `${base}.png`);
        return fs.existsSync(file) ? file : null;
    }

    /** CRC-32 of an icon file, memoized by mtime + size in this pipeline instance. */
    private cachedIconHash(file: string): Crc32 {
        const stats = fs.statSync(file);
        const cached = this.iconHashCache.get(file);
        if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
            return cached.crc32;
        }
        const hash = crc32Upload(new Uint8Array(fs.readFileSync(file)));
        this.iconHashCache.set(file, { mtimeMs: stats.mtimeMs, size: stats.size, crc32: hash });
        return hash;
    }
}

type SharpFactory = typeof import("sharp");

async function loadSharp(): Promise<SharpFactory> {
    try {
        const module = await import("sharp");
        const withDefault = module as unknown as { default?: SharpFactory };
        return withDefault.default ?? (module as unknown as SharpFactory);
    } catch (error) {
        throw new ImagePipelineError(
            `sharp is unavailable: ${String(error)}`,
            ImagePipelineErrorCodes.Unavailable,
        );
    }
}

/**
 * Validate renderer-supplied import paths: bounded count, absolute regular
 * files (no symlinks) with a supported image extension and a sane size. Source
 * paths are user-picked, so this hardens rather than allowlists them.
 */
export function validateIconSources(paths: unknown): string[] {
    if (!Array.isArray(paths) || paths.length === 0 || paths.length > MAX_ICON_IMPORTS) {
        throw new Error(`Expected 1..${MAX_ICON_IMPORTS} import paths`);
    }
    return paths.map((value) => {
        if (typeof value !== "string" || value.trim() === "" || !path.isAbsolute(value)) {
            throw new Error(`Invalid import path: ${String(value)}`);
        }
        const resolved = path.resolve(value);
        const stats = fs.lstatSync(resolved);
        if (stats.isSymbolicLink() || !stats.isFile()) {
            throw new Error(`Not a regular file: ${resolved}`);
        }
        if (stats.size > MAX_ICON_SOURCE_BYTES) {
            throw new Error(`Image too large: ${resolved}`);
        }
        if (!ICON_SOURCE_EXTENSIONS.has(path.extname(resolved).toLowerCase())) {
            throw new Error(`Unsupported image extension: ${resolved}`);
        }
        return resolved;
    });
}

/**
 * Decode a renderer-supplied base64 image data URL (canvas crop output) into
 * bytes, enforcing the same size cap as file imports.
 */
export function decodeImageDataUrl(dataUrl: unknown): Buffer {
    if (typeof dataUrl !== "string") {
        throw new Error("Expected an image data URL");
    }
    const match = DATA_URL_IMAGE_PATTERN.exec(dataUrl.trim());
    if (match === null) {
        throw new Error("Expected a base64 PNG/JPEG/WebP data URL");
    }
    const bytes = Buffer.from(match[1].replace(/\s+/g, ""), "base64");
    if (bytes.length === 0) {
        throw new Error("Image data is empty");
    }
    if (bytes.length > MAX_ICON_SOURCE_BYTES) {
        throw new Error("Image is too large to import");
    }
    return bytes;
}

/**
 * Slugify a filename (or explicit name) into a safe icon base name:
 * lowercase, extension stripped, non `[a-z0-9._-]` collapsed to `-`.
 */
export function slugifyIconName(input: string): string {
    const base = input.replace(/\.[a-zA-Z0-9]+$/, "");
    return base
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-")
        .replace(/-{2,}/g, "-")
        .replace(/^[-.]+|[-.]+$/g, "");
}

/**
 * Resolve the stored icon name: prefer the sanitized slug of `desiredName` (or
 * the source basename) under the new-name rule, fall back to `icon` when
 * nothing usable survives.
 */
export function resolveIconName(desiredName: string | undefined, src: string): string {
    const resolved = resolveEntityName(slugifyIconName(desiredName ?? path.basename(src)), "new");
    return resolved.ok ? resolved.name : "icon";
}
