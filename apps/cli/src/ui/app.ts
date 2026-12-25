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
  let lastAutocompleteCwd = "";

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
    const infoWidth = Math.max(24, cols - 10);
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

  const renderSnapshotTranscript = (snap: StateSnapshot, forceDivider = false): void => {
    const changedSession = lastSessionId !== "" && lastSessionId !== state.activeSessionId;
    const savedStream =
      !changedSession &&
      streamingMarkdown &&
      streamingMsgId &&
      !snap.chat.some((c) => c.id === streamingMsgId)
        ? { id: streamingMsgId, agentId: streamingAgentId, buf: streamingBuffer }
        : undefined;
    transcript.clear();
    clearStreaming(false);
    if (changedSession || forceDivider) {
      const s = activeSession();
      const label = s
        ? `${s.title} (${s.agentKind} · ${formatSessionModel(s)})`
        : state.activeSessionId;
      transcript.addChild(new Text(theme.border(`─── Reloaded → ${label} ───`), 1, 0));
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
    const leftParts = [
      sess ? `${sess.title} · ${sess.agentKind}` : state.defaultAgent,
      formatSessionModel(sess),
      sess?.thinkingLevel ?? state.defaultThinkingLevel,
      sess?.mode ?? state.defaultMode,
    ];
    const repoPart = repo
      ? `${repo.name}${repo.branch ? `:${repo.branch}` : ""}`
      : basename(state.workspaceDir);
    const voicePart = state.voiceReady ? (state.ttsMuted ? "voice:muted" : "voice:on") : "";
    const connPart = state.connected ? state.machine : "reconnecting…";
    const noticePart = state.notice ? ` · ${state.notice}` : "";
    const line = [leftParts.join(" · "), repoPart, voicePart, connPart]
      .filter(Boolean)
      .join("  │  ");
    statusBar.setText(
      theme.footerBar(truncateToWidth(` ${line}${noticePart}`, Math.max(40, cols))),
    );
  };

  const buildSlashCommands = (): SlashCommand[] => [
    {
      name: "pair",
      description: "Show scannable Android QR pairing code",
    },
    {
      name: "switch",
      description: "Reload chat UI onto another session / agent",
      argumentHint: "<session>",
      getArgumentCompletions: (prefix): AutocompleteItem[] =>
        state.sessions
          .filter((s) => `${s.id} ${s.title}`.toLowerCase().includes(prefix.toLowerCase()))
          .map((s) => ({
            value: s.id,
            label: s.title,
            description: `${s.agentKind} · ${s.modelId}`,
          })),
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

  const openSwitchPicker = (): void => {
    const items: SelectItem[] = [
      ...state.sessions.map((s) => ({
        value: s.id,
        label: `${s.id === state.activeSessionId ? "● " : "  "}${s.title}`,
        description: `${s.agentKind} · ${s.modelId}${s.worktreeBranch ? ` · ${s.worktreeBranch}` : ""}`,
      })),
      {
        value: "__new__",
        label: "+ New agent session…",
        description: "Launch agy/pi in active repo or worktree",
      },
    ];
    openOverlay(
      new PickerOverlay(
        "Switch Session / Agent",
        items,
        theme,
        (it) => {
          closeOverlay();
          if (it.value === "__new__") {
            openAgentPicker();
          } else {
            send({ type: "session_select", sessionId: it.value });
          }
        },
        closeOverlay,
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
        if (argStr) send({ type: "session_select", sessionId: argStr });
        else openSwitchPicker();
        return;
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
    if (snap.ttsMuted !== undefined) state.ttsMuted = snap.ttsMuted;
    if (snap.ttsProvider !== undefined) state.ttsProvider = snap.ttsProvider;
    if (snap.activeSessionId !== undefined) state.activeSessionId = snap.activeSessionId;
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
