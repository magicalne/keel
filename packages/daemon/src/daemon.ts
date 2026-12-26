/**
 * KeelDaemon — LAN-only HTTP + WebSocket + Webhook host around KeelInstance.
 *
 * Security posture (v1):
 *   - Default bind: 127.0.0.1 (explicit `--host 0.0.0.0` for LAN).
 *   - Constant-time bearer pairing token for WS /ws, WS /voice, GET /api/pair (non-loopback).
 *   - POST /hooks/:source verifies HMAC signature and persists to SQLite BEFORE returning 200.
 */

import { randomUUID } from "node:crypto";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type KeelInstance, type WorkspaceRef, persistAndProjectChat } from "@keel/core";
import {
  type AgentRuntimeInfo,
  type ChatEntry,
  type ExecutionMode,
  type ModelInfo,
  type PairInfo,
  type RepoRecord,
  type ServerProjectionEvent,
  type StateSnapshot,
  type ThinkingEffort,
  parseClientCommand,
} from "@keel/protocol";
import type { RepoRegistryLike } from "@keel/tools-builtin";
import { completeDirectoryPath } from "@keel/workspace-worktree";
import { WebSocket, WebSocketServer } from "ws";
import {
  type KeelHostConfig,
  buildPairInfo,
  saveHostConfig,
  tokensMatch,
  writePairFile,
} from "./config.ts";
import { getStructuredDiff, shipChanges } from "./git-ops.ts";
import {
  type VoiceRepoClassifier,
  formatResolvedTargetsContext,
  parseTextRepoMentions,
  resolveClarificationReply,
  routeVoiceTranscript,
  sortReposForVoiceSlots,
} from "./repo-router.ts";
import type { SessionManager } from "./session-manager.ts";

export interface VoiceUpstreamConfig {
  url: () => string | undefined;
  ready: () => boolean;
}

export interface KeelDaemonOptions {
  keel: KeelInstance;
  token: string;
  machine: string;
  version?: string;
  workspaceRefs?: Map<string, WorkspaceRef>;
  repoRegistry?: RepoRegistryLike;
  sessionManager?: SessionManager;
  hostConfig?: KeelHostConfig;
  modelCatalog?: { agents: AgentRuntimeInfo[]; models: ModelInfo[] };
  voice?: VoiceUpstreamConfig;
  voiceRepoClassifier?: VoiceRepoClassifier;
  onVoiceConfig?: (cfg: { ttsProvider?: string; muted?: boolean }) => void;
  writePairJson?: boolean;
  dataDir?: string;
  /** Optional custom handler for `chat` (e.g. scripted daemon tests/E2E). */
  onChat?: (text: string, source: "text" | "voice", targetTaskId?: string) => Promise<void>;
}

interface AuthedSocket extends WebSocket {
  authed?: boolean;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readRawBody(req: IncomingMessage, maxBytes = 10 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function isLoopback(addr: string | undefined): boolean {
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

function isLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const normalized = hostHeader.trim().toLowerCase();
  if (normalized === "localhost" || normalized === "127.0.0.1" || normalized === "[::1]") {
    return true;
  }
  return /^(localhost|127\.0\.0\.1|\[::1\]):\d{1,5}$/.test(normalized);
}

function parsePathname(rawUrl: string | undefined): string | null {
  try {
    return new URL(rawUrl ?? "/", "http://local").pathname;
  } catch {
    return null;
  }
}

export class KeelDaemon {
  private server?: Server;
  private controlWss?: WebSocketServer;
  private voiceWss?: WebSocketServer;
  private unsubProjections?: () => void;
  private readonly clients = new Set<AuthedSocket>();
  private readonly voiceUpstreams = new Set<WebSocket>();
  private pairInfo?: PairInfo;
  private boundHost = "127.0.0.1";
  private boundPort = 0;
  private voiceTarget = "meta";
  private pendingVoiceClarification?: {
    originalTranscript: string;
    candidates: RepoRecord[];
    ts: number;
  };

  constructor(private readonly opts: KeelDaemonOptions) {}

  getPairInfo(): PairInfo | undefined {
    return this.pairInfo;
  }

  address(): { host: string; port: number } {
    return { host: this.boundHost, port: this.boundPort };
  }

  async listen(port = 8790, host = "127.0.0.1"): Promise<PairInfo> {
    this.unsubProjections = this.opts.keel.subscribeProjections((ev) => this.broadcast(ev));

    const server = createServer((req, res) => {
      void this.handleHttp(req, res).catch((err) => {
        if (!res.headersSent) {
          sendJson(res, 500, { ok: false, error: String((err as Error)?.message ?? err) });
        }
      });
    });

    const controlWss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
    const voiceWss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

    server.on("upgrade", (req, socket, head) => {
      const path = parsePathname(req.url);
      if (path === "/ws") {
        controlWss.handleUpgrade(req, socket, head, (ws) => this.handleControlSocket(ws));
      } else if (path === "/voice") {
        voiceWss.handleUpgrade(req, socket, head, (ws) => this.handleVoiceProxy(ws));
      } else {
        socket.destroy();
      }
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => resolve());
    });

    const addr = server.address() as AddressInfo;
    this.boundHost = host;
    this.boundPort = addr.port;
    this.server = server;
    this.controlWss = controlWss;
    this.voiceWss = voiceWss;

    this.pairInfo = buildPairInfo({
      machine: this.opts.machine,
      host,
      port: addr.port,
      token: this.opts.token,
      profileId: this.opts.keel.profileId,
    });
    if (this.opts.writePairJson !== false) {
      writePairFile(this.pairInfo, this.opts.dataDir);
    }
    return this.pairInfo;
  }

  async close(): Promise<void> {
    this.unsubProjections?.();
    for (const ws of this.clients) {
      ws.close();
    }
    this.clients.clear();
    for (const upstream of this.voiceUpstreams) {
      upstream.close();
    }
    this.voiceUpstreams.clear();
    this.controlWss?.close();
    this.voiceWss?.close();
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = undefined;
    }
  }

  buildSnapshot(): StateSnapshot {
    const snap = this.opts.keel.projections.buildSnapshot(this.opts.keel.profileId);
    const activeSessionId = this.opts.sessionManager?.getActiveId() ?? "meta";
    const metaSession = this.opts.sessionManager?.get("meta");
    const chatPage = this.opts.sessionManager
      ? this.opts.keel.store.listChatEntries(this.opts.keel.profileId, {
          sessionId: activeSessionId,
          limit: 80,
        })
      : { entries: snap.chat, hasMore: snap.hasMoreChat };
    return {
      ...snap,
      chat: chatPage.entries,
      hasMoreChat: chatPage.hasMore,
      ...(this.opts.repoRegistry
        ? {
            workspaceDir: this.opts.repoRegistry.getWorkspaceDir(),
            repos: this.opts.repoRegistry.list(),
          }
        : {}),
      voiceReady: this.opts.voice?.ready() ?? false,
      voiceTarget: this.voiceTarget,
      ...(this.opts.sessionManager?.getLastReturnedNote()
        ? { lastReturnedNote: this.opts.sessionManager.getLastReturnedNote() }
        : {}),
      activeSessionId,
      ...(this.opts.sessionManager ? { sessions: this.opts.sessionManager.list() } : {}),
      ...(this.opts.modelCatalog
        ? { models: this.opts.modelCatalog.models, agents: this.opts.modelCatalog.agents }
        : {}),
      defaultAgent: this.opts.hostConfig?.defaultAgent ?? "pi",
      defaultModel: metaSession?.modelId
        ? metaSession.provider
          ? `${metaSession.provider}/${metaSession.modelId}`
          : metaSession.modelId
        : (this.opts.hostConfig?.metaModel ?? this.opts.hostConfig?.defaultModel ?? ""),
      defaultThinkingLevel: this.opts.hostConfig?.defaultThinkingLevel ?? "off",
      defaultMode: this.opts.hostConfig?.defaultMode ?? "accept-edits",
      ttsMuted: this.opts.hostConfig?.ttsMuted ?? false,
      ttsProvider: this.opts.hostConfig?.ttsProvider ?? "auto",
    };
  }

  broadcastSnapshot(): void {
    this.broadcast({ type: "state_snapshot", snapshot: this.buildSnapshot() });
  }

  private speakDirect(text: string, id = `ack-${randomUUID().slice(0, 8)}`): void {
    if (!text.trim() || this.opts.hostConfig?.ttsMuted || this.voiceUpstreams.size === 0) return;
    const speakPayload = JSON.stringify({ type: "__speak__", id, text });
    for (const upstream of this.voiceUpstreams) {
      if (upstream.readyState === WebSocket.OPEN) {
        upstream.send(speakPayload);
      }
    }
  }

  broadcast(event: ServerProjectionEvent): void {
    const line = JSON.stringify(event);
    for (const ws of this.clients) {
      if (ws.authed && ws.readyState === WebSocket.OPEN) {
        ws.send(line);
      }
    }
    if (event.type === "chat_final" && event.entry.role === "assistant") {
      if (event.entry.sessionId === "meta") {
        this.opts.sessionManager?.recordSessionActivity("meta", {
          preview: event.entry.text,
          unreadDelta: 1,
        });
      }
      this.speakDirect(event.entry.text, event.entry.id);
    }
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const path = parsePathname(req.url);
    if (!path) {
      sendJson(res, 400, { ok: false, error: "invalid request URL" });
      return;
    }

    if (method === "GET" && path === "/api/health") {
      const activeTasks = this.opts.keel.tasks.list({
        profileId: this.opts.keel.profileId,
        activeOnly: true,
      }).length;
      const pendingApprovals = this.opts.keel.approvals.listPending(
        this.opts.keel.profileId,
      ).length;
      sendJson(res, 200, {
        ok: true,
        profileId: this.opts.keel.profileId,
        machine: this.opts.machine,
        version: this.opts.version ?? "0.7.0",
        activeTasks,
        pendingApprovals,
        voiceReady: this.opts.voice?.ready() ?? false,
      });
      return;
    }

    if (method === "GET" && path === "/api/pair") {
      const auth = req.headers.authorization?.replace(/^Bearer\s+/i, "");
      const localCaller =
        isLoopback(req.socket.remoteAddress) && isLoopbackHostHeader(req.headers.host);
      if (!localCaller && !tokensMatch(auth, this.opts.token)) {
        sendJson(res, 401, { ok: false, error: "unauthorized" });
        return;
      }
      sendJson(res, 200, { ok: true, pair: this.pairInfo });
      return;
    }

    if (method === "GET" && path === "/api/fs/complete") {
      const auth = req.headers.authorization?.replace(/^Bearer\s+/i, "");
      const localCaller =
        isLoopback(req.socket.remoteAddress) && isLoopbackHostHeader(req.headers.host);
      if (!localCaller && !tokensMatch(auth, this.opts.token)) {
        sendJson(res, 401, { ok: false, error: "unauthorized" });
        return;
      }
      const prefix = new URL(req.url ?? "/", "http://local").searchParams.get("prefix") ?? "";
      const baseDir = this.opts.repoRegistry?.getWorkspaceDir() ?? process.cwd();
      sendJson(res, 200, {
        ok: true,
        entries: completeDirectoryPath(prefix, baseDir),
      });
      return;
    }

    if (method === "POST" && path.startsWith("/hooks/")) {
      const source = path.slice("/hooks/".length).trim();
      if (!this.opts.keel.kernel.hasSource(source)) {
        sendJson(res, 404, { accepted: false, error: `unknown event source '${source}'` });
        return;
      }
      const rawBody = await readRawBody(req);
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        headers[k] = Array.isArray(v) ? v[0] : v;
      }
      // Persist synchronously BEFORE returning 200.
      const result = this.opts.keel.ingestWebhook(source, headers, rawBody);
      sendJson(res, result.statusCode, {
        accepted: result.accepted,
        ...(result.duplicate !== undefined ? { duplicate: result.duplicate } : {}),
        ...(result.eventId ? { eventId: result.eventId } : {}),
        ...(result.error ? { error: result.error } : {}),
      });
      return;
    }

    if (method === "POST" && path === "/api/voice") {
      const auth = req.headers.authorization?.replace(/^Bearer\s+/i, "");
      if (!tokensMatch(auth, this.opts.token)) {
        sendJson(res, 401, { ok: false, error: "unauthorized" });
        return;
      }
      const upstream = this.opts.voice?.url();
      if (!upstream) {
        sendJson(res, 503, { ok: false, error: "voice sidecar not running" });
        return;
      }
      const MAX_VOICE_BYTES = 10 * 1024 * 1024;
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      for await (const c of req) {
        const buf = c as Buffer;
        totalBytes += buf.length;
        if (totalBytes > MAX_VOICE_BYTES) {
          sendJson(res, 413, { ok: false, error: "audio payload too large" });
          return;
        }
        chunks.push(buf);
      }
      const resp = await fetch(`${upstream}/transcribe`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.opts.token}`,
          "content-type": String(req.headers["content-type"] ?? "audio/wav"),
        },
        body: Buffer.concat(chunks),
      });
      const text = await resp.text();
      res.writeHead(resp.status, { "content-type": "application/json" });
      res.end(text);
      return;
    }

    sendJson(res, 404, { ok: false, error: "not found" });
  }

  private handleControlSocket(ws: AuthedSocket): void {
    this.clients.add(ws);
    ws.on("close", () => this.clients.delete(ws));
    ws.on("message", (data: Buffer) => {
      let raw: unknown;
      try {
        raw = JSON.parse(data.toString("utf8"));
      } catch {
        this.sendEvent(ws, { type: "error", code: "INVALID_JSON", message: "invalid JSON frame" });
        return;
      }
      const parsed = parseClientCommand(raw);
      if (!parsed.ok) {
        this.sendEvent(ws, { type: "error", code: "BAD_COMMAND", message: parsed.error });
        return;
      }
      const cmd = parsed.value;
      if (cmd.type === "hello") {
        if (!tokensMatch(cmd.token, this.opts.token)) {
          this.sendEvent(ws, { type: "hello_fail", error: "invalid pairing token" });
          ws.close(4001, "unauthorized");
          return;
        }
        ws.authed = true;
        this.sendEvent(ws, {
          type: "hello_ok",
          profileId: this.opts.keel.profileId,
          machine: this.opts.machine,
          version: this.opts.version ?? "0.7.0",
          voiceReady: this.opts.voice?.ready() ?? false,
          snapshot: this.buildSnapshot(),
        });
        return;
      }

      if (!ws.authed) {
        this.sendEvent(ws, { type: "error", code: "UNAUTHORIZED", message: "send hello first" });
        return;
      }

      void this.dispatchCommand(ws, cmd).catch((err) => {
        this.sendEvent(ws, {
          type: "error",
          code: "COMMAND_FAILED",
          message: String((err as Error)?.message ?? err),
        });
      });
    });
  }

  private async dispatchCommand(
    ws: AuthedSocket,
    cmd: Extract<ReturnType<typeof parseClientCommand>, { ok: true }>["value"],
  ): Promise<void> {
    switch (cmd.type) {
      case "chat":
        if (this.opts.onChat) {
          await this.opts.onChat(cmd.text, cmd.source, cmd.targetTaskId);
        } else if (this.opts.sessionManager && this.opts.repoRegistry) {
          await this.dispatchRoutedChat(cmd.text, cmd.source, cmd.sessionId);
        } else if (this.opts.sessionManager) {
          await this.opts.sessionManager.sendMessage(
            cmd.sessionId ?? this.opts.sessionManager.getActiveId(),
            cmd.text,
            cmd.source,
          );
        } else {
          await this.opts.keel.submitUserMessage(cmd.text, cmd.source);
        }
        break;
      case "abort":
        if (this.opts.sessionManager) {
          await this.opts.sessionManager.abort(cmd.sessionId);
        } else if (this.opts.keel.runtime) {
          await this.opts.keel.runtime.abort(this.opts.keel.metaSessionId);
        }
        break;
      case "task_inspect": {
        const proj = this.opts.keel.buildTaskProjection(cmd.taskId, cmd.lod);
        if (!proj) {
          this.sendEvent(ws, {
            type: "error",
            code: "NOT_FOUND",
            message: `task not found: ${cmd.taskId}`,
          });
          return;
        }
        if (cmd.lod >= 1 && this.opts.workspaceRefs?.has(cmd.taskId)) {
          const ref = this.opts.workspaceRefs.get(cmd.taskId)!;
          const provider = this.opts.keel.getWorkspaceProvider(ref.kind);
          if (provider?.diff) {
            try {
              const d = await provider.diff(ref);
              proj.diffSummary = d.summary;
              if (cmd.lod === 2) proj.diffPatch = d.patch;
            } catch {
              // ignore diff failure if worktree already removed
            }
          }
        }
        this.sendEvent(ws, { type: "task_detail", projection: proj });
        break;
      }
      case "task_cancel":
        await this.opts.keel.tasks.cancelTree(cmd.taskId, cmd.reason ?? "cancelled by client");
        break;
      case "agent_message":
        this.opts.keel.board.sendDirectMessage({
          profileId: this.opts.keel.profileId,
          rootTaskId: cmd.rootTaskId,
          fromId: "human",
          fromKind: "human",
          toId: cmd.toId,
          text: cmd.text,
        });
        break;
      case "approval_decide":
        await this.opts.keel.decideApproval(cmd.approvalId, cmd.decision, "human", cmd.note);
        break;
      case "board_post":
        this.opts.keel.postBoard({
          rootTaskId: cmd.rootTaskId,
          taskId: cmd.taskId,
          kind: cmd.kind,
          text: cmd.text,
          mentions: cmd.mentions,
        });
        break;
      case "history_page": {
        const page = this.opts.keel.store.listChatEntries(this.opts.keel.profileId, {
          sessionId: this.opts.sessionManager?.getActiveId(),
          before: cmd.before,
          limit: cmd.limit,
        });
        this.sendEvent(ws, { type: "history_page", entries: page.entries, hasMore: page.hasMore });
        break;
      }
      case "model_set": {
        const targetSessionId = cmd.sessionId ?? this.opts.sessionManager?.getActiveId() ?? "meta";
        const thinkingLevel = cmd.thinkingLevel as ThinkingEffort | undefined;
        const mode = cmd.mode as ExecutionMode | undefined;
        if (this.opts.sessionManager) {
          await this.opts.sessionManager.configure(targetSessionId, {
            provider: cmd.provider,
            modelId: cmd.modelId,
            thinkingLevel,
            mode,
          });
        } else if (this.opts.keel.runtime) {
          await this.opts.keel.runtime.configure(this.opts.keel.metaSessionId, {
            model: { provider: cmd.provider, modelId: cmd.modelId },
            thinkingLevel: cmd.thinkingLevel,
          });
        }
        if (this.opts.hostConfig && this.opts.dataDir) {
          saveHostConfig(this.opts.hostConfig, this.opts.dataDir);
        }
        this.broadcastSnapshot();
        break;
      }
      case "agent_set_default": {
        if (this.opts.hostConfig) {
          this.opts.hostConfig.defaultAgent = cmd.agentKind;
          if (this.opts.dataDir) saveHostConfig(this.opts.hostConfig, this.opts.dataDir);
        }
        this.broadcastSnapshot();
        this.sendEvent(ws, {
          type: "notification",
          level: "info",
          title: "Default agent updated",
          body: cmd.agentKind,
        });
        break;
      }
      case "session_create": {
        if (!this.opts.sessionManager) {
          this.sendEvent(ws, {
            type: "error",
            code: "SESSION_ERROR",
            message: "session manager not available",
          });
          return;
        }
        try {
          const rec = await this.opts.sessionManager.create(cmd);
          this.broadcastSnapshot();
          this.sendEvent(ws, {
            type: "notification",
            level: "info",
            title: "Session started",
            body: `${rec.title} (${rec.agentKind})`,
          });
        } catch (err) {
          this.sendEvent(ws, {
            type: "error",
            code: "SESSION_ERROR",
            message: (err as Error).message,
          });
        }
        break;
      }
      case "session_select": {
        if (!this.opts.sessionManager) {
          this.sendEvent(ws, {
            type: "error",
            code: "SESSION_ERROR",
            message: "session manager not available",
          });
          return;
        }
        try {
          this.opts.sessionManager.select(cmd.sessionId);
          this.broadcastSnapshot();
        } catch (err) {
          this.sendEvent(ws, {
            type: "error",
            code: "SESSION_ERROR",
            message: (err as Error).message,
          });
        }
        break;
      }
      case "session_close": {
        if (!this.opts.sessionManager) return;
        const closed = await this.opts.sessionManager.close(cmd.sessionId, {
          removeWorktree: cmd.removeWorktree,
          removeBranch: cmd.removeBranch,
        });
        if (!closed) {
          this.sendEvent(ws, {
            type: "error",
            code: "SESSION_ERROR",
            message: `cannot close session: ${cmd.sessionId}`,
          });
          return;
        }
        this.broadcastSnapshot();
        break;
      }
      case "session_reset": {
        if (this.opts.sessionManager) {
          await this.opts.sessionManager.reset(cmd.sessionId);
        } else {
          this.opts.keel.store.clearChatEntries(this.opts.keel.profileId, "meta");
        }
        this.broadcastSnapshot();
        this.sendEvent(ws, {
          type: "notification",
          level: "info",
          title: "New session",
          body: "Cleared conversation history.",
        });
        break;
      }
      case "session_compact": {
        const msg = this.opts.sessionManager
          ? await this.opts.sessionManager.compact(cmd.sessionId)
          : "Compaction requested.";
        this.sendEvent(ws, {
          type: "notification",
          level: "info",
          title: "Compacted",
          body: msg,
        });
        break;
      }
      case "worktree_diff": {
        const sessionId = cmd.sessionId ?? this.opts.sessionManager?.getActiveId() ?? "meta";
        const ref = cmd.taskId ? this.opts.workspaceRefs?.get(cmd.taskId) : undefined;
        const cwd =
          ref?.path ??
          this.opts.sessionManager?.get(sessionId)?.cwd ??
          this.opts.repoRegistry?.getActive()?.path ??
          this.opts.repoRegistry?.getWorkspaceDir() ??
          process.cwd();
        const diff = await getStructuredDiff(cwd);
        const totalAdded = diff.files.reduce((sum, f) => sum + f.added, 0);
        const totalRemoved = diff.files.reduce((sum, f) => sum + f.removed, 0);
        this.opts.sessionManager?.recordSessionActivity(sessionId, {
          diffSummary: totalAdded || totalRemoved ? `+${totalAdded} -${totalRemoved}` : "clean",
        });
        this.sendEvent(ws, {
          type: "diff_result",
          sessionId,
          summary: diff.summary,
          files: diff.files,
        });
        break;
      }
      case "worktree_feedback": {
        const sessionId = cmd.sessionId ?? this.opts.sessionManager?.getActiveId() ?? "meta";
        const prefix = cmd.filePath
          ? `Review feedback on \`${cmd.filePath}\`:\n`
          : "Review feedback:\n";
        const body = `${prefix}${cmd.comment}`;
        if (this.opts.sessionManager) {
          await this.opts.sessionManager.sendMessage(sessionId, body, "text");
        } else {
          await this.opts.keel.submitUserMessage(body, "text");
        }
        break;
      }
      case "worktree_ship": {
        const sessionId = cmd.sessionId ?? this.opts.sessionManager?.getActiveId() ?? "meta";
        const ref = cmd.taskId ? this.opts.workspaceRefs?.get(cmd.taskId) : undefined;
        const cwd =
          ref?.path ??
          this.opts.sessionManager?.get(sessionId)?.cwd ??
          this.opts.repoRegistry?.getActive()?.path ??
          this.opts.repoRegistry?.getWorkspaceDir() ??
          process.cwd();
        const res = await shipChanges(cwd, {
          action: cmd.action,
          message: cmd.message,
          title: cmd.title,
          body: cmd.body,
        });
        this.sendEvent(ws, {
          type: "ship_result",
          sessionId,
          action: cmd.action,
          ok: res.ok,
          output: res.output,
          ...(res.url ? { url: res.url } : {}),
        });
        break;
      }
      case "voice_config": {
        if (this.opts.hostConfig) {
          if (cmd.ttsProvider !== undefined) this.opts.hostConfig.ttsProvider = cmd.ttsProvider;
          if (cmd.muted !== undefined) this.opts.hostConfig.ttsMuted = cmd.muted;
          if (this.opts.dataDir) saveHostConfig(this.opts.hostConfig, this.opts.dataDir);
        }
        this.opts.onVoiceConfig?.({ ttsProvider: cmd.ttsProvider, muted: cmd.muted });
        this.broadcastSnapshot();
        break;
      }
      case "profile_switch":
        if (cmd.profileId !== this.opts.keel.profileId) {
          this.sendEvent(ws, {
            type: "error",
            code: "UNKNOWN_PROFILE",
            message: `profile '${cmd.profileId}' is not hosted by this daemon`,
          });
          return;
        }
        this.sendEvent(ws, {
          type: "state_snapshot",
          snapshot: this.buildSnapshot(),
        });
        break;
      case "repo_import": {
        if (!this.opts.repoRegistry) {
          this.sendEvent(ws, {
            type: "error",
            code: "REPO_ERROR",
            message: "repository registry not available",
          });
          return;
        }
        try {
          const repo = await this.opts.repoRegistry.importRepo(cmd.path, {
            alias: cmd.alias,
            activate: cmd.activate,
          });
          this.opts.sessionManager?.syncActiveRepo();
          this.broadcastSnapshot();
          this.sendEvent(ws, {
            type: "notification",
            level: "info",
            title: "Repository imported",
            body: `${repo.name}${repo.branch ? ` · ${repo.branch}` : ""}`,
          });
        } catch (err) {
          this.sendEvent(ws, {
            type: "error",
            code: "REPO_ERROR",
            message: (err as Error).message,
          });
        }
        break;
      }
      case "repo_open": {
        if (!this.opts.repoRegistry) {
          this.sendEvent(ws, {
            type: "error",
            code: "REPO_ERROR",
            message: "repository registry not available",
          });
          return;
        }
        try {
          const repo = await this.opts.repoRegistry.openRepo(cmd.idOrPath);
          this.opts.sessionManager?.syncActiveRepo();
          this.broadcastSnapshot();
          this.sendEvent(ws, {
            type: "notification",
            level: "info",
            title: "Repository opened",
            body: `${repo.name}${repo.branch ? ` · ${repo.branch}` : ""}`,
          });
        } catch (err) {
          this.sendEvent(ws, {
            type: "error",
            code: "REPO_ERROR",
            message: (err as Error).message,
          });
        }
        break;
      }
      case "repo_remove": {
        if (!this.opts.repoRegistry) {
          this.sendEvent(ws, {
            type: "error",
            code: "REPO_ERROR",
            message: "repository registry not available",
          });
          return;
        }
        const ok = this.opts.repoRegistry.removeRepo(cmd.id);
        if (!ok) {
          this.sendEvent(ws, {
            type: "error",
            code: "REPO_ERROR",
            message: `repository not found: ${cmd.id}`,
          });
          return;
        }
        if (this.voiceTarget === cmd.id) {
          this.voiceTarget = "meta";
        }
        this.opts.sessionManager?.syncActiveRepo();
        this.broadcastSnapshot();
        this.sendEvent(ws, {
          type: "notification",
          level: "info",
          title: "Repository removed",
          body: cmd.id,
        });
        break;
      }
      case "repo_update": {
        if (!this.opts.repoRegistry?.updateRepo) {
          this.sendEvent(ws, {
            type: "error",
            code: "REPO_ERROR",
            message: "repository update not available",
          });
          return;
        }
        const updated = this.opts.repoRegistry.updateRepo(cmd.id, {
          aliases: cmd.aliases,
          description: cmd.description,
        });
        if (!updated) {
          this.sendEvent(ws, {
            type: "error",
            code: "REPO_ERROR",
            message: `repository not found: ${cmd.id}`,
          });
          return;
        }
        this.broadcastSnapshot();
        this.sendEvent(ws, {
          type: "notification",
          level: "info",
          title: "Repository updated",
          body: updated.aliases?.length
            ? `${updated.name} (aliases: ${updated.aliases.join(", ")})`
            : updated.name,
        });
        break;
      }
      case "voice_target_set": {
        this.pendingVoiceClarification = undefined;
        const target = cmd.target.trim();
        if (target.toLowerCase() === "meta") {
          this.voiceTarget = "meta";
          this.opts.sessionManager?.select("meta");
          this.broadcastSnapshot();
          this.sendEvent(ws, {
            type: "notification",
            level: "info",
            title: "Voice target",
            body: "Meta Coordinator",
          });
          return;
        }
        const repos = this.opts.repoRegistry?.list() ?? [];
        const match = repos.find(
          (r) => r.id === target || r.name.toLowerCase() === target.toLowerCase(),
        );
        if (!match) {
          this.sendEvent(ws, {
            type: "error",
            code: "REPO_ERROR",
            message: `voice target repository not found: ${target}`,
          });
          return;
        }
        this.voiceTarget = match.id;
        if (this.opts.sessionManager) {
          const bot = this.opts.sessionManager.getOrCreateRepoBot(match);
          this.opts.sessionManager.select(bot.id);
        }
        this.broadcastSnapshot();
        this.sendEvent(ws, {
          type: "notification",
          level: "info",
          title: "Voice target",
          body: match.name,
        });
        break;
      }
      default:
        break;
    }
  }

  private async dispatchRoutedChat(
    text: string,
    source: "text" | "voice",
    explicitSessionId?: string,
  ): Promise<void> {
    const sessionManager = this.opts.sessionManager!;
    const repoRegistry = this.opts.repoRegistry!;
    const repos = repoRegistry.list();
    const voicePrefix = (repo: RepoRecord) =>
      `[Voice reply: start your first sentence with "In ${repo.name}," in crisp plain prose.]`;
    const postMetaChat = (
      role: "user" | "assistant",
      body: string,
      msgSource: "text" | "voice",
    ) => {
      const entry: ChatEntry = {
        id: `${role === "user" ? "u" : "a"}-${randomUUID().slice(0, 8)}`,
        sessionId: "meta",
        role,
        text: body,
        source: msgSource,
        ts: Date.now(),
        ...(role === "assistant" ? { agentId: "meta", agentColor: "#E8965A" } : {}),
        status: "final",
      };
      persistAndProjectChat(
        this.opts.keel.store,
        this.opts.keel.projections,
        this.opts.keel.profileId,
        entry,
      );
    };

    if (source === "text") {
      const parsed = parseTextRepoMentions(text, repos);
      if (parsed.kind === "direct_meta") {
        sessionManager.select("meta");
        this.broadcastSnapshot();
        if (parsed.strippedText) {
          await sessionManager.sendMessage("meta", parsed.strippedText, "text");
        }
        return;
      }
      if (parsed.kind === "direct_repo") {
        const bot = sessionManager.getOrCreateRepoBot(parsed.repo);
        sessionManager.select(bot.id);
        this.broadcastSnapshot();
        if (parsed.strippedText) {
          await sessionManager.sendMessage(bot.id, parsed.strippedText, "text");
        }
        return;
      }
      if (parsed.kind === "meta_with_targets") {
        sessionManager.select("meta");
        this.broadcastSnapshot();
        const extra = formatResolvedTargetsContext(parsed.repos, (r) =>
          sessionManager.repoBotSessionId(r.id),
        );
        await sessionManager.sendMessage("meta", parsed.text, "text", {
          extraContext: extra || undefined,
        });
        return;
      }
      await sessionManager.sendMessage(
        explicitSessionId ?? sessionManager.getActiveId(),
        text,
        "text",
      );
      return;
    }

    // Voice routing path (Option A): clarification follow-up -> slot switch -> sticky -> closed-set resolver + safety gate.
    const pending = this.pendingVoiceClarification;
    if (pending && Date.now() - pending.ts < 60_000) {
      const resolved = resolveClarificationReply(text, pending.candidates, repos);
      if (resolved === "cancel") {
        this.pendingVoiceClarification = undefined;
        sessionManager.select("meta");
        this.broadcastSnapshot();
        postMetaChat("user", text, "voice");
        postMetaChat("assistant", "Okay, cancelled.", "text");
        return;
      }
      if (resolved) {
        const orig = pending.originalTranscript;
        this.pendingVoiceClarification = undefined;
        const bot = sessionManager.getOrCreateRepoBot(resolved);
        sessionManager.select(bot.id);
        this.broadcastSnapshot();
        await sessionManager.sendMessage(bot.id, orig, "voice", {
          promptPrefix: voicePrefix(resolved),
        });
        return;
      }
      this.pendingVoiceClarification = undefined;
    } else if (pending) {
      this.pendingVoiceClarification = undefined;
    }

    const decision = await routeVoiceTranscript({
      transcript: text,
      repos,
      stickyTarget: this.voiceTarget,
      activeRepoId: repoRegistry.getActive()?.id,
      llmClassify: this.opts.voiceRepoClassifier,
    });

    switch (decision.kind) {
      case "switch_meta": {
        this.voiceTarget = "meta";
        sessionManager.select("meta");
        this.broadcastSnapshot();
        if (decision.trailingCommand) {
          await sessionManager.sendMessage("meta", decision.trailingCommand, "voice");
        } else {
          this.speakDirect("Target: Meta.");
          this.broadcast({
            type: "notification",
            level: "info",
            title: "Voice target",
            body: "Meta Coordinator",
          });
        }
        return;
      }
      case "switch_repo": {
        this.voiceTarget = decision.repo.id;
        const bot = sessionManager.getOrCreateRepoBot(decision.repo);
        sessionManager.select(bot.id);
        this.broadcastSnapshot();
        if (decision.trailingCommand) {
          await sessionManager.sendMessage(bot.id, decision.trailingCommand, "voice", {
            promptPrefix: voicePrefix(decision.repo),
          });
        } else {
          this.speakDirect(`Target: ${decision.repo.name}.`);
          this.broadcast({
            type: "notification",
            level: "info",
            title: "Voice target",
            body: decision.repo.name,
          });
        }
        return;
      }
      case "direct_repo": {
        const bot = sessionManager.getOrCreateRepoBot(decision.repo);
        sessionManager.select(bot.id);
        this.broadcastSnapshot();
        await sessionManager.sendMessage(bot.id, decision.command, "voice", {
          promptPrefix: voicePrefix(decision.repo),
        });
        return;
      }
      case "meta_with_targets": {
        sessionManager.select("meta");
        this.broadcastSnapshot();
        const extra = `${formatResolvedTargetsContext(decision.repos, (r) =>
          sessionManager.repoBotSessionId(r.id),
        )}\n[Voice Safety: start your first sentence by naming the target repositories.]`;
        await sessionManager.sendMessage("meta", decision.command, "voice", {
          extraContext: extra,
        });
        return;
      }
      case "clarify": {
        this.pendingVoiceClarification = {
          originalTranscript: text,
          candidates: decision.candidates,
          ts: Date.now(),
        };
        sessionManager.select("meta");
        this.broadcastSnapshot();
        postMetaChat("user", text, "voice");
        postMetaChat("assistant", decision.question, "text");
        return;
      }
      case "meta": {
        sessionManager.select("meta");
        this.broadcastSnapshot();
        const slotted = sortReposForVoiceSlots(repos);
        const manifestLine = slotted
          .map(
            (r, i) => `${i + 1}:${r.name}${r.aliases?.length ? ` (${r.aliases.join("/")})` : ""}`,
          )
          .join(", ");
        const extra = manifestLine
          ? `[Registered Repos: ${manifestLine}]\n[Voice Safety: if acting on a repository, start your first sentence with "In <repo-name>,"]`
          : undefined;
        await sessionManager.sendMessage("meta", decision.command, "voice", {
          extraContext: extra,
        });
        return;
      }
    }
  }

  private handleVoiceProxy(clientWs: WebSocket): void {
    const upstreamUrl = this.opts.voice?.url();
    if (!upstreamUrl) {
      clientWs.send(
        JSON.stringify({ type: "voice_hello_fail", error: "voice sidecar not running" }),
      );
      clientWs.close(1013, "voice unavailable");
      return;
    }
    const wsUrl = `${upstreamUrl.replace(/^http/, "ws")}/voice`;
    const upstream = new WebSocket(wsUrl);
    const queued: Array<{ data: Buffer | string; isBinary: boolean }> = [];

    upstream.on("open", () => {
      this.voiceUpstreams.add(upstream);
      while (queued.length > 0) {
        const item = queued.shift()!;
        upstream.send(item.data, { binary: item.isBinary });
      }
    });

    clientWs.on("message", (data: Buffer, isBinary: boolean) => {
      if (upstream.readyState === WebSocket.OPEN) {
        upstream.send(data, { binary: isBinary });
      } else if (upstream.readyState === WebSocket.CONNECTING && queued.length < 64) {
        queued.push({ data, isBinary });
      }
    });

    upstream.on("message", (data: Buffer, isBinary: boolean) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(data, { binary: isBinary });
      }
      if (!isBinary) {
        const text = data.toString("utf8");
        if (text.includes('"tts_end"') && text.includes('"interrupted"')) {
          try {
            const msg = JSON.parse(text) as { type?: string; interrupted?: boolean };
            if (msg.type === "tts_end" && msg.interrupted === true) {
              void this.opts.sessionManager?.abort().catch(() => {});
            }
          } catch {
            // ignore non-JSON frame
          }
        }
      }
    });

    upstream.on("close", () => {
      this.voiceUpstreams.delete(upstream);
      clientWs.close();
    });
    upstream.on("error", () => {
      this.voiceUpstreams.delete(upstream);
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(
          JSON.stringify({ type: "voice_error", message: "voice sidecar disconnected" }),
        );
      }
      clientWs.close();
    });
    clientWs.on("error", () => {
      this.voiceUpstreams.delete(upstream);
      upstream.close();
    });
    clientWs.on("close", () => {
      this.voiceUpstreams.delete(upstream);
      upstream.close();
    });
  }

  private sendEvent(ws: WebSocket, ev: ServerProjectionEvent): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(ev));
    }
  }
}
