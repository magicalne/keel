/**
 * End-to-end voice-target routing eval using real local Piper TTS -> Parakeet STT
 * -> Keel's routeVoiceTranscript (offline phonetic fallback + numbered slots).
 * Skips cleanly on CI machines without local voice models.
 */

import { describe, expect, test } from "bun:test";
import type { RepoRecord } from "@keel/protocol";
import { routeVoiceTranscript } from "../../daemon/src/repo-router.ts";
import { createLocalStt, resolveSttModelPath } from "../src/stt.ts";
import { createLocalTts, resolvePiperModel } from "../src/tts.ts";
import { pcm16ToFloat32, toMono16k } from "../src/wav.ts";

const EVAL_REPOS: RepoRecord[] = [
  {
    id: "r-api",
    name: "api-gateway",
    path: "/ws/api-gateway",
    active: false,
    addedAt: 1,
  },
  {
    id: "r-auth",
    name: "auth-service",
    path: "/ws/auth-service",
    active: false,
    addedAt: 2,
  },
  {
    id: "r-k8s",
    name: "k8s-ops",
    path: "/ws/k8s-ops",
    aliases: ["k8s", "k8 zops"],
    active: false,
    addedAt: 3,
  },
  {
    id: "r-keel",
    name: "keel",
    path: "/ws/keel",
    active: true,
    addedAt: 4,
  },
];

interface EvalCase {
  category: "slot" | "repo" | "non_repo";
  spoken: string;
  stickyTarget: string;
  expectedKind: "switch_repo" | "switch_meta" | "direct_repo" | "meta";
  expectedRepoId?: string;
}

const EVAL_CASES: EvalCase[] = [
  // Slot order (alphabetical): 1=api-gateway, 2=auth-service, 3=k8s-ops, 4=keel
  {
    category: "slot",
    spoken: "project two, check the build",
    stickyTarget: "meta",
    expectedKind: "switch_repo",
    expectedRepoId: "r-auth",
  },
  {
    category: "slot",
    spoken: "switch to project one",
    stickyTarget: "meta",
    expectedKind: "switch_repo",
    expectedRepoId: "r-api",
  },
  {
    category: "slot",
    spoken: "back to meta",
    stickyTarget: "r-keel",
    expectedKind: "switch_meta",
  },
  // Spoken repo names & aliases
  {
    category: "repo",
    spoken: "in keel, run the tests",
    stickyTarget: "meta",
    expectedKind: "direct_repo",
    expectedRepoId: "r-keel",
  },
  {
    category: "repo",
    spoken: "at auth service check the token",
    stickyTarget: "meta",
    expectedKind: "direct_repo",
    expectedRepoId: "r-auth",
  },
  {
    category: "repo",
    spoken: "at k8s ops check the cluster",
    stickyTarget: "meta",
    expectedKind: "direct_repo",
    expectedRepoId: "r-k8s",
  },
  {
    category: "repo",
    spoken: "at api gateway check rate limit",
    stickyTarget: "meta",
    expectedKind: "direct_repo",
    expectedRepoId: "r-api",
  },
  // Non-repo general commands (must stay on meta, zero hijacks)
  {
    category: "non_repo",
    spoken: "what is our current status",
    stickyTarget: "meta",
    expectedKind: "meta",
  },
  {
    category: "non_repo",
    spoken: "summarize active tasks",
    stickyTarget: "meta",
    expectedKind: "meta",
  },
];

describe("@keel/voice-sidecar real Piper -> Parakeet routing eval", () => {
  test("evaluates slot switching, spoken repo aliases, and non-repo false-positive safety", async () => {
    const sttModel = resolveSttModelPath();
    const piperModel = resolvePiperModel();
    if (!sttModel || "reason" in piperModel) return;

    const stt = await createLocalStt();
    const tts = createLocalTts();
    const warmed = await tts.warm();
    if (!stt.status.ready || !warmed) return;

    let slotCorrect = 0;
    let slotTotal = 0;
    let repoCorrect = 0;
    let repoTotal = 0;
    let wrongRepoDispatches = 0;
    let nonRepoHijacks = 0;

    const rows: string[] = [];
    for (const c of EVAL_CASES) {
      const chunks: Buffer[] = [];
      let rate = 22050;
      for await (const chunk of tts.synthesize(c.spoken)) {
        chunks.push(chunk.pcm);
        rate = chunk.rate;
      }
      const pcm = Buffer.concat(chunks);
      const mono16k = toMono16k({ samples: pcm16ToFloat32(pcm), sampleRate: rate, channels: 1 });
      const heard = await stt.transcribe(mono16k);
      const route = await routeVoiceTranscript({
        transcript: heard,
        repos: EVAL_REPOS,
        stickyTarget: c.stickyTarget,
      });

      const actualRepoId =
        route.kind === "direct_repo" || route.kind === "switch_repo" ? route.repo.id : undefined;
      const ok =
        route.kind === c.expectedKind &&
        (c.expectedRepoId === undefined || actualRepoId === c.expectedRepoId);

      if (c.category === "slot") {
        slotTotal += 1;
        if (ok) slotCorrect += 1;
      } else if (c.category === "repo") {
        repoTotal += 1;
        if (ok) repoCorrect += 1;
        if (actualRepoId && actualRepoId !== c.expectedRepoId) {
          wrongRepoDispatches += 1;
        }
      } else if (c.category === "non_repo") {
        if (route.kind !== "meta") nonRepoHijacks += 1;
      }

      const routeLabel = actualRepoId ? `${route.kind}:${actualRepoId}` : route.kind;
      rows.push(`${c.spoken} | ${heard} | ${routeLabel} | ${ok ? "PASS" : "MISS"}`);
    }

    console.log(`voice-routing-eval:\n${rows.join("\n")}`);

    expect(slotCorrect).toBe(slotTotal);
    expect(wrongRepoDispatches).toBe(0);
    expect(nonRepoHijacks).toBe(0);
    expect(repoCorrect / repoTotal).toBeGreaterThanOrEqual(0.75);
  }, 120_000);
});
