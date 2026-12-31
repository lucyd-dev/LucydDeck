/** IEEE/zlib CRC-32 of a file's canonical upload bytes, as a uint32 number. */
export type Crc32 = number;

export interface ProfileMeta {
    name: string;
    /** True when this profile is the persistent boot default. */
    isDefault?: boolean;
}

export interface PageMeta {
    id: string;
    /** Optional display name; absent for unnamed pages and on device lists. */
    name?: string;
    /** File mtime (ms) for external-edit detection; optional on the wire. */
    mtimeMs?: number;
    /** CRC-32 of the canonical upload bytes; absent when the page is invalid. */
    hash?: Crc32;
}

export interface ButtonConfig {
    imageName?: string;
    backgroundColor?: string;
    label?: string;
    click: string[];
}

export interface PageConfig {
    /** Optional display name, at most 40 Unicode codepoints. */
    name?: string;
    buttons: Record<string, ButtonConfig>;
}
