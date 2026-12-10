// An MCP server for the tests, over stdio: one JSON-RPC message per line. Its tools come in two pages; what each does
// is below. FAKE_MCP_MODE changes how it starts: "crash" (exits saying why), "silent" (never answers initialize),
// "noise" (prints a line that is not JSON first), "old" (answers with a version Kli does not speak).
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

let nextId = 1000;
const asked = new Map<number, (result: unknown) => void>();
const ask = (method: string) =>
  new Promise<unknown>((resolve) => {
    const id = nextId++;
    asked.set(id, resolve);
    send({ jsonrpc: "2.0", id, method });
  });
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
    case "dotted.name":
      return reply(text("dotted"));
    default:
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
      asked.get(m.id)?.(m.result);
      continue;
    }
    if (m.method === "initialize") {
      if (mode === "silent") continue;
      const version = mode === "old" ? "2023-01-01" : m.params.protocolVersion;
      send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: version, capabilities: { tools: { listChanged: true } }, serverInfo: { name: "fake", version: "1.0" }, ...(process.env.FAKE_MCP_INSTRUCTIONS && { instructions: process.env.FAKE_MCP_INSTRUCTIONS }) } });
    } else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: m.params?.cursor === "2" ? { tools: page2 } : { tools: page1, nextCursor: "2" } });
    else if (m.method === "tools/call") void call(m.id, m.params.name, m.params.arguments ?? {}, m.params._meta);
    else if (m.method === "notifications/cancelled") log(`cancelled ${m.params.requestId}`);
    else if (m.method === "ping") send({ jsonrpc: "2.0", id: m.id, result: {} });
  }
}
log("stdin closed");
