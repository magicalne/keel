import { describe, expect, test } from "bun:test";
import {
  AuditLogger,
  CollaborationBoard,
  EventKernel,
  SecretVault,
  SqliteStore,
  TaskTreeManager,
} from "../src/index.ts";

describe("Multi-Agent Collaboration (TaskTree + Board + @mention)", () => {
  test("board @mention routes through EventKernel and wakes sleeping peer via signal", async () => {
    const store = new SqliteStore(":memory:");
    store.ensureProfile("p1", "Personal");
    const vault = new SecretVault();
    const audit = new AuditLogger(store);
    const signals: Array<{ key: string; payload: Record<string, unknown> }> = [];
    const kernel = new EventKernel({
      store,
      vault,
      audit,
      onSignal: async (key, payload) => {
        signals.push({ key, payload });
        return "delivered";
      },
    });
    const tasks = new TaskTreeManager(store, kernel, audit);
    const board = new CollaborationBoard(store, kernel, audit);

    const root = tasks.createTask({
      profileId: "p1",
      title: "Mission auth refactor",
      status: "running",
    });
    const impl = tasks.createTask({
      profileId: "p1",
      parentTaskId: root.id,
      title: "Impl refresh",
      assignedAgentId: "worker-agy",
      adapterKind: "agy",
      status: "running",
    });
    const review = tasks.createTask({
      profileId: "p1",
      parentTaskId: root.id,
      title: "Review refresh",
      assignedAgentId: "worker-pi",
      adapterKind: "pi",
      status: "waiting_signal",
    });

    kernel.subscribe({
      profileId: "p1",
      taskId: review.id,
      source: "keel.collab",
      eventTypes: ["agent.message"],
      filter: { "payload.toId": "worker-pi" },
      tier: "wake",
      targetType: "signal",
      targetId: review.id,
      signalKey: `peer:${review.id}`,
    });

    board.post({
      profileId: "p1",
      rootTaskId: root.id,
      taskId: impl.id,
      authorId: "worker-agy",
      authorKind: "agent",
      kind: "mention",
      mentions: ["worker-pi"],
      text: "@worker-pi ready for review",
      artifactRef: "commit:1234",
    });
    await kernel.flush();

    expect(signals.length).toBe(1);
    expect(signals[0]!.key).toBe(`peer:${review.id}`);
    expect(board.getLod1Board(root.id).length).toBe(1);
    expect(board.getLod0Digest(root.id)).toContain("worker-agy");

    const tree = tasks.getTree(root.id);
    expect(tree?.children.length).toBe(2);

    // Cancelling parent cascades to children and removes review's subscription
    const terminated: string[] = [];
    tasks.onCancel(async (t) => {
      terminated.push(t.id);
    });
    const cancelled = await tasks.cancelTree(root.id, "user aborted");
    expect(cancelled.map((t) => t.id).sort()).toEqual([impl.id, review.id, root.id].sort());
    expect(terminated.sort()).toEqual([impl.id, review.id, root.id].sort());
    expect(store.listActiveSubscriptions("keel.collab").length).toBe(0);

    kernel.close();
    store.close();
  });
});
