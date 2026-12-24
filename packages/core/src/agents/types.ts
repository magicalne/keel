/**
 * AgentAdapter and WorkspaceProvider SPIs.
 * Decouples task execution environments from heterogeneous agent implementations.
 */

export interface WorkspaceRef {
  kind: string;
  id: string;
  path: string;
  branch?: string;
  metadata?: Record<string, unknown>;
}

export interface WorkspaceDiffResult {
  summary: string;
  patch: string;
  filesChanged: number;
}

export interface WorkspaceProvider {
  readonly kind: string;
  acquire(opts: { taskId: string; basePath: string; baseBranch?: string }): Promise<WorkspaceRef>;
  inspect(ref: WorkspaceRef): Promise<{
    path: string;
    branch?: string;
    dirtyCount: number;
    headSha?: string;
  }>;
  diff?(ref: WorkspaceRef): Promise<WorkspaceDiffResult>;
  release(ref: WorkspaceRef, opts?: { removeBranch?: boolean }): Promise<void>;
}

export type AdapterEvent =
  | { type: "started"; handleId: string; sessionRef?: string }
  | { type: "text_delta"; delta: string }
  | { type: "tool_activity"; toolName: string; phase: "start" | "end"; summary?: string }
  | { type: "final"; text: string; usage?: Record<string, number> }
  | { type: "error"; message: string }
  | { type: "exited"; code: number | null };

export interface AgentAdapterCapabilities {
  streaming: boolean;
  resumable: boolean;
  interactiveApprovals: boolean;
}

export interface AgentHandle {
  handleId: string;
  adapterKind: string;
  taskId: string;
  sessionRef?: string;
  status: "running" | "idle" | "stopped" | "failed";
}

export interface AgentSpawnOptions {
  taskId: string;
  rootTaskId: string;
  cwd: string;
  prompt: string;
  env?: Record<string, string>;
  model?: string;
  mode?: "plan" | "accept-edits" | "read-only";
  onEvent: (event: AdapterEvent) => void;
  onApprovalRequest?: (req: {
    toolName: string;
    actionSummary: string;
    payloadPreview: string;
  }) => Promise<{ approved: boolean; note?: string }>;
}

export interface AgentAdapter {
  readonly kind: string;
  readonly capabilities: AgentAdapterCapabilities;
  spawn(opts: AgentSpawnOptions): Promise<AgentHandle>;
  send(handleId: string, message: string): Promise<void>;
  interrupt(handleId: string): Promise<void>;
  terminate(handleId: string): Promise<void>;
  inspect(handleId: string): Promise<AgentHandle | undefined>;
}
