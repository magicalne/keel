/**
 * Live discovery of installed coding agent CLIs (`agy`, `pi`) and their models.
 * Keeps UI completely decoupled from agent-specific model lists or flags.
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { DEFAULT_AGY_MODELS, resolveAgyBinary } from "@keel/adapter-agy";
import { resolvePiBinary } from "@keel/adapter-pi";
import type { AgentRuntimeInfo, ModelInfo } from "@keel/protocol";

const execFileAsync = promisify(execFile);

async function probeExecutable(bin: string): Promise<boolean> {
  if (bin.includes("/") && existsSync(bin)) return true;
  try {
    await execFileAsync(process.platform === "win32" ? "where" : "which", [bin], {
      timeout: 3000,
    });
    return true;
  } catch {
    return false;
  }
}

async function listAgyModels(bin: string): Promise<ModelInfo[]> {
  try {
    const { stdout } = await execFileAsync(bin, ["models"], { timeout: 5000 });
    const parsed: ModelInfo[] = [];
    for (const raw of stdout.split("\n")) {
      const line = raw.trim();
      if (!line || line.startsWith("Fetching ")) continue;
      const parts = line.split("\t");
      const id = parts[0]?.trim();
      const label = (parts[1] ?? id)?.trim();
      if (!id || id.includes(" ")) continue;
      parsed.push({
        provider: "agy",
        id,
        label: label || id,
        agentKind: "agy",
        thinking: /high|medium|xhigh|low/i.test(id),
      });
    }
    if (parsed.length > 0) return parsed;
  } catch {
    // Fall back to curated defaults when agy CLI is unavailable or times out.
  }
  return DEFAULT_AGY_MODELS.map((m) => ({
    provider: "agy",
    id: m.id,
    label: m.label,
    agentKind: "agy",
    thinking: true,
  }));
}

async function listPiModels(bin: string): Promise<ModelInfo[]> {
  try {
    const { stdout } = await execFileAsync(bin, ["--list-models"], { timeout: 5000 });
    const parsed: ModelInfo[] = [];
    for (const raw of stdout.split("\n")) {
      const line = raw.trim();
      if (!line || /^provider\s+model\b/i.test(line)) continue;
      const cols = line.split(/\s+/);
      const provider = cols[0];
      const modelId = cols[1];
      if (!provider || !modelId) continue;
      const thinking = cols[4]?.toLowerCase() === "yes";
      const id = `${provider}/${modelId}`;
      parsed.push({
        provider,
        id,
        label: `${modelId} (${provider})`,
        agentKind: "pi",
        thinking,
      });
    }
    return parsed;
  } catch {
    return [];
  }
}

export async function discoverAgentsAndModels(opts?: {
  agyBin?: string;
  piBin?: string;
  skipLiveProbe?: boolean;
}): Promise<{ agents: AgentRuntimeInfo[]; models: ModelInfo[] }> {
  const agyBin = opts?.agyBin ?? process.env.KEEL_AGY_BIN ?? resolveAgyBinary();
  const piBin = opts?.piBin ?? process.env.KEEL_PI_BIN ?? resolvePiBinary();

  if (opts?.skipLiveProbe) {
    return {
      agents: [
        {
          kind: "agy",
          label: "Antigravity CLI (agy)",
          available: true,
          defaultModel: "gemini-helium-low",
        },
        { kind: "pi", label: "Pi Coding Agent (pi)", available: true, defaultModel: "default" },
      ],
      models: DEFAULT_AGY_MODELS.map((m) => ({
        provider: "agy",
        id: m.id,
        label: m.label,
        agentKind: "agy",
        thinking: true,
      })),
    };
  }

  const [hasAgy, hasPi] = await Promise.all([probeExecutable(agyBin), probeExecutable(piBin)]);
  const [agyModels, piModels] = await Promise.all([
    hasAgy
      ? listAgyModels(agyBin)
      : Promise.resolve(
          DEFAULT_AGY_MODELS.map((m) => ({
            provider: "agy",
            id: m.id,
            label: m.label,
            agentKind: "agy",
            thinking: true,
          })),
        ),
    hasPi ? listPiModels(piBin) : Promise.resolve([]),
  ]);

  const agents: AgentRuntimeInfo[] = [
    {
      kind: "agy",
      label: "Antigravity CLI (agy)",
      available: hasAgy,
      defaultModel: agyModels[0]?.id ?? "gemini-helium-low",
    },
    {
      kind: "pi",
      label: "Pi Coding Agent (pi)",
      available: hasPi,
      defaultModel: piModels[0]?.id ?? "default",
    },
  ];

  return { agents, models: [...agyModels, ...piModels] };
}
