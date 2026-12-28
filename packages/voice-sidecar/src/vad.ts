import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const VAD_WINDOW_SAMPLES = 512;

export interface VadEngine {
  prob(window: Float32Array): Promise<number>;
  predictTurnComplete?(samples16k: Float32Array): Promise<number | null>;
  reset?(): void;
  dispose?(): void;
}

export function resolveSmartTurnModelPath(
  explicitPath?: string,
  opts: {
    moduleDir?: string;
    homeDir?: string;
    env?: Record<string, string | undefined>;
  } = {},
): string | null {
  const env = opts.env ?? process.env;
  const home = opts.homeDir ?? homedir();
  const moduleDir = opts.moduleDir ?? dirname(fileURLToPath(import.meta.url));

  if (explicitPath && existsSync(explicitPath)) return explicitPath;

  const fromEnv = env.KEEL_SMART_TURN_MODEL?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;

  const homeCandidate = join(home, ".keel", "models", "vad", "smart-turn-v3.2-cpu.onnx");
  if (existsSync(homeCandidate)) return homeCandidate;

  if (!moduleDir.includes("/$bunfs/")) {
    const assetCandidate = join(moduleDir, "..", "assets", "smart-turn-v3.2-cpu.onnx");
    if (existsSync(assetCandidate)) return assetCandidate;
  }

  return null;
}

export function resolveVadModelPath(
  explicitPath?: string,
  opts: {
    moduleDir?: string;
    homeDir?: string;
    env?: Record<string, string | undefined>;
  } = {},
): string | null {
  const env = opts.env ?? process.env;
  const home = opts.homeDir ?? homedir();
  const moduleDir = opts.moduleDir ?? dirname(fileURLToPath(import.meta.url));

  if (explicitPath && existsSync(explicitPath)) return explicitPath;

  const fromEnv = env.KEEL_VAD_MODEL?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;

  const homeCandidate = join(home, ".keel", "models", "vad", "silero_vad.onnx");
  if (existsSync(homeCandidate)) return homeCandidate;

  if (!moduleDir.includes("/$bunfs/")) {
    const assetCandidate = join(moduleDir, "..", "assets", "silero_vad.onnx");
    if (existsSync(assetCandidate)) return assetCandidate;
  }

  return null;
}

export function resolveVadWorkerCommand(
  modelPath: string,
  opts: {
    workerCommand?: string[];
    smartTurnModelPath?: string | null;
    moduleDir?: string;
    execPath?: string;
    env?: Record<string, string | undefined>;
    isCompiled?: boolean;
  } = {},
): { command: string; args: string[] } | null {
  const env = opts.env ?? process.env;
  const moduleDir = opts.moduleDir ?? dirname(fileURLToPath(import.meta.url));
  const execPath = opts.execPath ?? process.execPath;
  const isCompiled = opts.isCompiled ?? moduleDir.includes("/$bunfs/");
  const extra = opts.smartTurnModelPath ? [opts.smartTurnModelPath] : [];

  if (opts.workerCommand && opts.workerCommand.length > 0) {
    const [command, ...rest] = opts.workerCommand;
    if (command) return { command, args: [...rest, modelPath, ...extra] };
  }

  const fromEnv = env.KEEL_VAD_WORKER_CMD?.trim();
  if (fromEnv) {
    const parts = fromEnv.split(/\s+/).filter(Boolean);
    const [command, ...rest] = parts;
    if (command) return { command, args: [...rest, modelPath, ...extra] };
  }

  if (!isCompiled) {
    for (const name of ["vad-worker.mjs", "vadProcess.ts"]) {
      const entry = join(moduleDir, name);
      if (existsSync(entry)) {
        return { command: execPath, args: [entry, modelPath, ...extra] };
      }
    }
  }

  return null;
}

export class SileroVad implements VadEngine {
  readonly smartTurnReady: boolean;
  private readonly proc: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (p: number) => void; reject: (err: Error) => void }
  >();

  private constructor(proc: ChildProcessWithoutNullStreams, smartTurnReady: boolean) {
    this.proc = proc;
    this.smartTurnReady = smartTurnReady;
    const rl = createInterface({ input: proc.stdout, terminal: false });
    rl.on("line", (line) => {
      try {
        const msg = JSON.parse(line) as { id?: number; prob?: number };
        if (typeof msg.id === "number") {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            entry.resolve(msg.prob ?? 0);
          }
        }
      } catch {
        // ignore non-JSON line
      }
    });
    const failAll = (err: Error) => {
      for (const entry of this.pending.values()) {
        entry.reject(err);
      }
      this.pending.clear();
    };
    proc.once("exit", (code) => failAll(new Error(`VAD worker exited with code ${code}`)));
    proc.once("error", (err) => failAll(err));
  }

  static async create(
    modelPath?: string,
    opts: { workerCommand?: string[]; smartTurnModelPath?: string | null } = {},
  ): Promise<SileroVad> {
    const resolvedModel = resolveVadModelPath(modelPath);
    if (!resolvedModel) {
      throw new Error(
        "Silero VAD model not found (set KEEL_VAD_MODEL or place silero_vad.onnx in ~/.keel/models/vad/)",
      );
    }
    const resolvedSmartTurn =
      opts.smartTurnModelPath === null
        ? null
        : resolveSmartTurnModelPath(opts.smartTurnModelPath ?? undefined);
    const worker = resolveVadWorkerCommand(resolvedModel, {
      workerCommand: opts.workerCommand,
      smartTurnModelPath: resolvedSmartTurn,
    });
    if (!worker) {
      throw new Error(
        "Silero VAD worker entrypoint not found (set KEEL_VAD_WORKER_CMD or run from the Keel repository)",
      );
    }
    const proc = spawn(worker.command, worker.args, {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const smartTurnReady = await new Promise<boolean>((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error("VAD worker startup timeout")), 15_000);
      const onData = (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        const nl = buf.indexOf("\n");
        if (nl !== -1) {
          const line = buf.slice(0, nl);
          if (line.includes("ready")) {
            clearTimeout(timer);
            proc.stdout.off("data", onData);
            try {
              const parsed = JSON.parse(line) as { smartTurnReady?: boolean };
              resolve(Boolean(parsed.smartTurnReady));
            } catch {
              resolve(false);
            }
          } else {
            buf = buf.slice(nl + 1);
          }
        } else if (buf.includes("ready")) {
          clearTimeout(timer);
          proc.stdout.off("data", onData);
          resolve(false);
        }
      };
      proc.stdout.on("data", onData);
      proc.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`VAD worker exited ${code}`));
      });
      proc.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    return new SileroVad(proc, smartTurnReady);
  }

  prob(window: Float32Array): Promise<number> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(`${JSON.stringify({ id, type: "prob", pcm: Array.from(window) })}\n`);
    });
  }

  async predictTurnComplete(samples16k: Float32Array): Promise<number | null> {
    if (!this.smartTurnReady || samples16k.length === 0) return null;
    const maxSamples = 16000 * 8;
    const slice =
      samples16k.length > maxSamples
        ? samples16k.subarray(samples16k.length - maxSamples)
        : samples16k;
    const pcmB64 = Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength).toString("base64");
    const id = this.nextId++;
    try {
      const prob = await new Promise<number>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        this.proc.stdin.write(`${JSON.stringify({ id, type: "turn", pcmB64 })}\n`);
      });
      return Number.isFinite(prob) ? Math.max(0, Math.min(1, prob)) : null;
    } catch {
      return null;
    }
  }

  reset(): void {
    this.proc.stdin.write(`${JSON.stringify({ type: "reset" })}\n`);
  }

  dispose(): void {
    this.proc.kill();
  }
}
