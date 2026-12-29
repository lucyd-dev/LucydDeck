import type { PageArtifact } from "@shared/artifact";
import type { LibraryScan } from "@shared/deckSnapshot";
import type { SyncPageRef } from "@shared/sync";
import type { Crc32 } from "@shared/types";

/** One icon file as read and hashed by the library scan. */
export interface LibraryIconFile {
    name: string;
    bytes: Uint8Array;
    hash: Crc32;
}

/**
 * The one walk over the local library for a snapshot. It carries both the
 * summary facts the snapshot and planner need and the upload payloads from
 * the same read, so no page or icon is read or hashed a second time.
 */
export interface LibrarySnapshot extends LibraryScan {
    /** The artifact built for each readable page, exactly as it was hashed. */
    pageArtifacts: PageArtifact[];
    /** Bytes and hash of each readable local icon. */
    iconFiles: LibraryIconFile[];
}

/** Upload payloads pulled from the library snapshot that built the plan. */
export interface SyncUploads {
    page(ref: SyncPageRef): PageArtifact | null;
    icon(name: string): Uint8Array | null;
}

/** Index a library snapshot's payloads for the sync executor. */
export function uploadsForLibrarySnapshot(snapshot: LibrarySnapshot): SyncUploads {
    const pages = new Map<string, PageArtifact>();
    for (const artifact of snapshot.pageArtifacts) {
        pages.set(`${artifact.identity.profile}/${artifact.identity.pageId}`, artifact);
    }
    const icons = new Map<string, Uint8Array>();
    for (const icon of snapshot.iconFiles) {
        icons.set(icon.name, icon.bytes);
    }
    return {
        page: (ref) => pages.get(`${ref.profile}/${ref.id}`) ?? null,
        icon: (name) => icons.get(name) ?? null,
    };
}
