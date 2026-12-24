#!/usr/bin/env bun
/**
 * Interactive Keel PC CLI (`keel`, `keel serve`, `keel pair`, `keel status`, `keel attach`).
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { keelDir, startPersonalDaemon } from "@keel/daemon";
import type { ClientCommand, PairInfo, ServerProjectionEvent, StateSnapshot } from "@keel/protocol";
import qrcode from "qrcode";
import { WebSocket } from "ws";
import { type TuiState, renderFrame } from "./renderer.ts";
import { runSetupVoice } from "./setup-voice.ts";
import { CLI_THEMES, THEME_ORDER } from "./themes.ts";

function loadSavedConnection(urlArg?: string, tokenArg?: string): { url: string; token: string } {
  if (urlArg && tokenArg) return { url: urlArg, token: tokenArg };
  const dir = keelDir();
  const pairPath = join(dir, "pair.json");
  if (existsSync(pairPath)) {
    const pair = JSON.parse(readFileSync(pairPath, "utf8")) as PairInfo;
    return {
      url: urlArg ?? `ws://127.0.0.1:${pair.port}/ws`,
      token: tokenArg ?? pair.token,
    };
  }
  const cfgPath = join(dir, "config.json");
  if (existsSync(cfgPath)) {
    const cfg = JSON.parse(readFileSync(cfgPath, "utf8")) as { token: string };
    return {
      url: urlArg ?? "ws://127.0.0.1:8790/ws",
      token: tokenArg ?? cfg.token,
    };
  }
  throw new Error(
    "No Keel daemon pairing info found. Start with `keel serve` or pass --url and --token.",
  );
}

async function printPairQr(pair: PairInfo): Promise<void> {
  const url = pair.urls[0] ?? `http://${pair.host}:${pair.port}/?pair=${pair.token}`;
  console.log(`\nMachine:     ${pair.machine} (${pair.profileId})`);
  console.log(`Fingerprint: ${pair.fingerprint}`);
  console.log(`Pair URL:    ${url}\n`);
  const qr = await qrcode.toString(url, { type: "terminal", small: true });
  console.log(qr);
}

function applySnapshot(state: TuiState, snap: StateSnapshot): void {
  state.profileId = snap.profileId;
  state.agentState = snap.agentState;
  state.statusText = snap.statusText;
  state.tasks.clear();
  for (const t of snap.tasks) state.tasks.set(t.id, t);
  state.board = [...snap.boardEntries];
  state.feed = [...(snap.feedEvents ?? [])];
  state.approvals.clear();
  for (const a of snap.approvals) state.approvals.set(a.id, a);
  state.chat = [...snap.chat];
  state.streamingText.clear();
}

export async function runTui(opts: { url: string; token: string }): Promise<void> {
  let themeIdx = 0;
  const state: TuiState = {
    profileId: "personal-ade",
    machine: "local",
    connected: false,
    agentState: "starting",
    statusText: "connecting…",
    tasks: new Map(),
    board: [],
    feed: [],
    approvals: new Map(),
    chat: [],
    streamingText: new Map(),
    panel: "now",
    input: "",
    spinnerTick: 0,
    theme: CLI_THEMES.obsidian!,
  };

  let ws: WebSocket | undefined;
  let closed = false;
  let renderQueued = false;

  const draw = () => {
    if (closed) return;
    renderQueued = false;
    const cols = process.stdout.columns || Number(process.env.COLUMNS) || 80;
    const rows = process.stdout.rows || Number(process.env.LINES) || 24;
    process.stdout.write(renderFrame(state, cols, rows));
  };
  const scheduleDraw = () => {
    if (renderQueued || closed) return;
    renderQueued = true;
    setImmediate(draw);
  };

  const send = (cmd: ClientCommand) => {
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(cmd));
    }
  };

  const connect = () => {
    if (closed) return;
    const socket = new WebSocket(opts.url);
    ws = socket;
    socket.on("open", () => {
      send({ type: "hello", token: opts.token, client: "cli" });
    });
    socket.on("message", (data) => {
      let ev: ServerProjectionEvent;
      try {
        ev = JSON.parse(data.toString("utf8")) as ServerProjectionEvent;
      } catch {
        return;
      }
      switch (ev.type) {
        case "hello_ok":
          state.connected = true;
          state.machine = ev.machine;
          applySnapshot(state, ev.snapshot);
          state.notice = undefined;
          break;
        case "hello_fail":
          state.connected = false;
          state.notice = `Auth failed: ${ev.error}`;
          break;
        case "state_snapshot":
          applySnapshot(state, ev.snapshot);
          break;
        case "agent_status":
          state.agentState = ev.state;
          state.statusText = ev.statusText;
          break;
        case "chat_delta": {
          const prev = state.streamingText.get(ev.id) ?? "";
          state.streamingText.set(ev.id, prev + ev.delta);
          break;
        }
        case "chat_final": {
          state.streamingText.clear();
          const idx = state.chat.findIndex((c) => c.id === ev.entry.id);
          if (idx === -1) state.chat.push(ev.entry);
          else state.chat[idx] = ev.entry;
          break;
        }
        case "task_upsert":
          state.tasks.set(ev.task.id, ev.task);
          break;
        case "task_detail":
          state.inspected = ev.projection;
          state.panel = "inspect";
          break;
        case "board_append":
          state.board.push(ev.entry);
          break;
        case "feed_append":
          state.feed = [ev.event, ...state.feed.filter((f) => f.id !== ev.event.id)].slice(0, 60);
          break;
        case "approval_upsert":
          if (ev.approval.status === "pending") {
            state.approvals.set(ev.approval.id, ev.approval);
          } else {
            state.approvals.delete(ev.approval.id);
          }
          break;
        case "notification":
          state.notice = `${ev.title}: ${ev.body}`;
          break;
        case "error":
          state.notice = `Error [${ev.code}]: ${ev.message}`;
          break;
        default:
          break;
      }
      scheduleDraw();
    });
    socket.on("close", () => {
      state.connected = false;
      state.statusText = "reconnecting…";
      scheduleDraw();
      if (!closed) {
        setTimeout(connect, 1000).unref?.();
      }
    });
    socket.on("error", () => {
      state.connected = false;
      scheduleDraw();
    });
  };

  const spinnerTimer = setInterval(() => {
    const animating =
      [...state.tasks.values()].some((tk) => tk.status === "running") ||
      state.streamingText.size > 0;
    if (animating) {
      state.spinnerTick = (state.spinnerTick + 1) % 10;
      scheduleDraw();
    }
  }, 120);
  spinnerTimer.unref?.();

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(spinnerTimer);
    ws?.close();
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(false);
    }
    process.stdout.write("\x1b[?25h\x1b[?1049l\n");
  };

  const handleCommand = async (rawLine: string) => {
    const line = rawLine.trim();
    if (!line) return;

    if (line === "/quit" || line === "/exit") {
      cleanup();
      process.exit(0);
    }
    if (line === "/now" || line === "/tasks") {
      state.panel = "now";
      state.notice = undefined;
      scheduleDraw();
      return;
    }
    if (line === "/talk" || line === "/chat") {
      state.panel = "talk";
      state.notice = undefined;
      scheduleDraw();
      return;
    }
    if (line === "/feed") {
      state.panel = "feed";
      state.notice = undefined;
      scheduleDraw();
      return;
    }
    if (line === "/board") {
      state.panel = "board";
      state.notice = undefined;
      scheduleDraw();
      return;
    }
    if (line === "/approvals") {
      const pending = [...state.approvals.values()].filter((a) => a.status === "pending");
      state.notice =
        pending.length > 0
          ? `Pending approvals: ${pending.map((a) => `${a.id} (${a.toolName})`).join(", ")}`
          : "No pending approvals.";
      scheduleDraw();
      return;
    }
    if (line.startsWith("/inspect ")) {
      const id = line.slice("/inspect ".length).trim();
      send({ type: "task_inspect", taskId: id, lod: 2 });
      return;
    }
    if (line.startsWith("/cancel ")) {
      const id = line.slice("/cancel ".length).trim();
      send({ type: "task_cancel", taskId: id, reason: "cancelled from CLI" });
      state.notice = `Cancelled task ${id}`;
      scheduleDraw();
      return;
    }
    if (line.startsWith("/msg ")) {
      const parts = line.split(" ");
      const rootTaskId = parts[1];
      const toId = parts[2];
      const text = parts.slice(3).join(" ");
      if (!rootTaskId || !toId || !text) {
        state.notice = "Usage: /msg <rootTaskId> <toId> <text>";
      } else {
        send({ type: "agent_message", rootTaskId, toId, text });
        state.notice = `Sent to @${toId}`;
      }
      scheduleDraw();
      return;
    }
    if (line === "/theme" || line.startsWith("/theme ")) {
      const req = line.split(" ")[1]?.toLowerCase();
      if (req && CLI_THEMES[req]) {
        state.theme = CLI_THEMES[req]!;
        themeIdx = THEME_ORDER.indexOf(req as any);
      } else {
        themeIdx = (themeIdx + 1) % THEME_ORDER.length;
        state.theme = CLI_THEMES[THEME_ORDER[themeIdx]!]!;
      }
      state.notice = `Theme: ${state.theme.name}`;
      scheduleDraw();
      return;
    }
    if (line === "/pair") {
      try {
        const httpUrl = opts.url.replace(/^ws/, "http").replace(/\/ws$/, "/api/pair");
        const resp = await fetch(httpUrl, {
          headers: { authorization: `Bearer ${opts.token}` },
        });
        const data = (await resp.json()) as { ok: boolean; pair?: PairInfo };
        if (data.ok && data.pair) {
          state.chat.push({
            id: `sys-pair-${Date.now()}`,
            role: "system",
            text: `PAIR ${data.pair.urls[0]} (fp=${data.pair.fingerprint})`,
            source: "text",
            ts: Date.now(),
          });
          state.notice = `Pair URL: ${data.pair.urls[0]}`;
          state.panel = "talk";
        }
      } catch (err) {
        state.notice = `Pair fetch failed: ${(err as Error).message}`;
      }
      scheduleDraw();
      return;
    }
    if (line === "/help") {
      state.notice =
        "/now /talk /feed /board /inspect <id> /msg <root> <to> <text> /cancel <id> /pair /theme /quit";
      scheduleDraw();
      return;
    }

    // Default: send chat prompt to Meta Agent
    send({ type: "chat", text: line, source: "text" });
    state.panel = "talk";
    scheduleDraw();
  };

  // Enter alternate screen & raw input mode
  process.stdout.write("\x1b[?1049h\x1b[?25l");
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
  }
  process.stdin.resume();
  process.stdin.setEncoding("utf8");

  process.stdout.on("resize", scheduleDraw);
  let inEscapeSeq = false;
  process.stdin.on("data", (chunk: string) => {
    for (const ch of chunk) {
      if (inEscapeSeq) {
        if ((ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "~") {
          inEscapeSeq = false;
        }
        continue;
      }
      if (ch === "\x1b") {
        inEscapeSeq = true;
        continue;
      }
      if (ch === "\x03") {
        // Ctrl+C: abort active turn or exit if idle
        if (state.agentState === "idle" || state.input === "") {
          cleanup();
          process.exit(0);
        } else {
          send({ type: "abort" });
          state.input = "";
        }
      } else if (ch === "\x14") {
        // Ctrl+T cycles left pane in wide mode (talk->board->feed) or tabs in compact mode (now->talk->feed->board)
        const cols = process.stdout.columns || Number(process.env.COLUMNS) || 80;
        if (cols >= 110) {
          state.panel =
            state.panel === "board" ? "feed" : state.panel === "feed" ? "talk" : "board";
        } else {
          state.panel =
            state.panel === "now"
              ? "talk"
              : state.panel === "talk"
                ? "feed"
                : state.panel === "feed"
                  ? "board"
                  : "now";
        }
      } else if (ch === "\x02") {
        // Ctrl+B toggles Collaboration Board
        state.panel = state.panel === "board" ? "now" : "board";
      } else if (ch === "\r" || ch === "\n") {
        const line = state.input;
        state.input = "";
        void handleCommand(line);
      } else if (ch === "\x7f" || ch === "\b") {
        state.input = state.input.slice(0, -1);
      } else if (
        state.input === "" &&
        [...state.approvals.values()].some((a) => a.status === "pending") &&
        (ch === "y" || ch === "Y" || ch === "n" || ch === "N" || ch === "i" || ch === "I")
      ) {
        const pending = [...state.approvals.values()].find((a) => a.status === "pending")!;
        if (ch === "y" || ch === "Y") {
          send({ type: "approval_decide", approvalId: pending.id, decision: "approved" });
          state.notice = `Approved ${pending.id}`;
        } else if (ch === "n" || ch === "N") {
          send({ type: "approval_decide", approvalId: pending.id, decision: "denied" });
          state.notice = `Denied ${pending.id}`;
        } else if (pending.taskId) {
          send({ type: "task_inspect", taskId: pending.taskId, lod: 2 });
        }
      } else if (ch >= " " && ch !== "\x7f") {
        state.input += ch;
      }
    }
    scheduleDraw();
  });

  process.on("SIGINT", () => {
    cleanup();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    cleanup();
    process.exit(0);
  });

  draw();
  connect();
}

export async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--version") || args.includes("-v")) {
    console.log("keel 0.3.1");
    return;
  }
  if (args.includes("--help") || args.includes("-h") || args[0] === "help") {
    console.log(
      [
        "keel 0.3.1 — Event-driven multi-agent control-plane CLI",
        "",
        "Usage:",
        "  keel [attach] [--url <ws://...>] [--token <token>]              Connect tonal TUI to daemon",
        "  keel serve [--host <ip>] [--port <n>] [--repo <dir>] [--voice]  Start LAN daemon",
        "  keel setup-voice [--tts=piper|kokoro|none] [--all] [--check]    Download local STT/TTS models",
        "  keel pair [--url <ws://...>] [--token <token>]                  Print LAN pairing QR code",
        "  keel status [--url <ws://...>] [--token <token>]                Check daemon health JSON",
        "",
        "Options:",
        "  -h, --help      Show this help message",
        "  -v, --version   Show version",
      ].join("\n"),
    );
    return;
  }
  const sub = args[0] && !args[0].startsWith("-") ? args[0] : "attach";
  const flag = (name: string) => {
    const idx = args.indexOf(name);
    return idx !== -1 ? args[idx + 1] : undefined;
  };

  if (sub === "setup-voice") {
    const code = await runSetupVoice(args.slice(1));
    process.exit(code);
  }

  if (sub === "serve") {
    const { close } = await startPersonalDaemon({
      host: flag("--host") ?? "127.0.0.1",
      port: Number(flag("--port") ?? 8790),
      repoPath: flag("--repo") ?? process.cwd(),
      voice: args.includes("--voice"),
    });
    const shutdown = () => void close().then(() => process.exit(0));
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    return;
  }

  if (sub === "pair") {
    const conn = loadSavedConnection(flag("--url"), flag("--token"));
    const httpUrl = conn.url.replace(/^ws/, "http").replace(/\/ws$/, "/api/pair");
    const resp = await fetch(httpUrl, { headers: { authorization: `Bearer ${conn.token}` } });
    const data = (await resp.json()) as { ok: boolean; pair?: PairInfo };
    if (!data.ok || !data.pair) throw new Error("Failed to fetch pair info from daemon");
    await printPairQr(data.pair);
    return;
  }

  if (sub === "status") {
    const conn = loadSavedConnection(flag("--url"), flag("--token"));
    const httpUrl = conn.url.replace(/^ws/, "http").replace(/\/ws$/, "/api/health");
    const resp = await fetch(httpUrl);
    console.log(JSON.stringify(await resp.json(), null, 2));
    return;
  }

  const conn = loadSavedConnection(flag("--url"), flag("--token"));
  await runTui(conn);
}

if (import.meta.main) {
  await main();
}
