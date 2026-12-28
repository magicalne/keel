#!/usr/bin/env bun
/**
 * Keel PC CLI ADE (`keel [workspace-dir]`, `keel attach`, `keel serve`,
 * `keel setup-voice`, `keel pair`, `keel status`).
 */

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { keelDir, startPersonalDaemon } from "@keel/daemon";
import type { PairInfo } from "@keel/protocol";
import { expandHomePath } from "@keel/workspace-worktree";
import qrcode from "qrcode";
import { runSetupVoice } from "./setup-voice.ts";
import { runPiStyleCli } from "./ui/app.ts";

const SUBCOMMANDS = new Set(["attach", "serve", "setup-voice", "pair", "status", "help"]);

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
  throw new Error("No Keel daemon pairing info found. Launch `keel` or pass --url and --token.");
}

async function printPairQr(pair: PairInfo): Promise<void> {
  const url = pair.urls[0] ?? `http://${pair.host}:${pair.port}/?pair=${pair.token}`;
  console.log(`\nMachine:     ${pair.machine} (${pair.profileId})`);
  console.log(`Fingerprint: ${pair.fingerprint}`);
  console.log(`Pair URL:    ${url}\n`);
  const qr = await qrcode.toString(url, {
    type: "terminal",
    small: true,
    errorCorrectionLevel: "L",
  });
  console.log(qr);
}

async function probeRunningDaemon(port: number): Promise<boolean> {
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(400),
    });
    if (!resp.ok) return false;
    const body = (await resp.json()) as { ok?: boolean; profileId?: string };
    return body.ok === true && typeof body.profileId === "string";
  } catch {
    return false;
  }
}

async function runUnifiedAde(opts: {
  workspaceDir: string;
  host: string;
  port: number;
  voice: boolean;
}): Promise<void> {
  const tryAttachExisting = async (): Promise<boolean> => {
    const alive = await probeRunningDaemon(opts.port);
    if (!alive) return false;
    try {
      const conn = loadSavedConnection(`ws://127.0.0.1:${opts.port}/ws`);
      await runPiStyleCli({
        url: conn.url,
        token: conn.token,
        initialNotice: `attached :${opts.port}`,
      });
      return true;
    } catch {
      return false;
    }
  };

  if (await tryAttachExisting()) return;

  let notify: ((msg: string) => void) | undefined;
  let started: Awaited<ReturnType<typeof startPersonalDaemon>>;
  try {
    started = await startPersonalDaemon({
      host: opts.host,
      port: opts.port,
      workspaceDir: opts.workspaceDir,
      voice: opts.voice,
      quiet: true,
      onNotice: (msg) => notify?.(msg),
    });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EADDRINUSE" && (await tryAttachExisting())) return;
    throw err;
  }

  await runPiStyleCli({
    url: `ws://127.0.0.1:${started.pair.port}/ws`,
    token: started.token,
    initialNotice: opts.voice ? "voice warming…" : "voice off",
    registerNotice: (fn) => {
      notify = fn;
    },
    onClose: started.close,
  });
}

export async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--version") || args.includes("-v")) {
    console.log("keel 0.8.0");
    return;
  }
  if (args.includes("--help") || args.includes("-h") || args[0] === "help") {
    console.log(
      [
        "keel 0.8.0 — Unified pi-style multi-agent ADE (inline CLI + LAN daemon + local voice)",
        "",
        "Usage:",
        "  keel [workspace-dir] [--workspace <dir>] [--host <ip>] [--port <n>] [--no-voice]",
        "      Launch unified Keel ADE (auto-attaches if already running on port)",
        "  keel attach [--url <ws://...>] [--token <token>]     Attach another CLI terminal",
        "  keel serve [--workspace <dir>] [--host <ip>] [--port <n>] [--no-voice]",
        "      Run headless LAN daemon only",
        "  keel setup-voice [--tts=piper|kokoro|none] [--all] [--no-turn] [--check]",
        "      Download local STT/TTS/turn models",
        "  keel pair [--url <ws://...>] [--token <token>]       Print LAN pairing QR code",
        "  keel status [--url <ws://...>] [--token <token>]     Check daemon health JSON",
        "",
        "Shortcuts (inside Keel):",
        "  Ctrl+T voice   Ctrl+P model   Ctrl+K switch   Ctrl+R repo   Ctrl+Q pair   /help all",
        "Key Commands:",
        "  /pair  /switch  /model  /agent  /repo  /import <path>  /review  /ship  /voice  /help",
      ].join("\n"),
    );
    return;
  }

  const first = args[0];
  const isSub = first !== undefined && SUBCOMMANDS.has(first);
  const sub = isSub ? first : "ade";
  const flag = (name: string) => {
    const idx = args.indexOf(name);
    return idx !== -1 ? args[idx + 1] : undefined;
  };

  if (sub === "setup-voice") {
    const code = await runSetupVoice(args.slice(1));
    process.exit(code);
  }

  if (sub === "serve") {
    const workspaceDir = resolve(
      expandHomePath(flag("--workspace") ?? flag("--repo") ?? process.cwd()),
    );
    const { close } = await startPersonalDaemon({
      host: flag("--host") ?? "127.0.0.1",
      port: Number(flag("--port") ?? 8790),
      workspaceDir,
      voice: args.includes("--voice") || !args.includes("--no-voice"),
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

  if (sub === "attach") {
    const conn = loadSavedConnection(flag("--url"), flag("--token"));
    await runPiStyleCli(conn);
    return;
  }

  const positionalWorkspace = first && !first.startsWith("-") && !isSub ? first : undefined;
  const workspaceDir = resolve(
    expandHomePath(flag("--workspace") ?? flag("--repo") ?? positionalWorkspace ?? process.cwd()),
  );
  await runUnifiedAde({
    workspaceDir,
    host: flag("--host") ?? "0.0.0.0",
    port: Number(flag("--port") ?? 8790),
    voice: !args.includes("--no-voice"),
  });
}

if (import.meta.main) {
  await main();
}
