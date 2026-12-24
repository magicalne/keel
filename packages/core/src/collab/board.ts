/**
 * CollaborationBoard — structured per-mission coordination timeline + directed
 * peer messaging. Every @mention and DM flows through EventKernel so messages
 * are persisted, deduplicated, auditable, and capable of waking sleeping tasks.
 */

import { randomUUID } from "node:crypto";
import type { AuthorKind, BoardEntry, BoardEntryKind } from "@keel/protocol";
import type { EventKernel } from "../event-kernel/kernel.ts";
import type { AuditLogger } from "../governance/audit.ts";
import type { SqliteStore } from "../storage/sqlite-store.ts";

export class CollaborationBoard {
  constructor(
    private readonly store: SqliteStore,
    private readonly kernel: EventKernel,
    private readonly audit: AuditLogger,
  ) {}

  post(opts: {
    id?: string;
    profileId: string;
    rootTaskId: string;
    taskId?: string;
    authorId: string;
    authorKind: AuthorKind;
    kind: BoardEntryKind;
    mentions?: string[];
    text: string;
    artifactRef?: string;
  }): BoardEntry {
    const entry: BoardEntry = {
      id: opts.id ?? `b-${randomUUID().slice(0, 8)}`,
      rootTaskId: opts.rootTaskId,
      ...(opts.taskId ? { taskId: opts.taskId } : {}),
      authorId: opts.authorId,
      authorKind: opts.authorKind,
      kind: opts.kind,
      ...(opts.mentions && opts.mentions.length > 0 ? { mentions: opts.mentions } : {}),
      text: opts.text,
      ...(opts.artifactRef ? { artifactRef: opts.artifactRef } : {}),
      createdAt: Date.now(),
    };

    this.store.insertBoardEntry(entry);
    this.audit.record(
      opts.profileId,
      "board",
      entry.authorId,
      `post:${entry.kind}`,
      { rootTaskId: entry.rootTaskId, taskId: entry.taskId, mentions: entry.mentions },
      entry.id,
    );

    this.kernel.emit({
      eventId: `board-post-${entry.id}`,
      source: "keel.board",
      type: "board.posted",
      entityKey: `mission:${entry.rootTaskId}`,
      timestamp: entry.createdAt,
      payload: { entry },
    });

    if (entry.mentions) {
      for (const target of entry.mentions) {
        this.kernel.emit({
          eventId: `mention-${entry.id}-${target}`,
          source: "keel.collab",
          type: "agent.message",
          entityKey: `agent:${target}`,
          timestamp: entry.createdAt,
          payload: {
            rootTaskId: entry.rootTaskId,
            taskId: entry.taskId,
            fromId: entry.authorId,
            toId: target,
            text: entry.text,
            boardEntryId: entry.id,
          },
        });
      }
    }

    return entry;
  }

  sendDirectMessage(opts: {
    profileId: string;
    rootTaskId: string;
    taskId?: string;
    fromId: string;
    fromKind?: AuthorKind;
    toId: string;
    text: string;
  }): BoardEntry {
    return this.post({
      profileId: opts.profileId,
      rootTaskId: opts.rootTaskId,
      ...(opts.taskId ? { taskId: opts.taskId } : {}),
      authorId: opts.fromId,
      authorKind: opts.fromKind ?? "agent",
      kind: "mention",
      mentions: [opts.toId],
      text: opts.text,
    });
  }

  getLod0Digest(rootTaskId: string): string {
    const entries = this.store.listBoardEntries(rootTaskId, 5);
    if (entries.length === 0) return "no board updates";
    const latest = entries[entries.length - 1]!;
    return `${entries.length} update(s); latest [${latest.authorId}]: ${latest.text.slice(0, 80)}`;
  }

  getLod1Board(rootTaskId?: string, limit = 50): BoardEntry[] {
    return this.store.listBoardEntries(rootTaskId, limit);
  }
}
