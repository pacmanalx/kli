import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { mcpServerProblems, putMcpServer, removeMcpServer, validateConfig } from "../src/core/config.ts";
import { McpHub, promptArguments, promptText, promptUsage, refusedWhy, resultText } from "../src/core/mcp/hub.ts";
import { challengeParam, isGoogle } from "../src/core/mcp/oauth.ts";
import { McpStore } from "../src/core/mcp/store.ts";
import type { ChatRequest, Provider } from "../src/core/providers/provider.ts";
import { Router } from "../src/core/router.ts";
import { Session } from "../src/core/session.ts";
import { Workspace, type Answer, type PermissionRequest } from "../src/core/tools.ts";
import type { TraceEvent } from "../src/core/trace.ts";
import type { Config, McpServerConfig } from "../src/core/types.ts";
import { startFakeHttp, type FakeHttp } from "./fixtures/fake-mcp-http.ts";

const base = mkdtempSync(join(tmpdir(), "kli-mcp-"));
const FAKE = join(import.meta.dir, "fixtures", "fake-mcp.ts");
const before = { env: process.env.KLI_ENV, timeout: process.env.KLI_MCP_TIMEOUT };
beforeAll(() => {
  // the keys of the tests, never the person's
  process.env.KLI_ENV = join(base, ".env");
  writeFileSync(process.env.KLI_ENV, "FAKE_SECRET=from-the-env-file\nFAKE_TOKEN=tok-123\nFAKE_CLIENT_SECRET=s3cret\n", { mode: 0o600 });
});
const hubs: McpHub[] = [];
const https: FakeHttp[] = [];
afterAll(async () => {
  await Promise.all(hubs.map((h) => h.close()));
  for (const h of https) h.stop();
  if (before.env === undefined) delete process.env.KLI_ENV;
  else process.env.KLI_ENV = before.env;
  if (before.timeout === undefined) delete process.env.KLI_MCP_TIMEOUT;
  else process.env.KLI_MCP_TIMEOUT = before.timeout;
  rmSync(base, { recursive: true, force: true });
});

let n = 0;
const folder = () => {
  const root = join(base, `w${n++}`);
  mkdirSync(root);
  return root;
};
const fake = (env: Record<string, string> = {}): McpServerConfig => ({ command: "bun", args: [FAKE], env });
/** A hub on a fresh folder, started and ready, with the events it traced. */
async function hubOf(servers: Record<string, McpServerConfig>, more: { root?: string; project?: Record<string, McpServerConfig>; store?: McpStore } = {}) {
  const root = more.root ?? folder();
  const events: TraceEvent[] = [];
  const store = more.store ?? new McpStore(join(root, "state.json"));
  const hub = new McpHub({ root, version: "1.0.0", servers, ...(more.project && { project: more.project }), store, trace: { id: "t", file: "", record: (e) => void events.push(e) } });
  hubs.push(hub);
  hub.start();
  await hub.ready();
  return { hub, root, events, store };
}
const status = (hub: McpHub, name: string) => hub.list().find((s) => s.name === name)!;
const until = async (fn: () => boolean, ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(20)) if (fn()) return true;
  return false;
};

test("a stdio server: every page of its tools, named mcp__<server>__<tool>, with the server's schema whole", async () => {
  const { hub, events } = await hubOf({ fake: fake() });
  const s = status(hub, "fake");
  expect(s).toMatchObject({ state: "connected", transport: "stdio", from: "config" });
  expect(s.where).toBe(`bun ${FAKE}`);
  const names = hub.specs().map((t) => t.name);
  expect(names).toContain("mcp__fake__echo");
  expect(names).toContain("mcp__fake__big");
  // a dot is not taken by every API: it becomes _
  expect(names).toContain("mcp__fake__dotted_name");
  const dotted = hub.specs().find((t) => t.name === "mcp__fake__dotted_name")!;
  expect(dotted).toMatchObject({ json: true, description: "A name with a dot (MCP server fake, tool dotted.name)" });
  expect((dotted.parameters.properties as Record<string, { anyOf: unknown[] }>).a!.anyOf).toHaveLength(2);
  expect(hub.target("mcp__fake__dotted_name")).toEqual({ server: "fake", tool: "dotted.name" });
  expect(events).toEqual([expect.objectContaining({ type: "mcp", server: "fake", ok: true, tools: 12 })]);
});

test("what a tool returns: text, an error, media said and not sent, structured content, the middle of a long one cut", async () => {
  const { hub } = await hubOf({ fake: fake() });
  expect(await hub.call("mcp__fake__echo", { text: "olá" })).toEqual({ ok: true, output: '{"text":"olá"}', summary: "1 line" });
  expect(await hub.call("mcp__fake__fail", {})).toEqual({ ok: false, output: "it broke\nsecond line", summary: "error: it broke" });
  expect((await hub.call("mcp__fake__image", {})).output).toBe("a chart:\n[image (image/png) left out: Kli works with text only]\n[resource: x.csv file:///x.csv]");
  expect(JSON.parse((await hub.call("mcp__fake__structured", {})).output)).toEqual({ total: 3, items: ["a", "b"] });
  const big = await hub.call("mcp__fake__big", {});
  expect(big.output.length).toBeLessThan(30_100);
  expect(big.output).toContain("characters cut");
  expect(resultText({ content: [{ type: "resource", resource: { uri: "file:///a.txt", text: "inside" } }] })).toBe("inside");
});

test("progress goes to the screen as it comes; roots is the folder; ${VAR} comes from ~/.kli/.env; the server runs in the folder", async () => {
  const { hub, root } = await hubOf({ fake: fake({ FAKE_VALUE: "${FAKE_SECRET}", OTHER: "${NOT_SET:-plain}" }) });
  const out: string[] = [];
  expect(await hub.call("mcp__fake__progress", {}, undefined, (c) => out.push(c))).toMatchObject({ ok: true, output: "done" });
  expect(out).toEqual(["half way\n"]);
  const roots = JSON.parse((await hub.call("mcp__fake__roots", {})).output);
  expect(roots.roots).toEqual([{ uri: pathToFileURL(root).href, name: root.split("/").pop() }]);
  expect((await hub.call("mcp__fake__env", { name: "FAKE_VALUE" })).output).toBe(`from-the-env-file in ${realpathSync(root)}`);
  expect((await hub.call("mcp__fake__env", { name: "OTHER" })).output).toStartWith("plain in ");
});

test("Esc stops a call and tells the server (notifications/cancelled)", async () => {
  const log = join(base, "slow.log");
  const { hub } = await hubOf({ fake: fake({ FAKE_MCP_LOG: log }) });
  const controller = new AbortController();
  const going = hub.call("mcp__fake__slow", {}, controller.signal);
  expect(await until(() => existsSync(log) && readFileSync(log, "utf8").includes("slow "))).toBe(true);
  controller.abort();
  expect(going).rejects.toMatchObject({ name: "AbortError" });
  const id = /slow (\d+)/.exec(readFileSync(log, "utf8"))![1];
  expect(await until(() => readFileSync(log, "utf8").includes(`cancelled ${id}`))).toBe(true);
});

test("a stop with the question of an MCP tool on screen: a yes after it calls nothing", async () => {
  const log = join(base, "stopped.log");
  const { hub, root } = await hubOf({ fake: fake({ FAKE_MCP_LOG: log }) });
  const ws = new Workspace(root);
  ws.mcp = hub;
  const stop = new AbortController();
  let taken = false;
  ws.ask = async (_, signal) => {
    signal?.addEventListener("abort", () => (taken = true));
    stop.abort();
    return "yes";
  };
  expect(await ws.run({ id: "1", name: "mcp__fake__slow", input: {} }, stop.signal)).toMatchObject({ ok: false, summary: "stopped" });
  expect({ taken, called: existsSync(log) && readFileSync(log, "utf8").includes("slow ") }).toEqual({ taken: true, called: false });
});

test("a new list of tools (list_changed) is read again and offered from then on", async () => {
  const { hub } = await hubOf({ fake: fake() });
  let changes = 0;
  hub.onChange = () => changes++;
  expect(hub.specs().some((t) => t.name === "mcp__fake__extra")).toBe(false);
  await hub.call("mcp__fake__grow", {});
  expect(await until(() => hub.specs().some((t) => t.name === "mcp__fake__extra"))).toBe(true);
  expect(changes).toBeGreaterThan(0);
});

test("why a server did not start: the command, its exit with what it said, the time limit, the version, a key missing", async () => {
  process.env.KLI_MCP_TIMEOUT = "1000";
  try {
    const { hub } = await hubOf({
      missing: { command: "kli-no-such-command-xyz" },
      crash: fake({ FAKE_MCP_MODE: "crash" }),
      silent: fake({ FAKE_MCP_MODE: "silent" }),
      old: fake({ FAKE_MCP_MODE: "old" }),
      key: fake({ X: "${KLI_TEST_NOT_SET}" }),
      noise: fake({ FAKE_MCP_MODE: "noise" }),
      off: { ...fake(), disabled: true },
    });
    expect(status(hub, "missing")).toMatchObject({ state: "failed" });
    expect(status(hub, "missing").why).toContain("kli-no-such-command-xyz");
    expect(status(hub, "crash")).toMatchObject({ state: "failed", why: "the server went away: it exited with code 3 · boom: missing config" });
    expect(status(hub, "silent")).toMatchObject({ state: "failed", why: "it did not answer in 1 s" });
    expect(status(hub, "old").why).toStartWith("it speaks MCP 2023-01-01, and Kli speaks 2025-11-25");
    expect(status(hub, "key")).toMatchObject({ state: "failed", why: "needs KLI_TEST_NOT_SET: put it in ~/.kli/.env (or the environment)" });
    // a line that is not JSON on stdout is left aside
    expect(status(hub, "noise").state).toBe("connected");
    expect(status(hub, "off").state).toBe("disabled");
  } finally {
    delete process.env.KLI_MCP_TIMEOUT;
  }
});

test("a server that goes away during the session is failed, with why, and comes back with reconnect", async () => {
  const { hub } = await hubOf({ fake: fake() });
  await hub.call("mcp__fake__quit", {}).catch(() => undefined);
  expect(await until(() => status(hub, "fake").state === "failed")).toBe(true);
  expect(status(hub, "fake").why).toContain("bye: the server quits");
  expect(hub.specs()).toEqual([]);
  expect(await hub.call("mcp__fake__echo", { text: "x" })).toMatchObject({ ok: false });
  expect((await hub.reconnect("fake")).state).toBe("connected");
  expect((await hub.call("mcp__fake__echo", { text: "x" })).ok).toBe(true);
});

/** A workspace with a hub; `answers` are what the person says to each question. */
async function workspace(servers: Record<string, McpServerConfig>, answers: Answer[] = []) {
  const { hub, root } = await hubOf(servers);
  const ws = new Workspace(root);
  ws.mcp = hub;
  const asked: PermissionRequest[] = [];
  ws.ask = async (r) => {
    asked.push(r);
    return answers.shift() ?? "no";
  };
  return { ws, hub, asked };
}
const call = (name: string, input: Record<string, unknown>) => ({ id: "1", name, input });

test("an MCP tool asks first, with its arguments; 'always' is for that tool, in this session", async () => {
  const { ws, asked } = await workspace({ fake: fake() }, ["always", "yes"]);
  expect(ws.specs().map((t) => t.name)).toContain("mcp__fake__echo");
  expect(ws.label(call("mcp__fake__echo", { text: "olá", n: 2 }))).toBe('fake - echo (MCP)(text: "olá", n: 2)');
  expect(await ws.run(call("mcp__fake__echo", { text: "a" }))).toMatchObject({ ok: true });
  expect(asked[0]).toMatchObject({ tool: "MCP", title: "Use fake - echo", input: '{\n  "text": "a"\n}', scope: { kind: "mcp", server: "fake", tool: "echo" } });
  // the same tool again: no question; another tool: a question
  await ws.run(call("mcp__fake__echo", { text: "b" }));
  expect(asked).toHaveLength(1);
  await ws.run(call("mcp__fake__structured", {}));
  expect(asked).toHaveLength(2);
  // a new session asks again
  ws.forget();
  await ws.run(call("mcp__fake__echo", { text: "c" }));
  expect(asked).toHaveLength(3);
});

test("'No' stops the turn; 'allow' in the config lets a tool run without asking; plan mode has no MCP tools", async () => {
  const { ws, asked } = await workspace({ fake: { ...fake(), allow: ["structured"] } }, ["no"]);
  expect(await ws.run(call("mcp__fake__echo", { text: "a" }))).toMatchObject({ ok: false, refused: true });
  expect(await ws.run(call("mcp__fake__structured", {}))).toMatchObject({ ok: true });
  expect(asked).toHaveLength(1);
  ws.mode = "plan";
  expect(ws.specs().some((t) => t.name.startsWith("mcp__"))).toBe(false);
  expect(await ws.run(call("mcp__fake__structured", {}))).toMatchObject({ ok: false, summary: "plan mode: read only" });
});

test("with no one to ask (kli -p), an MCP tool is refused and the answer says how to allow it; '*' allows a whole server", async () => {
  const { ws } = await workspace({ fake: fake(), all: { ...fake(), allow: ["*"] } });
  ws.ask = undefined;
  const r = await ws.run(call("mcp__fake__echo", { text: "a" }));
  expect(r).toMatchObject({ ok: false, denied: true });
  expect(r.output).toContain('put "echo" in the "allow" of the MCP server "fake" in the config');
  // the accept edits mode lets edits through, not an MCP tool: it is not offered here
  expect(r.output).toContain("there is no terminal to ask (run kli interactively).");
  expect((await ws.run(call("Write", { file_path: "a.txt", content: "x" }))).output).toContain("there is no terminal to ask (run kli interactively); with --permission-mode acceptEdits, file edits go through.");
  expect(await ws.run(call("mcp__all__echo", { text: "a" }))).toMatchObject({ ok: true });
});

/** A model that asks for the given tool calls, one turn each, then answers. */
function scripted(turns: { text?: string; toolCalls?: { name: string; input: Record<string, unknown> }[] }[]) {
  const config: Config = { locations: { mac: { type: "machine", providers: { ollama: { type: "server", port: 1, model: "m" } } } }, model: "mac/ollama/m" };
  const seen: ChatRequest[] = [];
  const router = new Router(config, (name, cfg): Provider => ({
    name,
    model: cfg.model,
    async chat(request) {
      seen.push({ ...request, messages: request.messages.map((m) => ({ ...m })) });
      const turn = turns.shift() ?? { text: "done" };
      return { text: turn.text ?? "", ...(turn.toolCalls && { toolCalls: turn.toolCalls.map((c, i) => ({ id: `c${seen.length}-${i}`, ...c })) }) };
    },
  }));
  return { router, seen };
}

test("a session waits for its servers, says where the mcp__ tools come from (with the server's instructions), and the model uses one", async () => {
  const root = folder();
  const hub = new McpHub({ root, version: "1", servers: { notes: fake({ FAKE_MCP_INSTRUCTIONS: "Search before you answer." }) }, store: new McpStore(join(root, "s.json")) });
  hubs.push(hub);
  hub.start(); // not ready yet: the first prompt waits for it
  const ws = new Workspace(root);
  ws.mcp = hub;
  ws.ask = async () => "yes";
  const { router, seen } = scripted([{ toolCalls: [{ name: "mcp__notes__echo", input: { text: "kli" } }] }, { text: "Found it." }]);
  const events: TraceEvent[] = [];
  const session = new Session(router, { id: "t", file: "", record: (e) => void events.push(e) }, undefined, ws);
  const labels: string[] = [];
  const r = await session.send("procure kli nas notas", { onTool: (e) => e.phase === "end" && labels.push(`${e.label} ${e.result!.summary}`) });
  expect(r.text).toBe("Found it.");
  expect(seen[0]!.tools!.some((t) => t.name === "mcp__notes__echo")).toBe(true);
  const system = String(seen[0]!.messages[0]!.content);
  expect(system).toContain("Tools whose names start with mcp__ come from MCP servers the person connected (notes)");
  expect(system).toContain('<mcp-server name="notes">\nSearch before you answer.\n</mcp-server>');
  expect(seen[1]!.messages.at(-1)).toMatchObject({ role: "tool", toolName: "mcp__notes__echo", content: '{"text":"kli"}' });
  expect(labels).toEqual(['notes - echo (MCP)(text: "kli") 1 line']);
  expect(events.find((e) => e.type === "tool")).toMatchObject({ name: "mcp__notes__echo", detail: 'notes - echo (MCP)(text: "kli")', ok: true });
  // in plan mode the system prompt says nothing of them
  ws.mode = "plan";
  await session.send("de novo");
  expect(String(seen.at(-1)!.messages[0]!.content)).not.toContain("mcp__");
});

test("a folder's .mcp.json: its servers start only once approved, as they were then; no is kept; it takes the place of the person's server", async () => {
  const root = folder();
  const store = new McpStore(join(root, "state.json"));
  const project = { notes: fake(), same: fake({ WHICH: "project" }) };
  const first = await hubOf({ same: fake({ WHICH: "config" }) }, { root, project, store });
  // not approved: not started, and the person's server of the same name stays
  expect(status(first.hub, "notes")).toMatchObject({ state: "unapproved", from: "project" });
  expect(status(first.hub, "same")).toMatchObject({ state: "connected", from: "config" });
  expect(first.hub.unapproved().map((s) => s.name)).toEqual(["notes"]);
  await first.hub.approve("notes");
  expect(status(first.hub, "notes").state).toBe("connected");
  store.approve(root, "same", project.same);
  // the next session: approved ones start by themselves, and the folder's "same" is the one used
  const second = await hubOf({ same: fake({ WHICH: "config" }) }, { root, project, store });
  expect(status(second.hub, "notes").state).toBe("connected");
  expect(status(second.hub, "same")).toMatchObject({ state: "connected", from: "project" });
  expect((await second.hub.call("mcp__same__env", { name: "WHICH" })).output).toStartWith("project in ");
  // a changed server asks again; a no is not asked again
  const third = await hubOf({}, { root, project: { notes: fake({ CHANGED: "1" }) }, store });
  expect(status(third.hub, "notes").state).toBe("unapproved");
  third.hub.decline("notes");
  const fourth = await hubOf({}, { root, project: { notes: fake({ CHANGED: "1" }) }, store });
  expect(status(fourth.hub, "notes").state).toBe("declined");
  // a server the file writes wrong is failed with why, never offered
  const bad = await hubOf({}, { root: folder(), project: { broken: { type: "sse", url: "http://x" } as unknown as McpServerConfig } });
  expect(status(bad.hub, "broken")).toMatchObject({ state: "failed" });
  expect(status(bad.hub, "broken").why).toContain("the old SSE transport is not supported");
});

test("the .mcp.json of the folder is read when the hub is made", async () => {
  const root = folder();
  writeFileSync(join(root, ".mcp.json"), JSON.stringify({ mcpServers: { notes: fake() } }));
  const hub = new McpHub({ root, version: "1", store: new McpStore(join(root, "s.json")) });
  hubs.push(hub);
  expect(hub.list().map((s) => [s.name, s.state])).toEqual([["notes", "unapproved"]]);
  writeFileSync(join(root, ".mcp.json"), "{ nope");
  expect(new McpHub({ root, version: "1", store: new McpStore(join(root, "s.json")) }).projectError).toContain(".mcp.json:");
});

test("over HTTP: the session id and the version in every request, the answer as an event stream, a forgotten session started again, DELETE at the end", async () => {
  const http = startFakeHttp();
  https.push(http);
  const { hub } = await hubOf({ web: { type: "http", url: http.url } });
  expect(status(hub, "web")).toMatchObject({ state: "connected", transport: "http", where: http.url });
  const out: string[] = [];
  expect(await hub.call("mcp__web__lookup", { word: "kli" }, undefined, (c) => out.push(c))).toEqual({ ok: true, output: "kli: a word", summary: "1 line" });
  expect(out).toEqual(["looking\n"]);
  const sid = /POST initialize /.test(http.seen[0]!) && http.seen[1]!.split(" ")[2];
  expect(http.seen.slice(0, 3)).toEqual(["POST initialize ", `POST notifications/initialized ${sid} v2025-06-18`, `POST tools/list ${sid} v2025-06-18`]);
  http.forget();
  expect((await hub.call("mcp__web__lookup", { word: "de novo" })).output).toBe("de novo: a word");
  expect(http.seen.filter((s) => s.startsWith("POST initialize"))).toHaveLength(2);
  await hub.close();
  expect(http.seen.at(-1)).toMatch(/^DELETE s\d+$/);
});

test("over HTTP with a key in a header, from ~/.kli/.env", async () => {
  const http = startFakeHttp({ needsHeader: ["x-api-key", "tok-123"] });
  https.push(http);
  const { hub } = await hubOf({ web: { type: "http", url: http.url, headers: { "x-api-key": "${FAKE_TOKEN}" } }, wrong: { type: "http", url: http.url, headers: { Authorization: "Bearer nope" } } });
  expect(status(hub, "web").state).toBe("connected");
  // a key of the person's that is refused is not a sign-in to do: it says so
  expect(status(hub, "wrong")).toMatchObject({ state: "needs-login" });
});

/** The browser: opens the sign-in, which comes straight back to Kli's address with the code. */
const browser = { open: (url: string) => void fetch(url).catch(() => undefined) };

test("OAuth: a server that asks for a sign-in waits for it; the sign-in registers Kli, with PKCE, and the tokens are kept for the next session", async () => {
  const http = startFakeHttp({ auth: true });
  https.push(http);
  const root = folder();
  const store = new McpStore(join(root, "state.json"));
  const { hub } = await hubOf({ web: { type: "http", url: http.url } }, { root, store });
  expect(status(hub, "web")).toMatchObject({ state: "needs-login" });
  expect(status(hub, "web").why).toBe("it asks for a sign-in: sign in with /mcp, or kli mcp login web");
  expect((await hub.login("web", browser)).state).toBe("connected");
  const p = http.authorize!;
  expect(p.get("code_challenge_method")).toBe("S256");
  expect(p.get("resource")).toBe(http.url);
  expect(p.get("scope")).toBe("read"); // the scope its 401 asked for
  expect(p.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  expect(http.seen.filter((s) => s.startsWith("register") || s.startsWith("token"))).toEqual(["register /callback", "token authorization_code"]);
  expect(statSync(store.path).mode & 0o777).toBe(0o600);
  expect(status(hub, "web").signedIn).toBe(true);
  expect((await hub.call("mcp__web__lookup", { word: "x" })).ok).toBe(true);
  // the next session uses the tokens kept
  const next = await hubOf({ web: { type: "http", url: http.url } }, { root: folder(), store });
  expect(status(next.hub, "web").state).toBe("connected");
});

test("OAuth: a token the server no longer takes is renewed with the refresh token; one about to end, before it is sent; sign out forgets it", async () => {
  const http = startFakeHttp({ auth: true, expiresIn: 30 });
  https.push(http);
  const { hub, store } = await hubOf({ web: { type: "http", url: http.url } });
  await hub.login("web", browser);
  // 30 s is inside the minute before the end: the next request renews first
  expect((await hub.call("mcp__web__lookup", { word: "a" })).ok).toBe(true);
  expect(http.seen.filter((s) => s === "token refresh_token").length).toBeGreaterThan(0);
  http.expireTokens();
  expect((await hub.call("mcp__web__lookup", { word: "b" })).ok).toBe(true);
  await hub.logout("web");
  expect(status(hub, "web").state).toBe("needs-login");
  expect(store.auth(http.url)?.tokens).toBeUndefined();
});

test("OAuth: a server that registers no clients needs one made by hand; its secret comes from ~/.kli/.env and goes to the token request", async () => {
  const http = startFakeHttp({ auth: true, register: false, client: { id: "made-by-hand", secret: "s3cret" } });
  https.push(http);
  const { hub } = await hubOf({
    bare: { type: "http", url: http.url },
    hand: { type: "http", url: http.url, oauth: { clientId: "made-by-hand", clientSecretEnv: "FAKE_CLIENT_SECRET", scopes: ["read", "write"] } },
  });
  expect(hub.login("bare", browser)).rejects.toThrow('does not register clients by itself: make an OAuth client for Kli there (a desktop app) and give it in the server\'s "oauth"');
  expect((await hub.login("hand", browser)).state).toBe("connected");
  expect(http.authorize!.get("client_id")).toBe("made-by-hand");
  expect(http.authorize!.get("scope")).toBe("read write");
  expect(http.tokenBody!.get("client_secret")).toBe("s3cret");
  expect(http.seen.some((s) => s.startsWith("register"))).toBe(false);
});

test("OAuth with Google: the sign-in asks for the refresh token (offline, consent) and sends no resource", async () => {
  const http = startFakeHttp({ auth: true, register: false, authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth" });
  https.push(http);
  const { hub } = await hubOf({ gmail: { type: "http", url: http.url, oauth: { clientId: "x.apps.googleusercontent.com" } } });
  const controller = new AbortController();
  let opened = "";
  const going = hub.login("gmail", { open: (url) => ((opened = url), controller.abort()), signal: controller.signal });
  expect(going).rejects.toThrow("the sign-in was stopped");
  await going.catch(() => undefined);
  const p = new URL(opened).searchParams;
  expect(p.get("access_type")).toBe("offline");
  expect(p.get("prompt")).toBe("consent");
  expect(p.has("resource")).toBe(false);
  expect(isGoogle("https://oauth2.googleapis.com/token")).toBe(true);
  expect(isGoogle("https://example.com/token")).toBe(false);
});

test("OAuth: a sign-in the server refuses, even renewed, is not asked for again: the server failed, with why; with Google, its two causes", async () => {
  const http = startFakeHttp({ auth: true });
  https.push(http);
  const { hub } = await hubOf({ web: { type: "http", url: http.url } });
  expect((await hub.login("web", browser)).state).toBe("connected");
  // from now on every token is refused: the call renews once, is refused again, and the model is not sent to a sign-in
  http.refuseTokens();
  const why = "it refused the sign-in, even renewed (invalid_token): signing in again would not help";
  expect(await hub.call("mcp__web__lookup", { word: "x" })).toEqual({ ok: false, output: `The MCP server web refused the person's sign-in: ${why}.`, summary: "sign-in refused" });
  expect(http.seen.filter((s) => s === "token refresh_token")).toHaveLength(1);
  expect(status(hub, "web")).toMatchObject({ state: "failed", why });
  // a new sign-in is refused the same way: the server failed, with why, instead of asking for one more
  expect(await hub.login("web", browser)).toMatchObject({ state: "failed", why });
  expect(refusedWhy("it refused the sign-in, even renewed (invalid_token)", "https://gmailmcp.googleapis.com/mcp/v1", "https://oauth2.googleapis.com/token")).toBe(
    'it refused the sign-in, even renewed (invalid_token): Google does so when the OAuth client is not marked "Use this client for an AI-powered agent", or when its project has not turned on gmailmcp.googleapis.com',
  );
});

test("the parameters of a WWW-Authenticate header", () => {
  const h = 'Bearer resource_metadata="https://x.example/.well-known/oauth-protected-resource/mcp", scope="read write", error=invalid_token';
  expect(challengeParam(h, "resource_metadata")).toBe("https://x.example/.well-known/oauth-protected-resource/mcp");
  expect(challengeParam(h, "scope")).toBe("read write");
  expect(challengeParam(h, "error")).toBe("invalid_token");
  expect(challengeParam(undefined, "scope")).toBeUndefined();
});

test("the config: stdio and http servers as Claude Code writes them, Kli's own fields, and what is wrong said by name", () => {
  const ok = validateConfig({ locations: {}, mcpServers: { rag: { command: "uvx", args: ["rag-mcp"], env: { K: "${KEY}" }, allow: ["search"] }, web: { type: "http", url: "https://x.example/mcp", headers: { Authorization: "Bearer ${T}" }, oauth: { clientId: "c", clientSecretEnv: "C_SECRET", scopes: ["a"], callbackPort: 8765 } } } });
  expect(Object.keys(ok.mcpServers!)).toEqual(["rag", "web"]);
  expect(mcpServerProblems("x", { type: "sse", url: "http://x" } as unknown as McpServerConfig)[0]).toContain("the old SSE transport is not supported");
  expect(mcpServerProblems("x", {})).toEqual(['MCP server "x": "command" is what starts it, as "npx", with "args"; or "type": "http" and a "url"']);
  expect(mcpServerProblems("x", { type: "http", url: "ftp://x" })).toEqual(['MCP server "x": "url" is its address, as "https://example.com/mcp"']);
  expect(mcpServerProblems("x", { command: "a", url: "http://x" })).toEqual(['MCP server "x": a server that runs on this machine (stdio) has no "url", "headers" or "oauth"']);
  expect(mcpServerProblems("x", { type: "http", url: "http://x", oauth: { clientSecretEnv: "sk-live-123 secret" } })).toEqual([
    'MCP server "x": "oauth.clientSecretEnv" is the name of the variable that has the secret (in ~/.kli/.env), not the secret',
    'MCP server "x": "oauth.clientSecretEnv" goes with "oauth.clientId"',
  ]);
  expect(mcpServerProblems("x y", { command: "a" })).toEqual(['MCP server "x y": use letters, digits, dot, dash or underscore']);
  expect(() => validateConfig({ locations: {}, mcpServers: { x: { command: "a", allow: "all" } } })).toThrow('"allow" is a list of its tools');
  const added = putMcpServer({ locations: {} }, "rag", { command: "uvx" });
  expect(added.mcpServers).toEqual({ rag: { command: "uvx" } });
  expect(removeMcpServer(added, "rag").mcpServers).toBeUndefined();
  expect(() => removeMcpServer(added, "nope")).toThrow('there is no MCP server "nope" in the config (there is rag)');
});

const rich = (env: Record<string, string> = {}) => fake({ FAKE_MCP_RICH: "1", ...env });

test("resources: every page of a server's list and its templates; the two tools only while a server has resources, and not in plan mode", async () => {
  const { ws, hub } = await workspace({ fake: rich(), plain: fake() });
  const s = status(hub, "fake");
  expect(s.resources.map((r) => r.uri)).toEqual(["file:///notes.md", "multi://both", "blob://logo.png"]);
  expect(s.templates).toEqual([{ uriTemplate: "db://rows/{id}", name: "row", description: "A row by its id" }]);
  expect(s.prompts.map((p) => p.name)).toEqual(["review", "hello", "daily summary", "broken"]);
  expect(status(hub, "plain")).toMatchObject({ resources: [], templates: [], prompts: [] });
  const names = ws.specs().map((t) => t.name);
  expect(names).toContain("ListMcpResourcesTool");
  expect(names).toContain("ReadMcpResourceTool");
  // after Kli's own tools, before the servers'
  expect(names.indexOf("ReadMcpResourceTool")).toBeLessThan(names.indexOf("mcp__fake__echo"));
  ws.mode = "plan";
  expect(ws.specs().some((t) => t.name.includes("McpResource"))).toBe(false);
  expect(await ws.run(call("ListMcpResourcesTool", {}))).toMatchObject({ ok: false, summary: "plan mode: read only" });
  // a server without resources: no such tools
  const none = await workspace({ plain: fake() });
  expect(none.ws.specs().some((t) => t.name.includes("McpResource"))).toBe(false);
  expect((await none.ws.run(call("ListMcpResourcesTool", {}))).output).toStartWith("There is no tool called ListMcpResourcesTool.");
});

test("ListMcpResourcesTool: free, each resource with its server, asked again of the server; one server, an unknown one, one without resources", async () => {
  const { ws, hub, asked } = await workspace({ fake: rich(), plain: fake() }, ["yes"]);
  expect(ws.label(call("ListMcpResourcesTool", {}))).toBe("ListMcpResourcesTool()");
  expect(ws.label(call("ListMcpResourcesTool", { server: "fake" }))).toBe("ListMcpResourcesTool(fake)");
  const r = await ws.run(call("ListMcpResourcesTool", {}));
  expect(r).toMatchObject({ ok: true, summary: "3 resources and 1 template" });
  const items = JSON.parse(r.output);
  expect(items[0]).toEqual({ server: "fake", uri: "file:///notes.md", name: "notes.md", description: "The notes", mimeType: "text/markdown" });
  expect(items.at(-1)).toMatchObject({ server: "fake", uriTemplate: "db://rows/{id}" });
  expect(asked).toHaveLength(0);
  // a new resource (list_changed) is in the list from then on
  expect(await ws.run(call("mcp__fake__touch", {}))).toMatchObject({ ok: true });
  expect(await until(() => status(hub, "fake").resources.some((r) => r.uri === "file:///new.md"))).toBe(true);
  expect(JSON.parse((await ws.run(call("ListMcpResourcesTool", { server: "fake" }))).output).map((i: { uri?: string }) => i.uri)).toContain("file:///new.md");
  expect(await ws.run(call("ListMcpResourcesTool", { server: "nope" }))).toMatchObject({ ok: false, output: "There is no MCP server called nope. The servers with resources are fake." });
  expect(await ws.run(call("ListMcpResourcesTool", { server: "plain" }))).toMatchObject({ ok: false, output: "plain has no resources." });
});

test("ReadMcpResourceTool asks first; 'always' is for that server's resources; the text as it is, several pieces apart, a blob said and not sent", async () => {
  const { ws, asked } = await workspace({ fake: rich() }, ["always"]);
  expect(ws.label(call("ReadMcpResourceTool", { server: "fake", uri: "file:///notes.md" }))).toBe("ReadMcpResourceTool(fake: file:///notes.md)");
  expect(await ws.run(call("ReadMcpResourceTool", { server: "fake", uri: "file:///notes.md" }))).toEqual({ ok: true, output: "# Notes\nbuy milk", summary: "2 lines" });
  expect(asked).toEqual([expect.objectContaining({ tool: "MCP", title: "Read file:///notes.md from fake", scope: { kind: "mcp", server: "fake", tool: "ReadMcpResourceTool" } })]);
  // the same server again: no question
  expect((await ws.run(call("ReadMcpResourceTool", { server: "fake", uri: "multi://both" }))).output).toBe(
    '<resource uri="multi://both/a">\nfirst\n</resource>\n<resource uri="multi://both/b" mimeType="application/pdf">\n[binary content (application/pdf) left out: Kli works with text only]\n</resource>',
  );
  expect((await ws.run(call("ReadMcpResourceTool", { server: "fake", uri: "blob://logo.png" }))).output).toBe("[binary content (image/png) left out: Kli works with text only]");
  expect((await ws.run(call("ReadMcpResourceTool", { server: "fake", uri: "db://rows/42" }))).output).toBe("row 42");
  const missing = await ws.run(call("ReadMcpResourceTool", { server: "fake", uri: "file:///nope" }));
  expect(missing).toMatchObject({ ok: false, output: "The MCP server fake could not read file:///nope: Resource not found: file:///nope" });
  expect(asked).toHaveLength(1);
  // what is missing or wrong is said without a question
  expect(await ws.run(call("ReadMcpResourceTool", { server: "fake" }))).toMatchObject({ ok: false, summary: "invalid arguments" });
  expect((await ws.run(call("ReadMcpResourceTool", { server: "nope", uri: "x://y" }))).output).toBe("There is no MCP server called nope. The servers with resources are fake.");
  expect(asked).toHaveLength(1);
});

test("reading a resource with no one to ask (kli -p) is refused with how to allow it; ReadMcpResourceTool or '*' in 'allow' lets it read", async () => {
  const { ws } = await workspace({ fake: rich(), reads: { ...rich(), allow: ["ReadMcpResourceTool"] }, all: { ...rich(), allow: ["*"] } });
  ws.ask = undefined;
  const r = await ws.run(call("ReadMcpResourceTool", { server: "fake", uri: "file:///notes.md" }));
  expect(r).toMatchObject({ ok: false, denied: true });
  expect(r.output).toContain('put "ReadMcpResourceTool" in the "allow" of the MCP server "fake" in the config');
  expect(await ws.run(call("ReadMcpResourceTool", { server: "reads", uri: "file:///notes.md" }))).toMatchObject({ ok: true });
  expect(await ws.run(call("ReadMcpResourceTool", { server: "all", uri: "file:///notes.md" }))).toMatchObject({ ok: true });
  // allowing the reads does not allow the tools
  expect(await ws.run(call("mcp__reads__echo", { text: "a" }))).toMatchObject({ ok: false, denied: true });
});

test("prompts: typed as /mcp__<server>__<prompt> or /<server>:<prompt>; the arguments in order, in quotes, the last takes the rest; the messages as one text", async () => {
  const { hub } = await hubOf({ fake: rich(), "my.docs": rich() });
  expect(hub.prompts().map((p) => p.command)).toEqual([
    "mcp__fake__review",
    "mcp__fake__hello",
    "mcp__fake__daily_summary",
    "mcp__fake__broken",
    "mcp__my_docs__review",
    "mcp__my_docs__hello",
    "mcp__my_docs__daily_summary",
    "mcp__my_docs__broken",
  ]);
  const review = hub.findPrompt("mcp__fake__review")!;
  expect(hub.findPrompt("fake:review")).toEqual(review);
  expect(hub.findPrompt("my.docs:daily summary")?.command).toBe("mcp__my_docs__daily_summary");
  expect(hub.findPrompt("mcp__fake__nope")).toBeUndefined();
  expect(promptUsage(review)).toBe("/mcp__fake__review <file> [focus]");
  expect(promptArguments(review, " src/a.ts")).toEqual({ file: "src/a.ts" });
  expect(promptArguments(review, ' "my file.ts" the names and the tests')).toEqual({ file: "my file.ts", focus: "the names and the tests" });
  expect(promptArguments(review, " a 'one thing'")).toEqual({ file: "a", focus: "one thing" });
  expect(() => promptArguments(review, "  ")).toThrow("/mcp__fake__review needs file: /mcp__fake__review <file> [focus]");
  expect(() => promptArguments(hub.findPrompt("fake:hello")!, " x")).toThrow("/mcp__fake__hello takes no arguments");
  expect(await hub.getPrompt(review, { file: "a.ts", focus: "names" })).toBe("Review a.ts, looking at names.\n\nRule: be brief.\n\n[image (image/png) left out: Kli works with text only]");
  expect(await hub.getPrompt(hub.findPrompt("fake:hello")!, {})).toBe("Say hello.");
  expect(hub.getPrompt(hub.findPrompt("fake:broken")!, {})).rejects.toThrow("fake could not give the prompt broken: no prompt broken");
  expect(promptText({ messages: [] })).toBe("");
});

test("a tool called by its own name, when only one server has it; by more than one, the answer says the whole names; Kli's own tools are never taken", async () => {
  const one = (who: string, tools: string) => fake({ FAKE_MCP_TOOLS: tools, FAKE_MCP_WHO: who });
  const { ws, hub, asked } = await workspace({ chat: one("chat", "list_spaces,search,Read"), rag: one("rag", "search") }, ["yes", "yes"]);
  expect(hub.target("list_spaces")).toEqual({ server: "chat", tool: "list_spaces" });
  expect(ws.label(call("list_spaces", {}))).toBe("chat - list_spaces (MCP)()");
  expect(await ws.run(call("list_spaces", {}))).toMatchObject({ ok: true, output: "list_spaces of chat" });
  expect(asked[0]).toMatchObject({ title: "Use chat - list_spaces", scope: { kind: "mcp", server: "chat", tool: "list_spaces" } });
  const both = await ws.run(call("search", {}));
  expect(both).toMatchObject({ ok: false, output: "search is a tool of more than one MCP server: call it by its whole name, mcp__chat__search or mcp__rag__search." });
  expect(await ws.run(call("mcp__rag__search", {}))).toMatchObject({ ok: true, output: "search of rag" });
  // Read is Kli's: the server's Read only by its whole name
  expect(ws.label(call("Read", { file_path: "x.txt" }))).toBe("Read(x.txt)");
  expect((await ws.run(call("Read", { file_path: "x.txt" }))).output).not.toContain("of chat");
  expect(hub.target("mcp__chat__Read")).toEqual({ server: "chat", tool: "Read" });
});
