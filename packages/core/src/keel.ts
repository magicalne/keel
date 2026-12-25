/**
 * createKeel — embeddable control-plane entry point composing all core subsystems.
 */

import { randomUUID } from "node:crypto";
import type {
  ApprovalDecision,
  ApprovalRequest,
  BoardEntryKind,
  ChatEntry,
  KeelEventEnvelope,
  LodLevel,
  MessageSource,
  ServerProjectionEvent,
  TaskCardProjection,
} from "@keel/protocol";
import type { AgentAdapter, WorkspaceProvider } from "./agents/types.ts";
import { CollaborationBoard } from "./collab/board.ts";
import { TaskTreeManager } from "./collab/task-tree.ts";
import type { DurableEvent, DurableRuntime } from "./durable/types.ts";
import { EventKernel, type WebhookIngestResult } from "./event-kernel/kernel.ts";
import { SyntheticProbeScheduler } from "./event-kernel/probe.ts";
import { ApprovalGate } from "./governance/approval.ts";
import { AuditLogger } from "./governance/audit.ts";
import { PolicyEngine, type PolicyRule } from "./governance/policy.ts";
import { SecretVault } from "./governance/vault.ts";
import { ProjectionHub, persistAndProjectChat } from "./projection/hub.ts";
import { SqliteStore } from "./storage/sqlite-store.ts";
import type { DomainTool, EventSource, ToolExecutionContext } from "./tools/types.ts";

export interface KeelConfig {
  profileId: string;
  profileName?: string;
  /** SQLite path for Keel control-plane state (or ":memory:" for unit tests). */
  sqlitePath: string;
  metaSessionId?: string;
  runtime?: DurableRuntime;
  tools?: DomainTool[];
  sources?: EventSource[];
  adapters?: AgentAdapter[];
  workspaces?: WorkspaceProvider[];
  policyRules?: PolicyRule[];
  secrets?: Record<string, string>;
}

export class KeelInstance {
  readonly profileId: string;
  readonly metaSessionId: string;
  readonly store: SqliteStore;
  readonly vault: SecretVault;
  readonly audit: AuditLogger;
  readonly policy: PolicyEngine;
  readonly kernel: EventKernel;
  readonly probes: SyntheticProbeScheduler;
  readonly tasks: TaskTreeManager;
  readonly board: CollaborationBoard;
  readonly approvals: ApprovalGate;
  readonly projections: ProjectionHub;
  readonly runtime?: DurableRuntime;

  private readonly tools = new Map<string, DomainTool>();
  private readonly adapters = new Map<string, AgentAdapter>();
  private readonly workspaces = new Map<string, WorkspaceProvider>();
  private unsubRuntime?: () => void;

  constructor(config: KeelConfig) {
    this.profileId = config.profileId;
    this.metaSessionId = config.metaSessionId ?? `meta-${config.profileId}`;
    this.store = new SqliteStore(config.sqlitePath);
    this.store.ensureProfile(config.profileId, config.profileName ?? config.profileId);

    this.vault = new SecretVault();
    if (config.secrets) {
      for (const [k, v] of Object.entries(config.secrets)) {
        this.vault.set(config.profileId, k, v);
      }
    }

    this.audit = new AuditLogger(this.store);
    this.policy = new PolicyEngine(config.policyRules ?? []);
    this.kernel = new EventKernel({ store: this.store, vault: this.vault, audit: this.audit });
    this.probes = new SyntheticProbeScheduler(this.store, this.kernel);
    this.tasks = new TaskTreeManager(this.store, this.kernel, this.audit);
    this.board = new CollaborationBoard(this.store, this.kernel, this.audit);
    this.approvals = new ApprovalGate(this.store, this.kernel, this.audit);
    this.projections = new ProjectionHub(this.store, this.kernel, this.profileId);
    this.runtime = config.runtime;

    for (const tool of config.tools ?? []) this.registerTool(tool);
    for (const source of config.sources ?? []) this.kernel.registerSource(source);
    for (const adapter of config.adapters ?? []) this.adapters.set(adapter.kind, adapter);
    for (const ws of config.workspaces ?? []) this.workspaces.set(ws.kind, ws);

    // Wire DurableRuntime signals and wakeups when a runtime is attached.
    if (this.runtime) {
      const rt = this.runtime;
      this.approvals.setSignalDeliverer((signalKey, payload) => rt.signal(signalKey, payload));
      this.kernel.setDispatchHandlers({
        onSignal: async (signalKey, payload) => {
          const res = await rt.signal(signalKey, payload);
          return res.status;
        },
        onWakeMeta: async (requestId, events) => {
          const head = await this.getMetaContextHead();
          const summary = events
            .map(
              (e) =>
                `[event ${e.source}/${e.type} entity=${e.entityKey}] ${JSON.stringify(e.payload)}`,
            )
            .join("\n");
          await rt.submit(this.metaSessionId, {
            content: `${head}\n\n${summary}`,
            requestId,
          });
        },
      });
    }
  }

  registerTool(tool: DomainTool): void {
    this.tools.set(tool.name, tool);
    if (tool.push?.probe) {
      this.probes.register(tool.push.probe, () => this.createToolContext("meta"));
    }
  }

  getTool(name: string): DomainTool | undefined {
    return this.tools.get(name);
  }

  listTools(): DomainTool[] {
    return [...this.tools.values()];
  }

  getAdapter(kind: string): AgentAdapter | undefined {
    return this.adapters.get(kind);
  }

  getWorkspaceProvider(kind: string): WorkspaceProvider | undefined {
    return this.workspaces.get(kind);
  }

  createToolContext(agentId: string, taskId?: string): ToolExecutionContext {
    return {
      profileId: this.profileId,
      agentId,
      ...(taskId ? { taskId } : {}),
      getSecret: (key: string) => this.vault.get(this.profileId, key),
      emitEvent: async (env) => {
        this.kernel.emit({
          ...env,
          eventId: env.eventId ?? `ev-${randomUUID()}`,
          timestamp: Date.now(),
        });
      },
    };
  }

  async getMetaContextHead(): Promise<string> {
    return this.projections.buildMetaContextHead(this.profileId, this.listTools(), () =>
      this.createToolContext("meta"),
    );
  }

  async start(): Promise<void> {
    if (this.runtime) {
      await this.runtime.open();
      this.runtime.resume();
      this.unsubRuntime = this.runtime.watchEvents(this.metaSessionId, (ev) =>
        this.handleRuntimeEvent(ev),
      );
    }
    this.probes.start();
    this.projections.setAgentStatus("idle", "");
  }

  async stop(): Promise<void> {
    this.probes.stop();
    this.unsubRuntime?.();
    this.kernel.close();
    this.projections.close();
    if (this.runtime) {
      await this.runtime.close();
    }
    this.store.close();
  }

  ingestWebhook(
    sourceName: string,
    rawHeaders: Record<string, string | undefined>,
    rawBody: string,
  ): WebhookIngestResult {
    return this.kernel.ingestWebhook(this.profileId, sourceName, rawHeaders, rawBody);
  }

  async submitUserMessage(
    text: string,
    source: MessageSource = "text",
    extraContext?: string,
  ): Promise<ChatEntry> {
    const entry: ChatEntry = {
      id: `u-${randomUUID().slice(0, 8)}`,
      sessionId: "meta",
      role: "user",
      text,
      source,
      ts: Date.now(),
      status: "final",
    };
    persistAndProjectChat(this.store, this.projections, this.profileId, entry);

    const envelope: KeelEventEnvelope = {
      eventId: `user-${entry.id}`,
      source: "keel.user",
      type: "user.message",
      entityKey: `session:${this.metaSessionId}`,
      timestamp: entry.ts,
      payload: { text, source, chatEntryId: entry.id },
    };
    this.store.persistEvent(envelope);

    if (this.runtime) {
      const head = await this.getMetaContextHead();
      const extra = extraContext?.trim();
      this.projections.setAgentStatus("thinking", "thinking…");
      await this.runtime.submit(this.metaSessionId, {
        content: extra ? `${head}\n\n${extra}\n\nUser: ${text}` : `${head}\n\nUser: ${text}`,
        requestId: entry.id,
        whenBusy: "steer",
      });
    }
    return entry;
  }

  async decideApproval(
    approvalId: string,
    decision: ApprovalDecision,
    decisionBy = "human",
    note?: string,
  ): Promise<ApprovalRequest | undefined> {
    return this.approvals.decide(approvalId, decision, decisionBy, note);
  }

  postBoard(opts: {
    rootTaskId: string;
    taskId?: string;
    authorId?: string;
    kind: BoardEntryKind;
    text: string;
    mentions?: string[];
  }) {
    return this.board.post({
      profileId: this.profileId,
      rootTaskId: opts.rootTaskId,
      ...(opts.taskId ? { taskId: opts.taskId } : {}),
      authorId: opts.authorId ?? "human",
      authorKind: opts.authorId ? "agent" : "human",
      kind: opts.kind,
      text: opts.text,
      ...(opts.mentions ? { mentions: opts.mentions } : {}),
    });
  }

  buildTaskProjection(taskId: string, lod: LodLevel): TaskCardProjection | undefined {
    const task = this.tasks.get(taskId);
    if (!task) return undefined;
    if (lod === 0) {
      return { task, lod: 0 };
    }
    const boardEntries = this.board.getLod1Board(task.rootTaskId, lod === 1 ? 10 : 100);
    const pendingApprovals = this.approvals
      .listPending(this.profileId)
      .filter((a) => a.taskId === task.id);
    return {
      task,
      lod,
      boardEntries,
      pendingApprovals,
    };
  }

  subscribeProjections(listener: (event: ServerProjectionEvent) => void): () => void {
    return this.projections.subscribe(listener);
  }

  private handleRuntimeEvent(ev: DurableEvent): void {
    switch (ev.type) {
      case "run_start":
        this.projections.setAgentStatus("thinking", "thinking…");
        break;
      case "text_delta":
        this.projections.publish({
          type: "chat_delta",
          id: ev.messageId,
          delta: ev.delta,
          role: "assistant",
          agentId: "meta",
          sessionId: "meta",
        });
        break;
      case "message_final": {
        const entry: ChatEntry = {
          id: ev.messageId,
          sessionId: "meta",
          role: "assistant",
          text: ev.text,
          source: "text",
          ts: Date.now(),
          agentId: "meta",
          agentColor: "#E8965A",
          status: "final",
        };
        persistAndProjectChat(this.store, this.projections, this.profileId, entry);
        break;
      }
      case "tool_start":
        this.projections.setAgentStatus("working", `running ${ev.toolName}`);
        break;
      case "waiting_signal":
        this.projections.setAgentStatus("waiting_approval", `waiting on ${ev.toolName}`);
        break;
      case "run_end": {
        const pending = this.approvals.listPending(this.profileId).length;
        this.projections.setAgentStatus(
          pending > 0 ? "waiting_approval" : "idle",
          pending > 0 ? "waiting on your approval" : "",
        );
        break;
      }
      case "error":
        this.projections.setAgentStatus("error", ev.message);
        this.projections.publish({
          type: "notification",
          level: "error",
          title: "Agent error",
          body: ev.message,
        });
        break;
      default:
        break;
    }
  }
}

export function createKeel(config: KeelConfig): KeelInstance {
  return new KeelInstance(config);
}
