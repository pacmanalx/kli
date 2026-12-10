import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { mcpServerProblems } from "../config.ts";
import { cutMiddle } from "../jobs.ts";
import type { ToolSpec } from "../providers/provider.ts";
import { secret } from "../secrets.ts";
import type { TraceSink } from "../trace.ts";
import type { McpServerConfig } from "../types.ts";
import { McpClient, type McpCallResult, type McpTool } from "./client.ts";
import { accessToken, login, type LoginHooks, type OAuthOptions } from "./oauth.ts";
import { McpStore } from "./store.ts";
import { HttpTransport, McpAuthError, McpSessionGone, StdioTransport, type Transport } from "./transport.ts";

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

/** A name the model's APIs all take: letters, digits, _ and -, at most 64 characters. */
function toolName(server: string, tool: string, taken: Set<string>): string {
  const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "_");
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
  const parts: string[] = [];
  for (const c of r.content ?? []) {
    if (c.type === "text" && typeof c.text === "string") parts.push(c.text);
    else if (c.type === "image" || c.type === "audio") parts.push(`[${c.type} (${c.mimeType ?? "unknown type"}) left out: Kli works with text only]`);
    else if (c.type === "resource_link") parts.push(`[resource: ${c.name ?? ""} ${c.uri ?? ""}]`.replace(/\s+\]/, "]"));
    else if (c.type === "resource" && c.resource) parts.push(typeof c.resource.text === "string" ? c.resource.text : `[resource ${c.resource.uri ?? ""} (${c.resource.mimeType ?? "binary"}) left out: Kli works with text only]`);
  }
  if (!parts.length && r.structuredContent !== undefined) parts.push(JSON.stringify(r.structuredContent, null, 2));
  return parts.join("\n");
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

export class McpHub {
  readonly store: McpStore;
  /** Something changed (a server connected, failed, its tools changed): the screen draws again. */
  onChange?: () => void;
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
    if (missing.length) throw new Error(`needs ${[...new Set(missing)].join(", ")}: put ${missing.length > 1 ? "them" : "it"} in ~/.kli/.env (or the environment)`);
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
      try {
        client = new McpClient(this.transport(e), this.options.root, this.options.version);
        const c = client;
        c.onToolsChanged = () => this.changed();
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
        if (c.transport instanceof HttpTransport) c.transport.listen();
        e.client = c;
        e.state = "connected";
        e.ms = Math.round(performance.now() - t0);
        this.options.trace?.record({ type: "mcp", server: e.name, ok: true, ms: e.ms, tools: c.tools.length });
      } catch (err) {
        await client?.close().catch(() => {});
        e.ms = Math.round(performance.now() - t0);
        if (err instanceof McpAuthError) {
          e.state = "needs-login";
          e.challenge = err.challenge;
          e.why = `${err.message}: sign in with /mcp, or kli mcp login ${e.name}`;
        } else {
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
    if (!this.isHttp(e.config)) throw new Error(`${name} runs on this machine (stdio): it signs in by itself`);
    if (this.hasAuthHeader(e.config)) throw new Error(`${name} sends its key in "headers": no sign-in to do`);
    await login(this.urlOf(e), this.oauthOf(e), this.store, hooks, e.challenge);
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
    if (!e) throw new Error(`there is no MCP server "${name}"${this.entries.size ? ` (there is ${[...this.entries.keys()].join(", ")})` : ""}`);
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
    const t = this.table().get(name);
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
    const t = this.table().get(name);
    if (!t) return { ok: false, output: `There is no MCP tool called ${name}.`, summary: "unknown tool" };
    const e = this.entries.get(t.server)!;
    if (!e.client) return { ok: false, output: `The MCP server ${t.server} is not connected${e.why ? `: ${e.why}` : ""}.`, summary: `${t.server} is not connected` };
    const progress = onOutput && ((message: string) => onOutput(message + "\n"));
    let r: McpCallResult;
    try {
      r = await e.client.call(t.tool.name, input, signal, progress);
    } catch (err) {
      if (err instanceof McpSessionGone) {
        await this.reconnect(t.server);
        if (!e.client) return { ok: false, output: `The MCP server ${t.server} went away: ${e.why ?? "it did not connect again"}.`, summary: `${t.server} went away` };
        r = await e.client.call(t.tool.name, input, signal, progress);
      } else if (err instanceof McpAuthError) {
        e.state = "needs-login";
        e.challenge = err.challenge;
        e.why = `${err.message}: sign in with /mcp, or kli mcp login ${e.name}`;
        this.changed();
        return { ok: false, output: `The MCP server ${t.server} asks for a sign-in: the person signs in with /mcp (or kli mcp login ${t.server}).`, summary: "needs a sign-in" };
      } else throw err;
    }
    const text = resultText(r);
    const output = cutMiddle(text, MAX_OUTPUT);
    if (r.isError) return { ok: false, output: output || "The tool failed and said nothing.", summary: `error: ${(text.split("\n").find((l) => l.trim()) ?? "no message").trim().slice(0, 80)}` };
    const n = text ? text.split("\n").length : 0;
    return { ok: true, output: output || "(no output)", summary: n ? lines(n) : "no output" };
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.entries.values()].map((e) => e.client?.close().catch(() => {})));
    for (const e of this.entries.values()) e.client = undefined;
  }
}
