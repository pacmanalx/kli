import { createHash, randomBytes } from "node:crypto";
import type { McpStore, OAuthClient, OAuthRecord, OAuthTokens } from "./store.ts";

/**
 * The sign-in of an MCP server that asks for one, as the specification has it (OAuth 2.1 with PKCE):
 *  1. where it signs in: the server's resource metadata (RFC 9728, from its 401 or the well-known address), then the
 *     authorization server's (RFC 8414, or OpenID's discovery);
 *  2. the client: one made for it by hand (the config's oauth.clientId; Google registers none by itself), or one the
 *     server registers for Kli (RFC 7591);
 *  3. the browser opens the sign-in; it comes back to an address on this machine (127.0.0.1), with the code;
 *  4. the code becomes tokens, kept in the store and renewed with the refresh token when they end.
 * All of it is fetch and node:crypto: no SDK.
 */

export interface OAuthOptions {
  clientId?: string;
  clientSecret?: string;
  scopes?: string[];
  callbackPort?: number;
}

export interface AuthServer {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  token_endpoint_auth_methods_supported?: string[];
  /** The scopes the server asks for, when the config names none. */
  scopes?: string[];
  /** The server, as the token is asked for it (RFC 8707). */
  resource: string;
}

export class OAuthError extends Error {
  override name = "OAuthError";
}

const base64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** A parameter of a WWW-Authenticate header: resource_metadata="…", scope="…". */
export function challengeParam(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  const m = new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|([^\\s,]+))`, "i").exec(header);
  return m ? (m[1] ?? m[2]) : undefined;
}

async function getJson(url: string, signal?: AbortSignal): Promise<Record<string, unknown> | undefined> {
  try {
    const res = await fetch(url, { headers: { Accept: "application/json" }, signal: signal ?? AbortSignal.timeout(10_000) });
    if (!res.ok) return void (await res.body?.cancel());
    const j = (await res.json()) as unknown;
    return j && typeof j === "object" ? (j as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The well-known addresses of a URL with a path, as RFC 8414 and 9728 put them: the suffix between the host and the path. */
function wellKnown(url: string, suffix: string): string[] {
  const u = new URL(url);
  const path = u.pathname.replace(/\/$/, "");
  return path ? [`${u.origin}/.well-known/${suffix}${path}`, `${u.origin}/.well-known/${suffix}`] : [`${u.origin}/.well-known/${suffix}`];
}

/** Where a server signs in, from what its 401 said (or its well-known addresses). */
export async function discover(serverUrl: string, challenge?: string, signal?: AbortSignal): Promise<AuthServer> {
  const told = challengeParam(challenge, "resource_metadata");
  let resource: Record<string, unknown> | undefined;
  for (const url of told ? [told] : wellKnown(serverUrl, "oauth-protected-resource")) if ((resource = await getJson(url, signal))) break;
  const servers = Array.isArray(resource?.authorization_servers) ? (resource.authorization_servers as unknown[]).filter((s): s is string => typeof s === "string") : [];
  // a server from before the resource metadata (MCP 2025-03-26) signs in at its own address
  const issuer = servers[0] ?? new URL(serverUrl).origin;
  let meta: Record<string, unknown> | undefined;
  const u = new URL(issuer);
  const path = u.pathname.replace(/\/$/, "");
  const candidates = [...wellKnown(issuer, "oauth-authorization-server"), ...wellKnown(issuer, "openid-configuration"), ...(path ? [`${u.origin}${path}/.well-known/openid-configuration`] : [])];
  for (const url of candidates) if ((meta = await getJson(url, signal)) && typeof meta.authorization_endpoint === "string") break;
  if (!meta || typeof meta.authorization_endpoint !== "string" || typeof meta.token_endpoint !== "string")
    throw new OAuthError(`cannot find where ${new URL(serverUrl).host} signs in (no OAuth metadata at ${issuer})`);
  const scope = challengeParam(challenge, "scope");
  const supported = Array.isArray(resource?.scopes_supported) ? (resource.scopes_supported as unknown[]).filter((s): s is string => typeof s === "string") : undefined;
  return {
    issuer: typeof meta.issuer === "string" ? meta.issuer : issuer,
    authorization_endpoint: meta.authorization_endpoint,
    token_endpoint: meta.token_endpoint,
    ...(typeof meta.registration_endpoint === "string" && { registration_endpoint: meta.registration_endpoint }),
    ...(Array.isArray(meta.token_endpoint_auth_methods_supported) && { token_endpoint_auth_methods_supported: meta.token_endpoint_auth_methods_supported as string[] }),
    ...((scope ? scope.split(/\s+/) : supported?.length ? supported : undefined) && { scopes: scope ? scope.split(/\s+/).filter(Boolean) : supported }),
    resource: typeof resource?.resource === "string" ? resource.resource : serverUrl,
  };
}

/**
 * Google: its sign-in gives no refresh token unless asked (access_type=offline, and prompt=consent so it gives one
 * again), and its OAuth has no RFC 8707, so the resource does not go.
 */
export const isGoogle = (endpoint: string): boolean => /^(accounts\.google\.com|oauth2\.googleapis\.com)$/.test(new URL(endpoint).hostname);

/** The token request: a client with a secret sends it in the body, unless the server takes only Basic. */
function clientAuth(client: OAuthClient, methods: string[] | undefined, body: URLSearchParams): Record<string, string> {
  if (!client.client_secret) {
    body.set("client_id", client.client_id);
    return {};
  }
  if (methods && !methods.includes("client_secret_post") && methods.includes("client_secret_basic"))
    return { Authorization: `Basic ${Buffer.from(`${encodeURIComponent(client.client_id)}:${encodeURIComponent(client.client_secret)}`).toString("base64")}` };
  body.set("client_id", client.client_id);
  body.set("client_secret", client.client_secret);
  return {};
}

async function tokenRequest(endpoint: string, body: URLSearchParams, headers: Record<string, string>, signal?: AbortSignal): Promise<OAuthTokens> {
  let res: Response;
  try {
    res = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", ...headers }, body, signal: signal ?? AbortSignal.timeout(30_000) });
  } catch (e) {
    throw new OAuthError(`cannot reach ${new URL(endpoint).host}: ${(e as Error).message}`);
  }
  const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof j.access_token !== "string")
    throw new OAuthError(`${new URL(endpoint).host} refused the token: ${typeof j.error === "string" ? j.error : res.status}${typeof j.error_description === "string" ? ` (${j.error_description})` : ""}`);
  return {
    access_token: j.access_token,
    ...(typeof j.refresh_token === "string" && { refresh_token: j.refresh_token }),
    ...(typeof j.expires_in === "number" && { expires_at: Date.now() + j.expires_in * 1000 }),
    ...(typeof j.scope === "string" && { scope: j.scope }),
  };
}

/** The client a server registers for Kli, with this redirect address. */
async function register(server: AuthServer, redirect: string, signal?: AbortSignal): Promise<OAuthClient> {
  const res = await fetch(server.registration_endpoint!, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ client_name: "Kli", redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }),
    signal: signal ?? AbortSignal.timeout(30_000),
  }).catch((e: Error) => {
    throw new OAuthError(`cannot register Kli at ${new URL(server.registration_endpoint!).host}: ${e.message}`);
  });
  const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof j.client_id !== "string") throw new OAuthError(`${new URL(server.registration_endpoint!).host} did not register Kli: ${typeof j.error === "string" ? j.error : res.status}`);
  return { client_id: j.client_id, ...(typeof j.client_secret === "string" && { client_secret: j.client_secret }), redirect_uri: redirect, registered: true };
}

/** The page the browser shows when it comes back. */
const page = (ok: boolean, text: string) =>
  new Response(`<!doctype html><meta charset="utf-8"><title>Kli</title><body style="font-family:system-ui;margin:3em"><h2>${ok ? "Signed in" : "Not signed in"}</h2><p>${text}</p></body>`, { status: ok ? 200 : 400, headers: { "Content-Type": "text/html; charset=utf-8" } });

const escape = (s: string) => s.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Starts the address the browser comes back to, on this machine: the given port, or a free one. */
function callbackServer(port: number | undefined, state: string): { server: ReturnType<typeof Bun.serve>; code: Promise<string> } {
  let done!: { resolve: (code: string) => void; reject: (e: Error) => void };
  const code = new Promise<string>((resolve, reject) => (done = { resolve, reject }));
  code.catch(() => {});
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: port ?? 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname !== "/callback") return new Response("not found", { status: 404 });
      const error = url.searchParams.get("error");
      if (error) {
        const why = url.searchParams.get("error_description") ?? error;
        done.reject(new OAuthError(`the sign-in was not completed: ${why}`));
        return page(false, `${escape(why)}. You can close this tab.`);
      }
      if (url.searchParams.get("state") !== state) return page(false, "This answer is not from the sign-in Kli started.");
      const c = url.searchParams.get("code");
      if (!c) return page(false, "The answer has no code.");
      done.resolve(c);
      return page(true, "Kli has the sign-in. You can close this tab and go back to the terminal.");
    },
  });
  return { server, code };
}

/** What the person sees before the browser opens, and the address to open by hand when it does not. */
export interface LoginHooks {
  open: (url: string) => void;
  signal?: AbortSignal;
}

/**
 * Signs in: discovery, the client (the config's, the one registered before, or a new registration), the browser,
 * the code, the tokens. The record goes to the store, by the server's address.
 */
export async function login(serverUrl: string, options: OAuthOptions, store: McpStore, hooks: LoginHooks, challenge?: string): Promise<OAuthRecord> {
  const server = await discover(serverUrl, challenge, hooks.signal);
  const before = store.auth(serverUrl);
  let client: OAuthClient | undefined = options.clientId ? { client_id: options.clientId, ...(options.clientSecret && { client_secret: options.clientSecret }) } : before?.client?.registered ? before.client : undefined;
  if (!client && !server.registration_endpoint)
    throw new OAuthError(
      `${new URL(server.issuer).host} does not register clients by itself: make an OAuth client for Kli there (a desktop app) and give it in the server's "oauth": { "clientId": "…", "clientSecretEnv": "…" }`,
    );
  const verifier = base64url(randomBytes(32));
  const state = base64url(randomBytes(16));
  // the port the registered client was made with, so its redirect address still holds
  const wanted = options.callbackPort ?? (client?.registered && client.redirect_uri ? Number(new URL(client.redirect_uri).port) : undefined);
  let cb: ReturnType<typeof callbackServer>;
  try {
    cb = callbackServer(wanted, state);
  } catch (e) {
    if (options.callbackPort) throw new OAuthError(`cannot listen on 127.0.0.1:${options.callbackPort} for the sign-in: ${(e as Error).message}`);
    cb = callbackServer(undefined, state);
  }
  const redirect = `http://127.0.0.1:${cb.server.port}/callback`;
  try {
    if (!client || (client.registered && client.redirect_uri !== redirect)) client = await register(server, redirect, hooks.signal);
    const scopes = options.scopes?.length ? options.scopes : server.scopes;
    const google = isGoogle(server.authorization_endpoint);
    const auth = new URL(server.authorization_endpoint);
    const params: Record<string, string> = {
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: redirect,
      code_challenge: base64url(createHash("sha256").update(verifier).digest()),
      code_challenge_method: "S256",
      state,
      ...(!google && { resource: server.resource }),
      ...(scopes?.length && { scope: scopes.join(" ") }),
      ...(google && { access_type: "offline", prompt: "consent" }),
    };
    for (const [k, v] of Object.entries(params)) auth.searchParams.set(k, v);
    hooks.open(auth.href);
    const stopped = new Promise<never>((_, reject) => {
      if (hooks.signal?.aborted) reject(new OAuthError("the sign-in was stopped"));
      hooks.signal?.addEventListener("abort", () => reject(new OAuthError("the sign-in was stopped")), { once: true });
    });
    stopped.catch(() => {});
    const code = await Promise.race([cb.code, stopped]);
    const body = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirect, code_verifier: verifier, ...(!google && { resource: server.resource }) });
    const tokens = await tokenRequest(server.token_endpoint, body, clientAuth(client, server.token_endpoint_auth_methods_supported, body), hooks.signal);
    // a client made by hand stays in the config (its secret in .env), not here
    const record: OAuthRecord = { issuer: server.issuer, token_endpoint: server.token_endpoint, resource: server.resource, ...(client.registered && { client }), tokens };
    store.setAuth(serverUrl, record);
    return record;
  } finally {
    cb.server.stop(true);
  }
}

/** A minute before it ends, a token is renewed. */
const EARLY = 60_000;
/** The renewal under way for each server: requests that go at once (a POST, the GET stream) wait for the same one. */
const renewing = new Map<string, Promise<string | undefined>>();

/**
 * The token to send to a server: the one kept, renewed first when it is about to end (or `force`d: the server refused
 * it). Undefined when there is no sign-in, or the renewal failed (the person signs in again).
 */
export async function accessToken(serverUrl: string, options: OAuthOptions, store: McpStore, force = false): Promise<string | undefined> {
  const record = store.auth(serverUrl);
  const tokens = record?.tokens;
  if (!record || !tokens) return undefined;
  const ending = tokens.expires_at !== undefined && tokens.expires_at - EARLY < Date.now();
  if (!force && !ending) return tokens.access_token;
  if (!tokens.refresh_token) {
    if (force) store.setAuth(serverUrl, { ...record, tokens: undefined });
    return force ? undefined : tokens.access_token;
  }
  const going = renewing.get(serverUrl);
  if (going) return going;
  const renewal = renew(serverUrl, options, store, record, tokens.refresh_token).finally(() => renewing.delete(serverUrl));
  renewing.set(serverUrl, renewal);
  return renewal;
}

async function renew(serverUrl: string, options: OAuthOptions, store: McpStore, record: OAuthRecord, refresh: string): Promise<string | undefined> {
  const client: OAuthClient | undefined = options.clientId ? { client_id: options.clientId, ...(options.clientSecret && { client_secret: options.clientSecret }) } : record.client;
  if (!client) return undefined;
  const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, ...(!isGoogle(record.token_endpoint) && { resource: record.resource }) });
  try {
    const next = await tokenRequest(record.token_endpoint, body, clientAuth(client, undefined, body));
    store.setAuth(serverUrl, { ...record, tokens: { ...next, refresh_token: next.refresh_token ?? refresh } });
    return next.access_token;
  } catch {
    // another Kli renewed it meanwhile (the refresh token turned): its token holds
    const now = store.auth(serverUrl)?.tokens;
    if (now?.refresh_token && now.refresh_token !== refresh) return now.access_token;
    // a refresh token that no longer holds: the sign-in starts over
    store.setAuth(serverUrl, { ...record, tokens: undefined });
    return undefined;
  }
}
