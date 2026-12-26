/**
 * Deterministic demo daemon for Android headless emulator E2E & screenshot audit.
 * Wires real KeelDaemon, SessionManager, RepoRegistry, git repos with real diffs,
 * fake DurableRuntime & agy/pi adapters, approvals, webhooks, and voice-sidecar proxy.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AdapterEvent,
  type AgentAdapter,
  type DurableRuntime,
  type WorkspaceRef,
  createKeel,
  persistAndProjectChat,
} from "@keel/core";
import { KeelDaemon, SessionManager, loadOrCreateHostConfig } from "@keel/daemon";
import { startVoiceSidecar } from "@keel/voice-sidecar";
import { RepoRegistry } from "@keel/workspace-worktree";

const dataDir = process.env.KEEL_E2E_DIR || "/tmp/keel-android-e2e";
const port = Number(process.env.KEEL_E2E_PORT || 8792);
const token = process.env.KEEL_E2E_TOKEN || "e2e-pair-token";

mkdirSync(dataDir, { recursive: true });
const reposRoot = join(dataDir, "repos");
const keelRepoDir = join(reposRoot, "keel");
const apiRepoDir = join(reposRoot, "api-gateway");

const BASE_REFRESH_TS = `export async function rotateSession(token: string) {
  const ttlSeconds = 3600;
  return issueToken(token, { ttlSeconds });
}
`;

const MODIFIED_REFRESH_TS = `export async function rotateSession(token: string) {
  const ttlSeconds = 900; // 15m silent rotation window
  const refreshed = await verifyRefreshWindow(token);
  if (!refreshed.valid) {
    throw new AuthExpiredError("refresh token expired");
  }
  return issueToken(refreshed.subject, {
    ttlSeconds,
    rotate: true,
  });
}
`;

const DEMO_PATCH = `diff --git a/src/auth/refresh.ts b/src/auth/refresh.ts
index 4c1b22a..91df8e3 100644
--- a/src/auth/refresh.ts
+++ b/src/auth/refresh.ts
@@ -1,4 +1,11 @@
 export async function rotateSession(token: string) {
-  const ttlSeconds = 3600;
-  return issueToken(token, { ttlSeconds });
+  const ttlSeconds = 900; // 15m silent rotation window
+  const refreshed = await verifyRefreshWindow(token);
+  if (!refreshed.valid) {
+    throw new AuthExpiredError("refresh token expired");
+  }
+  return issueToken(refreshed.subject, {
+    ttlSeconds,
+    rotate: true,
+  });
 }`;

function initGitRepo(dir: string, files: Record<string, string>, description: string): void {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@keel.local"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Keel Demo"], { cwd: dir });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ description }, null, 2));
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(dir, relPath);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
}

if (!existsSync(join(keelRepoDir, ".git"))) {
  initGitRepo(
    keelRepoDir,
    {
      "README.md": "# keel\nControl plane workspace\n",
      "src/auth/refresh.ts": BASE_REFRESH_TS,
    },
    "Keel control plane",
  );
  // Leave a real uncommitted diff for structured diff inspection in Changes segment.
  writeFileSync(join(keelRepoDir, "src/auth/refresh.ts"), MODIFIED_REFRESH_TS);
}

if (!existsSync(join(apiRepoDir, ".git"))) {
  initGitRepo(
    apiRepoDir,
    {
      "README.md": "# api-gateway\nEdge gateway service\n",
    },
    "API gateway service",
  );
}

const hostConfig = loadOrCreateHostConfig(dataDir);
hostConfig.metaProvider = "anthropic";
hostConfig.metaModel = "claude-sonnet-5";
hostConfig.defaultAgent = "agy";

const repoRegistry = new RepoRegistry({ dataDir, workspaceDir: reposRoot });
if (repoRegistry.list().length === 0) {
  await repoRegistry.importRepo(apiRepoDir, { alias: "api-gateway", activate: false });
  await repoRegistry.importRepo(keelRepoDir, { alias: "keel", activate: true });
  const apiRepo = repoRegistry.list().find((r) => r.name === "api-gateway");
  const keelRepo = repoRegistry.list().find((r) => r.name === "keel");
  if (apiRepo) repoRegistry.updateRepo?.(apiRepo.id, { aliases: ["api", "gateway"] });
  if (keelRepo) repoRegistry.updateRepo?.(keelRepo.id, { aliases: ["kill", "keel app"] });
}

const workspaceRefs = new Map<string, WorkspaceRef>();
const handleListeners = new Map<string, (ev: AdapterEvent) => void>();
let sessionManagerRef: SessionManager | undefined;
let daemonRef: KeelDaemon | undefined;
let handleSeq = 0;

function makeFakeAdapter(kind: string): AgentAdapter {
  return {
    kind,
    capabilities: { streaming: true, resumable: true, interactiveApprovals: false },
    async spawn(req) {
      handleSeq += 1;
      const handleId = `${kind}-${handleSeq}`;
      handleListeners.set(handleId, req.onEvent);
      setTimeout(() => {
        const reply = `[${kind}] Ready on ${req.cwd.split("/").pop()}. ${req.prompt.slice(0, 80)}`;
        req.onEvent({ type: "text_delta", delta: reply });
        req.onEvent({ type: "final", text: reply });
      }, 60);
      return { handleId, adapterKind: kind, taskId: req.taskId, status: "running" };
    },
    async send(handleId, text) {
      const cb = handleListeners.get(handleId);
      if (!cb) return;
      setTimeout(() => {
        const reply = `Updated ${kind} worker: queued "${text}" and keeping tests green.`;
        cb({ type: "text_delta", delta: reply });
        cb({ type: "final", text: reply });
      }, 80);
    },
    async interrupt() {},
    async terminate(handleId) {
      handleListeners.delete(handleId);
    },
    async inspect() {
      return undefined;
    },
  };
}

const fakePi = makeFakeAdapter("pi");
const fakeAgy = makeFakeAdapter("agy");

const runtime: DurableRuntime = {
  open: async () => {},
  resume: () => {},
  close: async () => {},
  watchEvents: () => () => {},
  submit: async (_sid, input) => {
    const marker = input.content.lastIndexOf("\n\nUser: ");
    const userText = marker >= 0 ? input.content.slice(marker + 8) : input.content;
    const lower = userText.toLowerCase();
    if (lower.includes("spawn") || lower.includes("auth") || lower.includes("fix")) {
      const keelRepo = repoRegistry.list().find((r) => r.name === "keel") ?? repoRegistry.list()[0]!;
      const root = keel.tasks.createTask({
        id: "m-auth-1",
        profileId: keel.profileId,
        title: "Refactor auth refresh flow",
        assignedAgentId: "meta",
        adapterKind: "meta",
        status: "running",
        lod0Summary: "2 child workers coordinating",
      });
      const tAgy = keel.tasks.createTask({
        id: "t-agy-1",
        parentTaskId: root.id,
        profileId: keel.profileId,
        title: "Implement token refresh",
        assignedAgentId: "worker-agy",
        adapterKind: "agy",
        workspaceRef: "feat/auth-refresh",
        status: "running",
        lod0Summary: "editing src/auth/refresh.ts (+8 -2)",
      });
      workspaceRefs.set(tAgy.id, {
        kind: "git-worktree",
        id: tAgy.id,
        path: keelRepo.path,
        branch: "feat/auth-refresh",
      });
      const tPi = keel.tasks.createTask({
        id: "t-pi-1",
        parentTaskId: root.id,
        profileId: keel.profileId,
        title: "Review refresh diff",
        assignedAgentId: "worker-pi",
        adapterKind: "pi",
        workspaceRef: "review/auth-diff",
        status: "waiting_signal",
        lod0Summary: "awaiting @mention from worker-agy",
      });
      workspaceRefs.set(tPi.id, {
        kind: "git-worktree",
        id: tPi.id,
        path: keelRepo.path,
        branch: "review/auth-diff",
      });

      const sm = sessionManagerRef!;
      const agySess = sm.registerWorkerSession({
        taskId: tAgy.id,
        title: "Implement token refresh",
        agentKind: "agy",
        cwd: keelRepo.path,
        modelId: "gemini-helium-low",
        worktreeBranch: "feat/auth-refresh",
        worktreePath: keelRepo.path,
        repoId: keelRepo.id,
        repoName: keelRepo.name,
        prompt: "Implement silent 15m token rotation in src/auth/refresh.ts",
      });
      const agyHandleId = "agy-e2e-1";
      handleListeners.set(agyHandleId, (ev) => sm.recordWorkerEvent(agySess.id, ev));
      sm.attachWorkerHandle(agySess.id, fakeAgy, agyHandleId);
      sm.recordWorkerEvent(agySess.id, {
        type: "final",
        text: "Patched `src/auth/refresh.ts` with a **15m silent rotation window** (+8 -2). Ready for staging migration approval.",
      });
      sm.recordSessionActivity(agySess.id, { diffSummary: "+8 -2" });

      const piSess = sm.registerWorkerSession({
        taskId: tPi.id,
        title: "Review refresh diff",
        agentKind: "pi",
        cwd: keelRepo.path,
        modelId: "claude-sonnet-5",
        worktreeBranch: "review/auth-diff",
        worktreePath: keelRepo.path,
        repoId: keelRepo.id,
        repoName: keelRepo.name,
        prompt: "Verify refresh token expiry edge cases",
      });
      const piHandleId = "pi-e2e-1";
      handleListeners.set(piHandleId, (ev) => sm.recordWorkerEvent(piSess.id, ev));
      sm.attachWorkerHandle(piSess.id, fakePi, piHandleId);
      sm.recordSessionActivity(piSess.id, { diffSummary: "+2 -0" });

      keel.kernel.emit({
        eventId: `gh-${Date.now()}`,
        source: "github",
        type: "check_run.completed",
        entityKey: "github:magicalne/keel:ci",
        timestamp: Date.now(),
        payload: {
          repo: "magicalne/keel",
          checkRun: { name: "unit", conclusion: "success" },
          summary: "CI checks passed on feat/auth-refresh",
        },
      });

      keel.board.post({
        profileId: keel.profileId,
        rootTaskId: root.id,
        taskId: tAgy.id,
        authorId: "worker-agy",
        authorKind: "agent",
        kind: "mention",
        mentions: ["worker-pi"],
        text: "@worker-pi Token rotation patch ready in feat/auth-refresh. Tests green.",
      });
      keel.board.post({
        profileId: keel.profileId,
        rootTaskId: root.id,
        taskId: tAgy.id,
        authorId: "worker-pi",
        authorKind: "agent",
        kind: "finding",
        text: "Checked expiry edge case: recommend 15m TTL with silent renewal.",
      });

      const replyEntry = {
        id: `a-${Date.now() + 1}`,
        sessionId: "meta",
        role: "assistant" as const,
        text: "Launched two isolated workers under mission m-auth-1. agy owns the token refresh patch and pi will review once CI clears.",
        source: "text" as const,
        ts: Date.now() + 1,
        agentId: "meta",
        taskIds: [root.id],
        status: "final" as const,
      };
      persistAndProjectChat(keel.store, keel.projections, keel.profileId, replyEntry);
      keel.projections.setAgentStatus("dispatching", "dispatching 2 workers…");

      setTimeout(() => {
        keel.approvals.request({
          id: "apr-e2e-1",
          profileId: keel.profileId,
          taskId: tAgy.id,
          agentId: "worker-agy",
          toolName: "shell_exec",
          actionSummary: "Run database migration against staging?",
          payloadPreview: "bun run db:migrate --env staging",
        });
        keel.tasks.transition(tAgy.id, "waiting_approval", {
          lod0Summary: "awaiting approval for staging migration",
        });
        keel.projections.setAgentStatus("idle", "");
      }, 450);
    } else {
      const replyEntry = {
        id: `a-${Date.now() + 1}`,
        sessionId: "meta",
        role: "assistant" as const,
        text: `Meta noted: ${userText}`,
        source: "text" as const,
        ts: Date.now() + 1,
        agentId: "meta",
        status: "final" as const,
      };
      persistAndProjectChat(keel.store, keel.projections, keel.profileId, replyEntry);
      keel.projections.setAgentStatus("idle", "");
    }
    return { submissionId: `sub-${Date.now()}`, wait: async () => ({ status: "done" as const }) };
  },
  abort: async () => {},
  signal: async () => ({ status: "delivered" }),
  configure: async () => {},
  reset: async () => {},
  registerBeforeToolHook: () => {},
};

const keel = createKeel({
  profileId: "personal-ade",
  profileName: "Personal ADE",
  sqlitePath: join(dataDir, "keel.sqlite"),
  runtime,
  adapters: [fakePi, fakeAgy],
  workspaces: [
    {
      kind: "git-worktree",
      async acquire(opts) {
        return {
          kind: "git-worktree",
          id: opts.taskId,
          path: keelRepoDir,
          branch: `keel/${opts.taskId}`,
        };
      },
      async inspect(ref) {
        return { path: ref.path, branch: ref.branch, dirtyCount: 1, headSha: "91df8e3" };
      },
      async diff() {
        return {
          summary: "src/auth/refresh.ts · 1 file changed, +8 -2",
          patch: DEMO_PATCH,
          filesChanged: 1,
        };
      },
      async release() {},
    },
  ],
});
await keel.start();

// Restore workspaceRef paths on restart so Diff continues working seamlessly.
for (const t of keel.tasks.list({ profileId: keel.profileId })) {
  if (t.id === "t-agy-1" || t.id === "t-pi-1") {
    workspaceRefs.set(t.id, {
      kind: "git-worktree",
      id: t.id,
      path: keelRepoDir,
      branch: t.workspaceRef ?? "feat/auth-refresh",
    });
  }
}

const sessionManager = new SessionManager({
  dataDir,
  keel,
  hostConfig,
  metaModel: { provider: "anthropic", modelId: "claude-sonnet-5" },
  repoRegistry,
  workspaceRefs,
  getAdapter: (kind) => (kind === "pi" ? fakePi : kind === "agy" ? fakeAgy : undefined),
  onChange: () => daemonRef?.broadcastSnapshot(),
});
sessionManagerRef = sessionManager;

// Re-attach deterministic handle for persisted worker session across daemon restarts.
const existingAgySess = sessionManager.get("sess-t-agy-1");
if (existingAgySess) {
  const hid = "agy-e2e-restored";
  handleListeners.set(hid, (ev) => sessionManager.recordWorkerEvent(existingAgySess.id, ev));
  sessionManager.attachWorkerHandle(existingAgySess.id, fakeAgy, hid);
}

const apiRepo = repoRegistry.list().find((r) => r.name === "api-gateway");
const keelRepo = repoRegistry.list().find((r) => r.name === "keel");
if (apiRepo) {
  const bot = sessionManager.getOrCreateRepoBot(apiRepo);
  if (!bot.lastMessagePreview) {
    sessionManager.recordSessionActivity(bot.id, {
      preview: "Rate limiter middleware tests passing",
    });
  }
}
if (keelRepo) {
  const bot = sessionManager.getOrCreateRepoBot(keelRepo);
  if (!bot.lastMessagePreview) {
    sessionManager.recordSessionActivity(bot.id, {
      preview: "Core protocol vectors verified",
    });
  }
}

const sidecar = await startVoiceSidecar({ token, fake: true });

const daemon = new KeelDaemon({
  keel,
  token,
  machine: "dev-linux",
  dataDir,
  hostConfig,
  repoRegistry,
  sessionManager,
  writePairJson: false,
  workspaceRefs,
  modelCatalog: {
    agents: [
      {
        kind: "agy",
        label: "Antigravity CLI",
        available: true,
        defaultModel: "gemini-helium-low",
      },
      {
        kind: "pi",
        label: "Pi Coding Agent",
        available: true,
        defaultModel: "anthropic/claude-sonnet-5",
      },
    ],
    models: [
      {
        provider: "anthropic",
        id: "claude-sonnet-5",
        label: "Claude Sonnet 5",
        agentKind: "pi-durable",
      },
      {
        provider: "anthropic",
        id: "claude-haiku-4-5",
        label: "Claude Haiku 4.5",
        agentKind: "pi-durable",
      },
      {
        provider: "agy",
        id: "gemini-helium-low",
        label: "Gemini Helium (Low)",
        agentKind: "agy",
      },
    ],
  },
  voice: {
    url: () => sidecar.url,
    ready: () => true,
  },
});
daemonRef = daemon;

keel.kernel.onEvent((ev) => {
  if (ev.source === "keel.governance" && ev.type === "approval.resolved") {
    const apr = ev.payload.approval as { id: string; status: string; taskId?: string };
    if (apr.status === "approved" && apr.taskId) {
      keel.tasks.transition(apr.taskId, "done", { lod0Summary: "migration applied · PR ready" });
      if (keel.tasks.get("t-pi-1")) {
        keel.tasks.transition("t-pi-1", "done", { lod0Summary: "review approved" });
      }
      if (keel.tasks.get("m-auth-1")) {
        keel.tasks.transition("m-auth-1", "done", { lod0Summary: "all 2 workers finished" });
      }
      keel.projections.setAgentStatus("idle", "");
    }
  }
});

await daemon.listen(port, "0.0.0.0");
console.log(`DEMO_DAEMON_READY http://127.0.0.1:${port}/?pair=${token}`);

const shutdown = () => {
  setTimeout(() => process.exit(0), 300).unref();
  void (async () => {
    await daemon.close();
    await sidecar.close();
    await keel.stop();
    process.exit(0);
  })();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
