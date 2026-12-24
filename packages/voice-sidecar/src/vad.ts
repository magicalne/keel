import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const VAD_WINDOW_SAMPLES = 512;

export interface VadEngine {
  prob(window: Float32Array): Promise<number>;
  reset?(): void;
  dispose?(): void;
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

  static async create(modelPath?: string): Promise<SileroVad> {
    const here = dirname(fileURLToPath(import.meta.url));
    const resolvedModel = modelPath ?? join(here, "..", "assets", "silero_vad.onnx");
    const entry = join(here, "vadProcess.ts");
    const proc = spawn(process.execPath, [entry, resolvedModel], {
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
