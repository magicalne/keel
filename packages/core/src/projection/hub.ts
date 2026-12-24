/**
 * ProjectionHub — translates kernel state changes into deduplicated LOD 0/1/2
 * ServerProjectionEvents for CLI, Android, and other clients, AND builds the
 * compact LOD 0 HEAD context snapshot injected into the Meta Agent on wake.
 */

import type {
  AgentRunState,
  ApprovalRequest,
  BoardEntry,
  ChatEntry,
  FeedEvent,
  KeelEventEnvelope,
  ServerProjectionEvent,
  StateSnapshot,
  TaskRecord,
} from "@keel/protocol";
import { TERMINAL_TASK_STATUSES } from "@keel/protocol";
import type { EventKernel } from "../event-kernel/kernel.ts";
import type { SqliteStore } from "../storage/sqlite-store.ts";
import type { DomainTool, ToolExecutionContext } from "../tools/types.ts";

export class ProjectionHub {
  private readonly subscribers = new Set<(event: ServerProjectionEvent) => void>();
  private readonly feedRing: FeedEvent[] = [];
  private agentState: AgentRunState = "idle";
  private statusText = "";
  private readonly unsubKernel: () => void;

  constructor(
    private readonly store: SqliteStore,
    kernel: EventKernel,
    private readonly profileId: string,
  ) {
    this.unsubKernel = kernel.onEvent((env) => this.handleKernelEvent(env));
  }

  close(): void {
    this.unsubKernel();
    this.subscribers.clear();
  }

  subscribe(listener: (event: ServerProjectionEvent) => void): () => void {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  }

  publish(event: ServerProjectionEvent): void {
    for (const listener of this.subscribers) {
      try {
        listener(event);
      } catch {
        // One slow/broken client must never interrupt other projections.
      }
    }
  }

  setAgentStatus(state: AgentRunState, statusText: string): void {
    this.agentState = state;
    this.statusText = statusText;
    const tasks = this.store.listTasks({ profileId: this.profileId, activeOnly: true });
    const approvals = this.store.listApprovals(this.profileId, "pending");
    this.publish({
      type: "agent_status",
      state,
      statusText,
      activeTasks: tasks.length,
      pendingApprovals: approvals.length,
    });
  }

  buildSnapshot(profileId = this.profileId, chatLimit = 50): StateSnapshot {
    const tasks = this.store.listTasks({ profileId });
    const boardEntries = this.store.listBoardEntriesByProfile(profileId, 100);
    const approvals = this.store.listApprovals(profileId, "pending");
    const chatPage = this.store.listChatEntries(profileId, { limit: chatLimit });
    const feedEvents =
      this.feedRing.length > 0 ? [...this.feedRing] : this.seedFeedEvents(profileId);
    return {
      profileId,
      agentState: this.agentState,
      statusText: this.statusText,
      tasks,
      boardEntries,
      approvals,
      chat: chatPage.entries,
      hasMoreChat: chatPage.hasMore,
      feedEvents,
    };
  }

  private pushFeed(event: FeedEvent): void {
    const existingIdx = this.feedRing.findIndex((e) => e.id === event.id);
    if (existingIdx !== -1) this.feedRing.splice(existingIdx, 1);
    this.feedRing.unshift(event);
    if (this.feedRing.length > 80) this.feedRing.length = 80;
    this.publish({ type: "feed_append", event });
  }

  private seedFeedEvents(profileId: string): FeedEvent[] {
    const seeded: FeedEvent[] = [];
    for (const ev of this.store.listEvents({ limit: 40 }).reverse()) {
      if (ev.envelope.source === "keel.user") continue;
      if (
        ev.envelope.source === "keel.tasks" ||
        ev.envelope.source === "keel.board" ||
        ev.envelope.source === "keel.governance"
      ) {
        continue;
      }
      seeded.push({
        id: `fe-${ev.envelope.source}-${ev.envelope.eventId}`,
        category: "webhook",
        source: ev.envelope.source,
        title: ev.envelope.type,
        detail: ev.envelope.entityKey,
        ts: ev.envelope.timestamp,
      });
    }
    for (const b of this.store.listBoardEntriesByProfile(profileId, 20)) {
      seeded.push({
        id: `fe-board-${b.id}`,
        category: "collab",
        source: b.authorId,
        title: b.mentions?.length
          ? `Mentioned ${b.mentions.map((m) => `@${m}`).join(" ")}`
          : `Board ${b.kind}`,
        detail: b.text.slice(0, 140),
        ts: b.createdAt,
        ...(b.taskId ? { taskId: b.taskId } : {}),
      });
    }
    for (const a of this.store.listApprovals(profileId).slice(0, 20)) {
      seeded.push({
        id: `fe-apr-${a.id}-${a.status}`,
        category: "approval",
        source: a.agentId ?? "governance",
        title:
          a.status === "pending"
            ? `Approval needed: ${a.toolName}`
            : `Approval ${a.status}: ${a.toolName}`,
        detail: a.actionSummary,
        ts: a.resolvedAt ?? a.createdAt,
        ...(a.taskId ? { taskId: a.taskId } : {}),
      });
    }
    return seeded.sort((a, b) => b.ts - a.ts).slice(0, 80);
  }

  /**
   * Compact LOD 0 HEAD snapshot injected at Meta Agent wake (yan5xu "HEAD" rule).
   * Keeps token cost minimal while giving instant situational awareness.
   */
  async buildMetaContextHead(
    profileId: string,
    tools: readonly DomainTool[],
    ctxFactory: () => ToolExecutionContext,
  ): Promise<string> {
    const activeTasks = this.store.listTasks({ profileId, activeOnly: true });
    const pendingApprovals = this.store.listApprovals(profileId, "pending");
    const lines: string[] = [
      `[KEEL HEAD · profile=${profileId} · active_tasks=${activeTasks.length} · pending_approvals=${pendingApprovals.length}]`,
    ];

    if (activeTasks.length > 0) {
      lines.push("Active tasks:");
      for (const t of activeTasks.slice(0, 12)) {
        const meta = [t.adapterKind, t.workspaceRef].filter(Boolean).join(" · ");
        lines.push(
          `- ${t.id} [${t.status}] ${t.title}${meta ? ` (${meta})` : ""}: ${t.lod0Summary}`,
        );
      }
    }

    if (pendingApprovals.length > 0) {
      lines.push("Pending approvals:");
      for (const a of pendingApprovals.slice(0, 6)) {
        lines.push(`- ${a.id} tool=${a.toolName}: ${a.actionSummary}`);
      }
    }

    const storeHeads: string[] = [];
    for (const tool of tools) {
      if (!tool.store?.head) continue;
      try {
        const head = await tool.store.head(ctxFactory());
        if (head.trim()) storeHeads.push(`- ${tool.name}: ${head.trim()}`);
      } catch {
        // Non-fatal: keep HEAD resilient.
      }
    }
    if (storeHeads.length > 0) {
      lines.push("Domain tool snapshots:");
      lines.push(...storeHeads);
    }

    return lines.join("\n");
  }

  private handleKernelEvent(env: KeelEventEnvelope): void {
    if (
      env.source === "keel.tasks" &&
      (env.type === "task.created" || env.type === "task.updated")
    ) {
      const task = env.payload.task as TaskRecord | undefined;
      if (task) {
        this.publish({ type: "task_upsert", task });
        this.pushFeed({
          id: `fe-task-${env.eventId}`,
          category: "task",
          source: task.adapterKind ?? "keel.tasks",
          title: `${task.title} · ${task.status.replace("_", " ")}`,
          detail: task.lod0Summary || task.id,
          ts: env.timestamp,
          taskId: task.id,
        });
        const activeCount = this.store.listTasks({
          profileId: task.profileId,
          activeOnly: true,
        }).length;
        const pendingApprovals = this.store.listApprovals(task.profileId, "pending").length;
        this.publish({
          type: "agent_status",
          state: pendingApprovals > 0 ? "waiting_approval" : this.agentState,
          statusText:
            pendingApprovals > 0
              ? "waiting on your approval"
              : TERMINAL_TASK_STATUSES.has(task.status) && activeCount === 0
                ? ""
                : this.statusText,
          activeTasks: activeCount,
          pendingApprovals,
        });
      }
      return;
    }

    if (env.source === "keel.board" && env.type === "board.posted") {
      const entry = env.payload.entry as BoardEntry | undefined;
      if (entry) {
        this.publish({ type: "board_append", entry });
        this.pushFeed({
          id: `fe-board-${entry.id}`,
          category: "collab",
          source: entry.authorId,
          title: entry.mentions?.length
            ? `${entry.authorId} → ${entry.mentions.map((m) => `@${m}`).join(" ")}`
            : `${entry.authorId} posted ${entry.kind}`,
          detail: entry.text.slice(0, 140),
          ts: entry.createdAt,
          ...(entry.taskId ? { taskId: entry.taskId } : {}),
        });
      }
      return;
    }

    if (
      env.source === "keel.governance" &&
      (env.type === "approval.requested" || env.type === "approval.resolved")
    ) {
      const approval = env.payload.approval as ApprovalRequest | undefined;
      if (approval) {
        this.publish({ type: "approval_upsert", approval });
        this.pushFeed({
          id: `fe-apr-${approval.id}-${approval.status}`,
          category: "approval",
          source: approval.agentId ?? "governance",
          title:
            approval.status === "pending"
              ? `Approval needed: ${approval.toolName}`
              : `Approval ${approval.status}: ${approval.toolName}`,
          detail: approval.actionSummary,
          ts: approval.resolvedAt ?? approval.createdAt,
          ...(approval.taskId ? { taskId: approval.taskId } : {}),
        });
        const activeTasks = this.store.listTasks({
          profileId: approval.profileId,
          activeOnly: true,
        }).length;
        const pendingApprovals = this.store.listApprovals(approval.profileId, "pending").length;
        this.publish({
          type: "agent_status",
          state: pendingApprovals > 0 ? "waiting_approval" : "idle",
          statusText: pendingApprovals > 0 ? "waiting on your approval" : "",
          activeTasks,
          pendingApprovals,
        });
        if (env.type === "approval.requested") {
          this.publish({
            type: "notification",
            level: "warning",
            title: "Approval required",
            body: `${approval.toolName}: ${approval.actionSummary}`,
            ...(approval.taskId ? { taskId: approval.taskId } : {}),
            approvalId: approval.id,
          });
        }
      }
      return;
    }

    // External webhooks and probes surface directly in the live Feed.
    if (!env.source.startsWith("keel.")) {
      const detail =
        typeof env.payload.summary === "string"
          ? env.payload.summary
          : typeof env.payload.repo === "string"
            ? `${env.payload.repo}${env.payload.checkRun ? ` · ${(env.payload.checkRun as Record<string, unknown>).conclusion ?? (env.payload.checkRun as Record<string, unknown>).status ?? ""}` : ""}`
            : env.entityKey;
      this.pushFeed({
        id: `fe-${env.source}-${env.eventId}`,
        category: "webhook",
        source: env.source,
        title: env.type,
        detail,
        ts: env.timestamp,
      });
    }
  }
}

export function persistAndProjectChat(
  store: SqliteStore,
  hub: ProjectionHub,
  profileId: string,
  entry: ChatEntry,
): void {
  store.upsertChatEntry(profileId, entry);
  hub.publish({ type: "chat_final", entry });
}
