import type { ToastPayload } from "@shared/ipc";

/** Main-process service port for user-visible toast notices. */
export type ToastNotifier = (toast: ToastPayload) => void;

export function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
