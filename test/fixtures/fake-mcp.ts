// An MCP server for the tests, over stdio: one JSON-RPC message per line. Its tools come in two pages; what each does
// is below. FAKE_MCP_MODE changes how it starts: "crash" (exits saying why), "silent" (never answers initialize),
// "noise" (prints a line that is not JSON first), "old" (answers with a version Kli does not speak). With
// FAKE_MCP_RICH it also has resources (in two pages, with a template) and prompts; FAKE_MCP_TOOLS names its only
// tools (each says its name back), for servers whose tools share a name. FAKE_MCP_ASK gives it only the tools that ask
// the person something (elicitation), and the mode "java" refuses a handshake that names the modes of elicitation, as
// Java's SDK does up to 0.17.0.
import { appendFileSync } from "node:fs";

const mode = process.env.FAKE_MCP_MODE ?? "";
const log = (line: string) => process.env.FAKE_MCP_LOG && appendFileSync(process.env.FAKE_MCP_LOG, line + "\n");
const send = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\n");

if (mode === "crash") {
  console.error("loading the config…");
  console.error("boom: missing config");
  process.exit(3);
}
if (mode === "noise") console.log("starting the fake server, version 1");

const page1 = [
  { name: "echo", description: "Says back what it got", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
  { name: "fail", description: "Always fails", inputSchema: { type: "object", properties: {} } },
];
const page2: { name: string; description?: string; inputSchema: Record<string, unknown> }[] = [
  { name: "image", inputSchema: { type: "object" } },
  { name: "structured", inputSchema: { type: "object" } },
  { name: "slow", description: "Waits until it is cancelled", inputSchema: { type: "object" } },
  { name: "roots", description: "The roots the client has", inputSchema: { type: "object" } },
  { name: "grow", description: "Adds a tool", inputSchema: { type: "object" } },
  { name: "progress", inputSchema: { type: "object" } },
  { name: "env", inputSchema: { type: "object", properties: { name: { type: "string" } } } },
  { name: "big", inputSchema: { type: "object" } },
  { name: "quit", description: "The server exits", inputSchema: { type: "object" } },
  { name: "dotted.name", description: "A name with a dot", inputSchema: { $schema: "http://json-schema.org/draft-07/schema#", type: "object", properties: { a: { anyOf: [{ type: "string" }, { type: "number" }] } } } },
];

const rich = !!process.env.FAKE_MCP_RICH;
const asks = ["form", "page", "needs_page", "nag", "impatient", "later", "odd"];
const only = process.env.FAKE_MCP_ASK ? asks : process.env.FAKE_MCP_TOOLS?.split(",");
const resources1 = [
  { uri: "file:///notes.md", name: "notes.md", description: "The notes", mimeType: "text/markdown", icons: [{ src: "data:image/png;base64,aGk=" }], _meta: { row: 1 } },
  { uri: "multi://both", name: "both" },
];
const resources2 = [{ uri: "blob://logo.png", name: "logo.png", mimeType: "image/png" }];
const templates = [{ uriTemplate: "db://rows/{id}", name: "row", description: "A row by its id" }];
const prompts = [
  { name: "review", description: "Reviews a file", arguments: [{ name: "file", required: true }, { name: "focus" }] },
  { name: "hello" },
  { name: "daily summary", title: "Daily summary" },
  { name: "broken" },
];

function read(id: number, uri: string) {
  const reply = (contents: unknown[]) => send({ jsonrpc: "2.0", id, result: { contents } });
  if (uri === "file:///notes.md") return reply([{ uri, mimeType: "text/markdown", text: "# Notes\nbuy milk" }]);
  if (uri === "multi://both") return reply([{ uri: "multi://both/a", text: "first" }, { uri: "multi://both/b", mimeType: "application/pdf", blob: "aGk=" }]);
  if (uri === "blob://logo.png") return reply([{ uri, mimeType: "image/png", blob: "aGk=" }]);
  const row = /^db:\/\/rows\/(\w+)$/.exec(uri);
  if (row) return reply([{ uri, text: `row ${row[1]}` }]);
  send({ jsonrpc: "2.0", id, error: { code: -32002, message: `Resource not found: ${uri}` } });
}

function prompt(id: number, name: string, args: Record<string, string>) {
  const reply = (messages: unknown[]) => send({ jsonrpc: "2.0", id, result: { description: "a prompt", messages } });
  if (name === "review")
    return reply([
      { role: "user", content: { type: "text", text: `Review ${args.file}${args.focus ? `, looking at ${args.focus}` : ""}.` } },
      { role: "user", content: { type: "resource", resource: { uri: "file:///rules.md", text: "Rule: be brief." } } },
      { role: "user", content: { type: "image", data: "aGk=", mimeType: "image/png" } },
    ]);
  if (name === "hello") return reply([{ role: "user", content: { type: "text", text: "Say hello." } }]);
  if (name === "daily summary") return reply([{ role: "user", content: { type: "text", text: JSON.stringify(args) } }]);
  send({ jsonrpc: "2.0", id, error: { code: -32602, message: `no prompt ${name}` } });
}

let nextId = 1000;
const asked = new Map<number, (result: unknown) => void>();
const ask = (method: string, params?: unknown) =>
  new Promise<unknown>((resolve) => {
    const id = nextId++;
    asked.set(id, resolve);
    send({ jsonrpc: "2.0", id, method, ...(params !== undefined && { params }) });
  });
const contact = {
  message: "Who are you?",
  requestedSchema: { type: "object", properties: { name: { type: "string", title: "Name" }, age: { type: "integer", minimum: 18 } }, required: ["name"] },
};
const signIn = { mode: "url", elicitationId: "e1", url: "https://example.com/connect?e=1", message: "Sign in to go on." };
/** The person went to the page needs_page asks for. */
let visited = false;
const text = (t: string) => ({ content: [{ type: "text", text: t }] });

async function call(id: number, name: string, args: Record<string, unknown>, meta?: { progressToken?: unknown }) {
  const reply = (result: unknown) => send({ jsonrpc: "2.0", id, result });
  switch (name) {
    case "echo":
      return reply(text(JSON.stringify(args)));
    case "fail":
      return reply({ content: [{ type: "text", text: "it broke\nsecond line" }], isError: true });
    case "image":
      return reply({ content: [{ type: "text", text: "a chart:" }, { type: "image", data: "aGk=", mimeType: "image/png" }, { type: "resource_link", uri: "file:///x.csv", name: "x.csv" }] });
    case "structured":
      return reply({ content: [], structuredContent: { total: 3, items: ["a", "b"] } });
    case "slow":
      log(`slow ${id}`);
      return; // answers only by being cancelled
    case "roots":
      return reply(text(JSON.stringify(await ask("roots/list"))));
    case "grow":
      page2.push({ name: "extra", inputSchema: { type: "object" } });
      send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
      return reply(text("grown"));
    case "progress":
      send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: meta?.progressToken, progress: 1, total: 2, message: "half way" } });
      return reply(text("done"));
    case "env":
      return reply(text(`${process.env[String(args.name)] ?? "(none)"} in ${process.cwd()}`));
    case "big":
      return reply(text("x".repeat(50_000)));
    case "quit":
      console.error("bye: the server quits");
      process.exit(0);
    case "form":
      return reply(text(JSON.stringify(await ask("elicitation/create", contact))));
    case "page":
      return reply(text(JSON.stringify(await ask("elicitation/create", signIn))));
    case "odd":
      return reply(text(JSON.stringify(await ask("elicitation/create", { message: "?", requestedSchema: { type: "object", properties: { deep: { type: "object" } } } }))));
    case "needs_page": {
      if (visited) return reply(text("in"));
      send({ jsonrpc: "2.0", id, error: { code: -32042, message: "open a page first", data: { elicitations: [signIn] } } });
      // "done": the server says so by itself, after that many ms; without it, only the person does
      if (args.done)
        setTimeout(() => {
          visited = true;
          send({ jsonrpc: "2.0", method: "notifications/elicitation/complete", params: { elicitationId: "someone-elses" } });
          send({ jsonrpc: "2.0", method: "notifications/elicitation/complete", params: { elicitationId: "e1" } });
        }, Number(args.done));
      else visited = !!args.visit;
      return;
    }
    case "nag": {
      const answers: unknown[] = [];
      for (let i = 0; i < 6; i++) answers.push(((await ask("elicitation/create", contact)) as { action: string }).action);
      return reply(text(answers.join(" ")));
    }
    case "impatient": {
      const question = nextId;
      void ask("elicitation/create", contact).then(() => log("impatient answered"));
      await Bun.sleep(100);
      send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: question, reason: "too slow" } });
      await Bun.sleep(100);
      return reply(text("went on without it"));
    }
    case "later":
      setTimeout(() => void ask("elicitation/create", contact).then((r) => log(`later ${JSON.stringify(r)}`)), 50);
      return reply(text("done"));
    case "dotted.name":
      return reply(text("dotted"));
    case "touch":
      resources2.push({ uri: "file:///new.md", name: "new.md", mimeType: "text/markdown" });
      send({ jsonrpc: "2.0", method: "notifications/resources/list_changed" });
      return reply(text("touched"));
    default:
      if (only?.includes(name)) return reply(text(`${name} of ${process.env.FAKE_MCP_WHO ?? "fake"}`));
      return send({ jsonrpc: "2.0", id, error: { code: -32602, message: `no tool ${name}` } });
  }
}

let rest = "";
const decoder = new TextDecoder();
for await (const chunk of Bun.stdin.stream()) {
  rest += decoder.decode(chunk, { stream: true });
  let end: number;
  while ((end = rest.indexOf("\n")) >= 0) {
    const line = rest.slice(0, end);
    rest = rest.slice(end + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    log(`got ${m.method ?? `answer ${m.id}`}`);
    if (!m.method) {
      asked.get(m.id)?.(m.result ?? { error: m.error });
      continue;
    }
    if (m.method === "initialize") {
      if (mode === "silent") continue;
      log(`elicitation ${JSON.stringify(m.params.capabilities?.elicitation)}`);
      if (mode === "java" && m.params.capabilities?.elicitation?.form) {
        send({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: 'Unrecognized field "form"' } });
        continue;
      }
      const version = mode === "old" ? "2023-01-01" : m.params.protocolVersion;
      const capabilities = { tools: { listChanged: true }, ...(rich && { resources: { listChanged: true }, prompts: {} }) };
      send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: version, capabilities, serverInfo: { name: "fake", version: "1.0" }, ...(process.env.FAKE_MCP_INSTRUCTIONS && { instructions: process.env.FAKE_MCP_INSTRUCTIONS }) } });
    } else if (m.method === "tools/list" && only) send({ jsonrpc: "2.0", id: m.id, result: { tools: only.map((name) => ({ name, inputSchema: { type: "object" } })) } });
    else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: m.params?.cursor === "2" ? { tools: rich ? [...page2, { name: "touch", inputSchema: { type: "object" } }] : page2 } : { tools: page1, nextCursor: "2" } });
    else if (m.method === "resources/list") send({ jsonrpc: "2.0", id: m.id, result: m.params?.cursor === "r2" ? { resources: resources2 } : { resources: resources1, nextCursor: "r2" } });
    else if (m.method === "resources/templates/list") send({ jsonrpc: "2.0", id: m.id, result: { resourceTemplates: templates } });
    else if (m.method === "resources/read") read(m.id, m.params.uri);
    else if (m.method === "prompts/list") send({ jsonrpc: "2.0", id: m.id, result: { prompts } });
    else if (m.method === "prompts/get") prompt(m.id, m.params.name, m.params.arguments ?? {});
    else if (m.method === "tools/call") void call(m.id, m.params.name, m.params.arguments ?? {}, m.params._meta);
    else if (m.method === "notifications/cancelled") log(`cancelled ${m.params.requestId}`);
    else if (m.method === "ping") send({ jsonrpc: "2.0", id: m.id, result: {} });
  }
}
log("stdin closed");
