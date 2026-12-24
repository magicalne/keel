/**
 * AgyHeliumModelProvider — implements pi-ai `Provider` backed by the local `agy`
 * CLI (`gemini-helium-low` by default) so Keel's pi-durable Meta Agent can run
 * natively on Gemini Helium without external API keys.
 *
 * Always emits complete numeric Usage objects so pi-durable never writes NaN.
 */

import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import {
  type AssistantMessage,
  type Model,
  type Provider,
  type Usage,
  createAssistantMessageEventStream,
  createProvider,
} from "@earendil-works/pi-ai";
import { resolveAgyBinary } from "./adapter.ts";

export const DEFAULT_AGY_MODELS: Array<{ id: string; label: string }> = [
  { id: "gemini-helium-low", label: "Gemini Helium (Low)" },
  { id: "gemini-helium-medium", label: "Gemini Helium (Medium)" },
  { id: "gemini-helium-high", label: "Gemini Helium (High)" },
  { id: "gemini-4-neon-low", label: "Gemini Neon (Low)" },
  { id: "gemini-4-neon-medium", label: "Gemini Neon (Medium)" },
  { id: "gemini-4-neon-high", label: "Gemini Neon (High)" },
  { id: "gemini-4-carbon-low", label: "Gemini Carbon (Low)" },
  { id: "gemini-4-carbon-medium", label: "Gemini Carbon (Medium)" },
  { id: "gemini-4-carbon-high", label: "Gemini Carbon (High)" },
  { id: "claude-sonnet-5-5-medium", label: "Claude Sonnet 5.5 (Medium)" },
  { id: "claude-opus-5-5-medium", label: "Claude Opus 5.5 (Medium)" },
];

export interface AgyModelProviderOptions {
  binary?: string;
  providerId?: string;
  modelId?: string;
  cwd?: string;
  noServer?: boolean;
  extraModels?: Array<{ id: string; label: string }>;
}

function emptyUsage(input = 0, output = 0, total = 0): Usage {
  return {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: total || input + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function serializePrompt(messages: readonly any[], systemPrompt?: string): string {
  const parts: string[] = [];
  if (systemPrompt?.trim()) {
    parts.push(`[SYSTEM]\n${systemPrompt.trim()}`);
  }
  const recent = messages.slice(-12);
  for (const m of recent) {
    const role = String(m.role ?? "user").toUpperCase();
    let text = "";
    if (typeof m.content === "string") {
      text = m.content;
    } else if (Array.isArray(m.content)) {
      text = m.content
        .filter((b: any) => b && b.type === "text" && typeof b.text === "string")
        .map((b: any) => b.text)
        .join("\n");
    }
    if (text.trim()) {
      parts.push(`[${role}]\n${text.trim()}`);
    }
  }
  parts.push("Respond concisely to the latest USER message as plain text.");
  return parts.join("\n\n");
}

export function createAgyHeliumProvider(opts: AgyModelProviderOptions = {}): {
  provider: Provider<"agy-cli">;
  modelRef: { provider: string; modelId: string };
} {
  const binary = opts.binary ?? process.env.KEEL_AGY_BIN ?? resolveAgyBinary();
  const providerId = opts.providerId ?? "agy";
  const modelId = opts.modelId ?? "gemini-helium-low";
  const noServer = opts.noServer ?? true;

  const makeModelDef = (id: string, name: string): Model<"agy-cli"> => ({
    id,
    name,
    api: "agy-cli",
    provider: providerId,
    baseUrl: "local://agy",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 1_000_000,
    maxTokens: 65_536,
  });

  const modelMap = new Map<string, Model<"agy-cli">>();
  modelMap.set(modelId, makeModelDef(modelId, `Agy ${modelId}`));
  for (const m of DEFAULT_AGY_MODELS) {
    if (!modelMap.has(m.id)) modelMap.set(m.id, makeModelDef(m.id, m.label));
  }
  for (const m of opts.extraModels ?? []) {
    if (!modelMap.has(m.id)) modelMap.set(m.id, makeModelDef(m.id, m.label));
  }
  const modelsList = [...modelMap.values()];

  const runStream = (model: Model<string>, context: any, streamOpts?: any) => {
    const stream = createAssistantMessageEventStream();
    const prompt = serializePrompt(context?.messages ?? [], context?.systemPrompt);
    const args = ["--output-format", "stream-json", "--model", model.id, "--mode", "plan"];
    const effort = typeof streamOpts?.reasoning === "string" ? streamOpts.reasoning : undefined;
    if (effort && effort !== "off") {
      args.push("--effort", effort);
    }
    if (noServer) args.push("--no-server");
    args.push(`--print=${prompt}`);

    const proc = spawn(binary, args, {
      cwd: opts.cwd ?? process.cwd(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    proc.stdin.end();

    let accumulated = "";
    let usage = emptyUsage();
    const decoder = new StringDecoder("utf8");
    let buffer = "";
    let stderrBuf = "";
    let started = false;
    let finished = false;

    const buildPartial = (
      stopReason: AssistantMessage["stopReason"],
      errorMessage?: string,
    ): AssistantMessage => ({
      role: "assistant",
      content: [{ type: "text", text: accumulated }],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage,
      stopReason,
      ...(errorMessage ? { errorMessage } : {}),
      timestamp: Date.now(),
    });

    const emitStart = () => {
      if (started) return;
      started = true;
      stream.push({ type: "start", partial: buildPartial("stop") });
      stream.push({ type: "text_start", contentIndex: 0, partial: buildPartial("stop") });
    };

    if (streamOpts?.signal) {
      streamOpts.signal.addEventListener(
        "abort",
        () => {
          if (!finished) {
            finished = true;
            proc.kill("SIGTERM");
            const msg = buildPartial("aborted");
            stream.push({ type: "error", reason: "aborted", error: msg });
            stream.end(msg);
          }
        },
        { once: true },
      );
    }

    const handleLine = (rawLine: string) => {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (!line.trim()) return;
      let ev: Record<string, any>;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (ev.event === "step_update" && ev.step_update?.step_type === "agent_response") {
        const delta = String(ev.step_update.text_delta ?? "");
        if (delta) {
          emitStart();
          accumulated += delta;
          stream.push({
            type: "text_delta",
            contentIndex: 0,
            delta,
            partial: buildPartial("stop"),
          });
        }
      } else if (ev.event === "result" && ev.result) {
        const r = ev.result;
        if (r.usage && typeof r.usage === "object") {
          usage = emptyUsage(
            Number(r.usage.input_tokens ?? 0),
            Number(r.usage.output_tokens ?? 0),
            Number(r.usage.total_tokens ?? 0),
          );
        }
        if (typeof r.response === "string" && r.response.trim() && !accumulated.trim()) {
          accumulated = r.response.trim();
        }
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

    proc.stderr.on("data", (chunk: Buffer) => {
      if (stderrBuf.length < 65_536) {
        stderrBuf += chunk.toString("utf8");
      }
    });

    proc.on("error", (err) => {
      if (finished) return;
      finished = true;
      const msg = buildPartial("error", err.message);
      stream.push({ type: "error", reason: "error", error: msg });
      stream.end(msg);
    });

    proc.on("exit", (code) => {
      const rem = buffer + decoder.end();
      if (rem.trim()) handleLine(rem);
      if (finished) return;
      finished = true;
      if (code === 0) {
        emitStart();
        const finalMsg = buildPartial("stop");
        stream.push({ type: "text_end", contentIndex: 0, content: accumulated, partial: finalMsg });
        stream.push({ type: "done", reason: "stop", message: finalMsg });
        stream.end(finalMsg);
      } else {
        const errMsg = buildPartial("error", stderrBuf.trim() || `agy exited with code ${code}`);
        stream.push({ type: "error", reason: "error", error: errMsg });
        stream.end(errMsg);
      }
    });

    return stream;
  };

  const provider = createProvider<"agy-cli">({
    id: providerId,
    name: "Antigravity CLI (Gemini Helium)",
    auth: {
      types: [],
      check: async () => ({ configured: true, source: "local-cli" }),
      resolve: async () => ({ headers: {}, source: "local-cli" }),
    } as any,
    models: modelsList,
    api: {
      stream: runStream as any,
      streamSimple: runStream as any,
    },
  });

  return { provider, modelRef: { provider: providerId, modelId } };
}
