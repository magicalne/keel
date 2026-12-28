import type {
  ApprovalRequest,
  BoardEntry,
  ChatEntry,
  ClientCommand,
  FeedEvent,
  PairInfo,
  ServerProjectionEvent,
  StateSnapshot,
  TaskCardProjection,
  TaskRecord,
  VoiceClientFrame,
  VoiceServerFrame,
} from "./types.ts";

export interface GoldenVectors {
  schemaVersion: number;
  tasks: TaskRecord[];
  boardEntries: BoardEntry[];
  approvals: ApprovalRequest[];
  pairInfo: PairInfo;
  clientCommands: ClientCommand[];
  serverEvents: ServerProjectionEvent[];
  voiceClientFrames: VoiceClientFrame[];
  voiceServerFrames: VoiceServerFrame[];
}

export function buildGoldenVectors(): GoldenVectors {
  const rootTask: TaskRecord = {
    id: "m-root-1",
    rootTaskId: "m-root-1",
    profileId: "personal-ade",
    title: "Refactor auth refresh flow",
    description: "Split implementation and review across isolated worktrees.",
    status: "running",
    assignedAgentId: "meta",
    adapterKind: "meta",
    lod0Summary: "2 child workers active",
    createdAt: 1766500000000,
    updatedAt: 1766500005000,
  };

  const childTask: TaskRecord = {
    id: "t-impl-1",
    parentTaskId: "m-root-1",
    rootTaskId: "m-root-1",
    profileId: "personal-ade",
    title: "Implement token refresh",
    status: "waiting_approval",
    assignedAgentId: "worker-agy",
    adapterKind: "agy",
    workspaceRef: "keel/t-impl-1",
    lod0Summary: "awaiting approval for migration",
    createdAt: 1766500001000,
    updatedAt: 1766500006000,
  };

  const boardEntry: BoardEntry = {
    id: "b-1",
    rootTaskId: "m-root-1",
    taskId: "t-impl-1",
    authorId: "worker-agy",
    authorKind: "agent",
    kind: "mention",
    mentions: ["worker-pi"],
    text: "@worker-pi Refresh logic ready for review in keel/t-impl-1.",
    artifactRef: "commit:abc1234",
    createdAt: 1766500004000,
  };

  const approval: ApprovalRequest = {
    id: "apr-1",
    profileId: "personal-ade",
    taskId: "t-impl-1",
    agentId: "worker-agy",
    toolName: "shell_exec",
    actionSummary: "Run database migration against staging?",
    payloadPreview: "bun run db:migrate --env staging",
    status: "pending",
    createdAt: 1766500006000,
  };

  const chatUser: ChatEntry = {
    id: "c-1",
    role: "user",
    text: "Fix token refresh with two workers.",
    source: "voice",
    ts: 1766500000000,
  };

  const chatAssistant: ChatEntry = {
    id: "c-2",
    role: "assistant",
    text: "On it. Spawned implementation and review workers under mission m-root-1.",
    source: "text",
    ts: 1766500002000,
    agentId: "meta",
    agentColor: "#E8965A",
    taskIds: ["m-root-1", "t-impl-1"],
    status: "final",
  };

  const feedEvent: FeedEvent = {
    id: "fe-1",
    category: "webhook",
    source: "github",
    title: "check_run.completed",
    detail: "CI tests passed on keel/t-impl-1",
    ts: 1766500005000,
    taskId: "t-impl-1",
  };

  const sampleRepo = {
    id: "repo-keel-1",
    name: "keel",
    path: "/workspace/keel",
    branch: "main",
    aliases: ["kiel"],
    description: "Event-driven multi-agent control-plane framework",
    active: true,
    addedAt: 1766500000000,
  };

  const sampleSession = {
    id: "meta",
    title: "Meta Coordinator",
    agentKind: "pi-durable",
    provider: "anthropic",
    modelId: "claude-haiku-4-5",
    thinkingLevel: "off" as const,
    mode: "accept-edits" as const,
    repoId: "repo-keel-1",
    repoName: "keel",
    cwd: "/workspace/keel",
    status: "idle" as const,
    statusText: "",
    lastMessagePreview: "On it. Spawned implementation and review workers under mission m-root-1.",
    lastMessageAt: 1766500002000,
    unreadCount: 0,
    diffSummary: "+48 -12",
    createdAt: 1766500000000,
    updatedAt: 1766500005000,
  };

  const sampleModel = {
    provider: "anthropic",
    id: "claude-haiku-4-5",
    label: "Claude Haiku 4.5",
    agentKind: "pi-durable",
    thinking: true,
  };

  const sampleWorkerModel = {
    provider: "agy",
    id: "gemini-helium-low",
    label: "Gemini Helium (Low)",
    agentKind: "agy",
    thinking: false,
  };

  const samplePiAgent = {
    kind: "pi",
    label: "Pi Coding Agent (pi)",
    available: true,
    defaultModel: "default",
  };

  const sampleAgent = {
    kind: "agy",
    label: "Antigravity CLI (agy)",
    available: true,
    defaultModel: "gemini-helium-low",
  };

  const sampleDiffFile = {
    path: "src/auth.ts",
    status: "modified",
    added: 1,
    removed: 1,
    patch: "--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -1 +1 @@\n-old\n+new\n",
  };

  const snapshot: StateSnapshot = {
    profileId: "personal-ade",
    agentState: "waiting_approval",
    statusText: "waiting on your approval",
    tasks: [rootTask, childTask],
    boardEntries: [boardEntry],
    approvals: [approval],
    chat: [chatUser, chatAssistant],
    hasMoreChat: false,
    feedEvents: [feedEvent],
    workspaceDir: "/workspace",
    repos: [sampleRepo],
    voiceReady: true,
    voiceTarget: "meta",
    lastReturnedNote: "Synced from keel / fix-auth: Refresh logic ready",
    activeSessionId: "meta",
    sessions: [sampleSession],
    models: [sampleModel, sampleWorkerModel],
    agents: [samplePiAgent, sampleAgent],
    defaultAgent: "pi",
    defaultModel: "anthropic/claude-haiku-4-5",
    defaultThinkingLevel: "off",
    defaultMode: "accept-edits",
    ttsMuted: false,
    ttsProvider: "auto",
  };

  const detail: TaskCardProjection = {
    task: childTask,
    lod: 2,
    boardEntries: [boardEntry],
    diffSummary: "2 files changed, +48 -12",
    diffPatch: "--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -1 +1 @@\n-old\n+new\n",
    logs: ["Started agy worker (gemini-helium-low)", "Waiting for approval apr-1"],
    pendingApprovals: [approval],
  };

  const pairInfo: PairInfo = {
    machine: "dev-linux",
    host: "192.168.1.42",
    port: 8790,
    token: "keel-test-token-123",
    urls: ["http://192.168.1.42:8790/?pair=keel-test-token-123"],
    fingerprint: "a1b2c3d4",
    profileId: "personal-ade",
  };

  const clientCommands: ClientCommand[] = [
    { type: "hello", token: "keel-test-token-123", client: "android" },
    { type: "chat", text: "Status update?", source: "voice", targetTaskId: "t-impl-1" },
    { type: "abort", taskId: "t-impl-1" },
    { type: "task_inspect", taskId: "t-impl-1", lod: 2 },
    { type: "task_cancel", taskId: "t-impl-1", reason: "superseded" },
    {
      type: "agent_message",
      rootTaskId: "m-root-1",
      toId: "worker-pi",
      text: "Focus on expiry edge case.",
    },
    { type: "approval_decide", approvalId: "apr-1", decision: "approved", note: "looks safe" },
    {
      type: "board_post",
      rootTaskId: "m-root-1",
      taskId: "t-impl-1",
      kind: "decision",
      text: "Use 15m access token TTL.",
      mentions: ["worker-agy"],
    },
    { type: "profile_switch", profileId: "personal-ade" },
    { type: "model_set", provider: "agy", modelId: "gemini-helium-low", thinkingLevel: "off" },
    { type: "history_page", before: 1766500000000, limit: 25 },
    { type: "repo_import", path: "/workspace/keel", alias: "keel", activate: true },
    { type: "repo_open", idOrPath: "keel" },
    { type: "repo_remove", id: "repo-keel-1" },
    {
      type: "repo_update",
      id: "repo-keel-1",
      aliases: ["kiel"],
      description: "Event-driven multi-agent control-plane framework",
    },
    { type: "voice_target_set", target: "meta" },
    {
      type: "session_create",
      agentKind: "agy",
      repoIdOrPath: "keel",
      title: "Fix auth",
      modelId: "gemini-helium-low",
      useWorktree: true,
      worktreeName: "fix-auth",
      prompt: "Investigate refresh expiry",
    },
    { type: "session_select", sessionId: "meta" },
    { type: "session_close", sessionId: "sess-1", removeWorktree: true, removeBranch: false },
    { type: "session_reset", sessionId: "meta" },
    { type: "session_compact", sessionId: "meta" },
    { type: "agent_set_default", agentKind: "pi", modelId: "anthropic/claude-sonnet-5" },
    { type: "worktree_diff", sessionId: "meta", taskId: "t-impl-1" },
    {
      type: "worktree_feedback",
      sessionId: "meta",
      taskId: "t-impl-1",
      filePath: "src/auth.ts",
      comment: "Add expiry test",
    },
    {
      type: "worktree_ship",
      action: "commit",
      sessionId: "meta",
      message: "fix: tighten refresh TTL",
    },
    { type: "voice_config", ttsProvider: "piper", muted: false },
  ];

  const serverEvents: ServerProjectionEvent[] = [
    {
      type: "hello_ok",
      profileId: "personal-ade",
      machine: "dev-linux",
      version: "0.1.0",
      voiceReady: true,
      snapshot,
    },
    { type: "hello_fail", error: "invalid pairing token" },
    { type: "state_snapshot", snapshot },
    { type: "chat_delta", id: "c-3", delta: "Checking ", role: "assistant", agentId: "meta" },
    { type: "chat_final", entry: chatAssistant },
    {
      type: "agent_status",
      state: "dispatching",
      statusText: "dispatching 2 workers…",
      activeTasks: 2,
      pendingApprovals: 1,
    },
    { type: "task_upsert", task: childTask },
    { type: "task_detail", projection: detail },
    { type: "board_append", entry: boardEntry },
    { type: "approval_upsert", approval },
    { type: "feed_append", event: feedEvent },
    {
      type: "notification",
      level: "warning",
      title: "Approval needed",
      body: "worker-agy wants to run db:migrate",
      taskId: "t-impl-1",
      approvalId: "apr-1",
    },
    { type: "error", code: "BAD_COMMAND", message: "Invalid JSON frame" },
    { type: "history_page", entries: [chatUser], hasMore: false },
    {
      type: "diff_result",
      sessionId: "meta",
      summary: "1 file changed, +1 -1",
      files: [sampleDiffFile],
    },
    {
      type: "ship_result",
      sessionId: "meta",
      action: "commit",
      ok: true,
      output: "Committed fix: tighten refresh TTL",
    },
  ];

  const voiceClientFrames: VoiceClientFrame[] = [
    { type: "hello", token: "keel-test-token-123", client: "android", mode: "vad" },
    { type: "ptt_start" },
    { type: "ptt_end" },
    { type: "interrupt" },
    { type: "interrupt", playedMs: 1250 },
    { type: "commit" },
    { type: "playback_done" },
  ];

  const voiceServerFrames: VoiceServerFrame[] = [
    {
      type: "voice_hello_ok",
      stt: { ready: true, label: "parakeet-unified-en-0.6b" },
      tts: { ready: true, label: "kokoro" },
      vadReady: true,
    },
    { type: "voice_hello_fail", error: "unauthorized" },
    { type: "voice_state", state: "listening" },
    { type: "vad", speaking: true },
    { type: "stt_partial", committed: "Fix token", tentative: "refresh" },
    { type: "stt_final", id: "u-1", text: "Fix token refresh" },
    { type: "tts_start", id: "a-1", rate: 24000 },
    { type: "tts_pause", id: "a-2" },
    { type: "tts_resume", id: "a-2" },
    { type: "tts_end", id: "a-1", interrupted: false },
    { type: "tts_end", id: "a-2", interrupted: true, spokenText: "On it. Spawned" },
    { type: "voice_error", message: "stt unavailable" },
  ];

  return {
    schemaVersion: 1,
    tasks: [rootTask, childTask],
    boardEntries: [boardEntry],
    approvals: [approval],
    pairInfo,
    clientCommands,
    serverEvents,
    voiceClientFrames,
    voiceServerFrames,
  };
}
