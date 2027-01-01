import { existsSync, statSync } from "node:fs";
import { READ_RESOURCE, type McpHub, type McpState } from "./mcp/hub.ts";
import type { ToolResult, Workspace } from "./tools.ts";

/**
 * @ in the person's message, as in Claude Code: @src/a.ts puts the file in it, @src/ what the folder has, and
 * @server:uri a resource of an MCP server. Kli reads each with the tool the model would use (Read, Glob,
 * ReadMcpResourceTool), so the permission is the tool's: free in the folder, asked outside it and for a resource.
 * Only what the person types is looked at: never what a pipe brings, nor the text an MCP server gives for a prompt.
 */

/** Something a message mentions, that is there to be read. */
export interface Mention {
  /** As typed, with the @ (and without the punctuation after it). */
  text: string;
  /** A file or a folder, as typed. */
  path?: string;
  folder?: boolean;
  /** Only these lines of the file (@a.ts#L10-20), from 1. */
  lines?: { from: number; to: number };
  resource?: { server: string; uri: string };
}

/** What a message's mentions gave: for the model, for the screen, and why the message should not go. */
export interface Mentioned {
  /** What the model gets with the message. */
  text: string;
  items: { what: string; ok: boolean; summary: string }[];
  /** One of them may not be read, or its server did not give it: the message does not go. */
  problem?: string;
}

/** The most a file takes in a message (about 25,000 tokens, as Claude Code's); the model reads on from there. */
export const MENTION_MAX = 100_000;

/** An @ at the start, after a space or an opening bracket, then "a path in quotes" or everything up to a space. */
const TOKEN = /(?<=^|[\s(])@(?:"([^"\n]+)"(#L?\d+(?:-L?\d+)?)?|([^\s"]\S*))/g;
/** The punctuation of the sentence, which is not the path's: "look at @src/a.ts, please". */
const TRAILING = /[.,;:!?)\]}'"»”’]$/;
const LINES = /#L?(\d+)(?:-L?(\d+))?$/;
/** An address has a scheme: "@rag: look" and "@docs:today" are words. */
const ADDRESS = /^[A-Za-z][A-Za-z0-9+.-]*:./;

/** What `raw` is in the folder: a file, a folder, or nothing. */
function there(workspace: Workspace, raw: string): "file" | "folder" | undefined {
  // "@..." and "@-" are not paths; "@./", "@../" and "@~/" are
  if (!/[\p{L}\p{N}_]/u.test(raw) && !/^(?:\.{1,2}|~)?\/$/.test(raw)) return undefined;
  const { abs } = workspace.where(raw);
  try {
    if (!existsSync(abs)) return undefined;
    const st = statSync(abs);
    return st.isDirectory() ? "folder" : st.isFile() ? "file" : undefined;
  } catch {
    return undefined;
  }
}

function pathMention(workspace: Workspace, raw: string, quoted: boolean): Mention | undefined {
  const typed = (t: string) => (quoted ? `@"${t}"` : `@${t}`);
  // the name as it is first: a file may have a # or a dot at its end
  const whole = there(workspace, raw);
  if (whole) return { text: typed(raw), path: raw, ...(whole === "folder" && { folder: true }) };
  const m = LINES.exec(raw);
  if (!m) return undefined;
  const path = raw.slice(0, m.index);
  if (there(workspace, path) !== "file") return undefined;
  const from = Math.max(1, Number(m[1]));
  return { text: typed(path) + m[0], path, lines: { from, to: Math.max(from, Number(m[2] ?? m[1])) } };
}

function resourceMention(hub: McpHub, raw: string, quoted: boolean): Mention | undefined {
  const at = raw.indexOf(":");
  const server = raw.slice(0, at);
  if (at < 1 || !hub.has(server)) return undefined;
  let uri = raw.slice(at + 1);
  const listed = (u: string) => hub.resourcesOf(server).some((r) => r.uri === u);
  if (!listed(uri) && !quoted) {
    let cut = uri;
    while (TRAILING.test(cut) && !listed(cut)) cut = cut.slice(0, -1);
    uri = cut;
  }
  if (!listed(uri) && !ADDRESS.test(uri)) return undefined;
  return { text: quoted ? `@"${server}:${uri}"` : `@${server}:${uri}`, resource: { server, uri } };
}

/**
 * What a message mentions, once each, in order. A word with an @ that names nothing there (@someone, a package, a
 * decorator) is only a word. `hub`: the MCP servers whose resources may be named.
 */
export function findMentions(text: string, workspace: Workspace, hub = workspace.mcp): Mention[] {
  const found: Mention[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const quoted = m[1] !== undefined;
    let raw = quoted ? m[1]! + (m[2] ?? "") : m[3]!;
    let mention = hub && resourceMention(hub, quoted ? m[1]! : raw, quoted);
    for (;;) {
      mention ??= quoted && m[2] && there(workspace, m[1]!) === "file" ? quotedLines(m[1]!, m[2]) : pathMention(workspace, raw, quoted);
      if (mention || quoted || !TRAILING.test(raw)) break;
      raw = raw.slice(0, -1);
    }
    if (mention && !found.some((f) => f.text === mention!.text)) found.push(mention);
  }
  return found;
}

/** What ends like a file's name: @README.md is a file, @app.route and @someone are words. */
const FILE_NAME = /\.(?:md|txt|tsx?|jsx?|mjs|py|go|rs|rb|php|java|kt|swift|cs?|cpp|h|json|ya?ml|toml|xml|csv|sql|html?|css|sh|pdf|docx?)$/i;

/** The paths a message names with @ that are not there: in a conversation they are only words, but a review needs what it reviews. */
export function missingMentions(text: string, workspace: Workspace): string[] {
  const found = findMentions(text, workspace, undefined).map((m) => m.text);
  const missing = new Set<string>();
  for (const m of text.matchAll(TOKEN)) {
    let raw = m[1] ?? m[3]!;
    if (m[1] === undefined) while (TRAILING.test(raw)) raw = raw.slice(0, -1);
    const path = raw.replace(LINES, "");
    // @server:uri is a resource, and @scope/package a package
    if (path.includes(":") || !(FILE_NAME.test(path) || /^(?:~|\.{1,2})?\/./.test(path) || /^[^@]+\/$/.test(path))) continue;
    if (!found.some((f) => m[0].startsWith(f)) && !there(workspace, path)) missing.add(path);
  }
  return [...missing];
}

/** @"my file.txt"#L3-5: the lines after the quotes. */
function quotedLines(path: string, suffix: string): Mention {
  const m = LINES.exec(suffix)!;
  const from = Math.max(1, Number(m[1]));
  return { text: `@"${path}"${suffix}`, path, lines: { from, to: Math.max(from, Number(m[2] ?? m[1])) } };
}

/** Whether a text may name a resource (@server:…): the MCP servers have to be up before it is read. */
export const mayNameResource = (text: string): boolean => [...text.matchAll(TOKEN)].some((m) => (m[1] ?? m[3]!).indexOf(":") > 0);

const NOT_READY: Record<McpState, string> = {
  connected: "",
  connecting: "is still starting",
  failed: "is not connected",
  "needs-login": "asks for a sign-in (/mcp, or kli mcp login)",
  disabled: "is turned off in the config",
  unapproved: "is in this folder's .mcp.json and was not approved yet (/mcp, or kli mcp approve)",
  declined: "is in this folder's .mcp.json and was not approved (/mcp, or kli mcp approve)",
};

/** Fails when the person stops (Esc); never ends otherwise. */
const stopped = (signal?: AbortSignal) => new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }));

/** What a refusal or a failure says, in one line for the person. */
function whyNot(m: Mention, r: ToolResult, workspace: Workspace): string {
  if (r.refused) return `you did not let Kli read ${m.text}`;
  if (!r.denied) return r.output;
  // with no one to ask (kli -p), how it goes through
  if (m.resource) return r.output;
  return `${m.text} ${workspace.where(m.path).inside ? "leads" : "is"} outside the working folder, and there is no terminal to ask you: run kli in its folder${m.folder ? "" : `, or pipe it in (cat ${workspace.where(m.path).shown} | kli "…")`}`;
}

/**
 * Reads what a message mentions. Undefined when it mentions nothing. A file that cannot be shown (a binary one) is
 * said to the model; one the person refuses, and a resource its server does not give, stop the message (`problem`).
 */
export async function readMentions(text: string, workspace: Workspace, signal?: AbortSignal, onRead?: (m: Mention) => void): Promise<Mentioned | undefined> {
  // a resource is known only once its server is up
  if (workspace.mcp && mayNameResource(text)) await Promise.race([workspace.mcp.ready(), stopped(signal)]);
  const mentions = findMentions(text, workspace);
  if (!mentions.length) return undefined;
  const parts: string[] = [];
  const items: Mentioned["items"] = [];
  const stop = (m: Mention, problem: string): Mentioned => ({ text: "", items: [...items, { what: m.text, ok: false, summary: problem }], problem });
  for (const m of mentions) {
    signal?.throwIfAborted();
    onRead?.(m);
    if (m.resource) {
      const { server, uri } = m.resource;
      const s = workspace.mcp!.list().find((x) => x.name === server)!;
      if (s.state !== "connected") return stop(m, `the MCP server ${server} ${NOT_READY[s.state]}${s.why ? `: ${s.why}` : ""}`);
      if (workspace.mode === "plan") return stop(m, "plan mode reads nothing from MCP servers (shift+tab leaves it)");
      if (!workspace.mcp!.offersResources(server)) return stop(m, `the MCP server ${server} has no resources`);
      const r = await workspace.run({ id: "mention", name: READ_RESOURCE, input: { server, uri } }, signal);
      signal?.throwIfAborted();
      if (!r.ok) return stop(m, whyNot(m, r, workspace));
      items.push({ what: m.text, ok: true, summary: r.summary });
      parts.push(`<resource server="${server}" uri="${uri}">\n${r.output}\n</resource>`);
      continue;
    }
    const { shown } = workspace.where(m.path);
    if (m.folder) {
      const r = await workspace.run({ id: "mention", name: "Glob", input: { pattern: "*", path: m.path } }, signal);
      signal?.throwIfAborted();
      if (!r.ok) return stop(m, whyNot(m, r, workspace));
      items.push({ what: m.text, ok: true, summary: r.summary });
      parts.push(`<folder path="${shown}">\n${r.output}\n</folder>`);
      continue;
    }
    const range = m.lines && { offset: m.lines.from, limit: m.lines.to - m.lines.from + 1 };
    const r = await workspace.run({ id: "mention", name: "Read", input: { file_path: m.path, max_chars: MENTION_MAX, ...range } }, signal);
    signal?.throwIfAborted();
    if (r.refused || r.denied) return stop(m, whyNot(m, r, workspace));
    items.push({ what: m.text, ok: r.ok, summary: r.ok ? r.summary : `not read: ${r.summary}` });
    parts.push(`<file path="${shown}"${m.lines ? ` lines="${m.lines.from}-${m.lines.to}"` : ""}>\n${r.output}\n</file>`);
  }
  const many = mentions.length > 1;
  return { text: `The person mentioned ${many ? "these" : "this"} in the message below, and Kli read ${many ? "them" : "it"} just now:\n\n${parts.join("\n\n")}`, items };
}

/**
 * The person's words without the @ of what Kli has read: it did its job. A CLI (Claude Code) reads by itself every @ it
 * finds in a prompt, so the same file went twice, and again on each turn after. One that was not read keeps its @.
 */
export function withoutAt(text: string, mentioned?: Mentioned): string {
  const read = (mentioned?.items ?? []).filter((i) => i.ok).map((i) => i.what);
  if (!read.length) return text;
  return text.replace(TOKEN, (word) => {
    const punctuation = (rest: string): boolean => !rest || (TRAILING.test(rest) && punctuation(rest.slice(0, -1)));
    return read.some((what) => word.startsWith(what) && punctuation(word.slice(what.length))) ? word.slice(1) : word;
  });
}

/** A message with what its mentions gave before it, as the model gets it. */
export const withMentions = (text: string, mentioned?: Mentioned): string => (mentioned?.text ? `<note from="kli">\n${mentioned.text}\n</note>\n\n${withoutAt(text, mentioned)}` : text);
