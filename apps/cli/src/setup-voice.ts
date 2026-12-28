/**
 * Pure-Node/Bun voice model downloader for Keel (`keel setup-voice` / `bun run setup:voice`).
 * Zero native addons so it compiles cleanly into standalone Linux x64 & macOS arm64 CLI binaries.
 *
 * Defaults:
 *   STT: parakeet-unified-en-0.6b-Q8_0.gguf -> ~/.keel/models/stt/
 *   TTS: vits-piper-en_US-amy-medium       -> ~/.keel/models/tts/  (fast default)
 *   Alt: Kokoro-82M-v1.0-ONNX              -> ~/.keel/models/tts/  (--tts=kokoro or --all)
 */

import { spawn } from "node:child_process";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

interface DownloadJob {
  url: string;
  dest: string;
  minBytes: number;
  note: string;
  extractInto?: string;
  payload?: string;
}

function modelsRoot(): string {
  const env = process.env.KEEL_MODELS_DIR?.trim();
  return env || join(homedir(), ".keel", "models");
}

function isJobPresent(job: DownloadJob): boolean {
  if (job.payload && job.extractInto && existsSync(join(job.extractInto, job.payload))) {
    return true;
  }
  return existsSync(job.dest) && statSync(job.dest).size >= job.minBytes;
}

async function attemptDownload(job: DownloadJob): Promise<void> {
  const partial = `${job.dest}.part`;
  const startAt = existsSync(partial) ? statSync(partial).size : 0;
  const abort = new AbortController();
  let lastByteAt = Date.now();
  const watchdog = setInterval(() => {
    if (Date.now() - lastByteAt > 90_000) {
      abort.abort(new Error("download stalled (no bytes for 90s)"));
    }
  }, 5_000);
  try {
    const res = await fetch(job.url, {
      ...(startAt > 0 ? { headers: { range: `bytes=${startAt}-` } } : {}),
      signal: abort.signal,
    });
    if (!res.ok && res.status !== 206) {
      const retryAfter = Number(res.headers.get("retry-after") ?? "");
      throw new Error(
        retryAfter > 0 && Number.isFinite(retryAfter)
          ? `HTTP ${res.status}; retry-after=${retryAfter}`
          : `HTTP ${res.status}`,
      );
    }
    const resumed = res.status === 206;
    if (startAt > 0 && !resumed) {
      throw new Error("server ignored resume range; delete .part and retry");
    }
    const total = (resumed ? startAt : 0) + Number(res.headers.get("content-length") ?? 0);
    let seen = resumed ? startAt : 0;
    lastByteAt = Date.now();
    const progressTimer = setInterval(() => {
      const of = total ? ` / ${(total / 1e6).toFixed(0)} MB` : "";
      process.stdout.write(`\r  ↓ ${job.note}: ${(seen / 1e6).toFixed(1)} MB${of}   `);
    }, 1000);
    try {
      if (!res.body) throw new Error("empty response body");
      const counter = new Transform({
        transform(chunk, _enc, cb) {
          seen += chunk.byteLength;
          lastByteAt = Date.now();
          cb(null, chunk);
        },
      });
      await pipeline(
        res.body as unknown as NodeJS.ReadableStream,
        counter,
        createWriteStream(partial, { flags: resumed ? "a" : "w" }),
        { signal: abort.signal },
      );
    } finally {
      clearInterval(progressTimer);
    }
    const size = statSync(partial).size;
    if (size < job.minBytes) {
      unlinkSync(partial);
      throw new Error(`download too small (${size} bytes) — deleted, retry`);
    }
    renameSync(partial, job.dest);
    process.stdout.write(`\r  ✓ ${job.note} (${(size / 1e6).toFixed(1)} MB)            \n`);
  } finally {
    clearInterval(watchdog);
  }
}

async function downloadWithRetry(job: DownloadJob): Promise<void> {
  if (isJobPresent(job)) {
    console.log(`  ✓ ${job.note} (already present)`);
    return;
  }
  mkdirSync(dirname(job.dest), { recursive: true });
  let lastErr: Error | undefined;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      await attemptDownload(job);
      return;
    } catch (err) {
      lastErr = err as Error;
      if (/^HTTP 4/.test(lastErr.message) && !/^HTTP (408|429)/.test(lastErr.message)) break;
      if (attempt < 6) {
        const retryAfter = /retry-after=(\d+)/.exec(lastErr.message);
        const waitMs = retryAfter ? Math.min(Number(retryAfter[1]) * 1000, 60_000) : 1000 * attempt;
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
  }
  throw lastErr ?? new Error("download failed");
}

function buildJobs(
  root: string,
  opts: { stt: boolean; turn: boolean; ttsSet: Set<string> },
): DownloadJob[] {
  const jobs: DownloadJob[] = [];
  if (opts.turn) {
    jobs.push({
      url: "https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/main/smart-turn-v3.2-cpu.onnx",
      dest: join(root, "vad", "smart-turn-v3.2-cpu.onnx"),
      minBytes: 5 * 1024 * 1024,
      note: "Turn: smart-turn-v3.2-cpu.onnx (Pipecat prosodic EOU)",
    });
  }
  if (opts.stt) {
    jobs.push({
      url: "https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf/resolve/main/parakeet-unified-en-0.6b-Q8_0.gguf",
      dest: join(root, "stt", "parakeet-unified-en-0.6b-Q8_0.gguf"),
      minBytes: 500 * 1024 * 1024,
      note: "STT: parakeet-unified-en-0.6b Q8_0 (transcribe.cpp GGUF)",
    });
  }
  if (opts.ttsSet.has("piper")) {
    jobs.push({
      url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-en_US-amy-medium.tar.bz2",
      dest: join(root, "tts", "vits-piper-en_US-amy-medium.tar.bz2"),
      extractInto: join(root, "tts"),
      payload: "vits-piper-en_US-amy-medium",
      minBytes: 50 * 1024 * 1024,
      note: "TTS: piper en_US-amy-medium (sherpa-onnx vits)",
    });
  }
  if (opts.ttsSet.has("kokoro")) {
    const dir = join(root, "tts", "Kokoro-82M-v1.0-ONNX");
    const base = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main";
    for (const [rel, minBytes] of [
      ["config.json", 16],
      ["tokenizer.json", 1024],
      ["tokenizer_config.json", 16],
      ["onnx/model_quantized.onnx", 80 * 1024 * 1024],
      ["voices/af_heart.bin", 200 * 1024],
    ] as const) {
      jobs.push({
        url: `${base}/${rel}`,
        dest: join(dir, rel),
        minBytes,
        note: `TTS: kokoro-82M q8 (${rel})`,
      });
    }
  }
  return jobs;
}

export async function runSetupVoice(argv: string[]): Promise<number> {
  const ttsFlag = argv.find((a) => a.startsWith("--tts="))?.slice(6);
  const stt = !argv.includes("--no-stt");
  const turn = !argv.includes("--no-turn");
  const checkOnly = argv.includes("--check") || argv.includes("--dry-run");
  const ttsSet = new Set<string>(argv.includes("--all") ? ["piper", "kokoro"] : []);
  if (!argv.includes("--all") && ttsFlag !== "none") {
    ttsSet.add(ttsFlag || "piper");
  }

  const root = modelsRoot();
  const jobs = buildJobs(root, { stt, turn, ttsSet });
  console.log(`Keel voice setup → ${root}\n`);

  if (checkOnly) {
    let missing = 0;
    for (const job of jobs) {
      const ok = isJobPresent(job);
      if (!ok) missing += 1;
      console.log(`  ${ok ? "✓" : "○"} ${job.note} (${ok ? "already present" : "missing"})`);
    }
    console.log(
      missing === 0
        ? "\nAll selected voice models are installed."
        : `\n${missing} file(s) missing — run \`keel setup-voice\` without --check to download.`,
    );
    return 0;
  }

  let failed = false;
  for (const job of jobs) {
    try {
      await downloadWithRetry(job);
    } catch (err) {
      failed = true;
      console.error(`\n  ✗ ${job.note}: ${(err as Error).message}`);
    }
  }

  for (const job of jobs) {
    if (!job.extractInto || !job.payload) continue;
    if (!existsSync(job.dest) || existsSync(join(job.extractInto, job.payload))) continue;
    console.log(`  extracting ${job.payload}…`);
    await new Promise<void>((resolve, reject) => {
      const proc = spawn("tar", ["xjf", job.dest, "-C", job.extractInto!], { stdio: "inherit" });
      proc.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`tar exited ${code}`))));
      proc.on("error", reject);
    });
  }

  console.log(
    failed
      ? "\nSome downloads failed — re-run to resume."
      : "\nDone. Start Keel with `keel` (or `keel ~/Workspace`).",
  );
  return failed ? 1 : 0;
}
