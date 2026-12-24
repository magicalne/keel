/**
 * Deterministic demo daemon for Android headless emulator E2E & screenshot audit.
 * Showcases grouped missions (agy + pi), real unified diff, GitHub webhook feed,
 * collaboration board @mentions, approval decisions, and voice-sidecar proxy.
 */

import { join } from "node:path";
import { type WorkspaceRef, createKeel } from "@keel/core";
import { KeelDaemon } from "@keel/daemon";
import { startVoiceSidecar } from "@keel/voice-sidecar";

const dataDir = process.env.KEEL_E2E_DIR || "/tmp/keel-android-e2e";
const port = Number(process.env.KEEL_E2E_PORT || 8792);
const token = process.env.KEEL_E2E_TOKEN || "e2e-pair-token";

const DEMO_PATCH = `diff --git a/src/auth/refresh.ts b/src/auth/refresh.ts
index 4c1b22a..91df8e3 100644
--- a/src/auth/refresh.ts
+++ b/src/auth/refresh.ts
@@ -18,11 +18,18 @@ export async function rotateSession(token: string) {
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

const workspaceRefs = new Map<string, WorkspaceRef>();

const keel = createKeel({
  profileId: "personal-ade",
  profileName: "Personal ADE",
  sqlitePath: join(dataDir, "keel.sqlite"),
  workspaces: [
    {
      kind: "git-worktree",
      async acquire(opts) {
        return { kind: "git-worktree", id: opts.taskId, path: `/tmp/${opts.taskId}`, branch: `keel/${opts.taskId}` };
      },
      async inspect(ref) {
        return { path: ref.path, branch: ref.branch, dirtyCount: 2, headSha: "91df8e3" };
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

const sidecar = await startVoiceSidecar({ token, fake: true });

const daemon = new KeelDaemon({
  keel,
  token,
  machine: "dev-linux",
  writePairJson: false,
  workspaceRefs,
  voice: {
    url: () => sidecar.url,
    ready: () => true,
  },
  onChat: async (text, source) => {
    const userId = `u-${Date.now()}`;
    const userEntry = { id: userId, role: "user" as const, text, source, ts: Date.now(), status: "final" as const };
    keel.store.upsertChatEntry(keel.profileId, userEntry);
    keel.projections.publish({ type: "chat_final", entry: userEntry });

    const lower = text.toLowerCase();
    if (lower.includes("spawn") || lower.includes("auth") || lower.includes("fix")) {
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
        workspaceRef: "keel/t-agy-1",
        status: "running",
        lod0Summary: "editing src/auth/refresh.ts (+8 -2)",
      });
      workspaceRefs.set(tAgy.id, {
        kind: "git-worktree",
        id: tAgy.id,
        path: `/tmp/${tAgy.id}`,
        branch: "keel/t-agy-1",
      });
      keel.tasks.createTask({
        id: "t-pi-1",
        parentTaskId: root.id,
        profileId: keel.profileId,
        title: "Review refresh diff",
        assignedAgentId: "worker-pi",
        adapterKind: "pi",
        workspaceRef: "keel/t-pi-1",
        status: "waiting_signal",
        lod0Summary: "awaiting @mention from worker-agy",
      });

      keel.kernel.emit({
        eventId: `gh-${Date.now()}`,
        source: "github",
        type: "check_run.completed",
        entityKey: "github:magicalne/keel:ci",
        timestamp: Date.now(),
        payload: {
          repo: "magicalne/keel",
          checkRun: { name: "unit", conclusion: "success" },
          summary: "CI checks passed on keel/t-agy-1",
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
        text: "@worker-pi Token rotation patch ready in keel/t-agy-1. Tests green.",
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
        role: "assistant" as const,
        text: "Launched two isolated workers under mission m-auth-1. agy owns the token refresh patch and pi will review once CI clears.",
        source: "text" as const,
        ts: Date.now() + 1,
        agentId: "meta",
        taskIds: [root.id],
        status: "final" as const,
      };
      keel.store.upsertChatEntry(keel.profileId, replyEntry);
      keel.projections.publish({ type: "chat_final", entry: replyEntry });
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
      }, 450);
    }
  },
});

keel.kernel.onEvent((ev) => {
  if (ev.source === "keel.governance" && ev.type === "approval.resolved") {
    const apr = ev.payload.approval as { id: string; status: string; taskId?: string };
    if (apr.status === "approved" && apr.taskId) {
      keel.tasks.transition(apr.taskId, "done", { lod0Summary: "migration applied · PR ready" });
      if (keel.tasks.get("t-pi-1")) keel.tasks.transition("t-pi-1", "done", { lod0Summary: "review approved" });
      if (keel.tasks.get("m-auth-1")) keel.tasks.transition("m-auth-1", "done", { lod0Summary: "all 2 workers finished" });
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
