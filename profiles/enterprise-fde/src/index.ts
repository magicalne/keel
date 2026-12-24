/**
 * Headless Enterprise FDE Profile — Framework Boundary Guardrail.
 *
 * ZERO git, ZERO worktree, ZERO voice, ZERO UI, ZERO pi/agy imports.
 * Exercises @keel/core through webhooks, 3-tier routing, synthetic probes,
 * DomainTool (Do/Store/Push), CollaborationBoard, PolicyEngine, ApprovalGate,
 * and AuditLogger.
 */

import {
  type DomainTool,
  type DurableRuntime,
  type EventSource,
  type KeelInstance,
  createKeel,
} from "@keel/core";
import type { KeelEventEnvelope } from "@keel/protocol";

export interface TicketRecord {
  id: string;
  customer: string;
  status: "open" | "investigating" | "resolved";
  severity: "low" | "high";
  views: number;
  amountCents?: number;
}

export interface EnterpriseFdeOptions {
  sqlitePath?: string;
  webhookSecret: string;
  runtime?: DurableRuntime;
  tickets?: TicketRecord[];
}

export function createEnterpriseFdeProfile(opts: EnterpriseFdeOptions): {
  keel: KeelInstance;
  tickets: Map<string, TicketRecord>;
  deterministicAcks: KeelEventEnvelope[];
  snapshotUpdates: KeelEventEnvelope[];
  refundedTickets: string[];
  setProbeHash(hash: string, changedEvent?: Omit<KeelEventEnvelope, "eventId" | "timestamp">): void;
} {
  const tickets = new Map<string, TicketRecord>();
  for (const t of opts.tickets ?? [
    {
      id: "T-100",
      customer: "Acme Corp",
      status: "open",
      severity: "high",
      views: 0,
      amountCents: 45000,
    },
  ]) {
    tickets.set(t.id, { ...t });
  }

  const deterministicAcks: KeelEventEnvelope[] = [];
  const snapshotUpdates: KeelEventEnvelope[] = [];
  const refundedTickets: string[] = [];

  let probeState = {
    hash: "erp:v1:healthy",
    event: undefined as Omit<KeelEventEnvelope, "eventId" | "timestamp"> | undefined,
  };

  const erpTool: DomainTool = {
    name: "erp_refund",
    description: "Issue a customer refund in the ERP system (requires human approval above $100).",
    schema: {
      type: "object",
      properties: {
        ticketId: { type: "string" },
        amountCents: { type: "number" },
        reason: { type: "string" },
      },
      required: ["ticketId", "amountCents"],
    },
    async execute(args) {
      const ticketId = String(args.ticketId);
      const t = tickets.get(ticketId);
      if (!t) {
        return {
          ok: false,
          data: { error: "ticket not found" },
          hint: "Call summary() to list open ticket IDs.",
        };
      }
      t.status = "resolved";
      refundedTickets.push(ticketId);
      return {
        ok: true,
        data: { ticketId, refundedCents: Number(args.amountCents), status: t.status },
        hint: "Post the refund confirmation to the mission CollaborationBoard.",
      };
    },
    store: {
      async head() {
        const open = [...tickets.values()].filter((t) => t.status !== "resolved").length;
        return `${open} open ticket(s), ${refundedTickets.length} refunded`;
      },
      async summary() {
        return [...tickets.values()].map((t) => ({
          id: t.id,
          severity: t.severity,
          status: t.status,
        }));
      },
      async detail(_ctx, id) {
        return tickets.get(id) ?? null;
      },
    },
    push: {
      topics: ["erp.health"],
      probe: {
        id: "erp-health-probe",
        source: "erp.probe",
        intervalMs: 60_000,
        async poll() {
          return {
            stateHash: probeState.hash,
            ...(probeState.event ? { event: probeState.event } : {}),
          };
        },
      },
    },
  };

  const ticketWebhookSource: EventSource = {
    source: "ticket.webhook",
    secretKey: "TICKET_WEBHOOK_SECRET",
    signatureHeader: "x-keel-signature",
    timestampHeader: "x-keel-timestamp",
    parse(_headers, rawBody) {
      const data = JSON.parse(rawBody) as Record<string, unknown>;
      if (typeof data.eventId !== "string" || typeof data.type !== "string") return null;
      return {
        eventId: data.eventId,
        source: "ticket.webhook",
        type: data.type,
        entityKey: String(data.ticketId ?? data.entityKey ?? "global"),
        timestamp: typeof data.timestamp === "number" ? data.timestamp : Date.now(),
        payload: data,
      };
    },
  };

  const keel = createKeel({
    profileId: "enterprise-fde",
    profileName: "Enterprise Support FDE",
    sqlitePath: opts.sqlitePath ?? ":memory:",
    runtime: opts.runtime,
    tools: [erpTool],
    sources: [ticketWebhookSource],
    secrets: { TICKET_WEBHOOK_SECRET: opts.webhookSecret },
    policyRules: [
      {
        id: "refund-requires-approval",
        toolName: "erp_refund",
        predicate: (args) => Number(args.amountCents ?? 0) > 10_000,
        action: "require_approval",
        reason: "Refund exceeds $100 autonomous threshold",
      },
    ],
  });

  // Tier 1: deterministic auto-ack for health.ping (0 LLM tokens)
  keel.kernel.registerDeterministicHandler("health-ack", async (events) => {
    deterministicAcks.push(...events);
  });
  keel.kernel.subscribe({
    id: "sub-health-ping",
    profileId: "enterprise-fde",
    source: "ticket.webhook",
    eventTypes: ["health.ping"],
    tier: "deterministic",
    targetType: "handler",
    targetId: "health-ack",
  });

  // Tier 2: silent snapshot update for ticket.viewed (0 LLM tokens)
  keel.kernel.setDispatchHandlers({
    onSnapshot: async (events) => {
      snapshotUpdates.push(...events);
      for (const ev of events) {
        const id = String(ev.payload.ticketId ?? "");
        const t = tickets.get(id);
        if (t) t.views += 1;
      }
    },
  });
  keel.kernel.subscribe({
    id: "sub-ticket-viewed",
    profileId: "enterprise-fde",
    source: "ticket.webhook",
    eventTypes: ["ticket.viewed"],
    tier: "snapshot",
    targetType: "meta",
    targetId: "snapshot",
  });

  // Tier 3: wake triage agent only on high-severity escalation
  keel.kernel.subscribe({
    id: "sub-ticket-escalated",
    profileId: "enterprise-fde",
    source: "ticket.webhook",
    eventTypes: ["ticket.escalated"],
    filter: { "payload.severity": "high" },
    tier: "wake",
    targetType: "meta",
    targetId: keel.metaSessionId,
    coalesceMs: 30,
  });

  return {
    keel,
    tickets,
    deterministicAcks,
    snapshotUpdates,
    refundedTickets,
    setProbeHash(hash, changedEvent) {
      probeState = { hash, event: changedEvent };
    },
  };
}
