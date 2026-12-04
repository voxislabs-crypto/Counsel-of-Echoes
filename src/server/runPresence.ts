export const DISCONNECT_GRACE_MS = 20_000;

export type RunPresenceOptions = {
  graceMs?: number;
  isActive: (runId: string) => boolean;
  cancelRun: (runId: string) => boolean;
};

// Closing the last browser subscriber starts a grace period. A refresh that
// resubscribes to the same run clears it. Runs that never had a subscriber,
// including eval and conversation runs, are left alone.
export class RunPresence {
  private readonly counts = new Map<string, number>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly graceMs: number;

  constructor(private readonly options: RunPresenceOptions) {
    this.graceMs = options.graceMs ?? DISCONNECT_GRACE_MS;
  }

  subscribe(runId: string): void {
    this.counts.set(runId, (this.counts.get(runId) ?? 0) + 1);
    const timer = this.timers.get(runId);
    if (!timer) return;
    clearTimeout(timer);
    this.timers.delete(runId);
  }

  unsubscribe(runId: string): void {
    const current = this.counts.get(runId) ?? 0;
    if (current <= 0) return;
    const next = current - 1;
    this.counts.set(runId, next);
    if (next > 0 || !this.options.isActive(runId) || this.timers.has(runId)) return;
    const timer = setTimeout(() => {
      this.timers.delete(runId);
      if ((this.counts.get(runId) ?? 0) !== 0) return;
      if (!this.options.isActive(runId)) return;
      this.options.cancelRun(runId);
    }, this.graceMs);
    this.timers.set(runId, timer);
  }

  subscriberCount(runId: string): number {
    return this.counts.get(runId) ?? 0;
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
