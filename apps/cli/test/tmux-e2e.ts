/**
 * Automated PTY / tmux E2E verification for the uniform pi-style inline scrollback CLI.
 * Tests:
 *   - 80x24 compact layout (welcome, live `/` autocomplete, inline QR fallback, approval Ctrl+Y)
 *   - 140x40 wide layout (modal QR overlay + Esc, `/model` picker, `/review` diff, `/theme`)
 *   - Unified ADE (`keel <workspace> --host 127.0.0.1 --port <ephemeral> --no-voice`):
 *     `/import`, `/switch`, `/review`, `/ship commit`, clean `/quit` shutdown
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createKeel } from "@keel/core";
import { KeelDaemon, SessionManager, loadOrCreateHostConfig } from "@keel/daemon";
import { RepoRegistry } from "@keel/workspace-worktree";

function saveSnap(name: string, content: string): void {
  const dir = process.env.KEEL_CLI_SNAP_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), content, "utf8");
}

function tmux(...args: string[]): string {
  return execFileSync("tmux", args, { encoding: "utf8" });
}

async function waitForPane(session: string, pattern: string, timeoutMs = 8000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const out = tmux("capture-pane", "-t", session, "-p");
    if (out.includes(pattern)) return out;
    await Bun.sleep(150);
  }
  return tmux("capture-pane", "-t", session, "-p");
}

function makeTempGitRepo(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@keel.local"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Keel Test"], { cwd: dir });
  writeFileSync(join(dir, "README.md"), "# demo\nline one\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir });
  return dir;
}

async function allocPort(): Promise<number> {
  return new Promise<number>((res, rej) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      if (!addr || typeof addr === "string") {
        s.close();
        rej(new Error("failed to allocate port"));
        return;
      }
      const p = addr.port;
      s.close(() => res(p));
    });
  });
}

async function runPiAttachTest(cols: number, rows: number): Promise<void> {
  const session = `keel-pi-${cols}x${rows}-${Date.now()}`;
  const wsDir = mkdtempSync(join(tmpdir(), "keel-pi-ws-"));
  const dataDir = mkdtempSync(join(tmpdir(), "keel-pi-data-"));
  const repoDir = makeTempGitRepo("keel-pi-repo-");
  writeFileSync(join(repoDir, "README.md"), "# demo\nline two\n");

  const hostConfig = loadOrCreateHostConfig(dataDir);
  const repoRegistry = new RepoRegistry({ dataDir, workspaceDir: wsDir });
  const demoRepo = await repoRegistry.importRepo(repoDir, { alias: "demo", activate: true });

  const keel = createKeel({ profileId: "personal-ade", sqlitePath: ":memory:" });
  await keel.start();
  const apr = keel.approvals.request({
    id: "apr-cli-1",
    profileId: "personal-ade",
    agentId: "worker-agy",
    toolName: "shell_exec",
    actionSummary: "Run migration?",
    payloadPreview: "echo migrate",
  });

  const daemonRef: { current?: KeelDaemon } = {};
  const sessionManager = new SessionManager({
    dataDir,
    keel,
    hostConfig,
    metaModel: { provider: "anthropic", modelId: "claude-haiku-4-5" },
    repoRegistry,
    onChange: () => daemonRef.current?.broadcastSnapshot(),
  });
  const wtSess = sessionManager.registerWorkerSession({
    taskId: "t-cli-wt-1",
    title: "Implement token refresh",
    agentKind: "agy",
    cwd: repoDir,
    modelId: "gemini-helium-low",
    worktreeBranch: "feat/auth-refresh",
    worktreePath: repoDir,
    repoId: demoRepo.id,
    repoName: demoRepo.name,
    prompt: "Implement token refresh",
  });
  sessionManager.recordSessionActivity(wtSess.id, {
    diffSummary: "+8 -2",
    unreadDelta: 1,
  });
  const daemon = new KeelDaemon({
    keel,
    token: "cli-test-token",
    machine: "test-pc",
    dataDir,
    hostConfig,
    repoRegistry,
    sessionManager,
    writePairJson: false,
    modelCatalog: {
      agents: [
        {
          kind: "pi",
          label: "Pi Coding Agent",
          available: true,
          defaultModel: "anthropic/claude-haiku-4-5",
        },
        {
          kind: "agy",
          label: "Antigravity CLI",
          available: true,
          defaultModel: "gemini-helium-low",
        },
      ],
      models: [
        {
          provider: "anthropic",
          id: "claude-haiku-4-5",
          label: "Claude Haiku 4.5",
          agentKind: "pi-durable",
        },
        {
          provider: "anthropic",
          id: "claude-sonnet-5",
          label: "Claude Sonnet 5",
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
    onChat: async (text) => {
      const activeId = sessionManager.getActiveId();
      const userEntry = {
        id: `u-${Date.now()}`,
        sessionId: activeId,
        role: "user" as const,
        text,
        source: "text" as const,
        ts: Date.now(),
        status: "final" as const,
      };
      keel.store.upsertChatEntry("personal-ade", userEntry);
      keel.projections.publish({ type: "chat_final", entry: userEntry });
      const replyId = `a-${Date.now()}`;
      keel.projections.publish({
        type: "chat_delta",
        id: replyId,
        delta: "**Ack:** ",
        role: "assistant",
        agentId: activeId === "meta" ? "meta" : "agy",
        sessionId: activeId,
      });
      keel.projections.publish({
        type: "chat_delta",
        id: replyId,
        delta: text,
        role: "assistant",
        agentId: activeId === "meta" ? "meta" : "agy",
        sessionId: activeId,
      });
      if (activeId !== "meta") {
        sessionManager.recordWorkerEvent(activeId, {
          type: "final",
          text: `**Ack:** ${text}`,
        });
      } else {
        const reply = {
          id: replyId,
          sessionId: activeId,
          role: "assistant" as const,
          text: `**Ack:** ${text}`,
          source: "text" as const,
          ts: Date.now(),
          agentId: "meta",
          status: "final" as const,
        };
        keel.store.upsertChatEntry("personal-ade", reply);
        keel.projections.publish({ type: "chat_final", entry: reply });
      }
    },
  });
  daemonRef.current = daemon;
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
      // older tmux
    }

    const boot = await waitForPane(session, "Keel ADE");
    if (!boot.includes("Keel ADE") || !boot.includes("Run migration?")) {
      throw new Error(`Boot frame missing banner or approval at ${cols}x${rows}:\n${boot}`);
    }
    saveSnap(`cli-${cols}x${rows}-01-boot.txt`, boot);

    // 1. Live `/` autocomplete popup
    tmux("send-keys", "-t", session, "/");
    const acPane = await waitForPane(session, "Show scannable Android");
    if (!acPane.includes("pair") || !acPane.includes("model")) {
      throw new Error(`Autocomplete popup missing commands at ${cols}x${rows}:\n${acPane}`);
    }
    saveSnap(`cli-${cols}x${rows}-02-slash-ac.txt`, acPane);
    tmux("send-keys", "-t", session, "Escape");
    await Bun.sleep(100);
    tmux("send-keys", "-t", session, "BSpace");
    await Bun.sleep(100);

    // 1b. Live `@` repo bot autocomplete popup
    tmux("send-keys", "-t", session, "@");
    const atPane = await waitForPane(session, "@demo [repo]");
    if (!atPane.includes("@demo [repo]") || !atPane.includes("@meta [coordinator]")) {
      throw new Error(`@ autocomplete missing repo bots at ${cols}x${rows}:\n${atPane}`);
    }
    saveSnap(`cli-${cols}x${rows}-03-at-ac.txt`, atPane);
    tmux("send-keys", "-t", session, "Escape");
    await Bun.sleep(100);
    tmux("send-keys", "-t", session, "BSpace");
    await Bun.sleep(100);

    // 2. Quick approve with Ctrl+Y
    tmux("send-keys", "-t", session, "C-y");
    for (let i = 0; i < 30 && keel.approvals.get(apr.id)?.status !== "approved"; i++) {
      await Bun.sleep(50);
    }
    if (keel.approvals.get(apr.id)?.status !== "approved") {
      throw new Error(`Approval did not resolve on Ctrl+Y at ${cols}x${rows}`);
    }

    // 3. `/pair` renders a scannable QR code (half-block glyphs)
    tmux("send-keys", "-t", session, "/pair", "Enter");
    const qrPane = await waitForPane(session, "?pair=");
    if (!qrPane.includes("?pair=") || !/[▄▀█]/.test(qrPane) || !qrPane.includes("Pair Android")) {
      throw new Error(`/pair missing QR code at ${cols}x${rows}:\n${qrPane}`);
    }
    saveSnap(`cli-${cols}x${rows}-04-pair-qr.txt`, qrPane);
    if (rows >= 28) {
      tmux("send-keys", "-t", session, "Escape");
      await Bun.sleep(150);
    }

    // 3b. Ctrl+K opens tabbed Active | Repos switcher
    tmux("send-keys", "-t", session, "C-k");
    const treePane = await waitForPane(session, "Chats & Worktree Tree");
    if (
      !treePane.includes("Chats & Worktree Tree") ||
      !treePane.includes("Active (") ||
      !treePane.includes("Repos (") ||
      !treePane.includes("Meta Coordinator") ||
      !treePane.includes("feat/auth-refresh")
    ) {
      throw new Error(`Ctrl+K Active tab missing expected items at ${cols}x${rows}:\n${treePane}`);
    }
    saveSnap(`cli-${cols}x${rows}-05-active-picker.txt`, treePane);

    // Tab switches to Repos view showing demo #main + indented ↳ feat/auth-refresh (no + New worktree spam row)
    tmux("send-keys", "-t", session, "Tab");
    const reposPane = await waitForPane(session, "demo  #main");
    if (
      !reposPane.includes("demo  #main") ||
      !reposPane.includes("↳") ||
      !reposPane.includes("feat/auth-refresh") ||
      reposPane.includes("New worktree in demo")
    ) {
      throw new Error(`Ctrl+K Repos tab layout mismatch at ${cols}x${rows}:\n${reposPane}`);
    }
    saveSnap(`cli-${cols}x${rows}-05b-repos-picker.txt`, reposPane);

    // Select `↳ feat/auth-refresh` (demo #main -> feat/auth-refresh)
    tmux("send-keys", "-t", session, "Down", "Enter");
    const wtPane = await waitForPane(session, "feat/auth-refresh");
    if (!wtPane.includes("Cut into") || !wtPane.includes("Ctrl+B back")) {
      throw new Error(`Worktree cut-in missing divider or lineage at ${cols}x${rows}:\n${wtPane}`);
    }
    saveSnap(`cli-${cols}x${rows}-06-worktree-chat.txt`, wtPane);

    // Steer worker in worktree chat, then pop back to Meta with Ctrl+B
    tmux("send-keys", "-t", session, "add unit test", "Enter");
    await waitForPane(session, "Ack: add unit test");
    tmux("send-keys", "-t", session, "C-b");
    const backMetaPane = await waitForPane(session, "Returned to Meta");
    if (!backMetaPane.includes("Returned to Meta") || !backMetaPane.includes("Meta")) {
      throw new Error(
        `Ctrl+B did not return to Meta with divider at ${cols}x${rows}:\n${backMetaPane}`,
      );
    }
    saveSnap(`cli-${cols}x${rows}-07-back-meta.txt`, backMetaPane);

    // Ctrl+G 1-keystroke cut back into worktree, then /back to Meta
    tmux("send-keys", "-t", session, "C-g");
    const cutAgain = await waitForPane(session, "Cut into");
    if (!cutAgain.includes("feat/auth-refresh")) {
      throw new Error(`Ctrl+G did not cut into worktree at ${cols}x${rows}:\n${cutAgain}`);
    }
    tmux("send-keys", "-t", session, "/back", "Enter");
    await waitForPane(session, "Returned to Meta");

    // 4. `/model` picker selects pi-durable Sonnet and updates footer
    if (cols >= 110) {
      tmux("send-keys", "-t", session, "/model", "Enter");
      const mPane = await waitForPane(session, "Select Model");
      if (!mPane.includes("Select Model")) {
        throw new Error(`/model picker did not open:\n${mPane}`);
      }
      saveSnap(`cli-${cols}x${rows}-08-model.txt`, mPane);
      tmux("send-keys", "-t", session, "Down", "Enter");
      const afterModel = await waitForPane(session, "anthropic/claude-sonnet-5");
      if (!afterModel.includes("anthropic/claude-sonnet-5")) {
        throw new Error(`Model footer did not update:\n${afterModel}`);
      }

      // 5. `/review` renders structured diff
      tmux("send-keys", "-t", session, "/review", "Enter");
      const rPane = await waitForPane(session, "README.md");
      if (!rPane.includes("README.md") || !rPane.includes("line two")) {
        throw new Error(`/review diff missing file or change:\n${rPane}`);
      }
      saveSnap(`cli-${cols}x${rows}-09-review.txt`, rPane);
      tmux("send-keys", "-t", session, "Escape");
      await Bun.sleep(150);
    }

    // 6. Send chat message and verify streamed Markdown reply renders ONCE with header
    tmux("send-keys", "-t", session, "hello keel", "Enter");
    const chatPane = await waitForPane(session, "Ack: hello keel");
    const occurrences = chatPane.split("Ack: hello keel").length - 1;
    if (occurrences !== 1 || !chatPane.includes("◆ meta")) {
      throw new Error(
        `Streamed chat reply duplicated or missing header (count=${occurrences}) at ${cols}x${rows}:\n${chatPane}`,
      );
    }

    // 7. `/help` shows Keyboard Shortcuts & Voice Mode guide
    if (cols >= 110) {
      tmux("send-keys", "-t", session, "/help", "Enter");
      const hPane = await waitForPane(session, "VOICE MODE");
      if (
        !hPane.includes("Ctrl+T") ||
        !hPane.includes("Ctrl+K") ||
        !hPane.includes("Ctrl+G") ||
        !hPane.includes("Ctrl+B") ||
        !hPane.includes("KEYBOARD SHORTCUTS")
      ) {
        throw new Error(`/help missing shortcuts or voice mode:\n${hPane}`);
      }
      saveSnap(`cli-${cols}x${rows}-10-help.txt`, hPane);
      tmux("send-keys", "-t", session, "Escape");
      await Bun.sleep(120);

      // 8. Bare `/import` opens PathPromptOverlay with directory autocomplete
      tmux("send-keys", "-t", session, "/import", "Enter");
      const pPane = await waitForPane(session, "Import Git Repository");
      if (!pPane.includes("Tab complete")) {
        throw new Error(`/import did not open PathPromptOverlay:\n${pPane}`);
      }
      tmux("send-keys", "-t", session, "Escape");
      await Bun.sleep(120);
    }

    tmux("send-keys", "-t", session, "/quit", "Enter");
    console.log(`PASS pi-style CLI E2E at ${cols}x${rows}`);
  } finally {
    try {
      tmux("kill-session", "-t", session);
    } catch {
      // exited
    }
    await daemon.close();
    await keel.stop();
    rmSync(wsDir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  }
}

async function runUnifiedAdeE2e(): Promise<void> {
  const port = await allocPort();
  const wsDir = mkdtempSync(join(tmpdir(), "keel-ade-ws-"));
  const dataDir = mkdtempSync(join(tmpdir(), "keel-ade-data-"));
  const repoDir = makeTempGitRepo("keel-ade-repo-");
  const session = `keel-ade-140x40-${Date.now()}`;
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
      // older tmux
    }

    await waitForPane(session, "Keel ADE", 10_000);

    // Import repo and verify footer updates
    tmux("send-keys", "-t", session, `/import ${repoDir} demo-repo`, "Enter");
    const afterImport = await waitForPane(session, "demo-repo:main", 8000);
    if (!afterImport.includes("demo-repo:main")) {
      throw new Error(`Unified ADE footer missing imported repo:\n${afterImport}`);
    }

    // Modify file, review diff, and commit via /ship
    writeFileSync(join(repoDir, "README.md"), "# demo\nline updated\n");
    tmux("send-keys", "-t", session, "/review", "Enter");
    const revPane = await waitForPane(session, "line updated", 6000);
    if (!revPane.includes("line updated")) {
      throw new Error(`Unified ADE /review missing change:\n${revPane}`);
    }
    tmux("send-keys", "-t", session, "Escape");
    await Bun.sleep(150);

    tmux("send-keys", "-t", session, "/ship commit update readme", "Enter");
    const shipPane = await waitForPane(session, "ship (commit)", 8000);
    if (!shipPane.includes("ship (commit)")) {
      throw new Error(`Unified ADE /ship commit did not complete:\n${shipPane}`);
    }

    // `/pair` displays real QR overlay inside unified ADE
    tmux("send-keys", "-t", session, "/pair", "Enter");
    const qrPane = await waitForPane(session, "Pair Android", 6000);
    if (!qrPane.includes("Pair Android") || !/[▄▀█]/.test(qrPane)) {
      throw new Error(`Unified ADE /pair missing QR code:\n${qrPane}`);
    }
    tmux("send-keys", "-t", session, "Escape");
    await Bun.sleep(150);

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
      // exited
    }
    rmSync(wsDir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  }
}

await runPiAttachTest(80, 24);
await runPiAttachTest(140, 40);
await runUnifiedAdeE2e();
