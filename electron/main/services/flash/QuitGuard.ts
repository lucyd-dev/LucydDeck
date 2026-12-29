import type { FirmwareStatusChange } from "@shared/firmwarePresentation";

/**
 * Per-flash confirmation for quitting during a firmware write.
 *
 * The guard follows the session's published status transitions (the shared
 * firmware status projection): entering the flash-owning busy status arms it
 * once per flash, and busy status blocks quitting until the user confirms.
 * A "quit anyway" answer must not carry over to a later flash in the same app
 * session, so each arming transition clears it.
 */
export class QuitGuard {
    private confirmed = false;
    private blocking = false;

    /** Apply one firmware status transition. */
    applyStatusChange(change: FirmwareStatusChange): void {
        if (change.armsQuitGuard) {
            this.confirmed = false;
        }
        this.blocking = change.blocksQuit;
    }

    /** True while a flash owns the deck and the user has not confirmed quitting. */
    isBlocking(): boolean {
        return this.blocking && !this.confirmed;
    }

    /** True once the user allowed a quit for the current write. */
    isConfirmed(): boolean {
        return this.confirmed;
    }

    /** Ask once for this flash; a confirmed answer covers further attempts. */
    async confirm(ask: () => Promise<boolean>): Promise<boolean> {
        if (this.confirmed) {
            return true;
        }
        const confirmed = await ask();
        if (confirmed) {
            this.confirmed = true;
        }
        return confirmed;
    }
}
