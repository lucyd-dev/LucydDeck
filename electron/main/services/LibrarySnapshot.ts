import type { PageArtifact } from "@shared/artifact";
import type { LibraryScan } from "@shared/deckSnapshot";
import type { SyncPageRef } from "@shared/sync";

/** One icon file as read by the library scan; its hash stays in the inventory. */
export interface LibraryIconFile {
    readonly name: string;
    readonly bytes: Uint8Array;
}

/**
 * The one walk over the local library for a snapshot. It carries both the
 * summary facts the snapshot and planner need and the source artifacts from
 * the same read, so no page or icon is read or hashed a second time.
 */
export interface LibrarySnapshot extends LibraryScan {
    /** The artifact built for each readable page, exactly as it was hashed. */
    readonly pageArtifacts: readonly PageArtifact[];
    /** Bytes of each readable local icon; its hash is in `inventory.icons`. */
    readonly iconFiles: readonly LibraryIconFile[];
    /** Direct lookup of the page artifacts by `<profile>/<id>`. */
    readonly pageIndex: ReadonlyMap<string, PageArtifact>;
    /** Direct lookup of the icon files by base name. */
    readonly iconIndex: ReadonlyMap<string, LibraryIconFile>;
}

export type LibrarySnapshotInput = LibraryScan & {
    pageArtifacts: readonly PageArtifact[];
    iconFiles: readonly LibraryIconFile[];
};

/** Build the immutable snapshot once from one library scan. */
export function createLibrarySnapshot(input: LibrarySnapshotInput): LibrarySnapshot {
    const pageArtifacts = Object.freeze([...input.pageArtifacts]);
    const iconFiles = Object.freeze([...input.iconFiles]);
    const pageIndex = new Map<string, PageArtifact>();
    for (const artifact of pageArtifacts) {
        pageIndex.set(`${artifact.identity.profile}/${artifact.identity.pageId}`, artifact);
    }
    const iconIndex = new Map<string, LibraryIconFile>();
    for (const icon of iconFiles) {
        iconIndex.set(icon.name, icon);
    }
    return Object.freeze({
        inventory: input.inventory,
        referencedIcons: Object.freeze([...input.referencedIcons]),
        pluginCommands: Object.freeze([...input.pluginCommands]),
        pageErrors: Object.freeze([...input.pageErrors]),
        iconErrors: Object.freeze([...input.iconErrors]),
        pageArtifacts,
        iconFiles,
        pageIndex,
        iconIndex,
    });
}

/** Source artifacts and icon bytes pulled from the library snapshot that built the plan. */
export interface SyncSources {
    page(ref: SyncPageRef): PageArtifact | null;
    icon(name: string): Uint8Array | null;
}

/** Read a library snapshot's source data by its prebuilt indices. */
export function sourcesForLibrarySnapshot(snapshot: LibrarySnapshot): SyncSources {
    return {
        page: (ref) => snapshot.pageIndex.get(`${ref.profile}/${ref.id}`) ?? null,
        icon: (name) => snapshot.iconIndex.get(name)?.bytes ?? null,
    };
}
