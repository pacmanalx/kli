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
