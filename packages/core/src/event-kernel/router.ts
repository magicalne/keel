import type { KeelEventEnvelope } from "@keel/protocol";
import type { SubscriptionRecord } from "../storage/sqlite-store.ts";

function getPathValue(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split(".");
  let cur: unknown = obj;
  for (const part of parts) {
    if (typeof cur !== "object" || cur === null || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/**
 * Matches a subscription's fine-grained filter against a normalized event envelope.
 * Supports:
 *   - source exact or wildcard "*"
 *   - eventTypes exact list or wildcard "*"
 *   - filter object dot-paths (e.g. `{ "payload.branch": "main", "payload.status": ["failed", "error"] }`)
 *   - transition check `{ "payload.status": { from: "running", to: "failed" } }`
 */
export function matchesSubscription(sub: SubscriptionRecord, event: KeelEventEnvelope): boolean {
  if (!sub.active) return false;
  if (sub.source !== "*" && sub.source !== event.source) return false;
  if (!sub.eventTypes.includes("*") && !sub.eventTypes.includes(event.type)) return false;

  if (!sub.filter) return true;
  const root = event as unknown as Record<string, unknown>;
  for (const [path, expected] of Object.entries(sub.filter)) {
    const actual = getPathValue(root, path);
    if (Array.isArray(expected)) {
      if (!expected.includes(actual)) return false;
    } else if (
      typeof expected === "object" &&
      expected !== null &&
      ("from" in expected || "to" in expected)
    ) {
      const exp = expected as { from?: unknown; to?: unknown };
      if (typeof actual !== "object" || actual === null) return false;
      const actObj = actual as Record<string, unknown>;
      if (exp.from !== undefined && actObj.from !== exp.from) return false;
      if (exp.to !== undefined && actObj.to !== exp.to) return false;
    } else if (actual !== expected) {
      return false;
    }
  }
  return true;
}
