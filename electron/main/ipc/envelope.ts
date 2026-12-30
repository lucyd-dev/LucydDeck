import type { IpcResultErr, IpcResultOk } from "@shared/ipc";

/** Successful IPC result envelope. */
export function successEnvelope<T>(data: T): IpcResultOk<T> {
    return { ok: true, data };
}

/**
 * Failed IPC result envelope. Keeps the error message and a stable `code`
 * when the error carries one; handlers never throw across the bridge.
 */
export function failureEnvelope(error: unknown): IpcResultErr {
    const message = error instanceof Error ? error.message : String(error);
    const code =
        typeof error === "object" && error !== null && "code" in error
            ? String((error as { code: unknown }).code)
            : undefined;
    return code ? { ok: false, error: message, code } : { ok: false, error: message };
}
