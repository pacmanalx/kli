import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArgsError, parseArgs } from "../src/cli/args.ts";
import { parseAdd } from "../src/cli/mcp-command.ts";
import { serverDetail, serverRows, stateWords } from "../src/cli/mcp-view.ts";
import { permissionOverlay } from "../src/cli/permission.ts";
import type { McpServerStatus } from "../src/core/index.ts";

const base = mkdtempSync(join(tmpdir(), "kli-mcp-cli-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

test("kli mcp takes every word after it, the server's own flags too", () => {
  expect(parseArgs(["mcp"])).toEqual({ command: "mcp", mcp: [], print: false, json: false });
  expect(parseArgs(["mcp", "list", "--json"])).toMatchObject({ command: "mcp", mcp: ["list", "--json"], json: true });
  expect(parseArgs(["mcp", "add", "rag", "--", "uvx", "rag-mcp", "--port", "1"]).mcp).toEqual(["add", "rag", "--", "uvx", "rag-mcp", "--port", "1"]);
});

test("kli mcp add: a command (after -- or not), an address, and the flags of Claude Code and Kli's", () => {
  expect(parseAdd(["rag", "--", "uvx", "rag-mcp", "--verbose"])).toEqual({ name: "rag", server: { command: "uvx", args: ["rag-mcp", "--verbose"] } });
  expect(parseAdd(["-e", "KEY=${RAG_KEY}", "--allow", "search", "rag", "uvx", "rag-mcp"])).toEqual({ name: "rag", server: { command: "uvx", args: ["rag-mcp"], env: { KEY: "${RAG_KEY}" }, allow: ["search"] } });
  expect(parseAdd(["--transport", "http", "-H", "Authorization: Bearer ${T}", "web", "https://example.com/mcp"])).toEqual({ name: "web", server: { type: "http", url: "https://example.com/mcp", headers: { Authorization: "Bearer ${T}" } } });
  // an address alone is http
  expect(parseAdd(["web", "https://example.com/mcp"]).server).toEqual({ type: "http", url: "https://example.com/mcp" });
  expect(parseAdd(["--client-id", "x.apps.googleusercontent.com", "--client-secret-env", "GMAIL_SECRET", "--scope", "a", "--scope", "b", "--callback-port", "8765", "gmail", "https://gmailmcp.googleapis.com/mcp/v1"]).server).toEqual({
    type: "http",
    url: "https://gmailmcp.googleapis.com/mcp/v1",
    oauth: { clientId: "x.apps.googleusercontent.com", clientSecretEnv: "GMAIL_SECRET", scopes: ["a", "b"], callbackPort: 8765 },
  });
  expect(() => parseAdd(["--transport", "sse", "x", "http://a"])).toThrow("the old SSE transport is not supported");
  expect(() => parseAdd(["x"])).toThrow(ArgsError);
  expect(() => parseAdd(["-H", "A: b", "x", "--", "npx", "y"])).toThrow("--header and the OAuth flags are for an http server");
  expect(() => parseAdd(["--transport", "http", "-e", "A=b", "x", "https://a"])).toThrow("--env is for a server Kli starts");
});

const s = (more: Partial<McpServerStatus>): McpServerStatus => ({ name: "rag", from: "config", transport: "stdio", where: "uvx rag-mcp", state: "connected", tools: [], resources: [], templates: [], prompts: [], ...more });

test("kli mcp list: a line for each server, and what to do about one that is not connected", () => {
  const rows = serverRows(
    [
      s({ tools: [{ name: "search" }, { name: "add" }], ms: 300 }),
      s({ name: "web", transport: "http", where: "https://example.com/mcp", state: "needs-login", why: "it asks for a sign-in: sign in with /mcp, or kli mcp login web" }),
      s({ name: "notes", from: "project", state: "unapproved" }),
      s({ name: "old", state: "failed", why: "command not found: old-mcp" }),
    ],
    false,
  );
  expect(rows).toEqual([
    "✓ rag    connected · 2 tools  stdio · uvx rag-mcp",
    "! web    needs a sign-in  http · https://example.com/mcp",
    "  ⎿ it asks for a sign-in: sign in with /mcp, or kli mcp login web",
    "! notes  in this folder's .mcp.json, not approved yet  stdio · uvx rag-mcp · .mcp.json",
    "  ⎿ it starts once approved: kli in this folder asks, or kli mcp approve notes",
    "✕ old    failed  stdio · uvx rag-mcp",
    "  ⎿ command not found: old-mcp",
  ]);
  expect(stateWords(s({ tools: [{ name: "a" }], signedIn: true }))).toBe("connected · 1 tool · signed in");
  // the prompts and the resources (templates count) only when it has them
  expect(stateWords(s({ tools: [{ name: "a" }, { name: "b" }], prompts: [{ name: "review" }], resources: [{ uri: "file:///a", name: "a" }], templates: [{ uriTemplate: "db://{id}", name: "row" }] }))).toBe("connected · 2 tools · 1 prompt · 2 resources");
});

test("kli mcp get: the tools, the prompts as they are typed, and the resources with their templates", () => {
  const rows = serverDetail(
    s({
      name: "my.docs",
      tools: [{ name: "search", description: "Searches\nthe docs" }],
      prompts: [{ name: "review", description: "Reviews a file", arguments: [{ name: "file", required: true }, { name: "focus" }] }],
      resources: [{ uri: "file:///notes.md", name: "notes.md", description: "The notes" }],
      templates: [{ uriTemplate: "db://rows/{id}", name: "row" }],
    }),
    false,
  );
  expect(rows.slice(1)).toEqual([
    "",
    "tools",
    "  search  Searches",
    "",
    "prompts",
    "  /mcp__my_docs__review <file> [focus]  Reviews a file",
    "",
    "resources",
    "  file:///notes.md  notes.md: The notes",
    "  db://rows/{id}    row",
  ]);
});

test("the question before an MCP tool: its arguments, and 'don't ask again' for that tool", () => {
  const o = permissionOverlay({ tool: "MCP", title: "Use rag - search", input: '{\n  "query": "kli"\n}', scope: { kind: "mcp", server: "rag", tool: "search" } }, () => {});
  const rows = o.rows(100, 30).rows.join("\n").replace(/\x1b\[[0-9;]*m/g, "");
  expect(rows).toContain("Use rag - search · MCP needs your permission");
  expect(rows).toContain('   "query": "kli"');
  expect(rows).toContain("Yes, and don't ask again this session for rag - search");
  // reading a resource: the "always" is for the server's resources
  const read = permissionOverlay({ tool: "MCP", title: "Read file:///notes.md from rag", scope: { kind: "mcp", server: "rag", tool: "ReadMcpResourceTool" } }, () => {});
  const shown = read.rows(100, 30).rows.join("\n").replace(/\x1b\[[0-9;]*m/g, "");
  expect(shown).toContain("Read file:///notes.md from rag · MCP needs your permission");
  expect(shown).toContain("Yes, and don't ask again this session for the resources of rag");
});

test("the question before a link that leaves the folder: where it leads, wrapped, and 'don't ask again' for that place", () => {
  const plain = (o: ReturnType<typeof permissionOverlay>, cols: number) => o.rows(cols, 30).rows.map((r) => r.replace(/\x1b\[[0-9;]*m/g, "").trimEnd());
  const link = { link: "vendor", to: "/srv/shared/libraries/common", write: false };
  const read = plain(permissionOverlay({ tool: "Read", title: "Read vendor/a.ts", links: [link], scope: { kind: "links" } }, () => {}), 50);
  expect(read.slice(0, 4).join(" ").replace(/ +/g, " ")).toBe(" Read vendor/a.ts · Read needs your permission vendor leads to /srv/shared/libraries/common, outside the folder");
  expect(plain(permissionOverlay({ tool: "Read", title: "Read vendor/a.ts", links: [link], scope: { kind: "links" } }, () => {}), 100).join("\n")).toContain("2. Yes, and don't ask again this session for what vendor leads to");
  const both = { tool: "Bash", title: "Run x", command: "echo oi > vendor/w && cat nota.txt", links: [{ ...link, write: true }, { ...link, link: "nota.txt", to: "/srv/nota.txt" }], scope: { kind: "command" as const, rules: [{ words: ["echo", "oi"], exact: false }] } };
  expect(plain(permissionOverlay(both, () => {}), 100).join("\n")).toContain("2. Yes, and don't ask again this session for echo oi commands and these links (read and write)");
});

test("kli mcp add and remove change the config file (with the one before kept as .bak)", async () => {
  const { Core } = await import("../src/core/index.ts");
  const { mcpCommand } = await import("../src/cli/mcp-command.ts");
  const path = join(base, "config.json");
  writeFileSync(path, JSON.stringify({ locations: {} }));
  const { loadConfig } = await import("../src/core/config.ts");
  const log = console.log;
  const said: string[] = [];
  console.log = (...a: unknown[]) => void said.push(a.join(" "));
  try {
    expect(await mcpCommand(new Core(loadConfig(path), path), ["add", "rag", "--", "uvx", "rag-mcp"], "1")).toBe(0);
    expect(JSON.parse(readFileSync(path, "utf8")).mcpServers).toEqual({ rag: { command: "uvx", args: ["rag-mcp"] } });
    expect(said[0]).toContain(`added the MCP server rag in ${path}`);
    expect(JSON.parse(readFileSync(`${path}.bak`, "utf8"))).toEqual({ locations: {} });
    expect(await mcpCommand(new Core(loadConfig(path), path), ["remove", "rag"], "1")).toBe(0);
    expect(JSON.parse(readFileSync(path, "utf8")).mcpServers).toBeUndefined();
    expect(mcpCommand(new Core(loadConfig(path), path), ["nope"], "1")).rejects.toThrow("kli mcp nope: unknown");
  } finally {
    console.log = log;
  }
});

/** The real kli, with a config and keys of its own. */
async function kli(home: string, ...words: string[]): Promise<{ code: number; err: string }> {
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, "..", "src", "cli", "main.ts"), ...words], {
    cwd: home,
    env: { ...process.env, KLI_CONFIG: join(home, "config.json"), KLI_ENV: join(home, ".env"), NO_COLOR: "1", NOT_THERE: undefined },
    stdout: "ignore",
    stderr: "pipe",
  });
  const err = await new Response(proc.stderr).text();
  return { code: await proc.exited, err };
}

test("kli mcp login and logout say what is wrong in a line, not as an unexpected error with the code's stack", async () => {
  const home = mkdtempSync(join(base, "login-"));
  writeFileSync(join(home, "config.json"), JSON.stringify({ locations: {}, sessions: { dir: join(home, "sessions") }, mcpServers: { rag: { command: "uvx", args: ["rag-mcp"] }, key: { type: "http", url: "https://example.com/mcp", headers: { Authorization: "Bearer x" } }, var: { type: "http", url: "${NOT_THERE}" } } }));
  const there = "(there is rag, key, var)";
  expect(await kli(home, "mcp", "login", "nope")).toEqual({ code: 2, err: `kli: there is no MCP server "nope" ${there}\n` });
  expect(await kli(home, "mcp", "logout", "nope")).toEqual({ code: 2, err: `kli: there is no MCP server "nope" ${there}\n` });
  expect(await kli(home, "mcp", "login", "rag")).toEqual({ code: 2, err: "kli: rag runs on this machine (stdio): it signs in by itself\n" });
  expect(await kli(home, "mcp", "login", "key")).toEqual({ code: 2, err: 'kli: key sends its key in "headers": no sign-in to do\n' });
  expect(await kli(home, "mcp", "login", "var")).toEqual({ code: 2, err: "kli: var needs NOT_THERE: put it in ~/.kli/.env (or the environment)\n" });
});

test("kli mcp login: a sign-in that does not go through says why, and exits 1", async () => {
  const home = mkdtempSync(join(base, "oauth-"));
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("no", { status: 404 }) });
  try {
    const at = `127.0.0.1:${server.port}`;
    writeFileSync(join(home, "config.json"), JSON.stringify({ locations: {}, sessions: { dir: join(home, "sessions") }, mcpServers: { web: { type: "http", url: `http://${at}/mcp` } } }));
    expect(await kli(home, "mcp", "login", "web")).toEqual({ code: 1, err: `kli: cannot find where ${at} signs in (no OAuth metadata at http://${at})\n` });
  } finally {
    server.stop(true);
  }
});
