import { pathToFileURL } from "node:url";
import type { ElicitAnswer } from "./elicit.ts";
import type { Message, Transport } from "./transport.ts";

/** The newest version of the protocol Kli speaks, and the ones it still takes from a server that answers with them. */
export const PROTOCOL = "2025-11-25";
export const PROTOCOLS = [PROTOCOL, "2025-06-18", "2025-03-26", "2024-11-05"];

export interface McpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  /** What the server says the tool does (read only, destructive…): hints, which the specification says not to trust. */
  annotations?: Record<string, unknown>;
}

/** A piece of what a tool returns: text, an image, a link to a resource or a resource itself. */
export interface McpContent {
  type: string;
  text?: string;
  mimeType?: string;
  uri?: string;
  name?: string;
  resource?: { uri?: string; mimeType?: string; text?: string; blob?: string };
}

/** Something a server lets be read by its address (a file, a row, a page), with what it says it is. */
export interface McpResource {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
  size?: number;
}

/** An address with blanks (RFC 6570), for the resources a server makes as they are asked for. */
export interface McpResourceTemplate {
  uriTemplate: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
}

/** What resources/read gives: each piece is text or a blob (base64). */
export interface McpResourceContents {
  uri: string;
  mimeType?: string;
  text?: string;
  blob?: string;
}

/** A message the server keeps ready, which the person asks for by name, with its arguments (all strings). */
export interface McpPrompt {
  name: string;
  title?: string;
  description?: string;
  arguments?: { name: string; title?: string; description?: string; required?: boolean }[];
}

/** What prompts/get gives: the messages, each with one piece of content (text, an image, a resource…). */
export interface McpPromptResult {
  description?: string;
  messages: { role: "user" | "assistant"; content: McpContent }[];
}

export interface McpCallResult {
  content?: McpContent[];
  structuredContent?: unknown;
  isError?: boolean;
}

/** A JSON-RPC error the server answered with. */
export class McpError extends Error {
  override name = "McpError";
  constructor(
    readonly code: number,
    message: string,
    /** What came with it: the pages to open, in a call that waits for them. */
    readonly data?: unknown,
  ) {
    super(message);
  }
}

const abortError = () => Object.assign(new Error("stopped"), { name: "AbortError" });

type Pending = { resolve: (v: unknown) => void; reject: (e: unknown) => void };

/** What the person or the model asked of the server: only meanwhile may it ask the person something. */
const WORK = new Set(["tools/call", "resources/read", "prompts/get"]);
/** How many questions in a row the person refuses before the rest of that work's are declined without asking. */
const REFUSALS = 3;

/**
 * One server, over its transport: the handshake (initialize, the version both speak, initialized), its tools,
 * resources and prompts (every page of each list, again when it says a list changed), the calls, the reads and the
 * prompts asked for. What the server asks back is answered here: ping, roots (the folder where Kli works) and
 * elicitation (a question to the person, which `onElicit` puts). Kli offers no sampling, so a server does not ask it.
 */
export class McpClient {
  tools: McpTool[] = [];
  resources: McpResource[] = [];
  templates: McpResourceTemplate[] = [];
  prompts: McpPrompt[] = [];
  /** The server's name, version and instructions (initialize). */
  info?: { name?: string; version?: string; instructions?: string };
  /** A list (of tools, resources or prompts) changed, and was read again. */
  onListChanged?: () => void;
  /** The server went away by itself. */
  onClose?: (why: string) => void;
  /** The server asks the person something, during a call; what comes back is its answer, and a McpError a refusal. */
  onElicit?: (params: unknown, signal: AbortSignal) => Promise<ElicitAnswer>;
  /** The server says the page it asked the person to open is done. */
  onPageDone?: (id: string) => void;
  private next = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly progress = new Map<number, (message: string) => void>();
  private capabilities: Record<string, unknown> = {};
  /** How many calls, reads and prompts wait for the server now. */
  private working = 0;
  /** The server's questions still open, by the id it gave each. */
  private readonly questions = new Map<unknown, AbortController>();
  /** How many questions in a row the person refused, in the work going on. */
  private refusals = 0;
  /** Every id the server used in a question: its numbers and Kli's run apart, and can be the same. */
  private readonly theirs = new Set<unknown>();

  constructor(
    readonly transport: Transport,
    private readonly root: string,
    private readonly version: string,
    /** Says only "elicitation": {} (forms alone), for a server that does not take its modes by name. */
    private readonly bare = false,
  ) {}

  async connect(signal?: AbortSignal): Promise<void> {
    await this.transport.open(
      (m) => this.receive(m),
      (why) => this.closed(why),
    );
    const r = (await this.request(
      "initialize",
      { protocolVersion: PROTOCOL, capabilities: { roots: { listChanged: false }, elicitation: this.bare ? {} : { form: {}, url: {} } }, clientInfo: { name: "kli", title: "Kli", version: this.version } },
      signal,
    )) as { protocolVersion?: string; capabilities?: Record<string, unknown>; serverInfo?: { name?: string; version?: string }; instructions?: string };
    if (!r || typeof r.protocolVersion !== "string") throw new Error("its answer to initialize has no protocolVersion");
    if (!PROTOCOLS.includes(r.protocolVersion)) throw new Error(`it speaks MCP ${r.protocolVersion}, and Kli speaks ${PROTOCOLS.join(", ")}`);
    this.transport.protocol = r.protocolVersion;
    this.capabilities = r.capabilities ?? {};
    this.info = { ...r.serverInfo, ...(typeof r.instructions === "string" && r.instructions.trim() && { instructions: r.instructions.trim() }) };
    await this.notify("notifications/initialized");
    await this.listTools(signal);
    // a server whose list of resources or prompts fails still gives its tools: the list stays empty
    await this.listResources(signal).catch(() => {});
    await this.listPrompts(signal).catch(() => {});
  }

  /** The server offers resources (and so the tools that list and read them). */
  get hasResources(): boolean {
    return !!this.capabilities.resources;
  }

  /** Every page of a list (at most 100 pages). */
  private async pages<T>(method: string, key: string, valid: (item: T) => boolean, signal?: AbortSignal): Promise<T[]> {
    const all: T[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 100; page++) {
      const r = (await this.request(method, cursor ? { cursor } : undefined, signal)) as Record<string, unknown> | undefined;
      const items = Array.isArray(r?.[key]) ? (r![key] as T[]) : [];
      all.push(...items.filter((i) => i && typeof i === "object" && valid(i)));
      cursor = typeof r?.nextCursor === "string" && r.nextCursor ? r.nextCursor : undefined;
      if (!cursor) break;
    }
    return all;
  }

  /** Every page of the list of tools (none when the server offers no tools). */
  async listTools(signal?: AbortSignal): Promise<void> {
    this.tools = this.capabilities.tools ? await this.pages<McpTool>("tools/list", "tools", (t) => typeof t.name === "string" && !!t.name, signal) : [];
  }

  /** Its resources and the templates of the ones it makes (none when it offers no resources). */
  async listResources(signal?: AbortSignal): Promise<void> {
    if (!this.capabilities.resources) {
      this.resources = [];
      this.templates = [];
      return;
    }
    this.resources = await this.pages<McpResource>("resources/list", "resources", (r) => typeof r.uri === "string" && !!r.uri, signal);
    // the templates are optional: a server that does not know the method has none
    this.templates = await this.pages<McpResourceTemplate>("resources/templates/list", "resourceTemplates", (t) => typeof t.uriTemplate === "string" && !!t.uriTemplate, signal).catch(() => []);
  }

  /** Its prompts (none when it offers no prompts). */
  async listPrompts(signal?: AbortSignal): Promise<void> {
    this.prompts = this.capabilities.prompts ? await this.pages<McpPrompt>("prompts/list", "prompts", (p) => typeof p.name === "string" && !!p.name, signal) : [];
  }

  /** What a resource has, by its address. */
  async read(uri: string, signal?: AbortSignal): Promise<McpResourceContents[]> {
    const r = (await this.request("resources/read", { uri }, signal)) as { contents?: McpResourceContents[] } | undefined;
    return Array.isArray(r?.contents) ? r.contents.filter((c) => c && typeof c === "object") : [];
  }

  /** A prompt's messages, with its arguments filled in. */
  async prompt(name: string, args: Record<string, string>, signal?: AbortSignal): Promise<McpPromptResult> {
    const r = (await this.request("prompts/get", { name, arguments: args }, signal)) as Partial<McpPromptResult> | undefined;
    return { ...(typeof r?.description === "string" && { description: r.description }), messages: Array.isArray(r?.messages) ? r.messages.filter((m) => m && typeof m === "object" && m.content) : [] };
  }

  /** Calls a tool; what it says of its progress goes to `onProgress`. Stopping it tells the server (cancelled). */
  async call(name: string, args: Record<string, unknown>, signal?: AbortSignal, onProgress?: (message: string) => void): Promise<McpCallResult> {
    const token = this.next;
    if (onProgress) this.progress.set(token, onProgress);
    try {
      return ((await this.request("tools/call", { name, arguments: args, ...(onProgress && { _meta: { progressToken: token } }) }, signal)) ?? {}) as McpCallResult;
    } finally {
      this.progress.delete(token);
    }
  }

  async close(): Promise<void> {
    await this.transport.close();
    this.closed("closed by Kli", false);
  }

  private async request(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) throw abortError();
    const id = this.next++;
    const work = WORK.has(method);
    if (work) this.working++;
    let settle!: Pending;
    const answer = new Promise<unknown>((resolve, reject) => (settle = { resolve, reject }));
    answer.catch(() => {});
    this.pending.set(id, settle);
    const stop = () => {
      if (!this.pending.delete(id)) return;
      settle.reject(abortError());
      if (method !== "initialize") void this.notify("notifications/cancelled", { requestId: id, reason: "the person stopped it" }).catch(() => {});
    };
    signal?.addEventListener("abort", stop, { once: true });
    try {
      await this.transport.send({ jsonrpc: "2.0", id, method, ...(params !== undefined && { params }) }, signal);
      return await answer;
    } catch (e) {
      this.pending.delete(id);
      throw e;
    } finally {
      signal?.removeEventListener("abort", stop);
      // nothing waits for the server any more: a question it left open goes off the screen
      if (work && --this.working === 0) {
        this.refusals = 0;
        for (const q of this.questions.values()) q.abort();
      }
    }
  }

  private async notify(method: string, params?: unknown): Promise<void> {
    await this.transport.send({ jsonrpc: "2.0", method, ...(params !== undefined && { params }) });
  }

  private respond(id: unknown, result: unknown, error?: { code: number; message: string }): void {
    void this.transport.send({ jsonrpc: "2.0", id, ...(error ? { error } : { result }) }).catch(() => {});
  }

  /**
   * A question to the person, and its answer back to the server. One that comes out of nowhere, with nothing asked of
   * the server, is refused: it would take the keys from whoever is typing. One the server gave up on gets no answer.
   * A server that asks again and again after a no is declined by itself, or it would hold the screen.
   */
  private async elicit(id: unknown, params: Record<string, unknown>): Promise<void> {
    this.theirs.add(id);
    const refuse = (message: string) => this.respond(id, undefined, { code: -32602, message });
    if (!this.onElicit || !this.working) return refuse("Kli takes a question to the person only while it waits for a call, a read or a prompt of this server");
    if (this.bare && params.mode === "url") return refuse("Kli did not offer this server the mode url");
    if (this.refusals >= REFUSALS) return this.respond(id, { action: "decline" });
    const question = new AbortController();
    this.questions.set(id, question);
    try {
      const answer = await this.onElicit(params, question.signal);
      // one the server took back was not refused by the person
      if (!question.signal.aborted) this.refusals = answer.action === "accept" ? 0 : this.refusals + 1;
      if (this.questions.has(id)) this.respond(id, answer);
    } catch (e) {
      if (this.questions.has(id)) this.respond(id, undefined, { code: e instanceof McpError ? e.code : -32603, message: (e as Error).message });
    } finally {
      this.questions.delete(id);
    }
  }

  private receive(m: Message): void {
    const method = typeof m.method === "string" ? m.method : undefined;
    if (!method && "id" in m) {
      const p = this.pending.get(m.id as number);
      if (!p) return;
      this.pending.delete(m.id as number);
      const error = m.error as { code?: number; message?: string; data?: unknown } | undefined;
      if (error) p.reject(new McpError(Number(error.code ?? 0), String(error.message ?? "error"), error.data));
      else p.resolve(m.result);
      return;
    }
    if (!method) return;
    const params = (m.params ?? {}) as Record<string, unknown>;
    if ("id" in m) {
      // the server asks: the folder where Kli works, whether it is there, or something of the person
      if (method === "ping") return this.respond(m.id, {});
      if (method === "elicitation/create") return void this.elicit(m.id, params);
      if (method === "roots/list") return this.respond(m.id, { roots: [{ uri: pathToFileURL(this.root).href, name: this.root.split("/").pop() || this.root }] });
      return this.respond(m.id, undefined, { code: -32601, message: `Kli does not offer ${method}` });
    }
    const again = method === "notifications/tools/list_changed" ? this.listTools() : method === "notifications/resources/list_changed" ? this.listResources() : method === "notifications/prompts/list_changed" ? this.listPrompts() : undefined;
    if (again)
      void again.then(
        () => this.onListChanged?.(),
        () => {},
      );
    else if (method === "notifications/progress") {
      const message = typeof params.message === "string" ? params.message : undefined;
      if (message) this.progress.get(params.progressToken as number)?.(message);
    } else if (method === "notifications/elicitation/complete") {
      if (typeof params.elicitationId === "string") this.onPageDone?.(params.elicitationId);
    } else if (method === "notifications/cancelled") {
      // the server gave up on a question of its own (the official SDK does so after a minute)…
      if (this.theirs.has(params.requestId)) {
        const question = this.questions.get(params.requestId);
        this.questions.delete(params.requestId);
        return question?.abort();
      }
      // …or on a request of Kli's
      const p = this.pending.get(params.requestId as number);
      if (p) {
        this.pending.delete(params.requestId as number);
        p.reject(new Error(`the server cancelled it${typeof params.reason === "string" ? `: ${params.reason}` : ""}`));
      }
    }
  }

  private closed(why: string, tell = true): void {
    for (const p of this.pending.values()) p.reject(new Error(`the server went away: ${why}`));
    this.pending.clear();
    for (const q of this.questions.values()) q.abort();
    this.questions.clear();
    if (tell) this.onClose?.(why);
  }
}
