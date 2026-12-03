import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LspServer, TOKEN_TYPES } from "../src/cli/lsp.ts";
import type { LangContext } from "../src/core/runbook/lang.ts";

const dir = mkdtempSync(join(tmpdir(), "kli-lsp-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const ctx: LangContext = {
  resolve: (ref) => {
    if (!ref.startsWith("laptop/")) throw new Error(`location "${ref.split("/")[0]}" is not declared`);
    return ref;
  },
  defaults: { model: "laptop/o/big", decide: "laptop/o/small" },
  models: ["laptop/o/big"],
};

function server(sessionsDir?: string) {
  const sent: any[] = [];
  let code: number | undefined;
  const s = new LspServer((m) => sent.push(m), { context: (_, read) => ({ ...ctx, options: { runbook: read } }), sessionsDir, warning: "no config", version: "9.9.9" }, (c) => (code = c));
  let id = 0;
  const request = (method: string, params?: object) => {
    const n = ++id;
    s.handle({ jsonrpc: "2.0", id: n, method, params });
    return sent.find((m) => m.id === n);
  };
  const notify = (method: string, params?: object) => s.handle({ jsonrpc: "2.0", method, params });
  return { sent, request, notify, code: () => code, server: s };
}

// an accent and an emoji before the marker: the protocol counts UTF-16 units, as JavaScript does
const source = 'text main(text quem = "José 🎉") {\n    if ("$quem é um nome?") print("sim");\n    return quem;\n}\n';
const file = join(dir, "nome.runbook");
const uri = pathToFileURL(file).href;

test("initialize says what the server does; initialized says once what is missing; a request it does not do is said", () => {
  const s = server();
  const init = s.request("initialize", { capabilities: {} });
  expect(init.result.capabilities).toMatchObject({
    positionEncoding: "utf-16",
    textDocumentSync: { openClose: true, change: 1 },
    hoverProvider: true,
    definitionProvider: true,
    completionProvider: { triggerCharacters: [".", "<", '"', "$", "/"] },
    semanticTokensProvider: { legend: { tokenTypes: TOKEN_TYPES }, full: true },
  });
  expect(init.result.serverInfo).toEqual({ name: "kli", version: "9.9.9" });
  s.notify("initialized", {});
  expect(s.sent.at(-1)).toEqual({ jsonrpc: "2.0", method: "window/showMessage", params: { type: 2, message: "no config" } });
  expect(s.request("textDocument/rename", {}).error).toMatchObject({ code: -32601 });
  s.notify("$/cancelRequest", { id: 1 });
  expect(s.request("shutdown").result).toBeNull();
  s.notify("exit");
  expect(s.code()).toBe(0);
});

test("an open runbook's problems go to the editor at once, at their place, and again at each change; a closed one's are cleared", () => {
  const s = server();
  s.notify("textDocument/didOpen", { textDocument: { uri, languageId: "runbook", version: 1, text: source } });
  expect(s.sent.at(-1)).toEqual({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri, diagnostics: [] } });
  s.notify("textDocument/didChange", { textDocument: { uri, version: 2 }, contentChanges: [{ text: source.replace("return quem;", 'env.model = "gpubox/x/y";\n    return nada;') }] });
  const d = s.sent.at(-1).params.diagnostics;
  expect(d).toEqual([
    { range: { start: { line: 2, character: 16 }, end: { line: 2, character: 28 } }, severity: 1, source: "kli", message: 'location "gpubox" is not declared' },
    { range: { start: { line: 3, character: 11 }, end: { line: 3, character: 15 } }, severity: 1, source: "kli", message: "nada is not declared" },
  ]);
  s.notify("textDocument/didClose", { textDocument: { uri } });
  expect(s.sent.at(-1).params).toEqual({ uri, diagnostics: [] });
});

test("hover, completion and definition answer at the protocol's position, counted in UTF-16 units", () => {
  const s = server();
  s.notify("textDocument/didOpen", { textDocument: { uri, languageId: "runbook", version: 1, text: source } });
  const hover = s.request("textDocument/hover", { textDocument: { uri }, position: { line: 1, character: 14 } }).result;
  expect(hover.contents.kind).toBe("markdown");
  expect(hover.contents.value).toStartWith('**?("…")** question · `bool` · `laptop/o/small` (env.decide)');
  expect(hover.range).toEqual({ start: { line: 1, character: 8 }, end: { line: 1, character: 26 } });
  // the parameter after the emoji: "José 🎉" is 7 units, the 🎉 two of them
  const param = s.request("textDocument/hover", { textDocument: { uri }, position: { line: 2, character: 12 } }).result;
  expect(param.contents.value).toBe('`text quem` · a parameter of main, from the command line (name=value)');
  const done = s.request("textDocument/completion", { textDocument: { uri }, position: { line: 2, character: 13 } }).result;
  expect(done.items.find((i: any) => i.label === "quem")).toEqual({ label: "quem", kind: 6, detail: "text", textEdit: { range: { start: { line: 2, character: 11 }, end: { line: 2, character: 13 } }, newText: "quem" } });
  expect(done.items.find((i: any) => i.label === "glob")).toMatchObject({ kind: 3, textEdit: { newText: "glob(" } });
  const def = s.request("textDocument/definition", { textDocument: { uri }, position: { line: 2, character: 12 } }).result;
  expect(def).toEqual({ uri, range: { start: { line: 0, character: 15 }, end: { line: 0, character: 19 } } });
});

test("the colors go as the protocol's semantic tokens: five numbers each, relative to the one before", () => {
  const s = server();
  s.notify("textDocument/didOpen", { textDocument: { uri, languageId: "runbook", version: 1, text: source } });
  const data: number[] = s.request("textDocument/semanticTokens/full", { textDocument: { uri } }).result.data;
  const decoded: [number, number, number, string][] = [];
  let line = 0;
  let char = 0;
  for (let i = 0; i < data.length; i += 5) {
    line += data[i]!;
    char = data[i] ? data[i + 1]! : char + data[i + 1]!;
    decoded.push([line, char, data[i + 2]!, TOKEN_TYPES[data[i + 3]!]!]);
  }
  const lines = source.split("\n");
  const shown = decoded.map(([l, c, n, kind]) => [lines[l]!.slice(c, c + n), kind]);
  expect(shown.slice(0, 6)).toEqual([["text", "type"], ["main", "function"], ["text", "type"], ["quem", "variable"], ["=", "operator"], ['"José 🎉"', "string"]]);
  expect(shown).toContainEqual(['"$quem é um nome?"', "question"]);
  expect(shown).toContainEqual(["print", "function"]);
});

test("the lenses are the last run's measures, above each line that asked a model", () => {
  const sessions = join(dir, "sessions");
  mkdirSync(sessions, { recursive: true });
  const ev = (e: object) => JSON.stringify({ ts: "2026-11-30T21:00:00.000Z", session: "x", ...e });
  writeFileSync(
    join(sessions, "20261130-210000-0001.jsonl"),
    [
      ev({ type: "runbook", name: "nome", phase: "start", file: "nome.runbook", runbook: "nome" }),
      ev({ type: "decide", token: "bool", model: "laptop/o/small", ms: 200, runbook: "nome", line: 2 }),
      ev({ type: "runbook", name: "nome", phase: "end", runbook: "nome", lines: [{ runbook: "nome", line: 2, kind: "bool", what: "x", runs: 1, ms: 200, inputTokens: 1, outputTokens: 1, costUsd: 0, answers: { yes: 1 }, retried: 0, defaults: 0 }] }),
    ].join("\n") + "\n",
  );
  const s = server(sessions);
  s.notify("textDocument/didOpen", { textDocument: { uri, languageId: "runbook", version: 1, text: source } });
  expect(s.request("textDocument/codeLens", { textDocument: { uri } }).result).toEqual([
    { range: { start: { line: 1, character: 0 }, end: { line: 1, character: 0 } }, command: { title: "small · 1× · 0.2s each · yes 1", command: "" } },
  ]);
});

test("when a trace changes, an editor that can is asked to read the lenses again; one that cannot is not", () => {
  const can = server();
  can.request("initialize", { capabilities: { workspace: { codeLens: { refreshSupport: true } } } });
  can.notify("textDocument/didOpen", { textDocument: { uri, languageId: "runbook", version: 1, text: source } });
  can.server.sessionsChanged();
  expect(can.sent.at(-1)).toEqual({ jsonrpc: "2.0", id: "kli-1", method: "workspace/codeLens/refresh" });
  // the editor's answer to it is let go
  can.server.handle({ jsonrpc: "2.0", id: "kli-1" });
  const cannot = server();
  cannot.request("initialize", { capabilities: {} });
  cannot.notify("textDocument/didOpen", { textDocument: { uri, languageId: "runbook", version: 1, text: source } });
  const before = cannot.sent.length;
  cannot.server.sessionsChanged();
  expect(cannot.sent.length).toBe(before);
});

test("an included runbook open in the editor is read from the editor, not from the disk", () => {
  const s = server();
  const other = join(dir, "outro.runbook");
  writeFileSync(other, "text main() {\n    return nada;\n}\n");
  const parent = '#include "outro.runbook"\ntext main() {\n    return outro();\n}\n';
  const parentUri = pathToFileURL(join(dir, "pai.runbook")).href;
  s.notify("textDocument/didOpen", { textDocument: { uri: parentUri, languageId: "runbook", version: 1, text: parent } });
  expect(s.sent.at(-1).params.diagnostics.map((d: any) => d.message)).toEqual(["outro.runbook:2: nada is not declared"]);
  // fixed in the editor, not saved: the parent's problem goes
  s.notify("textDocument/didOpen", { textDocument: { uri: pathToFileURL(other).href, languageId: "runbook", version: 1, text: 'text main() {\n    return "ok";\n}\n' } });
  const parentNow = s.sent.filter((m) => m.method === "textDocument/publishDiagnostics" && m.params.uri === parentUri).at(-1);
  expect(parentNow.params.diagnostics).toEqual([]);
});

test("kli lsp, as an editor starts it: messages framed by Content-Length on stdin and stdout, until exit", async () => {
  const sessions = join(dir, "s2");
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ locations: { laptop: { type: "machine", providers: { o: { type: "server", port: 1, model: "big" } } } }, model: "laptop/o/big", sessions: { dir: sessions } }));
  const env = join(dir, ".env");
  writeFileSync(env, "", { mode: 0o600 });
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, "..", "src", "cli", "main.ts"), "lsp", "--stdio"], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, KLI_CONFIG: config, KLI_ENV: env },
  });
  const frame = (m: object) => {
    const body = Buffer.from(JSON.stringify(m));
    return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]);
  };
  const text = 'text main() {\n    if ("ok?") print("é");\n    return "x";\n}\n';
  proc.stdin.write(frame({ jsonrpc: "2.0", id: 1, method: "initialize", params: { capabilities: {} } }));
  proc.stdin.write(frame({ jsonrpc: "2.0", method: "initialized", params: {} }));
  // a message split across writes is read whole
  const open = frame({ jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri, languageId: "runbook", version: 1, text } } });
  proc.stdin.write(open.subarray(0, 10));
  proc.stdin.write(open.subarray(10));
  proc.stdin.write(frame({ jsonrpc: "2.0", id: 2, method: "textDocument/hover", params: { textDocument: { uri }, position: { line: 1, character: 10 } } }));
  proc.stdin.write(frame({ jsonrpc: "2.0", id: 3, method: "shutdown" }));
  proc.stdin.write(frame({ jsonrpc: "2.0", method: "exit" }));
  proc.stdin.end();
  const out = Buffer.from(await new Response(proc.stdout).arrayBuffer());
  expect(await proc.exited).toBe(0);
  const messages: any[] = [];
  for (let rest = out; rest.length; ) {
    const head = rest.indexOf("\r\n\r\n");
    const length = Number(/Content-Length: (\d+)/.exec(rest.subarray(0, head).toString())![1]);
    messages.push(JSON.parse(rest.subarray(head + 4, head + 4 + length).toString("utf8")));
    rest = rest.subarray(head + 4 + length);
  }
  expect(messages.find((m) => m.id === 1).result.serverInfo.name).toBe("kli");
  expect(messages.find((m) => m.method === "textDocument/publishDiagnostics").params.diagnostics).toEqual([]);
  expect(messages.find((m) => m.id === 2).result.contents.value).toStartWith('**?("…")** question · `bool` · `laptop/o/big` (env.decide)');
  expect(messages.find((m) => m.id === 3).result).toBeNull();
});
