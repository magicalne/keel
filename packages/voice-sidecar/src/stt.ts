/**
 * Local STT resolver checking $KEEL_MODELS_DIR -> ~/.keel/models.
 */

import { constants, accessSync, existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { VoiceReadyInfo } from "@keel/protocol";

function isReadableFile(p: string): boolean {
  try {
    if (!statSync(p).isFile()) return false;
    accessSync(p, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveModelsDirs(): string[] {
  const dirs: string[] = [];
  if (process.env.KEEL_MODELS_DIR?.trim()) dirs.push(process.env.KEEL_MODELS_DIR.trim());
  dirs.push(join(homedir(), ".keel", "models"));
  return dirs;
}

export function resolveSttModelPath(): { path: string; id: string } | null {
  const explicit = process.env.KEEL_STT_MODEL;
  if (explicit && isReadableFile(explicit)) {
    return { path: explicit, id: explicit };
  }
  for (const root of resolveModelsDirs()) {
    const sttDir = join(root, "stt");
    if (!existsSync(sttDir)) continue;
    const files = readdirSync(sttDir)
      .filter((f) => f.endsWith(".gguf") && isReadableFile(join(sttDir, f)))
      .sort();
    const pick = files.find((f) => /parakeet/i.test(f)) ?? files[0];
    if (pick) return { path: join(sttDir, pick), id: pick };
  }
  return null;
}

export interface SttEngine {
  readonly status: VoiceReadyInfo;
  transcribe(samples16k: Float32Array): Promise<string>;
}

export async function createLocalStt(): Promise<SttEngine> {
  const resolved = resolveSttModelPath();
  if (!resolved) {
    return {
      status: {
        ready: false,
        reason: "no local STT .gguf model found in ~/.keel/models/stt (or $KEEL_MODELS_DIR/stt)",
      },
      transcribe: async () => "",
    };
  }
  try {
    const tc = (await import("transcribe-cpp")) as typeof import("transcribe-cpp");
    const model = await tc.TranscribeModel.load(resolved.path);
    return {
      status: { ready: true, label: resolved.id },
      async transcribe(samples16k: Float32Array): Promise<string> {
        // Append 0.6s trailing silence so short utterances don't clip.
        const padded = new Float32Array(samples16k.length + 9600);
        padded.set(samples16k);
        const result = await model.transcribe(padded);
        return (result.text ?? "").trim();
      },
    };
  } catch (err) {
    return {
      status: { ready: false, reason: `failed to load STT: ${(err as Error).message}` },
      transcribe: async () => "",
    };
  }
}
