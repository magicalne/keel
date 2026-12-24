import { describe, expect, test } from "bun:test";
import { buildGoldenVectors, parseClientCommand, parseVoiceClientFrame } from "../src/index.ts";

describe("@keel/protocol", () => {
  test("all golden client commands round-trip through validator", () => {
    const vectors = buildGoldenVectors();
    for (const cmd of vectors.clientCommands) {
      const parsed = parseClientCommand(JSON.parse(JSON.stringify(cmd)));
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.value).toEqual(cmd);
      }
    }
  });

  test("all golden voice client frames round-trip through validator", () => {
    const vectors = buildGoldenVectors();
    for (const frame of vectors.voiceClientFrames) {
      const parsed = parseVoiceClientFrame(JSON.parse(JSON.stringify(frame)));
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.value).toEqual(frame);
      }
    }
  });

  test("rejects malformed commands cleanly", () => {
    expect(parseClientCommand(null).ok).toBe(false);
    expect(parseClientCommand({ type: "nope" }).ok).toBe(false);
    expect(parseClientCommand({ type: "chat", text: "hi", source: "smoke" }).ok).toBe(false);
    expect(parseClientCommand({ type: "task_inspect", taskId: "t1", lod: 9 }).ok).toBe(false);
    expect(
      parseVoiceClientFrame({ type: "hello", token: "x", client: "cli", mode: "bad" }).ok,
    ).toBe(false);
  });
});
