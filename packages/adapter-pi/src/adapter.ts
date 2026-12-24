/**
 * PiAgentAdapter — wraps `pi --mode rpc` behind Keel's AgentAdapter SPI.
 *
 * CRITICAL FRAMING RULE:
 * Strict LF-only JSONL splitting (strip trailing `\r`). NEVER use Node `readline`
 * because readline also splits on U+2028 / U+2029 inside JSON strings.
 */

import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type {
  AgentAdapter,
  AgentAdapterCapabilities,
  AgentHandle,
  AgentSpawnOptions,
} from "@keel/core";

export function resolvePiBinary(): string {
  const local = join(homedir(), ".bun", "bin", "pi");
  return existsSync(local) ? local : "pi";
}

export interface PiAdapterOptions {
  binary?: string;
  extraArgs?: string[];
  dialogTimeoutMs?: number;
}

interface PiSession {
  handle: AgentHandle;
  opts: AgentSpawnOptions;
  proc: ChildProcessWithoutNullStreams;
  lastAssistantText: string;
}

export class PiAgentAdapter implements AgentAdapter {
  readonly kind = "pi";
  readonly capabilities: AgentAdapterCapabilities = {
    streaming: true,
    resumable: true,
    interactiveApprovals: true,
  };

  private readonly binary: string;
  private readonly extraArgs: string[];
  private readonly dialogTimeoutMs: number;
  private readonly sessions = new Map<string, PiSession>();

  constructor(opts: PiAdapterOptions = {}) {
    this.binary = opts.binary ?? process.env.KEEL_PI_BIN ?? resolvePiBinary();
    this.extraArgs = opts.extraArgs ?? [];
    this.dialogTimeoutMs = opts.dialogTimeoutMs ?? 5_000;
  }

  async spawn(opts: AgentSpawnOptions): Promise<AgentHandle> {
    const handleId = `pi-${randomUUID().slice(0, 8)}`;
    const args = ["--mode", "rpc"];
    if (opts.model) args.push("--model", opts.model);
    args.push(...this.extraArgs);
    const proc = spawn(this.binary, args, {
      cwd: opts.cwd,
      env: { ...process.env, ...(opts.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    // Drain stderr continuously so the child never deadlocks on a full pipe buffer.
    proc.stderr.on("data", () => {});

    const handle: AgentHandle = {
      handleId,
      adapterKind: this.kind,
      taskId: opts.taskId,
      status: "running",
    };
    const session: PiSession = { handle, opts, proc, lastAssistantText: "" };
    this.sessions.set(handleId, session);

    const decoder = new StringDecoder("utf8");
    let buffer = "";

    const writeJsonl = (obj: Record<string, unknown>) => {
      if (!proc.stdin.writable) return;
      proc.stdin.write(`${JSON.stringify(obj)}\n`);
    };

    const handleLine = (rawLine: string) => {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (!line.trim()) return;
      let ev: Record<string, any>;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }

      if (ev.type === "session_info" || ev.type === "ready") {
        if (typeof ev.sessionId === "string") handle.sessionRef = ev.sessionId;
        opts.onEvent({ type: "started", handleId, sessionRef: handle.sessionRef });
        return;
      }

      if (ev.type === "message_update" && ev.assistantMessageEvent?.type === "text_delta") {
        const delta = String(ev.assistantMessageEvent.delta ?? "");
        if (delta) {
          session.lastAssistantText += delta;
          opts.onEvent({ type: "text_delta", delta });
        }
        return;
      }

      if (ev.type === "tool_execution_start") {
        opts.onEvent({
          type: "tool_activity",
          toolName: String(ev.toolName ?? "tool"),
          phase: "start",
        });
        return;
      }

      if (ev.type === "tool_execution_end") {
        opts.onEvent({
          type: "tool_activity",
          toolName: String(ev.toolName ?? "tool"),
          phase: "end",
        });
        return;
      }

      if (ev.type === "message_end" && ev.message?.role === "assistant") {
        const content = ev.message.content;
        const text = Array.isArray(content)
          ? content
              .filter((b: any) => b?.type === "text" && typeof b.text === "string")
              .map((b: any) => b.text)
              .join("")
          : typeof content === "string"
            ? content
            : "";
        if (text.trim()) session.lastAssistantText = text;
        return;
      }

      if (ev.type === "agent_end") {
        handle.status = "idle";
        opts.onEvent({ type: "final", text: session.lastAssistantText.trim() });
        session.lastAssistantText = "";
        return;
      }

      if (ev.type === "extension_ui_request" && typeof ev.id === "string") {
        const reqId = ev.id;
        void (async () => {
          if (opts.onApprovalRequest && ev.method === "confirm") {
            const res = await opts.onApprovalRequest({
              toolName: "pi_dialog",
              actionSummary: String(ev.title ?? ev.message ?? "Confirmation required"),
              payloadPreview: JSON.stringify(ev),
            });
            writeJsonl({ type: "extension_ui_response", id: reqId, confirmed: res.approved });
          } else {
            // Auto-dismiss unhandled dialogs after timeout so headless workers never hang.
            setTimeout(() => {
              writeJsonl({ type: "extension_ui_response", id: reqId, cancelled: true });
            }, this.dialogTimeoutMs).unref?.();
          }
        })();
        return;
      }

      if (ev.type === "response" && ev.success === false) {
        opts.onEvent({ type: "error", message: String(ev.error ?? "pi RPC error") });
      }
    };

    proc.stdout.on("data", (chunk: Buffer) => {
      buffer += decoder.write(chunk);
      let idx = buffer.indexOf("\n");
      while (idx !== -1) {
        handleLine(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 1);
        idx = buffer.indexOf("\n");
      }
    });

    proc.on("error", (err) => {
      handle.status = "failed";
      opts.onEvent({ type: "error", message: err.message });
    });

    proc.on("exit", (code) => {
      const rem = buffer + decoder.end();
      if (rem.trim()) handleLine(rem);
      if (handle.status === "running") {
        handle.status = code === 0 ? "stopped" : "failed";
      }
      opts.onEvent({ type: "exited", code });
    });

    opts.onEvent({ type: "started", handleId });
    writeJsonl({ id: `req-${randomUUID().slice(0, 8)}`, type: "prompt", message: opts.prompt });
    return { ...handle };
  }

  async send(handleId: string, message: string): Promise<void> {
    const s = this.sessions.get(handleId);
    if (!s) throw new Error(`pi handle not found: ${handleId}`);
    s.handle.status = "running";
    s.proc.stdin.write(
      `${JSON.stringify({ id: `req-${randomUUID().slice(0, 8)}`, type: "prompt", message })}\n`,
    );
  }

  async interrupt(handleId: string): Promise<void> {
    const s = this.sessions.get(handleId);
    if (!s) return;
    s.proc.stdin.write(`${JSON.stringify({ type: "abort" })}\n`);
  }

  async setModel(handleId: string, provider: string, modelId: string): Promise<void> {
    const s = this.sessions.get(handleId);
    if (!s) return;
    s.proc.stdin.write(
      `${JSON.stringify({ id: `req-${randomUUID().slice(0, 8)}`, type: "set_model", provider, modelId })}\n`,
    );
  }

  async setThinkingLevel(handleId: string, level: string): Promise<void> {
    const s = this.sessions.get(handleId);
    if (!s) return;
    s.proc.stdin.write(
      `${JSON.stringify({ id: `req-${randomUUID().slice(0, 8)}`, type: "set_thinking_level", level })}\n`,
    );
  }

  async compact(handleId: string): Promise<void> {
    const s = this.sessions.get(handleId);
    if (!s) return;
    s.proc.stdin.write(
      `${JSON.stringify({ id: `req-${randomUUID().slice(0, 8)}`, type: "compact" })}\n`,
    );
  }

  async terminate(handleId: string): Promise<void> {
    const s = this.sessions.get(handleId);
    if (!s) return;
    if (!s.proc.killed) {
      s.proc.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            s.proc.kill("SIGKILL");
          } catch {
            // already exited
          }
          resolve();
        }, 1500);
        s.proc.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    s.handle.status = "stopped";
  }

  async inspect(handleId: string): Promise<AgentHandle | undefined> {
    const s = this.sessions.get(handleId);
    return s ? { ...s.handle } : undefined;
  }
}
