/**
 * Local text-to-speech engines for @keel/voice-sidecar.
 * Order in auto mode (KEEL_TTS_PROVIDER=auto|piper|kokoro|macos-say|espeak-ng):
 *   1. Piper VITS via sherpa-onnx-node (fast CPU streaming, 22.05 kHz)
 *   2. Kokoro 82M ONNX via kokoro-js (high naturalness, 24 kHz)
 *   3. OS fallback: `say` on macOS, `espeak-ng` on Linux
 */

import { execFileSync, spawn } from "node:child_process";
import {
  constants,
  accessSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { VoiceReadyInfo } from "@keel/protocol";
import { resolveModelsDirs } from "./stt.ts";
import { decodeWav } from "./wav.ts";

export interface TtsChunk {
  pcm: Buffer;
  rate: number;
}

export interface TtsEngine {
  readonly id: "piper" | "kokoro" | "macos-say" | "espeak-ng" | "fake" | "none";
  readonly status: VoiceReadyInfo;
  warm(): Promise<boolean>;
  synthesize(text: string, signal?: AbortSignal): AsyncIterable<TtsChunk>;
}

function makeAbortError(message: string): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw makeAbortError("tts synthesis aborted");
}

function findExecutable(name: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // keep scanning
    }
  }
  return null;
}

function wordCount(s: string): number {
  const t = s.trim();
  return t ? t.split(/\s+/).length : 0;
}

/**
 * Split prose into phrase-sized generation units for low time-to-first-audio.
 * Short opening phrase speaks fast; subsequent chunks decode behind playback.
 */
export function streamSegments(text: string, firstWords = 6, restWords = 20): string[] {
  const clauses: string[] = [];
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    const trimmed = sentence.trim();
    if (!trimmed) continue;
    let current = "";
    for (const part of trimmed.split(/(?<=[,;:])\s+/)) {
      const candidate = current ? `${current} ${part}` : part;
      if (wordCount(candidate) > Math.max(restWords, wordCount(part)) && current) {
        clauses.push(current);
        current = part;
      } else {
        current = candidate;
      }
    }
    if (current) clauses.push(current);
  }
  const segments: string[] = [];
  for (const clause of clauses) {
    const budget = segments.length === 0 ? firstWords : restWords;
    if (wordCount(clause) <= budget) {
      segments.push(clause);
      continue;
    }
    const words = clause.split(/\s+/);
    for (let off = 0; off < words.length; off += budget) {
      segments.push(words.slice(off, off + budget).join(" "));
    }
  }
  return segments.filter((s) => s.trim().length > 0);
}

/** Convert Float32 PCM (-1..1) into ~chunkMs little-endian PCM16 Buffers. */
export async function* floatPcmChunks(
  samples: Float32Array,
  rate: number,
  chunkMs = 50,
  signal?: AbortSignal,
): AsyncIterable<TtsChunk> {
  const perChunk = Math.max(1, Math.floor((rate * chunkMs) / 1000));
  for (let off = 0; off < samples.length; off += perChunk) {
    throwIfAborted(signal);
    const n = Math.min(perChunk, samples.length - off);
    const buf = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) {
      const v = Math.max(-1, Math.min(1, samples[off + i] ?? 0));
      buf.writeInt16LE(Math.round(v * 32767), i * 2);
    }
    yield { pcm: buf, rate };
  }
}

/**
 * Serializes uncancellable native TTS calls while racing AbortSignal immediately
 * so barge-in never blocks waiting for an in-flight chunk.
 */
class GenerateQueue {
  private serial: Promise<unknown> = Promise.resolve();

  schedule<T>(gen: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const p = this.serial.then(() => {
      if (signal?.aborted) throw makeAbortError("tts generation aborted");
      return gen();
    });
    this.serial = p.then(
      () => {},
      () => {},
    );
    if (!signal) return p;
    return Promise.race([
      p,
      new Promise<never>((_, reject) => {
        if (signal.aborted) {
          reject(makeAbortError("tts generation aborted"));
          return;
        }
        signal.addEventListener("abort", () => reject(makeAbortError("tts generation aborted")), {
          once: true,
        });
      }),
    ]);
  }
}

// ------------------------------------------------------------------ Piper (sherpa-onnx-node)

function findOnnxInDir(dir: string): string {
  try {
    if (!statSync(dir).isDirectory()) return "";
    const onnx = readdirSync(dir).find((f) => f.endsWith(".onnx"));
    return onnx ? join(dir, onnx) : "";
  } catch {
    return "";
  }
}

function isDirOrSymlinkDir(fullPath: string): boolean {
  try {
    return statSync(fullPath).isDirectory();
  } catch {
    return false;
  }
}

function defaultPiperSearchDirs(): string[] {
  const dirs: string[] = [];
  if (process.env.KEEL_TTS_MODEL?.trim()) dirs.push(process.env.KEEL_TTS_MODEL.trim());
  for (const root of resolveModelsDirs()) {
    const ttsDir = join(root, "tts");
    if (!existsSync(ttsDir)) continue;
    try {
      for (const entry of readdirSync(ttsDir, { withFileTypes: true })) {
        const full = join(ttsDir, entry.name);
        if (/vits|piper/i.test(entry.name) && isDirOrSymlinkDir(full)) {
          dirs.push(full);
        }
      }
    } catch {
      // ignore unreadable dir
    }
  }
  return dirs;
}

export function resolvePiperModel(
  searchDirs?: string[],
): { dir: string; onnx: string } | { reason: string } {
  const dirs = searchDirs ?? defaultPiperSearchDirs();
  for (const dir of dirs) {
    const onnx = findOnnxInDir(dir);
    if (!onnx) continue;
    if (existsSync(join(dir, "tokens.txt")) && existsSync(join(dir, "espeak-ng-data"))) {
      return { dir, onnx };
    }
  }
  return {
    reason:
      "no complete Piper model found in ~/.keel/models/tts (run `keel setup-voice` or set KEEL_TTS_MODEL)",
  };
}

type SherpaAddon = { OfflineTts: new (cfg: Record<string, unknown>) => any };

function loadSherpaAddon(): SherpaAddon | null {
  try {
    return createRequire(import.meta.url)("sherpa-onnx-node") as SherpaAddon;
  } catch {
    return null;
  }
}

export class SherpaPiperTts implements TtsEngine {
  readonly id = "piper" as const;
  private readonly model: { dir: string; onnx: string } | { reason: string };
  private readonly queue = new GenerateQueue();
  private loading: Promise<{
    generate(text: string): Promise<{ samples: Float32Array; rate: number }>;
  } | null> | null = null;
  private currentStatus: VoiceReadyInfo;

  constructor(searchDirs?: string[]) {
    this.model = resolvePiperModel(searchDirs);
    this.currentStatus =
      "reason" in this.model
        ? { ready: false, reason: this.model.reason }
        : { ready: true, label: this.model.onnx.split("/").pop() ?? "piper" };
  }

  get status(): VoiceReadyInfo {
    return this.currentStatus;
  }

  async warm(): Promise<boolean> {
    if ("reason" in this.model) return false;
    return (await this.ensureEngine()) !== null;
  }

  private ensureEngine() {
    this.loading ??= (async () => {
      if ("reason" in this.model) return null;
      const addon = loadSherpaAddon();
      if (!addon) {
        this.currentStatus = {
          ready: false,
          reason: "sherpa-onnx-node optional dependency not installed",
        };
        this.loading = null;
        return null;
      }
      try {
        const tts = new addon.OfflineTts({
          model: {
            vits: {
              model: this.model.onnx,
              tokens: join(this.model.dir, "tokens.txt"),
              dataDir: join(this.model.dir, "espeak-ng-data"),
            },
          },
          numThreads: 2,
          debug: false,
          provider: "cpu",
        });
        return {
          generate: async (text: string) => {
            const audio = await tts.generateAsync({ text, sid: 0, speed: 1.0 });
            return { samples: audio.samples as Float32Array, rate: Number(audio.sampleRate) };
          },
        };
      } catch (err) {
        this.currentStatus = {
          ready: false,
          reason: `piper failed to load: ${(err as Error).message}`,
        };
        this.loading = null;
        return null;
      }
    })();
    return this.loading;
  }

  async *synthesize(text: string, signal?: AbortSignal): AsyncIterable<TtsChunk> {
    if ("reason" in this.model) throw new Error(this.model.reason);
    const engine = await this.ensureEngine();
    if (!engine) throw new Error(this.currentStatus.reason ?? "piper engine unavailable");
    for (const seg of streamSegments(text)) {
      throwIfAborted(signal);
      const { samples, rate } = await this.queue.schedule(() => engine.generate(seg), signal);
      yield* floatPcmChunks(samples, rate, 50, signal);
    }
  }
}

// ------------------------------------------------------------------ Kokoro (kokoro-js)

const KOKORO_REPO_DIR = "models--onnx-community--Kokoro-82M-v1.0-ONNX";

function findKokoroOnnx(dir: string): string {
  const onnxDir = join(dir, "onnx");
  try {
    const files = readdirSync(onnxDir);
    for (const want of ["model_quantized.onnx", "model.onnx"]) {
      if (files.includes(want)) return join(onnxDir, want);
    }
  } catch {
    // missing dir
  }
  return "";
}

function defaultKokoroSearchDirs(): string[] {
  const dirs: string[] = [];
  if (process.env.KEEL_TTS_MODEL?.trim()) dirs.push(process.env.KEEL_TTS_MODEL.trim());
  for (const root of resolveModelsDirs()) {
    const ttsDir = join(root, "tts");
    if (!existsSync(ttsDir)) continue;
    try {
      for (const entry of readdirSync(ttsDir, { withFileTypes: true })) {
        const full = join(ttsDir, entry.name);
        if (/kokoro/i.test(entry.name) && isDirOrSymlinkDir(full)) {
          dirs.push(full);
        }
      }
    } catch {
      // ignore
    }
  }
  const hfCache = join(homedir(), ".cache", "huggingface", "hub", KOKORO_REPO_DIR, "snapshots");
  try {
    for (const snap of readdirSync(hfCache)) {
      dirs.push(join(hfCache, snap));
    }
  } catch {
    // not cached
  }
  return dirs;
}

export function resolveKokoroModel(searchDirs?: string[]): { dir: string } | { reason: string } {
  const dirs = searchDirs ?? defaultKokoroSearchDirs();
  for (const dir of dirs) {
    if (existsSync(dir) && findKokoroOnnx(dir)) return { dir };
  }
  return {
    reason: "no Kokoro model found in ~/.keel/models/tts (run `keel setup-voice --tts=kokoro`)",
  };
}

export class KokoroTts implements TtsEngine {
  readonly id = "kokoro" as const;
  private readonly model: { dir: string } | { reason: string };
  private readonly voice = process.env.KEEL_KOKORO_VOICE?.trim() || "af_heart";
  private readonly queue = new GenerateQueue();
  private loading: Promise<{
    generate(text: string): Promise<{ audio: Float32Array; rate: number }>;
  } | null> | null = null;
  private currentStatus: VoiceReadyInfo;

  constructor(searchDirs?: string[]) {
    this.model = resolveKokoroModel(searchDirs);
    this.currentStatus =
      "reason" in this.model
        ? { ready: false, reason: this.model.reason }
        : { ready: true, label: `kokoro:${this.voice}` };
  }

  get status(): VoiceReadyInfo {
    return this.currentStatus;
  }

  async warm(): Promise<boolean> {
    if ("reason" in this.model) return false;
    return (await this.ensureEngine()) !== null;
  }

  private ensureEngine() {
    this.loading ??= (async () => {
      if ("reason" in this.model) return null;
      try {
        const mod = (await import("kokoro-js")) as unknown as {
          KokoroTTS: {
            from_pretrained(
              repo: string,
              opts?: Record<string, unknown>,
            ): Promise<{
              generate(
                text: string,
                opts?: Record<string, unknown>,
              ): Promise<{ audio: Float32Array }>;
              sampling_rate?: number;
            }>;
          };
        };
        const tts = await mod.KokoroTTS.from_pretrained(this.model.dir, {
          dtype: "q8",
          device: "cpu",
        });
        const rate = Number(tts.sampling_rate ?? 24_000);
        return {
          generate: async (text: string) => {
            const out = await tts.generate(text, { voice: this.voice });
            return { audio: out.audio, rate };
          },
        };
      } catch (err) {
        this.currentStatus = {
          ready: false,
          reason: `kokoro failed to load: ${(err as Error).message}`,
        };
        this.loading = null;
        return null;
      }
    })();
    return this.loading;
  }

  async *synthesize(text: string, signal?: AbortSignal): AsyncIterable<TtsChunk> {
    if ("reason" in this.model) throw new Error(this.model.reason);
    const engine = await this.ensureEngine();
    if (!engine) throw new Error(this.currentStatus.reason ?? "kokoro engine unavailable");
    for (const seg of streamSegments(text)) {
      throwIfAborted(signal);
      const { audio, rate } = await this.queue.schedule(() => engine.generate(seg), signal);
      yield* floatPcmChunks(audio, rate, 50, signal);
    }
  }
}

// ------------------------------------------------------------------ OS fallbacks

function pickSayVoice(): string {
  const preferred = ["Ava (Premium)", "Zoe (Premium)", "Ava", "Samantha"];
  try {
    const list = execFileSync("say", ["-v", "?"], { encoding: "utf8" });
    for (const want of preferred) {
      if (list.split("\n").some((l) => l.includes(want))) return want;
    }
  } catch {
    // non-darwin or say missing
  }
  return "Samantha";
}

export class MacosSayTts implements TtsEngine {
  readonly id = "macos-say" as const;
  readonly status: VoiceReadyInfo;
  private readonly voice: string;
  private readonly unavailableReason: string | null;

  constructor(voice?: string) {
    this.voice = voice ?? process.env.KEEL_SAY_VOICE?.trim() ?? pickSayVoice();
    this.unavailableReason =
      process.platform === "darwin" ? null : "macos `say` is only available on macOS";
    this.status = this.unavailableReason
      ? { ready: false, reason: this.unavailableReason }
      : { ready: true, label: `say:${this.voice}` };
  }

  async warm(): Promise<boolean> {
    return this.status.ready;
  }

  async *synthesize(text: string, signal?: AbortSignal): AsyncIterable<TtsChunk> {
    if (this.unavailableReason) throw new Error(this.unavailableReason);
    const dir = mkdtempSync(join(tmpdir(), "keel-say-"));
    const wavPath = join(dir, "out.wav");
    try {
      await new Promise<void>((resolve, reject) => {
        const proc = spawn("say", [
          "-v",
          this.voice,
          "--data-format=LEI16@22050",
          "-o",
          wavPath,
          text,
        ]);
        const onAbort = () => proc.kill("SIGKILL");
        signal?.addEventListener("abort", onAbort, { once: true });
        proc.on("exit", (code) => {
          signal?.removeEventListener("abort", onAbort);
          if (signal?.aborted) reject(makeAbortError("say aborted"));
          else if (code === 0) resolve();
          else reject(new Error(`say exited ${code}`));
        });
        proc.on("error", (err) => {
          signal?.removeEventListener("abort", onAbort);
          reject(signal?.aborted ? makeAbortError("say aborted") : err);
        });
      });
      throwIfAborted(signal);
      const wav = decodeWav(readFileSync(wavPath));
      yield* floatPcmChunks(wav.samples, wav.sampleRate, 50, signal);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

export class EspeakNgTts implements TtsEngine {
  readonly id = "espeak-ng" as const;
  readonly status: VoiceReadyInfo;
  private readonly voice: string;
  private readonly wpm: number;
  private readonly bin: string | null;
  private readonly unavailableReason: string | null;

  constructor(voice?: string) {
    this.voice = voice ?? process.env.KEEL_ESPEAK_VOICE?.trim() ?? "en-us";
    const parsedWpm = Number(process.env.KEEL_ESPEAK_WPM ?? 150);
    this.wpm = Number.isFinite(parsedWpm) && parsedWpm > 40 ? parsedWpm : 150;
    this.bin = findExecutable("espeak-ng");
    this.unavailableReason = this.bin
      ? null
      : "espeak-ng not found on PATH (install espeak-ng or run `keel setup-voice`)";
    this.status = this.unavailableReason
      ? { ready: false, reason: this.unavailableReason }
      : { ready: true, label: `espeak-ng:${this.voice}` };
  }

  async warm(): Promise<boolean> {
    return this.status.ready;
  }

  async *synthesize(text: string, signal?: AbortSignal): AsyncIterable<TtsChunk> {
    if (this.unavailableReason || !this.bin) {
      throw new Error(this.unavailableReason ?? "espeak-ng unavailable");
    }
    const wavBuf = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const proc = spawn(this.bin!, ["-v", this.voice, "-s", String(this.wpm), "--stdout", text]);
      const onAbort = () => proc.kill("SIGKILL");
      signal?.addEventListener("abort", onAbort, { once: true });
      proc.stdout.on("data", (c: Buffer) => chunks.push(c));
      proc.stderr.on("data", () => {});
      proc.on("close", (code) => {
        signal?.removeEventListener("abort", onAbort);
        if (signal?.aborted) reject(makeAbortError("espeak-ng aborted"));
        else if (code === 0) resolve(Buffer.concat(chunks));
        else reject(new Error(`espeak-ng exited ${code}`));
      });
      proc.on("error", (err) => {
        signal?.removeEventListener("abort", onAbort);
        reject(signal?.aborted ? makeAbortError("espeak-ng aborted") : err);
      });
    });
    throwIfAborted(signal);
    const wav = decodeWav(wavBuf);
    yield* floatPcmChunks(wav.samples, wav.sampleRate, 50, signal);
  }
}

export function createLocalTts(): TtsEngine {
  const pref = (process.env.KEEL_TTS_PROVIDER ?? "auto").trim().toLowerCase();
  if (pref === "piper") return new SherpaPiperTts();
  if (pref === "kokoro") return new KokoroTts();
  if (pref === "macos-say") return new MacosSayTts();
  if (pref === "espeak-ng") return new EspeakNgTts();

  const piper = new SherpaPiperTts();
  if (piper.status.ready) return piper;

  const kokoro = new KokoroTts();
  if (kokoro.status.ready) return kokoro;

  const osFallback = process.platform === "darwin" ? new MacosSayTts() : new EspeakNgTts();
  if (osFallback.status.ready) return osFallback;

  return {
    id: "none",
    status: {
      ready: false,
      reason: "no TTS model/engine ready — run `keel setup-voice` to install Piper TTS",
    },
    warm: async () => false,
    synthesize: () => ({
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.reject(new Error("no TTS engine available")),
      }),
    }),
  };
}
