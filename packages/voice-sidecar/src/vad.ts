import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const VAD_WINDOW_SAMPLES = 512;

export interface VadEngine {
  prob(window: Float32Array): Promise<number>;
  reset?(): void;
  dispose?(): void;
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

  if (opts.workerCommand && opts.workerCommand.length > 0) {
    const [command, ...rest] = opts.workerCommand;
    if (command) return { command, args: [...rest, modelPath] };
  }

  const fromEnv = env.KEEL_VAD_WORKER_CMD?.trim();
  if (fromEnv) {
    const parts = fromEnv.split(/\s+/).filter(Boolean);
    const [command, ...rest] = parts;
    if (command) return { command, args: [...rest, modelPath] };
  }

  if (!isCompiled) {
    for (const name of ["vad-worker.mjs", "vadProcess.ts"]) {
      const entry = join(moduleDir, name);
      if (existsSync(entry)) {
        return { command: execPath, args: [entry, modelPath] };
      }
    }
  }

  return null;
}

export class SileroVad implements VadEngine {
  private readonly proc: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (p: number) => void; reject: (err: Error) => void }
  >();

  private constructor(proc: ChildProcessWithoutNullStreams) {
    this.proc = proc;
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
    opts: { workerCommand?: string[] } = {},
  ): Promise<SileroVad> {
    const resolvedModel = resolveVadModelPath(modelPath);
    if (!resolvedModel) {
      throw new Error(
        "Silero VAD model not found (set KEEL_VAD_MODEL or place silero_vad.onnx in ~/.keel/models/vad/)",
      );
    }
    const worker = resolveVadWorkerCommand(resolvedModel, { workerCommand: opts.workerCommand });
    if (!worker) {
      throw new Error(
        "Silero VAD worker entrypoint not found (set KEEL_VAD_WORKER_CMD or run from the Keel repository)",
      );
    }
    const proc = spawn(worker.command, worker.args, {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const vad = new SileroVad(proc);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("VAD worker startup timeout")), 15_000);
      const onData = (chunk: Buffer) => {
        if (chunk.toString("utf8").includes("ready")) {
          clearTimeout(timer);
          proc.stdout.off("data", onData);
          resolve();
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
    return vad;
  }

  prob(window: Float32Array): Promise<number> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(`${JSON.stringify({ id, type: "prob", pcm: Array.from(window) })}\n`);
    });
  }

  reset(): void {
    this.proc.stdin.write(`${JSON.stringify({ type: "reset" })}\n`);
  }

  dispose(): void {
    this.proc.kill();
  }
}
