import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { Models } from "@earendil-works/pi-ai";
import {
  type Conversation,
  type ConversationView,
  Harness,
  MemoryStorage,
  ToolTask,
  createRegistry,
  defineExtension,
  defineSignal,
  defineTool,
  hook,
  section,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj, opt, str, unsafe } from "@earendil-works/pi-schema";
import type {
  BeforeToolHook,
  DomainTool,
  DurableEvent,
  DurableRuntime,
  DurableSignalStatus,
  DurableSubmitInput,
  DurableSubmitResult,
  ToolExecutionContext,
} from "@keel/core";

/**
 * Shared durable signal schema for Keel external wakeups & human approvals.
 * `harness.signal(taskId, KeelSignal, key, { payload }, context)` wakes any
 * tool or beforeTool hook parked on `KeelSignal.key(key)`.
 */
export const KeelSignal = defineSignal({
  name: "keel.signal",
  version: 1,
  schema: obj({
    payload: unsafe<Record<string, unknown>>(),
    note: opt(str()),
  }),
});

export interface PiDurableRuntimeOptions {
  storage: "memory" | "sqlite";
  sqlitePath?: string;
  models: Models | (() => Models);
  defaultModel?: { provider: string; modelId: string };
  defaultThinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  systemPrompt?: string;
  tools?: readonly DomainTool[];
  toolContextFactory?: (sessionId: string) => ToolExecutionContext;
  beforeToolHooks?: readonly BeforeToolHook[];
  onToolActivity?: (ev: {
    sessionId: string;
    callId: string;
    toolName: string;
    args: Record<string, unknown>;
  }) => void;
  /** Progress persistence interval (ms) — low default for snappy streaming & crash durability. */
  partialIntervalMs?: number;
}

function extractTextFromMessage(msg: any): string {
  if (!msg || typeof msg !== "object") return "";
  const content = msg.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b: any) => b && b.type === "text" && typeof b.text === "string")
    .map((b: any) => b.text)
    .join("");
}

/**
 * PiDurableRuntime — default DurableRuntime SPI implementation backed by
 * `@earendil-works/pi-durable@1.11.0`.
 */
export class PiDurableRuntime implements DurableRuntime {
  private harness?: Harness;
  private registry?: ReturnType<typeof createRegistry>;
  private activeTools: readonly DomainTool[] = [];
  private activeToolContextFactory?: (sessionId: string) => ToolExecutionContext;
  private readonly conversations = new Map<string, Conversation>();
  private readonly sessionIdsByConvId = new Map<string, string>();
  private readonly beforeToolHooks: BeforeToolHook[] = [];
  /** Maps logical signalKey (e.g. "approval:apr-1") -> parked taskId waiting for it. */
  private readonly signalWaiters = new Map<string, Set<number>>();
  private readonly watchers = new Map<string, Set<(ev: DurableEvent) => void>>();
  private readonly activeStreams = new Map<string, () => Promise<unknown>>();
  private readonly lastAssistantText = new Map<string, string>();
  private readonly activeMessageIds = new Map<string, string>();
  private readonly seenFinalIds = new Set<string>();
  private readonly seenToolStarts = new Set<string>();
  private readonly seenToolEnds = new Set<string>();
  private readonly seenSignalWaits = new Set<string>();
  private readonly wasBusy = new Map<string, boolean>();
  private readonly pendingSignalValues = new Map<string, Record<string, unknown>>();

  constructor(private readonly opts: PiDurableRuntimeOptions) {
    this.activeTools = opts.tools ?? [];
    this.activeToolContextFactory = opts.toolContextFactory;
    if (opts.beforeToolHooks) {
      this.beforeToolHooks.push(...opts.beforeToolHooks);
    }
  }

  /**
   * Dynamically replace the tools registered in the bridge extension
   * (uses pi-durable's live in-place Registry.install()).
   */
  setTools(
    tools: readonly DomainTool[],
    toolContextFactory?: (sessionId: string) => ToolExecutionContext,
  ): void {
    this.activeTools = tools;
    if (toolContextFactory) {
      this.activeToolContextFactory = toolContextFactory;
    }
    if (this.registry) {
      this.installBridgeExtension();
    }
  }

  registerBeforeToolHook(fn: BeforeToolHook): void {
    this.beforeToolHooks.push(fn);
  }

  private installBridgeExtension(): void {
    if (!this.registry) return;
    const runtime = this;
    const toolRegistrations = this.activeTools.map((dt) =>
      defineTool({
        name: dt.name,
        description: dt.description,
        parameters: dt.schema as Record<string, unknown>,
        replay: "safe",
        async execute(args, api) {
          const logicalSessionId =
            runtime.sessionIdsByConvId.get(String(api.conversationId)) ??
            String(api.conversationId);
          const ctx = runtime.activeToolContextFactory
            ? runtime.activeToolContextFactory(logicalSessionId)
            : {
                profileId: "default",
                agentId: "meta",
                getSecret: () => undefined,
                emitEvent: async () => {},
              };
          const res = await dt.execute(args as Record<string, unknown>, ctx);
          const payload: Record<string, unknown> = { ok: res.ok, data: res.data };
          const text = res.hint
            ? `${JSON.stringify(payload, null, 2)}\n<hint>${res.hint}</hint>`
            : JSON.stringify(payload, null, 2);
          return {
            output: [{ type: "text", text }],
            isError: !res.ok,
            details: payload as unknown as JsonValue,
          };
        },
      }),
    );

    const beforeToolHookReg = hook(ToolTask, {
      async beforeTool(call, api, context) {
        if (runtime.beforeToolHooks.length === 0) return undefined;
        let currentArgs = (call.arguments ?? {}) as Record<string, unknown>;
        for (const fn of runtime.beforeToolHooks) {
          const signalKeyForCall = await api.memo<string>("keel.waitSignalKey", context);
          let signalValue: unknown;
          if (signalKeyForCall) {
            const sigState = await api.readSignal(KeelSignal, signalKeyForCall, context);
            if (sigState?.kind === "value") {
              signalValue = sigState.value.payload;
            }
          }
          const logicalSessionId =
            runtime.sessionIdsByConvId.get(String(api.conversationId)) ??
            String(api.conversationId);
          const decision = await fn({
            callId: call.id,
            toolName: call.name,
            args: currentArgs,
            sessionId: logicalSessionId,
            signalValue,
          });
          if (decision.action === "deny") {
            runtime.removeSignalWaiter(signalKeyForCall, api.taskId);
            return { block: decision.reason };
          }
          if (decision.action === "sleep") {
            await api.memo("keel.waitSignalKey", decision.signalKey, context);
            runtime.registerSignalWaiter(decision.signalKey, api.taskId);

            // Handle signals that raced before this task finished parking.
            const buffered = runtime.pendingSignalValues.get(decision.signalKey);
            if (buffered) {
              runtime.pendingSignalValues.delete(decision.signalKey);
              const existingSig = await api.readSignal(KeelSignal, decision.signalKey, context);
              if (!existingSig) {
                const h = runtime.harness;
                if (h) {
                  queueMicrotask(() => {
                    void h.signal(
                      api.taskId,
                      KeelSignal,
                      decision.signalKey,
                      { payload: buffered },
                      BACKGROUND_CONTEXT,
                    );
                  });
                }
              }
            }

            const waitKey = `${logicalSessionId}:${call.id}:${decision.signalKey}`;
            if (!runtime.seenSignalWaits.has(waitKey)) {
              runtime.seenSignalWaits.add(waitKey);
              runtime.emitEvent(logicalSessionId, {
                type: "waiting_signal",
                sessionId: logicalSessionId,
                callId: call.id,
                toolName: call.name,
                signalKey: decision.signalKey,
              });
            }
            return {
              sleep: {
                signals: [KeelSignal.key(decision.signalKey)],
                ...(decision.timeoutMs ? { until: api.now() + decision.timeoutMs } : {}),
              },
            };
          }
          if (decision.args) {
            currentArgs = decision.args;
          }
          if (signalKeyForCall) {
            runtime.removeSignalWaiter(signalKeyForCall, api.taskId);
          }
        }
        return currentArgs !== call.arguments
          ? { arguments: currentArgs as Record<string, JsonValue> }
          : undefined;
      },
    });

    const ext = defineExtension({
      name: "keel-bridge",
      tools: toolRegistrations,
      sections: this.opts.systemPrompt
        ? [section("keel_persona", () => this.opts.systemPrompt)]
        : [],
      hooks: [beforeToolHookReg],
    });
    this.registry.install(ext);
  }

  async open(): Promise<void> {
    if (this.harness) return;
    let storage: any;
    if (this.opts.storage === "sqlite") {
      if (!this.opts.sqlitePath) {
        throw new Error("PiDurableRuntime requires sqlitePath when storage='sqlite'");
      }
      mkdirSync(dirname(this.opts.sqlitePath), { recursive: true });
      storage = await openNodeSqliteStorage(this.opts.sqlitePath);
    } else {
      storage = new MemoryStorage();
    }

    this.registry = createRegistry();
    this.installBridgeExtension();

    this.harness = await Harness.open(
      storage,
      {
        models: this.opts.models,
        registry: this.registry,
        settings: {
          progress: {
            partialIntervalMs: this.opts.partialIntervalMs ?? 50,
          },
        },
      },
      BACKGROUND_CONTEXT,
    );

    // Rehydrate waiters for any tasks that were sleeping across a restart.
    await this.rehydrateSleepingWaiters();
  }

  resume(): void {
    this.harness?.resume();
  }

  private resolveModels(): Models {
    return typeof this.opts.models === "function" ? this.opts.models() : this.opts.models;
  }

  async close(): Promise<void> {
    for (const stop of this.activeStreams.values()) {
      try {
        await stop();
      } catch {
        // Closing harness ends watches anyway.
      }
    }
    this.activeStreams.clear();
    this.conversations.clear();
    this.signalWaiters.clear();
    const models = this.resolveModels() as { settleCredentialWrites?: () => Promise<void> };
    if (typeof models?.settleCredentialWrites === "function") {
      await models.settleCredentialWrites().catch(() => {});
    }
    if (this.harness) {
      await this.harness.close(BACKGROUND_CONTEXT);
      this.harness = undefined;
    }
  }

  async ensureConversation(sessionId: string): Promise<Conversation> {
    const cached = this.conversations.get(sessionId);
    if (cached) return cached;
    if (!this.harness) throw new Error("PiDurableRuntime is not open");

    // In Keel v1 each runtime instance hosts a root conversation cleanly
    // (preserving crash-resume across reopen under the exact same root ID).
    const conv = await this.harness.root(BACKGROUND_CONTEXT, {
      agent: {
        ...(this.opts.defaultModel ? { model: this.opts.defaultModel } : {}),
        ...(this.opts.defaultThinkingLevel
          ? { thinkingLevel: this.opts.defaultThinkingLevel }
          : {}),
      },
    });
    const currentAgent = await conv.agent(BACKGROUND_CONTEXT);
    const models = this.resolveModels();
    const hasValidModel =
      currentAgent.model !== undefined &&
      Boolean(models.getModel(currentAgent.model.provider, currentAgent.model.modelId));
    if (!hasValidModel && this.opts.defaultModel) {
      await conv.configure(
        {
          model: this.opts.defaultModel,
          ...(this.opts.defaultThinkingLevel
            ? { thinkingLevel: this.opts.defaultThinkingLevel }
            : {}),
        },
        BACKGROUND_CONTEXT,
      );
    }
    this.conversations.set(sessionId, conv);
    this.sessionIdsByConvId.set(String(conv.id), sessionId);
    await this.attachWatch(sessionId, conv);
    return conv;
  }

  async submit(sessionId: string, input: DurableSubmitInput): Promise<DurableSubmitResult> {
    const conv = await this.ensureConversation(sessionId);
    const sub = await conv.submit(
      {
        type: "input",
        content: input.content,
        requestId: input.requestId,
        ...(input.whenBusy ? { whenBusy: input.whenBusy } : {}),
      },
      BACKGROUND_CONTEXT,
    );
    return {
      submissionId: String(sub.id),
      wait: async () => {
        const settled = await sub.wait(BACKGROUND_CONTEXT);
        return {
          status: settled.status,
          ...(settled.status === "unanswered" ? { reason: settled.reason } : {}),
        };
      },
    };
  }

  async signal(
    key: string,
    payload: Record<string, unknown>,
  ): Promise<{ status: DurableSignalStatus }> {
    if (!this.harness) return { status: "not_found" };
    // Ensure sleeping tasks from a reopened DB are indexed.
    if (!this.signalWaiters.has(key)) {
      await this.rehydrateSleepingWaiters();
    }
    const taskIds = this.signalWaiters.get(key);
    if (!taskIds || taskIds.size === 0) {
      // Buffer briefly in case the hook is in-flight persisting sleep state.
      this.pendingSignalValues.set(key, payload);
      return { status: "not_found" };
    }

    let lastStatus: DurableSignalStatus = "not_found";
    for (const taskId of taskIds) {
      const status = await this.harness.signal(
        taskId as any,
        KeelSignal,
        key,
        { payload },
        BACKGROUND_CONTEXT,
      );
      lastStatus = status;
    }
    return { status: lastStatus };
  }

  async abort(sessionId: string): Promise<void> {
    const conv = this.conversations.get(sessionId);
    if (conv) await conv.abort(BACKGROUND_CONTEXT);
  }

  async compact(sessionId: string): Promise<void> {
    const conv = await this.ensureConversation(sessionId);
    await conv.compact(undefined, BACKGROUND_CONTEXT);
  }

  async getAgentConfig(sessionId: string): Promise<{
    model?: { provider: string; modelId: string };
    thinkingLevel?: string;
  }> {
    const conv = await this.ensureConversation(sessionId);
    const agent = await conv.agent(BACKGROUND_CONTEXT);
    return {
      ...(agent.model ? { model: agent.model } : {}),
      ...(agent.thinkingLevel ? { thinkingLevel: agent.thinkingLevel } : {}),
    };
  }

  async reset(sessionId: string): Promise<void> {
    const conv = await this.ensureConversation(sessionId);
    await conv.reset(undefined, BACKGROUND_CONTEXT);
  }

  async configure(
    sessionId: string,
    opts: {
      model?: { provider: string; modelId: string };
      thinkingLevel?: string;
      instructions?: string;
    },
  ): Promise<void> {
    if (opts.model) {
      const resolved = this.resolveModels().getModel(opts.model.provider, opts.model.modelId);
      if (!resolved) {
        throw new Error(
          `Model not found in pi-durable runtime: ${opts.model.provider}/${opts.model.modelId}`,
        );
      }
    }
    const conv = await this.ensureConversation(sessionId);
    await conv.configure(
      {
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.thinkingLevel ? { thinkingLevel: opts.thinkingLevel as any } : {}),
        ...(opts.instructions !== undefined ? { instructions: opts.instructions } : {}),
      },
      BACKGROUND_CONTEXT,
    );
  }

  watchEvents(sessionId: string, listener: (event: DurableEvent) => void): () => void {
    let set = this.watchers.get(sessionId);
    if (!set) {
      set = new Set();
      this.watchers.set(sessionId, set);
    }
    set.add(listener);
    // Attach lazily if conversation is already opened.
    if (this.harness && !this.activeStreams.has(sessionId)) {
      void this.ensureConversation(sessionId);
    }
    return () => {
      this.watchers.get(sessionId)?.delete(listener);
    };
  }

  /** Expose raw Harness inspection for advanced crash-resume tests. */
  async inspect() {
    if (!this.harness) throw new Error("PiDurableRuntime is not open");
    return this.harness.inspect(BACKGROUND_CONTEXT);
  }

  async waitForIdle(): Promise<void> {
    if (!this.harness) return;
    await this.harness.waitForIdle(BACKGROUND_CONTEXT);
  }

  async getTranscriptTexts(
    sessionId: string,
  ): Promise<Array<{ role: "user" | "assistant"; text: string; stopReason?: string }>> {
    const conv = await this.ensureConversation(sessionId);
    const ctx = await conv.context(BACKGROUND_CONTEXT);
    const out: Array<{ role: "user" | "assistant"; text: string; stopReason?: string }> = [];
    for (const e of ctx.entries) {
      if (e.kind !== "pi.user" && e.kind !== "pi.assistant") continue;
      const msg = (e as any).model?.[0];
      if (!msg) continue;
      const role = e.kind === "pi.user" ? "user" : "assistant";
      if (role === "assistant" && msg.stopReason === "aborted") {
        // Interrupted partials recovered on restart are bookkeeping, not final replies.
        continue;
      }
      const text = extractTextFromMessage(msg);
      if (!text.trim()) continue;
      out.push({
        role,
        text,
        ...(role === "assistant" && msg.stopReason ? { stopReason: String(msg.stopReason) } : {}),
      });
    }
    return out;
  }

  private registerSignalWaiter(signalKey: string, taskId: number): void {
    let set = this.signalWaiters.get(signalKey);
    if (!set) {
      set = new Set();
      this.signalWaiters.set(signalKey, set);
    }
    set.add(taskId);
  }

  private removeSignalWaiter(signalKey: string | undefined, taskId: number): void {
    if (!signalKey) return;
    const set = this.signalWaiters.get(signalKey);
    if (!set) return;
    set.delete(taskId);
    if (set.size === 0) this.signalWaiters.delete(signalKey);
  }

  private async rehydrateSleepingWaiters(): Promise<void> {
    if (!this.harness) return;
    const inspection = await this.harness.inspect(BACKGROUND_CONTEXT);
    for (const t of inspection.tasks) {
      const record = t.record as any;
      const isSleeping =
        t.state.kind === "sleeping" ||
        record?.state?.status === "sleeping" ||
        typeof record?.memos?.["keel.waitSignalKey"] === "string";
      if (!isSleeping) continue;
      const sleepSignals: unknown = record?.state?.signals;
      if (Array.isArray(sleepSignals)) {
        for (const s of sleepSignals) {
          if (s && typeof s === "object" && typeof (s as any).key === "string") {
            this.registerSignalWaiter((s as any).key, Number(record.id));
          }
        }
      }
      const waitKey = record?.memos?.["keel.waitSignalKey"];
      if (typeof waitKey === "string") {
        this.registerSignalWaiter(waitKey, Number(record.id));
      }
    }
  }

  private async attachWatch(sessionId: string, conv: Conversation): Promise<void> {
    if (this.activeStreams.has(sessionId)) return;
    const watch = await conv.watch(BACKGROUND_CONTEXT);
    // Pre-mark existing final entries so re-attaching on resume doesn't replay old finals.
    for (const e of watch.value.entries) {
      if (e.kind === "pi.assistant") this.seenFinalIds.add(String(e.id));
    }
    const handleView = (view: ConversationView) => {
      const live = view.docs["pi.live"] as any;
      const busy = Boolean(live?.run);
      const prevBusy = this.wasBusy.get(sessionId) ?? false;
      if (busy && !prevBusy) {
        this.emitEvent(sessionId, { type: "run_start", sessionId });
      }
      this.wasBusy.set(sessionId, busy);

      // Streaming assistant partial deltas
      const partialMsg = live?.generation?.message;
      if (partialMsg) {
        const text = extractTextFromMessage(partialMsg);
        const key = `${sessionId}:partial`;
        const prev = this.lastAssistantText.get(key) ?? "";
        if (text.length > prev.length && text.startsWith(prev)) {
          let msgId = this.activeMessageIds.get(sessionId);
          if (!msgId) {
            msgId = `meta-${randomUUID().slice(0, 8)}`;
            this.activeMessageIds.set(sessionId, msgId);
          }
          this.emitEvent(sessionId, {
            type: "text_delta",
            sessionId,
            messageId: msgId,
            delta: text.slice(prev.length),
          });
          this.lastAssistantText.set(key, text);
        } else if (text.length < prev.length || (text.length > 0 && !text.startsWith(prev))) {
          this.lastAssistantText.set(key, text);
        }
      } else {
        this.lastAssistantText.delete(`${sessionId}:partial`);
      }

      // Tool slot events
      const slots: any[] = Array.isArray(live?.tools) ? live.tools : [];
      for (const slot of slots) {
        const callId = String(slot.callId);
        const startKey = `${sessionId}:${callId}:start`;
        if (
          (slot.status === "running" || slot.status === "sleeping") &&
          !this.seenToolStarts.has(startKey)
        ) {
          this.seenToolStarts.add(startKey);
          this.emitEvent(sessionId, {
            type: "tool_start",
            sessionId,
            callId,
            toolName: String(slot.name),
            args: {},
          });
        }
        const endKey = `${sessionId}:${callId}:end`;
        if (slot.status === "done" && !this.seenToolEnds.has(endKey)) {
          this.seenToolEnds.add(endKey);
          this.emitEvent(sessionId, {
            type: "tool_end",
            sessionId,
            callId,
            toolName: String(slot.name),
            isError: false,
          });
        }
      }

      // Finalized assistant entries (filter out aborted/error partials!)
      for (const entry of view.entries) {
        if (entry.kind !== "pi.assistant") continue;
        const entryId = String(entry.id);
        if (this.seenFinalIds.has(entryId)) continue;
        const msg = (entry as any).model?.[0];
        if (!msg) continue;
        this.seenFinalIds.add(entryId);
        const streamMsgId = this.activeMessageIds.get(sessionId);
        this.activeMessageIds.delete(sessionId);
        this.lastAssistantText.delete(`${sessionId}:partial`);
        if (msg.stopReason === "error") {
          this.emitEvent(sessionId, {
            type: "error",
            sessionId,
            message: String(msg.errorMessage ?? "generation error"),
          });
          continue;
        }
        if (msg.stopReason === "aborted") {
          continue;
        }
        const text = extractTextFromMessage(msg);
        if (text.trim()) {
          this.emitEvent(sessionId, {
            type: "message_final",
            sessionId,
            messageId: streamMsgId ?? `msg-${entryId}-${randomUUID().slice(0, 6)}`,
            text,
          });
        }
      }

      if (!busy && prevBusy) {
        this.activeMessageIds.delete(sessionId);
        this.lastAssistantText.delete(`${sessionId}:partial`);
        this.emitEvent(sessionId, { type: "run_end", sessionId });
      }
    };

    watch.start(async (call) => {
      if (call.kind === "value") {
        handleView(call.value);
      }
    });
    this.activeStreams.set(sessionId, () => watch.stop());
  }

  private emitEvent(sessionId: string, ev: DurableEvent): void {
    const listeners = this.watchers.get(sessionId);
    if (!listeners) return;
    for (const fn of listeners) {
      try {
        fn(ev);
      } catch {
        // Keep watch stream healthy.
      }
    }
  }
}

export function createPiDurableRuntime(opts: PiDurableRuntimeOptions): PiDurableRuntime {
  return new PiDurableRuntime(opts);
}
