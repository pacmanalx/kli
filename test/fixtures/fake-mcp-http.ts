// An MCP server over Streamable HTTP, for the tests, with the OAuth of the specification around it when `auth` is on:
// the resource metadata, the authorization server's, the registration (unless `register` is off), the sign-in (which
// sends the browser straight back with a code) and the token, with PKCE checked and the refresh token.
import { createHash } from "node:crypto";

export interface FakeHttpOptions {
  auth?: boolean;
  /** The authorization server registers clients (default: true). */
  register?: boolean;
  /** A client made by hand: its id and secret, which the token endpoint wants. */
  client?: { id: string; secret: string };
  /** How long an access token lasts, in seconds. */
  expiresIn?: number;
  /** Where the sign-in is, in the authorization server's metadata (default: its own /authorize). */
  authorizationEndpoint?: string;
  /** The headers a request must have (a key in "headers"), when not signed in. */
  needsHeader?: [string, string];
}

export interface FakeHttp {
  url: string;
  origin: string;
  /** What happened, in order: "POST initialize s-", "DELETE s1", "register", "token authorization_code"… */
  seen: string[];
  /** The parameters of the last sign-in the browser opened. */
  authorize?: URLSearchParams;
  /** The last token request's body and Authorization header. */
  tokenBody?: URLSearchParams;
  tokenAuth?: string | null;
  /** The next request with the session gets 404: the server forgot it. */
  forget(): void;
  /** Every access token so far stops working. */
  expireTokens(): void;
  /** From now on it refuses every token, new ones too (401 invalid_token), as Google does when the client is not marked for an AI agent. */
  refuseTokens(): void;
  stop(): void;
}

const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function startFakeHttp(options: FakeHttpOptions = {}): FakeHttp {
  const seen: string[] = [];
  const codes = new Map<string, { challenge: string; client: string; redirect: string }>();
  let valid = new Set<string>();
  let refresh = new Set<string>();
  let n = 0;
  let forgetNext = false;
  let refusing = false;
  let session = "";
  const state: FakeHttp = {
    url: "",
    origin: "",
    seen,
    forget: () => (forgetNext = true),
    expireTokens: () => (valid = new Set()),
    refuseTokens: () => (refusing = true),
    stop: () => server.stop(true),
  };
  const json = (body: unknown, init: ResponseInit = {}) => Response.json(body, init);
  /** The questions of the tool "who" to the person, by id, until the answer comes in a POST of its own. */
  const questions = new Map<number, (result: unknown) => void>();
  const tools = [{ name: "who", description: "Asks the person's name", inputSchema: { type: "object" } }, { name: "lookup", description: "Looks a word up", inputSchema: { type: "object", properties: { word: { type: "string" } } } }];

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const origin = url.origin;
      if (url.pathname === "/.well-known/oauth-protected-resource/mcp") return json({ resource: `${origin}/mcp`, authorization_servers: [origin], scopes_supported: ["read", "write"] });
      if (url.pathname === "/.well-known/oauth-authorization-server")
        return json({ issuer: origin, authorization_endpoint: options.authorizationEndpoint ?? `${origin}/authorize`, token_endpoint: `${origin}/token`, ...(options.register !== false && { registration_endpoint: `${origin}/register` }), code_challenge_methods_supported: ["S256"] });
      if (url.pathname === "/register") {
        const body = (await req.json()) as { redirect_uris: string[] };
        seen.push(`register ${new URL(body.redirect_uris[0]!).pathname}`);
        return json({ client_id: `c-${++n}`, redirect_uris: body.redirect_uris }, { status: 201 });
      }
      if (url.pathname === "/authorize") {
        const p = url.searchParams;
        state.authorize = p;
        const code = `code-${++n}`;
        codes.set(code, { challenge: p.get("code_challenge")!, client: p.get("client_id")!, redirect: p.get("redirect_uri")! });
        return Response.redirect(`${p.get("redirect_uri")}?code=${code}&state=${p.get("state")}`, 302);
      }
      if (url.pathname === "/token") {
        const body = new URLSearchParams(await req.text());
        state.tokenBody = body;
        state.tokenAuth = req.headers.get("authorization");
        seen.push(`token ${body.get("grant_type")}`);
        if (options.client && body.get("client_secret") !== options.client.secret) return json({ error: "invalid_client" }, { status: 401 });
        if (body.get("grant_type") === "authorization_code") {
          const c = codes.get(body.get("code")!);
          if (!c || b64url(createHash("sha256").update(body.get("code_verifier")!).digest()) !== c.challenge || c.redirect !== body.get("redirect_uri")) return json({ error: "invalid_grant" }, { status: 400 });
          codes.delete(body.get("code")!);
        } else if (body.get("grant_type") === "refresh_token") {
          if (!refresh.has(body.get("refresh_token")!)) return json({ error: "invalid_grant" }, { status: 400 });
          refresh.delete(body.get("refresh_token")!);
        } else return json({ error: "unsupported_grant_type" }, { status: 400 });
        const access = `t-${++n}`;
        const r = `r-${n}`;
        valid.add(access);
        refresh.add(r);
        return json({ access_token: access, token_type: "Bearer", refresh_token: r, expires_in: options.expiresIn ?? 3600 });
      }
      if (url.pathname !== "/mcp") return new Response("not found", { status: 404 });

      const token = req.headers.get("authorization")?.replace(/^Bearer /, "");
      if (refusing && token) return new Response("unauthorized", { status: 401, headers: { "WWW-Authenticate": `Bearer realm="${origin}", error="invalid_token"` } });
      if (options.auth && (!token || !valid.has(token)))
        return new Response("unauthorized", { status: 401, headers: { "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="read"` } });
      if (options.needsHeader && req.headers.get(options.needsHeader[0]) !== options.needsHeader[1]) return new Response("unauthorized", { status: 401 });
      if (req.method === "GET") return new Response("no stream here", { status: 405 });
      if (req.method === "DELETE") {
        seen.push(`DELETE ${req.headers.get("mcp-session-id")}`);
        return new Response(null, { status: 200 });
      }
      const m = (await req.json()) as { id?: number; method?: string; params?: Record<string, unknown> };
      const sid = req.headers.get("mcp-session-id") ?? "";
      seen.push(`POST ${m.method ?? `answer ${m.id}`} ${sid}${m.method !== "initialize" ? ` v${req.headers.get("mcp-protocol-version")}` : ""}`);
      if (m.method !== "initialize") {
        if (forgetNext && sid) {
          forgetNext = false;
          session = "";
          return new Response("no such session", { status: 404 });
        }
        if (sid !== session) return new Response("bad session", { status: 400 });
      }
      if (m.id === undefined) return new Response(null, { status: 202 });
      if (!m.method) {
        questions.get(m.id)?.((m as { result?: unknown }).result);
        return new Response(null, { status: 202 });
      }
      if (m.method === "initialize") {
        session = `s${++n}`;
        return json({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake-http", version: "1" } } }, { headers: { "Mcp-Session-Id": session } });
      }
      if (m.method === "tools/list") return json({ jsonrpc: "2.0", id: m.id, result: { tools } });
      if (m.method === "tools/call") {
        // the answer as an event stream, with a progress note before it
        const args = (m.params?.arguments ?? {}) as { word?: string };
        if (m.params?.name === "who") {
          // the question goes in the stream of the call, which stays open until the person answers
          const id = 900 + ++n;
          const answer = new Promise<unknown>((resolve) => questions.set(id, resolve));
          const say = (e: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`);
          const stream = new ReadableStream({
            async start(c) {
              c.enqueue(say({ jsonrpc: "2.0", id, method: "elicitation/create", params: { message: "Your name?", requestedSchema: { type: "object", properties: { name: { type: "string" } } } } }));
              c.enqueue(say({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify(await answer) }] } }));
              c.close();
            },
          });
          return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
        }
        const progress = (m.params?._meta as { progressToken?: unknown } | undefined)?.progressToken;
        const events = [
          ...(progress !== undefined ? [{ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: progress, progress: 1, message: "looking" } }] : []),
          { jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: `${args.word}: a word` }] } },
        ];
        const body = events.map((e) => `event: message\ndata: ${JSON.stringify(e)}\n\n`).join("");
        return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
      }
      return json({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "no such method" } });
    },
  });
  state.origin = `http://127.0.0.1:${server.port}`;
  state.url = `${state.origin}/mcp`;
  return state;
}
