/**
 * Pure linguistic + prosodic turn-taking helpers for @keel/voice-sidecar.
 * Zero native dependencies so it can be unit-tested deterministically.
 */

const NOISE_ARTIFACTS = new Set([
  "[blank_audio]",
  "[silence]",
  "(silence)",
  "[music]",
  "(music)",
  "[inaudible]",
  "(inaudible)",
  "[noise]",
  "(noise)",
  "[applause]",
  "[laughter]",
  "silence",
]);

const SHORT_REPLY_EXACT = new Set([
  "yes",
  "yeah",
  "yep",
  "yup",
  "no",
  "nope",
  "cancel",
  "stop",
  "approve",
  "approved",
  "deny",
  "denied",
  "okay",
  "ok",
  "sure",
  "thanks",
  "thank you",
  "go ahead",
  "do it",
  "never mind",
  "nevermind",
  "back to meta",
  "skip",
  "pause",
  "resume",
]);

const BACKCHANNEL_EXACT = new Set([
  "uh-huh",
  "uh huh",
  "mhm",
  "mm-hmm",
  "mm hmm",
  "mmhmm",
  "hmm",
  "hm",
  "yeah",
  "yep",
  "okay",
  "ok",
  "right",
  "got it",
  "sure",
  "i see",
  "aha",
  "oh",
]);

const TRAILING_INCOMPLETE_WORDS = new Set([
  // Prepositions / determiners / relatives
  "to",
  "for",
  "in",
  "on",
  "at",
  "of",
  "with",
  "from",
  "into",
  "onto",
  "about",
  "around",
  "through",
  "under",
  "over",
  "between",
  "against",
  "without",
  "by",
  "as",
  "like",
  "a",
  "an",
  "the",
  "this",
  "that",
  "these",
  "those",
  "my",
  "your",
  "our",
  "their",
  "its",
  "his",
  "her",
  "whose",
  "which",
  "what",
  "where",
  "when",
  "who",
  // Conjunctions / fillers
  "and",
  "or",
  "but",
  "so",
  "because",
  "since",
  "while",
  "if",
  "unless",
  "until",
  "though",
  "although",
  "then",
  "also",
  "plus",
  "um",
  "uh",
  "uhh",
  "erm",
  "hmm",
  "well",
  "actually",
  "basically",
  "literally",
  // Dangling auxiliaries / modals / transitive starters
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "am",
  "have",
  "has",
  "had",
  "do",
  "does",
  "did",
  "will",
  "would",
  "can",
  "could",
  "should",
  "shall",
  "may",
  "might",
  "must",
  "want",
  "need",
  "going",
  "trying",
  "gonna",
  "wanna",
  "gotta",
  "let",
  "make",
  "get",
  "give",
  "tell",
  "ask",
  "check",
  "open",
  "run",
  "fix",
  "find",
  "look",
  "use",
  "switch",
  "change",
  "update",
  "create",
  "add",
  "delete",
  "remove",
  "called",
  "named",
]);

const TRAILING_INCOMPLETE_BIGRAMS = new Set([
  "i need",
  "i want",
  "can you",
  "could you",
  "name is",
  "repo is",
  "project is",
]);

function normalizeWords(raw: string): string[] {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[.!?…,:;—–-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

export function isLikelyNoiseOrEmpty(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  if (NOISE_ARTIFACTS.has(lower)) return true;
  // Bracketed non-speech token like "[cough]" or "(sigh)"
  if (/^[\[(][a-z\s_-]+[\])]$/.test(lower)) return true;
  // Punctuation / symbols only
  if (!/[a-z0-9]/i.test(trimmed)) return true;
  return false;
}

export function isCompleteShortReply(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const normalized = trimmed
    .toLowerCase()
    .replace(/[.!?]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (SHORT_REPLY_EXACT.has(normalized)) return true;
  if (
    /^(?:project|repo)\s+(?:one|two|three|four|five|six|seven|eight|nine|\d+)$/.test(normalized)
  ) {
    return true;
  }
  return false;
}

export function isBackchannelOnly(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  // Preserve hyphen for "uh-huh" / "mm-hmm" check first.
  const withHyphen = trimmed
    .toLowerCase()
    .replace(/[.!?,:;]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (BACKCHANNEL_EXACT.has(withHyphen)) return true;
  const words = normalizeWords(trimmed);
  if (words.length === 0 || words.length > 2) return false;
  return BACKCHANNEL_EXACT.has(words.join(" "));
}

export function isLikelyIncompleteUtterance(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (isCompleteShortReply(trimmed)) return false;

  if (/[,:;—–-]\s*$/.test(trimmed) || /\.{2,}\s*$/.test(trimmed) || /…\s*$/.test(trimmed)) {
    return true;
  }

  const words = normalizeWords(trimmed);
  if (words.length === 0) return false;

  const last = words[words.length - 1]!;
  if (TRAILING_INCOMPLETE_WORDS.has(last)) {
    return true;
  }

  if (words.length >= 2) {
    const tail = `${words[words.length - 2]!} ${last}`;
    if (TRAILING_INCOMPLETE_BIGRAMS.has(tail)) {
      return true;
    }
  }

  return false;
}

export function mergeTranscriptSegments(committed: string, next: string): string {
  const left = committed.trim();
  const right = next.trim();
  if (!left) return right.replace(/\s+/g, " ");
  if (!right) return left.replace(/\s+/g, " ");

  let cleanedLeft = left;
  if (isLikelyIncompleteUtterance(left) && /\.$/.test(left) && !/\.{2,}$/.test(left)) {
    cleanedLeft = left.replace(/\.\s*$/, "").trim();
  }
  return `${cleanedLeft} ${right}`.replace(/\s+/g, " ").trim();
}

export function estimateSpokenPrefix(
  cleanText: string,
  elapsedMs: number,
  totalAudioMs: number,
): string {
  const text = cleanText.replace(/\s+/g, " ").trim();
  if (!text || elapsedMs <= 180) return "";

  const ratio =
    totalAudioMs > 0
      ? Math.min(1, Math.max(0, elapsedMs / totalAudioMs))
      : Math.min(1, Math.max(0, ((elapsedMs / 1000) * 15) / text.length));

  if (ratio >= 0.99) {
    return text.length > 240 ? `${text.slice(0, 239).trimEnd()}…` : text;
  }

  const targetLen = Math.min(text.length, Math.max(1, Math.round(text.length * ratio)));
  const maxLen = Math.min(targetLen, 240);
  let cut = text.slice(0, maxLen);

  // Snap to a word boundary when slicing inside the string.
  if (maxLen < text.length && text[maxLen] !== " ") {
    const lastSpace = cut.lastIndexOf(" ");
    if (lastSpace > 0) {
      cut = cut.slice(0, lastSpace);
    } else {
      // Single long opening word: include it up to 240 chars so we don't return empty.
      const nextSpace = text.indexOf(" ", maxLen);
      cut = nextSpace > 0 && nextSpace <= 240 ? text.slice(0, nextSpace) : cut;
    }
  }

  cut = cut.trimEnd();
  if (!cut) return "";
  return cut.length < text.length ? `${cut}…` : cut;
}

export function computeTurnWaitWindows(opts: {
  text: string;
  smartTurnProb: number | null;
  endOfTurnWindows: number;
  incompleteTurnWindows: number;
  shortReplyWindows: number;
}): number {
  if (
    isCompleteShortReply(opts.text) &&
    (opts.smartTurnProb === null || opts.smartTurnProb >= 0.35)
  ) {
    return opts.shortReplyWindows;
  }
  if (isLikelyIncompleteUtterance(opts.text)) {
    return opts.incompleteTurnWindows;
  }
  if (opts.smartTurnProb !== null) {
    if (opts.smartTurnProb < 0.45) {
      return opts.incompleteTurnWindows;
    }
    if (opts.smartTurnProb >= 0.75) {
      return Math.max(opts.shortReplyWindows, Math.round(opts.endOfTurnWindows * 0.85));
    }
  }
  return opts.endOfTurnWindows;
}
