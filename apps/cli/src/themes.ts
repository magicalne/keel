export interface CliTheme {
  name: string;
  isDark: boolean;
  // 5-tier tonal surface ladder (24-bit ANSI background escapes)
  bgCanvas: string;
  bgLowest: string;
  bgLow: string;
  bgSurface: string;
  bgHigh: string;
  bgHighest: string;
  // Brand & container pairs
  bgPrimary: string;
  fgOnPrimary: string;
  bgPrimaryContainer: string;
  fgOnPrimaryContainer: string;
  bgSecondaryContainer: string;
  fgOnSecondaryContainer: string;
  // Fixed semantic pairs (preserved across themes)
  bgAmberContainer: string;
  fgAmber: string;
  fgOnAmber: string;
  bgEmeraldContainer: string;
  fgEmerald: string;
  fgOnEmerald: string;
  bgDangerContainer: string;
  fgDanger: string;
  fgOnDanger: string;
  fgCyan: string;
  // Unified diff pairs
  bgDiffAdd: string;
  fgDiffAdd: string;
  bgDiffDel: string;
  fgDiffDel: string;
  // Text & chrome
  fgText: string;
  fgSecondary: string;
  fgMuted: string;
  fgPrimary: string;
  fgDivider: string;
  bold: string;
  reset: string;
}

const parseRgb = (hex: string): [number, number, number] => {
  const clean = hex.replace("#", "");
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
};

const fg = (hex: string): string => {
  const [r, g, b] = parseRgb(hex);
  return `\x1b[38;2;${r};${g};${b}m`;
};

const bg = (hex: string): string => {
  const [r, g, b] = parseRgb(hex);
  return `\x1b[48;2;${r};${g};${b}m`;
};

export const CLI_THEMES: Record<string, CliTheme> = {
  obsidian: {
    name: "obsidian",
    isDark: true,
    bgCanvas: bg("#0D1016"),
    bgLowest: bg("#090C11"),
    bgLow: bg("#12161E"),
    bgSurface: bg("#171C26"),
    bgHigh: bg("#1F2633"),
    bgHighest: bg("#283141"),
    bgPrimary: bg("#90B8FF"),
    fgOnPrimary: fg("#062961"),
    bgPrimaryContainer: bg("#193D7A"),
    fgOnPrimaryContainer: fg("#DAE6FF"),
    bgSecondaryContainer: bg("#133B4E"),
    fgOnSecondaryContainer: fg("#C9EEFF"),
    bgAmberContainer: bg("#3B2806"),
    fgAmber: fg("#F59E0B"),
    fgOnAmber: fg("#FFDEA8"),
    bgEmeraldContainer: bg("#103421"),
    fgEmerald: fg("#4ADE80"),
    fgOnEmerald: fg("#B7F7CC"),
    bgDangerContainer: bg("#43181A"),
    fgDanger: fg("#F87171"),
    fgOnDanger: fg("#FFDAD6"),
    fgCyan: fg("#38BDF8"),
    bgDiffAdd: bg("#122B1E"),
    fgDiffAdd: fg("#86EFAC"),
    bgDiffDel: bg("#31161A"),
    fgDiffDel: fg("#FCA5A5"),
    fgText: fg("#E8EDF5"),
    fgSecondary: fg("#A5B0C2"),
    fgMuted: fg("#717D91"),
    fgPrimary: fg("#90B8FF"),
    fgDivider: fg("#2B3444"),
    bold: "\x1b[1m",
    reset: "\x1b[0m",
  },
  porcelain: {
    name: "porcelain",
    isDark: false,
    bgCanvas: bg("#F7F9FC"),
    bgLowest: bg("#FFFFFF"),
    bgLow: bg("#F1F4FA"),
    bgSurface: bg("#EAEFF7"),
    bgHigh: bg("#E2E8F2"),
    bgHighest: bg("#D8E0EE"),
    bgPrimary: bg("#1F5BD6"),
    fgOnPrimary: fg("#FFFFFF"),
    bgPrimaryContainer: bg("#D8E5FF"),
    fgOnPrimaryContainer: fg("#072768"),
    bgSecondaryContainer: bg("#D4EEFF"),
    fgOnSecondaryContainer: fg("#002C44"),
    bgAmberContainer: bg("#FFE7C2"),
    fgAmber: fg("#B45309"),
    fgOnAmber: fg("#3E1E00"),
    bgEmeraldContainer: bg("#D9F7E4"),
    fgEmerald: fg("#15803D"),
    fgOnEmerald: fg("#05381A"),
    bgDangerContainer: bg("#FFDFDC"),
    fgDanger: fg("#B91C1C"),
    fgOnDanger: fg("#410002"),
    fgCyan: fg("#0369A1"),
    bgDiffAdd: bg("#DCFCE7"),
    fgDiffAdd: fg("#14532D"),
    bgDiffDel: bg("#FEE2E2"),
    fgDiffDel: fg("#7F1D1D"),
    fgText: fg("#111827"),
    fgSecondary: fg("#4B5565"),
    fgMuted: fg("#64748B"),
    fgPrimary: fg("#1F5BD6"),
    fgDivider: fg("#CFD7E6"),
    bold: "\x1b[1m",
    reset: "\x1b[0m",
  },
};

export const THEME_ORDER = ["obsidian", "porcelain"] as const;
