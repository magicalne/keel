/**
 * ApprovalGate — parks sensitive actions on a durable signal until a human decides.
 */

import { randomUUID } from "node:crypto";
import type { ApprovalDecision, ApprovalRequest } from "@keel/protocol";
import type { EventKernel } from "../event-kernel/kernel.ts";
import type { SqliteStore } from "../storage/sqlite-store.ts";
import type { AuditLogger } from "./audit.ts";

export type ApprovalSignalDeliverer = (
  signalKey: string,
  payload: Record<string, unknown>,
) => Promise<unknown>;

export class ApprovalGate {
  private readonly waiters = new Map<string, Array<(decision: ApprovalRequest) => void>>();
  private signalDeliverer?: ApprovalSignalDeliverer;

  constructor(
    private readonly store: SqliteStore,
    private readonly kernel: EventKernel,
    private readonly audit: AuditLogger,
  ) {}

  setSignalDeliverer(deliverer: ApprovalSignalDeliverer): void {
    this.signalDeliverer = deliverer;
  }

  static signalKeyFor(approvalId: string): string {
    return `approval:${approvalId}`;
  }

  request(opts: {
    id?: string;
    profileId: string;
    taskId?: string;
    agentId?: string;
    toolName: string;
    actionSummary: string;
    payloadPreview: string;
  }): ApprovalRequest {
    const approval: ApprovalRequest = {
      id: opts.id ?? `apr-${randomUUID().slice(0, 8)}`,
      profileId: opts.profileId,
      ...(opts.taskId ? { taskId: opts.taskId } : {}),
      ...(opts.agentId ? { agentId: opts.agentId } : {}),
      toolName: opts.toolName,
      actionSummary: opts.actionSummary,
      payloadPreview: opts.payloadPreview,
      status: "pending",
      createdAt: Date.now(),
    };
    this.store.insertApproval(approval);
    this.audit.record(
      approval.profileId,
      "approval",
      approval.agentId ?? "system",
      "requested",
      { toolName: approval.toolName, actionSummary: approval.actionSummary },
      approval.id,
    );
    this.kernel.emit({
      eventId: `approval-req-${approval.id}`,
      source: "keel.governance",
      type: "approval.requested",
      entityKey: `approval:${approval.id}`,
      timestamp: approval.createdAt,
      payload: { approval },
    });
    return approval;
  }

  async decide(
    approvalId: string,
    decision: ApprovalDecision,
    decisionBy: string,
    note?: string,
  ): Promise<ApprovalRequest | undefined> {
    const resolved = this.store.resolveApproval(approvalId, decision, decisionBy, note);
    if (!resolved) return undefined;

    this.audit.record(
      resolved.profileId,
      "approval",
      decisionBy,
      decision,
      { note, taskId: resolved.taskId, toolName: resolved.toolName },
      resolved.id,
    );

    this.kernel.emit({
      eventId: `approval-res-${resolved.id}-${resolved.status}`,
      source: "keel.governance",
      type: "approval.resolved",
      entityKey: `approval:${resolved.id}`,
      timestamp: resolved.resolvedAt ?? Date.now(),
      payload: { approval: resolved },
    });

    if (this.signalDeliverer) {
      await this.signalDeliverer(ApprovalGate.signalKeyFor(resolved.id), {
        approvalId: resolved.id,
        decision: resolved.status,
        decisionBy,
        ...(note !== undefined ? { note } : {}),
      });
    }

    const waiters = this.waiters.get(resolved.id);
    if (waiters) {
      this.waiters.delete(resolved.id);
      for (const resolve of waiters) resolve(resolved);
    }
    return resolved;
  }

  waitForDecision(approvalId: string): Promise<ApprovalRequest> {
    const existing = this.store.getApproval(approvalId);
    if (existing && existing.status !== "pending") {
      return Promise.resolve(existing);
    }
    return new Promise((resolve) => {
      const list = this.waiters.get(approvalId) ?? [];
      list.push(resolve);
      this.waiters.set(approvalId, list);
    });
  }

  get(approvalId: string): ApprovalRequest | undefined {
    return this.store.getApproval(approvalId);
  }

  listPending(profileId?: string): ApprovalRequest[] {
    return this.store.listApprovals(profileId, "pending");
  }

  listAll(profileId?: string): ApprovalRequest[] {
    return this.store.listApprovals(profileId);
  }
}
