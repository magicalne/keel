/**
 * TaskTreeManager — first-class hierarchical tasks with cascading cancellation
 * and atomic subscription cleanup on terminal transitions.
 */

import { randomUUID } from "node:crypto";
import type { TaskRecord, TaskStatus, TaskTreeNode } from "@keel/protocol";
import { TERMINAL_TASK_STATUSES } from "@keel/protocol";
import type { EventKernel } from "../event-kernel/kernel.ts";
import type { AuditLogger } from "../governance/audit.ts";
import type { SqliteStore } from "../storage/sqlite-store.ts";

const DEFAULT_MAX_DEPTH = 6;

export type TaskCancelHook = (task: TaskRecord, reason: string) => Promise<void>;

export class TaskTreeManager {
  private readonly cancelHooks: TaskCancelHook[] = [];

  constructor(
    private readonly store: SqliteStore,
    private readonly kernel: EventKernel,
    private readonly audit: AuditLogger,
    private readonly maxDepth = DEFAULT_MAX_DEPTH,
  ) {}

  onCancel(hook: TaskCancelHook): void {
    this.cancelHooks.push(hook);
  }

  createTask(opts: {
    id?: string;
    profileId: string;
    parentTaskId?: string;
    title: string;
    description?: string;
    assignedAgentId?: string;
    adapterKind?: string;
    workspaceRef?: string;
    lod0Summary?: string;
    status?: TaskStatus;
  }): TaskRecord {
    const id = opts.id ?? `t-${randomUUID().slice(0, 8)}`;
    let rootTaskId = id;

    if (opts.parentTaskId) {
      const parent = this.store.getTask(opts.parentTaskId);
      if (!parent) throw new Error(`Parent task not found: ${opts.parentTaskId}`);
      rootTaskId = parent.rootTaskId;
      // Compute depth to guard against runaway recursive spawning.
      let depth = 1;
      let cursor: TaskRecord | undefined = parent;
      while (cursor?.parentTaskId) {
        depth += 1;
        if (depth >= this.maxDepth) {
          throw new Error(`Task tree max depth (${this.maxDepth}) exceeded`);
        }
        cursor = this.store.getTask(cursor.parentTaskId);
      }
    }

    const now = Date.now();
    const task: TaskRecord = {
      id,
      ...(opts.parentTaskId ? { parentTaskId: opts.parentTaskId } : {}),
      rootTaskId,
      profileId: opts.profileId,
      title: opts.title,
      ...(opts.description ? { description: opts.description } : {}),
      status: opts.status ?? "queued",
      ...(opts.assignedAgentId ? { assignedAgentId: opts.assignedAgentId } : {}),
      ...(opts.adapterKind ? { adapterKind: opts.adapterKind } : {}),
      ...(opts.workspaceRef ? { workspaceRef: opts.workspaceRef } : {}),
      lod0Summary: opts.lod0Summary ?? opts.status ?? "queued",
      createdAt: now,
      updatedAt: now,
    };

    this.store.insertTask(task);
    this.audit.record(
      task.profileId,
      "task",
      task.assignedAgentId ?? "meta",
      "created",
      { title: task.title, parentTaskId: task.parentTaskId, adapterKind: task.adapterKind },
      task.id,
    );
    this.kernel.emit({
      eventId: `task-create-${task.id}`,
      source: "keel.tasks",
      type: "task.created",
      entityKey: `task:${task.id}`,
      timestamp: now,
      payload: { task },
    });
    return task;
  }

  transition(
    taskId: string,
    status: TaskStatus,
    patch?: { lod0Summary?: string; workspaceRef?: string },
  ): { task: TaskRecord; deletedSubscriptions: number } {
    const existing = this.store.getTask(taskId);
    if (!existing) throw new Error(`Task not found: ${taskId}`);
    if (TERMINAL_TASK_STATUSES.has(existing.status) && existing.status !== status) {
      throw new Error(
        `Cannot transition terminal task ${taskId} from ${existing.status} to ${status}`,
      );
    }

    const result = this.store.transitionTaskAndCleanup(taskId, status, patch);
    this.audit.record(
      result.task.profileId,
      "task",
      result.task.assignedAgentId ?? "system",
      `status:${status}`,
      {
        from: existing.status,
        to: status,
        summary: result.task.lod0Summary,
        deletedSubscriptions: result.deletedSubscriptions,
      },
      taskId,
    );
    this.kernel.emit({
      eventId: `task-upd-${taskId}-${status}-${result.task.updatedAt}-${randomUUID().slice(0, 6)}`,
      source: "keel.tasks",
      type: "task.updated",
      entityKey: `task:${taskId}`,
      timestamp: result.task.updatedAt,
      payload: {
        task: result.task,
        from: existing.status,
        to: status,
        deletedSubscriptions: result.deletedSubscriptions,
      },
    });
    return result;
  }

  /**
   * Cancel `taskId` and recursively cancel every non-terminal descendant.
   * Cleans up subscriptions atomically and invokes registered cancel hooks
   * (e.g. terminating live AgentAdapter processes / marking workspaces).
   */
  async cancelTree(taskId: string, reason = "cancelled"): Promise<TaskRecord[]> {
    const root = this.store.getTask(taskId);
    if (!root) throw new Error(`Task not found: ${taskId}`);

    const sameMission = this.store.listTasks({ rootTaskId: root.rootTaskId });
    const childrenByParent = new Map<string, TaskRecord[]>();
    for (const t of sameMission) {
      if (!t.parentTaskId) continue;
      const list = childrenByParent.get(t.parentTaskId) ?? [];
      list.push(t);
      childrenByParent.set(t.parentTaskId, list);
    }

    const toCancel: TaskRecord[] = [];
    const visit = (cur: TaskRecord) => {
      for (const child of childrenByParent.get(cur.id) ?? []) {
        visit(child);
      }
      if (!TERMINAL_TASK_STATUSES.has(cur.status)) {
        toCancel.push(cur);
      }
    };
    visit(root); // post-order: cancel leaves before parents

    const cancelled: TaskRecord[] = [];
    for (const task of toCancel) {
      const { task: updated } = this.transition(task.id, "cancelled", { lod0Summary: reason });
      for (const hook of this.cancelHooks) {
        try {
          await hook(updated, reason);
        } catch {
          // Continue cascading even if one adapter termination fails.
        }
      }
      cancelled.push(updated);
    }
    return cancelled;
  }

  get(taskId: string): TaskRecord | undefined {
    return this.store.getTask(taskId);
  }

  list(opts?: { profileId?: string; rootTaskId?: string; activeOnly?: boolean }): TaskRecord[] {
    return this.store.listTasks(opts);
  }

  getTree(rootTaskId: string): TaskTreeNode | undefined {
    const all = this.store.listTasks({ rootTaskId });
    const byId = new Map<string, TaskTreeNode>();
    for (const task of all) {
      byId.set(task.id, { task, children: [] });
    }
    let rootNode: TaskTreeNode | undefined;
    for (const task of all) {
      const node = byId.get(task.id)!;
      if (task.id === rootTaskId) {
        rootNode = node;
      } else if (task.parentTaskId && byId.has(task.parentTaskId)) {
        byId.get(task.parentTaskId)!.children.push(node);
      }
    }
    return rootNode;
  }

  listTrees(profileId: string): TaskTreeNode[] {
    const all = this.store.listTasks({ profileId });
    const rootIds = [...new Set(all.map((t) => t.rootTaskId))];
    return rootIds.map((id) => this.getTree(id)).filter((n): n is TaskTreeNode => n !== undefined);
  }
}
