import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { KLI_DIR } from "../config.ts";

/**
 * The skills a runbook forces with `#include <name>`: found where Claude Code and Kli keep them, read without their
 * front matter, whole or only one section. Unlike Claude Code, where the model loads a skill by its description, here
 * the one who writes the runbook decides, and the model cannot forget it.
 */

export interface SkillFile {
  path: string;
  text: string;
}

/** The person's own skill folders: Kli's, then Claude Code's. */
export const HOME_SKILLS = [join(KLI_DIR, "skills"), join(homedir(), ".claude", "skills")];

/**
 * Where a runbook in `dir` looks for skills, in order: the person's own, then `.claude/skills` in every folder from
 * the top of the disk down to `dir`. The later wins, so the closest one does (as with AGENTS.md and CLAUDE.md).
 */
export function skillFolders(dir: string, home = HOME_SKILLS): string[] {
  const chain: string[] = [];
  for (let d = resolve(dir); ; d = dirname(d)) {
    chain.unshift(join(d, ".claude", "skills"));
    if (dirname(d) === d) break;
  }
  return [...home, ...chain];
}

/** The SKILL.md of `name`: the last one found along the folders. Only the SKILL.md: what it cites, a task reads with the tools. */
export function findSkill(name: string, folders: string[]): SkillFile | undefined {
  let found: string | undefined;
  for (const f of folders) {
    const path = join(f, name, "SKILL.md");
    if (existsSync(path)) found = path;
  }
  return found ? { path: found, text: readFileSync(found, "utf8") } : undefined;
}

/** The skill without its front matter (name and description: here the runbook decides, not the description). */
export function skillBody(text: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  return (m ? text.slice(m[0].length) : text).trim();
}

/** A heading as one compares it: without its number (3.2), its marks and its accents, in lower case. */
const plain = (s: string) =>
  s
    .replace(/[`*_]/g, "")
    .replace(/^\d+(\.\d+)*\.?\s+/, "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[\s-]+/g, " ")
    .trim();

/**
 * One section of a skill's body: the heading that is `section` (without number, marks or accents: `junção`, `Junção`
 * and `3. Junção` are the same), or the only one that starts with it; from the heading to the next one of its level
 * or above. A missing or doubtful section is a problem that lists the headings there are.
 */
export function skillSection(body: string, section: string): { text: string } | { problem: string } {
  const lines = body.split("\n");
  const headings: { at: number; level: number; title: string }[] = [];
  let fenced = false;
  for (const [i, line] of lines.entries()) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    const m = fenced ? null : /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) headings.push({ at: i, level: m[1]!.length, title: m[2]! });
  }
  const want = plain(section);
  const exact = headings.filter((h) => plain(h.title) === want);
  const starts = headings.filter((h) => plain(h.title).startsWith(want));
  const pick = exact.length === 1 ? exact[0] : !exact.length && starts.length === 1 ? starts[0] : undefined;
  if (!pick) {
    const titles = headings.map((h) => h.title).join(", ");
    return { problem: exact.length + starts.length ? `more than one section is "${section}": ${(exact.length ? exact : starts).map((h) => h.title).join(", ")}` : `no section is "${section}"${titles ? `: the sections are ${titles}` : ": it has no headings"}` };
  }
  const next = headings.find((h) => h.at > pick.at && h.level <= pick.level);
  return { text: lines.slice(pick.at, next?.at).join("\n").trim() };
}

/** About how many tokens a text is (four characters each): what --dry shows of a skill. */
export const approxTokens = (text: string) => Math.ceil(text.length / 4);
