export const SyncErrorCodes = {
    InvalidPage: "SYNC_INVALID_PAGE",
    UnreadableLibrary: "SYNC_UNREADABLE_LIBRARY",
} as const;

export class SyncError extends Error {
    readonly code: string;

    constructor(message: string, code: string) {
        super(message);
        this.name = "SyncError";
        this.code = code;
    }
}
