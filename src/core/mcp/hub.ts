import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { mcpServerProblems } from "../config.ts";
import { cutMiddle } from "../jobs.ts";
import type { ToolSpec } from "../providers/provider.ts";
import { secret } from "../secrets.ts";
import type { TraceSink } from "../trace.ts";
import { ConfigError, type McpServerConfig } from "../types.ts";
import { McpClient, McpError, type McpCallResult, type McpContent, type McpPrompt, type McpPromptResult, type McpResource, type McpResourceContents, type McpResourceTemplate, type McpTool } from "./client.ts";
import { elicitRequest, requiredPages, type ElicitAnswer, type Elicitor, type ElicitPage, type ElicitRequest } from "./elicit.ts";
import { accessToken, isGoogle, login, type LoginHooks, type OAuthOptions } from "./oauth.ts";
import { McpStore } from "./store.ts";
import { HttpTransport, McpAuthError, McpHttpError, McpSessionGone, StdioTransport, type Transport } from "./transport.ts";

/**
 * The MCP servers of a session: the config's and the approved ones of the folder's .mcp.json. They start together,
 * at the start of the session; each tool of theirs goes to the model as mcp__<server>__<tool>, and a call goes to
 * the server that has it. Starting has a limit (a server that never answers does not hold the session); a call has
 * none: only Esc stops it, as everything else in Kli.
 */

export type McpState = "connecting" | "connected" | "failed" | "needs-login" | "disabled" | "unapproved" | "declined";

export interface McpServerStatus {
  name: string;
  /** The config, or the folder's .mcp.json. */
  from: "config" | "project";
  transport: "stdio" | "http";
  /** The command line, or the address. */
  where: string;
  state: McpState;
  why?: string;
  tools: McpTool[];
  resources: McpResource[];
  /** The addresses with blanks of the resources it makes as they are asked for. */
  templates: McpResourceTemplate[];
  prompts: McpPrompt[];
  ms?: number;
  /** It signs in with OAuth and has a sign-in kept. */
  signedIn?: boolean;
  /** The server's instructions (initialize). */
  instructions?: string;
}

/** How long a server has to start and answer initialize (MCP_TIMEOUT, in ms, as in Claude Code, or KLI_MCP_TIMEOUT). */
export const STARTUP_MS = 30_000;
const startupMs = () => Number(process.env.KLI_MCP_TIMEOUT ?? process.env.MCP_TIMEOUT) || STARTUP_MS;
/** What goes back to the model from a call, at most, as with Bash: the middle is cut. */
const MAX_OUTPUT = 30_000;

/** ${VAR} and ${VAR:-default} in a value, from the environment or ~/.kli/.env. */
export function expand(value: string, missing: string[]): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, name: string, fallback?: string) => {
    const v = secret(name) ?? fallback;
    if (v === undefined) missing.push(name);
    return v ?? "";
  });
}

/** Letters, digits, _ and -: what every model's API takes in a tool's name, and what a /command can be typed with. */
const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "_");

/** A name the model's APIs all take: letters, digits, _ and -, at most 64 characters. */
function toolName(server: string, tool: string, taken: Set<string>): string {
  let name = `mcp__${safe(server)}__${safe(tool)}`;
  if (name.length > 64 || taken.has(name)) name = `${name.slice(0, 55)}_${createHash("sha256").update(`${server}/${tool}`).digest("hex").slice(0, 8)}`;
  return name;
}

/** The .mcp.json of a folder: its servers, or why it cannot be read. */
export function projectServers(root: string): { servers: Record<string, McpServerConfig>; error?: string } {
  const path = join(root, ".mcp.json");
  if (!existsSync(path)) return { servers: {} };
  try {
    const j = JSON.parse(readFileSync(path, "utf8")) as { mcpServers?: Record<string, McpServerConfig> };
    if (!j || typeof j !== "object" || (j.mcpServers !== undefined && (typeof j.mcpServers !== "object" || Array.isArray(j.mcpServers)))) return { servers: {}, error: '.mcp.json: "mcpServers" is an object: name → server' };
    return { servers: j.mcpServers ?? {} };
  } catch (e) {
    return { servers: {}, error: `.mcp.json: ${(e as Error).message}` };
  }
}

/** The text of what a tool returned, for the model: images and other media are said, not sent (Kli is text only). */
export function resultText(r: McpCallResult): string {
  const parts = (r.content ?? []).map(contentText).filter((t): t is string => t !== undefined);
  if (!parts.length && r.structuredContent !== undefined) parts.push(JSON.stringify(r.structuredContent, null, 2));
  return parts.join("\n");
}

/** One piece of content as text: images and other media are said, not sent. */
function contentText(c: McpContent): string | undefined {
  if (!c || typeof c !== "object") return undefined;
  if (c.type === "text" && typeof c.text === "string") return c.text;
  if (c.type === "image" || c.type === "audio") return `[${c.type} (${c.mimeType ?? "unknown type"}) left out: Kli works with text only]`;
  if (c.type === "resource_link") return `[resource: ${c.name ?? ""} ${c.uri ?? ""}]`.replace(/\s+\]/, "]");
  if (c.type === "resource" && c.resource) return typeof c.resource.text === "string" ? c.resource.text : `[resource ${c.resource.uri ?? ""} (${c.resource.mimeType ?? "binary"}) left out: Kli works with text only]`;
  return undefined;
}

/**
 * What a resource has, for the model: the text of the one piece as it is; several pieces each in its own
 * <resource uri="…">; a blob is said, not sent (Kli works with text only).
 */
export function contentsText(contents: McpResourceContents[]): string {
  const body = (c: McpResourceContents) => (typeof c.text === "string" ? c.text : `[${c.blob !== undefined ? "binary content" : "content"} (${c.mimeType ?? "unknown type"}) left out: Kli works with text only]`);
  if (contents.length === 1) return body(contents[0]!);
  return contents.map((c) => `<resource uri="${c.uri}"${c.mimeType ? ` mimeType="${c.mimeType}"` : ""}>\n${body(c)}\n</resource>`).join("\n");
}

/** A prompt's messages as one message from the person: their texts in order, media said and not sent. */
export function promptText(r: McpPromptResult): string {
  return r.messages
    .map((m) => contentText(m.content))
    .filter((t): t is string => !!t?.trim())
    .join("\n\n");
}

/** The tools that list and read the resources of the servers, as Claude Code has them (not the server's own). */
export const LIST_RESOURCES = "ListMcpResourcesTool";
export const READ_RESOURCE = "ReadMcpResourceTool";

const RESOURCE_SPECS: ToolSpec[] = [
  {
    name: LIST_RESOURCES,
    description:
      "Lists the resources of the MCP servers connected: what a server lets be read by its address (a document, a record, a page), each with its server, uri, name and type, and the templates of addresses (uriTemplate) a server fills in as asked. Read one with ReadMcpResourceTool.",
    parameters: { type: "object", properties: { server: { type: "string", description: "Only this MCP server's resources (default: every server's)" } }, required: [] },
  },
  {
    name: READ_RESOURCE,
    description: "Reads a resource of an MCP server, by the server's name and the resource's uri (from ListMcpResourcesTool, or a template's uri filled in).",
    parameters: { type: "object", properties: { server: { type: "string", description: "The MCP server's name" }, uri: { type: "string", description: "The resource's uri" } }, required: ["server", "uri"] },
  },
];

/** A prompt of a server as the person types it: /mcp__<server>__<prompt> (or /<server>:<prompt>), then its arguments. */
export interface McpPromptCommand {
  /** mcp__<server>__<prompt>, without the slash. */
  command: string;
  server: string;
  prompt: McpPrompt;
}

/** The command of a server's prompt, without the slash: mcp__<server>__<prompt>, with what cannot be typed as _. */
export const promptCommand = (server: string, prompt: string) => `mcp__${safe(server)}__${safe(prompt)}`;

/** How a prompt is typed: /mcp__docs__review <file> [focus]. */
export function promptUsage(p: McpPromptCommand): string {
  const args = (p.prompt.arguments ?? []).filter((a) => a && typeof a.name === "string").map((a) => (a.required ? `<${a.name}>` : `[${a.name}]`));
  return [`/${p.command}`, ...args].join(" ");
}

/**
 * The words after a prompt's command, as its arguments, in the order the server lists them: a word each, or "words in
 * quotes"; with more words than arguments, the last one takes the rest of the line. A required one missing is an
 * error, with how the prompt is typed.
 */
export function promptArguments(p: McpPromptCommand, rest: string): Record<string, string> {
  const names = (p.prompt.arguments ?? []).filter((a) => a && typeof a.name === "string");
  const words: { text: string; at: number }[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  for (let m; (m = re.exec(rest)); ) words.push({ text: m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : (m[2] ?? m[3]!), at: m.index });
  if (!names.length && words.length) throw new Error(`/${p.command} takes no arguments`);
  const args: Record<string, string> = {};
  names.forEach((a, i) => {
    const w = words[i];
    if (!w) return;
    args[a.name] = i === names.length - 1 && words.length > names.length ? rest.slice(w.at).trim() : w.text;
  });
  const missing = names.filter((a) => a.required && !(a.name in args));
  if (missing.length) throw new Error(`/${p.command} needs ${missing.map((a) => a.name).join(" and ")}: ${promptUsage(p)}`);
  return args;
}

/**
 * Why a server refused the sign-in Kli has. Google's MCP servers answer a bare invalid_token both when the OAuth client
 * is not marked for an AI agent and when the client's project has not turned on the server's API (its host's name).
 */
export function refusedWhy(message: string, serverUrl: string, tokenEndpoint: string | undefined): string {
  if (tokenEndpoint && isGoogle(tokenEndpoint))
    return `${message}: Google does so when the OAuth client is not marked "Use this client for an AI-powered agent", or when its project has not turned on ${new URL(serverUrl).hostname}`;
  return `${message}: signing in again would not help`;
}

const lines = (n: number) => `${n} line${n === 1 ? "" : "s"}`;

interface Entry {
  name: string;
  from: "config" | "project";
  config: McpServerConfig;
  state: McpState;
  why?: string;
  ms?: number;
  client?: McpClient;
  /** What the server's 401 said: where it signs in. */
  challenge?: string;
  /** The connection being made, so a second ask waits for it. */
  connecting?: Promise<void>;
  /** It refused "elicitation" with its modes by name, and took it bare (forms alone). */
  bare?: boolean;
}

export interface HubOptions {
  root: string;
  /** Kli's version, for initialize. */
  version: string;
  servers?: Record<string, McpServerConfig>;
  /** The folder's .mcp.json (read from `root` when not given). */
  project?: Record<string, McpServerConfig>;
  store?: McpStore;
  trace?: TraceSink;
}

/** The server answered initialize with an error of its own (not a sign-in, nor silence). */
const refusedHandshake = (err: Error) => err instanceof McpError || (err instanceof McpHttpError && (err.status === 400 || err.status >= 500));

/** A resource as the model lists it: without its icons, which are pictures for a screen, and the server's own notes. */
const forModel = (r: McpResource | McpResourceTemplate): object => Object.fromEntries(Object.entries(r).filter(([k]) => k !== "icons" && k !== "_meta"));

/** What to do about the ${VAR}s of a server that nothing fills in. */
const needs = (missing: string[]) => `needs ${[...new Set(missing)].join(", ")}: put ${new Set(missing).size > 1 ? "them" : "it"} in ~/.kli/.env (or the environment)`;

export class McpHub {
  readonly store: McpStore;
  /** Something changed (a server connected, failed, its tools changed): the screen draws again. */
  onChange?: () => void;
  /** The screen that puts the servers' questions to the person; without one (kli -p, kli run), each is declined. */
  elicitor?: Elicitor;
  /** A question declined because there is no screen to put it on. */
  onUnasked?: (request: ElicitRequest) => void;
  /** The pages the person has open for a call that waits for them, by server and id: aborted when the server says one is done. */
  private readonly pages = new Map<string, AbortController>();
  /** Why the folder's .mcp.json could not be read. */
  readonly projectError?: string;
  private readonly entries = new Map<string, Entry>();
  private names = new Map<string, { server: string; tool: McpTool }>();
  private started: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(private readonly options: HubOptions) {
    this.store = options.store ?? new McpStore();
    const read = options.project ? { servers: options.project } : projectServers(options.root);
    this.projectError = read.error;
    for (const [name, config] of Object.entries(options.servers ?? {})) this.entries.set(name, { name, from: "config", config, state: config.disabled ? "disabled" : "connecting" });
    // as in Claude Code, a server of the folder's takes the place of the person's one with the same name, once approved
    for (const [name, config] of Object.entries(read.servers)) {
      const problems = mcpServerProblems(name, config);
      if (problems.length) {
        if (!this.entries.has(name)) this.entries.set(name, { name, from: "project", config, state: "failed", why: `.mcp.json: ${problems.join("; ")}` });
        continue;
      }
      const approval = this.store.approval(options.root, name, config);
      if (approval !== "yes" && this.entries.has(name)) continue;
      this.entries.set(name, { name, from: "project", config, state: config.disabled ? "disabled" : approval === "yes" ? "connecting" : approval === "no" ? "declined" : "unapproved" });
    }
  }

  /** Whether there is any server at all (a hub with none is not made). */
  get size(): number {
    return this.entries.size;
  }

  /** Starts every server that may start; `ready()` waits for them. */
  start(): void {
    const going = [...this.entries.values()].filter((e) => e.state === "connecting").map((e) => this.connect(e));
    this.started = Promise.allSettled(going);
  }

  /** Every server started has connected or failed. */
  async ready(): Promise<void> {
    await this.started;
  }

  /** The servers of the folder's .mcp.json the person was not asked about yet. */
  unapproved(): McpServerStatus[] {
    return this.list().filter((s) => s.state === "unapproved");
  }

  list(): McpServerStatus[] {
    return [...this.entries.values()].map((e) => {
      const http = this.isHttp(e.config);
      return {
        name: e.name,
        from: e.from,
        transport: http ? "http" : "stdio",
        where: http ? (e.config.url ?? "") : [e.config.command ?? "", ...(e.config.args ?? [])].join(" "),
        state: e.state,
        ...(e.why && { why: e.why }),
        tools: e.client?.tools ?? [],
        resources: e.client?.resources ?? [],
        templates: e.client?.templates ?? [],
        prompts: e.client?.prompts ?? [],
        ...(e.ms !== undefined && { ms: e.ms }),
        ...(http && !this.hasAuthHeader(e.config) && this.store.auth(this.urlOf(e))?.tokens && { signedIn: true }),
        ...(e.client?.info?.instructions && { instructions: e.client.info.instructions }),
      };
    });
  }

  private isHttp(c: McpServerConfig): boolean {
    return c.type === "http" || (!c.command && !!c.url);
  }

  private hasAuthHeader(c: McpServerConfig): boolean {
    return Object.keys(c.headers ?? {}).some((k) => k.toLowerCase() === "authorization");
  }

  private urlOf(e: Entry): string {
    return expand(e.config.url ?? "", []);
  }

  private oauthOf(e: Entry): OAuthOptions {
    const o = e.config.oauth ?? {};
    const secretValue = o.clientSecretEnv ? secret(o.clientSecretEnv) : undefined;
    return { ...(o.clientId && { clientId: expand(o.clientId, []) }), ...(secretValue && { clientSecret: secretValue }), ...(o.scopes && { scopes: o.scopes }), ...(o.callbackPort && { callbackPort: o.callbackPort }) };
  }

  /** The transport of a server, with its ${VAR}s filled in (a missing one is the server's failure). */
  private transport(e: Entry): Transport {
    const c = e.config;
    const missing: string[] = [];
    let t: Transport;
    if (this.isHttp(c)) {
      const url = expand(c.url ?? "", missing);
      const headers = Object.fromEntries(Object.entries(c.headers ?? {}).map(([k, v]) => [k, expand(String(v), missing)]));
      const oauth = this.oauthOf(e);
      const auth = this.hasAuthHeader(c)
        ? undefined
        : { token: () => accessToken(url, oauth, this.store), renew: async () => !!(await accessToken(url, oauth, this.store, true)) };
      t = new HttpTransport(url, headers, auth);
    } else {
      const argv = [expand(c.command ?? "", missing), ...(c.args ?? []).map((a) => expand(String(a), missing))];
      const env = { ...process.env, ...Object.fromEntries(Object.entries(c.env ?? {}).map(([k, v]) => [k, expand(String(v), missing)])) };
      t = new StdioTransport(argv, this.options.root, env);
    }
    if (missing.length) throw new Error(needs(missing));
    return t;
  }

  private changed(): void {
    this.names = new Map();
    this.onChange?.();
  }

  private connect(e: Entry): Promise<void> {
    if (e.connecting) return e.connecting;
    const run = async () => {
      e.state = "connecting";
      e.why = undefined;
      e.challenge = undefined;
      this.changed();
      const t0 = performance.now();
      const limit = startupMs();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), limit);
      let client: McpClient | undefined;
      const open = async (bare: boolean) => {
        client = new McpClient(this.transport(e), this.options.root, this.options.version, bare);
        const c = client;
        c.onListChanged = () => this.changed();
        c.onElicit = (params, signal) => this.elicit(e, params, signal);
        c.onPageDone = (id) => this.pages.get(`${e.name}/${id}`)?.abort();
        c.onClose = (why) => {
          if (e.client !== c || this.closed) return;
          e.client = undefined;
          e.state = "failed";
          e.why = `it stopped: ${why}`;
          this.options.trace?.record({ type: "mcp", server: e.name, ok: false, ms: 0, error: e.why });
          this.changed();
        };
        await c.connect(controller.signal).catch((err: Error) => {
          throw controller.signal.aborted ? new Error(`it did not answer in ${Math.round(limit / 1000)} s`) : err;
        });
        return c;
      };
      try {
        // a server that cannot read the modes of elicitation refuses the whole handshake (Java's SDK up to 0.17.0)
        const c = await open(!!e.bare).catch(async (err: Error) => {
          if (e.bare || !refusedHandshake(err)) throw err;
          await client?.close().catch(() => {});
          const again = await open(true).catch(() => {
            throw err; // it was not that: what it said first is why
          });
          e.bare = true;
          return again;
        });
        if (c.transport instanceof HttpTransport) c.transport.listen();
        e.client = c;
        e.state = "connected";
        e.ms = Math.round(performance.now() - t0);
        this.options.trace?.record({ type: "mcp", server: e.name, ok: true, ms: e.ms, tools: c.tools.length });
      } catch (err) {
        await client?.close().catch(() => {});
        e.ms = Math.round(performance.now() - t0);
        if (err instanceof McpAuthError) this.authFailed(e, err);
        else {
          e.state = "failed";
          e.why = (err as Error).message;
        }
        this.options.trace?.record({ type: "mcp", server: e.name, ok: false, ms: e.ms, error: e.why });
      } finally {
        clearTimeout(timer);
        e.connecting = undefined;
        this.changed();
      }
    };
    e.connecting = run();
    return e.connecting;
  }

  /** Stops a server and starts it again (or starts one that failed). */
  async reconnect(name: string): Promise<McpServerStatus> {
    const e = this.entry(name);
    if (e.state === "unapproved" || e.state === "declined") throw new Error(`${name} is in this folder's .mcp.json and was not approved`);
    const old = e.client;
    e.client = undefined;
    await old?.close().catch(() => {});
    await this.connect(e);
    return this.list().find((s) => s.name === name)!;
  }

  /** Says yes to a server of the folder's .mcp.json, kept for the next sessions, and starts it. */
  async approve(name: string): Promise<void> {
    const e = this.entry(name);
    this.store.approve(this.options.root, name, e.config);
    e.state = e.config.disabled ? "disabled" : "connecting";
    if (e.state === "connecting") await this.connect(e);
  }

  /** Says no to a server of the folder's .mcp.json: it is not asked about again. */
  decline(name: string): void {
    const e = this.entry(name);
    this.store.decline(this.options.root, name);
    e.state = "declined";
    this.changed();
  }

  /** Signs in to a server that asks for it (the browser opens), then connects to it. */
  async login(name: string, hooks: LoginHooks): Promise<McpServerStatus> {
    const e = this.entry(name);
    if (!this.isHttp(e.config)) throw new ConfigError(`${name} runs on this machine (stdio): it signs in by itself`);
    if (this.hasAuthHeader(e.config)) throw new ConfigError(`${name} sends its key in "headers": no sign-in to do`);
    const missing: string[] = [];
    const url = expand(e.config.url ?? "", missing);
    if (missing.length) throw new ConfigError(`${name} ${needs(missing)}`);
    await login(url, this.oauthOf(e), this.store, hooks, e.challenge);
    return this.reconnect(name);
  }

  /** Forgets a server's sign-in (the client it registered stays, for the next one). */
  async logout(name: string): Promise<void> {
    const e = this.entry(name);
    const url = this.urlOf(e);
    const record = this.store.auth(url);
    if (record) this.store.setAuth(url, { ...record, tokens: undefined });
    await e.client?.close().catch(() => {});
    e.client = undefined;
    e.state = "needs-login";
    e.why = `signed out: sign in with /mcp, or kli mcp login ${name}`;
    this.changed();
  }

  private entry(name: string): Entry {
    const e = this.entries.get(name);
    if (!e) throw new ConfigError(`there is no MCP server "${name}"${this.entries.size ? ` (there is ${[...this.entries.keys()].join(", ")})` : ""}`);
    return e;
  }

  private table(): Map<string, { server: string; tool: McpTool }> {
    if (this.names.size || ![...this.entries.values()].some((e) => e.client?.tools.length)) return this.names;
    const taken = new Set<string>();
    for (const e of this.entries.values())
      for (const tool of e.client?.tools ?? []) {
        const name = toolName(e.name, tool.name, taken);
        taken.add(name);
        this.names.set(name, { server: e.name, tool });
      }
    return this.names;
  }

  /**
   * The tool behind a name the model used: its whole name (mcp__<server>__<tool>), or the server's own name for it
   * when only one server has a tool called so (the servers' instructions name their tools so: list_spaces).
   */
  private lookup(name: string): { server: string; tool: McpTool } | undefined {
    const table = this.table();
    const whole = table.get(name);
    if (whole) return whole;
    const same = this.sameShort(name);
    return same.length === 1 ? table.get(same[0]!) : undefined;
  }

  /** The whole names of the tools whose own name is `name` (with a character no API takes as _, as in the whole name). */
  sameShort(name: string): string[] {
    return [...this.table()].filter(([, t]) => t.tool.name === name || safe(t.tool.name) === name).map(([whole]) => whole);
  }

  /** The tools of the servers connected, as the model gets them; the schema is the server's, whole (`json`). */
  specs(): ToolSpec[] {
    return [...this.table()].map(([name, { server, tool }]) => ({
      name,
      description: [tool.description ?? tool.title ?? "", `(MCP server ${server}, tool ${tool.name})`].filter(Boolean).join(" "),
      parameters: tool.inputSchema && typeof tool.inputSchema === "object" ? { type: "object", ...tool.inputSchema } : { type: "object", properties: {} },
      json: true,
    }));
  }

  /** The server and the tool behind a name the model used. */
  target(name: string): { server: string; tool: string } | undefined {
    const t = this.lookup(name);
    return t && { server: t.server, tool: t.tool.name };
  }

  /** The servers connected and their instructions, for the model's system prompt. */
  connected(): { name: string; instructions?: string }[] {
    return [...this.entries.values()].filter((e) => e.client).map((e) => ({ name: e.name, ...(e.client!.info?.instructions && { instructions: e.client!.info.instructions }) }));
  }

  /** The config says this tool runs without asking: in "allow", by name, or "*". */
  allows(server: string, tool: string): boolean {
    const allow = this.entries.get(server)?.config.allow ?? [];
    return allow.includes("*") || allow.includes(tool);
  }

  /** As the screen shows a call: rag - search (MCP)(query: "kli", limit: 3). */
  label(name: string, input: Record<string, unknown>): string {
    const t = this.target(name);
    const args = Object.entries(input)
      .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
      .join(", ");
    const shown = args.length > 80 ? args.slice(0, 79) + "…" : args;
    return `${t ? `${t.server} - ${t.tool}` : name} (MCP)(${shown})`;
  }

  /**
   * Calls the tool: its text for the model, cut in the middle as Bash's is; an error of the tool (isError) or of the
   * server is a failed call. A server over HTTP that forgot the session gets a new one, and the call goes once more.
   */
  async call(name: string, input: Record<string, unknown>, signal?: AbortSignal, onOutput?: (chunk: string) => void): Promise<{ ok: boolean; output: string; summary: string }> {
    const t = this.lookup(name);
    if (!t) return { ok: false, output: `There is no MCP tool called ${name}.`, summary: "unknown tool" };
    const progress = onOutput && ((message: string) => onOutput(message + "\n"));
    const got = await this.guarded(this.entries.get(t.server)!, (c) => c.call(t.tool.name, input, signal, progress), signal);
    if ("failed" in got) return got.failed;
    const r: McpCallResult = got.value;
    const text = resultText(r);
    const output = cutMiddle(text, MAX_OUTPUT);
    if (r.isError) return { ok: false, output: output || "The tool failed and said nothing.", summary: `error: ${(text.split("\n").find((l) => l.trim()) ?? "no message").trim().slice(0, 80)}` };
    const n = text ? text.split("\n").length : 0;
    return { ok: true, output: output || "(no output)", summary: n ? lines(n) : "no output" };
  }

  /**
   * Asks a server something: one over HTTP that forgot the session gets a new one, and the question goes once more;
   * one that asks for a sign-in is marked so. Those, and a server not connected, are a failed result for the model;
   * anything else (the server's own error, Esc) is thrown. A question that waits for pages the person has to open goes
   * again once they are done.
   */
  private async guarded<T>(e: Entry, ask: (c: McpClient) => Promise<T>, signal?: AbortSignal): Promise<{ value: T } | { failed: { ok: false; output: string; summary: string } }> {
    if (!e.client) return { failed: { ok: false, output: `The MCP server ${e.name} is not connected${e.why ? `: ${e.why}` : ""}.`, summary: `${e.name} is not connected` } };
    const asked = async () => {
      for (;;)
        try {
          return { value: await ask(e.client!) };
        } catch (err) {
          const pages = requiredPages(e.name, err);
          if (!pages) throw err;
          await this.visit(pages, signal);
          if (!e.client) throw new Error(e.why ?? "it is not connected any more");
        }
    };
    try {
      return await asked();
    } catch (err) {
      if (err instanceof McpSessionGone) {
        await this.reconnect(e.name);
        if (!e.client) return { failed: { ok: false, output: `The MCP server ${e.name} went away: ${e.why ?? "it did not connect again"}.`, summary: `${e.name} went away` } };
        return await asked();
      }
      if (err instanceof McpAuthError) {
        this.authFailed(e, err);
        this.changed();
        if (err.refused) return { failed: { ok: false, output: `The MCP server ${e.name} refused the person's sign-in: ${e.why}.`, summary: "sign-in refused" } };
        return { failed: { ok: false, output: `The MCP server ${e.name} asks for a sign-in: the person signs in with /mcp (or kli mcp login ${e.name}).`, summary: "needs a sign-in" } };
      }
      throw err;
    }
  }

  /** A server's question in the middle of a call: read, put to the person, and kept in the trace (never what was answered). */
  private async elicit(e: Entry, params: unknown, signal: AbortSignal): Promise<ElicitAnswer> {
    let request: ElicitRequest;
    try {
      request = elicitRequest(e.name, params);
    } catch (err) {
      this.options.trace?.record({ type: "elicit", server: e.name, mode: "unknown", action: "refused", ms: 0, error: (err as Error).message });
      throw err;
    }
    return this.put(request, signal);
  }

  private async put(request: ElicitRequest, signal: AbortSignal): Promise<ElicitAnswer> {
    const t0 = performance.now();
    if (!this.elicitor) this.onUnasked?.(request);
    const answer: ElicitAnswer = this.elicitor ? await this.elicitor.ask(request, signal) : { action: "decline" };
    this.options.trace?.record({
      type: "elicit",
      server: request.server,
      mode: request.mode,
      action: answer.action,
      ms: Math.round(performance.now() - t0),
      ...(request.mode === "form" ? { fields: request.fields.map((f) => f.key) } : { host: request.host }),
      content: request.message,
    });
    return answer;
  }

  /**
   * The pages a call waits for (the error -32042): each with the person's yes before it opens, then the wait, which
   * ends when the server says the page is done or the person says so. Without both, the call fails with why.
   */
  private async visit(pages: ElicitPage[], signal?: AbortSignal): Promise<void> {
    const stopped = () => {
      if (signal?.aborted) throw Object.assign(new Error("stopped"), { name: "AbortError" });
    };
    for (const page of pages) {
      const key = `${page.server}/${page.id}`;
      const done = new AbortController();
      const over = signal ? AbortSignal.any([signal, done.signal]) : done.signal;
      this.pages.set(key, done);
      try {
        const answer = await this.put(page, over);
        stopped();
        if (done.signal.aborted) continue;
        if (!this.elicitor) throw new Error(`the person has to open a page first, and there is no terminal to ask: ${page.url}${page.message ? ` (${page.message})` : ""}`);
        if (answer.action !== "accept") throw new Error(`it needs a page opened first (${page.host}), and the person said no`);
        const again = await this.elicitor.wait(page, over);
        stopped();
        if (!again && !done.signal.aborted) throw new Error(`it needs what the person does at ${page.host}, and they gave up on it`);
      } finally {
        this.pages.delete(key);
      }
    }
  }

  /**
   * A server that asks for a sign-in waits for one. One that refused the sign-in Kli has, even renewed, failed: a new
   * sign-in would be refused the same way, and the person learns why (with Google, the two causes it has).
   */
  private authFailed(e: Entry, err: McpAuthError): void {
    if (!err.refused) {
      e.state = "needs-login";
      e.challenge = err.challenge;
      e.why = `${err.message}: sign in with /mcp, or kli mcp login ${e.name}`;
      return;
    }
    const url = this.urlOf(e);
    e.state = "failed";
    e.why = refusedWhy(err.message, url, this.store.auth(url)?.token_endpoint);
  }

  /** Some server connected offers resources: the model gets the tools that list and read them. */
  get hasResources(): boolean {
    return [...this.entries.values()].some((e) => e.client?.hasResources);
  }

  /** ListMcpResourcesTool and ReadMcpResourceTool, while a server connected offers resources. */
  resourceSpecs(): ToolSpec[] {
    return this.hasResources ? RESOURCE_SPECS : [];
  }

  /** Whether there is a server by this name (connected or not). */
  has(server: string): boolean {
    return this.entries.has(server);
  }

  /** A server connected that offers resources. */
  offersResources(server: string): boolean {
    return !!this.entries.get(server)?.client?.hasResources;
  }

  /** The resources a server listed (none while it is not connected). */
  resourcesOf(server: string): McpResource[] {
    return this.entries.get(server)?.client?.resources ?? [];
  }

  /** The servers connected that offer resources (all, or the one named), each asked for its list again. */
  async listResources(server?: string, signal?: AbortSignal): Promise<{ ok: boolean; output: string; summary: string }> {
    const offering = () => [...this.entries.values()].filter((e) => e.client?.hasResources).map((e) => e.name);
    if (server !== undefined && !this.entries.has(server)) return { ok: false, output: `There is no MCP server called ${server}. The servers with resources are ${offering().join(", ") || "none"}.`, summary: "unknown server" };
    const asked = [...this.entries.values()].filter((e) => (server === undefined ? e.client?.hasResources : e.name === server));
    const items: Record<string, unknown>[] = [];
    const problems: string[] = [];
    for (const e of asked) {
      if (e.client && !e.client.hasResources) {
        problems.push(`${e.name} has no resources.`);
        continue;
      }
      try {
        const got = await this.guarded(e, async (c) => (await c.listResources(signal), c));
        if ("failed" in got) {
          problems.push(got.failed.output);
          continue;
        }
        items.push(...[...got.value.resources, ...got.value.templates].map((r) => ({ server: e.name, ...forModel(r) })));
      } catch (err) {
        if ((err as Error).name === "AbortError") throw err;
        problems.push(`The MCP server ${e.name} could not list its resources: ${(err as Error).message}`);
      }
    }
    this.onChange?.();
    if (!items.length) {
      const output = [...problems, ...(problems.length ? [] : ["No resources found. The MCP servers may still have tools."])].join("\n");
      return { ok: !problems.length, output, summary: problems.length ? (problems[0]!.slice(0, 80)) : "no resources" };
    }
    const n = items.filter((i) => "uri" in i).length;
    const t = items.length - n;
    const output = cutMiddle([JSON.stringify(items, null, 2), ...problems].join("\n"), MAX_OUTPUT);
    return { ok: true, output, summary: [n && `${n} resource${n === 1 ? "" : "s"}`, t && `${t} template${t === 1 ? "" : "s"}`].filter(Boolean).join(" and ") };
  }

  /** Reads a resource of a server, by its address: its text for the model, cut in the middle as a tool's is. */
  async readResource(server: string, uri: string, signal?: AbortSignal): Promise<{ ok: boolean; output: string; summary: string }> {
    const e = this.entries.get(server);
    if (!e) return { ok: false, output: `There is no MCP server called ${server}. The servers with resources are ${[...this.entries.values()].filter((x) => x.client?.hasResources).map((x) => x.name).join(", ") || "none"}.`, summary: "unknown server" };
    if (e.client && !e.client.hasResources) return { ok: false, output: `The MCP server ${server} has no resources.`, summary: `${server} has no resources` };
    let got;
    try {
      got = await this.guarded(e, (c) => c.read(uri, signal), signal);
    } catch (err) {
      if ((err as Error).name === "AbortError") throw err;
      return { ok: false, output: `The MCP server ${server} could not read ${uri}: ${(err as Error).message}`, summary: `error: ${(err as Error).message.slice(0, 80)}` };
    }
    if ("failed" in got) return got.failed;
    if (!got.value.length) return { ok: true, output: "(empty)", summary: "empty" };
    const text = contentsText(got.value);
    const n = text ? text.split("\n").length : 0;
    return { ok: true, output: cutMiddle(text, MAX_OUTPUT) || "(empty)", summary: n ? lines(n) : "empty" };
  }

  /** The prompts of the servers connected, as the person types them. */
  prompts(): McpPromptCommand[] {
    return [...this.entries.values()].flatMap((e) => (e.client?.prompts ?? []).map((prompt) => ({ command: promptCommand(e.name, prompt.name), server: e.name, prompt })));
  }

  /** The prompt a /command names: mcp__<server>__<prompt>, or <server>:<prompt> (without the slash). */
  findPrompt(word: string): McpPromptCommand | undefined {
    const all = this.prompts();
    return all.find((p) => p.command === word) ?? all.find((p) => `${p.server}:${p.prompt.name}` === word);
  }

  /** Asks the server for a prompt with its arguments: its messages as the text of one message from the person. */
  async getPrompt(p: McpPromptCommand, args: Record<string, string>, signal?: AbortSignal): Promise<string> {
    const e = this.entry(p.server);
    let got;
    try {
      got = await this.guarded(e, (c) => c.prompt(p.prompt.name, args, signal), signal);
    } catch (err) {
      if ((err as Error).name === "AbortError") throw err;
      throw new Error(`${p.server} could not give the prompt ${p.prompt.name}: ${(err as Error).message}`);
    }
    if ("failed" in got) throw new Error(got.failed.output);
    const text = promptText(got.value);
    if (!text) throw new Error(`${p.server} gave the prompt ${p.prompt.name} with nothing in it`);
    return text;
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.entries.values()].map((e) => e.client?.close().catch(() => {})));
    for (const e of this.entries.values()) e.client = undefined;
  }
}
