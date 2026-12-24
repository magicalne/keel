import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdapterEvent } from "@keel/core";
import { PiAgentAdapter } from "../src/index.ts";

describe("@keel/adapter-pi", () => {
  test("uses strict LF-only JSONL framing (survives U+2028/U+2029) and routes dialogs to approval hook", async () => {
    const dir = mkdtempSync(join(tmpdir(), "keel-pi-mock-"));
    const script = join(dir, "mock-pi.mjs");
    writeFileSync(
      script,
      `#!/usr/bin/env bun
import { stdin, stdout } from "node:process";
const emit = (o) => stdout.write(JSON.stringify(o) + "\\n");
let buf = "";
stdin.on("data", (c) => {
  buf += c.toString("utf8");
  let idx = buf.indexOf("\\n");
  while (idx !== -1) {
    const line = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    const msg = JSON.parse(line);
    if (msg.type === "prompt") {
      emit({ type: "extension_ui_request", id: "dlg-1", method: "confirm", title: "Allow write?" });
    } else if (msg.type === "extension_ui_response") {
      emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "ok\\u2028line2" } });
      emit({ type: "agent_end" });
      process.exit(0);
    }
    idx = buf.indexOf("\\n");
  }
});
`,
    );
    chmodSync(script, 0o755);

    let approvalCalled = false;
    const adapter = new PiAgentAdapter({ binary: script });
    const events: AdapterEvent[] = [];
    const done = new Promise<void>((resolve) => {
      adapter
        .spawn({
          taskId: "t-pi",
          rootTaskId: "m-1",
          cwd: dir,
          prompt: "do work",
          onApprovalRequest: async (req) => {
            approvalCalled = req.actionSummary === "Allow write?";
            return { approved: true };
          },
          onEvent: (ev) => {
            events.push(ev);
            if (ev.type === "exited") resolve();
          },
        })
        .catch(() => {});
    });

    await done;
    expect(approvalCalled).toBe(true);
    expect(events.some((e) => e.type === "final" && e.text === "ok\u2028line2")).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });
});
