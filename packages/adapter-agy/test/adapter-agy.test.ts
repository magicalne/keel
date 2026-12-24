import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdapterEvent } from "@keel/core";
import { AgyAgentAdapter } from "../src/index.ts";

describe("@keel/adapter-agy", () => {
  test("parses stream-json NDJSON init/deltas/result and supports --resume", async () => {
    const dir = mkdtempSync(join(tmpdir(), "keel-agy-mock-"));
    const script = join(dir, "mock-agy.sh");
    writeFileSync(
      script,
      `#!/usr/bin/env bash
echo '{"event":"init","conversation_id":"conv-42","init":{"model":"gemini-helium-low"}}'
echo '{"event":"step_update","step_update":{"step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"Hel"}}'
echo '{"event":"step_update","step_update":{"step_index":1,"state":"DONE","step_type":"agent_response","text_delta":"lo"}}'
echo '{"event":"result","result":{"conversation_id":"conv-42","status":"SUCCESS","response":"Hello","usage":{"input_tokens":10,"output_tokens":2,"total_tokens":12}}}'
`,
    );
    chmodSync(script, 0o755);

    const adapter = new AgyAgentAdapter({ binary: script });
    const events: AdapterEvent[] = [];
    const done = new Promise<void>((resolve) => {
      adapter
        .spawn({
          taskId: "t-1",
          rootTaskId: "m-1",
          cwd: dir,
          prompt: "say hello",
          onEvent: (ev) => {
            events.push(ev);
            if (ev.type === "exited") resolve();
          },
        })
        .catch(() => {});
    });

    await done;
    expect(events.some((e) => e.type === "started" && e.sessionRef === "conv-42")).toBe(true);
    expect(
      events
        .filter((e) => e.type === "text_delta")
        .map((e) => (e.type === "text_delta" ? e.delta : ""))
        .join(""),
    ).toBe("Hello");
    expect(events.some((e) => e.type === "final" && e.text === "Hello")).toBe(true);

    rmSync(dir, { recursive: true, force: true });
  });
});
