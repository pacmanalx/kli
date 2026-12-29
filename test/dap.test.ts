import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DapServer, type DapCore } from "../src/cli/dap.ts";
import type { ChatRequest, ChatResponse, Provider } from "../src/core/providers/provider.ts";
import { Router } from "../src/core/router.ts";
import { listSessions, readTrace, Trace } from "../src/core/trace.ts";
import type { Config } from "../src/core/types.ts";

const dir = mkdtempSync(join(tmpdir(), "kli-dap-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Answerer = (last: string, request: ChatRequest) => string | (Partial<ChatResponse> & { text: string });

const tok = (token: string, p: number, top: [string, number][] = []) => ({ token, logprob: Math.log(p), top: top.map(([t, q]) => ({ token: t, logprob: Math.log(q) })) });

/** A folder with t.runbook, its own sessions, and a fake model that answers as told and counts the requests. */
function place(source: string, answer: Answerer = () => "yes", config: Partial<Config> = {}) {
  const root = realpathSync(mkdtempSync(join(dir, "folder-")));
  const sessions = `${root}.sessions`;
  writeFileSync(join(root, "t.runbook"), source);
  const full: Config = { locations: { laptop: { type: "machine", providers: { o: { type: "server", port: 1, model: "big" } } } }, model: "laptop/o/big", sessions: { dir: sessions }, ...config };
  const calls: ChatRequest[] = [];
  const router = new Router(full, (name, cfg): Provider => ({
    name,
    model: cfg.model,
    async chat(request) {
      calls.push(request);
      const a = answer(request.messages.at(-1)!.content, request);
      return typeof a === "string" ? { text: a, inputTokens: 10, outputTokens: 2 } : { outputTokens: 2, ...a, inputTokens: 10 };
    },
  }));
  const core: DapCore = { config: full, router, sessionsDir: sessions, trace: () => new Trace(sessions, { user: "test", surface: "debug" }, full.sessions?.content ?? true) };
  return { root, sessions, file: join(root, "t.runbook"), calls, core };
}

/** The editor's side: requests in, responses and events out, each event taken once, in order. */
class Editor {
  private seq = 1;
  readonly messages: any[] = [];
  private taken = new Set<any>();
  private waiting: { match: (m: any) => boolean; resolve: (m: any) => void }[] = [];
  readonly server: DapServer;
  exited?: number;

  constructor(core: DapCore) {
    this.server = new DapServer((m) => this.receive(m), { open: () => core }, (code) => (this.exited = code));
  }

  private receive(m: any): void {
    this.messages.push(m);
    for (const w of [...this.waiting]) {
      if (!this.taken.has(m) && w.match(m)) {
        if (m.type === "event") this.taken.add(m);
        this.waiting.splice(this.waiting.indexOf(w), 1);
        w.resolve(m);
      }
    }
  }

  private wait(match: (m: any) => boolean, what: string): Promise<any> {
    const old = this.messages.find((m) => !this.taken.has(m) && match(m));
    if (old) {
      if (old.type === "event") this.taken.add(old);
      return Promise.resolve(old);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no ${what}: ${JSON.stringify(this.messages.slice(-4))}`)), 4000);
      this.waiting.push({ match, resolve: (m) => (clearTimeout(timer), resolve(m)) });
    });
  }

  async request(command: string, args: object = {}): Promise<any> {
    const seq = this.seq++;
    this.server.handle({ seq, type: "request", command, arguments: args });
    return this.wait((m) => m.type === "response" && m.request_seq === seq, `response to ${command}`);
  }

  async body(command: string, args: object = {}): Promise<any> {
    const r = await this.request(command, args);
    if (!r.success) throw new Error(`${command}: ${r.message}`);
    return r.body;
  }

  event(name: string): Promise<any> {
    return this.wait((m) => m.type === "event" && m.event === name, `${name} event`);
  }

  /** What the Debug Console shows. */
  get console(): string {
    return this.messages.filter((m) => m.event === "output").map((m) => m.body.output).join("");
  }

  /** Where the run stopped: the innermost frame's line and name, and the frames. */
  async at(threadId = 1): Promise<{ line: number; name: string; frames: any[] }> {
    const { stackFrames } = await this.body("stackTrace", { threadId });
    return { line: stackFrames[0].line, name: stackFrames[0].name, frames: stackFrames };
  }

  /** The variables of a frame's scope, by name. */
  async scope(frameId: number, name = "Locals"): Promise<Record<string, any>> {
    const { scopes } = await this.body("scopes", { frameId });
    const s = scopes.find((x: any) => x.name.startsWith(name));
    const { variables } = await this.body("variables", { variablesReference: s.variablesReference });
    return Object.fromEntries(variables.map((v: any) => [v.name, v]));
  }

  async start(file: string, launch: object = {}, breakpoints: number[] = [], elsewhere: Record<string, number[]> = {}): Promise<any> {
    const caps = await this.body("initialize", { adapterID: "kli", linesStartAt1: true, columnsStartAt1: true });
    await this.event("initialized");
    await this.body("launch", { program: file, cwd: join(file, ".."), ...launch });
    const set = await this.body("setBreakpoints", { source: { path: file }, breakpoints: breakpoints.map((line) => ({ line })) });
    for (const [path, lines] of Object.entries(elsewhere)) await this.body("setBreakpoints", { source: { path }, breakpoints: lines.map((line) => ({ line })) });
    await this.body("configurationDone");
    return { caps, breakpoints: set.breakpoints };
  }
}

const NAMES = `int dobro(int n) {
    int r = n * 2;
    return r;
}

text main(text nome = "ana") {
    int x = dobro(3);
    if (?("is \\"$nome\\" a name?")) {
        print("yes, $x");
        return "sim";
    } else {
        print("no, $x");
        return "não";
    }
}
`;

test("kli dap stops at the breakpoints (one on an empty line moves to the next statement), with the frames and the variables", async () => {
  const at = place(NAMES);
  const ed = new Editor(at.core);
  const { caps, breakpoints } = await ed.start(at.file, { args: { nome: "bia" } }, [2, 5]);
  expect(caps).toMatchObject({ supportsConfigurationDoneRequest: true, supportsStepBack: true, supportsSetVariable: true });
  expect(breakpoints).toEqual([{ verified: true, line: 2 }, { verified: true, line: 7 }]);

  expect((await ed.event("stopped")).body).toMatchObject({ reason: "breakpoint", threadId: 1, allThreadsStopped: true });
  let where = await ed.at();
  expect(where).toMatchObject({ line: 7, name: "main()" });
  expect((await ed.scope(where.frames[0].id)).nome).toMatchObject({ value: '"bia"', type: "text" });

  await ed.body("continue", { threadId: 1 });
  expect((await ed.event("stopped")).body).toMatchObject({ reason: "breakpoint" });
  where = await ed.at();
  expect(where.frames.map((f: any) => [f.name, f.line])).toEqual([["dobro()", 2], ["main()", 7]]);
  expect((await ed.scope(where.frames[0].id)).n).toMatchObject({ value: "3", type: "int" });
  // the console reads the variables as the runbook names them, in the frame asked
  expect((await ed.body("evaluate", { expression: "n", frameId: where.frames[0].id })).result).toBe("3");
  expect((await ed.body("evaluate", { expression: "nome", frameId: where.frames[1].id })).result).toBe('"bia"');
  expect((await ed.body("evaluate", { expression: "env.model", frameId: where.frames[0].id })).result).toBe('"laptop/o/big"');
  expect((await ed.request("evaluate", { expression: "n + 1", frameId: where.frames[0].id })).success).toBe(false);

  await ed.body("continue", { threadId: 1 });
  expect((await ed.event("exited")).body).toEqual({ exitCode: 0 });
  await ed.event("terminated");
  expect(ed.console).toContain("yes, 6");
  expect(ed.console).toContain("sim");
  expect(at.calls).toHaveLength(1);
});

test("stepping into a question shows the request and the answer with its P; an answer forced there takes the other branch, and the trace says it was forced", async () => {
  const at = place(NAMES, (last, r) => (r.logprobs ? { text: "yes", logprobs: [tok("yes", 0.8, [["yes", 0.8], ["no", 0.2]])] } : "yes"));
  const ed = new Editor(at.core);
  await ed.start(at.file, {}, [8]);
  await ed.event("stopped");
  expect((await ed.at()).line).toBe(8);

  await ed.body("stepIn", { threadId: 1 });
  expect((await ed.event("stopped")).body).toMatchObject({ reason: "step", description: "the request to laptop/o/big" });
  let where = await ed.at();
  expect(where.name).toStartWith('?("is \\"$nome\\" a name?") · asks laptop/o/big');
  expect(where.frames[1]).toMatchObject({ name: "main()", line: 8 });
  let q = await ed.scope(where.frames[0].id, "Question");
  expect(q.answer.value).toStartWith("not asked yet");
  expect(q.format.value).toContain("yes or no");
  expect(q.raw).toBeUndefined();
  const { variables: messages } = await ed.body("variables", { variablesReference: q.request.variablesReference });
  expect(messages.at(-1).value).toContain('<var name="nome">ana</var>');
  expect(at.calls).toHaveLength(0);

  await ed.body("stepIn", { threadId: 1 });
  expect((await ed.event("stopped")).body).toMatchObject({ description: "the answer of laptop/o/big" });
  where = await ed.at();
  q = await ed.scope(where.frames[0].id, "Question");
  expect(q.answer.value).toBe("true");
  expect(q.raw.value).toBe('"yes"');
  expect(q.p.value).toBe("0.8000");
  expect(q.distribution.value).toBe("yes 0.800 · no 0.200");
  expect(at.calls).toHaveLength(1);

  // "and if it had said no?": only an answer the question takes, and only the answer
  const set = await ed.request("setVariable", { variablesReference: (await ed.body("scopes", { frameId: where.frames[0].id })).scopes[0].variablesReference, name: "answer", value: "maybe" });
  expect(set).toMatchObject({ success: false, message: "not an answer to this question: yes or no" });
  const ref = (await ed.body("scopes", { frameId: where.frames[0].id })).scopes[0].variablesReference;
  expect((await ed.body("setVariable", { variablesReference: ref, name: "answer", value: '"no"' })).value).toBe('"no" · forced');
  const main = await ed.scope(where.frames[1].id);
  expect((await ed.request("setVariable", { variablesReference: (await ed.body("scopes", { frameId: where.frames[1].id })).scopes[0].variablesReference, name: "x", value: "9" })).success).toBe(false);
  expect(main.x.value).toBe("6");

  await ed.body("continue", { threadId: 1 });
  expect((await ed.event("exited")).body).toEqual({ exitCode: 0 });
  expect(ed.console).toContain("no, 6");
  expect(ed.console).toContain("não");
  // forced over the model's answer: the model was asked, and its answer was not the one taken
  expect(ed.console).toContain("→ no · forced in the debugger over big · 0.0s");
  const [session] = listSessions(at.sessions);
  const decide = readTrace(at.sessions, session!).find((e) => e.type === "decide");
  expect(decide).toMatchObject({ forced: "over", value: false });
});

test("next goes over a question, out of a call, and a pause holds the run where it is", async () => {
  const at = place(NAMES);
  const ed = new Editor(at.core);
  await ed.start(at.file, { stopOnEntry: true });
  expect((await ed.event("stopped")).body).toMatchObject({ reason: "entry" });
  expect((await ed.at()).line).toBe(7);
  await ed.body("stepIn", { threadId: 1 });
  await ed.event("stopped");
  expect(await ed.at()).toMatchObject({ line: 2, name: "dobro()" });
  await ed.body("stepOut", { threadId: 1 });
  await ed.event("stopped");
  expect(await ed.at()).toMatchObject({ line: 8, name: "main()" });
  await ed.body("next", { threadId: 1 });
  expect((await ed.event("stopped")).body.description).toBeUndefined();
  expect((await ed.at()).line).toBe(9);
  expect(at.calls).toHaveLength(1);
  await ed.body("disconnect");
  expect(ed.exited).toBe(0);
});

test("a step back runs the run again from its own trace, without asking a model, to the statement before; there the answer can be forced again", async () => {
  const at = place(NAMES);
  const ed = new Editor(at.core);
  await ed.start(at.file, {}, [2, 9]);
  await ed.event("stopped");
  await ed.body("continue", { threadId: 1 });
  await ed.event("stopped");
  expect((await ed.at()).line).toBe(9);
  expect(at.calls).toHaveLength(1);

  await ed.body("stepBack", { threadId: 1 });
  expect((await ed.event("stopped")).body).toMatchObject({ reason: "goto", description: "back to line 8" });
  expect((await ed.at()).line).toBe(8);
  // the run that was held ended, and no event of it shows; the fast-forward neither
  expect(ed.messages.filter((m) => m.event === "exited")).toHaveLength(0);
  expect(ed.console).toContain("↺ back to line 8");

  await ed.body("stepIn", { threadId: 1 });
  expect((await ed.event("stopped")).body.description).toBe("the request to laptop/o/big (the trace gives its answer back)");
  const where = await ed.at();
  expect((await ed.scope(where.frames[0].id, "Question")).answer.value).toStartWith("not asked: the trace gives it back");
  const ref = (await ed.body("scopes", { frameId: where.frames[0].id })).scopes[0].variablesReference;
  await ed.body("setVariable", { variablesReference: ref, name: "answer", value: "no" });

  // to the last breakpoint before: back to dobro, then on
  await ed.body("next", { threadId: 1 });
  await ed.event("stopped");
  expect((await ed.at()).line).toBe(12);
  await ed.body("reverseContinue", { threadId: 1 });
  expect((await ed.event("stopped")).body).toMatchObject({ reason: "goto", description: "back to line 2" });
  expect(await ed.at()).toMatchObject({ line: 2, name: "dobro()" });
  await ed.body("continue", { threadId: 1 });
  expect((await ed.event("exited")).body).toEqual({ exitCode: 0 });
  // the forced answer is in the trace it went back by: the run takes the else again, and no model was asked again
  const last = ed.console.split("↺ back to line 2").at(-1)!;
  expect(last).toContain("no, 6");
  // the answer forced before the request: no model asked, and given back as forced
  expect(ed.console).toContain("→ no · forced in the debugger · no model asked");
  expect(last).toContain("→ no · forced in the debugger · ↺ replayed");
  expect(at.calls).toHaveLength(1);
});

test("going back is refused when the trace keeps no content", async () => {
  const at = place(NAMES, () => "yes", { sessions: { dir: "", content: false } });
  at.core.config.sessions = { dir: at.sessions, content: false };
  const ed = new Editor(at.core);
  await ed.start(at.file, {}, [9]);
  await ed.event("stopped");
  const r = await ed.request("stepBack", { threadId: 1 });
  expect(r.success).toBe(false);
  expect(r.message).toContain('"content": false');
  await ed.body("terminate");
  await ed.event("terminated");
});

test("the run stops where it fails, with the error; going on ends it with the problem and its line", async () => {
  const at = place(`text main() {
    list<text> l = [];
    text t = pick(l);
    return t;
}
`);
  const ed = new Editor(at.core);
  await ed.start(at.file);
  const stop = (await ed.event("stopped")).body;
  expect(stop).toMatchObject({ reason: "exception" });
  expect(stop.text).toContain("empty");
  expect((await ed.at()).line).toBe(3);
  expect((await ed.body("exceptionInfo", { threadId: 1 })).description).toContain("empty");
  await ed.body("continue", { threadId: 1 });
  expect((await ed.event("exited")).body).toEqual({ exitCode: 1 });
  expect(ed.console).toContain("line 3");
});

test("a launch of a runbook with problems says each with its line, and fails", async () => {
  const at = place(`text main() {
    return nada;
}
`);
  const ed = new Editor(at.core);
  await ed.body("initialize", { adapterID: "kli" });
  const r = await ed.request("launch", { program: at.file, cwd: at.root });
  expect(r.success).toBe(false);
  expect(r.message).toStartWith("t.runbook:2:");
  expect(ed.console).toContain("nada");
});

test("each item of a parallel foreach is a thread, and the stack of an item is the function's", async () => {
  const at = place(`int main() {
    int soma = 0;
    parallel foreach (x in [1, 2]) {
        int y = x * 10;
        soma += y;
    }
    return soma;
}
`);
  const ed = new Editor(at.core);
  await ed.start(at.file, {}, [4]);
  const first = (await ed.event("stopped")).body;
  expect(first.threadId).not.toBe(1);
  const { threads } = await ed.body("threads");
  expect(threads[0]).toEqual({ id: 1, name: "runbook t" });
  expect(threads.slice(1).map((t: any) => t.name)).toContain("item 1 · t:L3");
  const where = await ed.at(first.threadId);
  expect(where).toMatchObject({ line: 4, name: "main()" });
  expect((await ed.scope(where.frames[0].id)).x.value).toMatch(/^[12]$/);
  await ed.body("continue", { threadId: first.threadId });
  const second = (await ed.event("stopped")).body;
  expect(second.threadId).not.toBe(first.threadId);
  await ed.body("continue", { threadId: second.threadId });
  expect((await ed.event("exited")).body).toEqual({ exitCode: 0 });
  expect(ed.console).toContain("30");
});

test("a breakpoint in a runbook it includes stops there, with that runbook's frame on the stack", async () => {
  const at = place(`#include "dobra.runbook"

int main() {
    int x = dobra(4);
    return x;
}
`);
  const inc = join(at.root, "dobra.runbook");
  writeFileSync(inc, `int main(int n) {
    int r = n * 2;
    return r;
}
`);
  const ed = new Editor(at.core);
  await ed.start(at.file, {}, [], { [inc]: [2] });
  expect((await ed.event("stopped")).body).toMatchObject({ reason: "breakpoint" });
  const where = await ed.at();
  expect(where.frames.map((f: any) => [f.name, f.source.path, f.line])).toEqual([["dobra: main()", inc, 2], ["main()", at.file, 4]]);
  expect((await ed.scope(where.frames[0].id)).n.value).toBe("4");
  await ed.body("continue", { threadId: 1 });
  expect((await ed.event("exited")).body).toEqual({ exitCode: 0 });
  expect(ed.console).toContain("8");
});

test("kli dap speaks the protocol on stdin and stdout, and ends when the editor disconnects", async () => {
  const at = place(`text main(text quem = "mundo") {
    print("olá, $quem");
    return "feito";
}
`);
  const config = join(at.root, "config.json");
  writeFileSync(config, JSON.stringify({ locations: { laptop: { type: "machine", providers: { o: { type: "server", port: 1, model: "big" } } } }, model: "laptop/o/big", sessions: { dir: at.sessions } }));
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, "..", "src", "cli", "main.ts"), "dap"], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, KLI_CONFIG: config, KLI_ENV: join(at.root, "env") },
  });
  const send = (seq: number, command: string, args: object = {}) => {
    const body = Buffer.from(JSON.stringify({ seq, type: "request", command, arguments: args }));
    proc.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    proc.stdin.write(body);
    proc.stdin.flush();
  };
  const seen: any[] = [];
  const reading = (async () => {
    let buf = Buffer.alloc(0);
    for await (const chunk of proc.stdout) {
      buf = Buffer.concat([buf, Buffer.from(chunk)]);
      for (;;) {
        const head = buf.indexOf("\r\n\r\n");
        if (head < 0) break;
        const length = Number(/Content-Length: (\d+)/.exec(buf.subarray(0, head).toString())![1]);
        if (buf.length < head + 4 + length) break;
        seen.push(JSON.parse(buf.subarray(head + 4, head + 4 + length).toString()));
        buf = buf.subarray(head + 4 + length);
      }
    }
  })();
  const until = async (match: (m: any) => boolean) => {
    for (let i = 0; i < 200 && !seen.some(match); i++) await Bun.sleep(25);
    const m = seen.find(match);
    if (!m) throw new Error(`not seen: ${JSON.stringify(seen)}`);
    return m;
  };
  send(1, "initialize", { adapterID: "kli" });
  await until((m) => m.event === "initialized");
  send(2, "launch", { program: join(at.root, "t.runbook"), cwd: at.root, args: ["quem=Ana"] });
  expect(await until((m) => m.request_seq === 2)).toMatchObject({ success: true });
  send(3, "configurationDone");
  expect((await until((m) => m.event === "exited")).body).toEqual({ exitCode: 0 });
  expect(seen.filter((m) => m.event === "output").map((m) => m.body.output).join("")).toContain("olá, Ana");
  send(4, "disconnect");
  expect(await proc.exited).toBe(0);
  await reading;
}, 20000);

test("a thread shows as what was said in it, and a question in it shows the turns the model gets", async () => {
  const p = place(`text main() {
  thread t;
  text a = ?("um") in t;
  text b = ?("dois") in t;
  return b;
}`, (last) => (last.includes("um") ? "primeiro" : "segundo"));
  const e = new Editor(p.core);
  await e.start(p.file, {}, [4]);
  await e.event("stopped");
  const { frames } = await e.at();
  const t = (await e.scope(frames[0].id)).t;
  expect(t.type).toBe("thread");
  const [turn] = (await e.body("variables", { variablesReference: t.variablesReference })).variables;
  expect(JSON.stringify(await e.body("variables", { variablesReference: turn.variablesReference }))).toContain("primeiro");
  await e.body("continue", { threadId: 1 });
  await e.event("terminated");
  expect(p.calls[1]!.messages.slice(1).map((m) => m.content)).toEqual(["<question>um</question>", "primeiro", "<question>dois</question>"]);
});
