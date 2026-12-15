import { readdirSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { inside } from "../core/editor.ts";
import type { McpServerStatus } from "../core/index.ts";
import { bold, clay, clip, dim } from "./output.ts";

/**
 * The menu of @ in the prompt, as Claude Code's: the folder's files (without the ones .gitignore leaves out), its
 * folders and the resources of the MCP servers, narrowed as the person types. A path that starts with ./ ../ ~/ or /
 * is listed folder by folder, as a shell completes it. What it only does is write in the prompt: reading what was
 * mentioned is core/mentions.ts's, when the message goes.
 */

/** The @ the caret is in: its span in the prompt, and what was typed after it, up to the caret. */
export interface Typed {
  start: number;
  end: number;
  query: string;
}

export interface Suggestion {
  kind: "file" | "folder" | "resource" | "template" | "server";
  /** What goes after the @: src/a.ts, src/, docs:docs://kli/install, docs: (the server, to see what it has). */
  value: string;
  detail?: string;
}

/** The resources of the MCP servers connected, as suggestions. */
export interface Offered {
  servers: Suggestion[];
  resources: Suggestion[];
}

/** The most paths kept of a folder, and how long they are looked for. */
const PATHS_MAX = 50_000;
const LIST_MS = 10_000;
/** The most suggestions there are, and how many show at once. */
const FOUND_MAX = 50;
export const MENU_ROWS = 8;

const isSpace = (u: string | undefined) => u === undefined || /\s/.test(u);

/** The @ the caret is in, if any: at the start of a word, or "in quotes" when the path has spaces. */
export function mentionAt(chars: readonly string[], cursor: number): Typed | undefined {
  let lineStart = cursor;
  while (lineStart > 0 && chars[lineStart - 1] !== "\n") lineStart--;
  const opens = (i: number) => chars[i] === "@" && (isSpace(chars[i - 1]) || chars[i - 1] === "(");
  // @"a path with spaces, its quotes still open at the caret
  for (let i = cursor - 2; i >= lineStart; i--) {
    if (!opens(i) || chars[i + 1] !== '"') continue;
    if (chars.slice(i + 2, cursor).includes('"')) break;
    let end = cursor;
    while (end < chars.length && chars[end] !== '"' && chars[end] !== "\n") end++;
    // without a closing quote after it, what follows the caret is the sentence's
    return { start: i, end: chars[end] === '"' ? end + 1 : cursor, query: chars.slice(i + 2, cursor).join("") };
  }
  let start = cursor;
  while (start > lineStart && !isSpace(chars[start - 1])) start--;
  if (chars[start] === "(") start++;
  if (start >= cursor || !opens(start) || chars[start + 1] === '"') return undefined;
  let end = cursor;
  while (end < chars.length && !isSpace(chars[end])) end++;
  return { start, end, query: chars.slice(start + 1, cursor).join("") };
}

/** What goes in the prompt for a suggestion: quotes when it has spaces; `open`, when the person goes on from it. */
export function mentionText(value: string, open = false): string {
  if (!/\s/.test(value)) return `@${value}`;
  return open ? `@"${value}` : `@"${value}"`;
}

const plain = (s: string) => s.normalize("NFC").toLowerCase();
const isLetter = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/** Whether a place in a name starts a word: after a / - _ . or a space, or at a capital after a small letter. */
const wordStarts = (name: string, i: number) => i === 0 || !isLetter(name[i - 1]) || (/\p{Lu}/u.test(name[i]!) && /\p{Ll}/u.test(name[i - 1]!));

/**
 * Whether `query` is made of starts of words of `name`, in order (srctui: src/cli/tui.ts). Letters anywhere in the
 * path would match nearly any word typed after an @, and Enter would put a file in its place.
 */
export function initials(name: string, query: string): boolean {
  const low = name.toLowerCase();
  // lower case may change the length of a few letters: then the places would not be the name's
  if (low.length !== name.length) return false;
  const failed = new Set<number>();
  const from = (q: number, at: number, start: boolean): boolean => {
    if (q === query.length) return true;
    const key = q * (low.length + 1) + at;
    if (!start && failed.has(key)) return false;
    if (!start && low[at] === query[q] && from(q + 1, at + 1, false)) return true;
    for (let i = low.indexOf(query[q]!, at); i >= 0; i = low.indexOf(query[q]!, i + 1)) if (wordStarts(name, i) && from(q + 1, i + 1, false)) return true;
    if (!start) failed.add(key);
    return false;
  };
  return from(0, 0, true);
}

/** How well a path answers what was typed, the smaller the better; undefined: not at all. */
function rank(path: string, query: string): number | undefined {
  const p = plain(path);
  const bare = p.endsWith("/") ? p.slice(0, -1) : p;
  if (p === query || bare === query) return 0;
  const base = bare.slice(bare.lastIndexOf("/") + 1);
  if (base === query || base.replace(/(?<=.)\.[^.]+$/, "") === query) return 1;
  if (base.startsWith(query)) return 2;
  if (p.startsWith(query)) return 3;
  if (base.includes(query)) return 4;
  if (p.includes(query)) return 5;
  return query.length > 1 && initials(path.normalize("NFC"), query) ? 6 : undefined;
}

const depth = (path: string) => path.replace(/\/$/, "").split("/").length;
const hidden = (path: string) => /(?:^|\/)\./.test(path);

/** The paths that answer `query`, the best first; with nothing typed, what is at the top, folders first. */
export function searchPaths(paths: readonly string[], query: string): string[] {
  const q = plain(query);
  // a folder's list goes by name, its folders first; what answers a word, the shortest first
  const listing = !q || q.endsWith("/");
  const order = (a: string, b: string) => Number(hidden(a)) - Number(hidden(b)) || depth(a) - depth(b) || (listing ? Number(b.endsWith("/")) - Number(a.endsWith("/")) : a.length - b.length) || a.localeCompare(b);
  if (!q) return paths.filter((p) => depth(p) === 1).sort(order);
  const found: { path: string; rank: number }[] = [];
  for (const path of paths) {
    const r = rank(path, q);
    if (r !== undefined) found.push({ path, rank: r });
  }
  return found.sort((a, b) => a.rank - b.rank || order(a.path, b.path)).map((f) => f.path);
}

/** What is in the folder being typed, whose name starts as typed: as a shell completes ~/not. */
export function listFolder(root: string, query: string): string[] {
  const cut = query === "~" || query === ".." || query === "." ? query.length : query.lastIndexOf("/") + 1;
  const base = cut === query.length && query && !query.endsWith("/") ? `${query}/` : query.slice(0, cut);
  const name = plain(query.slice(cut));
  const dir = resolve(root, base.replace(/^~(?=\/)/, homedir()));
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => plain(d.name).startsWith(name) && (name.startsWith(".") || !d.name.startsWith(".")))
      .flatMap((d) => {
        try {
          const folder = d.isDirectory() || (d.isSymbolicLink() && statSync(join(dir, d.name)).isDirectory());
          return [`${base}${d.name}${folder ? "/" : ""}`];
        } catch {
          return []; // a broken link
        }
      })
      .sort((a, b) => Number(b.endsWith("/")) - Number(a.endsWith("/")) || a.localeCompare(b));
  } catch {
    return []; // not a folder, or not one that can be read
  }
}

/** Typed as a place on the disk, not as a name in the project. */
const isPlace = (query: string) => /^(?:\.{1,2}|~)?\//.test(query) || query === "~" || query === "..";

/** What to suggest for what was typed after the @. `paths`: the folder's (undefined while they are being listed). */
export function suggest(query: string, root: string, paths: readonly string[] | undefined, offered: Offered): Suggestion[] {
  const file = (value: string): Suggestion => ({ kind: value.endsWith("/") ? "folder" : "file", value });
  // a name with quotes in it cannot be written after an @
  const ok = (value: string) => !value.includes('"') && !value.includes("\n");
  if (isPlace(query)) {
    const own = query.endsWith("/") && listable(root, query) ? [query] : [];
    return [...own, ...listFolder(root, query)].filter(ok).slice(0, FOUND_MAX).map(file);
  }
  const q = plain(query);
  // what the servers offer: with nothing typed, each server by its name; its resources once something is
  const resources = q
    ? [...offered.servers.filter((s) => plain(s.value).startsWith(q) && plain(s.value) !== q), ...offered.resources.filter((r) => `${plain(r.value)} ${plain(r.detail ?? "")}`.includes(q) && !(r.kind === "template" && plain(r.value) === q))]
    : offered.servers;
  const named = resources.filter((r) => ok(r.value));
  let found = searchPaths(paths ?? [], query).filter(ok);
  // not one of the project's (a folder .gitignore leaves out, the home folder): by its place
  if (!found.length && q) found = listFolder(root, query).filter(ok);
  // a server's name typed whole, or its address: its resources are what was asked for
  const first = offered.servers.some((s) => q.startsWith(plain(s.value))) || !q;
  const files = found.slice(0, FOUND_MAX).map(file);
  return (first ? [...named, ...files] : [...files.filter((f) => rank(f.value, q)! <= 2), ...named, ...files.filter((f) => !(rank(f.value, q)! <= 2))]).slice(0, FOUND_MAX);
}

function listable(root: string, query: string): boolean {
  try {
    return statSync(resolve(root, query.replace(/^~(?=\/)/, homedir()))).isDirectory();
  } catch {
    return false;
  }
}

/** The resources of the servers connected (those of an MCP app's page, ui://, are not to be read). */
export function offered(servers: readonly McpServerStatus[]): Offered {
  const out: Offered = { servers: [], resources: [] };
  for (const s of servers) {
    if (s.state !== "connected" || /[\s:"]/.test(s.name)) continue;
    const resources = s.resources.filter((r) => !r.uri.startsWith("ui://"));
    const n = resources.length + s.templates.length;
    if (!n) continue;
    out.servers.push({ kind: "server", value: `${s.name}:`, detail: `MCP server · ${n} resource${n === 1 ? "" : "s"}` });
    const about = (r: { name: string; title?: string; description?: string }) => [r.title ?? r.name, r.description].filter(Boolean).join(" · ").replace(/\s+/g, " ");
    for (const r of resources) out.resources.push({ kind: "resource", value: `${s.name}:${r.uri}`, detail: about(r) });
    // an address with blanks goes up to the first one, for the person to fill in
    for (const t of s.templates) out.resources.push({ kind: "template", value: `${s.name}:${t.uriTemplate.replace(/\{.*$/s, "")}`, detail: `${t.uriTemplate} · ${about(t)}` });
  }
  return out;
}

/** The files under a folder and the folders they are in (with a / at the end), as ripgrep lists them. */
export async function projectPaths(root: string): Promise<string[]> {
  // the home folder and what holds it are not projects: walking them takes minutes, and macOS asks about each private folder
  if (inside(root, homedir()) !== undefined) return [];
  const rg = Bun.which("rg");
  const files = rg ? await ripgrepFiles(rg, root) : await walk(root);
  const folders = new Set<string>();
  for (const f of files) for (let at = f.lastIndexOf("/"); at > 0; at = f.lastIndexOf("/", at - 1)) {
    const dir = f.slice(0, at + 1);
    if (folders.has(dir)) break;
    folders.add(dir);
  }
  return [...folders, ...files];
}

async function ripgrepFiles(rg: string, root: string): Promise<string[]> {
  const proc = Bun.spawn([rg, "--files", "--hidden", "--null", "--glob", "!**/.git/**", "--glob", "!**/node_modules/**"], { cwd: root, stdout: "pipe", stderr: "ignore", stdin: "ignore" });
  const timer = setTimeout(() => proc.kill(), LIST_MS);
  const files: string[] = [];
  const decoder = new TextDecoder();
  let rest = "";
  try {
    for await (const chunk of proc.stdout) {
      const names = (rest + decoder.decode(chunk, { stream: true })).split("\0");
      rest = names.pop()!;
      files.push(...names);
      if (files.length >= PATHS_MAX) break;
    }
  } finally {
    clearTimeout(timer);
    proc.kill();
  }
  return files.slice(0, PATHS_MAX);
}

/** Without ripgrep: every file but .git's and node_modules' (.gitignore is not read). */
async function walk(root: string): Promise<string[]> {
  const files: string[] = [];
  const end = Date.now() + LIST_MS;
  const todo = [""];
  while (todo.length && files.length < PATHS_MAX && Date.now() < end) {
    const dir = todo.shift()!;
    const items = await readdir(join(root, dir), { withFileTypes: true }).catch(() => []);
    for (const d of items) {
      if (d.isDirectory()) {
        if (d.name !== ".git" && d.name !== "node_modules") todo.push(`${dir}${d.name}/`);
      } else files.push(dir + d.name);
    }
  }
  return files;
}

export interface Menu {
  typed: Typed;
  items: Suggestion[];
  index: number;
}

/** The suggestion the keys are on is what was typed already: Enter sends the message. */
export const complete = (menu: Menu): boolean => {
  const value = menu.items[menu.index]?.value;
  return value !== undefined && plain(value) === plain(menu.typed.query);
};

/** The menu under the prompt, at most `room` rows: the suggestions around the one chosen, then the keys. */
export function menuRows(menu: Menu, cols: number, room: number, color = true): string[] {
  const show = Math.min(menu.items.length, MENU_ROWS, Math.max(1, room - 1));
  const top = Math.max(0, Math.min(menu.index - Math.floor(show / 2), menu.items.length - show));
  const shown = menu.items.slice(top, top + show);
  const wide = Math.min(Math.max(...shown.map((s) => Bun.stringWidth(s.value))), Math.max(20, Math.floor(cols * 0.6)));
  const rows = shown.map((s, i) => {
    const on = top + i === menu.index;
    const name = cutStart(s.value, wide);
    const pad = " ".repeat(Math.max(0, wide - Bun.stringWidth(name)));
    return clip(`   ${on ? clay("❯", color) : " "} ${on ? clay(bold(name, color), color) : name}${s.detail ? `${pad}  ${dim(s.detail, color)}` : ""}`, cols - 1);
  });
  if (room < 2) return rows;
  const more = menu.items.length - show;
  const on = menu.items[menu.index]!;
  const enter = complete(menu) ? `Enter sends${menu.items.length > 1 ? " · Tab goes on" : ""}` : on.kind === "folder" ? "Enter takes it · Tab looks inside" : "Enter or Tab takes it";
  return [...rows, clip(`   ${dim(`↑/↓ choose · ${enter} · Esc closes${more ? ` · ${more}${menu.items.length >= FOUND_MAX ? "+" : ""} more` : ""}`, color)}`, cols - 1)];
}

/** A path too long for its column loses its start: the end is what tells it apart. */
function cutStart(value: string, max: number): string {
  if (Bun.stringWidth(value) <= max) return value;
  const chars = Array.from(value);
  while (chars.length && Bun.stringWidth(chars.join("")) > max - 1) chars.shift();
  return "…" + chars.join("");
}
