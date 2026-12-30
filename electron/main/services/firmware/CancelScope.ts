import type { CancelScope } from "./types";

/** A one-shot cancellation flag plus waiters for the active operation. */
export class OperationCancel implements CancelScope {
    private cancelledFlag = false;
    private waiters: Array<() => void> = [];

    get cancelled(): boolean {
        return this.cancelledFlag;
    }

    cancel(): void {
        if (this.cancelledFlag) {
            return;
        }
        this.cancelledFlag = true;
        const waiters = this.waiters;
        this.waiters = [];
        for (const wake of waiters) {
            wake();
        }
    }

    waitForCancel(): Promise<void> {
        if (this.cancelledFlag) {
            return Promise.resolve();
        }
        return new Promise((resolve) => this.waiters.push(resolve));
    }
}

export function createCancelScope(): CancelScope {
    return new OperationCancel();
}
