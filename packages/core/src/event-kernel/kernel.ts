/**
 * Keel EventKernel — 8-stage pipeline:
 *   1. Verify (HMAC + replay guard)
 *   2. Normalize via EventSource
 *   3. Persist to SQLite BEFORE ack
 *   4. Deduplicate by (source, eventId)
 *   5. Per-entity sequential ordering
 *   6. Coalesce rapid bursts
 *   7. 3-tier routing (deterministic / snapshot / wake or signal)
 *   8. Lifecycle-bound subscriptions cleaned atomically with task end
 */

import { randomUUID } from "node:crypto";
import type { KeelEventEnvelope } from "@keel/protocol";
import type { AuditLogger } from "../governance/audit.ts";
import type { SecretVault } from "../governance/vault.ts";
import type { RoutingTier, SqliteStore, SubscriptionRecord } from "../storage/sqlite-store.ts";
import type { EventSource } from "../tools/types.ts";
import { EntityCoalescer } from "./coalescer.ts";
import { matchesSubscription } from "./router.ts";
import { verifyWebhookSignature } from "./verifier.ts";

export type DeterministicHandler = (
  events: KeelEventEnvelope[],
  sub: SubscriptionRecord,
) => Promise<void>;
export type SnapshotHandler = (
  events: KeelEventEnvelope[],
  sub: SubscriptionRecord,
) => Promise<void>;
export type WakeMetaHandler = (
  requestId: string,
  events: KeelEventEnvelope[],
  sub: SubscriptionRecord,
) => Promise<void>;
export type WakeAgentHandler = (
  agentId: string,
  events: KeelEventEnvelope[],
  sub: SubscriptionRecord,
) => Promise<void>;
export type DeliverSignalHandler = (
  signalKey: string,
  payload: Record<string, unknown>,
) => Promise<string>;

export interface WebhookIngestResult {
  statusCode: 200 | 400 | 401 | 404;
  accepted: boolean;
  duplicate?: boolean;
  eventId?: string;
  error?: string;
}

export interface EventKernelDeps {
  store: SqliteStore;
  vault: SecretVault;
  audit: AuditLogger;
  onSignal?: DeliverSignalHandler;
  onWakeMeta?: WakeMetaHandler;
  onWakeAgent?: WakeAgentHandler;
  onSnapshot?: SnapshotHandler;
}

export class EventKernel {
  private readonly sources = new Map<string, EventSource>();
  private readonly deterministicHandlers = new Map<string, DeterministicHandler>();
  private readonly listeners = new Set<(event: KeelEventEnvelope) => void>();
  private readonly coalescer: EntityCoalescer;
  private onWakeMeta?: WakeMetaHandler;
  private onWakeAgent?: WakeAgentHandler;
  private onSignal?: DeliverSignalHandler;
  private onSnapshot?: SnapshotHandler;

  constructor(private readonly deps: EventKernelDeps) {
    this.onWakeMeta = deps.onWakeMeta;
    this.onWakeAgent = deps.onWakeAgent;
    this.onSignal = deps.onSignal;
    this.onSnapshot = deps.onSnapshot;
    this.coalescer = new EntityCoalescer((_entityKey, batch) => this.dispatchBatch(batch));
  }

  setDispatchHandlers(handlers: {
    onSignal?: DeliverSignalHandler;
    onWakeMeta?: WakeMetaHandler;
    onWakeAgent?: WakeAgentHandler;
    onSnapshot?: SnapshotHandler;
  }): void {
    if (handlers.onSignal) this.onSignal = handlers.onSignal;
    if (handlers.onWakeMeta) this.onWakeMeta = handlers.onWakeMeta;
    if (handlers.onWakeAgent) this.onWakeAgent = handlers.onWakeAgent;
    if (handlers.onSnapshot) this.onSnapshot = handlers.onSnapshot;
  }

  registerSource(source: EventSource): void {
    this.sources.set(source.source, source);
  }

  hasSource(sourceName: string): boolean {
    return this.sources.has(sourceName);
  }

  registerDeterministicHandler(id: string, handler: DeterministicHandler): void {
    this.deterministicHandlers.set(id, handler);
  }

  subscribe(opts: {
    id?: string;
    profileId: string;
    taskId?: string;
    source: string;
    eventTypes: string[];
    filter?: Record<string, unknown>;
    tier: RoutingTier;
    targetType: SubscriptionRecord["targetType"];
    targetId: string;
    signalKey?: string;
    coalesceMs?: number;
  }): SubscriptionRecord {
    const sub: SubscriptionRecord = {
      id: opts.id ?? `sub-${randomUUID()}`,
      profileId: opts.profileId,
      ...(opts.taskId ? { taskId: opts.taskId } : {}),
      source: opts.source,
      eventTypes: opts.eventTypes,
      ...(opts.filter ? { filter: opts.filter } : {}),
      tier: opts.tier,
      targetType: opts.targetType,
      targetId: opts.targetId,
      ...(opts.signalKey ? { signalKey: opts.signalKey } : {}),
      coalesceMs: opts.coalesceMs ?? 0,
      active: true,
      createdAt: Date.now(),
    };
    this.deps.store.upsertSubscription(sub);
    return sub;
  }

  unsubscribe(subId: string): void {
    this.deps.store.deleteSubscription(subId);
  }

  onEvent(listener: (event: KeelEventEnvelope) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Ingest an external webhook HTTP request.
   * Persists to SQLite synchronously BEFORE returning 200.
   */
  ingestWebhook(
    profileId: string,
    sourceName: string,
    rawHeaders: Record<string, string | undefined>,
    rawBody: string,
  ): WebhookIngestResult {
    const source = this.sources.get(sourceName);
    if (!source) {
      return { statusCode: 404, accepted: false, error: `unknown event source '${sourceName}'` };
    }

    const headersLower: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(rawHeaders)) {
      headersLower[k.toLowerCase()] = v;
    }

    const secret = source.secretKey ? this.deps.vault.get(profileId, source.secretKey) : undefined;
    if (source.verify) {
      if (!source.verify(headersLower, rawBody, secret)) {
        this.deps.audit.record(profileId, "webhook", sourceName, "verify_failed", {
          reason: "custom verifier",
        });
        return { statusCode: 401, accepted: false, error: "webhook signature verification failed" };
      }
    } else if (source.secretKey) {
      if (!secret) {
        return {
          statusCode: 401,
          accepted: false,
          error: `missing webhook secret '${source.secretKey}'`,
        };
      }
      const sigHeader = source.signatureHeader
        ? headersLower[source.signatureHeader.toLowerCase()]
        : undefined;
      const tsHeader = source.timestampHeader
        ? headersLower[source.timestampHeader.toLowerCase()]
        : undefined;
      const verified = verifyWebhookSignature({
        secret,
        rawBody,
        signatureHeader: sigHeader,
        timestampHeader: tsHeader,
      });
      if (!verified.ok) {
        this.deps.audit.record(profileId, "webhook", sourceName, "verify_failed", {
          reason: verified.reason,
        });
        return { statusCode: 401, accepted: false, error: verified.reason ?? "invalid signature" };
      }
    }

    const envelope = source.parse(headersLower, rawBody);
    if (!envelope) {
      return { statusCode: 400, accepted: false, error: "unable to normalize webhook payload" };
    }

    const result = this.emit(envelope);
    this.deps.audit.record(
      profileId,
      "webhook",
      sourceName,
      result.duplicate ? "duplicate" : "accepted",
      {
        eventId: envelope.eventId,
        type: envelope.type,
        entityKey: envelope.entityKey,
      },
    );
    return {
      statusCode: 200,
      accepted: true,
      duplicate: result.duplicate,
      eventId: envelope.eventId,
    };
  }

  /**
   * Persist + dedupe + schedule routing for any normalized event envelope.
   */
  emit(envelope: KeelEventEnvelope): { inserted: boolean; duplicate: boolean } {
    const { inserted, duplicate } = this.deps.store.persistEvent(envelope);
    if (duplicate) {
      return { inserted: false, duplicate: true };
    }

    for (const listener of this.listeners) {
      try {
        listener(envelope);
      } catch {
        // Projection/observer failures must never break kernel ingestion.
      }
    }

    const subs = this.deps.store.listActiveSubscriptions(envelope.source);
    const matching = subs.filter((s) => matchesSubscription(s, envelope));
    if (matching.length === 0) {
      return { inserted, duplicate: false };
    }

    // Use the max coalesce window among matching wake subscriptions (0 for immediate).
    const maxCoalesce = matching.reduce((acc, s) => Math.max(acc, s.coalesceMs), 0);
    this.coalescer.enqueue(envelope, maxCoalesce);
    return { inserted, duplicate: false };
  }

  private async dispatchBatch(batch: KeelEventEnvelope[]): Promise<void> {
    if (batch.length === 0) return;
    const allSubs = this.deps.store.listActiveSubscriptions();

    // Group matching events per subscription so each rule sees its exact filtered slice.
    for (const sub of allSubs) {
      const matched = batch.filter((ev) => matchesSubscription(sub, ev));
      if (matched.length === 0) continue;

      if (sub.tier === "deterministic") {
        const handler = this.deterministicHandlers.get(sub.targetId);
        if (handler) {
          await handler(matched, sub);
        }
        continue;
      }

      if (sub.tier === "snapshot") {
        if (this.onSnapshot) {
          await this.onSnapshot(matched, sub);
        }
        continue;
      }

      // Tier 3: wake / signal
      if (sub.targetType === "signal" && sub.signalKey && this.onSignal) {
        const last = matched[matched.length - 1]!;
        await this.onSignal(sub.signalKey, {
          eventId: last.eventId,
          source: last.source,
          type: last.type,
          entityKey: last.entityKey,
          events: matched,
        });
        continue;
      }

      if (sub.targetType === "agent" && this.onWakeAgent) {
        await this.onWakeAgent(sub.targetId, matched, sub);
        continue;
      }

      if (sub.targetType === "meta" && this.onWakeMeta) {
        const requestId =
          matched.length === 1
            ? matched[0]!.eventId
            : `batch:${matched[0]!.eventId}:${matched[matched.length - 1]!.eventId}`;
        await this.onWakeMeta(requestId, matched, sub);
      }
    }
  }

  async flush(): Promise<void> {
    await this.coalescer.flush();
  }

  close(): void {
    this.coalescer.close();
  }
}
