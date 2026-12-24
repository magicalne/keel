/**
 * Layer 5-CLI Automated PTY / tmux Visual & Interaction Test.
 * Verifies:
 *   - 80x24 compact tabbed workspace ([1] Now [2] Talk [3] Feed)
 *   - 140x40 wide 2-column split workspace (Left Talk | Right Now Deck)
 */

import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { type WorkspaceRef, createKeel } from "@keel/core";
import { KeelDaemon } from "@keel/daemon";

const DEMO_PATCH = `diff --git a/src/auth/refresh.ts b/src/auth/refresh.ts
index 4c1b22a..91df8e3 100644
--- a/src/auth/refresh.ts
+++ b/src/auth/refresh.ts
@@ -18,6 +18,8 @@ export async function rotateSession(token: string) {
-  const ttlSeconds = 3600;
-  return issueToken(token, { ttlSeconds });
+  const ttlSeconds = 900;
+  const ok = await verifyRefreshWindow(token);
+  if (!ok) throw new Error("expired");
+  return issueToken(token, { ttlSeconds, rotate: true });
 }`;

function tmux(...args: string[]): string {
  return execFileSync("tmux", args, { encoding: "utf8" });
}

async function waitForPane(session: string, pattern: string, timeoutMs = 6000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const out = tmux("capture-pane", "-t", session, "-p");
    if (out.includes(pattern)) return out;
    await Bun.sleep(150);
  }
  return tmux("capture-pane", "-t", session, "-p");
}

async function runSize(cols: number, rows: number): Promise<void> {
  const session = `keel-cli-${cols}x${rows}-${Date.now()}`;
  const workspaceRefs = new Map<string, WorkspaceRef>();
  const keel = createKeel({
    profileId: "personal-ade",
    sqlitePath: ":memory:",
    workspaces: [
      {
        kind: "git-worktree",
        async acquire(opts) {
          return {
            kind: "git-worktree",
            id: opts.taskId,
            path: `/tmp/${opts.taskId}`,
            branch: `keel/${opts.taskId}`,
          };
        },
        async inspect(ref) {
          return { path: ref.path, branch: ref.branch, dirtyCount: 1, headSha: "91df8e3" };
        },
        async diff() {
          return {
            summary: "src/auth/refresh.ts · 1 file changed, +4 -2",
            patch: DEMO_PATCH,
            filesChanged: 1,
          };
        },
        async release() {},
      },
    ],
  });
  await keel.start();

  const root = keel.tasks.createTask({
    id: "m-demo",
    profileId: "personal-ade",
    title: "Refactor auth refresh",
    adapterKind: "meta",
    status: "running",
    lod0Summary: "2 workers active",
  });
  const child = keel.tasks.createTask({
    id: "t-agy-1",
    parentTaskId: root.id,
    profileId: "personal-ade",
    title: "Implement refresh",
    assignedAgentId: "worker-agy",
    adapterKind: "agy",
    workspaceRef: "keel/t-agy-1",
    status: "running",
    lod0Summary: "editing src/auth.ts",
  });
  workspaceRefs.set(child.id, {
    kind: "git-worktree",
    id: child.id,
    path: `/tmp/${child.id}`,
    branch: "keel/t-agy-1",
  });
  keel.board.post({
    profileId: "personal-ade",
    rootTaskId: root.id,
    taskId: child.id,
    authorId: "worker-agy",
    authorKind: "agent",
    kind: "mention",
    mentions: ["worker-pi"],
    text: "@worker-pi ready for review",
  });
  keel.kernel.emit({
    eventId: "gh-ci-1",
    source: "github",
    type: "check_run.completed",
    entityKey: "github:keel/ci",
    timestamp: Date.now(),
    payload: { repo: "magicalne/keel", checkRun: { conclusion: "success" } },
  });
  const apr = keel.approvals.request({
    id: "apr-cli-1",
    profileId: "personal-ade",
    taskId: child.id,
    agentId: "worker-agy",
    toolName: "shell_exec",
    actionSummary: "Run staging migration?",
    payloadPreview: "bun run migrate",
  });

  const daemon = new KeelDaemon({
    keel,
    token: "cli-test-token",
    machine: "test-pc",
    writePairJson: false,
    workspaceRefs,
    onChat: async (text) => {
      keel.projections.publish({
        type: "chat_final",
        entry: {
          id: `u-${Date.now()}`,
          role: "user",
          text,
          source: "text",
          ts: Date.now(),
          status: "final",
        },
      });
      keel.projections.publish({
        type: "chat_final",
        entry: {
          id: `a-${Date.now()}`,
          role: "assistant",
          text: `Acknowledged: ${text}`,
          source: "text",
          ts: Date.now(),
          agentId: "meta",
          status: "final",
        },
      });
    },
  });
  const pair = await daemon.listen(0, "127.0.0.1");
  const cliPath = resolve("apps/cli/src/index.ts");

  try {
    tmux(
      "new-session",
      "-d",
      "-x",
      String(cols),
      "-y",
      String(rows),
      "-s",
      session,
      `stty cols ${cols} rows ${rows}; COLUMNS=${cols} LINES=${rows} bun run ${cliPath} attach --url ws://127.0.0.1:${pair.port}/ws --token cli-test-token`,
    );
    try {
      tmux("resize-window", "-t", session, "-x", String(cols), "-y", String(rows));
    } catch {
      // older tmux fallback
    }

    const initial = await waitForPane(session, "NEEDS DECISION");
    if (
      !initial.includes("Keel") ||
      !initial.includes("NEEDS DECISION") ||
      !initial.includes("MISSIONS")
    ) {
      throw new Error(`Initial ${cols}x${rows} frame missing Now Deck sections:\n${initial}`);
    }
    if (cols >= 110 && !initial.includes("│")) {
      throw new Error(`Wide ${cols}x${rows} frame missing 2-column split divider:\n${initial}`);
    }

    tmux("send-keys", "-t", session, "y");
    await waitForPane(session, "Approved apr-cli-1");
    for (let i = 0; i < 30 && keel.approvals.get(apr.id)?.status !== "approved"; i++) {
      await Bun.sleep(50);
    }
    if (keel.approvals.get(apr.id)?.status !== "approved") {
      throw new Error("Approval did not resolve on 'y'");
    }

    tmux("send-keys", "-t", session, "status check", "Enter");
    const afterChat = await waitForPane(session, "Acknowledged: status check");
    if (!afterChat.includes("Acknowledged: status check")) {
      throw new Error(`Chat echo missing:\n${afterChat}`);
    }

    tmux("send-keys", "-t", session, "/feed", "Enter");
    const feedPane = await waitForPane(session, "github");
    if (!feedPane.includes("github")) {
      throw new Error(`Feed missing webhook:\n${feedPane}`);
    }

    tmux("send-keys", "-t", session, "/inspect t-agy-1", "Enter");
    const inspectPane = await waitForPane(session, "src/auth/refresh.ts");
    if (!inspectPane.includes("src/auth/refresh.ts")) {
      throw new Error(`Inspect missing diff:\n${inspectPane}`);
    }

    tmux("send-keys", "-t", session, "/theme porcelain", "Enter");
    const lightPane = await waitForPane(session, "Theme: porcelain");
    if (!lightPane.includes("Theme: porcelain")) {
      throw new Error(`Theme switch failed:\n${lightPane}`);
    }

    tmux("send-keys", "-t", session, "/pair", "Enter");
    const pairPane = await waitForPane(session, "PAIR http://");
    if (!pairPane.includes("PAIR http://")) {
      throw new Error(`Pair command missing URL:\n${pairPane}`);
    }

    for (const line of pairPane.split("\n")) {
      if (line.length > cols + 2) {
        throw new Error(`Line overflow at ${cols}x${rows} (len=${line.length}): ${line}`);
      }
    }

    tmux("send-keys", "-t", session, "/quit", "Enter");
    console.log(`PASS tmux CLI E2E at ${cols}x${rows}`);
  } finally {
    try {
      tmux("kill-session", "-t", session);
    } catch {
      // already exited
    }
    await daemon.close();
    await keel.stop();
  }
}

await runSize(80, 24);
await runSize(140, 40);
