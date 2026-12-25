/**
 * Built-in Do / Store / Push DomainTools for Personal ADE & Multi-Agent Orchestration.
 * Zero UI or voice assumptions — calls into @keel/core and configured SPI plugins.
 */

import type { DomainTool, KeelInstance, WorkspaceRef } from "@keel/core";
import type { BoardEntryKind, LodLevel, RepoRecord } from "@keel/protocol";

export interface RepoRegistryLike {
  getWorkspaceDir(): string;
  list(): RepoRecord[];
  getActive(): RepoRecord | undefined;
  importRepo(rawPath: string, opts?: { alias?: string; activate?: boolean }): Promise<RepoRecord>;
  openRepo(idOrPath: string): Promise<RepoRecord>;
  updateRepo?(
    idOrName: string,
    patch: { aliases?: string[]; description?: string },
  ): RepoRecord | undefined;
  removeRepo(id: string): boolean;
  scanWorkspace(maxDepth?: number, maxRepos?: number): Promise<RepoRecord[]>;
  resolveTargetRepo(hint?: string): Promise<{ path: string; isGit: boolean; repo?: RepoRecord }>;
}

export interface BuiltinToolsOptions {
  keel: KeelInstance;
  workspaceDir?: string;
  repoRegistry?: RepoRegistryLike;
  /** @deprecated Prefer `workspaceDir` + `repoRegistry`. */
  defaultRepoPath?: string;
  defaultWorkspaceKind?: string;
  defaultAdapter?: () => string;
  onSpawnWorker?: (opts: {
    taskId: string;
    rootTaskId: string;
    adapterKind: string;
    prompt: string;
    cwd: string;
    workspaceRef?: WorkspaceRef;
    model?: string;
    repoId?: string;
    repoName?: string;
  }) => Promise<void>;
}

export function createBuiltinTools(opts: BuiltinToolsOptions): {
  tools: DomainTool[];
  workspaceRefs: Map<string, WorkspaceRef>;
} {
  const { keel } = opts;
  const workspaceRefs = new Map<string, WorkspaceRef>();

  const taskSpawn: DomainTool = {
    name: "task_spawn",
    description:
      "Spawn a root mission or child worker task (optionally in an isolated git worktree) on a heterogeneous agent adapter (e.g. 'agy' or 'pi').",
    schema: {
      type: "object",
      properties: {
        title: { type: "string" },
        prompt: { type: "string" },
        parentTaskId: { type: "string" },
        adapter: { type: "string", enum: ["agy", "pi"] },
        model: { type: "string" },
        useWorktree: { type: "boolean" },
        repo: { type: "string" },
        repoPath: { type: "string" },
      },
      required: ["title", "prompt"],
    },
    async execute(args, ctx) {
      const adapterKind = String(args.adapter ?? opts.defaultAdapter?.() ?? "pi");
      const title = String(args.title);
      const prompt = String(args.prompt);
      const parentTaskId = args.parentTaskId ? String(args.parentTaskId) : undefined;
      const explicitUseWorktree =
        typeof args.useWorktree === "boolean" ? args.useWorktree : undefined;
      const repoHint = args.repo
        ? String(args.repo)
        : args.repoPath
          ? String(args.repoPath)
          : undefined;
      const fallbackDir = opts.workspaceDir ?? opts.defaultRepoPath ?? process.cwd();
      const target = opts.repoRegistry
        ? await opts.repoRegistry.resolveTargetRepo(repoHint)
        : { path: repoHint ?? fallbackDir, isGit: true };

      if (!target.isGit && explicitUseWorktree === true) {
        return {
          ok: false,
          data: {
            error: `Target directory is not a git repository: ${target.path}`,
          },
          hint: "Import or open a git repo with repo_manage, or set useWorktree: false.",
        };
      }
      const useWorktree = target.isGit ? explicitUseWorktree !== false : false;
      const repoPath = target.path;

      const task = keel.tasks.createTask({
        profileId: ctx.profileId,
        parentTaskId,
        title,
        description: prompt,
        assignedAgentId: `worker-${adapterKind}`,
        adapterKind,
        status: "running",
        lod0Summary: `spawning ${adapterKind} worker…`,
      });

      let wsRef: WorkspaceRef | undefined;
      if (useWorktree) {
        const provider = keel.getWorkspaceProvider(opts.defaultWorkspaceKind ?? "git-worktree");
        if (provider) {
          wsRef = await provider.acquire({ taskId: task.id, basePath: repoPath });
          workspaceRefs.set(task.id, wsRef);
          keel.tasks.transition(task.id, "running", {
            workspaceRef: wsRef.branch ?? wsRef.id,
            lod0Summary: `running on ${wsRef.branch ?? wsRef.id}`,
          });
        }
      }

      // Bind task completion subscription so waking/cleanup tracks lifecycle automatically.
      keel.kernel.subscribe({
        profileId: ctx.profileId,
        taskId: task.id,
        source: "keel.collab",
        eventTypes: ["agent.message"],
        filter: { "payload.toId": `worker-${adapterKind}` },
        tier: "wake",
        targetType: "signal",
        targetId: task.id,
        signalKey: `peer:${task.id}`,
      });

      if (opts.onSpawnWorker) {
        await opts.onSpawnWorker({
          taskId: task.id,
          rootTaskId: task.rootTaskId,
          adapterKind,
          prompt,
          cwd: wsRef?.path ?? repoPath,
          workspaceRef: wsRef,
          model: args.model ? String(args.model) : undefined,
          repoId: target.repo?.id,
          repoName: target.repo?.name,
        });
      }

      return {
        ok: true,
        data: {
          taskId: task.id,
          rootTaskId: task.rootTaskId,
          adapter: adapterKind,
          workspace: wsRef?.branch ?? wsRef?.path ?? repoPath,
        },
        hint: "Task is running asynchronously. Answer the user concisely now without polling.",
      };
    },
    store: {
      async head(ctx) {
        const active = keel.tasks.list({ profileId: ctx.profileId, activeOnly: true });
        return `${active.length} active task(s)`;
      },
      async summary(ctx) {
        return keel.tasks.list({ profileId: ctx.profileId }).map((t) => ({
          id: t.id,
          parentTaskId: t.parentTaskId,
          status: t.status,
          title: t.title,
          adapter: t.adapterKind,
          summary: t.lod0Summary,
        }));
      },
      async detail(_ctx, id) {
        return keel.buildTaskProjection(id, 2) ?? null;
      },
    },
  };

  const taskStatus: DomainTool = {
    name: "task_status",
    description:
      "Inspect tasks using LOD 0 (one-line), LOD 1 (summary & board), or LOD 2 (full detail).",
    schema: {
      type: "object",
      properties: {
        taskId: { type: "string" },
        lod: { type: "number", enum: [0, 1, 2] },
      },
    },
    async execute(args, ctx) {
      const lod = (Number(args.lod ?? 0) as LodLevel) || 0;
      if (!args.taskId) {
        const list = keel.tasks.list({ profileId: ctx.profileId });
        return {
          ok: true,
          data: list.map((t) => ({
            id: t.id,
            status: t.status,
            title: t.title,
            lod0Summary: t.lod0Summary,
          })),
          hint: "Pass taskId and lod=1 or lod=2 to inspect a specific task.",
        };
      }
      const proj = keel.buildTaskProjection(String(args.taskId), lod);
      if (!proj) return { ok: false, data: { error: "task not found" } };
      return { ok: true, data: proj };
    },
  };

  const taskCancel: DomainTool = {
    name: "task_cancel",
    description: "Cancel a task and cascade cancellation to all active descendant tasks.",
    schema: {
      type: "object",
      properties: {
        taskId: { type: "string" },
        reason: { type: "string" },
      },
      required: ["taskId"],
    },
    async execute(args) {
      const cancelled = await keel.tasks.cancelTree(
        String(args.taskId),
        args.reason ? String(args.reason) : "cancelled by meta",
      );
      return {
        ok: true,
        data: { cancelledIds: cancelled.map((t) => t.id) },
      };
    },
  };

  const boardPost: DomainTool = {
    name: "board_post",
    description:
      "Post a structured update, finding, or @mention to a mission's CollaborationBoard.",
    schema: {
      type: "object",
      properties: {
        rootTaskId: { type: "string" },
        taskId: { type: "string" },
        kind: {
          type: "string",
          enum: ["update", "finding", "artifact", "mention", "decision", "escalation"],
        },
        text: { type: "string" },
        mentions: { type: "array", items: { type: "string" } },
      },
      required: ["rootTaskId", "text"],
    },
    async execute(args, ctx) {
      const entry = keel.board.post({
        profileId: ctx.profileId,
        rootTaskId: String(args.rootTaskId),
        taskId: args.taskId ? String(args.taskId) : undefined,
        authorId: ctx.agentId,
        authorKind: ctx.agentId === "meta" ? "meta" : "agent",
        kind: (args.kind ? String(args.kind) : "update") as BoardEntryKind,
        text: String(args.text),
        mentions: Array.isArray(args.mentions) ? args.mentions.map(String) : undefined,
      });
      return { ok: true, data: entry };
    },
  };

  const boardRead: DomainTool = {
    name: "board_read",
    description: "Read a mission's CollaborationBoard timeline.",
    schema: {
      type: "object",
      properties: {
        rootTaskId: { type: "string" },
        limit: { type: "number" },
      },
      required: ["rootTaskId"],
    },
    async execute(args) {
      return {
        ok: true,
        data: keel.board.getLod1Board(String(args.rootTaskId), Number(args.limit ?? 20)),
      };
    },
  };

  const agentMessage: DomainTool = {
    name: "agent_message",
    description: "Send a directed message to another agent under a mission via the EventKernel.",
    schema: {
      type: "object",
      properties: {
        rootTaskId: { type: "string" },
        toId: { type: "string" },
        text: { type: "string" },
      },
      required: ["rootTaskId", "toId", "text"],
    },
    async execute(args, ctx) {
      const entry = keel.board.sendDirectMessage({
        profileId: ctx.profileId,
        rootTaskId: String(args.rootTaskId),
        fromId: ctx.agentId,
        toId: String(args.toId),
        text: String(args.text),
      });
      return {
        ok: true,
        data: entry,
        hint: "Message routed through EventKernel; target wakes automatically if sleeping.",
      };
    },
  };

  const workspaceDiff: DomainTool = {
    name: "workspace_diff",
    description:
      "Inspect a task's isolated workspace diff at LOD 0 (status), LOD 1 (stat summary), or LOD 2 (full patch).",
    schema: {
      type: "object",
      properties: {
        taskId: { type: "string" },
        lod: { type: "number", enum: [0, 1, 2] },
      },
      required: ["taskId"],
    },
    async execute(args) {
      const taskId = String(args.taskId);
      const rawLod = Number(args.lod ?? 1);
      const lod = (rawLod === 0 || rawLod === 1 || rawLod === 2 ? rawLod : 1) as LodLevel;
      const ref = workspaceRefs.get(taskId);
      if (!ref) {
        return { ok: false, data: { error: `no active workspace for task ${taskId}` } };
      }
      const provider = keel.getWorkspaceProvider(ref.kind);
      if (!provider?.diff) {
        return {
          ok: false,
          data: { error: `workspace provider ${ref.kind} does not support diff` },
        };
      }
      const diff = await provider.diff(ref);
      if (lod === 0) {
        return { ok: true, data: { filesChanged: diff.filesChanged, summary: diff.summary } };
      }
      if (lod === 1) {
        return {
          ok: true,
          data: { filesChanged: diff.filesChanged, summary: diff.summary },
          hint: "Inspect lod=2 only if you need the full unified diff patch.",
        };
      }
      return { ok: true, data: diff };
    },
  };

  const repoManage: DomainTool = {
    name: "repo_manage",
    description:
      "Manage the Keel ADE workspace folder and imported git repositories (list, import, open, update, remove, or scan).",
    schema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "import", "open", "update", "remove", "scan"] },
        path: { type: "string" },
        alias: { type: "string" },
        aliases: { type: "array", items: { type: "string" } },
        description: { type: "string" },
        id: { type: "string" },
      },
      required: ["action"],
    },
    async execute(args) {
      const registry = opts.repoRegistry;
      if (!registry) {
        return {
          ok: false,
          data: { error: "Repository registry is not configured for this daemon." },
        };
      }
      const action = String(args.action);
      try {
        if (action === "list") {
          return {
            ok: true,
            data: {
              workspaceDir: registry.getWorkspaceDir(),
              active: registry.getActive() ?? null,
              repos: registry.list(),
            },
          };
        }
        if (action === "import") {
          if (!args.path) return { ok: false, data: { error: "path is required for import" } };
          const repo = await registry.importRepo(String(args.path), {
            alias: args.alias ? String(args.alias) : undefined,
            activate: true,
          });
          return { ok: true, data: { repo, workspaceDir: registry.getWorkspaceDir() } };
        }
        if (action === "open") {
          const target = args.path ?? args.id ?? args.alias;
          if (!target) {
            return { ok: false, data: { error: "path, alias, or id is required for open" } };
          }
          const repo = await registry.openRepo(String(target));
          return { ok: true, data: { repo } };
        }
        if (action === "update") {
          const target = args.id ?? args.alias ?? args.path;
          if (!target) {
            return { ok: false, data: { error: "id or alias is required for update" } };
          }
          if (!registry.updateRepo) {
            return { ok: false, data: { error: "repo_manage update is not supported." } };
          }
          const aliases = Array.isArray(args.aliases) ? args.aliases.map(String) : undefined;
          const description = typeof args.description === "string" ? args.description : undefined;
          const repo = registry.updateRepo(String(target), { aliases, description });
          if (!repo) {
            return { ok: false, data: { error: `repository not found: ${String(target)}` } };
          }
          return { ok: true, data: { repo } };
        }
        if (action === "remove") {
          if (!args.id) return { ok: false, data: { error: "id is required for remove" } };
          const removed = registry.removeRepo(String(args.id));
          return { ok: removed, data: { removed, id: String(args.id) } };
        }
        if (action === "scan") {
          const repos = await registry.scanWorkspace();
          return { ok: true, data: { workspaceDir: registry.getWorkspaceDir(), repos } };
        }
        return { ok: false, data: { error: `unknown repo_manage action '${action}'` } };
      } catch (err) {
        return { ok: false, data: { error: (err as Error).message } };
      }
    },
    store: {
      async head() {
        const reg = opts.repoRegistry;
        if (!reg) return "no repo registry";
        const repos = reg.list();
        const active = reg.getActive();
        const slotted = [...repos]
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
          .slice(0, 12)
          .map((r, i) => `${i + 1}:@${r.name}`)
          .join(", ");
        return `${repos.length} repo(s)${active ? ` · active: ${active.name}` : ""}${slotted ? ` · slots: ${slotted}` : ""}`;
      },
      async summary() {
        const reg = opts.repoRegistry;
        if (!reg) return null;
        return { workspaceDir: reg.getWorkspaceDir(), repos: reg.list() };
      },
      async detail(_ctx, id) {
        const reg = opts.repoRegistry;
        if (!reg) return null;
        return reg.list().find((r) => r.id === id || r.name === id) ?? null;
      },
    },
  };

  return {
    tools: [
      taskSpawn,
      taskStatus,
      taskCancel,
      boardPost,
      boardRead,
      agentMessage,
      workspaceDiff,
      repoManage,
    ],
    workspaceRefs,
  };
}
