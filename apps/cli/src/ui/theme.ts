/**
 * Obsidian Dark & Porcelain Light themes adapted for @earendil-works/pi-tui.
 */

import type { EditorTheme, MarkdownTheme, SelectListTheme } from "@earendil-works/pi-tui";

export interface KeelUiTheme {
  name: "obsidian" | "porcelain";
  isDark: boolean;
  primary: (s: string) => string;
  secondary: (s: string) => string;
  muted: (s: string) => string;
  text: (s: string) => string;
  bold: (s: string) => string;
  dim: (s: string) => string;
  emerald: (s: string) => string;
  amber: (s: string) => string;
  danger: (s: string) => string;
  cyan: (s: string) => string;
  border: (s: string) => string;
  userPrefix: (s: string) => string;
  footerBar: (s: string) => string;
  diffAdd: (s: string) => string;
  diffDel: (s: string) => string;
  diffHunk: (s: string) => string;
  selectList: SelectListTheme;
  editor: EditorTheme;
  markdown: MarkdownTheme;
}

const fg = (hex: string) => {
  const c = hex.replace("#", "");
  const r = Number.parseInt(c.slice(0, 2), 16);
  const g = Number.parseInt(c.slice(2, 4), 16);
  const b = Number.parseInt(c.slice(4, 6), 16);
  return (s: string) => `\x1b[38;2;${r};${g};${b}m${s}\x1b[39m`;
};

const bg = (hex: string) => {
  const c = hex.replace("#", "");
  const r = Number.parseInt(c.slice(0, 2), 16);
  const g = Number.parseInt(c.slice(2, 4), 16);
  const b = Number.parseInt(c.slice(4, 6), 16);
  return (s: string) => `\x1b[48;2;${r};${g};${b}m${s}\x1b[49m`;
};

const bold = (s: string) => `\x1b[1m${s}\x1b[22m`;
const italic = (s: string) => `\x1b[3m${s}\x1b[23m`;
const underline = (s: string) => `\x1b[4m${s}\x1b[24m`;
const strikethrough = (s: string) => `\x1b[9m${s}\x1b[29m`;
const dim = (s: string) => `\x1b[2m${s}\x1b[22m`;

function makeTheme(p: {
  name: "obsidian" | "porcelain";
  isDark: boolean;
  primary: string;
  secondary: string;
  muted: string;
  text: string;
  border: string;
  surfaceBg: string;
  selBg: string;
  selFg: string;
  emerald: string;
  amber: string;
  danger: string;
  cyan: string;
  diffAddBg: string;
  diffAddFg: string;
  diffDelBg: string;
  diffDelFg: string;
}): KeelUiTheme {
  const cPrimary = fg(p.primary);
  const cSecondary = fg(p.secondary);
  const cMuted = fg(p.muted);
  const cText = fg(p.text);
  const cBorder = fg(p.border);
  const cEmerald = fg(p.emerald);
  const cAmber = fg(p.amber);
  const cDanger = fg(p.danger);
  const cCyan = fg(p.cyan);
  const cSelBg = bg(p.selBg);
  const cSelFg = fg(p.selFg);
  const cFooterBg = bg(p.surfaceBg);
  const cDiffAddBg = bg(p.diffAddBg);
  const cDiffAddFg = fg(p.diffAddFg);
  const cDiffDelBg = bg(p.diffDelBg);
  const cDiffDelFg = fg(p.diffDelFg);

  const selectList: SelectListTheme = {
    selectedPrefix: (s) => cSelBg(cSelFg(bold(s))),
    selectedText: (s) => cSelBg(cSelFg(bold(s))),
    description: (s) => cMuted(s),
    scrollInfo: (s) => cMuted(s),
    noMatch: (s) => cMuted(s),
  };

  const editor: EditorTheme = {
    borderColor: cBorder,
    selectList,
  };

  const markdown: MarkdownTheme = {
    heading: (s) => bold(cPrimary(s)),
    link: (s) => underline(cCyan(s)),
    linkUrl: (s) => cMuted(s),
    code: (s) => cCyan(s),
    codeBlock: (s) => cText(s),
    codeBlockBorder: cBorder,
    quote: (s) => cSecondary(s),
    quoteBorder: cPrimary,
    hr: cBorder,
    listBullet: cPrimary,
    bold,
    italic,
    strikethrough,
    underline,
  };

  return {
    name: p.name,
    isDark: p.isDark,
    primary: cPrimary,
    secondary: cSecondary,
    muted: cMuted,
    text: cText,
    bold,
    dim,
    emerald: cEmerald,
    amber: cAmber,
    danger: cDanger,
    cyan: cCyan,
    border: cBorder,
    userPrefix: (s) => bold(cPrimary(s)),
    footerBar: (s) => cFooterBg(cSecondary(s)),
    diffAdd: (s) => cDiffAddBg(cDiffAddFg(s)),
    diffDel: (s) => cDiffDelBg(cDiffDelFg(s)),
    diffHunk: (s) => cCyan(s),
    selectList,
    editor,
    markdown,
  };
}

export const UI_THEMES: Record<"obsidian" | "porcelain", KeelUiTheme> = {
  obsidian: makeTheme({
    name: "obsidian",
    isDark: true,
    primary: "#90B8FF",
    secondary: "#A5B0C2",
    muted: "#717D91",
    text: "#E8EDF5",
    border: "#2B3444",
    surfaceBg: "#171C26",
    selBg: "#193D7A",
    selFg: "#DAE6FF",
    emerald: "#4ADE80",
    amber: "#F59E0B",
    danger: "#F87171",
    cyan: "#38BDF8",
    diffAddBg: "#122B1E",
    diffAddFg: "#86EFAC",
    diffDelBg: "#31161A",
    diffDelFg: "#FCA5A5",
  }),
  porcelain: makeTheme({
    name: "porcelain",
    isDark: false,
    primary: "#1F5BD6",
    secondary: "#4B5565",
    muted: "#64748B",
    text: "#111827",
    border: "#CFD7E6",
    surfaceBg: "#EAEFF7",
    selBg: "#D8E5FF",
    selFg: "#072768",
    emerald: "#15803D",
    amber: "#B45309",
    danger: "#B91C1C",
    cyan: "#0369A1",
    diffAddBg: "#DCFCE7",
    diffAddFg: "#14532D",
    diffDelBg: "#FEE2E2",
    diffDelFg: "#7F1D1D",
  }),
};
