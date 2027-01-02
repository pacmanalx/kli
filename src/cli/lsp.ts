/**
 * kli lsp: the language server of runbooks (docs/kli.md, "Runbooks no editor"), speaking the protocol's JSON-RPC on
 * stdin and stdout, written by hand like the SSE reader. Every answer comes from the runbook language engine
 * (src/core/runbook/lang.ts), so the VS Code extension and any editor that speaks the protocol see what kli run sees.
 */
import { existsSync, readFileSync, watch } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  chosenTriage,
  analyze,
  complete,
  configModels,
  definition,
  findSkill,
  highlights,
  hover,
  lastRun,
  lenses,
  runbookChecks,
  skillFolders,
  skillsIn,
  type Analysis,
  type Completion,
  type Core,
  type Highlight,
  type LangContext,
  type RunbookLoader,
} from "../core/index.ts";

/** The colors' names, in the order the server tells the editor (semantic tokens). */
export const TOKEN_TYPES: Highlight[] = ["comment", "string", "keyword", "type", "function", "variable", "property", "number", "macro", "operator", "question", "task"];

/** The protocol's kinds of completion item. */
const ITEM_KIND: Record<Completion["kind"], number> = { keyword: 14, type: 7, function: 3, variable: 6, field: 5, model: 12, skill: 9, file: 17, value: 12 };

export interface LspEnv {
  /** What the editor knows of where a runbook of this folder runs; `read` gives the open texts before the disk's. */
  context(dir: string, read: RunbookLoader): LangContext;
  /** Where the traces are, for the lenses. */
  sessionsDir?: string;
  /** Said once to the person when the editor is ready (the config did not load, say). */
  warning?: string;
  version?: string;
}

interface Message {
  jsonrpc: "2.0";
  id?: number | string;
  method?: string;
  /** JSON of many forms, one per method. */
  params?: any;
}

interface Position {
  line: number;
  character: number;
}

class MethodNotFound extends Error {}

/** A text's offsets as the protocol's positions (lines from 0, characters in UTF-16 units, as JavaScript counts). */
class Positions {
  private readonly starts: number[] = [0];
  constructor(readonly text: string) {
    for (let i = 0; i < text.length; i++) if (text[i] === "\n") this.starts.push(i + 1);
  }
  offset(p: Position): number {
    const start = this.starts[Math.min(p.line, this.starts.length - 1)] ?? 0;
    const end = this.starts[p.line + 1] ?? this.text.length + 1;
    return Math.min(start + p.character, end - 1, this.text.length);
  }
  position(offset: number): Position {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo, character: offset - this.starts[lo]! };
  }
  range(start: number, end: number) {
    return { start: this.position(start), end: this.position(end) };
  }
}

export class LspServer {
  /** The open texts, by uri. */
  private readonly docs = new Map<string, string>();
  /** Each open text's analysis, until anything changes (an included runbook may be one of them). */
  private readonly analyses = new Map<string, Analysis>();
  private readonly contexts = new Map<string, LangContext>();
  private down = false;
  /** Whether the editor takes a request to ask for the lenses again (a run ended, so they changed). */
  private refreshes = false;
  private asked = 0;

  constructor(
    private readonly send: (m: object) => void,
    private readonly env: LspEnv,
    private readonly exit: (code: number) => void = (code) => process.exit(code),
  ) {}

  handle(m: Message): void {
    if (!m.method) return; // an answer to something we asked: nothing is asked
    try {
      const result = this.dispatch(m.method, m.params);
      if (m.id !== undefined) this.send({ jsonrpc: "2.0", id: m.id, result: result ?? null });
    } catch (e) {
      if (m.id !== undefined) this.send({ jsonrpc: "2.0", id: m.id, error: { code: e instanceof MethodNotFound ? -32601 : -32603, message: (e as Error).message } });
      else if (!(e instanceof MethodNotFound)) process.stderr.write(`kli lsp: ${m.method}: ${(e as Error).stack ?? e}\n`);
    }
  }

  private dispatch(method: string, params: any): unknown {
    switch (method) {
      case "initialize":
        this.refreshes = params?.capabilities?.workspace?.codeLens?.refreshSupport === true;
        return {
          capabilities: {
            positionEncoding: "utf-16",
            textDocumentSync: { openClose: true, change: 1, save: { includeText: false } },
            hoverProvider: true,
            completionProvider: { triggerCharacters: [".", "<", '"', "$", "/"] },
            definitionProvider: true,
            codeLensProvider: { resolveProvider: false },
            semanticTokensProvider: { legend: { tokenTypes: TOKEN_TYPES, tokenModifiers: [] }, full: true },
          },
          serverInfo: { name: "kli", ...(this.env.version && { version: this.env.version }) },
        };
      case "initialized":
        if (this.env.warning) this.send({ jsonrpc: "2.0", method: "window/showMessage", params: { type: 2, message: this.env.warning } });
        return;
      case "shutdown":
        this.down = true;
        return null;
      case "exit":
        this.exit(this.down ? 0 : 1);
        return;
      case "textDocument/didOpen":
        this.docs.set(params.textDocument.uri, params.textDocument.text);
        this.changed();
        return;
      case "textDocument/didChange": {
        const changes = params.contentChanges as { text: string }[];
        if (changes.length) this.docs.set(params.textDocument.uri, changes.at(-1)!.text);
        this.changed();
        return;
      }
      case "textDocument/didClose":
        this.docs.delete(params.textDocument.uri);
        this.send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri: params.textDocument.uri, diagnostics: [] } });
        this.changed();
        return;
      case "textDocument/didSave":
        this.changed();
        return;
      case "workspace/didChangeWatchedFiles":
        // a skill or an included runbook changed on the disk
        this.contexts.clear();
        this.changed();
        return;
      case "textDocument/hover": {
        const { a, at } = this.at(params);
        const h = hover(a, at, this.last(a));
        return h ? { contents: { kind: "markdown", value: h.text }, range: new Positions(a.source).range(h.start, h.end) } : null;
      }
      case "textDocument/completion": {
        const { a, at } = this.at(params);
        const pos = new Positions(a.source);
        const { from, items } = complete(a, at, this.context(a.file));
        const range = pos.range(from, at);
        return {
          isIncomplete: false,
          items: items.map((i) => ({ label: i.label, kind: ITEM_KIND[i.kind], ...(i.detail && { detail: i.detail }), textEdit: { range, newText: i.insert ?? i.label } })),
        };
      }
      case "textDocument/definition": {
        const { a, at } = this.at(params);
        const d = definition(a, at, this.context(a.file));
        if (!d) return null;
        return { uri: pathToFileURL(d.file).href, range: { start: { line: d.start.line - 1, character: d.start.col - 1 }, end: { line: d.end.line - 1, character: d.end.col - 1 } } };
      }
      case "textDocument/codeLens": {
        const a = this.analysis(params.textDocument.uri);
        return lenses(this.last(a)).map((l) => ({ range: { start: { line: l.line - 1, character: 0 }, end: { line: l.line - 1, character: 0 } }, command: { title: l.text, command: "" } }));
      }
      case "textDocument/semanticTokens/full": {
        const a = this.analysis(params.textDocument.uri);
        return { data: encode(a, new Positions(a.source)) };
      }
    }
    // a notification nobody needs ($/cancelRequest, $/setTrace) is let go; a request is said not to be here
    if (!method.startsWith("$/")) throw new MethodNotFound(`kli lsp does not do ${method}`);
  }

  /** A session's trace changed (a runbook may have ended): the editor asks for the lenses again, when it can. */
  sessionsChanged(): void {
    if (this.refreshes && this.docs.size) this.send({ jsonrpc: "2.0", id: `kli-${++this.asked}`, method: "workspace/codeLens/refresh" });
  }

  /** Something changed: every open runbook is read again (it may include the one that changed), and its problems said. */
  private changed(): void {
    this.analyses.clear();
    for (const uri of this.docs.keys()) {
      const a = this.analysis(uri);
      const pos = new Positions(a.source);
      this.send({
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: { uri, diagnostics: a.problems.map((p) => ({ range: pos.range(p.start, p.end), severity: 1, source: "kli", message: p.message })) },
      });
    }
  }

  private analysis(uri: string): Analysis {
    const kept = this.analyses.get(uri);
    if (kept) return kept;
    const file = fileURLToPath(uri);
    const text = this.docs.get(uri) ?? (existsSync(file) ? readFileSync(file, "utf8") : "");
    const a = analyze(text, file, this.context(file));
    this.analyses.set(uri, a);
    return a;
  }

  private at(params: any): { a: Analysis; at: number } {
    const a = this.analysis(params.textDocument.uri);
    return { a, at: new Positions(a.source).offset(params.position) };
  }

  private context(file: string): LangContext {
    const dir = dirname(file);
    let c = this.contexts.get(dir);
    if (!c) this.contexts.set(dir, (c = this.env.context(dir, this.read)));
    return c;
  }

  /** An included runbook: the open text, when the editor has it, else the disk's. */
  private readonly read: RunbookLoader = (path, from) => {
    const file = join(dirname(from), path);
    const open = this.docs.get(pathToFileURL(file).href);
    if (open !== undefined) return { file, source: open };
    return existsSync(file) ? { file, source: readFileSync(file, "utf8") } : undefined;
  };

  private last(a: Analysis) {
    return this.env.sessionsDir ? lastRun(this.env.sessionsDir, a.file) : undefined;
  }
}

/** The colors as the protocol sends them: five numbers per token, each position relative to the one before. */
function encode(a: Analysis, pos: Positions): number[] {
  const data: number[] = [];
  let line = 0;
  let char = 0;
  for (const h of highlights(a)) {
    const p = pos.position(h.start);
    data.push(p.line - line, p.line === line ? p.character - char : p.character, h.end - h.start, TOKEN_TYPES.indexOf(h.kind), 0);
    line = p.line;
    char = p.character;
  }
  return data;
}

/** What the editor knows of a folder where Kli has a config: its models, its skills, its stacks, who answers. */
export function langContext(core: Core | undefined, dir: string, read: RunbookLoader): LangContext {
  if (!core) {
    const folders = skillFolders(dir);
    return { options: { runbook: read, skill: (name) => findSkill(name, folders) }, skills: skillsIn(folders) };
  }
  const { resolve, options } = runbookChecks(core.config, core.router, dir);
  let model: string | undefined;
  try {
    model = core.defaultModel();
  } catch {
    model = undefined;
  }
  return {
    resolve,
    options: { ...options, runbook: read },
    defaults: { model, decide: chosenTriage(core.config) ?? model },
    models: configModels(core.config),
    skills: skillsIn(skillFolders(dir)),
  };
}

/** Reads the protocol's messages from stdin until the editor goes away, and answers on stdout. */
export async function serveLsp(env: LspEnv): Promise<number> {
  const write = (m: object) => {
    const body = Buffer.from(JSON.stringify(m), "utf8");
    process.stdout.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body]));
  };
  const server = new LspServer(write, env);
  // a runbook that ends writes its measures to the trace: the lenses follow, a moment after the last write
  if (env.sessionsDir && existsSync(env.sessionsDir)) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watcher = watch(env.sessionsDir, () => {
      clearTimeout(timer);
      timer = setTimeout(() => server.sessionsChanged(), 800);
    });
    watcher.unref();
  }
  let buf = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    buf = Buffer.concat([buf, chunk as Buffer]);
    for (;;) {
      const head = buf.indexOf("\r\n\r\n");
      if (head < 0) break;
      const length = Number(/content-length:\s*(\d+)/i.exec(buf.subarray(0, head).toString("ascii"))?.[1]);
      if (!Number.isFinite(length)) {
        buf = buf.subarray(head + 4);
        continue;
      }
      if (buf.length < head + 4 + length) break;
      const body = buf.subarray(head + 4, head + 4 + length).toString("utf8");
      buf = buf.subarray(head + 4 + length);
      let m: Message;
      try {
        m = JSON.parse(body);
      } catch {
        continue;
      }
      server.handle(m);
    }
  }
  return 0;
}
