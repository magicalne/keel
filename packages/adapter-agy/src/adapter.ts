/**
 * AgyAgentAdapter — wraps the local `agy` CLI (`stream-json` NDJSON protocol)
 * behind Keel's AgentAdapter SPI. Supports Gemini Helium models out of the box
 * and follow-up turns via `--resume <conversation_id>`.
 *
 * CRITICAL CLI NOTE: Always pass `--print=<prompt>` with `=` so `--print`
 * never swallows a neighboring flag as its prompt.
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

export function resolveAgyBinary(): string {
  const local = join(homedir(), ".local", "bin", "agy");
  return existsSync(local) ? local : "agy";
}

export interface AgyAdapterOptions {
  binary?: string;
  defaultModel?: string;
  extraArgs?: string[];
  noServer?: boolean;
}

interface ActiveRun {
  handle: AgentHandle;
  opts: AgentSpawnOptions;
  proc?: ChildProcessWithoutNullStreams;
  conversationId?: string;
  modeOverride?: "plan" | "accept-edits" | "auto";
}

export class AgyAgentAdapter implements AgentAdapter {
  readonly kind = "agy";
  readonly capabilities: AgentAdapterCapabilities = {
    streaming: true,
    resumable: true,
    interactiveApprovals: false,
  };

  private readonly binary: string;
  private readonly defaultModel: string;
  private readonly noServer: boolean;
  private readonly extraArgs: string[];
  private readonly runs = new Map<string, ActiveRun>();

  constructor(opts: AgyAdapterOptions = {}) {
    this.binary = opts.binary ?? process.env.KEEL_AGY_BIN ?? resolveAgyBinary();
    this.defaultModel = opts.defaultModel ?? "gemini-helium-low";
    this.noServer = opts.noServer ?? true;
    this.extraArgs = opts.extraArgs ?? [];
  }

  async spawn(opts: AgentSpawnOptions): Promise<AgentHandle> {
    const handleId = `agy-${randomUUID().slice(0, 8)}`;
    const handle: AgentHandle = {
      handleId,
      adapterKind: this.kind,
      taskId: opts.taskId,
      status: "running",
    };
    const run: ActiveRun = { handle, opts };
    this.runs.set(handleId, run);
    this.startTurn(run, opts.prompt);
    return { ...handle };
  }

  async send(handleId: string, message: string): Promise<void> {
    const run = this.runs.get(handleId);
    if (!run) throw new Error(`agy handle not found: ${handleId}`);
    if (run.proc && run.handle.status === "running") {
      throw new Error(`agy handle ${handleId} is still running`);
    }
    run.handle.status = "running";
    this.startTurn(run, message);
  }

  async interrupt(handleId: string): Promise<void> {
    const run = this.runs.get(handleId);
    if (!run?.proc) return;
    run.proc.kill("SIGINT");
  }

  async terminate(handleId: string): Promise<void> {
    const run = this.runs.get(handleId);
    if (!run) return;
    if (run.proc && !run.proc.killed) {
      run.proc.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            run.proc?.kill("SIGKILL");
          } catch {
            // already exited
          }
          resolve();
        }, 1500);
        run.proc?.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    run.handle.status = "stopped";
  }

  setModel(handleId: string, modelId: string): void {
    const run = this.runs.get(handleId);
    if (run) run.opts.model = modelId;
  }

  setMode(handleId: string, mode: "plan" | "accept-edits" | "auto"): void {
    const run = this.runs.get(handleId);
    if (run) run.modeOverride = mode;
  }

  async inspect(handleId: string): Promise<AgentHandle | undefined> {
    const run = this.runs.get(handleId);
    return run ? { ...run.handle } : undefined;
  }

  private startTurn(run: ActiveRun, prompt: string): void {
    const mode = run.modeOverride ?? (run.opts.mode === "plan" ? "plan" : "accept-edits");
    const args: string[] = [
      "--output-format",
      "stream-json",
      "--model",
      run.opts.model ?? this.defaultModel,
      "--mode",
      mode,
    ];
    if (this.noServer) args.push("--no-server");
    if (run.conversationId) args.push("--resume", run.conversationId);
    args.push(...this.extraArgs);
    // Attach prompt with `=` so --print never consumes an adjacent flag.
    args.push(`--print=${prompt}`);

    const proc = spawn(this.binary, args, {
      cwd: run.opts.cwd,
      env: { ...process.env, ...(run.opts.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    run.proc = proc;
    proc.stdin.end();

    const decoder = new StringDecoder("utf8");
    let buffer = "";
    let stderrBuf = "";
    let emittedFinal = false;

    const handleLine = (rawLine: string) => {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (!line.trim()) return;
      let ev: Record<string, any>;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }

      if (ev.event === "init" && typeof ev.conversation_id === "string") {
        run.conversationId = ev.conversation_id;
        run.handle.sessionRef = ev.conversation_id;
        run.opts.onEvent({
          type: "started",
          handleId: run.handle.handleId,
          sessionRef: ev.conversation_id,
        });
        return;
      }

      if (ev.event === "step_update" && ev.step_update) {
        const su = ev.step_update;
        if (
          su.step_type === "agent_response" &&
          typeof su.text_delta === "string" &&
          su.text_delta
        ) {
          run.opts.onEvent({ type: "text_delta", delta: su.text_delta });
        } else if (su.step_type === "tool_call" || su.step_type === "tool_execution") {
          run.opts.onEvent({
            type: "tool_activity",
            toolName: String(su.tool_name ?? su.step_type),
            phase: su.state === "DONE" ? "end" : "start",
            ...(typeof su.summary === "string" ? { summary: su.summary } : {}),
          });
        }
        return;
      }

      if (ev.event === "result" && ev.result) {
        emittedFinal = true;
        const r = ev.result;
        if (r.status && r.status !== "SUCCESS") {
          run.handle.status = "failed";
          run.opts.onEvent({
            type: "error",
            message: String(r.error ?? r.response ?? `agy exited with status ${r.status}`),
          });
        } else {
          run.handle.status = "idle";
          run.opts.onEvent({
            type: "final",
            text: String(r.response ?? "").trim(),
            ...(r.usage && typeof r.usage === "object" ? { usage: r.usage } : {}),
          });
        }
      }
    };

    proc.stdout.on("data", (chunk: Buffer) => {
      buffer += decoder.write(chunk);
      let idx = buffer.indexOf("\n");
      while (idx !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        handleLine(line);
        idx = buffer.indexOf("\n");
      }
    });

    proc.stderr.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf8");
    });

    proc.on("error", (err) => {
      run.handle.status = "failed";
      run.opts.onEvent({ type: "error", message: err.message });
    });

    proc.on("exit", (code) => {
      const rem = buffer + decoder.end();
      if (rem.trim()) handleLine(rem);
      if (run.handle.status === "running") {
        run.handle.status = code === 0 ? "idle" : "failed";
      }
      if (!emittedFinal && code !== 0 && stderrBuf.trim()) {
        run.opts.onEvent({ type: "error", message: stderrBuf.trim().slice(0, 400) });
      }
      run.proc = undefined;
      run.opts.onEvent({ type: "exited", code });
    });
  }
}
