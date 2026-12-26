import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { AgyAgentAdapter } from "@keel/adapter-agy";
import { PiAgentAdapter } from "@keel/adapter-pi";
import { type AgentAdapter, createKeel } from "@keel/core";
import type { PairInfo } from "@keel/protocol";
import {
  PiDurableRuntime,
  createPiModelRuntime,
  resolveDefaultPiModel,
} from "@keel/runtime-pi-durable";
import {
  createBuiltinTools,
  createGenericWebhookSource,
  createGitHubWebhookSource,
} from "@keel/tools-builtin";
import {
  GitWorktreeWorkspaceProvider,
  RepoRegistry,
  expandHomePath,
} from "@keel/workspace-worktree";
import { keelDir, loadOrCreateHostConfig, saveHostConfig } from "./config.ts";
import { KeelDaemon } from "./daemon.ts";
import { discoverAgentsAndModels } from "./model-catalog.ts";
import type { VoiceClassifierDecision, VoiceRepoClassifier } from "./repo-router.ts";
import { SessionManager } from "./session-manager.ts";

export interface StartPersonalDaemonOptions {
  host?: string;
  port?: number;
  workspaceDir?: string;
  /** @deprecated Prefer `workspaceDir`. */
  repoPath?: string;
  dataDir?: string;
  metaModel?: string;
  voice?: boolean;
  quiet?: boolean;
  onNotice?: (message: string) => void;
  voiceSidecarCommand?: { command: string; args: string[] };
}

export function resolveVoiceSidecarCommand(
  opts: {
    explicit?: { command: string; args: string[] };
    repoPath?: string;
    moduleUrl?: string;
    execPath?: string;
    env?: Record<string, string | undefined>;
  } = {},
): { command: string; args: string[] } | null {
  if (opts.explicit) return opts.explicit;

  const env = opts.env ?? process.env;
  const fromEnv = env.KEEL_VOICE_SIDECAR_CMD?.trim();
  if (fromEnv) {
    const parts = fromEnv.split(/\s+/).filter(Boolean);
    const [command, ...args] = parts;
    if (command) return { command, args };
  }

  const moduleUrl = opts.moduleUrl ?? import.meta.url;
  const execPath = opts.execPath ?? process.execPath;
  const isCompiled = moduleUrl.includes("/$bunfs/");

  if (!isCompiled) {
    const moduleDir = dirname(fileURLToPath(moduleUrl));
    const siblingCandidate = join(moduleDir, "voice-sidecar.mjs");
    if (existsSync(siblingCandidate)) {
      return { command: execPath, args: [siblingCandidate] };
    }
    const sourceCandidate = join(moduleDir, "../../voice-sidecar/src/server-cli.ts");
    if (existsSync(sourceCandidate)) {
      return { command: execPath, args: [sourceCandidate] };
    }
  }

  if (opts.repoPath) {
    const repoCandidate = join(opts.repoPath, "packages/voice-sidecar/src/server-cli.ts");
    if (existsSync(repoCandidate)) {
      return { command: isCompiled ? "bun" : execPath, args: [repoCandidate] };
    }
  }

  return null;
}

export async function startPersonalDaemon(opts: StartPersonalDaemonOptions = {}): Promise<{
  daemon: KeelDaemon;
  pair: PairInfo;
  token: string;
  workspaceDir: string;
  repoRegistry: RepoRegistry;
  close: () => Promise<void>;
}> {
  const dir = opts.dataDir ?? keelDir();
  mkdirSync(dir, { recursive: true });
  const cfg = loadOrCreateHostConfig(dir);
  const host = opts.host ?? "127.0.0.1";
  const port = opts.port ?? 8790;
  const workspaceDir = resolve(expandHomePath(opts.workspaceDir ?? opts.repoPath ?? process.cwd()));
  const log = (msg: string) => {
    if (!opts.quiet) console.log(msg);
  };
  const warn = (msg: string) => {
    opts.onNotice?.(msg);
    if (!opts.quiet) console.warn(msg);
  };

  const daemonRef: { current?: KeelDaemon } = {};
  const repoRegistry = new RepoRegistry({
    dataDir: dir,
    workspaceDir,
    onChange: () => daemonRef.current?.broadcastSnapshot(),
  });

  const modelRuntime = await createPiModelRuntime();
  let preferredProvider = cfg.metaProvider;
  let preferredModelId = cfg.metaModel;
  if (opts.metaModel?.trim()) {
    const raw = opts.metaModel.trim();
    if (raw.includes("/")) {
      const idx = raw.indexOf("/");
      preferredProvider = raw.slice(0, idx);
      preferredModelId = raw.slice(idx + 1);
    } else {
      preferredModelId = raw;
      const avail = await modelRuntime.getAvailable();
      const hit = avail.find((m) => m.id === raw);
      if (hit) preferredProvider = String(hit.provider);
    }
  }
  const resolvedMetaModel = await resolveDefaultPiModel(modelRuntime, {
    preferredProvider,
    preferredModelId,
    cwd: workspaceDir,
  });
  if (resolvedMetaModel) {
    cfg.metaProvider = resolvedMetaModel.provider;
    cfg.metaModel = resolvedMetaModel.modelId;
    cfg.defaultModel = `${resolvedMetaModel.provider}/${resolvedMetaModel.modelId}`;
    saveHostConfig(cfg, dir);
  } else {
    warn(
      "No pi-durable model credentials found (~/.pi/agent/auth.json or API key env). Configure auth to chat with Meta.",
    );
  }

  const keelRef: { current?: ReturnType<typeof createKeel> } = {};
  const runtime = new PiDurableRuntime({
    storage: "sqlite",
    sqlitePath: join(dir, "durable.sqlite"),
    models: modelRuntime,
    ...(resolvedMetaModel ? { defaultModel: resolvedMetaModel } : {}),
    defaultThinkingLevel: cfg.defaultThinkingLevel ?? "off",
    systemPrompt: `You are Keel, a calm, concise multi-agent ADE coordinator. Respond in crisp plain prose (LOD 0). Your default workspace folder is ${workspaceDir}. Use repo_manage (list/import/open/update/scan/remove) to manage any git repository inside or outside the workspace folder. Honor any [Resolved Repo Targets] block deterministically without guessing. When a voice turn acts on a repository, always begin your first sentence with "In <repo-name>, ...". Delegate long work asynchronously via task_spawn (passing optional 'repo' alias/path; git worktrees are created automatically for git repos). Never poll; rely on event wakeups.`,
    beforeToolHooks: [
      async (call) => {
        const keel = keelRef.current;
        if (!keel) return { action: "allow" };
        const decision = keel.policy.evaluate({
          profileId: keel.profileId,
          toolName: call.toolName,
          args: call.args,
        });
        if (decision.action === "deny") return { action: "deny", reason: decision.reason };
        if (decision.action !== "require_approval") return { action: "allow" };
        if (!call.signalValue) {
          const apr =
            keel.approvals.get(`apr-${call.callId}`) ??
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
          : { action: "deny", reason: "Denied by operator" };
      },
    ],
  });

  const adapters: AgentAdapter[] = [new PiAgentAdapter(), new AgyAgentAdapter()];
  const keel = createKeel({
    profileId: "personal-ade",
    profileName: "Personal ADE",
    sqlitePath: join(dir, "keel.sqlite"),
    runtime,
    adapters,
    workspaces: [new GitWorktreeWorkspaceProvider(".keel-worktrees", join(dir, "worktrees"))],
    sources: [createGitHubWebhookSource(), createGenericWebhookSource()],
    secrets: {
      ...(process.env.GITHUB_WEBHOOK_SECRET
        ? { GITHUB_WEBHOOK_SECRET: process.env.GITHUB_WEBHOOK_SECRET }
        : {}),
      ...(process.env.GENERIC_WEBHOOK_SECRET
        ? { GENERIC_WEBHOOK_SECRET: process.env.GENERIC_WEBHOOK_SECRET }
        : {}),
    },
    policyRules: [
      {
        id: "cancel-requires-nothing",
        toolName: "task_cancel",
        action: "allow",
        reason: "safe cancellation",
      },
    ],
  });
  keelRef.current = keel;

  const activeHandles = new Map<string, { adapter: AgentAdapter; handleId: string }>();
  const sessionManagerRef: { current?: SessionManager } = {};
  const builtin = createBuiltinTools({
    keel,
    workspaceDir,
    repoRegistry,
    defaultAdapter: () => cfg.defaultAgent ?? "pi",
    onSpawnWorker: async (w) => {
      const adapter = keel.getAdapter(w.adapterKind);
      if (!adapter) {
        keel.tasks.transition(w.taskId, "failed", {
          lod0Summary: `adapter '${w.adapterKind}' not available`,
        });
        return;
      }
      const taskRec = keel.tasks.get(w.taskId);
      const workerSessionId = `sess-${w.taskId}`;
      sessionManagerRef.current?.registerWorkerSession({
        taskId: w.taskId,
        title: taskRec?.title ?? w.taskId,
        agentKind: w.adapterKind,
        cwd: w.cwd,
        modelId: w.model,
        worktreeBranch: w.workspaceRef?.branch,
        worktreePath: w.workspaceRef?.path,
        repoId: w.repoId,
        repoName: w.repoName,
        prompt: w.prompt,
      });
      const handle = await adapter.spawn({
        taskId: w.taskId,
        rootTaskId: w.rootTaskId,
        cwd: w.cwd,
        prompt: w.prompt,
        model: w.model,
        onEvent: (ev) => {
          sessionManagerRef.current?.recordWorkerEvent(workerSessionId, ev);
          if (ev.type === "tool_activity") {
            keel.tasks.transition(w.taskId, "running", {
              lod0Summary: `${ev.phase === "start" ? "running" : "finished"} ${ev.toolName}`,
            });
          } else if (ev.type === "final") {
            keel.board.post({
              profileId: keel.profileId,
              rootTaskId: w.rootTaskId,
              taskId: w.taskId,
              authorId: `worker-${w.adapterKind}`,
              authorKind: "agent",
              kind: "finding",
              text: ev.text.slice(0, 1000) || "(completed with no text output)",
            });
            keel.tasks.transition(w.taskId, "done", {
              lod0Summary: ev.text.slice(0, 80).replace(/\s+/g, " ") || "done",
            });
          } else if (ev.type === "error") {
            keel.tasks.transition(w.taskId, "failed", { lod0Summary: ev.message.slice(0, 80) });
          }
        },
        onApprovalRequest: async (req) => {
          const apr = keel.approvals.request({
            profileId: keel.profileId,
            taskId: w.taskId,
            agentId: `worker-${w.adapterKind}`,
            toolName: req.toolName,
            actionSummary: req.actionSummary,
            payloadPreview: req.payloadPreview,
          });
          keel.tasks.transition(w.taskId, "waiting_approval", {
            lod0Summary: `awaiting approval: ${req.actionSummary.slice(0, 48)}`,
          });
          const decided = await keel.approvals.waitForDecision(apr.id);
          const latest = keel.tasks.get(w.taskId);
          if (
            latest &&
            latest.status !== "done" &&
            latest.status !== "failed" &&
            latest.status !== "cancelled"
          ) {
            keel.tasks.transition(w.taskId, "running", {
              lod0Summary: `approval ${decided.status}`,
            });
          }
          return { approved: decided.status === "approved", note: decided.decisionNote };
        },
      });
      activeHandles.set(w.taskId, { adapter, handleId: handle.handleId });
      sessionManagerRef.current?.attachWorkerHandle(workerSessionId, adapter, handle.handleId);
    },
  });

  keel.tasks.onCancel(async (task) => {
    const entry = activeHandles.get(task.id);
    if (entry) {
      await entry.adapter.terminate(entry.handleId);
      activeHandles.delete(task.id);
    }
  });

  for (const tool of builtin.tools) keel.registerTool(tool);
  runtime.setTools(keel.listTools(), () => keel.createToolContext("meta"));
  await keel.start();

  let voiceChild: ChildProcess | undefined;
  let voiceLogFd: number | undefined;
  let voiceUrl: string | undefined;
  let voiceReady = false;
  if (opts.voice) {
    const sidecarCmd = resolveVoiceSidecarCommand({
      explicit: opts.voiceSidecarCommand,
      repoPath: workspaceDir,
    });
    if (!sidecarCmd) {
      warn(
        "Voice sidecar unavailable: set KEEL_VOICE_SIDECAR_CMD or run from the Keel package/repo.",
      );
    } else {
      if (opts.quiet) {
        voiceLogFd = openSync(join(dir, "voice.log"), "a");
      }
      voiceChild = spawn(sidecarCmd.command, sidecarCmd.args, {
        env: { ...process.env, KEEL_VOICE_TOKEN: cfg.token },
        stdio: ["ignore", "pipe", voiceLogFd !== undefined ? voiceLogFd : "inherit"],
      });
      voiceChild.on("error", (err) => {
        voiceReady = false;
        voiceUrl = undefined;
        daemonRef.current?.broadcastSnapshot();
        warn(`Voice sidecar failed to start: ${err.message}`);
      });
      voiceChild.on("exit", (code) => {
        voiceReady = false;
        voiceUrl = undefined;
        daemonRef.current?.broadcastSnapshot();
        if (code !== null && code !== 0) {
          warn(`Voice sidecar exited with code ${code}`);
        }
      });
      const rl = createInterface({ input: voiceChild.stdout!, terminal: false });
      rl.on("line", (line) => {
        try {
          const msg = JSON.parse(line) as { ev?: string; url?: string };
          if (msg.ev === "ready" && msg.url) {
            voiceUrl = msg.url;
            voiceReady = true;
            daemonRef.current?.broadcastSnapshot();
            opts.onNotice?.("Voice ready");
            log(`Voice sidecar ready at ${msg.url}`);
          }
        } catch {
          // ignore non-JSON log lines
        }
      });
    }
  }

  const modelCatalog = await discoverAgentsAndModels({
    piModelRuntime: modelRuntime,
    cwd: workspaceDir,
  });
  const sessionManager = new SessionManager({
    dataDir: dir,
    keel,
    hostConfig: cfg,
    metaModel: resolvedMetaModel,
    repoRegistry,
    workspaceRefs: builtin.workspaceRefs,
    onChange: () => daemonRef.current?.broadcastSnapshot(),
  });
  sessionManagerRef.current = sessionManager;

  const voiceRepoClassifier: VoiceRepoClassifier = async (input) => {
    const meta = sessionManager.get("meta");
    const provider = meta?.provider ?? resolvedMetaModel?.provider;
    const modelId = meta?.modelId || resolvedMetaModel?.modelId;
    if (!provider || !modelId) return null;
    const model = modelRuntime.getModel(provider, modelId);
    if (!model) return null;
    const systemPrompt = [
      "You are a strict closed-set repository target classifier for voice transcripts.",
      "STT often drops '@', turns 'at' into 'add', or introduces homophones/splits (e.g. 'kiel' -> 'keel', 'k8 zops' -> 'k8s-ops').",
      'Return ONLY compact JSON: {"action":"meta"|"direct_repo"|"multi_repo"|"clarify","repoIds":[...],"confidence":0..1,"cleanedCommand":"...","clarifyQuestion":"optional"}.',
      "Use ONLY repo IDs from the provided list. Never invent IDs.",
      "Use action='meta' for general questions or commands not clearly targeting a repo.",
      "Use action='direct_repo' only when one repo is clearly intended.",
      "Use action='multi_repo' when two or more repos are clearly intended.",
      "Use action='clarify' when a repo reference is ambiguous or low-confidence.",
    ].join("\n");
    const userPayload = JSON.stringify({
      transcript: input.transcript,
      activeRepoId: input.activeRepoId ?? null,
      repos: input.repos,
    });
    try {
      const msg = await modelRuntime.completeSimple(
        model,
        {
          systemPrompt,
          messages: [{ role: "user", content: userPayload, timestamp: Date.now() }],
        },
        { maxTokens: 160, signal: AbortSignal.timeout(2500) },
      );
      const rawText = msg.content
        .filter((b): b is { type: "text"; text: string } => b.type === "text" && "text" in b)
        .map((b) => b.text)
        .join("")
        .trim();
      const jsonText = rawText
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/i, "")
        .trim();
      const parsed = JSON.parse(jsonText) as Partial<VoiceClassifierDecision>;
      if (
        parsed.action !== "meta" &&
        parsed.action !== "direct_repo" &&
        parsed.action !== "multi_repo" &&
        parsed.action !== "clarify"
      ) {
        return null;
      }
      if (!Array.isArray(parsed.repoIds) || typeof parsed.confidence !== "number") return null;
      return {
        action: parsed.action,
        repoIds: parsed.repoIds.filter((x): x is string => typeof x === "string"),
        confidence: parsed.confidence,
        cleanedCommand:
          typeof parsed.cleanedCommand === "string" && parsed.cleanedCommand.trim()
            ? parsed.cleanedCommand.trim()
            : input.transcript,
        ...(typeof parsed.clarifyQuestion === "string" && parsed.clarifyQuestion.trim()
          ? { clarifyQuestion: parsed.clarifyQuestion.trim() }
          : {}),
      };
    } catch {
      return null;
    }
  };

  const daemon = new KeelDaemon({
    keel,
    token: cfg.token,
    machine: cfg.machine,
    workspaceRefs: builtin.workspaceRefs,
    repoRegistry,
    sessionManager,
    hostConfig: cfg,
    modelCatalog,
    dataDir: dir,
    voiceRepoClassifier,
    voice: {
      url: () => voiceUrl,
      ready: () => voiceReady,
    },
  });
  daemonRef.current = daemon;
  const pair = await daemon.listen(port, host);
  const metaLabel = resolvedMetaModel
    ? `${resolvedMetaModel.provider}/${resolvedMetaModel.modelId}`
    : "unconfigured";
  log(
    `Keel daemon listening on http://${host}:${pair.port} (workspace=${workspaceDir}, pi-durable model=${metaLabel})`,
  );
  log(`Pair URL: ${pair.urls[0]}`);
  void repoRegistry.scanWorkspace().catch(() => {});

  return {
    daemon,
    pair,
    token: cfg.token,
    workspaceDir,
    repoRegistry,
    close: async () => {
      voiceChild?.kill("SIGTERM");
      if (voiceLogFd !== undefined) {
        try {
          closeSync(voiceLogFd);
        } catch {
          // ignore close errors
        }
        voiceLogFd = undefined;
      }
      await sessionManager.disposeAll();
      for (const h of activeHandles.values()) {
        await h.adapter.terminate(h.handleId);
      }
      await daemon.close();
      await keel.stop();
    },
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const idx = args.indexOf(name);
    return idx !== -1 ? args[idx + 1] : undefined;
  };
  const { close } = await startPersonalDaemon({
    host: flag("--host") ?? "127.0.0.1",
    port: Number(flag("--port") ?? 8790),
    workspaceDir: flag("--workspace") ?? flag("--repo") ?? process.cwd(),
    voice: args.includes("--voice") || !args.includes("--no-voice"),
  });
  const shutdown = () => {
    void close().then(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
