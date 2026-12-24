/**
 * LOD 0 Spoken Prose Sanitizer.
 * Strips fenced code blocks, unified diffs, raw JSON blobs, markdown syntax,
 * and URLs before TTS synthesis so voice only speaks human-readable prose.
 */

export function sanitizeForSpeech(input: string): string {
  if (!input.trim()) return "";
  let hadCode = false;
  let hadDiff = false;

  // Replace fenced code blocks with concise spoken marker.
  let text = input.replace(/```([\w+-]*)\n[\s\S]*?```/g, (_match, lang: string) => {
    const l = (lang ?? "").toLowerCase();
    if (l === "diff" || l === "patch") {
      hadDiff = true;
      return " ";
    }
    hadCode = true;
    return " ";
  });

  // Remove raw JSON objects larger than 40 chars.
  text = text.replace(/\{[^{}]{40,}\}/g, () => {
    hadCode = true;
    return " ";
  });

  // Strip raw URLs (leave clean mention).
  text = text.replace(/https?:\/\/\S+/g, "link");

  // Strip inline markdown formatting.
  text = text
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/^#+\s*/gm, "")
    .replace(/^[-*]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();

  const notes: string[] = [];
  if (hadDiff) notes.push("The diff is on your screen.");
  else if (hadCode) notes.push("Code is on your screen.");

  if (!text) return notes.join(" ");
  if (notes.length > 0 && !text.toLowerCase().includes("screen")) {
    return `${text} ${notes.join(" ")}`.trim();
  }
  return text;
}
