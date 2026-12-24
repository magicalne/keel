import { describe, expect, test } from "bun:test";
import type { KeelEventEnvelope } from "@keel/protocol";
import {
  AuditLogger,
  EventKernel,
  SecretVault,
  SqliteStore,
  SyntheticProbeScheduler,
  TaskTreeManager,
  computeHmacSha256,
  verifyWebhookSignature,
} from "../src/index.ts";

function makeKernel() {
  const store = new SqliteStore(":memory:");
  store.ensureProfile("p1", "Profile 1");
  const vault = new SecretVault();
  vault.set("p1", "HOOK_SECRET", "top-secret-key");
  const audit = new AuditLogger(store);
  const kernel = new EventKernel({ store, vault, audit });
  kernel.registerSource({
    source: "custom",
    secretKey: "HOOK_SECRET",
    signatureHeader: "x-sig",
    timestampHeader: "x-ts",
    parse(_h, body) {
      const obj = JSON.parse(body) as Record<string, unknown>;
      return {
        eventId: String(obj.eventId),
        source: "custom",
        type: String(obj.type),
        entityKey: String(obj.entityKey ?? "global"),
        timestamp: Number(obj.timestamp ?? Date.now()),
        cursor: obj.cursor ? String(obj.cursor) : undefined,
        payload: obj,
      };
    },
  });
  return { store, vault, audit, kernel };
}

describe("EventKernel", () => {
  test("verifies HMAC-SHA256 signature and rejects bad signature or stale timestamp", () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const body = '{"hello":"world"}';
    const goodSig = `sha256=${computeHmacSha256("sec", `${nowSec}.${body}`)}`;
    expect(
      verifyWebhookSignature({
        secret: "sec",
        rawBody: body,
        signatureHeader: goodSig,
        timestampHeader: String(nowSec),
        nowSeconds: nowSec,
      }).ok,
    ).toBe(true);

    expect(
      verifyWebhookSignature({
        secret: "sec",
        rawBody: body,
        signatureHeader: `sha256=${"0".repeat(64)}`,
        timestampHeader: String(nowSec),
        nowSeconds: nowSec,
      }).ok,
    ).toBe(false);

    expect(
      verifyWebhookSignature({
        secret: "sec",
        rawBody: body,
        signatureHeader: goodSig,
        timestampHeader: String(nowSec - 600),
        nowSeconds: nowSec,
      }).ok,
    ).toBe(false);
  });

  test("persists before 200, deduplicates (source, eventId), and tracks cursor", async () => {
    const { store, kernel } = makeKernel();
    const wakes: KeelEventEnvelope[] = [];
    kernel.setDispatchHandlers({
      onWakeMeta: async (_reqId, events) => {
        wakes.push(...events);
      },
    });
    kernel.subscribe({
      profileId: "p1",
      source: "custom",
      eventTypes: ["deploy.done"],
      tier: "wake",
      targetType: "meta",
      targetId: "meta",
    });

    const ts = String(Math.floor(Date.now() / 1000));
    const body = JSON.stringify({
      eventId: "ev-1",
      type: "deploy.done",
      entityKey: "app-1",
      cursor: "cur-99",
    });
    const sig = `sha256=${computeHmacSha256("top-secret-key", `${ts}.${body}`)}`;

    const first = kernel.ingestWebhook("p1", "custom", { "x-sig": sig, "x-ts": ts }, body);
    expect(first.statusCode).toBe(200);
    expect(first.accepted).toBe(true);
    expect(first.duplicate).toBe(false);
    // Persisted synchronously BEFORE ack
    expect(store.listEvents({ source: "custom" }).length).toBe(1);
    expect(store.getEventCursor("custom")).toBe("cur-99");

    const second = kernel.ingestWebhook("p1", "custom", { "x-sig": sig, "x-ts": ts }, body);
    expect(second.statusCode).toBe(200);
    expect(second.duplicate).toBe(true);
    await kernel.flush();
    expect(wakes.length).toBe(1);

    const bad = kernel.ingestWebhook("p1", "custom", { "x-sig": "sha256=bad", "x-ts": ts }, body);
    expect(bad.statusCode).toBe(401);

    kernel.close();
    store.close();
  });

  test("preserves strict per-entity ordering and coalesces rapid bursts", async () => {
    const { store, kernel } = makeKernel();
    const order: string[] = [];
    const batches: number[] = [];

    kernel.setDispatchHandlers({
      onWakeMeta: async (_reqId, events) => {
        batches.push(events.length);
        for (const ev of events) {
          await Bun.sleep(ev.eventId === "e1" ? 20 : 2);
          order.push(ev.eventId);
        }
      },
    });
    kernel.subscribe({
      profileId: "p1",
      source: "custom",
      eventTypes: ["build.step"],
      tier: "wake",
      targetType: "meta",
      targetId: "meta",
      coalesceMs: 25,
    });

    for (const id of ["e1", "e2", "e3"]) {
      kernel.emit({
        eventId: id,
        source: "custom",
        type: "build.step",
        entityKey: "repo:keel",
        timestamp: Date.now(),
        payload: { id },
      });
    }
    await kernel.flush();

    expect(order).toEqual(["e1", "e2", "e3"]);
    expect(batches).toEqual([3]); // Coalesced into one wakeup!
    expect(store.listEvents({ entityKey: "repo:keel" }).length).toBe(3);

    kernel.close();
    store.close();
  });

  test("routes 3 tiers with 0 LLM wakes on Tier 1 deterministic and Tier 2 snapshot", async () => {
    const { store, kernel } = makeKernel();
    let deterministicCalls = 0;
    let snapshotCalls = 0;
    let metaWakes = 0;

    kernel.registerDeterministicHandler("ping", async () => {
      deterministicCalls += 1;
    });
    kernel.setDispatchHandlers({
      onSnapshot: async () => {
        snapshotCalls += 1;
      },
      onWakeMeta: async () => {
        metaWakes += 1;
      },
    });

    kernel.subscribe({
      profileId: "p1",
      source: "custom",
      eventTypes: ["ping"],
      tier: "deterministic",
      targetType: "handler",
      targetId: "ping",
    });
    kernel.subscribe({
      profileId: "p1",
      source: "custom",
      eventTypes: ["metric"],
      tier: "snapshot",
      targetType: "meta",
      targetId: "snapshot",
    });
    kernel.subscribe({
      profileId: "p1",
      source: "custom",
      eventTypes: ["alert"],
      filter: { "payload.severity": ["high", "critical"] },
      tier: "wake",
      targetType: "meta",
      targetId: "meta",
    });

    kernel.emit({
      eventId: "1",
      source: "custom",
      type: "ping",
      entityKey: "sys",
      timestamp: 1,
      payload: {},
    });
    kernel.emit({
      eventId: "2",
      source: "custom",
      type: "metric",
      entityKey: "sys",
      timestamp: 2,
      payload: {},
    });
    kernel.emit({
      eventId: "3",
      source: "custom",
      type: "alert",
      entityKey: "sys",
      timestamp: 3,
      payload: { severity: "low" },
    });
    await kernel.flush();
    expect(deterministicCalls).toBe(1);
    expect(snapshotCalls).toBe(1);
    expect(metaWakes).toBe(0);

    kernel.emit({
      eventId: "4",
      source: "custom",
      type: "alert",
      entityKey: "sys",
      timestamp: 4,
      payload: { severity: "critical" },
    });
    await kernel.flush();
    expect(metaWakes).toBe(1);

    kernel.close();
    store.close();
  });

  test("synthetic probe stays silent on unchanged hash and emits edge-triggered event on flip", async () => {
    const { store, kernel } = makeKernel();
    const scheduler = new SyntheticProbeScheduler(store, kernel);
    let currentHash = "h1";
    const emitted: string[] = [];
    kernel.onEvent((ev) => {
      if (ev.source === "probe") emitted.push(ev.type);
    });

    scheduler.register(
      {
        id: "ci-poll",
        source: "probe",
        intervalMs: 60_000,
        async poll() {
          return {
            stateHash: currentHash,
            event: {
              source: "probe",
              type: `state:${currentHash}`,
              entityKey: "ci:main",
              payload: { hash: currentHash },
            },
          };
        },
      },
      () => ({
        profileId: "p1",
        agentId: "meta",
        getSecret: () => undefined,
        emitEvent: async () => {},
      }),
    );

    expect((await scheduler.runOnce("ci-poll")).emitted).toBe(true);
    expect((await scheduler.runOnce("ci-poll")).emitted).toBe(false);
    currentHash = "h2";
    expect((await scheduler.runOnce("ci-poll")).emitted).toBe(true);
    expect(emitted).toEqual(["state:h1", "state:h2"]);

    scheduler.stop();
    kernel.close();
    store.close();
  });

  test("task terminal transition atomically deletes task-bound subscriptions", () => {
    const { store, audit, kernel } = makeKernel();
    const tasks = new TaskTreeManager(store, kernel, audit);
    const task = tasks.createTask({ profileId: "p1", title: "Wait CI" });

    kernel.subscribe({
      profileId: "p1",
      taskId: task.id,
      source: "custom",
      eventTypes: ["ci.done"],
      tier: "wake",
      targetType: "signal",
      targetId: task.id,
      signalKey: `ci:${task.id}`,
    });
    expect(store.listActiveSubscriptions("custom").length).toBe(1);

    const { deletedSubscriptions } = tasks.transition(task.id, "done", { lod0Summary: "CI green" });
    expect(deletedSubscriptions).toBe(1);
    expect(store.listActiveSubscriptions("custom").length).toBe(0);

    kernel.close();
    store.close();
  });
});
