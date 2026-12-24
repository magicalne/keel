/**
 * SQLite control-plane store for @keel/core (WAL mode, node:sqlite).
 * Kept strictly separate from DurableRuntime's checkpoint database so migrations
 * and locks never collide.
 */

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  ApprovalDecision,
  ApprovalRequest,
  ApprovalStatus,
  AuthorKind,
  BoardEntry,
  BoardEntryKind,
  ChatEntry,
  KeelEventEnvelope,
  MessageSource,
  TaskRecord,
  TaskStatus,
} from "@keel/protocol";
import { TERMINAL_TASK_STATUSES } from "@keel/protocol";

export type RoutingTier = "deterministic" | "snapshot" | "wake";

export interface SubscriptionRecord {
  id: string;
  profileId: string;
  taskId?: string;
  source: string;
  eventTypes: string[];
  filter?: Record<string, unknown>;
  tier: RoutingTier;
  targetType: "meta" | "agent" | "signal" | "handler";
  targetId: string;
  signalKey?: string;
  coalesceMs: number;
  active: boolean;
  createdAt: number;
}

export interface AuditEntry {
  id: string;
  profileId: string;
  category: string;
  actor: string;
  target?: string;
  action: string;
  detailJson: string;
  ts: number;
}

export interface PersistedEventRow {
  rowId: number;
  envelope: KeelEventEnvelope;
  receivedAt: number;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  row_id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL,
  source TEXT NOT NULL,
  type TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  cursor TEXT,
  payload_json TEXT NOT NULL,
  meta_json TEXT,
  received_at INTEGER NOT NULL,
  UNIQUE (source, event_id)
);

CREATE INDEX IF NOT EXISTS idx_events_entity ON events(entity_key, row_id);

CREATE TABLE IF NOT EXISTS event_cursors (
  source TEXT PRIMARY KEY,
  cursor TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS probe_ledger (
  probe_id TEXT PRIMARY KEY,
  state_hash TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  task_id TEXT,
  source TEXT NOT NULL,
  event_types_json TEXT NOT NULL,
  filter_json TEXT,
  tier TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  signal_key TEXT,
  coalesce_ms INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_subs_task ON subscriptions(task_id);
CREATE INDEX IF NOT EXISTS idx_subs_source ON subscriptions(source, active);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  parent_task_id TEXT,
  root_task_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL,
  assigned_agent_id TEXT,
  adapter_kind TEXT,
  workspace_ref TEXT,
  lod0_summary TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_tasks_root ON tasks(root_task_id);
CREATE INDEX IF NOT EXISTS idx_tasks_profile ON tasks(profile_id, status);

CREATE TABLE IF NOT EXISTS board_entries (
  id TEXT PRIMARY KEY,
  root_task_id TEXT NOT NULL,
  task_id TEXT,
  author_id TEXT NOT NULL,
  author_kind TEXT NOT NULL,
  kind TEXT NOT NULL,
  mentions_json TEXT,
  text TEXT NOT NULL,
  artifact_ref TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_board_root ON board_entries(root_task_id, created_at);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  task_id TEXT,
  agent_id TEXT,
  tool_name TEXT NOT NULL,
  action_summary TEXT NOT NULL,
  payload_preview TEXT NOT NULL,
  status TEXT NOT NULL,
  decision_by TEXT,
  decision_note TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_approvals_profile ON approvals(profile_id, status);

CREATE TABLE IF NOT EXISTS chat_entries (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  profile_id TEXT NOT NULL,
  session_id TEXT NOT NULL DEFAULT 'meta',
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  source TEXT NOT NULL,
  ts INTEGER NOT NULL,
  agent_id TEXT,
  agent_color TEXT,
  task_ids_json TEXT,
  status TEXT
);

CREATE INDEX IF NOT EXISTS idx_chat_profile_ts ON chat_entries(profile_id, ts);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  category TEXT NOT NULL,
  actor TEXT NOT NULL,
  target TEXT,
  action TEXT NOT NULL,
  detail_json TEXT NOT NULL,
  ts INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_profile_ts ON audit_log(profile_id, ts);
`;

export class SqliteStore {
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(filePath: string) {
    if (filePath !== ":memory:") {
      mkdirSync(dirname(filePath), { recursive: true });
    }
    this.db = new DatabaseSync(filePath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA_SQL);
    this.ensureChatSessionColumn();
  }

  private ensureChatSessionColumn(): void {
    const cols = this.db.prepare("PRAGMA table_info(chat_entries)").all() as Array<{
      name?: string;
    }>;
    if (!cols.some((c) => c.name === "session_id")) {
      this.db.exec("ALTER TABLE chat_entries ADD COLUMN session_id TEXT NOT NULL DEFAULT 'meta';");
    }
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS idx_chat_profile_session_ts ON chat_entries(profile_id, session_id, ts);",
    );
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      this.db.exec("COMMIT;");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // Preserve the original failure rather than masking it with rollback error.
      }
      throw err;
    }
  }

  // ---------------------------------------------------------------- profiles

  ensureProfile(id: string, name: string, metadata: Record<string, unknown> = {}): void {
    const stmt = this.db.prepare(
      `INSERT INTO profiles (id, name, metadata_json, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, metadata_json = excluded.metadata_json`,
    );
    stmt.run(id, name, JSON.stringify(metadata), Date.now());
  }

  // ---------------------------------------------------------------- events

  /**
   * Persist event atomically BEFORE acknowledging webhooks.
   * Returns `duplicate: true` when `(source, eventId)` already exists.
   */
  persistEvent(envelope: KeelEventEnvelope): {
    inserted: boolean;
    duplicate: boolean;
    rowId: number;
  } {
    const receivedAt = Date.now();
    return this.transaction(() => {
      const insert = this.db.prepare(
        `INSERT OR IGNORE INTO events
         (event_id, source, type, entity_key, timestamp, cursor, payload_json, meta_json, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const info = insert.run(
        envelope.eventId,
        envelope.source,
        envelope.type,
        envelope.entityKey,
        envelope.timestamp,
        envelope.cursor ?? null,
        JSON.stringify(envelope.payload),
        envelope.meta ? JSON.stringify(envelope.meta) : null,
        receivedAt,
      );
      const inserted = Number(info.changes) > 0;
      if (inserted && envelope.cursor) {
        this.db
          .prepare(
            `INSERT INTO event_cursors (source, cursor, updated_at)
             VALUES (?, ?, ?)
             ON CONFLICT(source) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at`,
          )
          .run(envelope.source, envelope.cursor, receivedAt);
      }
      const existing = this.db
        .prepare("SELECT row_id FROM events WHERE source = ? AND event_id = ?")
        .get(envelope.source, envelope.eventId) as { row_id: number } | undefined;
      return {
        inserted,
        duplicate: !inserted,
        rowId: existing?.row_id ?? 0,
      };
    });
  }

  getEventCursor(source: string): string | undefined {
    const row = this.db.prepare("SELECT cursor FROM event_cursors WHERE source = ?").get(source) as
      | { cursor: string }
      | undefined;
    return row?.cursor;
  }

  listEvents(opts?: { source?: string; entityKey?: string; limit?: number }): PersistedEventRow[] {
    const limit = opts?.limit ?? 100;
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (opts?.source) {
      clauses.push("source = ?");
      params.push(opts.source);
    }
    if (opts?.entityKey) {
      clauses.push("entity_key = ?");
      params.push(opts.entityKey);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM events ${where} ORDER BY row_id ASC LIMIT ?`)
      .all(...params, limit) as Record<string, any>[];
    return rows.map((r) => ({
      rowId: Number(r.row_id),
      receivedAt: Number(r.received_at),
      envelope: {
        eventId: String(r.event_id),
        source: String(r.source),
        type: String(r.type),
        entityKey: String(r.entity_key),
        timestamp: Number(r.timestamp),
        ...(r.cursor ? { cursor: String(r.cursor) } : {}),
        payload: JSON.parse(String(r.payload_json)),
        ...(r.meta_json ? { meta: JSON.parse(String(r.meta_json)) } : {}),
      },
    }));
  }

  // ---------------------------------------------------------------- probes

  getProbeHash(probeId: string): string | undefined {
    const row = this.db
      .prepare("SELECT state_hash FROM probe_ledger WHERE probe_id = ?")
      .get(probeId) as { state_hash: string } | undefined;
    return row?.state_hash;
  }

  setProbeHash(probeId: string, stateHash: string): void {
    this.db
      .prepare(
        `INSERT INTO probe_ledger (probe_id, state_hash, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(probe_id) DO UPDATE SET state_hash = excluded.state_hash, updated_at = excluded.updated_at`,
      )
      .run(probeId, stateHash, Date.now());
  }

  // ---------------------------------------------------------------- subscriptions

  upsertSubscription(sub: SubscriptionRecord): void {
    this.db
      .prepare(
        `INSERT INTO subscriptions
         (id, profile_id, task_id, source, event_types_json, filter_json, tier, target_type, target_id, signal_key, coalesce_ms, active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           event_types_json = excluded.event_types_json,
           filter_json = excluded.filter_json,
           tier = excluded.tier,
           target_type = excluded.target_type,
           target_id = excluded.target_id,
           signal_key = excluded.signal_key,
           coalesce_ms = excluded.coalesce_ms,
           active = excluded.active`,
      )
      .run(
        sub.id,
        sub.profileId,
        sub.taskId ?? null,
        sub.source,
        JSON.stringify(sub.eventTypes),
        sub.filter ? JSON.stringify(sub.filter) : null,
        sub.tier,
        sub.targetType,
        sub.targetId,
        sub.signalKey ?? null,
        sub.coalesceMs,
        sub.active ? 1 : 0,
        sub.createdAt,
      );
  }

  deleteSubscription(id: string): void {
    this.db.prepare("DELETE FROM subscriptions WHERE id = ?").run(id);
  }

  deleteSubscriptionsByTask(taskId: string): number {
    const info = this.db.prepare("DELETE FROM subscriptions WHERE task_id = ?").run(taskId);
    return Number(info.changes);
  }

  listActiveSubscriptions(source?: string): SubscriptionRecord[] {
    const rows = source
      ? (this.db
          .prepare(
            "SELECT * FROM subscriptions WHERE active = 1 AND (source = ? OR source = '*') ORDER BY created_at ASC",
          )
          .all(source) as Record<string, any>[])
      : (this.db
          .prepare("SELECT * FROM subscriptions WHERE active = 1 ORDER BY created_at ASC")
          .all() as Record<string, any>[]);
    return rows.map((r) => ({
      id: String(r.id),
      profileId: String(r.profile_id),
      ...(r.task_id ? { taskId: String(r.task_id) } : {}),
      source: String(r.source),
      eventTypes: JSON.parse(String(r.event_types_json)),
      ...(r.filter_json ? { filter: JSON.parse(String(r.filter_json)) } : {}),
      tier: String(r.tier) as RoutingTier,
      targetType: String(r.target_type) as SubscriptionRecord["targetType"],
      targetId: String(r.target_id),
      ...(r.signal_key ? { signalKey: String(r.signal_key) } : {}),
      coalesceMs: Number(r.coalesce_ms),
      active: Number(r.active) === 1,
      createdAt: Number(r.created_at),
    }));
  }

  // ---------------------------------------------------------------- tasks

  insertTask(task: TaskRecord): void {
    this.db
      .prepare(
        `INSERT INTO tasks
         (id, parent_task_id, root_task_id, profile_id, title, description, status, assigned_agent_id, adapter_kind, workspace_ref, lod0_summary, created_at, updated_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        task.id,
        task.parentTaskId ?? null,
        task.rootTaskId,
        task.profileId,
        task.title,
        task.description ?? null,
        task.status,
        task.assignedAgentId ?? null,
        task.adapterKind ?? null,
        task.workspaceRef ?? null,
        task.lod0Summary,
        task.createdAt,
        task.updatedAt,
        task.finishedAt ?? null,
      );
  }

  getTask(id: string): TaskRecord | undefined {
    const r = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as
      | Record<string, any>
      | undefined;
    return r ? mapTask(r) : undefined;
  }

  listTasks(opts?: {
    profileId?: string;
    rootTaskId?: string;
    activeOnly?: boolean;
  }): TaskRecord[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (opts?.profileId) {
      clauses.push("profile_id = ?");
      params.push(opts.profileId);
    }
    if (opts?.rootTaskId) {
      clauses.push("root_task_id = ?");
      params.push(opts.rootTaskId);
    }
    if (opts?.activeOnly) {
      clauses.push("status NOT IN ('done', 'failed', 'cancelled')");
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM tasks ${where} ORDER BY created_at ASC`)
      .all(...params) as Record<string, any>[];
    return rows.map(mapTask);
  }

  /**
   * Atomically update a task's status (and summary/workspaceRef if given).
   * When moving into a terminal status (`done`/`failed`/`cancelled`), deletes
   * all subscriptions bound to `taskId` inside the SAME SQLite transaction.
   */
  transitionTaskAndCleanup(
    taskId: string,
    status: TaskStatus,
    patch?: { lod0Summary?: string; workspaceRef?: string },
  ): { task: TaskRecord; deletedSubscriptions: number } {
    return this.transaction(() => {
      const existing = this.getTask(taskId);
      if (!existing) throw new Error(`Task not found: ${taskId}`);
      const now = Date.now();
      const finishedAt = TERMINAL_TASK_STATUSES.has(status) ? now : existing.finishedAt;
      const lod0Summary = patch?.lod0Summary ?? existing.lod0Summary;
      const workspaceRef = patch?.workspaceRef ?? existing.workspaceRef;

      this.db
        .prepare(
          `UPDATE tasks
           SET status = ?, lod0_summary = ?, workspace_ref = ?, updated_at = ?, finished_at = ?
           WHERE id = ?`,
        )
        .run(status, lod0Summary, workspaceRef ?? null, now, finishedAt ?? null, taskId);

      let deletedSubscriptions = 0;
      if (TERMINAL_TASK_STATUSES.has(status)) {
        const info = this.db.prepare("DELETE FROM subscriptions WHERE task_id = ?").run(taskId);
        deletedSubscriptions = Number(info.changes);
      }

      return {
        task: {
          ...existing,
          status,
          lod0Summary,
          ...(workspaceRef !== undefined ? { workspaceRef } : {}),
          updatedAt: now,
          ...(finishedAt !== undefined ? { finishedAt } : {}),
        },
        deletedSubscriptions,
      };
    });
  }

  // ---------------------------------------------------------------- board

  insertBoardEntry(entry: BoardEntry): void {
    this.db
      .prepare(
        `INSERT INTO board_entries
         (id, root_task_id, task_id, author_id, author_kind, kind, mentions_json, text, artifact_ref, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        entry.rootTaskId,
        entry.taskId ?? null,
        entry.authorId,
        entry.authorKind,
        entry.kind,
        entry.mentions ? JSON.stringify(entry.mentions) : null,
        entry.text,
        entry.artifactRef ?? null,
        entry.createdAt,
      );
  }

  listBoardEntriesByProfile(profileId: string, limit = 100): BoardEntry[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM (
           SELECT b.* FROM board_entries b
           INNER JOIN tasks t ON t.id = b.root_task_id
           WHERE t.profile_id = ?
           ORDER BY b.created_at DESC LIMIT ?
         ) ORDER BY created_at ASC`,
      )
      .all(profileId, limit) as Record<string, any>[];
    return rows.map((r) => ({
      id: String(r.id),
      rootTaskId: String(r.root_task_id),
      ...(r.task_id ? { taskId: String(r.task_id) } : {}),
      authorId: String(r.author_id),
      authorKind: String(r.author_kind) as AuthorKind,
      kind: String(r.kind) as BoardEntryKind,
      ...(r.mentions_json ? { mentions: JSON.parse(String(r.mentions_json)) } : {}),
      text: String(r.text),
      ...(r.artifact_ref ? { artifactRef: String(r.artifact_ref) } : {}),
      createdAt: Number(r.created_at),
    }));
  }

  listBoardEntries(rootTaskId?: string, limit = 100): BoardEntry[] {
    const rows = rootTaskId
      ? (this.db
          .prepare(
            "SELECT * FROM (SELECT * FROM board_entries WHERE root_task_id = ? ORDER BY created_at DESC LIMIT ?) ORDER BY created_at ASC",
          )
          .all(rootTaskId, limit) as Record<string, any>[])
      : (this.db
          .prepare(
            "SELECT * FROM (SELECT * FROM board_entries ORDER BY created_at DESC LIMIT ?) ORDER BY created_at ASC",
          )
          .all(limit) as Record<string, any>[]);
    return rows.map((r) => ({
      id: String(r.id),
      rootTaskId: String(r.root_task_id),
      ...(r.task_id ? { taskId: String(r.task_id) } : {}),
      authorId: String(r.author_id),
      authorKind: String(r.author_kind) as AuthorKind,
      kind: String(r.kind) as BoardEntryKind,
      ...(r.mentions_json ? { mentions: JSON.parse(String(r.mentions_json)) } : {}),
      text: String(r.text),
      ...(r.artifact_ref ? { artifactRef: String(r.artifact_ref) } : {}),
      createdAt: Number(r.created_at),
    }));
  }

  // ---------------------------------------------------------------- approvals

  insertApproval(approval: ApprovalRequest): void {
    this.db
      .prepare(
        `INSERT INTO approvals
         (id, profile_id, task_id, agent_id, tool_name, action_summary, payload_preview, status, decision_by, decision_note, created_at, resolved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        approval.id,
        approval.profileId,
        approval.taskId ?? null,
        approval.agentId ?? null,
        approval.toolName,
        approval.actionSummary,
        approval.payloadPreview,
        approval.status,
        approval.decisionBy ?? null,
        approval.decisionNote ?? null,
        approval.createdAt,
        approval.resolvedAt ?? null,
      );
  }

  getApproval(id: string): ApprovalRequest | undefined {
    const r = this.db.prepare("SELECT * FROM approvals WHERE id = ?").get(id) as
      | Record<string, any>
      | undefined;
    return r ? mapApproval(r) : undefined;
  }

  resolveApproval(
    id: string,
    decision: ApprovalDecision,
    decisionBy: string,
    note?: string,
  ): ApprovalRequest | undefined {
    return this.transaction(() => {
      const existing = this.getApproval(id);
      if (!existing) return undefined;
      if (existing.status !== "pending") return existing;
      const resolvedAt = Date.now();
      this.db
        .prepare(
          "UPDATE approvals SET status = ?, decision_by = ?, decision_note = ?, resolved_at = ? WHERE id = ?",
        )
        .run(decision, decisionBy, note ?? null, resolvedAt, id);
      return {
        ...existing,
        status: decision,
        decisionBy,
        ...(note !== undefined ? { decisionNote: note } : {}),
        resolvedAt,
      };
    });
  }

  listApprovals(profileId?: string, status?: ApprovalStatus): ApprovalRequest[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (profileId) {
      clauses.push("profile_id = ?");
      params.push(profileId);
    }
    if (status) {
      clauses.push("status = ?");
      params.push(status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM approvals ${where} ORDER BY created_at DESC`)
      .all(...params) as Record<string, any>[];
    return rows.map(mapApproval);
  }

  // ---------------------------------------------------------------- chat

  upsertChatEntry(profileId: string, entry: ChatEntry): void {
    this.db
      .prepare(
        `INSERT INTO chat_entries
         (id, profile_id, session_id, role, text, source, ts, agent_id, agent_color, task_ids_json, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           session_id = excluded.session_id,
           text = excluded.text,
           status = excluded.status,
           task_ids_json = excluded.task_ids_json`,
      )
      .run(
        entry.id,
        profileId,
        entry.sessionId ?? "meta",
        entry.role,
        entry.text,
        entry.source,
        entry.ts,
        entry.agentId ?? null,
        entry.agentColor ?? null,
        entry.taskIds ? JSON.stringify(entry.taskIds) : null,
        entry.status ?? null,
      );
  }

  clearChatEntries(profileId: string, sessionId: string): void {
    this.db
      .prepare("DELETE FROM chat_entries WHERE profile_id = ? AND session_id = ?")
      .run(profileId, sessionId);
  }

  listChatEntries(
    profileId: string,
    opts?: { sessionId?: string; before?: number; limit?: number },
  ): { entries: ChatEntry[]; hasMore: boolean } {
    const limit = Math.max(1, Math.min(opts?.limit ?? 50, 200));
    const clauses = ["profile_id = ?"];
    const params: Array<string | number> = [profileId];
    if (opts?.sessionId !== undefined) {
      clauses.push("session_id = ?");
      params.push(opts.sessionId);
    }
    if (opts?.before !== undefined) {
      clauses.push("ts < ?");
      params.push(opts.before);
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM chat_entries WHERE ${clauses.join(" AND ")} ORDER BY ts DESC, seq DESC LIMIT ?`,
      )
      .all(...params, limit + 1) as Record<string, any>[];
    const hasMore = rows.length > limit;
    const sliced = rows.slice(0, limit).reverse();
    return {
      hasMore,
      entries: sliced.map((r) => ({
        id: String(r.id),
        sessionId: String(r.session_id ?? "meta"),
        role: String(r.role) as ChatEntry["role"],
        text: String(r.text),
        source: String(r.source) as MessageSource,
        ts: Number(r.ts),
        ...(r.agent_id ? { agentId: String(r.agent_id) } : {}),
        ...(r.agent_color ? { agentColor: String(r.agent_color) } : {}),
        ...(r.task_ids_json ? { taskIds: JSON.parse(String(r.task_ids_json)) } : {}),
        ...(r.status ? { status: String(r.status) as ChatEntry["status"] } : {}),
      })),
    };
  }

  // ---------------------------------------------------------------- audit

  appendAudit(entry: AuditEntry): void {
    this.db
      .prepare(
        `INSERT INTO audit_log (id, profile_id, category, actor, target, action, detail_json, ts)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        entry.profileId,
        entry.category,
        entry.actor,
        entry.target ?? null,
        entry.action,
        entry.detailJson,
        entry.ts,
      );
  }

  listAudit(profileId?: string, limit = 100): AuditEntry[] {
    const rows = profileId
      ? (this.db
          .prepare(
            "SELECT * FROM (SELECT * FROM audit_log WHERE profile_id = ? ORDER BY ts DESC LIMIT ?) ORDER BY ts ASC",
          )
          .all(profileId, limit) as Record<string, any>[])
      : (this.db
          .prepare(
            "SELECT * FROM (SELECT * FROM audit_log ORDER BY ts DESC LIMIT ?) ORDER BY ts ASC",
          )
          .all(limit) as Record<string, any>[]);
    return rows.map((r) => ({
      id: String(r.id),
      profileId: String(r.profile_id),
      category: String(r.category),
      actor: String(r.actor),
      ...(r.target ? { target: String(r.target) } : {}),
      action: String(r.action),
      detailJson: String(r.detail_json),
      ts: Number(r.ts),
    }));
  }
}

function mapTask(r: Record<string, any>): TaskRecord {
  return {
    id: String(r.id),
    ...(r.parent_task_id ? { parentTaskId: String(r.parent_task_id) } : {}),
    rootTaskId: String(r.root_task_id),
    profileId: String(r.profile_id),
    title: String(r.title),
    ...(r.description ? { description: String(r.description) } : {}),
    status: String(r.status) as TaskStatus,
    ...(r.assigned_agent_id ? { assignedAgentId: String(r.assigned_agent_id) } : {}),
    ...(r.adapter_kind ? { adapterKind: String(r.adapter_kind) } : {}),
    ...(r.workspace_ref ? { workspaceRef: String(r.workspace_ref) } : {}),
    lod0Summary: String(r.lod0_summary ?? ""),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    ...(r.finished_at !== null && r.finished_at !== undefined
      ? { finishedAt: Number(r.finished_at) }
      : {}),
  };
}

function mapApproval(r: Record<string, any>): ApprovalRequest {
  return {
    id: String(r.id),
    profileId: String(r.profile_id),
    ...(r.task_id ? { taskId: String(r.task_id) } : {}),
    ...(r.agent_id ? { agentId: String(r.agent_id) } : {}),
    toolName: String(r.tool_name),
    actionSummary: String(r.action_summary),
    payloadPreview: String(r.payload_preview),
    status: String(r.status) as ApprovalStatus,
    ...(r.decision_by ? { decisionBy: String(r.decision_by) } : {}),
    ...(r.decision_note ? { decisionNote: String(r.decision_note) } : {}),
    createdAt: Number(r.created_at),
    ...(r.resolved_at !== null && r.resolved_at !== undefined
      ? { resolvedAt: Number(r.resolved_at) }
      : {}),
  };
}
