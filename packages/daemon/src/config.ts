import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import type { ExecutionMode, PairInfo, ThinkingEffort } from "@keel/protocol";

export function keelDir(): string {
  return process.env.KEEL_DIR?.trim() || join(homedir(), ".keel");
}

export interface KeelHostConfig {
  token: string;
  machine: string;
  defaultProfile: string;
  defaultAgent?: string;
  metaProvider?: string;
  metaModel?: string;
  defaultModel?: string;
  defaultThinkingLevel?: ThinkingEffort;
  defaultMode?: ExecutionMode;
  ttsProvider?: string;
  ttsMuted?: boolean;
}

export function loadOrCreateHostConfig(dir = keelDir()): KeelHostConfig {
  mkdirSync(dir, { recursive: true });
  const cfgPath = join(dir, "config.json");
  if (existsSync(cfgPath)) {
    return JSON.parse(readFileSync(cfgPath, "utf8")) as KeelHostConfig;
  }
  const cfg: KeelHostConfig = {
    token: randomBytes(32).toString("hex"),
    machine: hostname(),
    defaultProfile: "personal-ade",
    defaultAgent: "pi",
    defaultThinkingLevel: "off",
    defaultMode: "accept-edits",
    ttsProvider: "auto",
    ttsMuted: false,
  };
  saveHostConfig(cfg, dir);
  return cfg;
}

export function saveHostConfig(cfg: KeelHostConfig, dir = keelDir()): void {
  mkdirSync(dir, { recursive: true });
  const cfgPath = join(dir, "config.json");
  writeFileSync(cfgPath, `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600 });
}

export function tokensMatch(a: string | undefined, b: string): boolean {
  if (!a || !b) return false;
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

export function discoverLanIpv4(): string[] {
  const ifaces = networkInterfaces();
  const ips: string[] = [];
  for (const entries of Object.values(ifaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) {
        ips.push(entry.address);
      }
    }
  }
  return ips.length > 0 ? ips : ["127.0.0.1"];
}

export function buildPairInfo(opts: {
  machine: string;
  host: string;
  port: number;
  token: string;
  profileId: string;
}): PairInfo {
  const ips = opts.host === "0.0.0.0" ? discoverLanIpv4() : [opts.host];
  const fingerprint = createHash("sha256").update(opts.token).digest("hex").slice(0, 8);
  return {
    machine: opts.machine,
    host: ips[0] ?? "127.0.0.1",
    port: opts.port,
    token: opts.token,
    urls: ips.map((ip) => `http://${ip}:${opts.port}/?pair=${opts.token}`),
    fingerprint,
    profileId: opts.profileId,
  };
}

export function writePairFile(info: PairInfo, dir = keelDir()): string {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, "pair.json");
  writeFileSync(p, `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 });
  return p;
}
