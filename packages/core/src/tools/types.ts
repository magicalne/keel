/**
 * DomainTool SPI implementing yan5xu's Do / Store / Push triad:
 *   - Do: execute(args, ctx) returning data + optional `<hint>` soft guidance
 *   - Store: LOD 0 head(), LOD 1 summary(), LOD 2 detail()
 *   - Push: event topics + optional synthetic state-diff probe (0 tokens when unchanged)
 */

import type { KeelEventEnvelope } from "@keel/protocol";

export interface ToolExecutionContext {
  profileId: string;
  taskId?: string;
  agentId: string;
  getSecret(key: string): string | undefined;
  emitEvent(
    envelope: Omit<KeelEventEnvelope, "eventId" | "timestamp"> & { eventId?: string },
  ): Promise<void>;
}

export interface DomainToolResult {
  ok: boolean;
  data: unknown;
  /** Soft contextual hint returned to the agent (rather than rigid blocking). */
  hint?: string;
}

export interface SyntheticProbeDefinition {
  id: string;
  source: string;
  intervalMs: number;
  poll(ctx: ToolExecutionContext): Promise<{
    stateHash: string;
    event?: Omit<KeelEventEnvelope, "eventId" | "timestamp"> & { eventId?: string };
  }>;
}

export interface DomainTool {
  name: string;
  description: string;
  /** JSON Schema for tool arguments. */
  schema: Record<string, unknown>;
  execute(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<DomainToolResult>;
  store?: {
    /** LOD 0: one-line status snapshot injected at wake. */
    head(ctx: ToolExecutionContext): Promise<string>;
    /** LOD 1: compact summary list or record. */
    summary(ctx: ToolExecutionContext, query?: Record<string, unknown>): Promise<unknown>;
    /** LOD 2: full drill-down payload for one object. */
    detail(ctx: ToolExecutionContext, id: string): Promise<unknown>;
  };
  push?: {
    topics: string[];
    probe?: SyntheticProbeDefinition;
  };
}

export interface EventSource {
  readonly source: string;
  /** Secret name in SecretVault used to verify webhook signatures (optional). */
  readonly secretKey?: string;
  /** Optional header carrying HMAC-SHA256 signature. */
  readonly signatureHeader?: string;
  /** Optional header carrying Unix timestamp for replay defense. */
  readonly timestampHeader?: string;
  /** Custom signature verification override if the provider uses a non-HMAC scheme. */
  verify?(
    rawHeaders: Record<string, string | undefined>,
    rawBody: string,
    secret?: string,
  ): boolean;
  parse(rawHeaders: Record<string, string | undefined>, rawBody: string): KeelEventEnvelope | null;
}
