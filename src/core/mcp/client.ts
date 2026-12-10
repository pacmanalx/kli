import { pathToFileURL } from "node:url";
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
  ) {
    super(message);
  }
}

const abortError = () => Object.assign(new Error("stopped"), { name: "AbortError" });

type Pending = { resolve: (v: unknown) => void; reject: (e: unknown) => void };

/**
 * One server, over its transport: the handshake (initialize, the version both speak, initialized), its tools (every
 * page of the list, again when it says the list changed) and the calls. What the server asks back is answered here:
 * ping, and roots, which is the folder where Kli works. Kli offers nothing else (no sampling, no elicitation), so a
 * server does not ask for it.
 */
export class McpClient {
  tools: McpTool[] = [];
  /** The server's name, version and instructions (initialize). */
  info?: { name?: string; version?: string; instructions?: string };
  /** The list of tools changed (already read again). */
  onToolsChanged?: () => void;
  /** The server went away by itself. */
  onClose?: (why: string) => void;
  private next = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly progress = new Map<number, (message: string) => void>();
  private capabilities: Record<string, unknown> = {};

  constructor(
    readonly transport: Transport,
    private readonly root: string,
    private readonly version: string,
  ) {}

  async connect(signal?: AbortSignal): Promise<void> {
    await this.transport.open(
      (m) => this.receive(m),
      (why) => this.closed(why),
    );
    const r = (await this.request(
      "initialize",
      { protocolVersion: PROTOCOL, capabilities: { roots: { listChanged: false } }, clientInfo: { name: "kli", title: "Kli", version: this.version } },
      signal,
    )) as { protocolVersion?: string; capabilities?: Record<string, unknown>; serverInfo?: { name?: string; version?: string }; instructions?: string };
    if (!r || typeof r.protocolVersion !== "string") throw new Error("its answer to initialize has no protocolVersion");
    if (!PROTOCOLS.includes(r.protocolVersion)) throw new Error(`it speaks MCP ${r.protocolVersion}, and Kli speaks ${PROTOCOLS.join(", ")}`);
    this.transport.protocol = r.protocolVersion;
    this.capabilities = r.capabilities ?? {};
    this.info = { ...r.serverInfo, ...(typeof r.instructions === "string" && r.instructions.trim() && { instructions: r.instructions.trim() }) };
    await this.notify("notifications/initialized");
    await this.listTools(signal);
  }

  /** Every page of the list of tools (none when the server offers no tools). */
  async listTools(signal?: AbortSignal): Promise<void> {
    if (!this.capabilities.tools) {
      this.tools = [];
      return;
    }
    const all: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 100; page++) {
      const r = (await this.request("tools/list", cursor ? { cursor } : undefined, signal)) as { tools?: McpTool[]; nextCursor?: string };
      all.push(...(r?.tools ?? []).filter((t) => t && typeof t.name === "string" && t.name));
      cursor = typeof r?.nextCursor === "string" && r.nextCursor ? r.nextCursor : undefined;
      if (!cursor) break;
    }
    this.tools = all;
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
    }
  }

  private async notify(method: string, params?: unknown): Promise<void> {
    await this.transport.send({ jsonrpc: "2.0", method, ...(params !== undefined && { params }) });
  }

  private respond(id: unknown, result: unknown, error?: { code: number; message: string }): void {
    void this.transport.send({ jsonrpc: "2.0", id, ...(error ? { error } : { result }) }).catch(() => {});
  }

  private receive(m: Message): void {
    const method = typeof m.method === "string" ? m.method : undefined;
    if (!method && "id" in m) {
      const p = this.pending.get(m.id as number);
      if (!p) return;
      this.pending.delete(m.id as number);
      const error = m.error as { code?: number; message?: string } | undefined;
      if (error) p.reject(new McpError(Number(error.code ?? 0), String(error.message ?? "error")));
      else p.resolve(m.result);
      return;
    }
    if (!method) return;
    const params = (m.params ?? {}) as Record<string, unknown>;
    if ("id" in m) {
      // the server asks: the folder where Kli works, or whether it is there
      if (method === "ping") return this.respond(m.id, {});
      if (method === "roots/list") return this.respond(m.id, { roots: [{ uri: pathToFileURL(this.root).href, name: this.root.split("/").pop() || this.root }] });
      return this.respond(m.id, undefined, { code: -32601, message: `Kli does not offer ${method}` });
    }
    if (method === "notifications/tools/list_changed")
      void this.listTools()
        .then(() => this.onToolsChanged?.())
        .catch(() => {});
    else if (method === "notifications/progress") {
      const message = typeof params.message === "string" ? params.message : undefined;
      if (message) this.progress.get(params.progressToken as number)?.(message);
    } else if (method === "notifications/cancelled") {
      // the server gave up on a request of Kli's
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
    if (tell) this.onClose?.(why);
  }
}
