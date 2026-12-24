import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PiDurableRuntime,
  createTestModels,
  fauxAssistantMessage,
  fauxText,
  listPiModels,
  matchesEnabledModelPattern,
  readPiSettings,
  resolveDefaultPiModel,
} from "../src/index.ts";

describe("runtime-pi-durable models & coordinator config", () => {
  test("matchesEnabledModelPattern supports exact, bare, thinking suffix, and globs", () => {
    expect(
      matchesEnabledModelPattern("anthropic", "claude-haiku-4-5", "anthropic/claude-haiku-4-5"),
    ).toBe(true);
    expect(matchesEnabledModelPattern("anthropic", "claude-haiku-4-5", "claude-haiku-4-5")).toBe(
      true,
    );
    expect(matchesEnabledModelPattern("openai", "gpt-5.2", "openai/gpt-5.2:high")).toBe(true);
    expect(matchesEnabledModelPattern("zai-coding-cn", "glm-5.3-flash", "zai-*/*flash")).toBe(true);
    expect(matchesEnabledModelPattern("zai-coding-cn", "glm-5.4", "*flash")).toBe(false);
    expect(matchesEnabledModelPattern("anthropic", "claude-sonnet-5", "claude-sonnet-?")).toBe(
      true,
    );
    expect(matchesEnabledModelPattern("anthropic", "claude-sonnet-5", "openai/*")).toBe(false);
  });

  test("readPiSettings, resolveDefaultPiModel, and listPiModels honor ~/.pi/agent settings", async () => {
    const prev = process.env.PI_CODING_AGENT_DIR;
    const piDir = mkdtempSync(join(tmpdir(), "keel-pi-agent-"));
    const cwd = mkdtempSync(join(tmpdir(), "keel-pi-cwd-"));
    try {
      process.env.PI_CODING_AGENT_DIR = piDir;
      writeFileSync(
        join(piDir, "settings.json"),
        JSON.stringify({
          defaultProvider: "zai-coding-cn",
          defaultModel: "glm-5.3-flash",
          enabledModels: ["zai-coding-cn/glm-5.3-flash", "anthropic/claude-haiku-4-5:off"],
        }),
      );
      mkdirSync(join(cwd, ".pi"), { recursive: true });
      writeFileSync(
        join(cwd, ".pi", "settings.json"),
        JSON.stringify({
          enabledModels: ["openai/gpt-5.2"],
        }),
      );

      const settings = readPiSettings(cwd);
      expect(settings.defaultProvider).toBe("zai-coding-cn");
      expect(settings.defaultModel).toBe("glm-5.3-flash");
      expect(settings.enabledModels?.length).toBe(3);

      const avail = [
        { provider: "openai", id: "gpt-5.2", name: "GPT 5.2", reasoning: true },
        { provider: "anthropic", id: "claude-haiku-4-5", name: "Haiku 4.5", reasoning: false },
        { provider: "zai-coding-cn", id: "glm-5.3-flash", name: "GLM Flash", reasoning: false },
        { provider: "other", id: "unused", name: "Unused", reasoning: false },
      ];
      const fakeModels = {
        getModel: (p: string, id: string) => avail.find((m) => m.provider === p && m.id === id),
        getAvailable: async () => avail,
      };

      // Preferred wins when valid
      expect(
        await resolveDefaultPiModel(fakeModels, {
          preferredProvider: "anthropic",
          preferredModelId: "claude-haiku-4-5",
          cwd,
        }),
      ).toEqual({ provider: "anthropic", modelId: "claude-haiku-4-5" });

      // Invalid preferred falls through to settings.defaultProvider/defaultModel
      expect(
        await resolveDefaultPiModel(fakeModels, {
          preferredProvider: "agy",
          preferredModelId: "gemini-helium-low",
          cwd,
        }),
      ).toEqual({ provider: "zai-coding-cn", modelId: "glm-5.3-flash" });

      // listPiModels orders by enabledModels and tags pi-durable
      const listed = await listPiModels(fakeModels, { cwd });
      expect(listed.map((m) => `${m.provider}/${m.id}`)).toEqual([
        "zai-coding-cn/glm-5.3-flash",
        "anthropic/claude-haiku-4-5",
        "openai/gpt-5.2",
      ]);
      expect(listed.every((m) => m.agentKind === "pi-durable")).toBe(true);

      // Zero enabled matches falls back to all available models
      writeFileSync(
        join(piDir, "settings.json"),
        JSON.stringify({ enabledModels: ["nonexistent/*"] }),
      );
      writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({}));
      const fallback = await listPiModels(fakeModels, { cwd });
      expect(fallback.length).toBe(avail.length);
    } finally {
      if (prev === undefined) Reflect.deleteProperty(process.env, "PI_CODING_AGENT_DIR");
      else process.env.PI_CODING_AGENT_DIR = prev;
      rmSync(piDir, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("PiDurableRuntime migrates stale persisted model on reopen, validates configure(), compacts, and resets", async () => {
    const dir = mkdtempSync(join(tmpdir(), "keel-durable-migrate-"));
    const dbPath = join(dir, "durable.sqlite");
    try {
      // First run with old "agy" provider
      const legacy = createTestModels({ provider: "agy", modelId: "gemini-helium-low" });
      legacy.faux.setResponses([fauxAssistantMessage([fauxText("legacy reply")])]);
      const rt1 = new PiDurableRuntime({
        storage: "sqlite",
        sqlitePath: dbPath,
        models: legacy.models,
        defaultModel: legacy.modelRef,
        defaultThinkingLevel: "off",
      });
      await rt1.open();
      rt1.resume();
      const sub1 = await rt1.submit("meta", { content: "hi", requestId: "req-1" });
      await sub1.wait();
      expect(await rt1.getAgentConfig("meta")).toMatchObject({ model: legacy.modelRef });
      await rt1.close();

      // Reopen with embedded pi-durable model provider (no "agy" registered!)
      const next = createTestModels({ provider: "zai-coding-cn", modelId: "glm-5.3-flash" });
      next.faux.setResponses([
        fauxAssistantMessage([fauxText("new reply")]),
        fauxAssistantMessage([fauxText("compacted summary")]),
      ]);
      const rt2 = new PiDurableRuntime({
        storage: "sqlite",
        sqlitePath: dbPath,
        models: next.models,
        defaultModel: next.modelRef,
        defaultThinkingLevel: "off",
      });
      await rt2.open();
      rt2.resume();

      const migrated = await rt2.getAgentConfig("meta");
      expect(migrated.model).toEqual(next.modelRef);

      await expect(
        rt2.configure("meta", { model: { provider: "missing", modelId: "nope" } }),
      ).rejects.toThrow("Model not found in pi-durable runtime");

      const sub2 = await rt2.submit("meta", { content: "hello again", requestId: "req-2" });
      await sub2.wait();
      await rt2.compact("meta");
      await rt2.reset("meta");
      expect(await rt2.getTranscriptTexts("meta")).toEqual([]);
      await rt2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("PiDurableRuntime emits matching messageId across text_delta and message_final for multiple turns", async () => {
    const { models, faux, modelRef } = createTestModels({
      provider: "zai-coding-cn",
      modelId: "glm-5.3-flash",
    });
    faux.setResponses([
      fauxAssistantMessage([fauxText("First streamed reply with enough text.")]),
      fauxAssistantMessage([fauxText("Second streamed reply with enough text.")]),
    ]);
    const rt = new PiDurableRuntime({
      storage: "memory",
      models,
      defaultModel: modelRef,
      defaultThinkingLevel: "off",
      partialIntervalMs: 1,
    });
    await rt.open();
    rt.resume();
    const seen: Array<{ type: string; messageId?: string }> = [];
    const unsub = rt.watchEvents("meta", (ev) => {
      if (ev.type === "text_delta" || ev.type === "message_final") {
        seen.push({ type: ev.type, messageId: ev.messageId });
      }
    });
    try {
      const s1 = await rt.submit("meta", { content: "one", requestId: "m-1" });
      await s1.wait();
      const s2 = await rt.submit("meta", { content: "two", requestId: "m-2" });
      await s2.wait();

      const finals = seen.filter((e) => e.type === "message_final");
      expect(finals.length).toBe(2);
      expect(finals[0]?.messageId).not.toBe(finals[1]?.messageId);

      // Every delta emitted before a final must carry that final's exact messageId
      let currentDeltaIds: string[] = [];
      let matchedFinalIdx = 0;
      for (const ev of seen) {
        if (ev.type === "text_delta" && ev.messageId) {
          currentDeltaIds.push(ev.messageId);
        } else if (ev.type === "message_final") {
          for (const did of currentDeltaIds) {
            expect(did).toBe(finals[matchedFinalIdx]!.messageId ?? "");
          }
          currentDeltaIds = [];
          matchedFinalIdx++;
        }
      }
      expect(matchedFinalIdx).toBe(2);
    } finally {
      unsub();
      await rt.close();
    }
  });
});
