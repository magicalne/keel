import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Models } from "@earendil-works/pi-ai";
import type { ModelInfo } from "@keel/protocol";

export interface PiSettings {
  defaultProvider?: string;
  defaultModel?: string;
  defaultThinkingLevel?: string;
  enabledModels?: string[];
}

export interface PiModelRecordLike {
  provider?: unknown;
  id?: unknown;
  name?: unknown;
  reasoning?: unknown;
}

export interface PiModelRuntimeLike extends Models {
  settleCredentialWrites?(): Promise<void>;
}

const THINKING_SUFFIXES = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

export function getPiAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
}

function readJsonSettings(filePath: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export function readPiSettings(cwd?: string): PiSettings {
  const globalCfg = readJsonSettings(join(getPiAgentDir(), "settings.json"));
  const projectCfg = cwd ? readJsonSettings(join(cwd, ".pi", "settings.json")) : undefined;

  const pickStr = (key: string): string | undefined => {
    const pv = projectCfg?.[key];
    if (typeof pv === "string" && pv.trim()) return pv.trim();
    const gv = globalCfg?.[key];
    if (typeof gv === "string" && gv.trim()) return gv.trim();
    return undefined;
  };

  const mergedEnabled = [
    ...(Array.isArray(globalCfg?.enabledModels) ? (globalCfg!.enabledModels as unknown[]) : []),
    ...(Array.isArray(projectCfg?.enabledModels) ? (projectCfg!.enabledModels as unknown[]) : []),
  ].filter((p): p is string => typeof p === "string" && p.trim().length > 0);

  return {
    defaultProvider: pickStr("defaultProvider"),
    defaultModel: pickStr("defaultModel"),
    defaultThinkingLevel: pickStr("defaultThinkingLevel"),
    ...(mergedEnabled.length > 0 ? { enabledModels: mergedEnabled } : {}),
  };
}

function stripThinkingSuffix(rawPattern: string): string {
  const trimmed = rawPattern.trim();
  const idx = trimmed.lastIndexOf(":");
  if (idx === -1) return trimmed;
  return THINKING_SUFFIXES.has(trimmed.slice(idx + 1).toLowerCase())
    ? trimmed.slice(0, idx)
    : trimmed;
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped.replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");
}

export function matchesEnabledModelPattern(
  provider: string,
  modelId: string,
  rawPattern: string,
): boolean {
  const pattern = stripThinkingSuffix(rawPattern).toLowerCase();
  if (!pattern) return false;
  const full = `${provider}/${modelId}`.toLowerCase();
  const bare = modelId.toLowerCase();
  if (/[*?]/.test(pattern)) {
    const re = globToRegExp(pattern);
    return re.test(full) || re.test(bare);
  }
  return full === pattern || bare === pattern;
}

export async function createPiModelRuntime(
  opts?: Record<string, unknown>,
): Promise<PiModelRuntimeLike> {
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  return (await ModelRuntime.create(opts as never)) as unknown as PiModelRuntimeLike;
}

export async function resolveDefaultPiModel(
  models: {
    getModel(provider: string, id: string): unknown;
    getAvailable?(): Promise<readonly PiModelRecordLike[]>;
  },
  opts?: {
    preferredProvider?: string;
    preferredModelId?: string;
    cwd?: string;
  },
): Promise<{ provider: string; modelId: string } | undefined> {
  if (opts?.preferredProvider && opts?.preferredModelId) {
    if (models.getModel(opts.preferredProvider, opts.preferredModelId)) {
      return { provider: opts.preferredProvider, modelId: opts.preferredModelId };
    }
  }

  const settings = readPiSettings(opts?.cwd);
  if (settings.defaultProvider && settings.defaultModel) {
    if (models.getModel(settings.defaultProvider, settings.defaultModel)) {
      return { provider: settings.defaultProvider, modelId: settings.defaultModel };
    }
  }

  const avail = (await models.getAvailable?.()) ?? [];
  if (settings.enabledModels?.length) {
    for (const pattern of settings.enabledModels) {
      const hit = avail.find(
        (m) =>
          typeof m.provider === "string" &&
          typeof m.id === "string" &&
          matchesEnabledModelPattern(m.provider, m.id, pattern),
      );
      if (hit) {
        return { provider: String(hit.provider), modelId: String(hit.id) };
      }
    }
  }

  const first = avail.find((m) => typeof m.provider === "string" && typeof m.id === "string");
  if (!first) return undefined;
  return { provider: String(first.provider), modelId: String(first.id) };
}

export async function listPiModels(
  models: { getAvailable?(): Promise<readonly PiModelRecordLike[]> },
  opts?: { cwd?: string; includeAll?: boolean },
): Promise<ModelInfo[]> {
  const avail = ((await models.getAvailable?.()) ?? []).filter(
    (m) => typeof m.provider === "string" && typeof m.id === "string",
  );

  let selected = avail;
  if (!opts?.includeAll) {
    const patterns = readPiSettings(opts?.cwd).enabledModels;
    if (patterns?.length) {
      const ordered: PiModelRecordLike[] = [];
      const seen = new Set<string>();
      for (const pattern of patterns) {
        for (const m of avail) {
          const provider = String(m.provider);
          const id = String(m.id);
          const key = `${provider}/${id}`;
          if (seen.has(key)) continue;
          if (matchesEnabledModelPattern(provider, id, pattern)) {
            seen.add(key);
            ordered.push(m);
          }
        }
      }
      if (ordered.length > 0) {
        selected = ordered;
      }
    }
  }

  return selected.map((m) => {
    const provider = String(m.provider);
    const id = String(m.id);
    const label = typeof m.name === "string" && m.name.trim() ? m.name.trim() : id;
    return {
      provider,
      id,
      label,
      agentKind: "pi-durable",
      thinking: m.reasoning === true,
    };
  });
}
