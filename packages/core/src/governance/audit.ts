import { randomUUID } from "node:crypto";
import type { AuditEntry, SqliteStore } from "../storage/sqlite-store.ts";

export class AuditLogger {
  constructor(private readonly store: SqliteStore) {}

  record(
    profileId: string,
    category: string,
    actor: string,
    action: string,
    detail: Record<string, unknown> = {},
    target?: string,
  ): AuditEntry {
    const entry: AuditEntry = {
      id: `aud-${randomUUID()}`,
      profileId,
      category,
      actor,
      ...(target ? { target } : {}),
      action,
      detailJson: JSON.stringify(detail),
      ts: Date.now(),
    };
    this.store.appendAudit(entry);
    return entry;
  }

  list(profileId?: string, limit = 100): AuditEntry[] {
    return this.store.listAudit(profileId, limit);
  }
}
