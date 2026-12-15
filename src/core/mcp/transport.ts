import type { Subprocess } from "bun";
import { challengeParam } from "./oauth.ts";

/**
 * The two ways to talk to an MCP server, as the specification has them: stdio (Kli starts the command; one JSON-RPC
 * message per line on its input and output) and Streamable HTTP (each message is a POST; the answer comes as JSON or
 * as a text/event-stream). No SDK: the messages are JSON and the streams are read here.
 */
export type Message = Record<string, unknown>;

export interface Transport {
  /** Starts it: what the server sends goes to `onMessage`; `onClose` when it ends by itself, with why. */
  open(onMessage: (m: Message) => void, onClose: (why: string) => void): Promise<void>;
  /** Sends one message; over HTTP, also reads what comes back for it (the answer to a request, and what goes before). */
  send(m: Message, signal?: AbortSignal): Promise<void>;
  close(): Promise<void>;
  /** The protocol version both sides speak, after initialize (HTTP sends it in a header). */
  protocol?: string;
}

/**
 * The server asks for a sign-in (401), or a broader one (403 with insufficient_scope); or it refused the sign-in Kli
 * has, a token renewed that moment included, and signing in again would not change that.
 */
export class McpAuthError extends Error {
  override name = "McpAuthError";
  constructor(
    message: string,
    /** The WWW-Authenticate header: where the server's resource metadata is, and the scopes it wants. */
    readonly challenge?: string,
    readonly refused = false,
  ) {
    super(message);
  }
}

/** An HTTP server answered with an error: its status, and what it said. */
export class McpHttpError extends Error {
  override name = "McpHttpError";
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** An HTTP server forgot the session (404 with Mcp-Session-Id): a new initialize starts another. */
export class McpSessionGone extends Error {
  override name = "McpSessionGone";
}

/** Each line of a stream, as it comes, even when a chunk splits one. */
async function eachLine(stream: ReadableStream<Uint8Array>, fn: (line: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  let rest = "";
  try {
    for await (const chunk of stream) {
      rest += decoder.decode(chunk, { stream: true });
      let end: number;
      while ((end = rest.indexOf("\n")) >= 0) {
        const line = rest.slice(0, end).replace(/\r$/, "");
        rest = rest.slice(end + 1);
        if (line.trim()) fn(line);
      }
    }
  } catch {
    // the process went away mid-line: what came is what there is
  }
  rest += decoder.decode();
  if (rest.trim()) fn(rest);
}

/** The events of a text/event-stream: the data lines of each, joined, at the blank line that ends it. */
export async function* sseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event?: string; data: string }> {
  const decoder = new TextDecoder();
  let rest = "";
  let data: string[] = [];
  let event: string | undefined;
  const line = function* (l: string): Generator<{ event?: string; data: string }> {
    if (!l) {
      if (data.length) yield { ...(event && { event }), data: data.join("\n") };
      data = [];
      event = undefined;
    } else if (l.startsWith("data:")) data.push(l.slice(5).replace(/^ /, ""));
    else if (l.startsWith("event:")) event = l.slice(6).trim();
  };
  for await (const chunk of body) {
    rest += decoder.decode(chunk, { stream: true });
    let end: number;
    while ((end = rest.indexOf("\n")) >= 0) {
      const l = rest.slice(0, end).replace(/\r$/, "");
      rest = rest.slice(end + 1);
      yield* line(l);
    }
  }
  rest += decoder.decode();
  if (rest) yield* line(rest.replace(/\r$/, ""));
  yield* line("");
}

/** How many lines of what a command printed on stderr are kept, to say why it failed. */
const KEPT = 20;

/** The servers still running, stopped if Kli exits without closing them (they run in process groups of their own). */
const running = new Set<Subprocess>();
process.on("exit", () => {
  for (const p of running)
    try {
      process.kill(-p.pid, "SIGKILL");
    } catch {}
});

/**
 * A server Kli starts on this machine: its own process group, as the commands of Bash, so stopping it stops what it
 * started. The specification's way to end it: close its input, then TERM, then KILL.
 */
export class StdioTransport implements Transport {
  protocol?: string;
  private proc?: Subprocess<"pipe", "pipe", "pipe">;
  private closing = false;
  /** The last lines it printed on stderr (and lines on stdout that were not JSON). */
  private said: string[] = [];

  constructor(
    private readonly argv: string[],
    private readonly cwd: string,
    private readonly env: Record<string, string | undefined>,
  ) {}

  /** The last thing it said, for an error: "· npm ERR! 404 Not Found". */
  private last(): string {
    const line = this.said.findLast((l) => l.trim());
    return line ? ` · ${line.trim().slice(0, 200)}` : "";
  }

  private keep(line: string): void {
    this.said.push(line);
    if (this.said.length > KEPT) this.said.shift();
  }

  async open(onMessage: (m: Message) => void, onClose: (why: string) => void): Promise<void> {
    try {
      this.proc = Bun.spawn(this.argv, { cwd: this.cwd, env: this.env, stdin: "pipe", stdout: "pipe", stderr: "pipe", detached: true });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      throw new Error(code === "ENOENT" ? `command not found: ${this.argv[0]}` : `cannot start ${this.argv[0]}: ${(e as Error).message}`);
    }
    const proc = this.proc;
    running.add(proc);
    void proc.exited.then(() => running.delete(proc));
    void eachLine(proc.stdout, (line) => {
      let m: unknown;
      try {
        m = JSON.parse(line);
      } catch {
        return this.keep(line);
      }
      if (m && typeof m === "object") onMessage(m as Message);
    });
    void eachLine(proc.stderr, (line) => this.keep(line));
    void proc.exited.then((code) => {
      if (!this.closing) onClose(`it exited${code ? ` with code ${code}` : ""}${this.last()}`);
    });
  }

  async send(m: Message): Promise<void> {
    const proc = this.proc;
    if (!proc || proc.exitCode !== null || proc.signalCode) throw new Error(`the server is not running${this.last()}`);
    proc.stdin.write(JSON.stringify(m) + "\n");
    await proc.stdin.flush();
  }

  async close(): Promise<void> {
    const proc = this.proc;
    if (!proc || this.closing) return;
    this.closing = true;
    try {
      await proc.stdin.end();
    } catch {}
    const gone = (ms: number) => Promise.race([proc.exited.then(() => true), Bun.sleep(ms).then(() => false)]);
    const signal = (s: NodeJS.Signals) => {
      try {
        process.kill(-proc.pid, s);
      } catch {}
    };
    if (await gone(1000)) return;
    signal("SIGTERM");
    if (await gone(2000)) return;
    signal("SIGKILL");
    await gone(1000);
  }
}

/**
 * Bun gives up on a request five minutes after its last byte: a call has no limit in Kli, and one that waits for the
 * person's answer says nothing meanwhile (measured with Bun 1.4.4, 15/12/2026).
 */
const NO_LIMIT = { timeout: false } as const;

/** What an HTTP server's sign-in gives: the token to send, and a way to get a new one when it is refused. */
export interface HttpAuth {
  token(): Promise<string | undefined>;
  /** The token was refused: true when a new one came (the request goes once more). */
  renew(): Promise<boolean>;
}

/**
 * A server reached over Streamable HTTP. Every message is a POST; a request's answer comes as JSON or as an event
 * stream (with what the server sends before it: progress, its own requests). The session id the server gives at
 * initialize goes in every request after it, and the session ends with a DELETE.
 */
export class HttpTransport implements Transport {
  protocol?: string;
  private session?: string;
  private onMessage?: (m: Message) => void;
  private listening?: AbortController;

  constructor(
    readonly url: string,
    private readonly headers: Record<string, string> = {},
    private readonly auth?: HttpAuth,
  ) {}

  async open(onMessage: (m: Message) => void): Promise<void> {
    this.onMessage = onMessage;
  }

  private async headersFor(extra: Record<string, string>): Promise<Record<string, string>> {
    const h: Record<string, string> = { ...this.headers, ...extra };
    if (this.session) h["Mcp-Session-Id"] = this.session;
    if (this.protocol) h["MCP-Protocol-Version"] = this.protocol;
    const token = await this.auth?.token();
    if (token && !Object.keys(h).some((k) => k.toLowerCase() === "authorization")) h.Authorization = `Bearer ${token}`;
    return h;
  }

  private async post(m: Message, signal?: AbortSignal, again = true): Promise<Response> {
    const headers = await this.headersFor({ "Content-Type": "application/json", Accept: "application/json, text/event-stream" });
    let res: Response;
    try {
      res = await fetch(this.url, { method: "POST", headers, body: JSON.stringify(m), ...NO_LIMIT, ...(signal && { signal }) });
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      throw new Error(`cannot reach ${this.url}: ${(e as Error).message}`);
    }
    if (res.status === 401 || (res.status === 403 && /insufficient_scope/.test(res.headers.get("www-authenticate") ?? ""))) {
      await res.body?.cancel();
      if (again && this.auth && (await this.auth.renew())) return this.post(m, signal, false);
      const challenge = res.headers.get("www-authenticate") ?? undefined;
      // the token was renewed a moment ago and is refused all the same: the server does not take this sign-in
      if (!again && res.status === 401) {
        const error = challengeParam(challenge, "error");
        throw new McpAuthError(`it refused the sign-in, even renewed${error ? ` (${error})` : ""}`, challenge, true);
      }
      throw new McpAuthError(res.status === 401 ? "it asks for a sign-in" : "it asks for a broader sign-in", challenge);
    }
    if (res.status === 404 && this.session) {
      await res.body?.cancel();
      this.session = undefined;
      throw new McpSessionGone("the server forgot the session");
    }
    if (!res.ok) {
      const text = (await res.text().catch(() => "")).trim().replace(/\s+/g, " ").slice(0, 300);
      throw new McpHttpError(res.status, `${res.status} ${res.statusText}${text ? `: ${text}` : ""}`);
    }
    return res;
  }

  async send(m: Message, signal?: AbortSignal): Promise<void> {
    const res = await this.post(m, signal);
    const id = res.headers.get("mcp-session-id");
    if (id && m.method === "initialize") this.session = id;
    if (res.status === 202 || !res.body) return;
    const type = res.headers.get("content-type") ?? "";
    if (type.includes("text/event-stream")) {
      for await (const e of sseEvents(res.body)) this.deliver(e.data);
      return;
    }
    const text = await res.text();
    if (text.trim()) this.deliver(text);
  }

  private deliver(text: string): void {
    let m: unknown;
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    for (const one of Array.isArray(m) ? m : [m]) if (one && typeof one === "object") this.onMessage?.(one as Message);
  }

  /**
   * What the server sends without being asked (a new list of tools), on the stream a GET opens. A server without
   * that stream answers 405, and nothing more is tried.
   */
  listen(): void {
    if (this.listening) return;
    const controller = (this.listening = new AbortController());
    void (async () => {
      try {
        const res = await fetch(this.url, { method: "GET", headers: await this.headersFor({ Accept: "text/event-stream" }), ...NO_LIMIT, signal: controller.signal });
        if (!res.ok || !res.body || !(res.headers.get("content-type") ?? "").includes("text/event-stream")) return void (await res.body?.cancel());
        for await (const e of sseEvents(res.body)) this.deliver(e.data);
      } catch {}
    })();
  }

  async close(): Promise<void> {
    this.listening?.abort();
    if (!this.session) return;
    try {
      await fetch(this.url, { method: "DELETE", headers: await this.headersFor({}), signal: AbortSignal.timeout(3000) });
    } catch {}
    this.session = undefined;
  }
}
