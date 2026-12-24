/**
 * Keel Precision × Material 3 Expressive ANSI TUI Renderer:
 *   - 5-tier 24-bit tonal surfaces (Obsidian Dark / Porcelain Light) with zero box-drawing soup
 *   - Wide terminals (>= 110 cols): 2-column split workspace
 *       Left (~58%): clean Talk | Board | Feed | Inspect
 *       Right (~42%): always-live Now Deck (Needs Decision -> Missions -> Event Feed)
 *   - Compact terminals (< 110 cols): connected pill tabs [1 Now] [2 Talk] [3 Feed] [4 Board]
 */

import { basename } from "node:path";
import type {
  AgentRunState,
  ApprovalRequest,
  BoardEntry,
  ChatEntry,
  FeedEvent,
  RepoRecord,
  TaskCardProjection,
  TaskRecord,
} from "@keel/protocol";
import type { CliTheme } from "./themes.ts";

export type ActivePanel = "now" | "talk" | "feed" | "board" | "inspect";

export interface TuiState {
  profileId: string;
  machine: string;
  connected: boolean;
  voiceReady: boolean;
  workspaceDir?: string;
  repos: RepoRecord[];
  agentState: AgentRunState;
  statusText: string;
  tasks: Map<string, TaskRecord>;
  board: BoardEntry[];
  feed: FeedEvent[];
  approvals: Map<string, ApprovalRequest>;
  chat: ChatEntry[];
  streamingText: Map<string, string>;
  inspected?: TaskCardProjection;
  panel: ActivePanel;
  input: string;
  notice?: string;
  spinnerTick: number;
  theme: CliTheme;
}

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
const ANSI_PATTERN = `${String.fromCharCode(27)}\\[[0-9;]*m`;

export function stripAnsi(s: string): string {
  return s.replace(new RegExp(ANSI_PATTERN, "g"), "");
}

export function visLen(s: string): number {
  return stripAnsi(s).length;
}

export function clip(s: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (s.length <= maxWidth) return s;
  if (maxWidth === 1) return "…";
  return `${s.slice(0, maxWidth - 1)}…`;
}

/** Truncate string to at most `maxWidth` visible cells without splitting ANSI SGR sequences. */
function clipAnsi(s: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  const total = visLen(s);
  if (total <= maxWidth) return s;
  const keep = Math.max(0, maxWidth - 1);
  const re = new RegExp(ANSI_PATTERN, "g");
  let out = "";
  let vis = 0;
  let lastIdx = 0;

  while (vis < keep) {
    const m = re.exec(s);
    const nextEsc = m ? m.index : s.length;
    const chunk = s.slice(lastIdx, nextEsc);
    const need = keep - vis;
    if (chunk.length >= need) {
      out += chunk.slice(0, need);
      vis += need;
      lastIdx = nextEsc;
      break;
    }
    out += chunk;
    vis += chunk.length;
    if (!m) break;
    out += m[0];
    lastIdx = m.index + m[0].length;
  }

  return `${out}…`;
}

/** Paint a full row edge-to-edge with `fillBg` and exact display width. */
function fillRow(content: string, width: number, fillBg: string, reset: string): string {
  const clipped = clipAnsi(content, width);
  const pad = Math.max(0, width - visLen(clipped));
  return `${fillBg}${clipped}${fillBg}${" ".repeat(pad)}${reset}`;
}

/** Ensure a row (already styled or plain) fills `width` cells on `t.bgCanvas`. */
function ensurePaneWidth(row: string, width: number, t: CliTheme): string {
  if (row === "") return fillRow("", width, t.bgCanvas, t.reset);
  if (visLen(row) === width) return row;
  return fillRow(row, width, t.bgCanvas, t.reset);
}

/** Borderless floating tonal card row: 1-cell canvas gutter on each side, `padX` inside card. */
function cardRow(inner: string, width: number, cardBg: string, t: CliTheme, padX = 1): string {
  const innerW = Math.max(1, width - 2 - padX * 2);
  const clipped = clipAnsi(inner, innerW);
  const pad = Math.max(0, innerW - visLen(clipped));
  const padStr = " ".repeat(padX);
  return `${t.bgCanvas} ${cardBg}${padStr}${clipped}${cardBg}${" ".repeat(pad)}${padStr}${t.bgCanvas} ${t.reset}`;
}

/** Render a colored pill tag and immediately restore surrounding background/foreground. */
function pill(
  text: string,
  pillBg: string,
  pillFg: string,
  restoreBg: string,
  restoreFg: string,
  t: CliTheme,
  bold = false,
): string {
  const weight = bold ? t.bold : "";
  return `${pillBg}${pillFg}${weight} ${text} ${t.reset}${restoreBg}${restoreFg}`;
}

function wrapPlain(text: string, width: number): string[] {
  const w = Math.max(10, width);
  const out: string[] = [];
  for (const para of text.split("\n")) {
    if (!para.trim()) {
      out.push("");
      continue;
    }
    let remaining = para;
    while (remaining.length > w) {
      let cut = remaining.lastIndexOf(" ", w);
      if (cut < Math.floor(w / 2)) cut = w;
      out.push(remaining.slice(0, cut));
      remaining = remaining.slice(cut).trimStart();
    }
    out.push(remaining);
  }
  return out;
}

function spinnerGlyph(tick: number): string {
  return SPINNER_FRAMES[Math.abs(tick) % SPINNER_FRAMES.length]!;
}

function taskStatusGlyph(status: TaskRecord["status"], tick: number, t: CliTheme): string {
  switch (status) {
    case "done":
      return `${t.fgEmerald}●${t.fgText}`;
    case "waiting_approval":
    case "waiting_signal":
      return `${t.fgAmber}▲${t.fgText}`;
    case "failed":
    case "cancelled":
      return `${t.fgDanger}✕${t.fgText}`;
    case "running":
      return `${t.fgPrimary}${spinnerGlyph(tick)}${t.fgText}`;
    default:
      return `${t.fgCyan}○${t.fgText}`;
  }
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

interface MissionGroup {
  root: TaskRecord;
  workers: TaskRecord[];
  hasPendingApproval: boolean;
  isDone: boolean;
}

function groupMissions(state: TuiState): MissionGroup[] {
  const all = [...state.tasks.values()];
  const pendingTaskIds = new Set(
    [...state.approvals.values()]
      .filter((a) => a.status === "pending" && a.taskId)
      .map((a) => a.taskId!),
  );
  const byRoot = new Map<string, TaskRecord[]>();
  for (const tk of all) {
    const list = byRoot.get(tk.rootTaskId) ?? [];
    list.push(tk);
    byRoot.set(tk.rootTaskId, list);
  }
  const groups: MissionGroup[] = [];
  for (const [rootId, items] of byRoot.entries()) {
    const root = items.find((i) => i.id === rootId) ?? items[0]!;
    const workers = items.filter((i) => i.id !== root.id).sort((a, b) => a.createdAt - b.createdAt);
    const hasPendingApproval = items.some(
      (i) => pendingTaskIds.has(i.id) || i.status === "waiting_approval",
    );
    const isDone = items.every(
      (i) => i.status === "done" || i.status === "failed" || i.status === "cancelled",
    );
    groups.push({ root, workers, hasPendingApproval, isDone });
  }
  return groups.sort((a, b) => {
    if (a.isDone !== b.isDone) return a.isDone ? 1 : -1;
    if (a.hasPendingApproval !== b.hasPendingApproval) return a.hasPendingApproval ? -1 : 1;
    return b.root.updatedAt - a.root.updatedAt;
  });
}

function workerCountLabel(count: number): string {
  return count === 1 ? "1 worker" : `${count} workers`;
}

function renderTalkLines(state: TuiState, width: number, t: CliTheme): string[] {
  const lines: string[] = [];
  const textW = Math.max(14, width - 8);
  const roots = [...state.tasks.values()].filter(
    (tk) => !tk.parentTaskId || !state.tasks.has(tk.parentTaskId),
  );
  const lastAssistantId = [...state.chat].reverse().find((c) => c.role === "assistant")?.id;

  if (state.chat.length === 0 && state.streamingText.size === 0) {
    lines.push("");
    lines.push(
      cardRow(
        `${pill("◆ Keel Talk", t.bgPrimaryContainer, t.fgOnPrimaryContainer, t.bgLow, t.fgText, t, true)}  ${t.fgSecondary}${state.machine}`,
        width,
        t.bgLow,
        t,
      ),
    );
    lines.push(
      cardRow(
        `${t.fgSecondary}Clean command lane. Approvals and worker trees live in Now.`,
        width,
        t.bgLow,
        t,
      ),
    );
    lines.push("");
  }

  for (const entry of state.chat) {
    if (entry.role === "user") {
      const wrapped = wrapPlain(entry.text, Math.max(14, width - 11));
      lines.push(
        fillRow(
          ` ${pill("You", t.bgPrimaryContainer, t.fgOnPrimaryContainer, t.bgCanvas, t.fgText, t, true)}  ${wrapped[0] ?? ""}`,
          width,
          t.bgCanvas,
          t.reset,
        ),
      );
      for (const w of wrapped.slice(1)) {
        lines.push(fillRow(`        ${t.fgText}${w}`, width, t.bgCanvas, t.reset));
      }
    } else if (entry.role === "assistant") {
      for (const w of wrapPlain(entry.text, textW)) {
        lines.push(fillRow(` ${t.fgPrimary}▎${t.fgText}  ${w}`, width, t.bgCanvas, t.reset));
      }
      const cited = entry.taskIds?.length
        ? entry.taskIds.map((id) => state.tasks.get(id)).filter((x): x is TaskRecord => Boolean(x))
        : entry.id === lastAssistantId
          ? roots
          : [];
      for (const mission of cited) {
        const wc = [...state.tasks.values()].filter(
          (tk) => tk.rootTaskId === mission.id && tk.id !== mission.id,
        ).length;
        const sub = wc > 0 ? workerCountLabel(wc) : mission.status.replaceAll("_", " ");
        const chipLabel = `↗ ${clip(mission.title, Math.max(10, width - 24))} · ${sub}`;
        lines.push(
          fillRow(
            ` ${t.fgPrimary}▎${t.fgText}  ${pill(chipLabel, t.bgSecondaryContainer, t.fgOnSecondaryContainer, t.bgCanvas, t.fgText, t)}`,
            width,
            t.bgCanvas,
            t.reset,
          ),
        );
      }
    } else {
      for (const w of wrapPlain(entry.text, textW)) {
        lines.push(fillRow(`   ${t.fgMuted}${w}`, width, t.bgCanvas, t.reset));
      }
    }
    lines.push("");
  }

  for (const [, streamText] of state.streamingText.entries()) {
    if (!streamText) continue;
    for (const w of wrapPlain(streamText, textW)) {
      lines.push(fillRow(` ${t.fgCyan}▎${t.fgText}  ${w}`, width, t.bgCanvas, t.reset));
    }
    lines.push(
      fillRow(
        ` ${t.fgCyan}▎${t.fgCyan}  ${spinnerGlyph(state.spinnerTick)} streaming…`,
        width,
        t.bgCanvas,
        t.reset,
      ),
    );
    lines.push("");
  }
  return lines;
}

function renderNowLines(state: TuiState, width: number, t: CliTheme): string[] {
  const lines: string[] = [];
  const pending = [...state.approvals.values()].filter((a) => a.status === "pending");
  const groups = groupMissions(state);
  const innerW = Math.max(10, width - 4);

  // 1. Needs Decision or All Clear Banner
  if (pending.length > 0) {
    lines.push(
      fillRow(
        ` ${t.fgSecondary}${t.bold}NEEDS DECISION${t.reset}${t.bgCanvas} ${pill(String(pending.length), t.bgAmberContainer, t.fgAmber, t.bgCanvas, t.fgText, t, true)}`,
        width,
        t.bgCanvas,
        t.reset,
      ),
    );
    for (const a of pending.slice(0, 2)) {
      const hdr = `▲ ${a.agentId ?? "meta"} · ${a.toolName}`;
      lines.push(
        cardRow(
          pill(hdr, t.bgAmberContainer, t.fgAmber, t.bgHigh, t.fgText, t, true),
          width,
          t.bgHigh,
          t,
        ),
      );
      for (const line of wrapPlain(a.actionSummary, innerW).slice(0, 2)) {
        lines.push(cardRow(`${t.bold}${t.fgText}${line}`, width, t.bgHigh, t));
      }
      if (a.payloadPreview) {
        const cmd = clip(`$ ${a.payloadPreview}`, Math.max(6, innerW - 2));
        const cmdPad = " ".repeat(Math.max(0, innerW - cmd.length - 1));
        lines.push(
          cardRow(`${t.bgLowest}${t.fgCyan} ${cmd}${cmdPad}${t.bgHigh}`, width, t.bgHigh, t),
        );
      }
      const actions = [
        pill("y Approve", t.bgPrimary, t.fgOnPrimary, t.bgHigh, t.fgText, t, true),
        pill("n Deny", t.bgDangerContainer, t.fgDanger, t.bgHigh, t.fgText, t, true),
        pill("i Inspect", t.bgHighest, t.fgText, t.bgHigh, t.fgText, t),
      ].join(" ");
      lines.push(cardRow(actions, width, t.bgHigh, t));
      lines.push("");
    }
  } else {
    const runningWorkers = groups
      .filter((g) => !g.isDone)
      .reduce((acc, g) => acc + Math.max(1, g.workers.length), 0);
    const sub =
      runningWorkers > 0
        ? `${workerCountLabel(runningWorkers)} running on ${state.machine}`
        : `Standing by on ${state.machine}`;
    const spin =
      runningWorkers > 0 ? `${t.fgPrimary}${spinnerGlyph(state.spinnerTick)}${t.fgSecondary}` : "";
    lines.push(
      cardRow(
        `${pill("✓", t.bgEmeraldContainer, t.fgEmerald, t.bgLow, t.fgText, t, true)} ${t.bold}${t.fgText}All clear${t.reset}${t.bgLow}${t.fgSecondary} · ${sub} ${spin}`,
        width,
        t.bgLow,
        t,
      ),
    );
    lines.push("");
  }

  // 2. Grouped Missions
  lines.push(
    fillRow(
      ` ${t.fgSecondary}${t.bold}MISSIONS${t.reset}${t.bgCanvas} ${pill(String(groups.length), t.bgPrimaryContainer, t.fgOnPrimaryContainer, t.bgCanvas, t.fgText, t, true)}`,
      width,
      t.bgCanvas,
      t.reset,
    ),
  );
  if (groups.length === 0) {
    lines.push(cardRow(`${t.fgMuted}No active missions.`, width, t.bgLow, t));
  } else {
    for (const g of groups) {
      const [statusBg, statusFg, statusLabel] = g.hasPendingApproval
        ? [t.bgAmberContainer, t.fgAmber, "1 blocked"]
        : g.isDone
          ? [t.bgEmeraldContainer, t.fgEmerald, "Done"]
          : [
              t.bgPrimaryContainer,
              t.fgOnPrimaryContainer,
              g.workers.length > 0
                ? workerCountLabel(g.workers.length)
                : g.root.status.replaceAll("_", " "),
            ];
      const badge = pill(statusLabel, statusBg, statusFg, t.bgSurface, t.fgText, t, true);
      const badgeW = visLen(badge);
      const title = clip(g.root.title, Math.max(8, innerW - badgeW - 3));
      const leftHead = `${taskStatusGlyph(g.root.status, state.spinnerTick, t)} ${t.bold}${t.fgText}${title}${t.reset}${t.bgSurface}`;
      const headGap = " ".repeat(Math.max(1, innerW - visLen(leftHead) - badgeW));
      lines.push(cardRow(`${leftHead}${headGap}${badge}`, width, t.bgSurface, t));

      for (const w of g.workers) {
        const isPi = w.adapterKind === "pi";
        const tag = w.adapterKind
          ? pill(
              w.adapterKind,
              isPi ? t.bgEmeraldContainer : t.bgPrimaryContainer,
              isPi ? t.fgEmerald : t.fgOnPrimaryContainer,
              t.bgLow,
              t.fgText,
              t,
              true,
            )
          : "";
        const workerTitle = clip(w.title, Math.max(6, innerW - visLen(tag) - 6));
        const row1 = ` ${taskStatusGlyph(w.status, state.spinnerTick, t)} ${tag} ${t.fgText}${workerTitle}`;
        const row1Pad = " ".repeat(Math.max(0, innerW - visLen(row1)));
        lines.push(cardRow(`${t.bgLow}${row1}${row1Pad}${t.bgSurface}`, width, t.bgSurface, t));
        const summary = clip(
          w.lod0Summary || w.status.replaceAll("_", " "),
          Math.max(6, innerW - 4),
        );
        const row2 = `   ${t.fgSecondary}${summary}`;
        const row2Pad = " ".repeat(Math.max(0, innerW - visLen(row2)));
        lines.push(cardRow(`${t.bgLow}${row2}${row2Pad}${t.bgSurface}`, width, t.bgSurface, t));
      }

      const latestBoard = [...state.board].reverse().find((b) => b.rootTaskId === g.root.id);
      if (latestBoard) {
        const digestText = clip(
          `${latestBoard.authorId}: ${latestBoard.text}`,
          Math.max(6, innerW - 4),
        );
        const digestLeft = ` ${t.fgSecondary}${digestText}`;
        const digestGap = " ".repeat(Math.max(1, innerW - visLen(digestLeft) - 2));
        lines.push(
          cardRow(
            `${t.bgHighest}${digestLeft}${digestGap}${t.fgMuted}› ${t.bgSurface}`,
            width,
            t.bgSurface,
            t,
          ),
        );
      }
      lines.push("");
    }
  }

  // 3. Compact Event Feed Digest
  lines.push(fillRow(` ${t.fgSecondary}${t.bold}EVENT FEED`, width, t.bgCanvas, t.reset));
  if (state.feed.length === 0) {
    lines.push(fillRow(`  ${t.fgMuted}No recent events.`, width, t.bgCanvas, t.reset));
  } else {
    for (const ev of state.feed.slice(0, 5)) {
      const srcColor =
        ev.category === "approval"
          ? t.fgAmber
          : ev.category === "collab"
            ? t.fgEmerald
            : ev.category === "webhook"
              ? t.fgPrimary
              : t.fgSecondary;
      const src = clip(ev.source, 11);
      const title = clip(ev.title, Math.max(8, width - 4 - src.length));
      lines.push(fillRow(`  ${srcColor}${src}${t.fgText} ${title}`, width, t.bgCanvas, t.reset));
    }
  }
  return lines;
}

function renderFeedLines(state: TuiState, width: number, t: CliTheme): string[] {
  const lines: string[] = [
    fillRow(
      ` ${t.fgSecondary}${t.bold}LIVE EVENT & WEBHOOK FEED${t.reset}${t.bgCanvas} ${pill(String(state.feed.length), t.bgPrimaryContainer, t.fgOnPrimaryContainer, t.bgCanvas, t.fgText, t, true)}`,
      width,
      t.bgCanvas,
      t.reset,
    ),
    "",
  ];
  if (state.feed.length === 0) {
    lines.push(cardRow(`${t.fgMuted}No events yet.`, width, t.bgLow, t));
    return lines;
  }
  const innerW = Math.max(10, width - 4);
  for (const ev of state.feed.slice(0, 24)) {
    const [chipBg, chipFg] =
      ev.category === "approval"
        ? [t.bgAmberContainer, t.fgAmber]
        : ev.category === "collab"
          ? [t.bgEmeraldContainer, t.fgEmerald]
          : ev.category === "webhook"
            ? [t.bgPrimaryContainer, t.fgOnPrimaryContainer]
            : [t.bgHighest, t.fgSecondary];
    const srcPill = pill(ev.source, chipBg, chipFg, t.bgSurface, t.fgText, t, true);
    const ts = formatTime(ev.ts);
    const gap = " ".repeat(Math.max(1, innerW - visLen(srcPill) - ts.length));
    lines.push(cardRow(`${srcPill}${gap}${t.fgMuted}${ts}`, width, t.bgSurface, t));
    lines.push(cardRow(`${t.bold}${t.fgText}${clip(ev.title, innerW)}`, width, t.bgSurface, t));
    if (ev.detail) {
      lines.push(cardRow(`${t.fgSecondary}${clip(ev.detail, innerW)}`, width, t.bgSurface, t));
    }
    lines.push("");
  }
  return lines;
}

function renderBoardLines(state: TuiState, width: number, t: CliTheme): string[] {
  const lines: string[] = [
    fillRow(
      ` ${t.fgSecondary}${t.bold}COLLABORATION BOARD${t.reset}${t.bgCanvas} ${pill(String(state.board.length), t.bgPrimaryContainer, t.fgOnPrimaryContainer, t.bgCanvas, t.fgText, t, true)}`,
      width,
      t.bgCanvas,
      t.reset,
    ),
    "",
  ];
  if (state.board.length === 0) {
    lines.push(cardRow(`${t.fgMuted}No board updates yet.`, width, t.bgLow, t));
    return lines;
  }
  const innerW = Math.max(10, width - 4);
  for (const b of state.board.slice(-24)) {
    const kindPill = pill(b.kind, t.bgHighest, t.fgSecondary, t.bgSurface, t.fgText, t);
    const mentions = b.mentions?.length
      ? ` ${t.fgAmber}${b.mentions.map((m) => `@${m}`).join(" ")}`
      : "";
    lines.push(
      cardRow(
        `${t.bold}${t.fgPrimary}${b.authorId}${t.reset}${t.bgSurface} ${kindPill}${mentions}`,
        width,
        t.bgSurface,
        t,
      ),
    );
    for (const w of wrapPlain(b.text, innerW)) {
      lines.push(cardRow(`${t.fgText}${w}`, width, t.bgSurface, t));
    }
    lines.push("");
  }
  return lines;
}

function renderInspectLines(state: TuiState, width: number, t: CliTheme): string[] {
  const proj = state.inspected;
  if (!proj) {
    return [
      "",
      cardRow(`${t.fgSecondary}Use /inspect <taskId> to open LOD 2 detail.`, width, t.bgLow, t),
    ];
  }
  const innerW = Math.max(10, width - 4);
  const statusPill =
    proj.task.status === "done"
      ? pill(proj.task.status, t.bgEmeraldContainer, t.fgEmerald, t.bgSurface, t.fgText, t, true)
      : proj.task.status === "waiting_approval" || proj.task.status === "waiting_signal"
        ? pill(proj.task.status, t.bgAmberContainer, t.fgAmber, t.bgSurface, t.fgText, t, true)
        : pill(
            proj.task.status,
            t.bgPrimaryContainer,
            t.fgOnPrimaryContainer,
            t.bgSurface,
            t.fgText,
            t,
            true,
          );
  const lines: string[] = [
    fillRow(` ${t.fgSecondary}${t.bold}TASK INSPECT · LOD 2`, width, t.bgCanvas, t.reset),
    cardRow(
      `${t.bold}${t.fgPrimary}${proj.task.id}${t.reset}${t.bgSurface} ${t.bold}${t.fgText}${clip(proj.task.title, Math.max(8, innerW - proj.task.id.length - visLen(statusPill) - 2))} ${statusPill}`,
      width,
      t.bgSurface,
      t,
    ),
    cardRow(
      `${t.fgSecondary}${proj.task.adapterKind ?? "-"} · ${proj.task.workspaceRef ?? "-"}`,
      width,
      t.bgSurface,
      t,
    ),
  ];
  if (proj.diffSummary) {
    lines.push(
      cardRow(
        `${t.fgEmerald}●${t.fgText} ${clip(proj.diffSummary, Math.max(8, innerW - 2))}`,
        width,
        t.bgSurface,
        t,
      ),
    );
  }
  lines.push("");

  if (proj.diffPatch) {
    for (const raw of proj.diffPatch.split("\n").slice(0, 22)) {
      const [lineBg, lineFg, weight] =
        raw.startsWith("+") && !raw.startsWith("+++")
          ? [t.bgDiffAdd, t.fgDiffAdd, ""]
          : raw.startsWith("-") && !raw.startsWith("---")
            ? [t.bgDiffDel, t.fgDiffDel, ""]
            : raw.startsWith("@@")
              ? [t.bgPrimaryContainer, t.fgPrimary, t.bold]
              : [t.bgLowest, t.fgSecondary, ""];
      const text = clip(raw.length === 0 ? " " : raw, innerW);
      lines.push(cardRow(`${weight}${lineFg}${text}`, width, lineBg, t));
    }
  } else {
    lines.push(cardRow(`${t.fgMuted}No diff recorded yet.`, width, t.bgLowest, t));
  }
  return lines;
}

export function renderFrame(state: TuiState, cols: number, rows: number): string {
  const width = Math.max(40, cols);
  const height = Math.max(14, rows);
  const t = state.theme;
  const pending = [...state.approvals.values()].filter((a) => a.status === "pending");
  const isWide = width >= 110;

  // 1. Borderless Tonal Header (t.bgLow, 1 row)
  const brand = pill(
    "◆ Keel",
    t.bgPrimaryContainer,
    t.fgOnPrimaryContainer,
    t.bgLow,
    t.fgText,
    t,
    true,
  );
  const activeRepo = state.repos.find((r) => r.active);
  const contextLabel = activeRepo
    ? `⎇ ${activeRepo.name}${isWide && activeRepo.branch ? ` · ${activeRepo.branch}` : ""}`
    : state.workspaceDir
      ? `◫ ${basename(state.workspaceDir)}`
      : state.profileId;
  const contextPill = pill(
    clip(contextLabel, isWide ? 28 : 16),
    t.bgHigh,
    activeRepo ? t.fgCyan : t.fgSecondary,
    t.bgLow,
    t.fgText,
    t,
  );
  let headerLeft = ` ${brand} ${contextPill}`;
  if (isWide) {
    const viewDefs: Array<{ id: ActivePanel; label: string }> = [
      { id: "talk", label: "Talk" },
      { id: "board", label: "Board" },
      { id: "feed", label: "Feed" },
      ...(state.inspected ? [{ id: "inspect" as const, label: "Inspect" }] : []),
    ];
    const activeLeft = state.panel === "now" ? "talk" : state.panel;
    const pills = viewDefs
      .map((v) =>
        pill(
          v.label,
          activeLeft === v.id ? t.bgSecondaryContainer : t.bgHigh,
          activeLeft === v.id ? t.fgOnSecondaryContainer : t.fgSecondary,
          t.bgLow,
          t.fgText,
          t,
          activeLeft === v.id,
        ),
      )
      .join(" ");
    headerLeft += `   ${pills}`;
  }
  const connText = state.connected ? `● ${state.machine}` : "○ reconnecting…";
  const connFg = state.connected ? t.fgEmerald : t.fgAmber;
  const connPill = pill(connText, t.bgHigh, connFg, t.bgLow, t.fgText, t);
  const decisionPill =
    pending.length > 0
      ? ` ${pill(`▲ ${pending.length} decision`, t.bgAmberContainer, t.fgAmber, t.bgLow, t.fgText, t, true)}`
      : "";
  const voicePill =
    isWide && state.voiceReady
      ? `${pill("◈ voice", t.bgEmeraldContainer, t.fgEmerald, t.bgLow, t.fgText, t)} `
      : "";
  const headerRight = `${voicePill}${connPill}${decisionPill} `;
  const headGap = " ".repeat(Math.max(1, width - visLen(headerLeft) - visLen(headerRight)));
  const headerLine = fillRow(`${headerLeft}${headGap}${headerRight}`, width, t.bgLow, t.reset);

  // 2. Compact Connected Pill Tab Bar
  let tabLine: string | null = null;
  if (!isWide) {
    const tabs: Array<{ id: ActivePanel; key: string; label: string }> = [
      { id: "now", key: "1", label: "Now" },
      { id: "talk", key: "2", label: "Talk" },
      { id: "feed", key: "3", label: "Feed" },
      { id: "board", key: "4", label: "Board" },
    ];
    const activeTab = state.panel === "inspect" ? "now" : state.panel;
    const strip = tabs
      .map((tab) =>
        pill(
          `${tab.key} ${tab.label}`,
          activeTab === tab.id ? t.bgPrimary : t.bgHigh,
          activeTab === tab.id ? t.fgOnPrimary : t.fgSecondary,
          t.bgCanvas,
          t.fgText,
          t,
          activeTab === tab.id,
        ),
      )
      .join(" ");
    tabLine = fillRow(` ${strip}`, width, t.bgCanvas, t.reset);
  }

  // 3. Compact-mode Tonal Approval Strip (only when not on Now tab, since Now shows DecisionCard)
  const approvalStrip: string[] = [];
  if (!isWide && state.panel !== "now" && pending.length > 0) {
    const a = pending[0]!;
    approvalStrip.push(
      cardRow(
        `${pill(`▲ ${a.agentId ?? "meta"} · ${a.toolName}`, t.bgAmberContainer, t.fgAmber, t.bgHigh, t.fgText, t, true)} ${t.bold}${t.fgText}${clip(a.actionSummary, Math.max(8, width - 30))}`,
        width,
        t.bgHigh,
        t,
      ),
    );
    approvalStrip.push(
      cardRow(
        `${pill("y Approve", t.bgPrimary, t.fgOnPrimary, t.bgHigh, t.fgText, t, true)} ${pill("n Deny", t.bgDangerContainer, t.fgDanger, t.bgHigh, t.fgText, t, true)} ${pill("i Inspect", t.bgHighest, t.fgText, t.bgHigh, t.fgText, t)}`,
        width,
        t.bgHigh,
        t,
      ),
    );
    approvalStrip.push(fillRow("", width, t.bgCanvas, t.reset));
  }

  // 4. Optional notice toast & floating-feel tonal command bar
  const noticeLine = state.notice
    ? fillRow(
        ` ${t.fgPrimary}◆ ${t.fgSecondary}${clip(state.notice, width - 4)}`,
        width,
        t.bgLow,
        t.reset,
      )
    : null;

  const promptPill = pill(
    "keel ›",
    t.bgPrimaryContainer,
    t.fgOnPrimaryContainer,
    t.bgHigh,
    t.fgText,
    t,
    true,
  );
  const themePill = pill(t.name, t.bgHighest, t.fgSecondary, t.bgHigh, t.fgText, t);
  const hint = isWide ? "^T panel  /open  /pair  /quit" : "^T tab  /theme";
  const rightBar = `${t.fgMuted}${hint} ${themePill} `;
  const maxIn = Math.max(6, width - visLen(promptPill) - visLen(rightBar) - 5);
  const shownIn =
    state.input.length > maxIn ? state.input.slice(state.input.length - maxIn) : state.input;
  const leftBar = ` ${promptPill} ${t.fgText}${shownIn}${t.fgPrimary}▌`;
  const barGap = " ".repeat(Math.max(1, width - visLen(leftBar) - visLen(rightBar)));
  const composerLine = fillRow(`${leftBar}${barGap}${rightBar}`, width, t.bgHigh, t.reset);

  // Body height (header + optional tab + spacer + approvalStrip + optional notice + composer)
  const topSpacer = fillRow("", width, t.bgCanvas, t.reset);
  const fixed = 1 + (tabLine ? 1 : 0) + 1 + approvalStrip.length + (noticeLine ? 1 : 0) + 1;
  const bodyH = Math.max(4, height - fixed);

  let bodyRows: string[];
  if (isWide) {
    const leftW = Math.floor(width * 0.58);
    const rightW = width - leftW - 3;
    const leftLines =
      state.panel === "board"
        ? renderBoardLines(state, leftW, t)
        : state.panel === "feed"
          ? renderFeedLines(state, leftW, t)
          : state.panel === "inspect"
            ? renderInspectLines(state, leftW, t)
            : renderTalkLines(state, leftW, t);
    const rightLines = renderNowLines(state, rightW, t);

    const leftSlice =
      leftLines.length > bodyH
        ? leftLines.slice(leftLines.length - bodyH)
        : [...leftLines, ...Array<string>(bodyH - leftLines.length).fill("")];
    const rightSlice = [
      ...rightLines.slice(0, bodyH),
      ...Array<string>(Math.max(0, bodyH - rightLines.length)).fill(""),
    ];

    bodyRows = Array.from({ length: bodyH }, (_, i) => {
      const l = ensurePaneWidth(leftSlice[i] ?? "", leftW, t);
      const r = ensurePaneWidth(rightSlice[i] ?? "", rightW, t);
      return `${l}${t.bgCanvas} ${t.fgDivider}│${t.bgCanvas} ${r}`;
    });
  } else {
    const singleLines =
      state.panel === "talk"
        ? renderTalkLines(state, width, t)
        : state.panel === "feed"
          ? renderFeedLines(state, width, t)
          : state.panel === "board"
            ? renderBoardLines(state, width, t)
            : state.panel === "inspect"
              ? renderInspectLines(state, width, t)
              : renderNowLines(state, width, t);
    const sliced =
      singleLines.length > bodyH
        ? singleLines.slice(singleLines.length - bodyH)
        : [...singleLines, ...Array<string>(bodyH - singleLines.length).fill("")];
    bodyRows = sliced.map((line) => ensurePaneWidth(line, width, t));
  }

  const all = [
    headerLine,
    ...(tabLine ? [tabLine] : []),
    topSpacer,
    ...bodyRows,
    ...approvalStrip,
    ...(noticeLine ? [noticeLine] : []),
    composerLine,
  ];
  return `\x1b[H\x1b[2J${all.join("\r\n")}`;
}
