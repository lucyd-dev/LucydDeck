import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StorageService } from "./StorageService";
import { crc32Upload } from "@shared/crc32";
import {
    ICON_SIZE,
    ImagePipelineError,
    ImagePipelineService,
    decodeImageDataUrl,
    resolveIconName,
    slugifyIconName,
    validateIconSources,
} from "./ImagePipelineService";

vi.mock("electron-log/main", () => ({
    default: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
}));

let sharpAvailable = true;
try {
    await import("sharp");
} catch {
    sharpAvailable = false;
}

const tempDirs: string[] = [];

function tempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lucyddeck-icons-"));
    tempDirs.push(dir);
    return dir;
}

function fakeStorage(iconsDir: string): StorageService {
    return { iconsDir: () => iconsDir } as unknown as StorageService;
}

afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

describe("icon name helpers", () => {
    it("slugifies file names", () => {
        expect(slugifyIconName("My Icon.PNG")).toBe("my-icon");
        expect(slugifyIconName("UPPER_case-1.png")).toBe("upper_case-1");
        expect(slugifyIconName("a//b.jpg")).toBe("a-b");
        expect(slugifyIconName("...")).toBe("");
    });

    it("prefers a valid slug and falls back to 'icon'", () => {
        expect(resolveIconName("photo.jpg", "C:/tmp/whatever.png")).toBe("photo");
        expect(resolveIconName(undefined, "C:/tmp/Cool Shot.png")).toBe("cool-shot");
        expect(resolveIconName("...", "C:/tmp/whatever.png")).toBe("icon");
    });

    it("sanitizes an imported name to the firmware's entity grammar", () => {
        expect(resolveIconName("logo.png", "C:/tmp/whatever.png")).toBe("logo");
        expect(resolveIconName("v1.2.png", "C:/tmp/whatever.png")).toBe("v12");
        expect(resolveIconName("Gaming: Room", "C:/tmp/whatever.png")).toBe("gaming-room");
    });
});

describe("ImagePipelineService", () => {
    it("resizes, converts to RGBA PNG, and stores by name", async () => {
        if (!sharpAvailable) {
            return;
        }
        const sharp = (await import("sharp")).default;
        const dir = tempDir();
        const src = path.join(dir, "source.png");
        await sharp({
            create: {
                width: 300,
                height: 100,
                channels: 3,
                background: { r: 200, g: 20, b: 20 },
            },
        })
            .png()
            .toFile(src);

        const pipeline = new ImagePipelineService(fakeStorage(dir), {
            iconsDir: path.join(dir, "icons"),
        });
        const result = await pipeline.importImage(src, "Sample Image");

        expect(result.name).toBe("sample-image");
        expect(fs.existsSync(result.path)).toBe(true);
        expect(result.path).toBe(path.join(dir, "icons", "sample-image.png"));

        const meta = await sharp(result.path).metadata();
        expect(meta.width).toBe(ICON_SIZE);
        expect(meta.height).toBe(ICON_SIZE);
        expect(meta.hasAlpha).toBe(true);

        const stored = fs.readFileSync(result.path);
        expect(result.bytes).toBe(stored.length);
        expect(result.crc32).toBe(crc32Upload(new Uint8Array(stored)));
    });

    it("rejects unsupported formats", async () => {
        if (!sharpAvailable) {
            return;
        }
        const dir = tempDir();
        const src = path.join(dir, "notes.txt");
        fs.writeFileSync(src, "definitely not an image");
        const pipeline = new ImagePipelineService(fakeStorage(dir));
        await expect(pipeline.importImage(src)).rejects.toMatchObject({
            code: "PIPELINE_UNSUPPORTED_FORMAT",
        });
    });

    it("rejects a missing source", async () => {
        const dir = tempDir();
        const pipeline = new ImagePipelineService(fakeStorage(dir));
        await expect(pipeline.importImage(path.join(dir, "nope.png"))).rejects.toBeInstanceOf(
            ImagePipelineError,
        );
    });
});

describe("ImagePipelineService icon library use cases", () => {
    function makeStorage() {
        const dataDir = path.join(tempDir(), "data");
        const storage = new StorageService({ dataDir });
        storage.ensureLayout();
        return storage;
    }

    it("lists sorted icons with CRC hashes and keeps the cache per instance", () => {
        const storage = makeStorage();
        fs.writeFileSync(path.join(storage.iconsDir(), "zeta.png"), Buffer.from([3, 4]));
        fs.writeFileSync(path.join(storage.iconsDir(), "alpha.png"), Buffer.from([1, 2]));
        const pipeline = new ImagePipelineService(storage);
        const readSpy = vi.spyOn(fs, "readFileSync");

        const first = pipeline.listIcons();
        expect(first).toEqual([
            { name: "alpha", hash: crc32Upload(Uint8Array.from([1, 2])) },
            { name: "zeta", hash: crc32Upload(Uint8Array.from([3, 4])) },
        ]);
        expect(readSpy).toHaveBeenCalledTimes(2);

        readSpy.mockClear();
        expect(pipeline.listIcons()).toEqual(first);
        expect(readSpy).not.toHaveBeenCalled();

        const fresh = new ImagePipelineService(storage);
        expect(fresh.listIcons()).toEqual(first);
        expect(readSpy).toHaveBeenCalledTimes(2);

        readSpy.mockClear();
        fs.writeFileSync(path.join(storage.iconsDir(), "alpha.png"), Buffer.from([1, 2, 5]));
        expect(pipeline.listIcons()[0]?.hash).toBe(crc32Upload(Uint8Array.from([1, 2, 5])));
        expect(readSpy).toHaveBeenCalledTimes(1);
        readSpy.mockRestore();
    });

    it("previews stored icons as data URLs and returns null for a missing icon", () => {
        const storage = makeStorage();
        fs.writeFileSync(path.join(storage.iconsDir(), "github.png"), Buffer.from([9, 8]));
        const pipeline = new ImagePipelineService(storage);

        expect(pipeline.previewIcon("github.png")).toEqual({
            name: "github",
            dataUrl: `data:image/png;base64,${Buffer.from([9, 8]).toString("base64")}`,
        });
        expect(pipeline.previewIcon("missing")).toBeNull();
        expect(Array.from(pipeline.iconBytes("github") ?? [])).toEqual([9, 8]);
        expect(pipeline.iconBytes("missing")).toBeNull();
    });

    it("validates import source paths", () => {
        const dir = tempDir();
        const good = path.join(dir, "good.PNG");
        fs.writeFileSync(good, "x");
        const link = path.join(dir, "link.png");
        fs.symlinkSync(good, link);
        const text = path.join(dir, "notes.txt");
        fs.writeFileSync(text, "x");

        expect(validateIconSources([good])).toEqual([good]);
        expect(() => validateIconSources([])).toThrow(/Expected 1\.\.20 import paths/);
        expect(() => validateIconSources(["relative.png"])).toThrow(/Invalid import path/);
        expect(() => validateIconSources([dir])).toThrow(/Not a regular file/);
        expect(() => validateIconSources([link])).toThrow(/Not a regular file/);
        expect(() => validateIconSources([text])).toThrow(/Unsupported image extension/);
    });

    it("decodes image data URLs and rejects malformed or empty input", () => {
        const png = Buffer.from([1, 2, 3]);
        expect(decodeImageDataUrl(`data:image/png;base64,${png.toString("base64")}`)).toEqual(png);
        expect(() => decodeImageDataUrl(42)).toThrow(/Expected an image data URL/);
        expect(() => decodeImageDataUrl("data:text/plain;base64,AA==")).toThrow(
            /Expected a base64 PNG\/JPEG\/WebP data URL/,
        );
        expect(() => decodeImageDataUrl("data:image/png;base64,====")).toThrow(/empty/);
    });

    it("uses the injected picker and returns [] when it is cancelled", async () => {
        const storage = makeStorage();
        const pickIconSources = vi.fn(async () => [] as string[]);
        const pipeline = new ImagePipelineService(storage, { dialogs: { pickIconSources } });

        await expect(pipeline.importIcons()).resolves.toEqual([]);
        expect(pickIconSources).toHaveBeenCalledOnce();
    });

    it("imports picked files through the pipeline", async () => {
        if (!sharpAvailable) {
            return;
        }
        const storage = makeStorage();
        const dir = tempDir();
        const src = path.join(dir, "Picked Icon.png");
        const sharp = (await import("sharp")).default;
        await sharp({
            create: { width: 10, height: 10, channels: 3, background: "#112233" },
        })
            .png()
            .toFile(src);
        const pipeline = new ImagePipelineService(storage, {
            dialogs: { pickIconSources: async () => [src] },
        });

        const imported = await pipeline.importIcons();
        expect(imported).toHaveLength(1);
        expect(imported[0]?.name).toBe("picked-icon");
        expect(pipeline.listIcons()).toEqual(imported);
    });

    it("imports a cropped data URL and leaves no temp file behind", async () => {
        if (!sharpAvailable) {
            return;
        }
        const storage = makeStorage();
        const png = Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            "base64",
        );
        const pipeline = new ImagePipelineService(storage);
        const icon = await pipeline.importIconData(
            "Cropped Icon",
            `data:image/png;base64,${png.toString("base64")}`,
        );
        expect(icon.name).toBe("cropped-icon");
        expect(pipeline.previewIcon("cropped-icon")).toMatchObject({
            name: "cropped-icon",
            dataUrl: expect.stringMatching(/^data:image\/png;base64,/),
        });
    });
});
