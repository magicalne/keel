import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PiDurableRuntime,
  createTestModels,
  fauxAssistantMessage,
  fauxToolCall,
} from "../src/index.ts";

const tempDirs: string[] = [];
function makeDbPath(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), "keel-durable-"));
  tempDirs.push(dir);
  return join(dir, `${name}.sqlite`);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("@keel/runtime-pi-durable", () => {
  test("survives mid-turn restart on SQLite and completes exactly once with idempotent requestId", async () => {
    const dbPath = makeDbPath("crash-resume");
    const { models, faux, modelRef } = createTestModels();

    let gateRelease!: () => void;
    let gateEntered!: () => void;
    const enteredPromise = new Promise<void>((r) => {
      gateEntered = r;
    });
    const gatePromise = new Promise<void>((r) => {
      gateRelease = r;
    });

    faux.setResponses([
      async () => {
        gateEntered();
        await gatePromise;
        return fauxAssistantMessage("Recovered cleanly after restart.");
      },
    ]);

    const rt1 = new PiDurableRuntime({
      storage: "sqlite",
      sqlitePath: dbPath,
      models,
      defaultModel: modelRef,
      defaultThinkingLevel: "off",
    });
    await rt1.open();
    rt1.resume();

    await rt1.submit("meta", { content: "Long turn", requestId: "req-once-1" });
    await enteredPromise;

    // Simulate process death mid-generation: close rt1 while provider promise is hung.
    const closePromise = rt1.close();
    gateRelease();
    await closePromise;

    // Reopen fresh runtime against the exact same SQLite DB.
    const { models: models2, faux: faux2, modelRef: modelRef2 } = createTestModels();
    faux2.setResponses([fauxAssistantMessage("Completed once after reopen.")]);

    const rt2 = new PiDurableRuntime({
      storage: "sqlite",
      sqlitePath: dbPath,
      models: models2,
      defaultModel: modelRef2,
      defaultThinkingLevel: "off",
    });
    await rt2.open();
    rt2.resume();

    // Resubmit same requestId — must be idempotent!
    const resub = await rt2.submit("meta", { content: "Long turn", requestId: "req-once-1" });
    const settled = await resub.wait();
    expect(settled.status).toBe("done");

    await rt2.waitForIdle();
    const transcript = await rt2.getTranscriptTexts("meta");
    const finals = transcript.filter((t) => t.role === "assistant");
    expect(finals.length).toBe(1);
    expect(finals[0]!.text).toContain("after");

    await rt2.close();
  });

  test("beforeTool hook suspends durably on signal, survives restart, and resumes on external signal", async () => {
    const dbPath = makeDbPath("approval-sleep");
    const { models, faux, modelRef } = createTestModels();

    let toolExecCount = 0;
    const executedTool = {
      name: "protected_action",
      description: "Requires approval",
      schema: {
        type: "object",
        properties: { target: { type: "string" } },
        required: ["target"],
      },
      async execute(args: Record<string, unknown>) {
        toolExecCount += 1;
        return { ok: true, data: { ran: args.target } };
      },
    };

    const makeApprovalHook = () => async (call: { toolName: string; signalValue?: unknown }) => {
      if (call.toolName !== "protected_action") return { action: "allow" as const };
      if (!call.signalValue) {
        return { action: "sleep" as const, signalKey: "approval:apr-test-1" };
      }
      const val = call.signalValue as { decision?: string };
      if (val.decision === "approved") return { action: "allow" as const };
      return { action: "deny" as const, reason: "Denied by human" };
    };

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("protected_action", { target: "staging" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("Action executed after approval."),
    ]);

    const waitingPromiseRef: { resolve?: () => void } = {};
    const waitingPromise = new Promise<void>((r) => {
      waitingPromiseRef.resolve = r;
    });

    const rt1 = new PiDurableRuntime({
      storage: "sqlite",
      sqlitePath: dbPath,
      models,
      defaultModel: modelRef,
      defaultThinkingLevel: "off",
      tools: [executedTool],
      beforeToolHooks: [makeApprovalHook()],
    });
    await rt1.open();
    rt1.watchEvents("meta", (ev) => {
      if (ev.type === "waiting_signal" && ev.signalKey === "approval:apr-test-1") {
        waitingPromiseRef.resolve?.();
      }
    });
    rt1.resume();

    await rt1.submit("meta", { content: "Run protected action", requestId: "req-apr-1" });
    await waitingPromise;
    // Wait until the sleeping state is durably committed before simulating restart.
    for (let i = 0; i < 40; i++) {
      const insp = await rt1.inspect();
      if (insp.tasks.some((t) => t.state.kind === "sleeping")) break;
      await Bun.sleep(10);
    }
    expect(toolExecCount).toBe(0);

    // Close runtime while tool task is durably sleeping!
    await rt1.close();

    // Reopen fresh runtime, send approval signal, verify tool runs ONCE and duplicate returns "duplicate".
    const { models: models2, faux: faux2, modelRef: modelRef2 } = createTestModels();
    faux2.setResponses([fauxAssistantMessage("Action executed after approval.")]);

    const rt2 = new PiDurableRuntime({
      storage: "sqlite",
      sqlitePath: dbPath,
      models: models2,
      defaultModel: modelRef2,
      defaultThinkingLevel: "off",
      tools: [executedTool],
      beforeToolHooks: [makeApprovalHook()],
    });
    await rt2.open();
    rt2.resume();

    const sig1 = await rt2.signal("approval:apr-test-1", { decision: "approved" });
    expect(sig1.status).toBe("delivered");

    const sigDup = await rt2.signal("approval:apr-test-1", { decision: "approved" });
    expect(sigDup.status).toBe("duplicate");

    await rt2.waitForIdle();
    expect(toolExecCount).toBe(1);

    const transcript = await rt2.getTranscriptTexts("meta");
    expect(
      transcript.some((t) => t.role === "assistant" && t.text.includes("after approval")),
    ).toBe(true);

    await rt2.close();
  });
});
