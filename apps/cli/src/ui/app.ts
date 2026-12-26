/**
 * Uniform pi-style inline scrollback ADE built on @earendil-works/pi-tui.
 *
 * One chat UI, one command surface: reload seamlessly across Meta, repo-bound
 * agy/pi sessions, and isolated git-worktree workers without agent-specific UI.
 */

import { homedir } from "node:os";
import { basename, isAbsolute, relative, sep } from "node:path";
import {
  type AutocompleteItem,
  type AutocompleteSuggestions,
  CombinedAutocompleteProvider,
  Container,
  Editor,
  Loader,
  Markdown,
  type OverlayHandle,
  ProcessTerminal,
  type SelectItem,
  type SlashCommand,
  Spacer,
  Text,
  TuiMainScreen,
  matchesKey,
  truncateToWidth,
} from "@earendil-works/pi-tui";
import type {
  AgentRunState,
  AgentRuntimeInfo,
  ApprovalRequest,
  ClientCommand,
  DiffFileEntry,
  ExecutionMode,
  ModelInfo,
  PairInfo,
  RepoRecord,
  ServerProjectionEvent,
  SessionRecord,
  StateSnapshot,
  ThinkingEffort,
} from "@keel/protocol";
import { completeDirectoryPath } from "@keel/workspace-worktree";
import qrcode from "qrcode";
import { WebSocket } from "ws";
import {
  HelpOverlay,
  PathPromptOverlay,
  PickerOverlay,
  QrPairOverlay,
  ReviewOverlay,
  TabbedPickerOverlay,
  TextPromptOverlay,
} from "./overlays.ts";
import { type KeelUiTheme, UI_THEMES } from "./theme.ts";

class KeelAutocompleteProvider extends CombinedAutocompleteProvider {
  triggerCharacters = ["@", "~", "/"];

  constructor(
    commands: SlashCommand[],
    basePath: string,
    private readonly getMentionItems: (query: string) => AutocompleteItem[],
  ) {
    super(commands, basePath);
  }

  override async getSuggestions(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    options: { signal: AbortSignal; force?: boolean },
  ): Promise<AutocompleteSuggestions | null> {
    const currentLine = lines[cursorLine] ?? "";
    const textBeforeCursor = currentLine.slice(0, cursorCol);
    const trimmed = textBeforeCursor.trimStart();
    const atMatch = textBeforeCursor.match(/(?:^|\s)(@[^\s]*)$/);
    if (atMatch?.[1] && !trimmed.startsWith("/")) {
      const atPrefix = atMatch[1];
      const query = atPrefix.slice(1).toLowerCase();
      const mentionItems = this.getMentionItems(query);
      const fileRes = await super.getSuggestions(lines, cursorLine, cursorCol, options);
      const seen = new Set(mentionItems.map((i) => i.value.toLowerCase()));
      const fileItems = (fileRes?.items ?? []).filter((i) => !seen.has(i.value.toLowerCase()));
      const merged = [...mentionItems, ...fileItems];
      return merged.length > 0 ? { items: merged, prefix: atPrefix } : null;
    }
    if (
      !options.force &&
      !trimmed.startsWith("/") &&
      !/(?:^|\s)(?:~\/|\.\/)[^\s]*$/.test(textBeforeCursor)
    ) {
      return null;
    }
    return super.getSuggestions(lines, cursorLine, cursorCol, options);
  }
}

function initialRepoPrefix(workspaceDir: string): string {
  const home = homedir();
  const base = workspaceDir || home;
  if (base === home) return "~/";
  if (base.startsWith(`${home}${sep}`)) {
    const rel = relative(home, base);
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return `~/${rel}/`;
  }
  return base.endsWith(sep) ? base : `${base}/`;
}

export interface PiStyleCliOptions {
  url: string;
  token: string;
  initialNotice?: string;
  onClose?: () => Promise<void>;
  registerNotice?: (fn: (msg: string) => void) => void;
}

interface CliState {
  machine: string;
  connected: boolean;
  voiceReady: boolean;
  lastReturnedNote?: string;
  ttsMuted: boolean;
  ttsProvider: string;
  workspaceDir: string;
  repos: RepoRecord[];
  activeSessionId: string;
  sessions: SessionRecord[];
  models: ModelInfo[];
  agents: AgentRuntimeInfo[];
  defaultAgent: string;
  defaultModel: string;
  defaultThinkingLevel: ThinkingEffort;
  defaultMode: ExecutionMode;
  agentState: AgentRunState;
  statusText: string;
  approvals: Map<string, ApprovalRequest>;
  notice?: string;
}

export async function runPiStyleCli(opts: PiStyleCliOptions): Promise<void> {
  let theme: KeelUiTheme = UI_THEMES.obsidian;
  const terminal = new ProcessTerminal();
  const tui = new TuiMainScreen(terminal);

  const state: CliState = {
    machine: "local",
    connected: false,
    voiceReady: false,
    ttsMuted: false,
    ttsProvider: "auto",
    workspaceDir: process.cwd(),
    repos: [],
    activeSessionId: "meta",
    sessions: [],
    models: [],
    agents: [],
    defaultAgent: "pi",
    defaultModel: "",
    defaultThinkingLevel: "off",
    defaultMode: "accept-edits",
    agentState: "starting",
    statusText: "connecting…",
    approvals: new Map(),
    notice: opts.initialNotice,
  };

  let ws: WebSocket | undefined;
  let closed = false;
  let exiting = false;
  let activeOverlay: OverlayHandle | undefined;
  let lastSessionId = "";
  let lastDividerLabel: string | undefined;
  let lastAutocompleteCwd = "";
  const sessionBackStack: string[] = ["meta"];

  const transcript = new Container();
  const approvalBanner = new Text("", 1, 0);
  const loaderSlot = new Container();
  const statusBar = new Text("", 1, 0);
  let activeLoader: Loader | undefined;
  let streamingHeader: Text | undefined;
  let streamingMarkdown: Markdown | undefined;
  let streamingMsgId: string | undefined;
  let streamingAgentId: string | undefined;
  let streamingBuffer = "";

  const editor = new Editor(tui, theme.editor, { paddingX: 1, autocompleteMaxVisible: 10 });

  tui.addChild(transcript);
  tui.addChild(new Spacer(1));
  tui.addChild(approvalBanner);
  tui.addChild(loaderSlot);
  tui.addChild(editor);
  tui.addChild(statusBar);
  tui.setFocus(editor);

  const activeSession = (): SessionRecord | undefined =>
    state.sessions.find((s) => s.id === state.activeSessionId);

  const modelsForActiveSession = (): ModelInfo[] => {
    const kind = activeSession()?.agentKind ?? "pi-durable";
    const filtered =
      kind === "agy"
        ? state.models.filter((m) => m.agentKind === "agy")
        : state.models.filter((m) => m.agentKind === "pi-durable" || m.agentKind === "pi");
    return filtered.length > 0 ? filtered : state.models;
  };

  const formatSessionModel = (sess?: SessionRecord): string => {
    if (sess?.modelId) {
      return sess.provider ? `${sess.provider}/${sess.modelId}` : sess.modelId;
    }
    return state.defaultModel || "unconfigured";
  };

  const activeRepo = (): RepoRecord | undefined => state.repos.find((r) => r.active);

  const activeCwd = (): string =>
    activeSession()?.cwd ?? activeRepo()?.path ?? state.workspaceDir ?? process.cwd();

  const send = (cmd: ClientCommand): void => {
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(cmd));
    }
  };

  const closeOverlay = (): void => {
    if (!activeOverlay) return;
    activeOverlay.hide();
    activeOverlay = undefined;
    tui.setFocus(editor);
    tui.requestRender();
  };

  const openOverlay = (
    comp: Parameters<TuiMainScreen["showOverlay"]>[0],
    widthPct: `${number}%` = "80%",
  ): void => {
    closeOverlay();
    activeOverlay = tui.showOverlay(comp, {
      anchor: "center",
      width: widthPct,
      minWidth: 44,
      maxHeight: "90%",
    });
    activeOverlay.focus();
    tui.requestRender();
  };

  const addInfo = (line: string): void => {
    transcript.addChild(new Text(theme.muted(line), 1, 0));
    tui.requestRender();
  };

  const addError = (line: string): void => {
    transcript.addChild(new Text(theme.danger(`✕ ${line}`), 1, 0));
    tui.requestRender();
  };

  const addUserBubble = (text: string, source: "text" | "voice"): void => {
    const tag = source === "voice" ? "You (voice) › " : "You › ";
    transcript.addChild(new Text(`${theme.userPrefix(tag)}${theme.text(text)}`, 1, 0));
    transcript.addChild(new Spacer(1));
  };

  const addAssistantBlock = (text: string, agentLabel?: string): void => {
    if (agentLabel) {
      transcript.addChild(new Text(theme.secondary(`◆ ${agentLabel}`), 1, 0));
    }
    transcript.addChild(new Markdown(text, 1, 0, theme.markdown));
    transcript.addChild(new Spacer(1));
  };

  const clearStreaming = (removeFromTranscript = false): void => {
    if (removeFromTranscript) {
      if (streamingHeader) transcript.removeChild(streamingHeader);
      if (streamingMarkdown) transcript.removeChild(streamingMarkdown);
    }
    streamingHeader = undefined;
    streamingMarkdown = undefined;
    streamingMsgId = undefined;
    streamingAgentId = undefined;
    streamingBuffer = "";
  };

  const addWelcomeBanner = (): void => {
    const sess = activeSession();
    const repo = activeRepo();
    const cols = process.stdout.columns || Number(process.env.COLUMNS) || 80;
    const infoWidth = Math.max(24, cols - 12);
    const emblem = [
      ` ${theme.cyan("◢")} ${theme.primary("◣")} `,
      `${theme.cyan("◀")} ${theme.amber("◆")} ${theme.primary("▶")}`,
      ` ${theme.cyan("◥")} ${theme.primary("◤")} `,
    ];
    const headerInfo = `${theme.bold(theme.primary("Keel ADE"))}  ${theme.muted(`· ${state.machine}`)}`;
    const workspaceInfo = `${theme.secondary("Workspace:")} ${theme.text(state.workspaceDir)}${repo ? `   ${theme.secondary("Repo:")} ${theme.cyan(repo.name)}${repo.branch ? theme.muted(` (${repo.branch})`) : ""}` : ""}`;
    const sessionInfo = `${theme.secondary("Session:")}   ${theme.text(sess?.title ?? "Meta Coordinator")} ${theme.muted(`(${sess?.agentKind ?? "pi-durable"} · ${formatSessionModel(sess)})`)}`;
    const lines = [
      `${emblem[0]}  ${truncateToWidth(headerInfo, infoWidth)}`,
      `${emblem[1]}  ${truncateToWidth(workspaceInfo, infoWidth)}`,
      `${emblem[2]}  ${truncateToWidth(sessionInfo, infoWidth)}`,
      "",
      `${theme.muted("Type")} ${theme.primary("/")} ${theme.muted("commands ·")} ${theme.primary("@")} ${theme.muted("repos & files ·")} ${theme.cyan("Ctrl+Q")} ${theme.muted("pair ·")} ${theme.cyan("Ctrl+T")} ${theme.muted("voice ·")} ${theme.cyan("Ctrl+R")} ${theme.muted("repos ·")} ${theme.cyan("Ctrl+K")} ${theme.muted("switch ·")} ${theme.cyan("Ctrl+P")} ${theme.muted("model ·")} ${theme.primary("/help")}`,
    ];
    transcript.addChild(new Text(lines.join("\n"), 1, 1));
  };

  const sessionLineageLabel = (s?: SessionRecord): string => {
    if (!s || s.id === "meta") return "◆ Meta";
    const repoPart = s.repoName ?? "repo";
    if (s.worktreeBranch) return `Meta › ${repoPart} › ↳ ${s.worktreeBranch}`;
    if (s.id.startsWith("bot-")) return `Meta › ${repoPart} (#main)`;
    return `Meta › ${s.title}`;
  };

  const selectSession = (sessionId: string, mode: "push" | "pop" | "meta" = "push"): void => {
    if (mode === "meta" || sessionId === "meta") {
      sessionBackStack.length = 0;
      sessionBackStack.push("meta");
    } else if (mode === "push") {
      if (sessionBackStack.at(-1) !== sessionId) {
        const existingIdx = sessionBackStack.indexOf(sessionId);
        if (existingIdx !== -1) sessionBackStack.splice(existingIdx, 1);
        sessionBackStack.push(sessionId);
      }
    }
    send({ type: "session_select", sessionId });
  };

  const popSessionBack = (): void => {
    if (sessionBackStack.length > 1) {
      sessionBackStack.pop();
      const target = sessionBackStack.at(-1) ?? "meta";
      send({ type: "session_select", sessionId: target });
    } else if (state.activeSessionId !== "meta") {
      selectSession("meta", "meta");
    } else {
      state.notice = "Already in Meta";
      updateChrome();
      tui.requestRender();
    }
  };

  const treeOrderedSessions = (): SessionRecord[] => {
    const out: SessionRecord[] = [];
    const seen = new Set<string>();
    const push = (s?: SessionRecord) => {
      if (!s || seen.has(s.id)) return;
      seen.add(s.id);
      out.push(s);
    };
    push(state.sessions.find((s) => s.id === "meta"));
    const sortedRepos = [...state.repos].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    );
    for (const r of sortedRepos) {
      push(state.sessions.find((s) => s.id === `bot-${r.id}`));
      for (const s of state.sessions) {
        if (s.repoId === r.id && s.id !== "meta" && s.id !== `bot-${r.id}`) {
          push(s);
        }
      }
    }
    for (const s of state.sessions) push(s);
    return out;
  };

  const cutIntoSession = (query?: string): void => {
    const q = query?.trim().toLowerCase();
    const candidates = state.sessions.filter((s) => s.id !== "meta");
    if (!q) {
      const runningOrUnreadWt = candidates.find(
        (s) =>
          Boolean(s.worktreeBranch) &&
          ((s.unreadCount ?? 0) > 0 ||
            s.status === "working" ||
            s.status === "thinking" ||
            s.status === "dispatching" ||
            s.status === "waiting_approval"),
      );
      const anyWt = candidates.find((s) => Boolean(s.worktreeBranch));
      const activeRepoObj = activeRepo();
      const activeBot = activeRepoObj
        ? candidates.find((s) => s.id === `bot-${activeRepoObj.id}`)
        : undefined;
      const pick = runningOrUnreadWt ?? anyWt ?? activeBot ?? candidates[0];
      if (pick) selectSession(pick.id, "push");
      else openSwitchPicker();
      return;
    }
    const exactRepo = state.repos.find((r) => r.name.toLowerCase() === q || r.id === q);
    if (exactRepo) {
      const bot = state.sessions.find((s) => s.id === `bot-${exactRepo.id}`);
      if (bot) {
        selectSession(bot.id, "push");
        return;
      }
    }
    const hit =
      candidates.find((s) => s.worktreeBranch?.toLowerCase() === q || s.id === q) ??
      candidates.find((s) =>
        `${s.repoName ?? ""} ${s.worktreeBranch ?? ""} ${s.title}`.toLowerCase().includes(q),
      );
    if (hit) {
      selectSession(hit.id, "push");
    } else {
      addError(`No chat or worktree matching '${query}'.`);
    }
  };

  const renderSnapshotTranscript = (snap: StateSnapshot, forceDivider = false): void => {
    const changedSession = lastSessionId !== "" && lastSessionId !== state.activeSessionId;
    if (changedSession || forceDivider) {
      const s = activeSession();
      lastDividerLabel =
        state.activeSessionId === "meta" && snap.lastReturnedNote
          ? `Returned to Meta · ${snap.lastReturnedNote}`
          : s
            ? `Cut into ${sessionLineageLabel(s)} (${s.agentKind} · ${formatSessionModel(s)})`
            : state.activeSessionId;
    } else if (state.activeSessionId === "meta" && snap.lastReturnedNote) {
      lastDividerLabel = `Returned to Meta · ${snap.lastReturnedNote}`;
    }
    const savedStream =
      !changedSession &&
      streamingMarkdown &&
      streamingMsgId &&
      !snap.chat.some((c) => c.id === streamingMsgId)
        ? { id: streamingMsgId, agentId: streamingAgentId, buf: streamingBuffer }
        : undefined;
    transcript.clear();
    clearStreaming(false);
    if (lastDividerLabel) {
      transcript.addChild(new Text(theme.border(`─── ${lastDividerLabel} ───`), 1, 0));
    }
    lastSessionId = state.activeSessionId;

    if (snap.chat.length === 0 && !savedStream) {
      addWelcomeBanner();
      tui.requestRender();
      return;
    }

    for (const entry of snap.chat) {
      if (entry.role === "user") {
        addUserBubble(entry.text, entry.source);
      } else if (entry.role === "assistant") {
        addAssistantBlock(entry.text, entry.agentId);
      } else {
        transcript.addChild(new Text(theme.muted(entry.text), 1, 0));
      }
    }
    if (savedStream) {
      streamingMsgId = savedStream.id;
      streamingAgentId = savedStream.agentId;
      streamingBuffer = savedStream.buf;
      streamingHeader = new Text(theme.secondary(`◆ ${savedStream.agentId ?? "assistant"}`), 1, 0);
      streamingMarkdown = new Markdown(savedStream.buf, 1, 0, theme.markdown);
      transcript.addChild(streamingHeader);
      transcript.addChild(streamingMarkdown);
    }
    tui.requestRender();
  };

  const updateChrome = (): void => {
    const pending = [...state.approvals.values()].filter((a) => a.status === "pending");
    if (pending.length > 0) {
      const a = pending[0]!;
      approvalBanner.setText(
        `${theme.amber(`▲ Approval (${pending.length}):`)} ${theme.text(`${a.toolName} — ${a.actionSummary}`)}  ${theme.muted("[Ctrl+Y approve · Ctrl+N deny · /approvals]")}`,
      );
    } else {
      approvalBanner.setText("");
    }

    const busy =
      state.agentState === "thinking" ||
      state.agentState === "working" ||
      state.agentState === "dispatching";
    if (busy) {
      const msg = state.statusText || `${state.agentState}…`;
      if (!activeLoader) {
        activeLoader = new Loader(tui, theme.primary, theme.secondary, `${msg} (Esc to abort)`);
        loaderSlot.addChild(activeLoader);
        activeLoader.start();
      } else {
        activeLoader.setMessage(`${msg} (Esc to abort)`);
      }
    } else if (activeLoader) {
      activeLoader.stop();
      loaderSlot.clear();
      activeLoader = undefined;
    }

    const sess = activeSession();
    const repo = activeRepo();
    const cols = process.stdout.columns || Number(process.env.COLUMNS) || 80;
    const totalUnread = state.sessions
      .filter((s) => s.id !== state.activeSessionId)
      .reduce((acc, s) => acc + Math.max(0, s.unreadCount ?? 0), 0);
    const wtCount = state.sessions.filter((s) => Boolean(s.worktreeBranch)).length;
    const diffPart = sess?.diffSummary ? ` ${sess.diffSummary}` : "";
    const leftParts = [
      sess?.id === "meta"
        ? `◆ Meta · ${sess.agentKind}`
        : `${sessionLineageLabel(sess)}${diffPart} · ${sess?.agentKind ?? state.defaultAgent}`,
      formatSessionModel(sess),
      sess?.thinkingLevel ?? state.defaultThinkingLevel,
      sess?.mode ?? state.defaultMode,
    ];
    const repoPart = repo
      ? `${repo.name}${repo.branch ? `:${repo.branch}` : ""}`
      : basename(state.workspaceDir);
    const metaCounts =
      state.activeSessionId === "meta" && (wtCount > 0 || totalUnread > 0)
        ? ` (${wtCount}wt${totalUnread > 0 ? ` · ${totalUnread}●` : ""})`
        : "";
    const navHint =
      state.activeSessionId === "meta"
        ? totalUnread > 0
          ? `Ctrl+K tree(${totalUnread})`
          : "Ctrl+K tree"
        : "Ctrl+B back · Ctrl+K tree";
    const voicePart = state.voiceReady ? (state.ttsMuted ? "voice:muted" : "voice:on") : "";
    const connPart = state.connected ? state.machine : "reconnecting…";
    const noticePart = state.notice ? ` · ${state.notice}` : "";
    const line =
      cols < 110
        ? [
            sess?.id === "meta"
              ? `◆ Meta${wtCount > 0 ? ` (${wtCount}wt${totalUnread > 0 ? `·${totalUnread}●` : ""})` : ""}`
              : `${sessionLineageLabel(sess)}${diffPart}`,
            navHint,
            connPart,
          ]
            .filter(Boolean)
            .join(" │ ")
        : [
            leftParts.join(" · "),
            state.activeSessionId === "meta" ? `${repoPart}${metaCounts}` : "",
            navHint,
            voicePart,
            connPart,
          ]
            .filter(Boolean)
            .join("  │  ");
    statusBar.setText(
      theme.footerBar(truncateToWidth(` ${line}${noticePart}`, Math.max(38, cols - 2))),
    );
  };

  const buildSlashCommands = (): SlashCommand[] => [
    {
      name: "pair",
      description: "Show scannable Android QR pairing code",
    },
    {
      name: "switch",
      description: "Open chat & worktree tree switcher (Ctrl+K)",
      argumentHint: "<session>",
      getArgumentCompletions: (prefix): AutocompleteItem[] =>
        treeOrderedSessions()
          .filter((s) =>
            `${s.id} ${s.repoName ?? ""} ${s.worktreeBranch ?? ""} ${s.title}`
              .toLowerCase()
              .includes(prefix.toLowerCase()),
          )
          .map((s) => ({
            value: s.id,
            label: sessionLineageLabel(s),
            description: `${s.agentKind} · ${s.modelId}`,
          })),
    },
    {
      name: "chats",
      description: "Alias for /switch (Orca chat & worktree tree)",
    },
    {
      name: "back",
      description: "Pop back to previous chat / Meta (Ctrl+B)",
    },
    {
      name: "in",
      description: "Cut into a repo #main or worktree chat (Ctrl+G)",
      argumentHint: "[repo-or-branch]",
      getArgumentCompletions: (prefix): AutocompleteItem[] => {
        const needle = prefix.toLowerCase();
        return state.sessions
          .filter((s) => s.id !== "meta")
          .filter((s) =>
            `${s.repoName ?? ""} ${s.worktreeBranch ?? ""} ${s.title}`
              .toLowerCase()
              .includes(needle),
          )
          .map((s) => ({
            value: s.worktreeBranch ?? s.repoName ?? s.title,
            label: sessionLineageLabel(s),
            description: s.status,
          }));
      },
    },
    {
      name: "next",
      description: "Cycle to next chat/worktree in tree (Alt+Down)",
    },
    {
      name: "prev",
      description: "Cycle to previous chat/worktree in tree (Alt+Up)",
    },
    {
      name: "model",
      description: "Switch model for active session (Ctrl+P)",
      argumentHint: "<provider/model-id>",
      getArgumentCompletions: (prefix): AutocompleteItem[] => {
        const needle = prefix.toLowerCase();
        return modelsForActiveSession()
          .filter((m) => `${m.provider}/${m.id} ${m.label}`.toLowerCase().includes(needle))
          .slice(0, 20)
          .map((m) => ({
            value: `${m.provider}/${m.id}`,
            label: `${m.provider}/${m.id}`,
            description: m.label,
          }));
      },
    },
    {
      name: "agent",
      description: "Spawn repo/worktree agent or switch default",
      argumentHint: "<agy|pi>",
      getArgumentCompletions: (prefix): AutocompleteItem[] =>
        state.agents
          .filter((a) => a.kind.toLowerCase().startsWith(prefix.toLowerCase()))
          .map((a) => ({
            value: a.kind,
            label: a.kind,
            description: a.available ? a.label : `${a.label} (not found)`,
          })),
    },
    {
      name: "effort",
      description: "Set reasoning effort",
      argumentHint: "<off|minimal|low|medium|high|xhigh|max>",
      getArgumentCompletions: (prefix): AutocompleteItem[] =>
        ["off", "minimal", "low", "medium", "high", "xhigh", "max"]
          .filter((e) => e.startsWith(prefix.toLowerCase()))
          .map((e) => ({ value: e, label: e })),
    },
    {
      name: "mode",
      description: "Set execution mode",
      argumentHint: "<plan|accept-edits|auto>",
      getArgumentCompletions: (prefix): AutocompleteItem[] =>
        ["plan", "accept-edits", "auto"]
          .filter((m) => m.startsWith(prefix.toLowerCase()))
          .map((m) => ({ value: m, label: m })),
    },
    {
      name: "repo",
      description: "Browse repos or set phonetic voice aliases",
      argumentHint: "[alias <repo> <a1,a2> | remove <id>]",
      getArgumentCompletions: (prefix): AutocompleteItem[] =>
        [
          { value: "alias ", label: "alias", description: "Set voice aliases for a repo" },
          { value: "remove ", label: "remove", description: "Remove a registered repo" },
        ].filter((c) => c.label.startsWith(prefix.toLowerCase())),
    },
    {
      name: "open",
      description: "Switch to or import a git repository",
      argumentHint: "<alias-or-path>",
      getArgumentCompletions: (prefix): AutocompleteItem[] => {
        const repoMatches = state.repos
          .filter((r) => `${r.name} ${r.path}`.toLowerCase().includes(prefix.toLowerCase()))
          .map((r) => ({ value: r.name, label: r.name, description: r.path }));
        const looksLikePath =
          prefix.startsWith("~") || prefix.startsWith("/") || prefix.startsWith(".");
        if (looksLikePath || repoMatches.length < 5) {
          return [...repoMatches, ...completeRepoPathItems(prefix)].slice(0, 20);
        }
        return repoMatches;
      },
    },
    {
      name: "import",
      description: "Import any git repository path",
      argumentHint: "<path> [alias]",
      getArgumentCompletions: (prefix): AutocompleteItem[] => completeRepoPathItems(prefix),
    },
    {
      name: "worktree",
      description: "Create or close isolated git worktree session",
      argumentHint: "new <name> | close",
      getArgumentCompletions: (prefix): AutocompleteItem[] =>
        [
          { value: "new ", label: "new", description: "Create isolated worktree session" },
          { value: "close", label: "close", description: "Close current worktree session" },
        ].filter((c) => c.label.startsWith(prefix.toLowerCase())),
    },
    {
      name: "review",
      description: "Review file-by-file diff and send feedback",
    },
    {
      name: "diff",
      description: "Alias for /review",
    },
    {
      name: "ship",
      description: "Commit, push, or open PR from current session",
      argumentHint: "[commit|push|pr] [msg]",
      getArgumentCompletions: (prefix): AutocompleteItem[] =>
        [
          { value: "commit ", label: "commit", description: "Stage and commit changes" },
          { value: "push", label: "push", description: "Push current branch to origin" },
          { value: "pr ", label: "pr", description: "Push and open GitHub PR" },
        ].filter((c) => c.label.startsWith(prefix.toLowerCase())),
    },
    {
      name: "approvals",
      description: "Review pending tool approval gates",
    },
    {
      name: "new",
      description: "Clear active session history and start fresh",
    },
    {
      name: "hide",
      description: "Dismiss idle repo chat back to Repos (preserves history)",
    },
    {
      name: "dismiss",
      description: "Alias for /hide",
    },
    {
      name: "tidy",
      description: "Dismiss all quiet idle repo chats back to Repos",
    },
    {
      name: "compact",
      description: "Compact active session context",
    },
    {
      name: "voice",
      description: "Voice Mode, target & local TTS settings (Ctrl+T)",
      argumentHint: "<on|off|auto|piper|kokoro|mute|unmute|target <meta|repo>>",
      getArgumentCompletions: (prefix): AutocompleteItem[] => {
        const lower = prefix.toLowerCase();
        if (lower.startsWith("target ")) {
          const sub = lower.slice("target ".length);
          const targets = ["meta", ...state.repos.map((r) => r.name)];
          return targets
            .filter((t) => t.toLowerCase().includes(sub))
            .map((t) => ({ value: `target ${t}`, label: `target ${t}` }));
        }
        return ["on", "off", "auto", "piper", "kokoro", "mute", "unmute", "target "]
          .filter((v) => v.startsWith(lower))
          .map((v) => ({ value: v, label: v }));
      },
    },
    {
      name: "theme",
      description: "Toggle Obsidian Dark / Porcelain Light",
      argumentHint: "<obsidian|porcelain>",
      getArgumentCompletions: (prefix): AutocompleteItem[] =>
        ["obsidian", "porcelain"]
          .filter((t) => t.startsWith(prefix.toLowerCase()))
          .map((t) => ({ value: t, label: t })),
    },
    {
      name: "help",
      description: "Show commands and keyboard shortcuts",
    },
    {
      name: "quit",
      description: "Exit Keel ADE (stops embedded daemon)",
    },
  ];

  const completeRepoPathItems = (prefix: string): AutocompleteItem[] => {
    if (prefix.includes(" ")) return [];
    return completeDirectoryPath(prefix, state.workspaceDir, 15).map((entry) => ({
      value: entry.isGit ? entry.displayPath : `${entry.displayPath}/`,
      label: entry.isGit ? `${entry.name} [git]` : `${entry.name}/`,
      description: entry.displayPath,
    }));
  };

  const openImportRepoPrompt = (): void => {
    openOverlay(
      new PathPromptOverlay(
        "Import Git Repository",
        "Type or Tab-complete a directory (git repos tagged [git]):",
        initialRepoPrefix(state.workspaceDir),
        (prefix) => completeDirectoryPath(prefix, state.workspaceDir, 20),
        theme,
        (repoPath) => {
          closeOverlay();
          if (repoPath) send({ type: "repo_import", path: repoPath, activate: true });
        },
        closeOverlay,
      ),
    );
  };

  const buildMentionItems = (query: string): AutocompleteItem[] => {
    const items: AutocompleteItem[] = [];
    const seen = new Set<string>();
    const add = (it: AutocompleteItem) => {
      const key = it.value.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      items.push(it);
    };

    const sortedRepos = [...state.repos].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    );
    for (const r of sortedRepos) {
      const matches =
        !query ||
        r.name.toLowerCase().includes(query) ||
        (r.aliases?.some((a) => a.toLowerCase().includes(query)) ?? false);
      if (matches) {
        const meta = [r.branch, r.description ?? r.path].filter(Boolean).join(" · ");
        add({
          value: `@${r.name}`,
          label: `@${r.name} [repo]`,
          description: meta,
        });
      }
    }

    for (const s of state.sessions) {
      if (!s.worktreeBranch) continue;
      const targetName = s.repoName ?? s.title;
      if (!query || `${targetName} ${s.worktreeBranch}`.toLowerCase().includes(query)) {
        add({
          value: `@${targetName}`,
          label: `@${targetName} [worktree: ${s.worktreeBranch}]`,
          description: s.cwd,
        });
      }
    }

    if (!query || "meta".includes(query)) {
      add({
        value: "@meta",
        label: "@meta [coordinator]",
        description: "Meta Coordinator (pi-durable)",
      });
    }

    return items;
  };

  const refreshAutocomplete = (): void => {
    const cwd = activeCwd();
    if (cwd === lastAutocompleteCwd) return;
    lastAutocompleteCwd = cwd;
    editor.setAutocompleteProvider(
      new KeelAutocompleteProvider(buildSlashCommands(), cwd, buildMentionItems),
    );
  };

  const openPairQr = async (): Promise<void> => {
    try {
      const httpUrl = opts.url.replace(/^ws/, "http").replace(/\/ws$/, "/api/pair");
      const resp = await fetch(httpUrl, {
        headers: { authorization: `Bearer ${opts.token}` },
      });
      const data = (await resp.json()) as { ok: boolean; pair?: PairInfo };
      if (!data.ok || !data.pair) {
        addError("Could not fetch pairing info from daemon.");
        return;
      }
      const pairUrl =
        data.pair.urls[0] ?? `http://${data.pair.host}:${data.pair.port}/?pair=${data.pair.token}`;
      const qrRaw = await qrcode.toString(pairUrl, {
        type: "terminal",
        small: true,
        errorCorrectionLevel: "L",
      });
      const qrLines = qrRaw.trimEnd().split("\n");
      const rows = process.stdout.rows || Number(process.env.LINES) || 24;
      if (rows < 28) {
        transcript.addChild(new Text(qrLines.join("\n"), 1, 0));
        transcript.addChild(
          new Text(
            `${theme.bold(theme.primary("◆ Pair Android"))}  ${theme.muted(pairUrl)}  ${theme.cyan(`fp=${data.pair.fingerprint}`)}`,
            1,
            0,
          ),
        );
        transcript.addChild(new Spacer(1));
        tui.requestRender();
        return;
      }
      openOverlay(
        new QrPairOverlay(data.pair, qrLines, theme, closeOverlay, () => {
          closeOverlay();
          void openPairQr();
        }),
      );
    } catch (err) {
      addError(`Pair failed: ${(err as Error).message}`);
    }
  };

  const formatRelTime = (ts?: number): string => {
    if (!ts) return "";
    const diffMs = Math.max(0, Date.now() - ts);
    const min = Math.floor(diffMs / 60_000);
    if (min < 1) return "just now";
    if (min < 60) return `${min}m`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h`;
    return `${Math.floor(hr / 24)}d`;
  };

  const openNewWorktreePrompt = (repoId: string): void => {
    const repoObj = state.repos.find((r) => r.id === repoId);
    openOverlay(
      new TextPromptOverlay(
        `New Worktree · ${repoObj?.name ?? repoId}`,
        "Branch / worktree name:",
        "feat-1",
        theme,
        (name) => {
          closeOverlay();
          if (name.trim()) {
            send({
              type: "session_create",
              agentKind: state.defaultAgent,
              repoIdOrPath: repoId,
              title: name.trim(),
              worktreeName: name.trim(),
              useWorktree: true,
            });
          }
        },
        closeOverlay,
      ),
    );
  };

  const openSwitchPicker = (): void => {
    const isWorking = (s: SessionRecord): boolean =>
      s.status === "starting" ||
      s.status === "working" ||
      s.status === "thinking" ||
      s.status === "dispatching";
    const isNeedsYou = (s: SessionRecord): boolean =>
      s.status === "waiting_approval" || s.status === "error";
    const isDormant = (s: SessionRecord): boolean =>
      s.id.startsWith("bot-") &&
      !s.lastMessageAt &&
      !s.diffSummary &&
      (s.unreadCount ?? 0) === 0 &&
      !isWorking(s) &&
      !isNeedsYou(s) &&
      s.id !== state.activeSessionId;

    const statusGlyph = (s: SessionRecord): string => {
      if (isNeedsYou(s)) return "!";
      if (isWorking(s)) return "◐";
      if (isDormant(s)) return "☾";
      if ((s.unreadCount ?? 0) > 0 || s.diffSummary) return "●";
      return "○";
    };

    const fmtMeta = (s: SessionRecord, includeRepo = false): string => {
      const parts: string[] = [];
      if (includeRepo && s.repoName) parts.push(s.repoName);
      if (isNeedsYou(s)) parts.push(s.status === "waiting_approval" ? "approval" : "error");
      else if (isWorking(s)) parts.push("working");
      else if (isDormant(s)) parts.push("sleeping");
      if (s.id !== state.activeSessionId && (s.unreadCount ?? 0) > 0) {
        parts.push(`${s.unreadCount} unread`);
      }
      if (s.diffSummary) parts.push(s.diffSummary);
      parts.push(s.agentKind);
      const rel = formatRelTime(s.lastMessageAt ?? (isDormant(s) ? undefined : s.updatedAt));
      if (rel) parts.push(rel);
      if (s.lastMessagePreview) parts.push(s.lastMessagePreview.slice(0, 32));
      return parts.join(" · ");
    };

    const meta = state.sessions.find((s) => s.id === "meta");
    const nonMeta = state.sessions.filter((s) => s.id !== "meta");
    const activeNonMeta = nonMeta.filter(
      (s) =>
        Boolean(s.worktreeBranch) ||
        isNeedsYou(s) ||
        isWorking(s) ||
        (s.unreadCount ?? 0) > 0 ||
        Boolean(s.diffSummary) ||
        Boolean(s.lastMessageAt) ||
        s.id === state.activeSessionId,
    );
    const tierOf = (s: SessionRecord): number => (isNeedsYou(s) ? 0 : isWorking(s) ? 1 : 2);
    const sortedActive = [...activeNonMeta].sort((a, b) => {
      const td = tierOf(a) - tierOf(b);
      if (td !== 0) return td;
      return (b.lastMessageAt ?? b.updatedAt) - (a.lastMessageAt ?? a.updatedAt);
    });

    const activeItems: SelectItem[] = [];
    if (meta) {
      activeItems.push({
        value: meta.id,
        label: `${meta.id === state.activeSessionId ? "● " : "  "}◆ Meta Coordinator`,
        description: fmtMeta(meta),
      });
    }
    for (const s of sortedActive) {
      const prefix = s.id === state.activeSessionId ? "● " : "  ";
      const glyph = statusGlyph(s);
      const name = s.worktreeBranch ? `↳ ${s.worktreeBranch}` : s.repoName ? s.repoName : s.title;
      activeItems.push({
        value: s.id,
        label: `${prefix}${glyph} ${name}`,
        description: fmtMeta(s, Boolean(s.worktreeBranch)),
      });
    }
    activeItems.push({
      value: "__new__",
      label: "+ New agent / worktree…",
      description: "Launch agy/pi in active repo or worktree",
    });

    const reposItems: SelectItem[] = [];
    const seenRepoSess = new Set<string>();
    if (meta) seenRepoSess.add(meta.id);
    const sortedRepos = [...state.repos].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    );
    for (const r of sortedRepos) {
      const mainBot = state.sessions.find((s) => s.id === `bot-${r.id}`);
      const wts = state.sessions
        .filter((s) => s.repoId === r.id && s.id !== "meta" && s.id !== `bot-${r.id}`)
        .sort((a, b) => b.updatedAt - a.updatedAt);
      if (mainBot) {
        seenRepoSess.add(mainBot.id);
        const prefix = mainBot.id === state.activeSessionId ? "● " : "  ";
        const glyph = statusGlyph(mainBot);
        const wtTag = wts.length > 0 ? `  (${wts.length} wt)` : "";
        reposItems.push({
          value: mainBot.id,
          label: `${prefix}${glyph} ${r.name}  #main${wtTag}`,
          description: r.branch ? `${r.branch} · ${fmtMeta(mainBot)}` : fmtMeta(mainBot),
        });
      } else {
        reposItems.push({
          value: `__open_repo__:${r.id}`,
          label: `  ☾ ${r.name}  #main`,
          description: r.branch ? `${r.branch} · sleeping` : "sleeping",
        });
      }
      for (const wt of wts) {
        seenRepoSess.add(wt.id);
        const prefix = wt.id === state.activeSessionId ? "● " : "  ";
        reposItems.push({
          value: wt.id,
          label: `${prefix}  ↳ ${statusGlyph(wt)} ${wt.worktreeBranch ?? wt.title}`,
          description: fmtMeta(wt),
        });
      }
    }
    for (const s of state.sessions) {
      if (seenRepoSess.has(s.id)) continue;
      reposItems.push({
        value: s.id,
        label: `${s.id === state.activeSessionId ? "● " : "  "}${statusGlyph(s)} ${s.title}`,
        description: fmtMeta(s),
      });
    }
    reposItems.push({
      value: "__new__",
      label: "+ New agent / worktree…",
      description: "Launch agy/pi in active repo or worktree",
    });

    const allMap = new Map<string, SelectItem>();
    for (const it of [...activeItems, ...reposItems]) {
      if (!allMap.has(it.value)) allMap.set(it.value, it);
    }

    const resolveRepoId = (val: string): string | undefined => {
      if (val.startsWith("__open_repo__:")) return val.slice("__open_repo__:".length);
      if (val.startsWith("bot-")) return val.slice("bot-".length);
      const sess = state.sessions.find((s) => s.id === val);
      return sess?.repoId ?? activeRepo()?.id;
    };

    openOverlay(
      new TabbedPickerOverlay(
        "Chats & Worktree Tree",
        [
          { id: "active", label: `Active (${sortedActive.length})`, items: activeItems },
          { id: "repos", label: `Repos (${sortedRepos.length})`, items: reposItems },
        ],
        [...allMap.values()],
        theme,
        (it) => {
          closeOverlay();
          if (it.value === "__new__") {
            openAgentPicker();
          } else if (it.value.startsWith("__open_repo__:")) {
            const repoId = it.value.slice("__open_repo__:".length);
            send({ type: "repo_open", idOrPath: repoId });
            selectSession(`bot-${repoId}`, "push");
          } else {
            selectSession(it.value, it.value === "meta" ? "meta" : "push");
          }
        },
        closeOverlay,
        (key, it) => {
          if (key === "wt") {
            const repoId = resolveRepoId(it.value);
            if (!repoId) return;
            closeOverlay();
            openNewWorktreePrompt(repoId);
          } else if (key === "dismiss") {
            if (it.value === "meta" || it.value.startsWith("__")) return;
            const sess = state.sessions.find((s) => s.id === it.value);
            if (!sess) return;
            closeOverlay();
            if (it.value.startsWith("bot-")) {
              send({ type: "session_close", sessionId: it.value, removeWorktree: false });
              state.notice = `Dismissed @${sess.repoName ?? sess.title} back to Repos`;
              updateChrome();
              tui.requestRender();
            } else {
              send({ type: "session_close", sessionId: it.value, removeWorktree: true });
              state.notice = `Archived ${sess.worktreeBranch ?? sess.title}`;
              updateChrome();
              tui.requestRender();
            }
          }
        },
      ),
    );
  };

  const openModelPicker = (): void => {
    const sess = activeSession();
    const items: SelectItem[] = modelsForActiveSession().map((m) => {
      const active = m.id === sess?.modelId && (!sess?.provider || m.provider === sess.provider);
      return {
        value: `${m.provider}::${m.id}`,
        label: `${active ? "● " : "  "}${m.provider}/${m.id}`,
        description: `${m.agentKind} · ${m.label}`,
      };
    });
    if (items.length === 0) {
      addInfo("No models discovered yet.");
      return;
    }
    openOverlay(
      new PickerOverlay(
        "Select Model",
        items,
        theme,
        (it) => {
          closeOverlay();
          const sep = it.value.indexOf("::");
          const provider = sep !== -1 ? it.value.slice(0, sep) : "";
          const modelId = sep !== -1 ? it.value.slice(sep + 2) : it.value;
          if (provider && modelId) {
            send({
              type: "model_set",
              provider,
              modelId,
              sessionId: state.activeSessionId,
            });
            state.notice = `model → ${provider}/${modelId}`;
            updateChrome();
            tui.requestRender();
          }
        },
        closeOverlay,
      ),
    );
  };

  const openAgentPicker = (): void => {
    const items: SelectItem[] = [];
    for (const a of state.agents) {
      items.push({
        value: `repo:${a.kind}`,
        label: `Open ${a.kind} in active repo`,
        description: a.available ? a.defaultModel : "CLI not found",
      });
      items.push({
        value: `wt:${a.kind}`,
        label: `New ${a.kind} worktree session`,
        description: "Isolated git worktree + branch",
      });
      items.push({
        value: `def:${a.kind}`,
        label: `Set ${a.kind} as default agent`,
        description: a.kind === state.defaultAgent ? "current default" : a.label,
      });
    }
    openOverlay(
      new PickerOverlay(
        "Agents",
        items,
        theme,
        (it) => {
          closeOverlay();
          const [action, kind] = it.value.split(":");
          if (!kind) return;
          if (action === "def") {
            send({ type: "agent_set_default", agentKind: kind });
          } else if (action === "repo") {
            send({ type: "session_create", agentKind: kind, useWorktree: false });
          } else if (action === "wt") {
            openOverlay(
              new TextPromptOverlay(
                `New ${kind} Worktree`,
                "Branch/worktree name (e.g. fix-auth):",
                "fix-auth",
                theme,
                (name) => {
                  closeOverlay();
                  send({
                    type: "session_create",
                    agentKind: kind,
                    title: name || undefined,
                    worktreeName: name || undefined,
                    useWorktree: true,
                  });
                },
                closeOverlay,
              ),
            );
          }
        },
        closeOverlay,
      ),
    );
  };

  const openRepoPicker = (): void => {
    const items: SelectItem[] = [
      ...state.repos.map((r) => ({
        value: `open:${r.id}`,
        label: `${r.active ? "● " : "  "}${r.name}${r.branch ? ` (${r.branch})` : ""}`,
        description: r.path,
      })),
      {
        value: "__import__",
        label: "+ Import git repo by path…",
        description: "Any directory on PC",
      },
    ];
    openOverlay(
      new PickerOverlay(
        "Workspace & Repositories",
        items,
        theme,
        (it) => {
          closeOverlay();
          if (it.value === "__import__") {
            openImportRepoPrompt();
          } else {
            send({ type: "repo_open", idOrPath: it.value.slice(5) });
          }
        },
        closeOverlay,
      ),
    );
  };

  const openShipPicker = (): void => {
    const items: SelectItem[] = [
      { value: "commit", label: "Commit changes", description: "git add -A && git commit" },
      { value: "push", label: "Push branch", description: "git push -u origin <branch>" },
      { value: "pr", label: "Open GitHub PR", description: "Push and run gh pr create" },
    ];
    openOverlay(
      new PickerOverlay(
        "Ship Changes",
        items,
        theme,
        (it) => {
          closeOverlay();
          if (it.value === "commit") {
            openOverlay(
              new TextPromptOverlay(
                "Commit Message",
                "Enter commit message:",
                "feat: describe changes",
                theme,
                (msg) => {
                  closeOverlay();
                  send({ type: "worktree_ship", action: "commit", message: msg || undefined });
                },
                closeOverlay,
              ),
            );
          } else if (it.value === "push") {
            send({ type: "worktree_ship", action: "push" });
          } else if (it.value === "pr") {
            openOverlay(
              new TextPromptOverlay(
                "Create Pull Request",
                "PR title:",
                "feat: describe changes",
                theme,
                (title) => {
                  closeOverlay();
                  send({ type: "worktree_ship", action: "pr", title: title || undefined });
                },
                closeOverlay,
              ),
            );
          }
        },
        closeOverlay,
      ),
    );
  };

  const openVoicePicker = (): void => {
    const items: SelectItem[] = [
      {
        value: state.ttsMuted ? "unmute" : "mute",
        label: state.ttsMuted ? "Enable spoken replies" : "Mute spoken replies",
        description: state.voiceReady
          ? `Sidecar ready · currently ${state.ttsMuted ? "muted" : "on"}`
          : "Sidecar standby / launched with --no-voice",
      },
      { value: "auto", label: "TTS: auto", description: "Piper -> Kokoro -> OS voice" },
      { value: "piper", label: "TTS: piper", description: "Fast CPU default (22.05 kHz)" },
      { value: "kokoro", label: "TTS: kokoro", description: "Kokoro-82M (24 kHz)" },
      {
        value: "__pair__",
        label: "+ Pair Android for Hands-Free Mic (Ctrl+Q)",
        description: "Use phone mic with PC Silero VAD + Parakeet STT",
      },
    ];
    openOverlay(
      new PickerOverlay(
        "Voice Mode & Local TTS",
        items,
        theme,
        (it) => {
          closeOverlay();
          if (it.value === "__pair__") void openPairQr();
          else if (it.value === "mute") send({ type: "voice_config", muted: true });
          else if (it.value === "unmute") send({ type: "voice_config", muted: false });
          else send({ type: "voice_config", ttsProvider: it.value });
        },
        closeOverlay,
      ),
    );
  };

  const openApprovalsPicker = (): void => {
    const pending = [...state.approvals.values()].filter((a) => a.status === "pending");
    if (pending.length === 0) {
      addInfo("No pending approvals.");
      return;
    }
    const items: SelectItem[] = [];
    for (const a of pending) {
      items.push({
        value: `approve:${a.id}`,
        label: `Approve: ${a.toolName}`,
        description: a.actionSummary,
      });
      items.push({
        value: `deny:${a.id}`,
        label: `Deny: ${a.toolName}`,
        description: a.actionSummary,
      });
    }
    openOverlay(
      new PickerOverlay(
        "Pending Approvals",
        items,
        theme,
        (it) => {
          closeOverlay();
          const [action, id] = it.value.split(":");
          if (!id) return;
          send({
            type: "approval_decide",
            approvalId: id,
            decision: action === "approve" ? "approved" : "denied",
          });
        },
        closeOverlay,
      ),
    );
  };

  const cleanupAndExit = async (code = 0): Promise<void> => {
    if (exiting) return;
    exiting = true;
    closed = true;
    activeLoader?.stop();
    ws?.close();
    tui.stop();
    if (opts.onClose) {
      try {
        await opts.onClose();
      } catch {
        // Ignore shutdown errors so terminal exits cleanly.
      }
    }
    process.exit(code);
  };

  const handleSlashCommand = async (rawLine: string): Promise<void> => {
    const [cmdToken, ...rest] = rawLine.trim().split(/\s+/);
    const cmd = (cmdToken ?? "").toLowerCase();
    const argStr = rest.join(" ").trim();

    switch (cmd) {
      case "/quit":
      case "/exit":
        await cleanupAndExit(0);
        return;
      case "/help":
        openOverlay(new HelpOverlay(theme, closeOverlay, state.voiceReady));
        return;
      case "/pair":
        await openPairQr();
        return;
      case "/switch":
      case "/chats":
        if (argStr) selectSession(argStr, argStr === "meta" ? "meta" : "push");
        else openSwitchPicker();
        return;
      case "/back":
        popSessionBack();
        return;
      case "/in":
        cutIntoSession(argStr || undefined);
        return;
      case "/next": {
        const list = treeOrderedSessions();
        if (list.length > 1) {
          const idx = list.findIndex((s) => s.id === state.activeSessionId);
          const next = list[(idx + 1 + list.length) % list.length]!;
          selectSession(next.id, next.id === "meta" ? "meta" : "push");
        }
        return;
      }
      case "/prev": {
        const list = treeOrderedSessions();
        if (list.length > 1) {
          const idx = list.findIndex((s) => s.id === state.activeSessionId);
          const prev = list[(idx - 1 + list.length) % list.length]!;
          selectSession(prev.id, prev.id === "meta" ? "meta" : "push");
        }
        return;
      }
      case "/model":
        if (argStr) {
          const needle = argStr.toLowerCase();
          const scoped = modelsForActiveSession();
          const hit =
            scoped.find((m) => `${m.provider}/${m.id}`.toLowerCase() === needle) ??
            scoped.find((m) => m.id.toLowerCase() === needle) ??
            scoped.find((m) => `${m.provider}/${m.id}`.toLowerCase().includes(needle));
          if (hit) {
            send({
              type: "model_set",
              provider: hit.provider,
              modelId: hit.id,
              sessionId: state.activeSessionId,
            });
          } else if (argStr.includes("/")) {
            const slash = argStr.indexOf("/");
            send({
              type: "model_set",
              provider: argStr.slice(0, slash),
              modelId: argStr.slice(slash + 1),
              sessionId: state.activeSessionId,
            });
          } else {
            send({
              type: "model_set",
              provider: activeSession()?.provider ?? "",
              modelId: argStr,
              sessionId: state.activeSessionId,
            });
          }
        } else {
          openModelPicker();
        }
        return;
      case "/agent":
        if (argStr === "agy" || argStr === "pi") {
          send({ type: "session_create", agentKind: argStr, useWorktree: false });
        } else {
          openAgentPicker();
        }
        return;
      case "/effort":
        if (["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(argStr)) {
          send({
            type: "model_set",
            provider: activeSession()?.provider ?? "",
            modelId: activeSession()?.modelId ?? "",
            thinkingLevel: argStr,
            sessionId: state.activeSessionId,
          });
        } else {
          addInfo("Usage: /effort <off|minimal|low|medium|high|xhigh|max>");
        }
        return;
      case "/mode":
        if (["plan", "accept-edits", "auto"].includes(argStr)) {
          send({
            type: "model_set",
            provider: activeSession()?.provider ?? "",
            modelId: activeSession()?.modelId ?? "",
            mode: argStr as ExecutionMode,
            sessionId: state.activeSessionId,
          });
        } else {
          addInfo("Usage: /mode <plan|accept-edits|auto>");
        }
        return;
      case "/repo":
      case "/repos":
        if (rest[0] === "remove" && rest[1]) {
          send({ type: "repo_remove", id: rest[1] });
        } else if (rest[0] === "alias" && rest[1]) {
          const targetRepo = rest[1];
          const rawAliases = rest.slice(2).join(",").trim();
          const aliases = rawAliases
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          send({ type: "repo_update", id: targetRepo, aliases });
        } else {
          openRepoPicker();
        }
        return;
      case "/open":
        if (argStr) send({ type: "repo_open", idOrPath: argStr });
        else openRepoPicker();
        return;
      case "/import":
        if (!rest[0]) {
          openImportRepoPrompt();
        } else {
          send({
            type: "repo_import",
            path: rest[0],
            ...(rest[1] ? { alias: rest[1] } : {}),
            activate: true,
          });
        }
        return;
      case "/worktree":
        if (rest[0] === "close") {
          send({
            type: "session_close",
            sessionId: state.activeSessionId,
            removeWorktree: true,
          });
        } else if (rest[0] === "new") {
          const name = rest[1] || undefined;
          send({
            type: "session_create",
            agentKind: state.defaultAgent,
            title: name,
            worktreeName: name,
            useWorktree: true,
          });
        } else {
          openAgentPicker();
        }
        return;
      case "/review":
      case "/diff":
        send({ type: "worktree_diff", sessionId: state.activeSessionId });
        return;
      case "/ship":
        if (rest[0] === "commit") {
          send({
            type: "worktree_ship",
            action: "commit",
            message: rest.slice(1).join(" ") || undefined,
          });
        } else if (rest[0] === "push") {
          send({ type: "worktree_ship", action: "push" });
        } else if (rest[0] === "pr") {
          send({
            type: "worktree_ship",
            action: "pr",
            title: rest.slice(1).join(" ") || undefined,
          });
        } else {
          openShipPicker();
        }
        return;
      case "/approvals":
        openApprovalsPicker();
        return;
      case "/new":
        send({ type: "session_reset", sessionId: state.activeSessionId });
        return;
      case "/hide":
      case "/dismiss": {
        const cur = activeSession();
        if (!cur || cur.id === "meta") {
          addInfo("Meta Coordinator stays pinned. Switch to a repo chat to dismiss it.");
          return;
        }
        if (!cur.id.startsWith("bot-")) {
          addInfo("Use /worktree close to archive a worktree session.");
          return;
        }
        send({ type: "session_close", sessionId: cur.id, removeWorktree: false });
        addInfo(`Dismissed @${cur.repoName ?? cur.title} back to Repos (history kept).`);
        return;
      }
      case "/tidy": {
        const quiet = state.sessions.filter(
          (s) =>
            s.id.startsWith("bot-") &&
            Boolean(s.lastMessageAt) &&
            s.id !== state.activeSessionId &&
            (s.unreadCount ?? 0) === 0 &&
            !s.diffSummary &&
            s.status === "idle",
        );
        if (quiet.length === 0) {
          addInfo("Already tidy — no quiet repo chats to dismiss.");
          return;
        }
        for (const s of quiet) {
          send({ type: "session_close", sessionId: s.id, removeWorktree: false });
        }
        addInfo(
          `Tidied ${quiet.length} quiet repo chat${quiet.length === 1 ? "" : "s"} back to Repos.`,
        );
        return;
      }
      case "/compact":
        send({ type: "session_compact", sessionId: state.activeSessionId });
        return;
      case "/voice":
        if (rest[0] === "target" && rest[1]) {
          send({ type: "voice_target_set", target: rest.slice(1).join(" ").trim() });
        } else if (argStr === "mute" || argStr === "off")
          send({ type: "voice_config", muted: true });
        else if (argStr === "unmute" || argStr === "on")
          send({ type: "voice_config", muted: false });
        else if (argStr === "auto" || argStr === "piper" || argStr === "kokoro") {
          send({ type: "voice_config", ttsProvider: argStr });
        } else {
          openVoicePicker();
        }
        return;
      case "/theme": {
        const nextName =
          argStr === "obsidian" || argStr === "porcelain"
            ? argStr
            : theme.name === "obsidian"
              ? "porcelain"
              : "obsidian";
        theme = UI_THEMES[nextName];
        editor.borderColor = theme.border;
        state.notice = `theme → ${nextName}`;
        updateChrome();
        tui.requestRender();
        return;
      }
      default:
        addError(`Unknown command: ${cmd}. Type /help for commands.`);
    }
  };

  editor.onSubmit = (rawText) => {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    editor.addToHistory(trimmed);
    editor.setText("");
    if (trimmed.startsWith("/")) {
      void handleSlashCommand(trimmed);
      return;
    }
    send({
      type: "chat",
      text: trimmed,
      source: "text",
      sessionId: state.activeSessionId,
    });
  };

  tui.addInputListener((data) => {
    if (matchesKey(data, "ctrl+c")) {
      const busy =
        state.agentState === "thinking" ||
        state.agentState === "working" ||
        state.agentState === "dispatching";
      if (busy) {
        send({ type: "abort", sessionId: state.activeSessionId });
        return { consume: true };
      }
      void cleanupAndExit(0);
      return { consume: true };
    }
    if (activeOverlay) return undefined;
    if (matchesKey(data, "ctrl+p")) {
      openModelPicker();
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+k") || matchesKey(data, "ctrl+l")) {
      openSwitchPicker();
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+b")) {
      popSessionBack();
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+g")) {
      cutIntoSession();
      return { consume: true };
    }
    if (matchesKey(data, "alt+down")) {
      const list = treeOrderedSessions();
      if (list.length > 1) {
        const idx = list.findIndex((s) => s.id === state.activeSessionId);
        const next = list[(idx + 1 + list.length) % list.length]!;
        selectSession(next.id, next.id === "meta" ? "meta" : "push");
      }
      return { consume: true };
    }
    if (matchesKey(data, "alt+up")) {
      const list = treeOrderedSessions();
      if (list.length > 1) {
        const idx = list.findIndex((s) => s.id === state.activeSessionId);
        const prev = list[(idx - 1 + list.length) % list.length]!;
        selectSession(prev.id, prev.id === "meta" ? "meta" : "push");
      }
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+q")) {
      void openPairQr();
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+t")) {
      openVoicePicker();
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+r")) {
      openRepoPicker();
      return { consume: true };
    }
    if (matchesKey(data, "escape")) {
      const busy =
        state.agentState === "thinking" ||
        state.agentState === "working" ||
        state.agentState === "dispatching";
      if (busy) {
        send({ type: "abort", sessionId: state.activeSessionId });
        return { consume: true };
      }
    }
    const pending = [...state.approvals.values()].filter((a) => a.status === "pending");
    if (pending.length > 0 && editor.getText() === "") {
      if (matchesKey(data, "ctrl+y")) {
        send({ type: "approval_decide", approvalId: pending[0]!.id, decision: "approved" });
        return { consume: true };
      }
      if (matchesKey(data, "ctrl+n")) {
        send({ type: "approval_decide", approvalId: pending[0]!.id, decision: "denied" });
        return { consume: true };
      }
    }
    return undefined;
  });

  opts.registerNotice?.((msg: string) => {
    state.notice = msg;
    updateChrome();
    tui.requestRender();
  });

  const applySnapshot = (snap: StateSnapshot): void => {
    state.agentState = snap.agentState;
    state.statusText = snap.statusText;
    if (snap.workspaceDir !== undefined) state.workspaceDir = snap.workspaceDir;
    if (snap.repos !== undefined) state.repos = [...snap.repos];
    if (snap.voiceReady !== undefined) state.voiceReady = snap.voiceReady;
    state.lastReturnedNote = snap.lastReturnedNote;
    if (snap.ttsMuted !== undefined) state.ttsMuted = snap.ttsMuted;
    if (snap.ttsProvider !== undefined) state.ttsProvider = snap.ttsProvider;
    if (snap.activeSessionId !== undefined) {
      state.activeSessionId = snap.activeSessionId;
      if (snap.activeSessionId === "meta") {
        sessionBackStack.length = 0;
        sessionBackStack.push("meta");
      } else if (sessionBackStack.at(-1) !== snap.activeSessionId) {
        const existingIdx = sessionBackStack.indexOf(snap.activeSessionId);
        if (existingIdx !== -1) sessionBackStack.splice(existingIdx, 1);
        sessionBackStack.push(snap.activeSessionId);
      }
    }
    if (snap.sessions !== undefined) state.sessions = [...snap.sessions];
    if (snap.models !== undefined) state.models = [...snap.models];
    if (snap.agents !== undefined) state.agents = [...snap.agents];
    if (snap.defaultAgent !== undefined) state.defaultAgent = snap.defaultAgent;
    if (snap.defaultModel !== undefined) state.defaultModel = snap.defaultModel;
    if (snap.defaultThinkingLevel !== undefined) {
      state.defaultThinkingLevel = snap.defaultThinkingLevel;
    }
    if (snap.defaultMode !== undefined) state.defaultMode = snap.defaultMode;
    state.approvals.clear();
    for (const a of snap.approvals) state.approvals.set(a.id, a);
    refreshAutocomplete();
    renderSnapshotTranscript(snap);
    updateChrome();
  };

  const connect = (): void => {
    if (closed) return;
    const socket = new WebSocket(opts.url);
    ws = socket;
    socket.on("open", () => {
      send({ type: "hello", token: opts.token, client: "cli" });
    });
    socket.on("message", (data) => {
      let ev: ServerProjectionEvent;
      try {
        ev = JSON.parse(data.toString("utf8")) as ServerProjectionEvent;
      } catch {
        return;
      }
      switch (ev.type) {
        case "hello_ok":
          state.connected = true;
          state.machine = ev.machine;
          state.voiceReady = ev.voiceReady;
          applySnapshot(ev.snapshot);
          break;
        case "hello_fail":
          state.connected = false;
          addError(`Auth failed: ${ev.error}`);
          break;
        case "state_snapshot":
          applySnapshot(ev.snapshot);
          break;
        case "agent_status":
          state.agentState = ev.state;
          state.statusText = ev.statusText;
          if ((ev.state === "idle" || ev.state === "error") && streamingMarkdown) {
            if (streamingBuffer.trim()) {
              transcript.addChild(new Spacer(1));
              clearStreaming(false);
            } else {
              clearStreaming(true);
            }
          }
          updateChrome();
          tui.requestRender();
          break;
        case "chat_delta": {
          if (ev.sessionId && ev.sessionId !== state.activeSessionId) break;
          if (!streamingMarkdown || streamingMsgId !== ev.id) {
            if (streamingMarkdown) {
              if (streamingBuffer.trim()) {
                transcript.addChild(new Spacer(1));
                clearStreaming(false);
              } else {
                clearStreaming(true);
              }
            }
            streamingMsgId = ev.id;
            streamingAgentId = ev.agentId ?? "assistant";
            streamingBuffer = ev.delta;
            streamingHeader = new Text(theme.secondary(`◆ ${streamingAgentId}`), 1, 0);
            streamingMarkdown = new Markdown(streamingBuffer, 1, 0, theme.markdown);
            transcript.addChild(streamingHeader);
            transcript.addChild(streamingMarkdown);
          } else {
            streamingBuffer += ev.delta;
            streamingMarkdown.setText(streamingBuffer);
          }
          tui.requestRender();
          break;
        }
        case "chat_final": {
          const entry = ev.entry;
          if (entry.sessionId && entry.sessionId !== state.activeSessionId) break;
          if (entry.role === "user") {
            addUserBubble(entry.text, entry.source);
          } else if (entry.role === "assistant") {
            if (
              streamingMarkdown &&
              (streamingMsgId === entry.id || !streamingMsgId || entry.agentId === streamingAgentId)
            ) {
              if (streamingHeader && entry.agentId) {
                streamingHeader.setText(theme.secondary(`◆ ${entry.agentId}`));
              }
              streamingMarkdown.setText(entry.text);
              transcript.addChild(new Spacer(1));
              clearStreaming(false);
            } else {
              clearStreaming(true);
              addAssistantBlock(entry.text, entry.agentId);
            }
          } else {
            addInfo(entry.text);
          }
          tui.requestRender();
          break;
        }
        case "approval_upsert":
          if (ev.approval.status === "pending") state.approvals.set(ev.approval.id, ev.approval);
          else state.approvals.delete(ev.approval.id);
          updateChrome();
          tui.requestRender();
          break;
        case "diff_result": {
          const files: DiffFileEntry[] = ev.files;
          openOverlay(
            new ReviewOverlay(
              ev.summary,
              files,
              theme,
              (filePath, comment) => {
                closeOverlay();
                send({
                  type: "worktree_feedback",
                  sessionId: ev.sessionId,
                  filePath,
                  comment,
                });
              },
              closeOverlay,
            ),
            "92%",
          );
          break;
        }
        case "ship_result": {
          const icon = ev.ok ? theme.emerald("●") : theme.danger("✕");
          const suffix = ev.url ? `  ${theme.cyan(ev.url)}` : "";
          transcript.addChild(new Text(`${icon} ship (${ev.action}): ${ev.output}${suffix}`, 1, 0));
          transcript.addChild(new Spacer(1));
          tui.requestRender();
          break;
        }
        case "notification":
          state.notice = `${ev.title}: ${ev.body}`;
          updateChrome();
          tui.requestRender();
          break;
        case "error":
          addError(`[${ev.code}] ${ev.message}`);
          break;
        default:
          break;
      }
    });
    socket.on("close", () => {
      state.connected = false;
      state.statusText = "reconnecting…";
      updateChrome();
      tui.requestRender();
      if (!closed) {
        setTimeout(connect, 1000).unref?.();
      }
    });
    socket.on("error", () => {
      state.connected = false;
      updateChrome();
      tui.requestRender();
    });
  };

  process.on("SIGINT", () => {
    void cleanupAndExit(0);
  });
  process.on("SIGTERM", () => {
    void cleanupAndExit(0);
  });

  refreshAutocomplete();
  updateChrome();
  tui.start();
  connect();
}
