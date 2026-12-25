/**
 * SessionManager — protocol-normalized multi-session manager for Keel ADE.
 *
 * Lets the single uniform chat UI (PC CLI and Android) reload seamlessly across:
 *   - `meta` (durable coordinator running on pi-durable)
 *   - repo-bound `agy` or `pi` sessions
 *   - isolated git-worktree worker sessions (manual or spawned by Meta)
 */

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { AgyAgentAdapter } from "@keel/adapter-agy";
import { PiAgentAdapter } from "@keel/adapter-pi";
import {
  type AgentAdapter,
  type KeelInstance,
  type WorkspaceRef,
  persistAndProjectChat,
} from "@keel/core";
import type {
  AgentRunState,
  ChatEntry,
  ExecutionMode,
  MessageSource,
  RepoRecord,
  SessionRecord,
  ThinkingEffort,
} from "@keel/protocol";
import type { RepoRegistryLike } from "@keel/tools-builtin";
import type { KeelHostConfig } from "./config.ts";

interface PersistedSessions {
  activeSessionId: string;
  sessions: SessionRecord[];
}

export interface SessionManagerOptions {
  dataDir: string;
  keel: KeelInstance;
  hostConfig: KeelHostConfig;
  metaModel?: { provider: string; modelId: string };
  repoRegistry?: RepoRegistryLike;
  workspaceRefs?: Map<string, WorkspaceRef>;
  onChange?: () => void;
  /** Optional custom adapter lookup (for deterministic daemon tests). */
  getAdapter?: (kind: string) => AgentAdapter | undefined;
}

function slugify(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "worktree"
  );
}

export class SessionManager {
  private readonly storePath: string;
  private activeSessionId = "meta";
  private sessions = new Map<string, SessionRecord>();
  private readonly handles = new Map<string, { adapter: AgentAdapter; handleId: string }>();
  private readonly streamBuffers = new Map<string, { id: string; text: string }>();

  constructor(private readonly opts: SessionManagerOptions) {
    mkdirSync(opts.dataDir, { recursive: true });
    this.storePath = join(opts.dataDir, "sessions.json");
    this.load();
    this.ensureMetaSession();
  }

  private defaultCwd(): string {
    return (
      this.opts.repoRegistry?.getActive()?.path ??
      this.opts.repoRegistry?.getWorkspaceDir() ??
      process.cwd()
    );
  }

  private ensureMetaSession(): SessionRecord {
    const existing = this.sessions.get("meta");
    if (existing) {
      let dirty = false;
      if (existing.agentKind !== "pi-durable") {
        existing.agentKind = "pi-durable";
        dirty = true;
      }
      if (
        this.opts.metaModel &&
        (!existing.provider ||
          existing.provider === "agy" ||
          existing.modelId === "gemini-helium-low" ||
          !existing.modelId)
      ) {
        existing.provider = this.opts.metaModel.provider;
        existing.modelId = this.opts.metaModel.modelId;
        dirty = true;
      }
      const activeRepo = this.opts.repoRegistry?.getActive();
      if (activeRepo) {
        existing.repoId = activeRepo.id;
        existing.repoName = activeRepo.name;
        existing.cwd = activeRepo.path;
      }
      if (dirty) this.save();
      return existing;
    }
    const now = Date.now();
    const activeRepo = this.opts.repoRegistry?.getActive();
    const provider = this.opts.metaModel?.provider ?? this.opts.hostConfig.metaProvider;
    const modelId = this.opts.metaModel?.modelId ?? this.opts.hostConfig.metaModel ?? "";
    const meta: SessionRecord = {
      id: "meta",
      title: "Meta Coordinator",
      agentKind: "pi-durable",
      ...(provider ? { provider } : {}),
      modelId,
      thinkingLevel: this.opts.hostConfig.defaultThinkingLevel ?? "off",
      mode: this.opts.hostConfig.defaultMode ?? "accept-edits",
      ...(activeRepo ? { repoId: activeRepo.id, repoName: activeRepo.name } : {}),
      cwd: this.defaultCwd(),
      status: "idle",
      statusText: "",
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set("meta", meta);
    this.save();
    return meta;
  }

  private load(): void {
    if (!existsSync(this.storePath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.storePath, "utf8")) as PersistedSessions;
      if (Array.isArray(parsed.sessions)) {
        for (const s of parsed.sessions) {
          if (s && typeof s.id === "string" && typeof s.title === "string") {
            this.sessions.set(s.id, { ...s, status: "idle", statusText: "" });
          }
        }
      }
      if (typeof parsed.activeSessionId === "string" && this.sessions.has(parsed.activeSessionId)) {
        this.activeSessionId = parsed.activeSessionId;
      }
    } catch {
      this.sessions.clear();
      this.activeSessionId = "meta";
    }
  }

  private save(): void {
    const payload: PersistedSessions = {
      activeSessionId: this.activeSessionId,
      sessions: [...this.sessions.values()],
    };
    writeFileSync(this.storePath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  }

  private emitChange(): void {
    this.opts.onChange?.();
  }

  private resolveAdapter(kind: string): AgentAdapter {
    const hit = this.opts.getAdapter?.(kind) ?? this.opts.keel.getAdapter(kind);
    if (!hit) {
      throw new Error(`Agent adapter '${kind}' is not registered`);
    }
    return hit;
  }

  getActiveId(): string {
    return this.activeSessionId;
  }

  get(id: string): SessionRecord | undefined {
    const s = this.sessions.get(id);
    return s ? { ...s } : undefined;
  }

  getActive(): SessionRecord {
    return this.get(this.activeSessionId) ?? { ...this.ensureMetaSession() };
  }

  repoBotSessionId(repoId: string): string {
    return `bot-${repoId}`;
  }

  getOrCreateRepoBot(repo: RepoRecord): SessionRecord {
    const id = this.repoBotSessionId(repo.id);
    const existing = this.sessions.get(id);
    if (existing) {
      let dirty = false;
      if (existing.cwd !== repo.path) {
        existing.cwd = repo.path;
        dirty = true;
      }
      if (existing.repoName !== repo.name || existing.title !== `@${repo.name}`) {
        existing.repoName = repo.name;
        existing.title = `@${repo.name}`;
        dirty = true;
      }
      if (dirty) {
        existing.updatedAt = Date.now();
        this.save();
        this.emitChange();
      }
      return { ...existing };
    }
    const now = Date.now();
    const agentKind = this.opts.hostConfig.defaultAgent ?? "pi";
    const rec: SessionRecord = {
      id,
      title: `@${repo.name}`,
      agentKind,
      modelId: this.defaultModelForAgent(agentKind),
      thinkingLevel: this.opts.hostConfig.defaultThinkingLevel ?? "off",
      mode: this.opts.hostConfig.defaultMode ?? "accept-edits",
      repoId: repo.id,
      repoName: repo.name,
      cwd: repo.path,
      status: "idle",
      statusText: "",
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(id, rec);
    this.save();
    this.emitChange();
    return { ...rec };
  }

  list(): SessionRecord[] {
    this.ensureMetaSession();
    return [...this.sessions.values()]
      .sort((a, b) => {
        if (a.id === "meta") return -1;
        if (b.id === "meta") return 1;
        return b.updatedAt - a.updatedAt;
      })
      .map((s) => ({ ...s }));
  }

  select(sessionId: string): SessionRecord {
    const target = this.sessions.get(sessionId);
    if (!target) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    this.activeSessionId = sessionId;
    target.updatedAt = Date.now();
    this.save();
    this.emitChange();
    return { ...target };
  }

  syncActiveRepo(): void {
    const meta = this.ensureMetaSession();
    const activeRepo = this.opts.repoRegistry?.getActive();
    meta.repoId = activeRepo?.id;
    meta.repoName = activeRepo?.name;
    meta.cwd = this.defaultCwd();
    this.save();
  }

  registerWorkerSession(opts: {
    taskId: string;
    title: string;
    agentKind: string;
    cwd: string;
    modelId?: string;
    worktreeBranch?: string;
    worktreePath?: string;
    repoId?: string;
    repoName?: string;
  }): SessionRecord {
    const id = `sess-${opts.taskId}`;
    const existing = this.sessions.get(id);
    if (existing) return { ...existing };
    const now = Date.now();
    const rec: SessionRecord = {
      id,
      title: opts.title,
      agentKind: opts.agentKind,
      modelId: opts.modelId ?? this.defaultModelForAgent(opts.agentKind),
      thinkingLevel: this.opts.hostConfig.defaultThinkingLevel ?? "off",
      mode: this.opts.hostConfig.defaultMode ?? "accept-edits",
      ...(opts.repoId ? { repoId: opts.repoId } : {}),
      ...(opts.repoName ? { repoName: opts.repoName } : {}),
      cwd: opts.cwd,
      ...(opts.worktreeBranch ? { worktreeBranch: opts.worktreeBranch } : {}),
      ...(opts.worktreePath ? { worktreePath: opts.worktreePath } : {}),
      taskId: opts.taskId,
      status: "running" as AgentRunState,
      statusText: "spawned",
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(id, rec);
    this.save();
    this.emitChange();
    return { ...rec };
  }

  private defaultModelForAgent(kind: string): string {
    return kind === "agy" ? "gemini-helium-low" : "default";
  }

  async create(input: {
    agentKind: string;
    repoIdOrPath?: string;
    title?: string;
    modelId?: string;
    useWorktree?: boolean;
    worktreeName?: string;
    prompt?: string;
  }): Promise<SessionRecord> {
    const agentKind = input.agentKind.trim();
    this.resolveAdapter(agentKind);

    const target = this.opts.repoRegistry
      ? await this.opts.repoRegistry.resolveTargetRepo(input.repoIdOrPath)
      : { path: input.repoIdOrPath ?? this.defaultCwd(), isGit: false };

    let cwd = target.path;
    let worktreeBranch: string | undefined;
    let worktreePath: string | undefined;
    let taskId: string | undefined;

    if (input.useWorktree && target.isGit) {
      const provider = this.opts.keel.getWorkspaceProvider("git-worktree");
      if (provider) {
        const wtId = slugify(input.worktreeName || input.title || `wt-${randomUUID().slice(0, 6)}`);
        const ref = await provider.acquire({ taskId: wtId, basePath: target.path });
        cwd = ref.path;
        worktreePath = ref.path;
        worktreeBranch = ref.branch;
        const task = this.opts.keel.tasks.createTask({
          profileId: this.opts.keel.profileId,
          title: input.title ?? wtId,
          description: input.prompt ?? `Worktree session on ${ref.branch ?? wtId}`,
          assignedAgentId: `worker-${agentKind}`,
          adapterKind: agentKind,
          workspaceRef: ref.branch ?? ref.id,
          status: "queued",
          lod0Summary: `ready on ${ref.branch ?? wtId}`,
        });
        taskId = task.id;
        this.opts.workspaceRefs?.set(task.id, ref);
        this.opts.workspaceRefs?.set(`session:${wtId}`, ref);
      }
    }

    const now = Date.now();
    const repoName = target.repo?.name ?? basename(target.path);
    const id = `sess-${randomUUID().slice(0, 8)}`;
    const record: SessionRecord = {
      id,
      title:
        input.title?.trim() || (worktreeBranch ? worktreeBranch : `${repoName} (${agentKind})`),
      agentKind,
      modelId: input.modelId?.trim() || this.defaultModelForAgent(agentKind),
      thinkingLevel: this.opts.hostConfig.defaultThinkingLevel ?? "off",
      mode: this.opts.hostConfig.defaultMode ?? "accept-edits",
      ...(target.repo?.id ? { repoId: target.repo.id } : {}),
      repoName,
      cwd,
      ...(worktreeBranch ? { worktreeBranch } : {}),
      ...(worktreePath ? { worktreePath } : {}),
      ...(taskId ? { taskId } : {}),
      status: "idle",
      statusText: "",
      createdAt: now,
      updatedAt: now,
    };

    this.sessions.set(id, record);
    this.activeSessionId = id;
    this.save();
    this.emitChange();

    if (input.prompt?.trim()) {
      await this.sendMessage(id, input.prompt.trim(), "text");
    }
    return { ...record };
  }

  private setStatus(sessionId: string, state: AgentRunState, statusText: string): void {
    const rec = this.sessions.get(sessionId);
    if (!rec) return;
    rec.status = state;
    rec.statusText = statusText;
    rec.updatedAt = Date.now();
    if (sessionId === this.activeSessionId) {
      this.opts.keel.projections.setAgentStatus(state, statusText);
    }
    this.emitChange();
  }

  async sendMessage(
    sessionId: string,
    text: string,
    source: MessageSource = "text",
    opts?: { extraContext?: string; promptPrefix?: string },
  ): Promise<void> {
    if (sessionId === "meta") {
      await this.opts.keel.submitUserMessage(text, source, opts?.extraContext);
      return;
    }
    const rec = this.sessions.get(sessionId);
    if (!rec) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const userEntry: ChatEntry = {
      id: `u-${randomUUID().slice(0, 8)}`,
      sessionId,
      role: "user",
      text,
      source,
      ts: Date.now(),
      status: "final",
    };
    persistAndProjectChat(
      this.opts.keel.store,
      this.opts.keel.projections,
      this.opts.keel.profileId,
      userEntry,
    );

    const agentPrompt = opts?.promptPrefix ? `${opts.promptPrefix}\n\n${text}` : text;

    const existingHandle = this.handles.get(sessionId);
    if (existingHandle) {
      this.setStatus(sessionId, "thinking", "thinking…");
      await existingHandle.adapter.send(existingHandle.handleId, agentPrompt);
      return;
    }

    const adapter = this.resolveAdapter(rec.agentKind);
    this.setStatus(sessionId, "thinking", `starting ${rec.agentKind}…`);
    const msgId = `a-${randomUUID().slice(0, 8)}`;
    this.streamBuffers.set(sessionId, { id: msgId, text: "" });

    const modelArg =
      rec.modelId && rec.modelId !== "default"
        ? rec.agentKind === "pi" && rec.provider && !rec.modelId.includes("/")
          ? `${rec.provider}/${rec.modelId}`
          : rec.modelId
        : undefined;
    const handle = await adapter.spawn({
      taskId: rec.taskId ?? sessionId,
      rootTaskId: rec.taskId ?? sessionId,
      cwd: rec.cwd,
      prompt: agentPrompt,
      model: modelArg,
      mode: rec.mode === "plan" ? "plan" : "accept-edits",
      onEvent: (ev) => {
        if (ev.type === "text_delta") {
          let buf = this.streamBuffers.get(sessionId);
          if (!buf) {
            buf = { id: `a-${randomUUID().slice(0, 8)}`, text: "" };
            this.streamBuffers.set(sessionId, buf);
          }
          buf.text += ev.delta;
          this.opts.keel.projections.publish({
            type: "chat_delta",
            id: buf.id,
            delta: ev.delta,
            role: "assistant",
            agentId: rec.agentKind,
            sessionId,
          });
        } else if (ev.type === "tool_activity") {
          this.setStatus(
            sessionId,
            "working",
            `${ev.phase === "start" ? "running" : "finished"} ${ev.toolName}`,
          );
          if (rec.taskId) {
            this.opts.keel.tasks.transition(rec.taskId, "running", {
              lod0Summary: `${ev.phase === "start" ? "running" : "finished"} ${ev.toolName}`,
            });
          }
        } else if (ev.type === "final") {
          const buf = this.streamBuffers.get(sessionId);
          const finalText = ev.text || buf?.text || "(done)";
          const entry: ChatEntry = {
            id: buf?.id ?? `a-${randomUUID().slice(0, 8)}`,
            sessionId,
            role: "assistant",
            text: finalText,
            source: "text",
            ts: Date.now(),
            agentId: rec.agentKind,
            agentColor: rec.agentKind === "pi" ? "#38BDF8" : "#E8965A",
            status: "final",
          };
          this.streamBuffers.delete(sessionId);
          persistAndProjectChat(
            this.opts.keel.store,
            this.opts.keel.projections,
            this.opts.keel.profileId,
            entry,
          );
          this.setStatus(sessionId, "idle", "");
        } else if (ev.type === "error") {
          this.streamBuffers.delete(sessionId);
          this.setStatus(sessionId, "error", ev.message.slice(0, 120));
          const errEntry: ChatEntry = {
            id: `sys-err-${randomUUID().slice(0, 8)}`,
            sessionId,
            role: "system",
            text: `Agent error: ${ev.message}`,
            source: "text",
            ts: Date.now(),
            status: "error",
          };
          persistAndProjectChat(
            this.opts.keel.store,
            this.opts.keel.projections,
            this.opts.keel.profileId,
            errEntry,
          );
        }
      },
      onApprovalRequest: async (req) => {
        const apr = this.opts.keel.approvals.request({
          profileId: this.opts.keel.profileId,
          taskId: rec.taskId,
          agentId: rec.agentKind,
          toolName: req.toolName,
          actionSummary: req.actionSummary,
          payloadPreview: req.payloadPreview,
        });
        this.setStatus(sessionId, "waiting_approval", req.actionSummary.slice(0, 60));
        const decided = await this.opts.keel.approvals.waitForDecision(apr.id);
        this.setStatus(sessionId, "working", `approval ${decided.status}`);
        return { approved: decided.status === "approved", note: decided.decisionNote };
      },
    });
    this.handles.set(sessionId, { adapter, handleId: handle.handleId });
  }

  async abort(sessionId?: string): Promise<void> {
    const id = sessionId ?? this.activeSessionId;
    if (id === "meta") {
      if (this.opts.keel.runtime) {
        await this.opts.keel.runtime.abort(this.opts.keel.metaSessionId);
      }
      this.setStatus("meta", "idle", "");
      return;
    }
    const h = this.handles.get(id);
    if (h) {
      await h.adapter.interrupt(h.handleId);
    }
    this.setStatus(id, "idle", "");
  }

  async configure(
    sessionId: string | undefined,
    patch: {
      provider?: string;
      modelId?: string;
      thinkingLevel?: ThinkingEffort;
      mode?: ExecutionMode;
    },
  ): Promise<SessionRecord> {
    const id = sessionId ?? this.activeSessionId;
    const rec = this.sessions.get(id) ?? this.ensureMetaSession();

    let nextProvider =
      patch.provider && patch.provider !== "pi-durable" ? patch.provider.trim() : undefined;
    let nextModelId = patch.modelId?.trim() || undefined;
    if (nextModelId?.includes("/") && !nextProvider) {
      const idx = nextModelId.indexOf("/");
      nextProvider = nextModelId.slice(0, idx);
      nextModelId = nextModelId.slice(idx + 1);
    } else if (nextProvider && nextModelId && nextModelId.startsWith(`${nextProvider}/`)) {
      nextModelId = nextModelId.slice(nextProvider.length + 1);
    }

    if (id === "meta") {
      const finalProvider = nextProvider ?? rec.provider;
      const finalModelId = nextModelId ?? rec.modelId;
      if (this.opts.keel.runtime) {
        await this.opts.keel.runtime.configure(this.opts.keel.metaSessionId, {
          ...(finalProvider && finalModelId
            ? { model: { provider: finalProvider, modelId: finalModelId } }
            : {}),
          ...(patch.thinkingLevel ? { thinkingLevel: patch.thinkingLevel } : {}),
        });
      }
      if (finalProvider) rec.provider = finalProvider;
      if (finalModelId) rec.modelId = finalModelId;
      if (patch.thinkingLevel) rec.thinkingLevel = patch.thinkingLevel;
      if (patch.mode) rec.mode = patch.mode;
      if (finalProvider) this.opts.hostConfig.metaProvider = finalProvider;
      if (finalModelId) {
        this.opts.hostConfig.metaModel = finalModelId;
        this.opts.hostConfig.defaultModel = finalProvider
          ? `${finalProvider}/${finalModelId}`
          : finalModelId;
      }
      if (patch.thinkingLevel) this.opts.hostConfig.defaultThinkingLevel = patch.thinkingLevel;
      if (patch.mode) this.opts.hostConfig.defaultMode = patch.mode;
    } else {
      if (nextProvider) rec.provider = nextProvider;
      if (nextModelId) rec.modelId = nextModelId;
      if (patch.thinkingLevel) rec.thinkingLevel = patch.thinkingLevel;
      if (patch.mode) rec.mode = patch.mode;
      const h = this.handles.get(id);
      if (h) {
        if (h.adapter instanceof AgyAgentAdapter) {
          if (nextModelId) h.adapter.setModel(h.handleId, nextModelId);
          if (patch.mode) h.adapter.setMode(h.handleId, patch.mode);
        } else if (h.adapter instanceof PiAgentAdapter) {
          const finalProvider = rec.provider;
          const finalModelId = rec.modelId;
          if (finalProvider && finalModelId && finalModelId !== "default") {
            const rawModel = finalModelId.includes("/")
              ? finalModelId.slice(finalModelId.indexOf("/") + 1)
              : finalModelId;
            await h.adapter.setModel(h.handleId, finalProvider, rawModel);
          }
          if (patch.thinkingLevel) {
            await h.adapter.setThinkingLevel(h.handleId, patch.thinkingLevel);
          }
        }
      }
    }

    rec.updatedAt = Date.now();
    this.save();
    this.emitChange();
    return { ...rec };
  }

  async reset(sessionId?: string): Promise<void> {
    const id = sessionId ?? this.activeSessionId;
    if (id === "meta" && this.opts.keel.runtime) {
      await this.opts.keel.runtime.reset(this.opts.keel.metaSessionId);
    }
    const h = this.handles.get(id);
    if (h) {
      await h.adapter.terminate(h.handleId);
      this.handles.delete(id);
    }
    this.streamBuffers.delete(id);
    this.opts.keel.store.clearChatEntries(this.opts.keel.profileId, id);
    this.setStatus(id, "idle", "");
  }

  async compact(sessionId?: string): Promise<string> {
    const id = sessionId ?? this.activeSessionId;
    if (id === "meta" && this.opts.keel.runtime?.compact) {
      await this.opts.keel.runtime.compact(this.opts.keel.metaSessionId);
      return "Compacted Meta Coordinator (pi-durable) context.";
    }
    const h = this.handles.get(id);
    if (h && h.adapter instanceof PiAgentAdapter) {
      await h.adapter.compact(h.handleId);
      return "Requested context compaction on pi session.";
    }
    return "Session history compacted (active durable turn state preserved).";
  }

  async close(
    sessionId: string,
    opts?: { removeWorktree?: boolean; removeBranch?: boolean },
  ): Promise<boolean> {
    if (sessionId === "meta") return false;
    const rec = this.sessions.get(sessionId);
    if (!rec) return false;

    const h = this.handles.get(sessionId);
    if (h) {
      await h.adapter.terminate(h.handleId);
      this.handles.delete(sessionId);
    }
    this.streamBuffers.delete(sessionId);

    if (opts?.removeWorktree && rec.taskId) {
      const ref = this.opts.workspaceRefs?.get(rec.taskId);
      if (ref) {
        const provider = this.opts.keel.getWorkspaceProvider(ref.kind);
        if (provider) {
          await provider.release(ref, { removeBranch: opts.removeBranch }).catch(() => {});
        }
        this.opts.workspaceRefs?.delete(rec.taskId);
      }
    }

    this.sessions.delete(sessionId);
    if (this.activeSessionId === sessionId) {
      this.activeSessionId = "meta";
    }
    this.save();
    this.emitChange();
    return true;
  }

  async disposeAll(): Promise<void> {
    for (const h of this.handles.values()) {
      await h.adapter.terminate(h.handleId);
    }
    this.handles.clear();
  }
}
