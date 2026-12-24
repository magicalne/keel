/**
 * Synthetic Event Probe Scheduler — shadow-ledger edge triggering.
 * Polls systems without native webhooks; exits silently (0 LLM tokens) when
 * stateHash is unchanged and emits a normalized event only on state transition.
 */

import { randomUUID } from "node:crypto";
import type { SqliteStore } from "../storage/sqlite-store.ts";
import type { SyntheticProbeDefinition, ToolExecutionContext } from "../tools/types.ts";
import type { EventKernel } from "./kernel.ts";

export class SyntheticProbeScheduler {
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>();
  private readonly inFlight = new Set<string>();
  private readonly probes = new Map<
    string,
    { def: SyntheticProbeDefinition; ctxFactory: () => ToolExecutionContext }
  >();

  constructor(
    private readonly store: SqliteStore,
    private readonly kernel: EventKernel,
  ) {}

  register(def: SyntheticProbeDefinition, ctxFactory: () => ToolExecutionContext): void {
    this.probes.set(def.id, { def, ctxFactory });
  }

  start(): void {
    for (const [id, entry] of this.probes.entries()) {
      if (this.timers.has(id)) continue;
      const timer = setInterval(() => {
        if (this.inFlight.has(id)) return;
        this.inFlight.add(id);
        void this.runOnce(id)
          .catch(() => {
            // Keep probe scheduler alive across transient upstream errors.
          })
          .finally(() => {
            this.inFlight.delete(id);
          });
      }, entry.def.intervalMs);
      timer.unref?.();
      this.timers.set(id, timer);
    }
  }

  stop(): void {
    for (const timer of this.timers.values()) clearInterval(timer);
    this.timers.clear();
  }

  /** Run one probe immediately (useful for manual ticks and deterministic tests). */
  async runOnce(probeId: string): Promise<{ changed: boolean; emitted: boolean }> {
    const entry = this.probes.get(probeId);
    if (!entry) throw new Error(`Unknown probe: ${probeId}`);

    const previousHash = this.store.getProbeHash(probeId);
    const result = await entry.def.poll(entry.ctxFactory());
    if (previousHash === result.stateHash) {
      return { changed: false, emitted: false };
    }

    this.store.setProbeHash(probeId, result.stateHash);
    if (!result.event) {
      return { changed: true, emitted: false };
    }

    this.kernel.emit({
      ...result.event,
      eventId: result.event.eventId ?? `probe-${probeId}-${randomUUID()}`,
      timestamp: Date.now(),
    });
    return { changed: true, emitted: true };
  }
}
