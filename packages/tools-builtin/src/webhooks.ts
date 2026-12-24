/**
 * Built-in EventSource webhook adapters: GitHub and generic HMAC JSON webhooks.
 */

import { randomUUID } from "node:crypto";
import type { EventSource } from "@keel/core";

export function createGitHubWebhookSource(secretKey = "GITHUB_WEBHOOK_SECRET"): EventSource {
  return {
    source: "github",
    secretKey,
    signatureHeader: "x-hub-signature-256",
    parse(headers, rawBody) {
      let body: Record<string, any>;
      try {
        body = JSON.parse(rawBody);
      } catch {
        return null;
      }
      const eventName = headers["x-github-event"] ?? "unknown";
      const deliveryId = headers["x-github-delivery"] ?? `gh-${randomUUID()}`;
      const repo = body.repository?.full_name ?? "unknown";
      const prNumber = body.pull_request?.number ?? body.issue?.number;
      const checkName = body.check_run?.name;
      const action = body.action ? `.${body.action}` : "";
      const type = `${eventName}${action}`;
      const entityKey = prNumber
        ? `github:${repo}#${prNumber}`
        : checkName
          ? `github:${repo}:check:${checkName}`
          : `github:${repo}`;

      return {
        eventId: deliveryId,
        source: "github",
        type,
        entityKey,
        timestamp: Date.now(),
        payload: {
          repo,
          event: eventName,
          action: body.action,
          ...(prNumber !== undefined ? { number: prNumber } : {}),
          ...(body.check_run
            ? {
                checkRun: {
                  name: body.check_run.name,
                  status: body.check_run.status,
                  conclusion: body.check_run.conclusion,
                  headSha: body.check_run.head_sha,
                },
              }
            : {}),
          ...(body.ref ? { ref: body.ref } : {}),
          ...(body.sender?.login ? { sender: body.sender.login } : {}),
        },
      };
    },
  };
}

export function createGenericWebhookSource(secretKey = "GENERIC_WEBHOOK_SECRET"): EventSource {
  return {
    source: "generic",
    secretKey,
    signatureHeader: "x-keel-signature",
    timestampHeader: "x-keel-timestamp",
    parse(_headers, rawBody) {
      let body: Record<string, any>;
      try {
        body = JSON.parse(rawBody);
      } catch {
        return null;
      }
      if (typeof body.type !== "string") return null;
      return {
        eventId: typeof body.eventId === "string" ? body.eventId : `gen-${randomUUID()}`,
        source: "generic",
        type: body.type,
        entityKey: typeof body.entityKey === "string" ? body.entityKey : "generic:default",
        timestamp: typeof body.timestamp === "number" ? body.timestamp : Date.now(),
        ...(typeof body.cursor === "string" ? { cursor: body.cursor } : {}),
        payload: body,
      };
    },
  };
}
