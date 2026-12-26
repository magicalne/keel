/**
 * Centered modal overlays for Keel's pi-style CLI:
 *   - QrPairOverlay (scannable terminal QR code for Android pairing)
 *   - PickerOverlay (fuzzy searchable SelectList for /model, /switch, /agent, /repo, /ship, /voice, /approvals)
 *   - ReviewOverlay (file-by-file diff viewer with inline review feedback)
 *   - HelpOverlay (concise command & shortcut reference)
 */

import {
  type Component,
  type Focusable,
  Input,
  type SelectItem,
  SelectList,
  fuzzyFilter,
  matchesKey,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import type { DiffFileEntry, PairInfo } from "@keel/protocol";
import type { PathCompletionEntry } from "@keel/workspace-worktree";
import type { KeelUiTheme } from "./theme.ts";

function frameLines(
  title: string,
  body: readonly string[],
  footer: string,
  width: number,
  theme: KeelUiTheme,
): string[] {
  const innerW = Math.max(16, width - 4);
  const pad = (line: string) => {
    const clipped = truncateToWidth(line, innerW, "…");
    const gap = Math.max(0, innerW - visibleWidth(clipped));
    return `${theme.border("│")} ${clipped}${" ".repeat(gap)} ${theme.border("│")}`;
  };
  const topTitle = ` ${title} `;
  const topBar = Math.max(0, width - 2 - visibleWidth(topTitle));
  const out: string[] = [
    `${theme.border("╭")}${theme.bold(theme.primary(topTitle))}${theme.border("─".repeat(topBar))}${theme.border("╮")}`,
  ];
  for (const line of body) out.push(pad(line));
  out.push(theme.border(`├${"─".repeat(Math.max(0, width - 2))}┤`));
  out.push(pad(theme.muted(footer)));
  out.push(theme.border(`╰${"─".repeat(Math.max(0, width - 2))}╯`));
  return out;
}

export class QrPairOverlay implements Component, Focusable {
  focused = false;
  constructor(
    private readonly pair: PairInfo,
    private readonly qrLines: string[],
    private readonly theme: KeelUiTheme,
    private readonly onClose: () => void,
    private readonly onRegenerate?: () => void,
  ) {}

  invalidate(): void {}

  render(width: number): string[] {
    const url =
      this.pair.urls[0] ?? `http://${this.pair.host}:${this.pair.port}/?pair=${this.pair.token}`;
    const body = [
      ...this.qrLines,
      "",
      `${this.theme.secondary("Machine:")} ${this.theme.text(this.pair.machine)}   ${this.theme.secondary("Fingerprint:")} ${this.theme.cyan(this.pair.fingerprint)}`,
      `${this.theme.secondary("URL:")} ${this.theme.muted(url)}`,
    ];
    return frameLines(
      "Pair Android Companion",
      body,
      `Scan with Keel Android app  ·  Esc close${this.onRegenerate ? "  ·  r refresh" : ""}`,
      Math.max(46, Math.min(width, 76)),
      this.theme,
    );
  }

  handleInput(data: string): void {
    if (matchesKey(data, "escape") || matchesKey(data, "enter") || data === "q" || data === "Q") {
      this.onClose();
    } else if ((data === "r" || data === "R") && this.onRegenerate) {
      this.onRegenerate();
    }
  }
}

export class PickerOverlay implements Component, Focusable {
  private _focused = false;
  private readonly input = new Input({ prompt: "› ", placeholder: "Type to filter…" });
  private list: SelectList;
  private readonly allItems: SelectItem[];
  private readonly maxVisible: number;

  get focused(): boolean {
    return this._focused;
  }
  set focused(val: boolean) {
    this._focused = val;
    this.input.focused = val;
  }

  constructor(
    private readonly title: string,
    items: SelectItem[],
    private readonly theme: KeelUiTheme,
    private readonly onSelect: (item: SelectItem) => void,
    private readonly onCancel: () => void,
    private readonly footerHint = "Up/Down move  ·  Enter select  ·  Esc cancel",
    maxVisible = 12,
  ) {
    this.allItems = items;
    this.maxVisible = maxVisible;
    this.list = this.buildList(items);
  }

  private buildList(items: SelectItem[]): SelectList {
    const list = new SelectList(items, this.maxVisible, this.theme.selectList);
    list.onSelect = (item) => this.onSelect(item);
    list.onCancel = () => this.onCancel();
    return list;
  }

  private applyFilter(): void {
    const q = this.input.getValue().trim();
    const filtered = q
      ? fuzzyFilter(this.allItems, q, (it) => `${it.label} ${it.description ?? ""} ${it.value}`)
      : this.allItems;
    this.list = this.buildList(filtered);
  }

  invalidate(): void {
    this.input.invalidate();
    this.list.invalidate();
  }

  render(width: number): string[] {
    const boxW = Math.max(40, Math.min(width, 82));
    const innerW = Math.max(20, boxW - 4);
    const inputLines = this.input.render(innerW);
    const listLines = this.list.render(innerW);
    const body = [...inputLines, this.theme.border("─".repeat(innerW)), ...listLines];
    return frameLines(this.title, body, this.footerHint, boxW, this.theme);
  }

  handleInput(data: string): void {
    if (matchesKey(data, "escape")) {
      this.onCancel();
      return;
    }
    if (
      matchesKey(data, "up") ||
      matchesKey(data, "down") ||
      matchesKey(data, "enter") ||
      matchesKey(data, "return")
    ) {
      this.list.handleInput(data);
      return;
    }
    this.input.handleInput(data);
    this.applyFilter();
  }
}

export interface PickerTab {
  id: string;
  label: string;
  items: SelectItem[];
}

export class TabbedPickerOverlay implements Component, Focusable {
  private _focused = false;
  private tabIdx = 0;
  private readonly input = new Input({ prompt: "› ", placeholder: "Search all repos & chats…" });
  private list: SelectList;
  private readonly maxVisible: number;

  get focused(): boolean {
    return this._focused;
  }
  set focused(val: boolean) {
    this._focused = val;
    this.input.focused = val;
  }

  constructor(
    private readonly title: string,
    private readonly tabs: PickerTab[],
    private readonly allSearchItems: SelectItem[],
    private readonly theme: KeelUiTheme,
    private readonly onSelect: (item: SelectItem) => void,
    private readonly onCancel: () => void,
    private readonly onHotkey?: (key: "wt" | "dismiss", item: SelectItem) => void,
    private readonly footerHint = "Tab view · ↑/↓ move · Enter open · Ctrl+W new wt · Ctrl+X dismiss · Esc close",
    maxVisible = 10,
  ) {
    const termRows = process.stdout.rows ?? 24;
    this.maxVisible = Math.max(5, Math.min(maxVisible, termRows - 10));
    this.list = this.buildList(this.currentItems());
  }

  private currentItems(): SelectItem[] {
    const q = this.input.getValue().trim();
    if (q) {
      return fuzzyFilter(
        this.allSearchItems,
        q,
        (it) => `${it.label} ${it.description ?? ""} ${it.value}`,
      );
    }
    return this.tabs[this.tabIdx]?.items ?? [];
  }

  private buildList(items: SelectItem[]): SelectList {
    const list = new SelectList(items, this.maxVisible, this.theme.selectList);
    list.onSelect = (item) => this.onSelect(item);
    list.onCancel = () => this.onCancel();
    return list;
  }

  private rebuildList(): void {
    this.list = this.buildList(this.currentItems());
  }

  invalidate(): void {
    this.input.invalidate();
    this.list.invalidate();
  }

  render(width: number): string[] {
    const boxW = Math.max(46, Math.min(width - 2, 84));
    const innerW = Math.max(20, boxW - 4);
    const searching = this.input.getValue().trim().length > 0;
    const tabRow = this.tabs
      .map((t, i) => {
        if (!searching && i === this.tabIdx) {
          return this.theme.bold(this.theme.primary(`[${t.label}]`));
        }
        return this.theme.muted(` ${t.label} `);
      })
      .join("   ");
    const tabBar = searching ? `${tabRow}   ${this.theme.cyan("(searching all)")}` : tabRow;
    const inputLines = this.input.render(innerW);
    const listLines = this.list.render(innerW);
    const body = [
      tabBar,
      this.theme.border("─".repeat(innerW)),
      ...inputLines,
      this.theme.border("─".repeat(innerW)),
      ...listLines,
    ];
    return frameLines(this.title, body, this.footerHint, boxW, this.theme);
  }

  handleInput(data: string): void {
    if (matchesKey(data, "escape")) {
      this.onCancel();
      return;
    }
    if (matchesKey(data, "tab")) {
      if (this.tabs.length > 1) {
        this.tabIdx = (this.tabIdx + 1) % this.tabs.length;
        this.rebuildList();
      }
      return;
    }
    if (matchesKey(data, "ctrl+w") && this.onHotkey) {
      const sel = this.list.getSelectedItem();
      if (sel) this.onHotkey("wt", sel);
      return;
    }
    if (matchesKey(data, "ctrl+x") && this.onHotkey) {
      const sel = this.list.getSelectedItem();
      if (sel) this.onHotkey("dismiss", sel);
      return;
    }
    if (
      matchesKey(data, "up") ||
      matchesKey(data, "down") ||
      matchesKey(data, "enter") ||
      matchesKey(data, "return")
    ) {
      this.list.handleInput(data);
      return;
    }
    this.input.handleInput(data);
    this.rebuildList();
  }
}

export class TextPromptOverlay implements Component, Focusable {
  private _focused = false;
  private readonly input: Input;

  get focused(): boolean {
    return this._focused;
  }
  set focused(val: boolean) {
    this._focused = val;
    this.input.focused = val;
  }

  constructor(
    private readonly title: string,
    private readonly promptLabel: string,
    placeholder: string,
    private readonly theme: KeelUiTheme,
    private readonly onSubmit: (value: string) => void,
    private readonly onCancel: () => void,
    initialValue = "",
  ) {
    this.input = new Input({ prompt: "› ", placeholder });
    if (initialValue) this.input.setValue(initialValue);
  }

  invalidate(): void {
    this.input.invalidate();
  }

  render(width: number): string[] {
    const boxW = Math.max(40, Math.min(width, 78));
    const innerW = Math.max(20, boxW - 4);
    const body = [this.theme.secondary(this.promptLabel), "", ...this.input.render(innerW)];
    return frameLines(this.title, body, "Enter submit  ·  Esc cancel", boxW, this.theme);
  }

  handleInput(data: string): void {
    if (matchesKey(data, "escape")) {
      this.onCancel();
      return;
    }
    if (matchesKey(data, "enter") || matchesKey(data, "return")) {
      this.onSubmit(this.input.getValue().trim());
      return;
    }
    this.input.handleInput(data);
  }
}

export class ReviewOverlay implements Component, Focusable {
  private _focused = false;
  private fileIdx = 0;
  private scroll = 0;
  private feedbackMode = false;
  private readonly feedbackInput = new Input({
    prompt: "Feedback › ",
    placeholder: "Tell the agent what to change…",
  });

  get focused(): boolean {
    return this._focused;
  }
  set focused(val: boolean) {
    this._focused = val;
    this.feedbackInput.focused = val && this.feedbackMode;
  }

  constructor(
    private readonly summary: string,
    private readonly files: DiffFileEntry[],
    private readonly theme: KeelUiTheme,
    private readonly onFeedback: (filePath: string | undefined, comment: string) => void,
    private readonly onClose: () => void,
  ) {}

  invalidate(): void {
    this.feedbackInput.invalidate();
  }

  private styleDiffLine(line: string): string {
    if (line.startsWith("+") && !line.startsWith("+++")) return this.theme.diffAdd(line);
    if (line.startsWith("-") && !line.startsWith("---")) return this.theme.diffDel(line);
    if (line.startsWith("@@") || line.startsWith("diff ")) return this.theme.diffHunk(line);
    return this.theme.text(line);
  }

  render(width: number): string[] {
    const boxW = Math.max(50, Math.min(width, 108));
    const innerW = Math.max(30, boxW - 4);
    const body: string[] = [];

    if (this.files.length === 0) {
      body.push(this.theme.emerald(`● ${this.summary}`));
      return frameLines("Review Changes", body, "Esc close", boxW, this.theme);
    }

    const active = this.files[this.fileIdx] ?? this.files[0]!;
    const headerFiles = this.files
      .map((f, i) => {
        const label = `${i + 1}:${f.path} (+${f.added}/-${f.removed})`;
        return i === this.fileIdx
          ? this.theme.bold(this.theme.primary(`[${label}]`))
          : this.theme.muted(label);
      })
      .join("  ");
    body.push(this.theme.secondary(this.summary));
    body.push(headerFiles);
    body.push(this.theme.border("─".repeat(innerW)));

    const rawLines = (active.patch || "(no diff preview)").split("\n");
    const pageH = 14;
    const maxScroll = Math.max(0, rawLines.length - pageH);
    if (this.scroll > maxScroll) this.scroll = maxScroll;
    for (const line of rawLines.slice(this.scroll, this.scroll + pageH)) {
      body.push(this.styleDiffLine(line));
    }

    if (this.feedbackMode) {
      body.push(this.theme.border("─".repeat(innerW)));
      body.push(...this.feedbackInput.render(innerW));
    }

    const footer = this.feedbackMode
      ? "Enter send feedback to agent  ·  Esc cancel feedback"
      : "Tab/Left/Right file  ·  Up/Down scroll  ·  f feedback  ·  Esc close";
    return frameLines(`Review · ${active.path}`, body, footer, boxW, this.theme);
  }

  handleInput(data: string): void {
    if (this.feedbackMode) {
      if (matchesKey(data, "escape")) {
        this.feedbackMode = false;
        this.feedbackInput.focused = false;
        return;
      }
      if (matchesKey(data, "enter") || matchesKey(data, "return")) {
        const comment = this.feedbackInput.getValue().trim();
        const filePath = this.files[this.fileIdx]?.path;
        this.feedbackMode = false;
        this.feedbackInput.focused = false;
        this.feedbackInput.setValue("");
        if (comment) this.onFeedback(filePath, comment);
        return;
      }
      this.feedbackInput.handleInput(data);
      return;
    }

    if (matchesKey(data, "escape") || data === "q" || data === "Q") {
      this.onClose();
    } else if (matchesKey(data, "tab") || matchesKey(data, "right")) {
      if (this.files.length > 0) {
        this.fileIdx = (this.fileIdx + 1) % this.files.length;
        this.scroll = 0;
      }
    } else if (matchesKey(data, "left")) {
      if (this.files.length > 0) {
        this.fileIdx = (this.fileIdx - 1 + this.files.length) % this.files.length;
        this.scroll = 0;
      }
    } else if (matchesKey(data, "down") || data === "j") {
      this.scroll += 2;
    } else if (matchesKey(data, "up") || data === "k") {
      this.scroll = Math.max(0, this.scroll - 2);
    } else if (data === "f" || data === "F") {
      this.feedbackMode = true;
      this.feedbackInput.focused = true;
    }
  }
}

export class PathPromptOverlay implements Component, Focusable {
  private _focused = false;
  private readonly input: Input;
  private list: SelectList;
  private entries: PathCompletionEntry[] = [];

  get focused(): boolean {
    return this._focused;
  }
  set focused(val: boolean) {
    this._focused = val;
    this.input.focused = val;
  }

  constructor(
    private readonly title: string,
    private readonly promptLabel: string,
    initialValue: string,
    private readonly completePaths: (prefix: string) => PathCompletionEntry[],
    private readonly theme: KeelUiTheme,
    private readonly onSubmit: (path: string) => void,
    private readonly onCancel: () => void,
  ) {
    this.input = new Input({ prompt: "› ", placeholder: "~/Workspace/my-repo" });
    if (initialValue) this.input.setValue(initialValue);
    this.list = this.buildList([]);
    this.refreshCompletions();
  }

  private buildList(items: SelectItem[]): SelectList {
    const list = new SelectList(items, 8, this.theme.selectList);
    list.onCancel = () => this.onCancel();
    return list;
  }

  private refreshCompletions(): void {
    this.entries = this.completePaths(this.input.getValue());
    const items: SelectItem[] = this.entries.map((e) => ({
      value: e.displayPath,
      label: e.isGit ? `${e.name}/ [git]` : `${e.name}/`,
      description: e.displayPath,
    }));
    this.list = this.buildList(items);
  }

  invalidate(): void {
    this.input.invalidate();
    this.list.invalidate();
  }

  render(width: number): string[] {
    const boxW = Math.max(46, Math.min(width, 84));
    const innerW = Math.max(24, boxW - 4);
    const body = [
      this.theme.secondary(this.promptLabel),
      ...this.input.render(innerW),
      this.theme.border("─".repeat(innerW)),
      ...(this.entries.length > 0
        ? this.list.render(innerW)
        : [this.theme.muted("  (no matching directories)")]),
    ];
    return frameLines(
      this.title,
      body,
      "↑/↓ move  ·  Tab complete/open dir  ·  Enter import repo  ·  Esc cancel",
      boxW,
      this.theme,
    );
  }

  handleInput(data: string): void {
    if (matchesKey(data, "escape")) {
      this.onCancel();
      return;
    }
    if (matchesKey(data, "up") || matchesKey(data, "down")) {
      this.list.handleInput(data);
      return;
    }
    if (matchesKey(data, "tab")) {
      const selectedVal = this.list.getSelectedItem()?.value;
      const entry = this.entries.find((e) => e.displayPath === selectedVal);
      if (entry) {
        const next = entry.isGit ? entry.displayPath : `${entry.displayPath}/`;
        this.input.setValue(next);
        this.refreshCompletions();
      }
      return;
    }
    if (matchesKey(data, "enter") || matchesKey(data, "return")) {
      const typed = this.input.getValue().trim();
      const selectedVal = this.list.getSelectedItem()?.value;
      const sel = this.entries.find((e) => e.displayPath === selectedVal);
      const exactEntry = this.entries.find(
        (e) =>
          e.displayPath === typed ||
          `${e.displayPath}/` === typed ||
          e.path === typed ||
          `${e.path}/` === typed,
      );
      if (exactEntry?.isGit) {
        this.onSubmit(typed);
        return;
      }
      if (sel?.isGit && (!typed || typed.endsWith("/") || !exactEntry)) {
        this.onSubmit(sel.displayPath);
        return;
      }
      if (sel && !sel.isGit && typed !== sel.displayPath && typed !== `${sel.displayPath}/`) {
        this.input.setValue(`${sel.displayPath}/`);
        this.refreshCompletions();
        return;
      }
      this.onSubmit(typed);
      return;
    }
    this.input.handleInput(data);
    this.refreshCompletions();
  }
}

export class HelpOverlay implements Component, Focusable {
  focused = false;
  private scroll = 0;
  private readonly pageHeight = 16;

  constructor(
    private readonly theme: KeelUiTheme,
    private readonly onClose: () => void,
    private readonly voiceReady = false,
  ) {}

  invalidate(): void {}

  private buildRows(): string[] {
    const t = this.theme;
    const voiceState = this.voiceReady
      ? t.emerald("sidecar ready")
      : t.muted("standby / --no-voice");
    return [
      t.bold(t.secondary("KEYBOARD SHORTCUTS")),
      `  ${t.cyan("Ctrl+T")}            Voice Mode & local TTS settings  ${t.muted("(/voice)")}`,
      `  ${t.cyan("Ctrl+P")}            Switch model for active session  ${t.muted("(/model)")}`,
      `  ${t.cyan("Ctrl+K / Ctrl+L")}   Active | Repos switcher (Tab view, Ctrl+W wt, Ctrl+X dismiss)`,
      `  ${t.cyan("Ctrl+G")}            Cut into latest repo/worktree chat  ${t.muted("(/in)")}`,
      `  ${t.cyan("Ctrl+B")}            Pop back to previous chat / Meta  ${t.muted("(/back)")}`,
      `  ${t.cyan("Alt+↑ / Alt+↓")}     Cycle chats & worktrees in tree  ${t.muted("(/prev /next)")}`,
      `  ${t.cyan("Ctrl+R")}            Open or import git repository  ${t.muted("(/repo)")}`,
      `  ${t.cyan("Ctrl+Q")}            Show Android pairing QR code  ${t.muted("(/pair)")}`,
      `  ${t.cyan("Ctrl+Y / Ctrl+N")}   Quick approve / deny pending tool gate`,
      `  ${t.cyan("Tab")}               Autocomplete slash commands, args, and repo paths`,
      `  ${t.cyan("Esc / Ctrl+C")}      Close overlay, abort reply, or exit`,
      "",
      `${t.bold(t.secondary("VOICE MODE"))}  ${t.muted("(")}${voiceState}${t.muted(")")}`,
      `  ${t.text("• Local PC voice sidecar (Silero VAD + Parakeet STT + Piper/Kokoro TTS)")}`,
      `    ${t.muted("starts automatically unless launched with --no-voice.")}`,
      `  ${t.text("• Spoken replies:")} press ${t.cyan("Ctrl+T")} or run ${t.primary("/voice on|off|piper|kokoro")}.`,
      `  ${t.text("• Hands-Free Mic:")} pair Android via ${t.cyan("Ctrl+Q")} and tap the Mic button (VAD/PTT).`,
      `  ${t.text("• Voice target:")} tap numbered pills or say ${t.primary('"Switch to project 2"')} / ${t.primary('"Back to Meta"')}.`,
      `  ${t.text("• Missing models:")} run ${t.primary("keel setup-voice")} (check with ${t.primary("--check")}).`,
      "",
      t.bold(t.secondary("REPO BOTS (@MENTIONS)")),
      `  ${t.primary("@repo <msg>")}        Route directly to that repo's persistent agent session`,
      `  ${t.primary("@meta <msg>")}        Route back to Meta Coordinator (multi-repo / general)`,
      `  ${t.primary("/repo alias <r> <a>")}  Save phonetic aliases (comma-separated) for voice`,
      "",
      t.bold(t.secondary("SLASH COMMANDS")),
      `  ${t.primary("/pair")}              Show scannable Android QR pairing code`,
      `  ${t.primary("/switch /chats")}    Open Active | Repos switcher (type to search all)`,
      `  ${t.primary("/hide /dismiss")}    Dismiss idle repo chat back to Repos`,
      `  ${t.primary("/tidy")}             Dismiss all quiet idle repo chats`,
      `  ${t.primary("/in [target]")}      Cut into a repo #main or worktree chat`,
      `  ${t.primary("/back")}             Pop back to previous chat or Meta`,
      `  ${t.primary("/agent")}             Choose default agent or spawn repo/worktree session`,
      `  ${t.primary("/model")}             Pick model for active session`,
      `  ${t.primary("/effort")}            off | minimal | low | medium | high | xhigh | max`,
      `  ${t.primary("/mode")}              plan | accept-edits | auto`,
      `  ${t.primary("/repo /open")}        Browse, switch, import, or alias git repositories`,
      `  ${t.primary("/import <path>")}     Import git repo (live Tab path autocomplete)`,
      `  ${t.primary("/worktree")}          Create or close isolated git worktree session`,
      `  ${t.primary("/review /diff")}      Inspect file-by-file diff and send feedback`,
      `  ${t.primary("/ship")}              Commit, push, or open PR from current session`,
      `  ${t.primary("/approvals")}         Review pending approval gates`,
      `  ${t.primary("/new /compact")}      Reset or compact active session history`,
      `  ${t.primary("/voice")}             [on|off|mute|unmute|auto|piper|kokoro]`,
      `  ${t.primary("/theme")}             Switch Obsidian Dark / Porcelain Light`,
      `  ${t.primary("/quit")}              Exit Keel ADE`,
    ];
  }

  render(width: number): string[] {
    const t = this.theme;
    const rows = this.buildRows();
    const maxScroll = Math.max(0, rows.length - this.pageHeight);
    if (this.scroll > maxScroll) this.scroll = maxScroll;
    const visible = rows.slice(this.scroll, this.scroll + this.pageHeight);
    const scrollHint =
      maxScroll > 0
        ? `  ·  ${this.scroll + 1}-${Math.min(rows.length, this.scroll + this.pageHeight)}/${rows.length}`
        : "";
    return frameLines(
      "Keel Shortcuts, Voice & Commands",
      visible,
      `↑/↓ scroll  ·  / autocomplete  ·  @ repos & files  ·  Esc close${scrollHint}`,
      Math.max(54, Math.min(width, 86)),
      t,
    );
  }

  handleInput(data: string): void {
    if (matchesKey(data, "escape") || matchesKey(data, "enter") || data === "q" || data === "Q") {
      this.onClose();
    } else if (matchesKey(data, "down") || data === "j") {
      this.scroll += 2;
    } else if (matchesKey(data, "up") || data === "k") {
      this.scroll = Math.max(0, this.scroll - 2);
    }
  }
}
