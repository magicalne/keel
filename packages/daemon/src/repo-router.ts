/**
 * Hybrid repository mention & voice target router for Keel ADE.
 *
 * Pure module (imports only @keel/protocol types):
 *   - Text mode: deterministic leading `@repo` -> direct persistent repo bot;
 *     mid-sentence / multi-repo `@repo` -> Meta with pre-resolved target metadata.
 *   - Voice mode: deterministic numbered slot switching ("project 2" / "back to Meta"),
 *     sticky target routing, closed-set LLM classifier hook, conservative phonetic
 *     fallback, and confidence-gated spoken clarification.
 */

import type { RepoRecord } from "@keel/protocol";

const NUMBER_WORDS: Record<string, string> = {
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
};

const ORDINAL_WORDS: Record<string, number> = {
  first: 1,
  one: 1,
  "1st": 1,
  second: 2,
  two: 2,
  "2nd": 2,
  third: 3,
  three: 3,
  "3rd": 3,
  fourth: 4,
  four: 4,
  "4th": 4,
  fifth: 5,
  five: 5,
  "5th": 5,
};

const STOPWORD_PREFIXES = new Set([
  "a",
  "an",
  "the",
  "this",
  "that",
  "these",
  "those",
  "my",
  "our",
  "your",
  "all",
  "some",
  "any",
  "new",
  "old",
  "me",
  "it",
  "here",
  "there",
  "now",
  "current",
  "active",
  "default",
  "project",
  "repo",
  "repository",
  "bot",
  "meta",
  "voice",
  "task",
  "file",
  "line",
  "code",
  "test",
  "tests",
]);

const LEADING_CUE_STOPWORDS = new Set([
  "and",
  "or",
  "to",
  "on",
  "in",
  "for",
  "with",
  "check",
  "run",
  "fix",
  "update",
  "add",
  "ad",
  "sync",
  "review",
  "open",
  "show",
  "list",
  "build",
  "test",
  "deploy",
  "push",
  "commit",
  "merge",
  "diff",
  "status",
  "create",
  "delete",
  "remove",
  "make",
  "find",
  "tell",
  "ask",
  "look",
  "debug",
  "refactor",
  "please",
]);

export function sortReposForVoiceSlots(repos: readonly RepoRecord[]): RepoRecord[] {
  return [...repos].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
}

export function phoneticKey(raw: string): string {
  let s = raw.toLowerCase();
  s = s.replace(/\b(one|two|three|four|five|six|seven|eight|nine)\b/g, (w) => NUMBER_WORDS[w] ?? w);
  s = s.replace(/[^a-z0-9]+/g, "");
  if (!s) return "";
  s = s
    .replace(/ph/g, "f")
    .replace(/ck/g, "k")
    .replace(/qu/g, "kw")
    .replace(/ie/g, "ee")
    .replace(/z/g, "s")
    .replace(/c(?=[eiy])/g, "s")
    .replace(/c/g, "k")
    .replace(/x/g, "ks");
  s = s.replace(/(.)\1+/g, "$1");
  return s[0]! + s.slice(1).replace(/[aeiouy]/g, "");
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const curr = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j]!;
  }
  return prev[b.length]!;
}

function normCompact(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\b(one|two|three|four|five|six|seven|eight|nine)\b/g, (w) => NUMBER_WORDS[w] ?? w)
    .replace(/[^a-z0-9]+/g, "");
}

function normTokens(raw: string): string[] {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

export function scoreRepoMatch(query: string, repo: RepoRecord): number {
  const qRaw = query.trim().toLowerCase();
  if (!qRaw) return 0;
  const qCompact = normCompact(qRaw);
  const qPhonetic = phoneticKey(qRaw);
  const qTokens = normTokens(qRaw);

  const candidates = [repo.name, repo.id, ...(repo.aliases ?? [])].filter(Boolean);
  let best = 0;

  for (const cand of candidates) {
    const cRaw = cand.toLowerCase();
    if (qRaw === cRaw) return 1.0;

    const cCompact = normCompact(cRaw);
    if (!cCompact) continue;
    if (qCompact === cCompact && qCompact.length >= 2) {
      best = Math.max(best, 0.96);
      continue;
    }

    const cPhonetic = phoneticKey(cRaw);
    if (qCompact.length >= 3 && qPhonetic && cPhonetic && qPhonetic === cPhonetic) {
      best = Math.max(best, 0.88);
      continue;
    }

    const cTokens = normTokens(cRaw);
    if (qTokens.length > 0 && cTokens.length > 0) {
      const exactOverlap = qTokens.filter((qt) =>
        cTokens.some(
          (ct) =>
            ct === qt || (qt.length >= 3 && ct.length >= 3 && phoneticKey(qt) === phoneticKey(ct)),
        ),
      ).length;
      if (exactOverlap > 0) {
        const ratio = exactOverlap / Math.max(qTokens.length, cTokens.length);
        // Full multi-word token match scores high; single-token partial match stays moderate.
        const tokenScore =
          exactOverlap === cTokens.length && exactOverlap === qTokens.length
            ? 0.95
            : 0.45 + ratio * 0.4;
        best = Math.max(best, tokenScore);
      }
    }

    if (qCompact.length >= 3 && cCompact.length >= 3) {
      const dist = levenshtein(qCompact, cCompact);
      const maxLen = Math.max(qCompact.length, cCompact.length);
      const sim = 1 - dist / maxLen;
      if (sim >= 0.72) {
        best = Math.max(best, sim * 0.9);
      }
    }
  }

  return Number(best.toFixed(4));
}

export type TextMentionRoute =
  | { kind: "none" }
  | { kind: "direct_meta"; strippedText: string }
  | { kind: "direct_repo"; repo: RepoRecord; strippedText: string }
  | { kind: "meta_with_targets"; repos: RepoRecord[]; text: string };

function findExactRepoByToken(token: string, repos: readonly RepoRecord[]): RepoRecord | undefined {
  const lower = token.toLowerCase();
  return repos.find(
    (r) =>
      r.id === token ||
      r.name.toLowerCase() === lower ||
      (r.aliases?.some((a) => a.toLowerCase() === lower) ?? false),
  );
}

export function parseTextRepoMentions(
  text: string,
  repos: readonly RepoRecord[],
): TextMentionRoute {
  const trimmed = text.trim();
  if (!trimmed || !trimmed.includes("@")) return { kind: "none" };

  const re = /(?:^|\s)@([a-zA-Z0-9._-]+)(?=$|\s|[,.:;!?])/g;
  const matchedRepos: RepoRecord[] = [];
  const seenRepoIds = new Set<string>();
  let hasMeta = false;
  let firstMatchTokenStart = -1;
  let firstMatchEnd = -1;
  let matchCount = 0;

  for (const m of trimmed.matchAll(re)) {
    const rawToken = m[1];
    if (!rawToken || rawToken.includes("/")) continue;
    const lower = rawToken.toLowerCase();
    const whole = m[0] ?? "";
    const tokenOffset = whole.indexOf("@");
    const absStart = (m.index ?? 0) + Math.max(0, tokenOffset);
    const absEnd = (m.index ?? 0) + whole.length;

    if (lower === "meta") {
      hasMeta = true;
      matchCount += 1;
      if (firstMatchTokenStart === -1) {
        firstMatchTokenStart = absStart;
        firstMatchEnd = absEnd;
      }
      continue;
    }

    const repo = findExactRepoByToken(rawToken, repos);
    if (!repo) continue;
    matchCount += 1;
    if (firstMatchTokenStart === -1) {
      firstMatchTokenStart = absStart;
      firstMatchEnd = absEnd;
    }
    if (!seenRepoIds.has(repo.id)) {
      seenRepoIds.add(repo.id);
      matchedRepos.push(repo);
    }
  }

  if (matchCount === 0) return { kind: "none" };

  const strippedAfterFirst = trimmed
    .slice(firstMatchEnd)
    .replace(/^[,.:;\s]+/, "")
    .trim();

  if (firstMatchTokenStart === 0 && hasMeta && matchedRepos.length === 0) {
    return { kind: "direct_meta", strippedText: strippedAfterFirst };
  }

  if (firstMatchTokenStart === 0 && !hasMeta && matchedRepos.length === 1) {
    return {
      kind: "direct_repo",
      repo: matchedRepos[0]!,
      strippedText: strippedAfterFirst,
    };
  }

  if (matchedRepos.length >= 1) {
    return { kind: "meta_with_targets", repos: matchedRepos, text: trimmed };
  }

  return { kind: "meta_with_targets", repos: [], text: trimmed };
}

export function formatResolvedTargetsContext(
  repos: readonly RepoRecord[],
  getSessionId: (repo: RepoRecord) => string,
): string {
  if (repos.length === 0) return "";
  const lines = repos.map((r) =>
    JSON.stringify({
      repoId: r.id,
      name: r.name,
      path: r.path,
      ...(r.branch ? { branch: r.branch } : {}),
      sessionId: getSessionId(r),
    }),
  );
  return `[Resolved Repo Targets]\n${lines.join("\n")}`;
}

export interface VoiceClassifierDecision {
  action: "meta" | "direct_repo" | "multi_repo" | "clarify";
  repoIds: string[];
  confidence: number;
  cleanedCommand: string;
  clarifyQuestion?: string;
}

export type VoiceRepoClassifier = (input: {
  transcript: string;
  repos: Array<{
    slot: number;
    id: string;
    name: string;
    aliases: string[];
    description?: string;
    branch?: string;
  }>;
  activeRepoId?: string;
  recentTurns?: Array<{ role: "user" | "assistant"; text: string }>;
  interruptedAssistantText?: string;
  signal?: AbortSignal;
}) => Promise<VoiceClassifierDecision | null>;

export type VoiceRouteResult =
  | { kind: "switch_meta"; trailingCommand?: string }
  | { kind: "switch_repo"; repo: RepoRecord; trailingCommand?: string }
  | { kind: "direct_repo"; repo: RepoRecord; command: string; sticky: boolean }
  | { kind: "meta_with_targets"; repos: RepoRecord[]; command: string }
  | { kind: "clarify"; candidates: RepoRecord[]; question: string }
  | { kind: "meta"; command: string };

function parseSlotNumber(raw: string): number | null {
  const lower = raw.trim().toLowerCase();
  if (/^\d+$/.test(lower)) {
    const n = Number.parseInt(lower, 10);
    return Number.isFinite(n) && n >= 1 ? n : null;
  }
  const mapped = NUMBER_WORDS[lower];
  if (mapped) return Number.parseInt(mapped, 10);
  return null;
}

function rankRepos(
  query: string,
  repos: readonly RepoRecord[],
): Array<{ repo: RepoRecord; score: number }> {
  return repos
    .map((repo) => ({ repo, score: scoreRepoMatch(query, repo) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.repo.name.localeCompare(b.repo.name));
}

function stripLeadingPunctuation(s: string): string {
  return s.replace(/^[,.:;!?—–\-\s]+/, "").trim();
}

function formatClarifyQuestion(candidates: readonly RepoRecord[]): string {
  const names = candidates.slice(0, 3).map((r) => r.name);
  if (names.length === 1) {
    return `Did you mean ${names[0]}? Say yes, say the repo name, or say Meta.`;
  }
  if (names.length === 2) {
    return `Did you mean ${names[0]} or ${names[1]}?`;
  }
  return `Which repo did you mean: ${names.slice(0, -1).join(", ")}, or ${names.at(-1)}?`;
}

export function resolveClarificationReply(
  transcript: string,
  candidates: readonly RepoRecord[],
  allRepos: readonly RepoRecord[],
): RepoRecord | "cancel" | null {
  const trimmed = transcript
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/g, "");
  if (!trimmed) return null;
  if (/^(?:cancel|never\s*mind|stop|skip|no|neither|none|meta)\b/.test(trimmed)) {
    return "cancel";
  }
  if (/^(?:yes|yeah|yep|correct|that one|right)\b/.test(trimmed) && candidates.length === 1) {
    return candidates[0]!;
  }

  const slotMatch = trimmed.match(
    /^(?:the\s+|project\s+|repo\s+|number\s+|slot\s+)?(first|second|third|fourth|fifth|one|two|three|four|five|1st|2nd|3rd|4th|5th|\d+)(?:\s+one)?$/,
  );
  if (slotMatch?.[1]) {
    const raw = slotMatch[1];
    const ord = ORDINAL_WORDS[raw] ?? parseSlotNumber(raw);
    if (ord !== null && ord >= 1) {
      if (
        raw === "first" ||
        raw === "1st" ||
        raw === "second" ||
        raw === "2nd" ||
        raw === "third" ||
        raw === "3rd" ||
        raw === "fourth" ||
        raw === "4th" ||
        raw === "fifth" ||
        raw === "5th" ||
        trimmed.endsWith(" one")
      ) {
        return candidates[ord - 1] ?? null;
      }
      if (trimmed.startsWith("project") || trimmed.startsWith("repo")) {
        return sortReposForVoiceSlots(allRepos)[ord - 1] ?? null;
      }
      return candidates[ord - 1] ?? sortReposForVoiceSlots(allRepos)[ord - 1] ?? null;
    }
  }

  const candRanked = rankRepos(trimmed, candidates);
  if (candRanked[0] && candRanked[0].score >= 0.7) {
    const margin = candRanked[0].score - (candRanked[1]?.score ?? 0);
    if (margin >= 0.12 || candRanked.length === 1) return candRanked[0].repo;
  }

  const allRanked = rankRepos(trimmed, allRepos);
  if (allRanked[0] && allRanked[0].score >= 0.8) {
    const margin = allRanked[0].score - (allRanked[1]?.score ?? 0);
    if (margin >= 0.15) return allRanked[0].repo;
  }

  return null;
}

function matchBestPrefixSpan(
  rest: string,
  repos: readonly RepoRecord[],
  requireStrongForSingleWord = false,
): {
  repo: RepoRecord;
  score: number;
  margin: number;
  runnerUp?: RepoRecord;
  command: string;
} | null {
  const wordMatches = [...rest.matchAll(/[a-zA-Z0-9._-]+/g)];
  if (wordMatches.length === 0) return null;

  const maxSpan = Math.min(4, wordMatches.length);
  let best: {
    repo: RepoRecord;
    score: number;
    margin: number;
    runnerUp?: RepoRecord;
    command: string;
    spanLen: number;
  } | null = null;

  for (let len = 1; len <= maxSpan; len++) {
    const lastWord = wordMatches[len - 1]!;
    if (len > 1 && LEADING_CUE_STOPWORDS.has(lastWord[0]!.toLowerCase())) {
      break;
    }
    const spanText = rest.slice(0, lastWord.index! + lastWord[0]!.length).trim();
    const spanLower = spanText.toLowerCase();
    if (len === 1 && STOPWORD_PREFIXES.has(spanLower)) continue;
    const ranked = rankRepos(spanText, repos);
    const top = ranked[0];
    if (!top) continue;
    if (requireStrongForSingleWord && len === 1 && top.score < 0.85) continue;

    const second = ranked[1];
    const margin = top.score - (second?.score ?? 0);
    const trailing = stripLeadingPunctuation(rest.slice(lastWord.index! + lastWord[0]!.length));

    if (
      !best ||
      top.score > best.score + 0.02 ||
      (Math.abs(top.score - best.score) <= 0.02 && len > best.spanLen)
    ) {
      best = {
        repo: top.repo,
        score: top.score,
        margin,
        runnerUp: second?.repo,
        command: trailing,
        spanLen: len,
      };
    }
  }

  if (!best) return null;
  return {
    repo: best.repo,
    score: best.score,
    margin: best.margin,
    runnerUp: best.runnerUp,
    command: best.command,
  };
}

function parseFallbackVoiceIntent(
  transcript: string,
  repos: readonly RepoRecord[],
): VoiceClassifierDecision {
  const trimmed = transcript.trim();

  // 1. Multi-repo cue: "at keel and api gateway sync the protocol"
  const multiMatch = trimmed.match(/^(?:in|for|at|add)\s+(.+)$/i);
  if (multiMatch?.[1]) {
    const body = multiMatch[1];
    const andIdx = body.search(/\s+and\s+/i);
    if (andIdx > 0 && andIdx < 36) {
      const leftRaw = body.slice(0, andIdx).trim();
      const afterAnd = body
        .slice(andIdx)
        .replace(/^\s+and\s+/i, "")
        .trim();
      const leftRanked = rankRepos(leftRaw, repos);
      const rightSpan = matchBestPrefixSpan(afterAnd, repos, true);
      if (
        leftRanked[0] &&
        leftRanked[0].score >= 0.85 &&
        rightSpan &&
        rightSpan.score >= 0.85 &&
        leftRanked[0].repo.id !== rightSpan.repo.id
      ) {
        return {
          action: "multi_repo",
          repoIds: [leftRanked[0].repo.id, rightSpan.repo.id],
          confidence: Math.min(leftRanked[0].score, rightSpan.score),
          cleanedCommand: rightSpan.command || trimmed,
        };
      }
    }
  }

  // 2. Single leading cue: "in <repo>, ..." / "for <repo> ..." / "at|add <repo> ..."
  const cueMatch = trimmed.match(/^(in|for|at|add)\s+(.+)$/i);
  if (cueMatch?.[1] && cueMatch[2]) {
    const cueWord = cueMatch[1].toLowerCase();
    const rest = cueMatch[2].trim();
    const hit = matchBestPrefixSpan(rest, repos, cueWord === "add");
    if (hit) {
      if (hit.score >= 0.85 && hit.margin >= 0.18) {
        return {
          action: "direct_repo",
          repoIds: [hit.repo.id],
          confidence: hit.score,
          cleanedCommand: hit.command || trimmed,
        };
      }
      if (cueWord !== "add" && (hit.score >= 0.68 || (hit.score >= 0.6 && hit.runnerUp))) {
        const ids = [hit.repo.id, ...(hit.runnerUp ? [hit.runnerUp.id] : [])];
        return {
          action: "clarify",
          repoIds: ids,
          confidence: hit.score,
          cleanedCommand: hit.command || trimmed,
        };
      }
    }
  }

  // 3. Direct comma address: "keel, fix the streaming bug"
  const commaIdx = trimmed.indexOf(",");
  if (commaIdx > 0 && commaIdx <= 32) {
    const prefix = trimmed.slice(0, commaIdx).trim();
    const trailing = stripLeadingPunctuation(trimmed.slice(commaIdx + 1));
    if (prefix.split(/\s+/).length <= 3 && !STOPWORD_PREFIXES.has(prefix.toLowerCase())) {
      const ranked = rankRepos(prefix, repos);
      const top = ranked[0];
      if (top && top.score >= 0.85 && top.score - (ranked[1]?.score ?? 0) >= 0.18) {
        return {
          action: "direct_repo",
          repoIds: [top.repo.id],
          confidence: top.score,
          cleanedCommand: trailing || trimmed,
        };
      }
      if (top && top.score >= 0.68) {
        const ids = [top.repo.id, ...(ranked[1] ? [ranked[1].repo.id] : [])];
        return {
          action: "clarify",
          repoIds: ids,
          confidence: top.score,
          cleanedCommand: trailing || trimmed,
        };
      }
    }
  }

  return { action: "meta", repoIds: [], confidence: 0.9, cleanedCommand: trimmed };
}

export async function routeVoiceTranscript(input: {
  transcript: string;
  repos: readonly RepoRecord[];
  stickyTarget: string;
  activeRepoId?: string;
  recentTurns?: Array<{ role: "user" | "assistant"; text: string }>;
  interruptedAssistantText?: string;
  signal?: AbortSignal;
  llmClassify?: VoiceRepoClassifier;
}): Promise<VoiceRouteResult> {
  const trimmed = input.transcript.trim();
  const slotted = sortReposForVoiceSlots(input.repos);
  const byId = new Map(input.repos.map((r) => [r.id, r]));

  // 1a. Explicit switch back to Meta (deterministic, zero LLM latency)
  const backToMeta = trimmed.match(
    /^(?:switch\s+(?:back\s+)?to|back\s+to|return\s+to|use|focus(?:\s+on)?|select)\s+(?:the\s+)?(?:meta|coordinator|meta\s+agent)\b[,.!?\s]*(.*)$/i,
  );
  if (backToMeta) {
    const trailing = stripLeadingPunctuation(backToMeta[1] ?? "");
    return trailing ? { kind: "switch_meta", trailingCommand: trailing } : { kind: "switch_meta" };
  }

  // 1b. Numbered slot switch or command ("project 2, check the build" / "switch to project one")
  const slotCmd = trimmed.match(
    /^(?:(?:switch\s+(?:back\s+)?to|use|focus(?:\s+on)?|select|in|for|at|add)\s+)?(?:project|repo|repository|bot)\s+(one|two|three|four|five|six|seven|eight|nine|\d+)\b[,.!?\s]*(.*)$/i,
  );
  if (slotCmd?.[1]) {
    const slotNum = parseSlotNumber(slotCmd[1]);
    const target = slotNum !== null ? slotted[slotNum - 1] : undefined;
    if (target) {
      const trailing = stripLeadingPunctuation(slotCmd[2] ?? "");
      return trailing
        ? { kind: "switch_repo", repo: target, trailingCommand: trailing }
        : { kind: "switch_repo", repo: target };
    }
    return {
      kind: "clarify",
      candidates: slotted.slice(0, 3),
      question:
        slotted.length === 0
          ? "No repositories are registered yet."
          : `I only have ${slotted.length} project${slotted.length === 1 ? "" : "s"}. Say project 1 to ${slotted.length}, or back to Meta.`,
    };
  }

  // 1c. Named switch ("switch to keel and run tests" / "focus on api gateway")
  const namedSwitch = trimmed.match(
    /^(?:switch\s+to|focus\s+on|use\s+(?:repo|project))\s+([a-z0-9][a-z0-9\s._-]{1,36}?)(?:\s+and\s+(.+)|[,.:;!?]\s*(.+)|\s*$)/i,
  );
  if (namedSwitch?.[1] && slotted.length > 0) {
    const repoPhrase = namedSwitch[1].trim();
    const trailing = stripLeadingPunctuation(namedSwitch[2] ?? namedSwitch[3] ?? "");
    const ranked = rankRepos(repoPhrase, slotted);
    const top = ranked[0];
    const margin = (top?.score ?? 0) - (ranked[1]?.score ?? 0);
    if (top && top.score >= 0.78 && margin >= 0.15) {
      return trailing
        ? { kind: "switch_repo", repo: top.repo, trailingCommand: trailing }
        : { kind: "switch_repo", repo: top.repo };
    }
  }

  // 2. Sticky non-Meta target routes straight to that repository bot.
  if (input.stickyTarget && input.stickyTarget !== "meta") {
    const pinned = byId.get(input.stickyTarget);
    if (pinned) {
      return { kind: "direct_repo", repo: pinned, command: trimmed, sticky: true };
    }
  }

  // 3. No repos registered -> always Meta.
  if (slotted.length === 0) {
    return { kind: "meta", command: trimmed };
  }

  // 4. Closed-set LLM Repo Resolver -> fallback to conservative local phonetic matcher.
  let decision: VoiceClassifierDecision | null = null;
  if (input.llmClassify) {
    try {
      decision = await input.llmClassify({
        transcript: trimmed,
        repos: slotted.map((r, i) => ({
          slot: i + 1,
          id: r.id,
          name: r.name,
          aliases: r.aliases ?? [],
          ...(r.description ? { description: r.description } : {}),
          ...(r.branch ? { branch: r.branch } : {}),
        })),
        activeRepoId: input.activeRepoId,
        ...(input.recentTurns?.length ? { recentTurns: input.recentTurns } : {}),
        ...(input.interruptedAssistantText
          ? { interruptedAssistantText: input.interruptedAssistantText }
          : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      });
    } catch {
      decision = null;
    }
  }
  if (!decision) {
    decision = parseFallbackVoiceIntent(trimmed, slotted);
  }

  // Validate returned IDs strictly against the closed set of registered repos.
  const validRepos: RepoRecord[] = [];
  const seen = new Set<string>();
  for (const id of decision.repoIds ?? []) {
    const hit = byId.get(id);
    if (hit && !seen.has(hit.id)) {
      seen.add(hit.id);
      validRepos.push(hit);
    }
  }
  const conf = Number.isFinite(decision.confidence) ? decision.confidence : 0;
  const cleaned = decision.cleanedCommand?.trim() || trimmed;

  if (decision.action === "direct_repo" && validRepos.length === 1 && conf >= 0.8) {
    return {
      kind: "direct_repo",
      repo: validRepos[0]!,
      command: cleaned,
      sticky: false,
    };
  }

  if (decision.action === "multi_repo" && validRepos.length >= 2 && conf >= 0.7) {
    return {
      kind: "meta_with_targets",
      repos: validRepos,
      command: cleaned,
    };
  }

  if (
    (decision.action === "clarify" && validRepos.length >= 1) ||
    (decision.action === "direct_repo" && validRepos.length >= 1 && conf >= 0.45 && conf < 0.8)
  ) {
    const fallbackCands = validRepos.slice(0, 3);
    return {
      kind: "clarify",
      candidates: fallbackCands,
      question: decision.clarifyQuestion?.trim() || formatClarifyQuestion(fallbackCands),
    };
  }

  return { kind: "meta", command: trimmed };
}
