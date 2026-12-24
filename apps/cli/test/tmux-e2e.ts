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

async function runUnifiedAdeE2e(): Promise<void> {
  const { existsSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { createServer } = await import("node:net");
  const { tmpdir } = await import("node:os");
  const { basename, join } = await import("node:path");

  const port = await new Promise<number>((res, rej) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      if (!addr || typeof addr === "string") {
        s.close();
        rej(new Error("failed to allocate ephemeral port"));
        return;
      }
      const p = addr.port;
      s.close(() => res(p));
    });
  });

  const wsDir = mkdtempSync(join(tmpdir(), "keel-ade-ws-"));
  const dataDir = mkdtempSync(join(tmpdir(), "keel-ade-data-"));
  const repoDir = mkdtempSync(join(tmpdir(), "keel-ade-repo-"));
  const session = `keel-ade-140x40-${Date.now()}`;

  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "test@keel.local"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Keel Test"], { cwd: repoDir });
  writeFileSync(join(repoDir, "README.md"), "# demo\n");
  execFileSync("git", ["add", "."], { cwd: repoDir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir });

  const cliPath = resolve("apps/cli/src/index.ts");
  try {
    tmux(
      "new-session",
      "-d",
      "-x",
      "140",
      "-y",
      "40",
      "-s",
      session,
      `stty cols 140 rows 40; COLUMNS=140 LINES=40 KEEL_DIR=${dataDir} bun run ${cliPath} ${wsDir} --host 127.0.0.1 --port ${port} --no-voice`,
    );
    try {
      tmux("resize-window", "-t", session, "-x", "140", "-y", "40");
    } catch {
      // older tmux fallback
    }

    const wsBase = basename(wsDir);
    const bootPane = await waitForPane(session, wsBase, 10_000);
    if (!bootPane.includes(wsBase)) {
      throw new Error(`Unified ADE missing workspace basename '${wsBase}':\n${bootPane}`);
    }

    tmux("send-keys", "-t", session, `/import ${repoDir} demo-repo`, "Enter");
    const afterImport = await waitForPane(session, "demo-repo", 8000);
    if (!afterImport.includes("demo-repo")) {
      throw new Error(`Unified ADE header did not update after /import:\n${afterImport}`);
    }

    tmux("send-keys", "-t", session, "/repos", "Enter");
    const reposPane = await waitForPane(session, "demo-repo (main)", 6000);
    if (!reposPane.includes("demo-repo (main)")) {
      throw new Error(`Unified ADE /repos missing active repo:\n${reposPane}`);
    }

    tmux("send-keys", "-t", session, "/pair", "Enter");
    const pairPane = await waitForPane(session, "PAIR http://", 6000);
    if (!pairPane.includes("PAIR http://")) {
      throw new Error(`Unified ADE /pair missing URL:\n${pairPane}`);
    }

    tmux("send-keys", "-t", session, "/quit", "Enter");
    let closed = false;
    for (let i = 0; i < 40; i++) {
      try {
        await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(200) });
        await Bun.sleep(100);
      } catch {
        closed = true;
        break;
      }
    }
    if (!closed) {
      throw new Error(`Embedded daemon on port ${port} did not shut down after /quit`);
    }
    if (!existsSync(join(dataDir, "repos.json"))) {
      throw new Error("Expected repos.json to be persisted in KEEL_DIR");
    }
    console.log("PASS tmux unified ADE E2E at 140x40");
  } finally {
    try {
      tmux("kill-session", "-t", session);
    } catch {
      // already exited
    }
    rmSync(wsDir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  }
}

await runUnifiedAdeE2e();
