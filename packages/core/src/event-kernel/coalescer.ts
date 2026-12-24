import type { KeelEventEnvelope } from "@keel/protocol";

export type CoalescedBatchHandler = (
  entityKey: string,
  events: KeelEventEnvelope[],
) => Promise<void>;

/**
 * Per-entity sequential dispatcher with optional debounce/coalescing window.
 * Guarantees strict ordering for events sharing `entityKey`, while collapsing
 * rapid bursts into a single wakeup batch (every raw event stays persisted in SQLite).
 */
export class EntityCoalescer {
  private readonly queues = new Map<string, KeelEventEnvelope[]>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly running = new Set<string>();
  private readonly waitResolvers = new Map<string, Array<() => void>>();

  constructor(private readonly handler: CoalescedBatchHandler) {}

  enqueue(event: KeelEventEnvelope, coalesceMs: number): void {
    const key = event.entityKey;
    const queue = this.queues.get(key) ?? [];
    queue.push(event);
    this.queues.set(key, queue);

    if (this.running.has(key)) {
      // Currently draining; next loop iteration will pick up queued events.
      return;
    }

    if (coalesceMs <= 0) {
      if (!this.timers.has(key)) {
        void this.drain(key);
      }
      return;
    }

    if (this.timers.has(key)) return;
    const timer = setTimeout(() => {
      this.timers.delete(key);
      void this.drain(key);
    }, coalesceMs);
    this.timers.set(key, timer);
  }

  private async drain(key: string): Promise<void> {
    if (this.running.has(key)) return;
    this.running.add(key);
    try {
      while (true) {
        const batch = this.queues.get(key);
        if (!batch || batch.length === 0) break;
        this.queues.delete(key);
        try {
          await this.handler(key, batch);
        } catch {
          // Keep the entity queue alive; handler errors must not drop future batches.
        }
      }
    } finally {
      this.running.delete(key);
      const pending = this.queues.get(key);
      if (pending && pending.length > 0 && !this.timers.has(key)) {
        void this.drain(key);
      } else if (!this.timers.has(key)) {
        const resolvers = this.waitResolvers.get(key);
        if (resolvers) {
          this.waitResolvers.delete(key);
          for (const resolve of resolvers) resolve();
        }
      }
    }
  }

  async flush(): Promise<void> {
    for (const [key, timer] of this.timers.entries()) {
      clearTimeout(timer);
      this.timers.delete(key);
      void this.drain(key);
    }
    const pendingKeys = new Set([...this.running, ...this.queues.keys(), ...this.timers.keys()]);
    if (pendingKeys.size === 0) return;
    await Promise.all(
      [...pendingKeys].map(
        (key) =>
          new Promise<void>((resolve) => {
            if (
              !this.running.has(key) &&
              !(this.queues.get(key)?.length ?? 0) &&
              !this.timers.has(key)
            ) {
              resolve();
              return;
            }
            const list = this.waitResolvers.get(key) ?? [];
            list.push(resolve);
            this.waitResolvers.set(key, list);
          }),
      ),
    );
  }

  close(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.queues.clear();
    for (const resolvers of this.waitResolvers.values()) {
      for (const resolve of resolvers) resolve();
    }
    this.waitResolvers.clear();
  }
}
