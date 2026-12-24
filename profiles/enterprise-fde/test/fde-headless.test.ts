import { describe, expect, test } from "bun:test";
import { computeHmacSha256 } from "@keel/core";
import {
  PiDurableRuntime,
  createTestModels,
  fauxAssistantMessage,
  fauxToolCall,
} from "@keel/runtime-pi-durable";
import { createEnterpriseFdeProfile } from "../src/index.ts";

describe("profiles/enterprise-fde (headless boundary guardrail)", () => {
  test("runs full webhook -> 3-tier routing -> probe -> durable approval -> audit with 0 git/voice/UI", async () => {
    const secret = "fde-webhook-secret";
    const { models, faux, modelRef } = createTestModels();
    const envRef: { current?: ReturnType<typeof createEnterpriseFdeProfile> } = {};

    const runtime = new PiDurableRuntime({
      storage: "memory",
      models,
      defaultModel: modelRef,
      defaultThinkingLevel: "off",
      beforeToolHooks: [
        async (call) => {
          const keel = envRef.current!.keel;
          const decision = keel.policy.evaluate({
            profileId: keel.profileId,
            toolName: call.toolName,
            args: call.args,
          });
          if (decision.action !== "require_approval") return { action: "allow" };
          if (!call.signalValue) {
            const existing = keel.approvals.get(`apr-${call.callId}`);
            const apr =
              existing ??
              keel.approvals.request({
                id: `apr-${call.callId}`,
                profileId: keel.profileId,
                agentId: "meta",
                toolName: call.toolName,
                actionSummary: decision.reason,
                payloadPreview: JSON.stringify(call.args),
              });
            return { action: "sleep", signalKey: `approval:${apr.id}` };
          }
          const sig = call.signalValue as { decision?: string };
          return sig.decision === "approved"
            ? { action: "allow" }
            : { action: "deny", reason: "Refund denied" };
        },
      ],
    });

    const env = createEnterpriseFdeProfile({ webhookSecret: secret, runtime });
    envRef.current = env;
    const { keel } = env;

    runtime.setTools(keel.listTools(), () => keel.createToolContext("meta"));
    await keel.start();

    const ts = String(Math.floor(Date.now() / 1000));
    const sendHook = (payload: Record<string, unknown>) => {
      const body = JSON.stringify(payload);
      const sig = `sha256=${computeHmacSha256(secret, `${ts}.${body}`)}`;
      return keel.ingestWebhook(
        "ticket.webhook",
        { "x-keel-signature": sig, "x-keel-timestamp": ts },
        body,
      );
    };

    // Tier 1 & Tier 2: 0 LLM calls
    expect(sendHook({ eventId: "e-ping", type: "health.ping" }).statusCode).toBe(200);
    expect(
      sendHook({ eventId: "e-view", type: "ticket.viewed", ticketId: "T-100" }).statusCode,
    ).toBe(200);
    await keel.kernel.flush();
    expect(env.deterministicAcks.length).toBe(1);
    expect(env.snapshotUpdates.length).toBe(1);
    expect(env.tickets.get("T-100")?.views).toBe(1);
    expect(faux.state.callCount).toBe(0);

    // Probe: first poll establishes baseline hash (no event); repeat stays silent; flip emits edge-triggered event
    expect(await keel.probes.runOnce("erp-health-probe")).toEqual({
      changed: true,
      emitted: false,
    });
    expect(await keel.probes.runOnce("erp-health-probe")).toEqual({
      changed: false,
      emitted: false,
    });
    env.setProbeHash("erp:v2:degraded", {
      source: "erp.probe",
      type: "erp.degraded",
      entityKey: "erp",
      payload: { state: "degraded" },
    });
    expect((await keel.probes.runOnce("erp-health-probe")).emitted).toBe(true);

    // Tier 3: high severity escalation wakes Meta Agent -> calls erp_refund -> parks on ApprovalGate -> resumes on approve!
    faux.setResponses([
      fauxAssistantMessage(
        [fauxToolCall("erp_refund", { ticketId: "T-100", amountCents: 45000 })],
        {
          stopReason: "toolUse",
        },
      ),
      fauxAssistantMessage("Refund approved and completed for T-100."),
    ]);

    const aprRequested = new Promise<string>((resolve) => {
      const unsub = keel.subscribeProjections((ev) => {
        if (ev.type === "approval_upsert" && ev.approval.status === "pending") {
          unsub();
          resolve(ev.approval.id);
        }
      });
    });

    expect(
      sendHook({
        eventId: "e-esc-1",
        type: "ticket.escalated",
        ticketId: "T-100",
        severity: "high",
      }).statusCode,
    ).toBe(200);

    const approvalId = await aprRequested;
    expect(env.refundedTickets.length).toBe(0); // Parked durably before executing!

    await keel.decideApproval(approvalId, "approved", "fde-operator", "Verified SLA breach");
    await runtime.waitForIdle();

    expect(env.refundedTickets).toEqual(["T-100"]);
    expect(env.tickets.get("T-100")?.status).toBe("resolved");
    expect(keel.approvals.listPending(keel.profileId).length).toBe(0);

    const auditActions = keel.audit.list(keel.profileId).map((a) => `${a.category}:${a.action}`);
    expect(auditActions).toContain("webhook:accepted");
    expect(auditActions).toContain("approval:requested");
    expect(auditActions).toContain("approval:approved");

    // DomainTool LOD 0/1/2
    const erp = keel.getTool("erp_refund")!;
    expect(await erp.store!.head(keel.createToolContext("meta"))).toContain("0 open ticket");
    expect(Array.isArray(await erp.store!.summary(keel.createToolContext("meta")))).toBe(true);
    expect(
      (await erp.store!.detail(keel.createToolContext("meta"), "T-100")) as Record<string, unknown>,
    ).toHaveProperty("customer", "Acme Corp");

    await keel.stop();
  });
});
