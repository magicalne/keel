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

export class HelpOverlay implements Component, Focusable {
  focused = false;
  constructor(
    private readonly theme: KeelUiTheme,
    private readonly onClose: () => void,
  ) {}

  invalidate(): void {}

  render(width: number): string[] {
    const t = this.theme;
    const rows = [
      `${t.primary("/pair")}              Show scannable Android QR pairing code  ${t.muted("(Ctrl+Q)")}`,
      `${t.primary("/switch")}            Switch active chat session / reload agent  ${t.muted("(Ctrl+K)")}`,
      `${t.primary("/agent")}             Choose default agent or spawn repo/worktree session`,
      `${t.primary("/model")}             Pick model for active session  ${t.muted("(Ctrl+P)")}`,
      `${t.primary("/effort")}            Set reasoning effort (off/low/medium/high/xhigh)`,
      `${t.primary("/mode")}              Set execution mode (plan/accept-edits/auto)`,
      `${t.primary("/repo /open")}        Browse or switch git repositories`,
      `${t.primary("/import <path>")}     Import any git repository into registry`,
      `${t.primary("/worktree")}          Create or close isolated git worktree session`,
      `${t.primary("/review /diff")}      Inspect file-by-file diff and send feedback`,
      `${t.primary("/ship")}              Commit, push, or open PR from current session`,
      `${t.primary("/approvals")}         Review pending approval gates  ${t.muted("(Ctrl+Y / Ctrl+N)")}`,
      `${t.primary("/new /compact")}      Reset or compact active session history`,
      `${t.primary("/voice")}             Toggle mute or switch local TTS provider`,
      `${t.primary("/theme")}             Switch Obsidian Dark / Porcelain Light`,
      `${t.primary("/quit")}              Exit Keel ADE`,
    ];
    return frameLines(
      "Keel Commands & Shortcuts",
      rows,
      "Type / for live autocomplete  ·  @ for files  ·  Esc close",
      Math.max(52, Math.min(width, 84)),
      t,
    );
  }

  handleInput(data: string): void {
    if (matchesKey(data, "escape") || matchesKey(data, "enter") || data === "q" || data === "Q") {
      this.onClose();
    }
  }
}
