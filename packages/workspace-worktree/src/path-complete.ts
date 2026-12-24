/**
 * Shared directory path autocomplete for git repository import/open flows.
 * Works identically for PC CLI slash arguments, PathPromptOverlay, and the
 * daemon HTTP `/api/fs/complete` endpoint used by Android.
 */

import { type Dirent, existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { expandHomePath } from "./repo-registry.ts";

export interface PathCompletionEntry {
  path: string;
  displayPath: string;
  name: string;
  isGit: boolean;
}

function isGitDirectory(dirPath: string): boolean {
  return existsSync(join(dirPath, ".git"));
}

function formatDisplayPath(fullPath: string, preferTilde: boolean): string {
  const home = homedir();
  if (preferTilde || fullPath === home || fullPath.startsWith(`${home}${sep}`)) {
    if (fullPath === home) return "~";
    const rel = relative(home, fullPath);
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) {
      return `~/${rel}`;
    }
  }
  return fullPath;
}

export function completeDirectoryPath(
  rawPrefix: string,
  baseDir: string,
  maxResults = 20,
): PathCompletionEntry[] {
  const trimmedStart = rawPrefix.trimStart();
  const preferTilde = trimmedStart.startsWith("~");
  const home = homedir();

  let scanDir: string;
  let fragment: string;
  const includeHomeSelf = trimmedStart === "~";

  if (!trimmedStart) {
    scanDir = resolve(expandHomePath(baseDir));
    fragment = "";
  } else if (trimmedStart === "~") {
    scanDir = home;
    fragment = "";
  } else if (trimmedStart === ".") {
    scanDir = resolve(expandHomePath(baseDir));
    fragment = ".";
  } else if (trimmedStart.endsWith("/") || trimmedStart.endsWith(sep)) {
    const expanded = expandHomePath(trimmedStart);
    scanDir = isAbsolute(expanded) ? expanded : resolve(expandHomePath(baseDir), expanded);
    fragment = "";
  } else {
    const lastSep = Math.max(trimmedStart.lastIndexOf("/"), trimmedStart.lastIndexOf(sep));
    const dirPart = lastSep === -1 ? "" : trimmedStart.slice(0, lastSep + 1);
    const basePart = lastSep === -1 ? trimmedStart : trimmedStart.slice(lastSep + 1);
    const expandedDir = dirPart ? expandHomePath(dirPart) : expandHomePath(baseDir);
    scanDir = isAbsolute(expandedDir) ? expandedDir : resolve(expandHomePath(baseDir), expandedDir);
    fragment = basePart;
  }

  const fragLower = fragment.toLowerCase();
  const allowHidden = fragment.startsWith(".");

  const scored: Array<{ score: number; entry: PathCompletionEntry }> = [];
  if (includeHomeSelf) {
    scored.push({
      score: -1,
      entry: {
        path: home,
        displayPath: "~",
        name: basename(home) || "~",
        isGit: isGitDirectory(home),
      },
    });
  }

  let dirents: Dirent[];
  try {
    dirents = readdirSync(scanDir, { withFileTypes: true });
  } catch {
    return scored.slice(0, maxResults).map((s) => s.entry);
  }

  for (const dirent of dirents) {
    const name = String(dirent.name);
    if (!allowHidden && name.startsWith(".")) continue;
    const fullPath = join(scanDir, name);
    let isDir = dirent.isDirectory();
    if (!isDir && dirent.isSymbolicLink()) {
      try {
        isDir = statSync(fullPath).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (!isDir) continue;

    let score = 0;
    if (fragLower) {
      const lower = name.toLowerCase();
      if (lower.startsWith(fragLower)) {
        score = 0;
      } else if (lower.includes(fragLower)) {
        score = 1;
      } else {
        continue;
      }
    }

    scored.push({
      score,
      entry: {
        path: fullPath,
        displayPath: formatDisplayPath(fullPath, preferTilde),
        name,
        isGit: isGitDirectory(fullPath),
      },
    });
  }

  scored.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    if (a.entry.isGit !== b.entry.isGit) return a.entry.isGit ? -1 : 1;
    return a.entry.name.localeCompare(b.entry.name);
  });

  return scored.slice(0, maxResults).map((s) => s.entry);
}
