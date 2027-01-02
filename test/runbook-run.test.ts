import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runbookLine } from "../src/cli/runbook-view.ts";
import { Fence } from "../src/core/fence.ts";
import type { ChatRequest, ChatResponse, Provider } from "../src/core/providers/provider.ts";
import { Router } from "../src/core/router.ts";
import { askMessages, COT, exampleQuestion, readAnswer, SYSTEM } from "../src/core/runbook/ask.ts";
import { EXPLAIN_SYSTEM } from "../src/core/fallback.ts";
import { collectStats } from "../src/core/stats.ts";
import { checkRunbook } from "../src/core/runbook/check.ts";
import { lensText } from "../src/core/runbook/lang.ts";
import { seedOf } from "../src/core/runbook/chance.ts";
import { parseRunbook } from "../src/core/runbook/parser.ts";
import { entropySource, listRunbooks, mainArguments, markerStack, projectCheck, RunbookRunner, type RunbookEvent } from "../src/core/runbook/run.ts";
import { Workspace, type Answer, type PermissionMode } from "../src/core/tools.ts";
import { McpHub } from "../src/core/mcp/hub.ts";
import { McpStore } from "../src/core/mcp/store.ts";
import { readTrace, Trace } from "../src/core/trace.ts";
import { nistPulse, pulseSeed, type Pulse } from "../src/core/entropy.ts";
import { AT_2200, fakeBeacon, PULSES } from "./fixtures/fake-beacon.ts";
import { fakeRfentropy, SEED } from "./fixtures/fake-rfentropy.ts";
import { ProviderError, type Config } from "../src/core/types.ts";

const dir = mkdtempSync(join(tmpdir(), "kli-runbook-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const base: Config = {
  locations: { laptop: { type: "machine", providers: { o: { type: "server", port: 1, model: "big" } } } },
  model: "laptop/o/big",
  sessions: { dir: join(dir, "sessions") },
};

/** The model's answer to each request: its name, and the last thing it was asked; with the tokens it spent, or the tools it asks for, when it matters. */
type Answerer = (model: string, last: string, request: ChatRequest) => string | (Partial<ChatResponse> & { text: string });

interface Options {
  args?: Record<string, string>;
  mode?: PermissionMode;
  ask?: () => Promise<Answer>;
  config?: Partial<Config>;
  signal?: AbortSignal;
  /** The skills #include finds, by name. */
  skills?: Record<string, string>;
  /** The runbooks #include "x.runbook" finds, by path. */
  runbooks?: Record<string, string>;
  /** Files put in the folder before it runs. */
  files?: Record<string, string>;
  /** kli run --seed: the master seed (64 hex digits). */
  seed?: string;
  /** The runbook's file (t.runbook). */
  file?: string;
  /** kli run --prereg: the pulse the seed came from, and the pre-registration. */
  pulse?: Pulse;
  prereg?: { file: string; sha256: string };
  /** The MCP servers of the folder's workspace. */
  mcp?: McpHub;
}

async function run(source: string, answer: Answerer, o: Options = {}) {
  const config: Config = { ...base, ...o.config };
  const calls: { model: string; request: ChatRequest }[] = [];
  const router = new Router(config, (name, cfg): Provider => ({
    name,
    model: cfg.model,
    async chat(request) {
      calls.push({ model: cfg.model, request });
      if (cfg.model === "down") throw new ProviderError(name, "cannot connect");
      const a = answer(cfg.model, request.messages.at(-1)!.content, request);
      // a provider that takes a seed says it went (a model called "noseed" stands for one that does not)
      const seed = request.seed !== undefined && cfg.model !== "noseed" ? { seed: request.seed } : {};
      return typeof a === "string" ? { text: a, inputTokens: 10, outputTokens: 2, ...seed } : { outputTokens: 2, ...a, inputTokens: 10, ...seed };
    },
  }));
  const resolve = (ref: string) => router.target(ref).ref;
  const options = {
    skill: (name: string) => (o.skills?.[name] !== undefined ? { path: `/skills/${name}/SKILL.md`, text: o.skills[name]! } : undefined),
    stack: (name: string) => void markerStack(config, name),
    entropy: (name: string) => void entropySource(config, name),
    ...(o.runbooks && { runbook: (path: string) => (o.runbooks![path] !== undefined ? { file: path, source: o.runbooks![path]! } : undefined) }),
  };
  const checked = checkRunbook(parseRunbook(source, o.file ?? "t.runbook"), resolve, options);
  if (checked.errors.length) throw checked.errors[0];
  const folder = mkdtempSync(join(dir, "folder-"));
  for (const [name, text] of Object.entries(o.files ?? {})) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
  const workspace = new Workspace(folder);
  workspace.mode = o.mode ?? "default";
  workspace.alone = "no one is asked in this test";
  if (o.ask) workspace.ask = o.ask;
  if (o.mcp) workspace.mcp = o.mcp;
  const trace = new Trace(join(dir, "sessions"), { user: "test", surface: "run" });
  const events: RunbookEvent[] = [];
  const runner = new RunbookRunner(checked, { router, trace, workspace, config, onEvent: (e) => events.push(e), signal: o.signal, check: { resolve, options }, ...(o.seed && { seed: o.seed }), ...(o.pulse && { pulse: o.pulse }), ...(o.prereg && { prereg: o.prereg }) });
  const r = await runner.run(mainArguments(checked.main!, o.args ?? {}), o.args);
  return { r, events, calls, folder, runner, trace: readTrace(join(dir, "sessions"), trace.id), read: () => readTrace(join(dir, "sessions"), trace.id) };
}

const hello = readFileSync(join(import.meta.dir, "..", "examples", "hello.runbook"), "utf8");
/** A model that knows klingon is not a people's language, and writes "olá" in each one. */
const polyglot: Answerer = (_, last) =>
  last.includes("<format>one word: yes or no</format>") ? (last.includes(">klingon<") ? "No." : "yes") : `"${last.match(/<var name="idioma">([^<]+)/)![1]}: olá, ${last.match(/<var name="quem">([^<]+)/)![1]}"`;

test("the hello world: Kli walks the list, the model only answers the markers, and the trace keeps every decision", async () => {
  const { r, events, calls, folder, trace } = await run(hello, polyglot, { args: { quem: "Ana" }, mode: "acceptEdits" });
  expect(r).toMatchObject({ ok: true, value: "português: olá, Ana\ninglês: olá, Ana\nhebraico: olá, Ana\n", inferences: 7, inputTokens: 70, outputTokens: 14 });
  expect(readFileSync(join(folder, "hello.txt"), "utf8")).toBe(r.value as string);
  expect(r.seed).toMatch(/^[0-9a-f]{64}$/);
  // a yes or no is cut short and goes to env.decide; with no triage, that is env.model
  expect(calls.map((c) => [c.model, c.request.maxTokens, c.request.temperature])).toEqual([
    ["big", 32, 0], ["big", undefined, 0], ["big", 32, 0], ["big", undefined, 0], ["big", 32, 0], ["big", undefined, 0], ["big", 32, 0],
  ]);
  expect(events.filter((e) => e.type === "loop").map((e) => e.type === "loop" && `${e.index}/${e.total} ${e.item}`)).toEqual(["1/4 português", "2/4 inglês", "3/4 hebraico", "4/4 klingon"]);
  expect(events.filter((e) => e.type !== "decide" && e.type !== "loop")).toEqual([
    { type: "print", line: 17, text: "pulei klingon" },
    { type: "tool", line: 20, label: "Write(hello.txt)", ok: true, summary: "Wrote 3 lines to hello.txt" },
  ]);
  const start = trace.find((e) => e.type === "runbook" && e.phase === "start");
  expect(start).toMatchObject({ name: "t", args: { quem: "Ana" }, seed: r.seed, runbook: "t" });
  const decide = trace.filter((e) => e.type === "decide");
  expect(decide.map((e) => [e.line, e.type === "decide" && e.token, e.type === "decide" && (e.value ?? e.chars)])).toEqual([
    [14, "bool", true], [15, "text", "português: olá, Ana".length], [14, "bool", true], [15, "text", "inglês: olá, Ana".length], [14, "bool", true], [15, "text", "hebraico: olá, Ana".length], [14, "bool", false],
  ]);
  // the exact input of each decision, with its values: what a replay and an audit need
  expect(decide[0]!.content).toBe('<var name="idioma">português</var>\n<question>"$idioma" é uma língua de um povo de verdade?</question>\n<format>one word: yes or no</format>');
  expect(trace.filter((e) => e.type === "request").every((e) => e.runbook === "t" && typeof e.line === "number")).toBe(true);
  expect(trace.at(-1)).toMatchObject({ type: "runbook", phase: "end", ok: true, content: r.value });
});

test("the request is the one the lab measured: the system line, the values in <var>, the question, the format", () => {
  const messages = askMessages({ question: "quantos itens há em $lista?", vars: [["lista", "a\nb"]], examples: [['quantos itens há em "x, y"?', "2"]], token: { kind: "int", min: 0, max: 10 } });
  expect(messages).toEqual([
    { role: "system", content: SYSTEM },
    { role: "user", content: '<question>quantos itens há em "x, y"?</question>\n<format>only the number, an integer from 0 to 10, and nothing else</format>' },
    { role: "assistant", content: "2" },
    { role: "user", content: '<var name="lista">a\nb</var>\n<question>quantos itens há em $lista?</question>\n<format>only the number, an integer from 0 to 10, and nothing else</format>' },
  ]);
  expect(SYSTEM).toBe("You are one step of a runbook. Answer only what is asked, in the format asked.");
  // a long value is cut in the middle, and the cut is said
  const long = askMessages({ question: "$x?", vars: [["x", "a".repeat(40_000)]], examples: [], token: { kind: "text" } }).at(-1)!.content;
  expect(long).toContain("characters cut");
  expect(long).not.toContain("<format>");
});

test("the reader takes the value out of what wraps it, and reads a number on the last line", () => {
  expect(readAnswer({ kind: "bool" }, "<var>no</var>")).toBe(false);
  expect(readAnswer({ kind: "bool" }, "one word: yes")).toBe(true);
  expect(readAnswer({ kind: "bool" }, "**Yes.** It is.")).toBe(true);
  expect(readAnswer({ kind: "bool" }, "Let me think.\nno")).toBe(false);
  expect(readAnswer({ kind: "bool" }, "maybe")).toBeUndefined();
  expect(readAnswer({ kind: "option", labels: ["Detalhe", "sentido"] }, "`detalhe`")).toBe("Detalhe");
  expect(readAnswer({ kind: "option", labels: ["instavel", "codigo"] }, "the cause is infra")).toBeUndefined();
  expect(readAnswer({ kind: "int" }, "2+5+1 = 8\n\n8")).toBe(8);
  expect(readAnswer({ kind: "int", min: 0, max: 10 }, "11")).toBeUndefined();
  expect(readAnswer({ kind: "num" }, "about 1,5")).toBe(1.5);
  expect(readAnswer({ kind: "text" }, '  "Hello, **world**"  ')).toBe("Hello, **world**");
});

test("ex: lines become turns, with the example's value in the place of the cited one, and the switch goes on into the next case without break", async () => {
  const { r, calls } = await run(
    `text main(text saida = "TypeError at lista.ts:40") {
      text r = "";
      switch (?("por que o CI falhou, pela saída $saida?", ex("ECONNRESET while downloading bun", "instavel"), ex("no space left on device", "infraestrutura"))) {
        case "codigo": r += "codigo ";
        case "instavel": r += "instavel"; break;
        case "infraestrutura":
        default: r = "outro";
      }
      return r;
    }`,
    () => "Codigo",
  );
  expect(r.value).toBe("codigo instavel");
  const m = calls[0]!.request.messages;
  expect(m[1]).toEqual({ role: "user", content: '<question>por que o CI falhou, pela saída "ECONNRESET while downloading bun"?</question>\n<format>one word, one of: codigo, instavel, infraestrutura</format>' });
  expect(m[2]).toEqual({ role: "assistant", content: "instavel" });
  expect(m.length).toBe(6);
});

test("an ex: line on a name the runbook already quotes puts the value alone in those quotes, not in a second pair", async () => {
  const { calls } = await run(`text main(text idioma = "hebraico") { bool b = ?("\\"$idioma\\" é uma língua latina?", ex("espanhol", "yes")); return "\${b}"; }`, () => "no");
  const m = calls[0]!.request.messages;
  expect(m[1]).toEqual({ role: "user", content: '<question>"espanhol" é uma língua latina?</question>\n<format>one word: yes or no</format>' });
  expect(m.at(-1)!.content).toBe('<var name="idioma">hebraico</var>\n<question>"$idioma" é uma língua latina?</question>\n<format>one word: yes or no</format>');
  expect(exampleQuestion("quantas letras tem $palavra, e '$palavra'?", "palavra", "casa")).toBe(`quantas letras tem "casa", e '"casa"'?`);
});

test("an answer out of format is asked again once, saying what came wrong; then ?? gives its value, or the runbook stops at the line", async () => {
  const again = await run(`text main() { int(0..10) n = ?("quantos?"); return "\${n}"; }`, (_, last) => (last.startsWith("That is not") ? "7" : "eleven"));
  expect(again.r).toMatchObject({ ok: true, value: "7", inferences: 1 });
  expect(again.calls.at(-1)!.request.messages.at(-1)!.content).toBe("That is not in the format asked (only the number, an integer from 0 to 10, and nothing else). Answer again, only in that format.");
  expect(again.events[0]).toMatchObject({ type: "decide", retried: true, value: 7 });

  const fallback = await run(`text main() { bool b = ?("x?") ?? false; return b ? "s" : "n"; }`.replace('b ? "s" : "n"', '"${b}"'), () => "hmm");
  expect(fallback.r).toMatchObject({ ok: true, value: "false" });
  expect(fallback.trace.find((e) => e.type === "decide")).toMatchObject({ default: true, retried: true, error: 'not in the format asked: "hmm"' });

  const stops = await run(`text main() {\n  bool b = ?("x?");\n  return "";\n}`, () => "hmm");
  expect(stops.r.ok).toBe(false);
  expect(stops.r.error!.at!.line).toBe(2);
  expect(stops.r.error!.message).toMatch(/^laptop\/o\/big did not answer in the format asked \(one word: yes or no\), even when asked again; it said "hmm"\. With \?\? and a value/);
  expect(stops.trace.at(-1)).toMatchObject({ type: "runbook", phase: "end", ok: false, error: expect.stringMatching(/^line 2: /) });

  // a model that cannot be asked: ?? too, or the runbook stops with why
  const down = await run(`text main() { env.decide = "laptop/o/down"; bool b = ?("x?") ?? true; return "\${b}"; }`, () => "yes");
  expect(down.r).toMatchObject({ ok: true, value: "true" });
  expect(down.trace.find((e) => e.type === "decide")).toMatchObject({ default: true, error: "cannot connect" });
});

test("a model that thinks before it answers spent the cut and said nothing: asked the same again, with room to think", async () => {
  // gpt-oss-20b on llama.cpp, 30/11/2026: 32 tokens of thinking and an empty answer, twice, before the room
  const thinker: Answerer = (_, __, request) => (request.maxTokens! > 32 ? { text: "yes", outputTokens: 77 } : { text: "", outputTokens: 32 });
  const { r, calls, events, trace } = await run(`text main() { bool b = ?("x?"); return "$b"; }`, thinker);
  expect(r.value).toBe("true");
  expect(calls.map((c) => [c.request.maxTokens, c.request.messages.length])).toEqual([
    [32, 2],
    [32 + 4096, 2],
  ]);
  expect(events[0]).toMatchObject({ type: "decide", thought: true, retried: false, value: true });
  expect(trace.find((e) => e.type === "decide")).toMatchObject({ thought: true, retried: false });
  // an empty answer that did not spend the cut is out of format: asked again, saying so
  const empty = await run(`text main() { bool b = ?("x?") ?? false; return "$b"; }`, () => ({ text: "", outputTokens: 1 }));
  expect(empty.calls.map((c) => c.request.maxTokens)).toEqual([32, 32]);
  expect(empty.events[0]).toMatchObject({ retried: true, default: true });
});

test("a model seen thinking in this run gets room from the start in its next short answers, without think; a text goes uncut", async () => {
  // gpt-oss-20b on llama.cpp, 03/12/2026: in a foreach, 10 of 11 decisions paid the cut of 32 and then the room
  const thinker: Answerer = (_, last, request) => (!last.includes("<format>") ? "Olá" : request.maxTokens! > 32 ? { text: "yes", outputTokens: 77 } : { text: "", outputTokens: 32 });
  const source = `text main() {
    text s = "";
    foreach (x in ["a", "b", "c"])
        if (?("$x é uma letra?"))
            s += ?("diga olá em $x");
    int(0..9) n = ?("quantos?");
    return s;
}`;
  const { r, calls, events } = await run(source, (m, last, request) => (last.includes("quantos") ? (request.maxTokens! > 32 ? "3" : { text: "", outputTokens: 32 }) : thinker(m, last, request)));
  expect(r).toMatchObject({ ok: true, value: "OláOláOlá" });
  // the first decision pays the cut and the room; the next ones and the number, only the room; the texts, no cut
  expect(calls.map((c) => c.request.maxTokens)).toEqual([32, 32 + 4096, undefined, 32 + 4096, undefined, 32 + 4096, undefined, 32 + 4096]);
  const decided = events.filter((e) => e.type === "decide");
  expect(decided.map((e) => e.type === "decide" && [e.token.kind, e.thought ?? false, e.think ?? null])).toEqual([
    ["bool", true, null],
    ["text", false, null],
    ["bool", false, "own"],
    ["text", false, null],
    ["bool", false, "own"],
    ["text", false, null],
    ["int", false, "own"],
  ]);
});

test("who answers: env.decide, else the triage's model, else env.model; a ?name{ } its own; a fallback is env's or the config's", async () => {
  const answered = (source: string, config?: Partial<Config>) => run(source, (m) => (m === "t" || m === "small" || m === "x" ? "yes" : `${m} wrote`), { config }).then((x) => x.calls.map((c) => c.model));
  expect(await answered(`text main() { bool a = ?("a?"); return ?("b"); }`, { triage: { model: "laptop/o/t" } })).toEqual(["t", "big"]);
  expect(await answered(`text main() { bool a = ?("a?"); return ?("b"); }`, { triage: false })).toEqual(["big", "big"]);
  expect(await answered(`model forte = "laptop/o/x"; text main() { env.decide = "laptop/o/small"; bool a = ?("a?"); bool b = ?forte("b?"); env.model = "laptop/o/m"; return ?("c"); }`)).toEqual(["small", "x", "m"]);
  const r = await run(`text main() { env.decide = "laptop/o/down"; bool a = ?("a?"); return "$a"; }`, () => "yes", { config: { fallback: { models: ["laptop/o/small"] } } });
  expect(r.calls.map((c) => c.model)).toEqual(["down", "small"]);
  expect(r.r.value).toBe("true");
});

test("the fallback that answers a question in the model's place is said on the line, in the trace and in the result", async () => {
  const { r, events, trace } = await run(`text main() { env.decide = "laptop/o/down"; bool a = ?("a?"); bool b = ?("b?"); return "$a $b"; }`, () => "yes", { config: { fallback: { models: ["laptop/o/small"] } } });
  expect(r).toMatchObject({ ok: true, value: "true true", fallbacks: 2 });
  expect(events.filter((e) => e.type === "decide").map((e) => e.type === "decide" && [e.model, e.fallbackOf])).toEqual([
    ["laptop/o/small", "laptop/o/down"],
    ["laptop/o/small", "laptop/o/down"],
  ]);
  expect(trace.find((e) => e.type === "decide")).toMatchObject({ model: "laptop/o/small", fallbackOf: "laptop/o/down" });
  // env.fallback, written in the runbook, is the runbook's own: what it names is tried, whatever the effort
  const own = await run(`text main() { env.decide = "laptop/o/down"; env.fallback = ["laptop/o/x"]; bool a = ?("a?"); return "${"$"}{env.fallback}"; }`, () => "yes", { config: { fallback: { models: ["laptop/o/small"], effort: false } } });
  expect(own.calls.map((c) => c.model)).toEqual(["down", "x"]);
  expect(own.r).toMatchObject({ ok: true, value: "laptop/o/x", fallbacks: 1 });
});

test("a fallback that explains is not tried in the model's place: the run stops, and it says what failed and where", async () => {
  const x = await run(`text main() {\n  print("começo");\n  env.decide = "laptop/o/down";\n  bool a = ?("a?");\n  return "$a";\n}`, (m) => (m === "small" ? "O modelo laptop/o/down não respondeu na linha 4." : "yes"), {
    args: {},
    config: { fallback: { models: ["laptop/o/small"], effort: false } },
  });
  expect(x.calls.map((c) => c.model)).toEqual(["down"]);
  expect(x.r).toMatchObject({ ok: false, fallbacks: 0 });
  expect(x.r.error?.at?.line).toBe(4);
  // env.fallback says what a question tries after its model: nothing, when the fallback only explains
  expect((await run(`text main() { return "${"$"}{env.fallback}"; }`, () => "", { config: { fallback: { models: ["laptop/o/small"], effort: false } } })).r.value).toBe("");
  const rescue = await x.runner.rescue(x.r);
  expect(rescue).toMatchObject({ mode: "explain", model: "laptop/o/small", text: "O modelo laptop/o/down não respondeu na linha 4.", changed: [] });
  const [system, report] = x.calls.at(-1)!.request.messages;
  expect(system!.content).toBe(EXPLAIN_SYSTEM);
  expect(report!.content).toContain('<failure of="runbook">');
  expect(report!.content).toContain("Where: t.runbook, line 4");
  expect(report!.content).toContain("Error: laptop/o/down: cannot connect");
  // the runbook, numbered, with the line where it stopped marked; and what it did before
  expect(report!.content).toContain('   4>   bool a = ?("a?");');
  expect(report!.content).toContain('<done>\nL2 print: começo\nL4 ?("a?") → no answer\n</done>');
  const rescued = x.read().find((e) => e.type === "rescue");
  expect(rescued).toMatchObject({ of: "runbook", mode: "explain", to: "laptop/o/small", rescue: "explain", runbook: "t" });
  expect(x.read().filter((e) => e.rescue).map((e) => e.type)).toEqual(["rescue", "request", "response"]);
  // a run that ended well, or with no fallback, has nothing to take
  expect(await (await run(`text main() { return "x"; }`, () => "")).runner.rescue({ ...x.r, ok: true })).toBeUndefined();
});

test("a fallback that covers finishes a runbook that stopped: in the same folder, from where it stopped", async () => {
  const source = `text main() {
    write("a.txt", "um\\n");
    bool b = ?("b?");
    write("b.txt", "dois\\n");
    return "ok";
}`;
  const answer: Answerer = (m, last, request) => {
    if (m === "big") return "talvez";
    // the fallback: writes what the runbook did not, then reports
    return request.messages.at(-1)!.role === "tool" ? "Gravei b.txt; nada falta." : { text: "", toolCalls: [{ id: "c1", name: "Write", input: { file_path: "b.txt", content: "dois\n" } }] };
  };
  const x = await run(source, answer, { mode: "acceptEdits", config: { fallback: { models: ["laptop/o/small"] } } });
  expect(x.r.ok).toBe(false);
  expect(x.r.error?.message).toContain("did not answer in the format asked");
  const tools: string[] = [];
  const rescue = await x.runner.rescue(x.r, { onTool: (t) => t.phase === "end" && tools.push(t.label) });
  expect(rescue).toMatchObject({ mode: "cover", model: "laptop/o/small", text: "Gravei b.txt; nada falta.", steps: 2, changed: ["b.txt"] });
  expect(tools).toEqual(["Write(b.txt)"]);
  expect(readFileSync(join(x.folder, "b.txt"), "utf8")).toBe("dois\n");
  // it got the runbook, where it stopped, and what was done; with the tools of the folder
  const first = x.calls.find((c) => c.model === "small")!.request;
  const asked = first.messages.find((m) => m.role === "user")!.content;
  expect(asked).toContain("finish the work it was doing, from where it stopped");
  expect(asked).toContain('   3>     bool b = ?("b?");');
  expect(asked).toMatch(/<done>\nL2 Write\(a\.txt\) → .*\nL3 \?\("b\?"\) → no answer\n<\/done>/);
  expect(first.tools!.map((t) => t.name)).toContain("Write");
  // the trace: the rescue, then the fallback's turn, tagged; the prompt was not the person's
  const tagged = x.read().filter((e) => e.rescue);
  expect(tagged[0]).toMatchObject({ type: "rescue", of: "runbook", mode: "cover", to: "laptop/o/small" });
  expect(tagged.map((e) => e.type)).toEqual(["rescue", "prompt", "request", "response", "tool", "request", "response"]);
  expect(collectStats(join(dir, "sessions"), { sessions: [x.r.seed ? x.read()[0]!.session : ""] }).prompts).toBe(0);
});

test("the structure is Kli's: loops, break and continue, functions that call themselves, lists, texts and C's int", async () => {
  const { r, calls } = await run(
    `int fat(int n) { if (n <= 1) return 1; return n * fat(n - 1); }
    text main(int k = 4, list itens = ["a", "b"]) {
      int soma = 0;
      for (int i = 0; i < 10; i++) { if (i % 2 == 0) continue; if (i > 7) break; soma += i; }
      int j = 0;
      while (true) { j++; if (j == 3) break; }
      do { j--; } while (j > 0);
      int meio = 7 / 2;
      list<text> l = split("x-y-z", "-") + itens;
      l[0] = "w";
      text t = "fat=\${fat(k)} soma=$soma meio=$meio j=$j l=$l len=\${len(l)} join=\${join(l, "+")} tem=\${not (len(l) == 0) and true}";
      return t;
    }`,
    () => "unused",
    { args: { k: "5" } },
  );
  expect(r).toMatchObject({ ok: true, value: "fat=120 soma=16 meio=3 j=0 l=w, y, z, a, b len=5 join=w+y+z+a+b tem=true" });
  expect(calls).toEqual([]);
});

test("a runtime problem stops at its line: an index that is not there, a division by zero, a range, a missing file", async () => {
  const at = async (source: string) => {
    const { r } = await run(source, () => "x");
    return `${r.error!.at!.line}: ${r.error!.message}`;
  };
  expect(await at(`text main() {\n  list l = [1];\n  return "\${l[3]}";\n}`)).toBe("3: there is no item 3: the list has 1");
  expect(await at(`text main() {\n  int z = 0;\n  return "\${1 / z}";\n}`)).toBe("3: division by zero");
  expect(await at(`text main() {\n  int(1..3) n = 1;\n  n = 9;\n  return "";\n}`)).toBe("3: 9 is out of int(1..3)");
  expect(await at(`text main() {\n  return read("nada.txt");\n}`)).toBe("2: Read(nada.txt): File not found: nada.txt");
});

test("permission: write asks as the Write tool, env.mode only ever restricts, and env.root stays inside the folder", async () => {
  const refused = await run(`text main() { write("a.txt", "x"); return ""; }`, () => "");
  expect(refused.r.error!.message).toMatch(/^Write\(a\.txt\): Not allowed: Create a\.txt needs the person's permission, and no one is asked in this test/);
  expect(existsSync(join(refused.folder, "a.txt"))).toBe(false);
  // a runbook that declares acceptEdits does not get it
  const loosen = await run(`text main() { env.mode = "acceptEdits"; write("a.txt", "x"); return env.mode; }`, () => "");
  expect(loosen.r.ok).toBe(false);
  // one that declares plan gets plan, even when the person gave acceptEdits
  const plan = await run(`text main() { env.mode = "plan"; return env.mode; }`, () => "", { mode: "acceptEdits" });
  expect(plan.r.value).toBe("plan");
  const asked: string[] = [];
  const yes = await run(`text main() { write("sub/a.txt", "1"); append("sub/a.txt", "2"); return read("sub/a.txt"); }`, () => "", { ask: async () => (asked.push("ask"), "yes") });
  expect(yes.r.value).toBe("12");
  expect(asked.length).toBe(2);
  const out = await run(`text main() { env.root = "../.."; return ""; }`, () => "");
  expect(out.r.error!.message).toMatch(/^env\.root goes inside the folder where kli runs/);
  const unknown = await run(`text main() { text m = "laptop/nope"; env.model = m; return ""; }`, () => "");
  expect(unknown.r.error!.message).toMatch(/nope/);
});

test("what goes into a command goes in shell quotes: a value never becomes another command", async () => {
  const { r } = await run(
    `text main() { text t = "a; echo hacked $(id)"; x = bash("printf %s $t"); glob_ok = len(glob("*.txt")); return "\${x.code}|\${x.out}|$glob_ok"; }`,
    () => "",
    { ask: async () => "yes" },
  );
  expect(r.value).toBe("0|a; echo hacked $(id)|0");
});

test("Esc stops it: the run ends as interrupted, with what it did in the trace", async () => {
  const controller = new AbortController();
  const { r, trace } = await run(
    `text main() { int n = 0; while (true) { n++; if (n == 5) bool b = ?("x?"); } return ""; }`.replace("if (n == 5) bool b = ?(\"x?\");", "if (n == 5) { bool b = ?(\"x?\"); }"),
    () => {
      controller.abort();
      return "yes";
    },
    { signal: controller.signal },
  );
  expect(r).toMatchObject({ ok: false, interrupted: true });
  expect(trace.at(-1)).toMatchObject({ type: "runbook", phase: "end", interrupted: true });
});

test("main's arguments come from the command line by their type, and a wrong one is said before anything runs", () => {
  const main = checkRunbook(parseRunbook(`text main(text a, int n = 1, bool b = false, list l = [], num x = 0) { return ""; }`)).main!;
  expect(Object.fromEntries(mainArguments(main, { a: "oi", n: "3", b: "yes", l: '["x","y"]', x: "0.5" }))).toEqual({ a: "oi", n: 3, b: true, l: ["x", "y"], x: 0.5 });
  expect(mainArguments(main, { a: "x", l: "p, q" }).get("l")).toEqual(["p", "q"]);
  expect(() => mainArguments(main, {})).toThrow("main() needs a: kli run <file> a=…");
  expect(() => mainArguments(main, { a: "x", n: "três" })).toThrow("n=três: n is a whole number");
  expect(() => mainArguments(main, { a: "x", z: "1" })).toThrow("main() has no argument z: it takes a, n, b, l, x");
});

test("a list or a struct is asked as JSON of its form, read out of what wraps it, and asked again once when it does not fit", async () => {
  const source = `struct Porta { int numero; text servico; };
list<Porta> main(text log) {
    list<Porta> abertas = ?("quais portas estão abertas em $log?");
    list<text> nomes = ?("os serviços em $log");
    Porta uma = ?("a primeira porta de $log");
    print("\${uma.numero} \${len(nomes)} \${abertas == [uma]}");
    return abertas;
}`;
  const answers: Record<string, string[]> = {
    portas: ['```json\n[{"numero": "22", "servico": "ssh", "extra": 1}]\n```'],
    servicos: ["Os serviços: [ssh, http]", '{"servicos": ["ssh", "http"]}'],
    primeira: ['{"numero": 22, "servico": "ssh"}'],
  };
  const { r, events, calls, trace } = await run(source, (_, last) => {
    const key = last.includes("portas estão") ? "portas" : last.includes("serviços") || last.includes("not in the format") ? "servicos" : "primeira";
    return answers[key]!.shift()!;
  }, { args: { log: "22/tcp open ssh" } });
  expect(r).toMatchObject({ ok: true, value: [{ numero: 22, servico: "ssh" }] });
  expect(events.filter((e) => e.type === "print")).toEqual([{ type: "print", line: 6, text: "22 2 true" }]);
  // written out, not cut; the form of an item is said, as the lab found it needed to be
  expect(calls[0]!.request.maxTokens).toBeUndefined();
  expect(calls[0]!.request.messages.at(-1)!.content).toEndWith('<format>JSON: a list of objects of this form, [] when there is none, and nothing else:\n{"numero": integer, "servico": text}</format>');
  expect(calls[1]!.request.messages.at(-1)!.content).toEndWith("<format>JSON: a list of strings, [] when there is none, and nothing else</format>");
  expect(calls[2]!.request.messages.at(-1)!.content).toBe("That is not in the format asked (JSON: a list of strings, [] when there is none, and nothing else). Answer again, only in that format.");
  expect(calls[3]!.request.messages.at(-1)!.content).toEndWith('<format>JSON: an object of this form, and nothing else:\n{"numero": integer, "servico": text}</format>');
  const decided = trace.filter((e) => e.type === "decide");
  expect(decided.map((e) => e.type === "decide" && [e.token, e.items, e.retried])).toEqual([
    ["json list<Porta>", 1, false],
    ["json list<text>", 2, true],
    ["json Porta", 1, false],
  ]);
});

test("think: a few lines of reasoning before an ANSWER: line; a model that reasons by itself only gets room for it", async () => {
  const source = `text main() {
    bool a = ?("é primo?") think;
    bool b = ?("é par?") think;
    int(0..9) n = ?("quantos?") think;
    return "\${a} \${b} \${n}";
}`;
  let i = 0;
  const { r, calls, trace } = await run(source, (_, last) => {
    i++;
    if (i === 1) return { text: "7 só se divide por 1 e 7.\nANSWER: yes", thinkingTokens: 40, outputTokens: 60 };
    return i === 2 ? "no" : "3";
  });
  expect(r).toMatchObject({ ok: true, value: "true false 3" });
  // the first asks for the reasoning (the lab's cot); the model then showed it reasons by itself: room, no cot
  expect(calls[0]!.request.messages.at(-1)!.content).toEndWith(`<format>one word: yes or no</format>\n${COT}`);
  expect(calls[0]!.request.maxTokens).toBe(700);
  expect(calls[1]!.request.messages.at(-1)!.content).toEndWith("<format>one word: yes or no</format>");
  expect(calls[1]!.request.maxTokens).toBe(32 + 4096);
  expect(trace.filter((e) => e.type === "decide").map((e) => e.type === "decide" && e.think)).toEqual(["cot", "own", "own"]);
});

test("think: an answer without the ANSWER: line is asked again with the cot's own retry", async () => {
  const { r, calls } = await run('text main() { switch (?("qual?") think) { case "a": return "a"; case "b": return "b"; } return "x"; }', (_, last) =>
    last.startsWith("End with") ? "ANSWER: b" : "hmm, não sei",
  );
  expect(r).toMatchObject({ ok: true, value: "b" });
  expect(calls[1]!.request.messages.at(-1)!.content).toBe("End with one last line, ANSWER: followed by the answer in the format asked (one word, one of: a, b).");
});

test("#include: a whole skill goes with what env.model writes and with the tasks; a decision gets only the sections for decisions", async () => {
  const source = `#include <tom>
#include <regras#juncao> for decisions
text main() {
    bool ok = ?("junta?");
    text t = ?("escreva");
    return !("faça");
}`;
  const skills = { tom: "---\nname: tom\n---\n# Tom\nSeja breve.", regras: "# Regras\n## Junção\nJunte tudo.\n## Outra\nNão." };
  const { r, calls } = await run(source, (_, last) => (last.includes("junta") ? "yes" : "feito"), { skills, config: { instructions: "Responda em português." } });
  expect(r).toMatchObject({ ok: true, value: "feito" });
  const juncao = '<skill name="regras">\n## Junção\nJunte tudo.\n</skill>';
  const tom = '<skill name="tom">\n# Tom\nSeja breve.\n</skill>';
  expect(calls[0]!.request.messages[0]!.content).toBe(`${juncao}\n${SYSTEM}`);
  expect(calls[1]!.request.messages[0]!.content).toBe(`${tom}\n${juncao}\n${SYSTEM}`);
  // a task's system prompt: the config's instructions, the skills, then what every session gets (the folder, the tools)
  const task = calls[2]!.request.messages[0]!.content;
  expect(task.startsWith(`Responda em português.\n\n${tom}\n${juncao}\n\n<env>`)).toBe(true);
});

test("a task works in the folder with the tools, with the runbook's permission; its last message is the value, and the trace keeps what it changed", async () => {
  const source = `text main(text arquivo = "notas.txt") {
    text r = !("crie $arquivo com uma linha");
    print(r);
    return read(arquivo);
}`;
  const worker: Answerer = (_, last, request) =>
    request.messages.at(-1)!.role === "tool" ? (last.startsWith("Not allowed") ? "Não pude gravar." : "Criei notas.txt.") : { text: "", toolCalls: [{ id: "c1", name: "Write", input: { file_path: "notas.txt", content: "uma linha\n" } }] };
  const { r, events, calls, folder, trace } = await run(source, worker, { mode: "acceptEdits" });
  expect(r).toMatchObject({ ok: true, value: "uma linha\n", inferences: 2 });
  expect(readFileSync(join(folder, "notas.txt"), "utf8")).toBe("uma linha\n");
  // the values go in <var> blocks, as a question's; the model gets the tools
  expect(calls[0]!.request.messages.find((m) => m.role === "user")!.content).toBe('<var name="arquivo">notas.txt</var>\ncrie $arquivo com uma linha');
  expect(calls[0]!.request.tools!.map((t) => t.name)).toContain("Edit");
  expect(events.map((e) => e.type === "task" ? [e.type, e.phase, e.changed ?? null] : e.type === "tool" ? [e.type, e.label, e.inTask ?? false] : [e.type])).toEqual([
    ["task", "start", null],
    ["tool", "Write(notas.txt)", true],
    ["task", "end", ["notas.txt"]],
    ["print"],
    ["tool", "Read(notas.txt)", false],
  ]);
  const done = trace.find((e) => e.type === "task");
  expect(done).toMatchObject({ type: "task", runbook: "t", line: 2, model: "laptop/o/big", steps: 2, changed: ["notas.txt"] });
  expect(trace.find((e) => e.type === "tool" && e.name === "Write")).toMatchObject({ runbook: "t", line: 2, ok: true });

  // without acceptEdits, kli run has no one to ask: the model hears it, and the runbook goes on with what it said
  const denied = await run(source.replace("return read(arquivo);", "return r;"), worker);
  expect(denied.r).toMatchObject({ ok: true, value: "Não pude gravar." });
  expect(existsSync(join(denied.folder, "notas.txt"))).toBe(false);
});

test("a task uses an MCP server's tools and resources, as the person allowed them, also after env.root changes the folder", async () => {
  const root = mkdtempSync(join(dir, "mcp-"));
  const hub = new McpHub({ root, version: "1", servers: { notes: { command: "bun", args: [join(import.meta.dir, "fixtures", "fake-mcp.ts")], env: { FAKE_MCP_RICH: "1" }, allow: ["echo", "ReadMcpResourceTool"] } }, project: {}, store: new McpStore(join(root, "state.json")) });
  hub.start();
  await hub.ready();
  try {
    // the task asks the server's echo, then reads a resource, then answers with what it got
    const worker: Answerer = (_, last, request) => {
      const tools = request.messages.filter((m) => m.role === "tool").length;
      if (tools === 0) return { text: "", toolCalls: [{ id: "c1", name: "echo", input: { text: "oi" } }] };
      if (tools === 1) return { text: "", toolCalls: [{ id: "c2", name: "ReadMcpResourceTool", input: { server: "notes", uri: "file:///notes.md" } }] };
      return last.replace(/\n/g, " ");
    };
    const { r, events } = await run(`text main() { env.root = "sub"; text t = !("use o servidor notes"); return t; }`, worker, { mcp: hub, files: { "sub/leia.txt": "x" } });
    expect(r).toMatchObject({ ok: true, value: "# Notes buy milk" });
    expect(events.filter((e) => e.type === "tool").map((e) => (e.type === "tool" ? [e.label, e.ok] : []))).toEqual([
      ['notes - echo (MCP)(text: "oi")', true],
      ["ReadMcpResourceTool(notes: file:///notes.md)", true],
    ]);
  } finally {
    await hub.close();
  }
});

test("a stack is a model too: one answer, read as a model's; a stack with several answers, or a task given to one, is refused", async () => {
  const stacks = {
    banca: { nodes: { a: { model: "laptop/o/big" } } },
    lado: { nodes: { a: { model: "laptop/o/big" }, b: { model: "laptop/o/big" } } },
  };
  const { r, calls, trace } = await run(`model banca = stack("banca");\ntext main() { bool ok = ?banca("está certo?"); return "\${ok}"; }`, () => "yes", { config: { stacks } });
  expect(r).toMatchObject({ ok: true, value: "true" });
  // one message: the system line on top, the values, the question and the format
  expect(calls[0]!.request.messages.find((m) => m.role === "user")!.content).toBe(`${SYSTEM}\n\n<question>está certo?</question>\n<format>one word: yes or no</format>`);
  expect(trace.find((e) => e.type === "decide")).toMatchObject({ model: "stack banca", value: true, runbook: "t", line: 2 });
  expect(trace.some((e) => e.type === "stack" && e.runbook === "t")).toBe(true);
  expect(() => markerStack({ ...base, stacks }, "lado")).toThrow("stack lado gives 2 answers to compare (a, b): a marker takes a stack with one answer, a join or a judge at the end");
  const task = await run(`model banca = stack("banca");\ntext main() { return !banca("faça"); }`, () => "x", { config: { stacks } });
  expect(task.r.error?.message).toBe('a task goes to one model, and banca is a stack: a stack answers questions, ?("…")');
});

test("a struct holds what its declaration says: from json(), with C's zero, its fields assigned and compared", async () => {
  const { r } = await run(
    `struct D { text t; int n; };
text main() {
    D a = json("{\\"t\\": \\"x\\", \\"n\\": 2.7, \\"extra\\": 1}");
    D z;
    z.t = "x";
    z.n = 2.9;
    return "\${a.n} \${z.n} \${a == z} \${json("[1]")}";
}`,
    () => "",
  );
  expect(r).toMatchObject({ ok: true, value: "2 2 true 1" });
  const missing = await run(`struct D { text t; int n; };\ntext main() { D a = json("{\\"t\\": \\"x\\"}"); return a.t; }`, () => "");
  expect(missing.r.error?.message).toBe("this D has no n");
});

test("grep() looks for the text as written, not a pattern: a term a model gave, with parentheses, is found", async () => {
  const { r } = await run(`list<text> main() { write("a.ts", "run(bash())\\nnada\\n"); return grep("bash()", "."); }`, () => "", { mode: "acceptEdits" });
  expect(r).toMatchObject({ ok: true, value: [expect.stringMatching(/a\.ts:1:run\(bash\(\)\)$/)] });
});

const acharCodigo = `// achar-codigo.runbook
model pequeno = "laptop/o/small";
text main(text sobre) {
    env.model = "laptop/o/small";
    env.mode = "plan";
    list<text> termos = ?("os nomes citados em $sobre");
    return join(termos, "+");
}
int dobro(int n) { return n * 2; }`;

test("#include \"x.runbook\": its main is a function named after the file, with its own env for itself; its other functions come too", async () => {
  const source = `#include "achar-codigo.runbook"
text main() {
    text a = achar_codigo("o kli run e o --dry");
    bool depois = ?("ok?");
    return "\${a} \${dobro(21)} \${env.model} \${env.mode} \${depois}";
}`;
  const config: Partial<Config> = { locations: { laptop: { type: "machine", providers: { o: { type: "server", port: 1, model: "big" } } } } };
  const { r, calls, events, trace } = await run(source, (model, last) => (last.includes("nomes citados") ? `["kli run", "--dry"] (${model})`.replace(/ \(.*/, "") : "yes"), {
    runbooks: { "achar-codigo.runbook": acharCodigo },
    mode: "acceptEdits",
    config,
  });
  // the included one asked its own model, and its env.model and env.mode stayed with it
  expect(r).toMatchObject({ ok: true, value: "kli run+--dry 42 laptop/o/big acceptEdits true" });
  expect(calls.map((c) => c.model)).toEqual(["small", "big"]);
  expect(events.filter((e) => e.type === "call" || e.runbook).map((e) => [e.type, e.runbook ?? null, e.line])).toEqual([
    ["call", null, 3],
    ["decide", "achar-codigo", 6],
    ["call", null, 3],
  ]);
  // its decisions go to the trace with its name and its own lines; the call's line gets a measure of its own
  expect(trace.find((e) => e.type === "decide")).toMatchObject({ runbook: "achar-codigo", line: 6, token: "json list<text>" });
  const end = trace.find((e) => e.type === "runbook" && e.phase === "end");
  expect(end?.type === "runbook" && end.lines?.map((l) => [l.runbook, l.line, l.kind, l.runs])).toEqual([
    ["achar-codigo", 6, "list<text>", 1],
    ["t", 3, "runbook", 1],
    ["t", 4, "bool", 1],
  ]);
  // the call's line has the inferences it made, added up, and no answers: the lens read "0 inferences 1"
  const call = end?.type === "runbook" ? end.lines?.find((l) => l.kind === "runbook") : undefined;
  expect(call).toMatchObject({ inferences: 1, answers: {} });
  expect(lensText({ ...call!, ms: 1200 })).toBe("1× · 1.2s each · 1 inference");
});

test("a problem inside an included runbook stops at its line there, in its file", async () => {
  const { r } = await run(`#include "quebra.runbook"\ntext main() { return quebra(); }`, () => "", { runbooks: { "quebra.runbook": "text main() {\n    int x = 1 / 0;\n    return \"\";\n}" } });
  expect(r.error).toMatchObject({ message: "division by zero", at: { line: 2 }, where: { file: "quebra.runbook" } });
});

test("run(path, args): a runbook decided as it runs, read with the folder's permission and checked first; runbooks() lists them", async () => {
  const files = {
    "runbooks/saudar.runbook": 'text main(text quem = "x") { return "olá, $quem"; }',
    "runbooks/quebrado.runbook": "text main() { return nada; }",
    "ops/a.runbook": "text main() { return \"a\"; }",
    "ops/b.runbook": "text main() { return \"b\"; }",
    "ops/notas.txt": "",
  };
  const source = `text main() {
    text um = run("runbooks/saudar.runbook", "Ana");
    list<text> todos = runbooks();
    list<text> ops = runbooks("ops/*");
    text escolhido = ?("qual resolve o pedido?") from ops;
    return "\${um} | \${join(todos, ",")} | \${join(ops, ",")} | \${run(escolhido)}";
}`;
  const { r, calls } = await run(source, () => "acho que ops/b.runbook", { files });
  expect(r).toMatchObject({ ok: true, value: "olá, Ana | runbooks/quebrado.runbook,runbooks/saudar.runbook | ops/a.runbook,ops/b.runbook | b" });
  // the options, one per line as written, in an order drawn from the run's seed
  const asked = calls[0]!.request.messages.at(-1)!.content;
  expect(asked).toMatch(/<format>one of these, exactly as written, and nothing else:\nops\/[ab]\.runbook\nops\/[ab]\.runbook<\/format>$/);
  const broken = await run('text main() { return run("runbooks/quebrado.runbook"); }', () => "", { files });
  expect(broken.r.error?.message).toBe("runbooks/quebrado.runbook:1: nada is not declared");
});

test("from list: the item itself is the value (a struct too); an answer that names one option is read, one that names none is not", async () => {
  const source = `struct P { text nome; int n; };
text main() {
    list<P> ps = json("[{\\"nome\\": \\"alfa\\", \\"n\\": 1}, {\\"nome\\": \\"beta\\", \\"n\\": 2}]");
    list<text> nomes = ["alfa", "beta"];
    text n = ?("qual?") from nomes;
    text m = ?("e agora?") from nomes ?? "nenhum";
    return n + " " + m;
}`;
  const { r } = await run(source, (_, last, request) => (request.messages.some((m) => m.content.includes("agora")) ? "gama" : "**beta**"));
  expect(r).toMatchObject({ ok: true, value: "beta nenhum" });
  const struct = await run(`struct P { text nome; int n; };\nint main() { list<P> ps = json("[{\\"nome\\": \\"a\\", \\"n\\": 1}, {\\"nome\\": \\"b\\", \\"n\\": 2}]"); P p = ?("qual?") from ps; return p.n; }`, (_, last) => last.split("\n").find((l) => l.includes('"b"'))!);
  expect(struct.r).toMatchObject({ ok: true, value: 2 });
});

test("the measures of each line: how many times it ran, the time and tokens, and the answers it gave", async () => {
  const { r } = await run(hello, polyglot, { args: { quem: "Ana" }, mode: "acceptEdits" });
  expect(r.lines.map(({ runbook, line, kind, runs, answers, inputTokens, retried }) => ({ runbook, line, kind, runs, answers, inputTokens, retried }))).toEqual([
    { runbook: "t", line: 14, kind: "bool", runs: 4, answers: { yes: 3, no: 1 }, inputTokens: 40, retried: 0 },
    { runbook: "t", line: 15, kind: "text", runs: 3, answers: { text: 3 }, inputTokens: 30, retried: 0 },
  ]);
});

test("listRunbooks: runbooks/ in the folder, then ~/.kli/runbooks; the folder's hides the one of the same name", () => {
  const root = mkdtempSync(join(dir, "root-"));
  const home = mkdtempSync(join(dir, "home-"));
  mkdirSync(join(root, "runbooks"));
  writeFileSync(join(root, "runbooks", "a.runbook"), "");
  writeFileSync(join(root, "runbooks", "leia.md"), "");
  writeFileSync(join(home, "a.runbook"), "");
  writeFileSync(join(home, "b.runbook"), "");
  expect(listRunbooks(root, home)).toEqual([
    { name: "a", path: join(root, "runbooks", "a.runbook") },
    { name: "b", path: join(home, "b.runbook") },
  ]);
});

test("listRunbooks takes .rb too, named without it; in one folder, x.runbook wins over x.rb", () => {
  const root = mkdtempSync(join(dir, "root-"));
  const home = mkdtempSync(join(dir, "home-"));
  mkdirSync(join(root, "runbooks"));
  for (const f of ["c.rb", "d.rb", "d.runbook"]) writeFileSync(join(root, "runbooks", f), "");
  writeFileSync(join(home, "e.rb"), "");
  expect(listRunbooks(root, home)).toEqual([
    { name: "c", path: join(root, "runbooks", "c.rb") },
    { name: "d", path: join(root, "runbooks", "d.runbook") },
    { name: "e", path: join(home, "e.rb") },
  ]);
});

test("a .rb runs as a .runbook does: its name has no extension, in the trace, the measures and the draws", async () => {
  const source = '#include "parte.rb"\ntext main() {\n    bool ok = ?("ok?");\n    return "${parte()} ${round(random() * 1000)} ${ok}";\n}';
  const o = { runbooks: { "parte.rb": 'text main() { return "p"; }' }, seed: "a".repeat(64) };
  const rb = await run(source, () => "yes", { ...o, file: "ops/ola.rb" });
  const same = await run(source, () => "yes", { ...o, file: "ops/ola.runbook" });
  expect(rb.runner.name).toBe("ola");
  expect(rb.r.ok).toBe(true);
  // the same name draws the same numbers: the seed's message has the runbook's name, not its file's
  expect(rb.r.value).toBe(same.r.value);
  expect(String(rb.r.value)).toMatch(/^p \d+ true$/);
  expect(rb.r.lines.map((l) => [l.line, l.runbook])).toEqual([[3, "ola"], [4, "ola"]]);
  expect(rb.trace.filter((e) => e.type === "runbook").map((e) => e.type === "runbook" && e.name)).toEqual(["ola", "ola"]);
});

test("env.mode holds for the run only: the workspace's mode is the person's again when it ends", async () => {
  const config: Config = { ...base };
  const router = new Router(config, (name, cfg): Provider => ({ name, model: cfg.model, chat: async () => ({ text: "" }) }));
  const checked = checkRunbook(parseRunbook('text main() { env.mode = "plan"; return env.mode; }', "t.runbook"));
  const workspace = new Workspace(mkdtempSync(join(dir, "mode-")));
  workspace.mode = "acceptEdits";
  const runner = new RunbookRunner(checked, { router, trace: new Trace(join(dir, "sessions"), { user: "test", surface: "run" }), workspace, config });
  expect((await runner.run(new Map())).value).toBe("plan");
  expect(workspace.mode).toBe("acceptEdits");
});

test("slice 4: a text alone runs as the marker it stands for, with the same requests and the same trace", async () => {
  const free = `text main(text doc = "a.md") {
    if ("$doc tem algum link quebrado?")
        "corrija os links de $doc";
    return "ok";
}`;
  const marked = free.replace('if ("$doc tem algum link quebrado?")', 'if (?("$doc tem algum link quebrado?"))').replace('"corrija os links de $doc";', '!("corrija os links de $doc");');
  const answer: Answerer = (_, __, request) => (request.tools ? "Corrigi." : "yes");
  const a = await run(free, answer);
  const b = await run(marked, answer);
  expect(a.r).toMatchObject({ ok: true, value: "ok", inferences: 2 });
  // the same messages, but for the folder each run had
  const sent = (x: typeof a) => x.calls.map((c) => c.request.messages.map((m) => ({ ...m, content: m.content.split(x.folder).join("<folder>") })));
  expect(sent(a)).toEqual(sent(b));
  expect(a.calls[0]!.request.messages.at(-1)!.content).toContain('<var name="doc">a.md</var>');
  const shown = (t: typeof a.trace) => t.filter((e) => e.type === "decide" || e.type === "task").map((e) => [e.type, e.line, e.model]);
  expect(shown(a.trace)).toEqual(shown(b.trace));
  expect(shown(a.trace)).toEqual([["decide", 2, "laptop/o/big"], ["task", 3, "laptop/o/big"]]);
});

/** A project that says its own check in .kli/write.json: what check() runs. */
const declared = (check: string, more: object = {}) => ({ ".kli/write.json": JSON.stringify({ check, ...more }) });

test("check() runs the project's own check where kli runs, without asking, and gives code and out; the trace has it as bash()'s", async () => {
  // no one to ask, as in kli run: the project's check runs all the same, as a node that writes has it run
  const { r, trace, folder } = await run(`text main() { x = check(); return "\${x.code}|\${x.out}"; }`, () => "", { files: declared("echo ran in $(basename $(pwd)); echo second >&2; exit 3") });
  expect(r.value).toBe(`3|ran in ${folder.split("/").pop()}\nsecond`);
  const tool = trace.find((e) => e.type === "tool")!;
  expect(tool).toMatchObject({ name: "Check", detail: "Check(echo ran in $(basename $(pwd)); echo second >&2; exit 3)", ok: true, summary: "exit 3 · 2 lines", line: 1 });
  expect(typeof tool.ms).toBe("number");
});

test("check() stops the runbook, saying why, when the project has no check; plan mode does not run it", async () => {
  const none = await run(`text main() { x = check(); return x.out; }`, () => "");
  expect(none.r.error!.message).toBe('check(): Kli finds no tests here: no .kli/write.json, and no package.json, go.mod, Cargo.toml, .NET project or Python tests; say it in .kli/write.json: {"check": "…"}');
  const untested = await run(`text main() { x = check(); return x.out; }`, () => "", { files: { "package.json": '{"scripts":{"build":"tsc"}}', "bun.lock": "" } });
  expect(untested.r.error!.message).toBe('check(): bun.lock shows no tests (no test script, no test files); say it in .kli/write.json: {"check": "…"}');
  const plan = await run(`text main() { env.mode = "plan"; x = check(); return x.out; }`, () => "", { files: declared("echo ran") });
  expect(plan.r.error!.message).toBe("check() runs the project's tests, and plan mode only runs commands that read");
  // what --dry says: the command, or why there is none
  expect(await projectCheck(plan.folder)).toMatchObject({ root: realpathSync(plan.folder), command: "echo ran", source: ".kli/write.json" });
  expect(await projectCheck(none.folder)).toMatchObject({ why: expect.stringMatching(/^Kli finds no tests here/) });
});

/** Whether this system has the box a fence needs (sandbox-exec on macOS, bwrap on Linux). */
const fenced = Fence.for(["/x"]) instanceof Fence;
/** The probe goes next to this test: in a clone inside a temporary folder, the fence lets it be written. */
const underTemp = [tmpdir(), "/tmp", "/var/tmp"].some((t) => existsSync(t) && realpathSync(import.meta.dir).startsWith(realpathSync(t) + "/"));

test.skipIf(!fenced || underTemp)("check() runs in the fence a node that writes has in the folder: it writes there, not outside, unless the project turns it off", async () => {
  // a place outside the folder, the temporary folders and the caches: next to this test
  const outside = join(import.meta.dir, `.check-probe-${process.pid}`);
  const source = `text main() { x = check(); return "\${x.code}|\${x.out}"; }`;
  try {
    const inFence = await run(source, () => "", { files: declared(`touch ${outside} && touch inside.txt`) });
    expect(inFence.r.value).toMatch(/^1\|.*(Operation not permitted|Read-only file system)/);
    expect(existsSync(outside)).toBe(false);
    const off = await run(source, () => "", { files: declared(`touch ${outside} && touch inside.txt`, { fence: false }) });
    expect(off.r.value).toBe("0|");
    expect(existsSync(outside)).toBe(true);
    expect(existsSync(join(off.folder, "inside.txt"))).toBe(true);
  } finally {
    rmSync(outside, { force: true });
  }
});

test("slice 5: random, pick and shuffle draw from the run's seed; the same seed draws the same, another seed others", async () => {
  const source = `text main() {
    num r = random();
    int dado = random() * 6 + 1;
    text cor = pick(["azul", "verde", "vermelho", "amarelo"]);
    list<int> ordem = shuffle([1, 2, 3, 4, 5, 6, 7, 8]);
    return "\${r}|\${dado}|\${cor}|\${join(ordem, ",")}";
}`;
  const seed = seedOf("9f2c")!;
  const a = await run(source, () => "", { seed });
  const b = await run(source, () => "", { seed });
  const other = await run(source, () => "", { seed: seedOf("1")! });
  const fresh = await run(source, () => "");
  expect(a.r).toMatchObject({ ok: true, seed, draws: 4, inferences: 0 });
  expect(b.r.value).toBe(a.r.value);
  expect(other.r.value).not.toBe(a.r.value);
  expect(fresh.r.seed).not.toBe(seed);
  expect(fresh.r.draws).toBe(4);
  const [r, dado, cor, ordem] = (a.r.value as string).split("|");
  expect(Number(r) >= 0 && Number(r) < 1).toBe(true);
  expect(["1", "2", "3", "4", "5", "6"]).toContain(dado!);
  expect(["azul", "verde", "vermelho", "amarelo"]).toContain(cor!);
  expect(ordem!.split(",").sort()).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
  // the trace: the seed came with --seed; the end says which seed the draws came from, and how many
  const start = (x: typeof a) => x.trace.find((e) => e.type === "runbook" && e.phase === "start");
  expect(start(a)).toMatchObject({ seed, given: true });
  expect(a.trace.at(-1)).toMatchObject({ type: "runbook", phase: "end", seed, draws: 4 });
  expect(start(fresh)).not.toHaveProperty("given");
});

test("slice 5: a draw does not move when a model answers otherwise elsewhere: it depends on its place and how many times it drew", async () => {
  const source = `text main() {
    if (?("sorteia antes?")) print(pick(["a", "b", "c"]));
    for (i = 0; i < 3; i++) print(pick(["x", "y", "z", "w"]));
    return pick(["um", "dois", "três", "quatro", "cinco"]);
}`;
  const seed = seedOf("abc")!;
  const yes = await run(source, () => "yes", { seed });
  const no = await run(source, () => "no", { seed });
  const prints = (x: typeof yes) => x.events.flatMap((e) => (e.type === "print" ? [e.text] : []));
  expect([yes.r.draws, no.r.draws]).toEqual([5, 4]);
  expect(prints(yes).slice(1)).toEqual(prints(no));
  expect(yes.r.value).toBe(no.r.value);
});

test("slice 5: env.seed sets the run's seed before the first draw; after one, it stops; with --seed, the given one stays", async () => {
  const source = `text main() {
    text antes = env.seed;
    env.seed = "9F2C";
    return antes + " " + env.seed + " " + pick(["a", "b", "c", "d", "e", "f"]);
}`;
  const seed = seedOf("9f2c")!;
  const set = await run(source, () => "");
  const [antes, depois, item] = (set.r.value as string).split(" ");
  expect(antes).toMatch(/^[0-9a-f]{64}$/);
  expect(antes).not.toBe(seed);
  expect(depois).toBe(seed);
  expect(set.r).toMatchObject({ ok: true, seed, draws: 1 });
  expect(set.trace.find((e) => e.type === "seed")).toMatchObject({ seed, runbook: "t", line: 3 });
  expect(set.trace.find((e) => e.type === "runbook" && e.phase === "start")).toMatchObject({ seed: antes });
  expect(set.trace.at(-1)).toMatchObject({ type: "runbook", phase: "end", seed, draws: 1 });
  // the same seed by kli run --seed: env.seed is left aside, and the draw is the same
  const again = await run(source, () => "", { seed });
  expect(again.r.value).toBe(`${seed} ${seed} ${item}`);
  // another seed by --seed: it stays, and the trace says env.seed's was left aside
  const other = seedOf("1")!;
  const kept = await run(source, () => "", { seed: other });
  expect(kept.r.seed).toBe(other);
  expect((kept.r.value as string).split(" ").slice(0, 2)).toEqual([other, other]);
  expect(kept.trace.find((e) => e.type === "seed")).toMatchObject({ seed, ignored: true });
  // after a draw, the seed is no longer the run's to change; a value that is not a seed stops at its line too
  const late = await run('int main() {\n    num x = random();\n    env.seed = "1";\n    return 1;\n}', () => "");
  expect(late.r.error?.message).toBe("env.seed goes before the seed's first use (a draw: random, pick, shuffle, a from list's order; a question asked with a temperature above 0): this run already used it once");
  expect(late.r.error?.at?.line).toBe(3);
  const bad = await run('int main() {\n    text s = "zz";\n    env.seed = s;\n    return 1;\n}', () => "");
  expect(bad.r.error?.message).toBe('env.seed is a text of hex digits, up to 64 (a run\'s seed, as kli sessions and the end of kli run show it): env.seed = "9f2c";');
});

test("slice 5: a from list's order is a draw: the same seed, the same order; another seed, another", async () => {
  const source = 'text main() {\n    list<text> l = ["a", "b", "c", "d", "e", "f"];\n    return ?("qual?") from l;\n}';
  const listed = (last: string) => /nothing else:\n([^<]*)<\/format>/.exec(last)![1]!.replaceAll("\n", "");
  const first = (_: string, last: string) => listed(last).slice(0, 1);
  const options = (x: Awaited<ReturnType<typeof run>>) => listed(x.calls[0]!.request.messages.at(-1)!.content);
  const a = await run(source, first, { seed: seedOf("9f2c")! });
  const b = await run(source, first, { seed: seedOf("9f2c")! });
  const c = await run(source, first, { seed: seedOf("1")! });
  expect(a.r).toMatchObject({ ok: true, draws: 1 });
  expect(options(a).split("").sort().join("")).toBe("abcdef");
  expect(options(b)).toBe(options(a));
  expect(options(c)).not.toBe(options(a));
  expect(b.r.value).toBe(a.r.value);
});

test("slice 5: the runbooks a run calls draw from its seed, at their own places; pick of nothing and shuffle of no list stop", async () => {
  const runbooks = { "lib.runbook": 'text main() { return pick(["p", "q", "r", "s", "t"]); }' };
  const source = '#include "lib.runbook"\ntext main() { return lib() + lib() + pick(["p", "q", "r", "s", "t"]); }';
  const a = await run(source, () => "", { runbooks, seed: seedOf("5")! });
  const b = await run(source, () => "", { runbooks, seed: seedOf("5")! });
  expect(a.r).toMatchObject({ ok: true, draws: 3 });
  expect(b.r.value).toBe(a.r.value);
  const empty = await run('text main() {\n    list<text> l = json("[]");\n    return pick(l);\n}', () => "");
  expect(empty.r.error?.message).toBe("pick() takes a list with something in it, and this is an empty list");
  const none = await run('text main() {\n    return join(shuffle(json("3")), ",");\n}', () => "");
  expect(none.r.error?.message).toBe("shuffle() takes a list, and this is int");
});

test("slice 5, part 2: with a temperature above 0, each request of a question goes with a seed from the run's; at 0, none", async () => {
  const source = `text main() {
    text a = ?("escreva um nome");
    env.temperature = 0.8;
    text b = "";
    for (i = 0; i < 2; i++) b += ?("escreva outro nome");
    int n = ?("quantos?") ?? 0;
    return a + b;
}`;
  // the number is out of format the first time: asked again, with a seed of its own
  let numbers = 0;
  const answer: Answerer = (_, last) => (last.includes("<format>") && last.includes("number") ? (numbers++ % 2 ? "3" : "três") : "Rex");
  const seed = seedOf("9f2c")!;
  const a = await run(source, answer, { seed });
  const seeds = (x: typeof a) => x.calls.map((c) => c.request.seed);
  expect(seeds(a)[0]).toBeUndefined();
  const sent = seeds(a).slice(1) as number[];
  expect(sent).toHaveLength(4);
  for (const s of sent) expect(Number.isInteger(s) && s >= 0 && s < 2 ** 31).toBe(true);
  expect(new Set(sent).size).toBe(4);
  expect(a.r).toMatchObject({ ok: true, seeded: 4, draws: 0, seed });
  // the trace: each answer with its seed, each question with the seeds of its answers, the end with how many
  expect(a.trace.flatMap((e) => (e.type === "response" ? [e.seed] : []))).toEqual([undefined, ...sent]);
  expect(a.trace.flatMap((e) => (e.type === "decide" ? [e.seeds] : []))).toEqual([undefined, [sent[0]!], [sent[1]!], [sent[2]!, sent[3]!]]);
  expect(a.trace.at(-1)).toMatchObject({ type: "runbook", phase: "end", seed, seeded: 4 });
  expect(a.trace.at(-1)).not.toHaveProperty("draws");
  // the same seed, the same seeds; another, others
  numbers = 0;
  const b = await run(source, answer, { seed });
  numbers = 0;
  const c = await run(source, answer, { seed: seedOf("1")! });
  expect(seeds(b)).toEqual(seeds(a));
  expect(seeds(c).slice(1)).not.toEqual(sent);
  // a provider that takes no seed: the request had one, the answer did not go with it
  const none = await run('text main() {\n    env.model = "laptop/o/noseed";\n    env.temperature = 1;\n    return ?("escreva");\n}', () => "x", { config: { locations: { laptop: { type: "machine", providers: { o: { type: "server", port: 1, model: "noseed" } } } }, model: "laptop/o/noseed" } });
  expect(none.calls[0]!.request.seed).toBeNumber();
  expect(none.r).toMatchObject({ ok: true, seeded: 0 });
  // a seeded question used the seed: env.seed after it stops
  const late = await run('text main() {\n    env.temperature = 0.5;\n    text x = ?("escreva");\n    env.seed = "1";\n    return x;\n}', () => "y");
  expect(late.r.error?.message).toBe("env.seed goes before the seed's first use (a draw: random, pick, shuffle, a from list's order; a question asked with a temperature above 0): this run already used it once");
});

/** A token of an answer with its alternatives, as a server gives them: probabilities, not logs. */
const tok = (token: string, p: number, top: [string, number][] = []) => ({ token, logprob: Math.log(p), top: top.map(([t, q]) => ({ token: t, logprob: Math.log(q) })) });

test("slice 5, part 3: p(), entropy() and minentropy() of a variable read the distribution behind its answer, from the logprobs of its first word", async () => {
  const source = `num f(bool x) {
    return p(x);
}
text main() {
    bool limpo = ?("o código trata erro de rede?");
    text arquivo = ?("qual arquivo trata a rede?") from ["net.ts", "db.ts"];
    text resumo = ?("resuma");
    bool copia = limpo;
    return "\${p(limpo)} \${entropy(limpo)} \${minentropy(limpo)} \${p(arquivo)} \${p(copia)} \${f(limpo)}";
}`;
  const answer: Answerer = (_, last, request) =>
    !request.logprobs ? "um resumo"
    : last.includes("yes or no") ? { text: "yes", logprobs: [tok("yes", 0.75, [["yes", 0.75], ["No", 0.25]])] }
    : { text: "net.ts", logprobs: [tok("net", 0.9, [["net", 0.9], ["db", 0.1]]), tok(".ts", 1)] };
  const { r, calls, trace, events } = await run(source, answer);
  expect(r.ok).toBe(true);
  const [p, h, min, pFile, pCopy, pParam] = (r.value as string).split(" ").map(Number);
  expect(p).toBeCloseTo(0.75, 10);
  expect(h).toBeCloseTo(0.8112781, 6);
  expect(min).toBeCloseTo(0.4150375, 6);
  expect(pFile).toBeCloseTo(0.9, 10);
  // the distribution goes with the value: into another variable, into a function's parameter
  expect([pCopy, pParam]).toEqual([p!, p!]);
  // only yes or no and the options ask for logprobs; a text does not
  expect(calls.map((c) => c.request.logprobs)).toEqual([20, 20, undefined]);
  const decide = trace.filter((e) => e.type === "decide");
  expect(decide[0]).toMatchObject({ value: true, p: 0.75, spread: { yes: 0.75, no: 0.25 }, mass: 1 });
  expect(decide[1]).toMatchObject({ value: "net.ts", p: 0.9, spread: { "net.ts": 0.9, "db.ts": 0.1 } });
  // a text asks for none, and the trace says nothing of it
  expect(decide[2]).not.toHaveProperty("unread");
  expect(events.flatMap((e) => (e.type === "decide" ? [e.p] : []))).toEqual([0.75, 0.9, undefined]);
  // a runbook that reads no distribution asks for no logprobs; a switch's answer goes into no variable, and asks none
  const plain = await run('text main() {\n    bool x = ?("sim?");\n    return "$x";\n}', answer);
  expect(plain.calls[0]!.request.logprobs).toBeUndefined();
  const choose = await run('text main() {\n    bool x = ?("sim?");\n    switch (?("qual?")) {\n        case "a": print("a");\n    }\n    return "${p(x)}";\n}', (_, last) => (last.includes("one of") ? "a" : { text: "yes", logprobs: [tok("yes", 1)] }));
  expect(choose.calls.map((c) => c.request.logprobs)).toEqual([20, undefined]);
  expect(choose.r).toMatchObject({ ok: true, value: "1" });
});

test("p() of an answer without its distribution stops and says why, and how to measure it by samples", async () => {
  const stop = async (source: string, answer: Answerer = () => "yes") => (await run(source, answer)).r.error?.message;
  // a model that gives no logprobs (an API without them, a CLI)
  expect(await stop('text main() {\n    bool x = ?("sim?");\n    return "${p(x)}";\n}')).toBe(
    'p(x): laptop/o/big gave no logprobs (the OpenAI-compatible servers give them: llama.cpp, vLLM, Ollama). Sample the question to measure it: list<bool> r = sample(?("…"), 20); p(r)',
  );
  expect(await stop('text main() {\n    bool x = true;\n    return "${entropy(x)}";\n}')).toBe(
    'entropy(x): x did not get its value from a question. Sample the question to measure it: list<bool> r = sample(?("…"), 20); entropy(r)',
  );
  // the ?? value is not the model's answer; with think, the answer comes after the reasoning (no logprobs asked)
  expect(await stop('text main() {\n    bool x = ?("sim?") ?? false;\n    return "${p(x)}";\n}', () => "talvez")).toStartWith("p(x): the answer was the ?? value, not the model's.");
  const cot = await run('text main() {\n    bool x = ?("sim?") think;\n    return "${p(x)}";\n}', () => "Thinking.\nANSWER: yes");
  expect(cot.calls[0]!.request.logprobs).toBeUndefined();
  expect(cot.r.error?.message).toStartWith("p(x): it was asked with think, and the answer came after the reasoning, not in the first word.");
  // a first word that is not the answer
  expect(await stop('text main() {\n    bool x = ?("sim?");\n    return "${p(x)}";\n}', () => ({ text: "Hmm.\nyes", logprobs: [tok("Hmm", 0.9, [["Hmm", 0.9]])] }))).toStartWith('p(x): its first word, "Hmm", is not one of the answers.');
  // a text has none in its first word
  expect(await stop('text main() {\n    text t = ?("resuma");\n    return "${p(t)}";\n}')).toStartWith("p(t): its question gives a text, and only yes or no and a from list's option have their distribution in the first word.");
  // a new value, without a question: the distribution was the old one's
  expect(await stop('text main() {\n    bool x = ?("sim?");\n    x = false;\n    return "${p(x)}";\n}', () => ({ text: "yes", logprobs: [tok("yes", 1)] }))).toStartWith("p(x): x did not get its value from a question.");
});

test("sample() asks the same question n times, one after the other, each with its seed, at 1 when the runbook sets no temperature; p() of the list is how often the likeliest answer came", async () => {
  const source = `text main() {
    list<bool> r = sample(?("é trabalho da stack?"), 4);
    env.temperature = 0.5;
    list<text> nomes = sample(?("escreva um nome"), 2);
    return "\${len(r)} \${p(r)} \${entropy(r)} \${minentropy(r)} \${len(nomes)}";
}`;
  let n = 0;
  const answer: Answerer = (_, last) => (last.includes("yes or no") ? (++n === 3 ? "no" : "yes") : "Rex");
  const seed = seedOf("9f2c")!;
  const a = await run(source, answer, { seed });
  expect(a.r.ok).toBe(true);
  const [count, p, h, min, names] = (a.r.value as string).split(" ").map(Number);
  expect([count, p, names]).toEqual([4, 0.75, 2]);
  expect(h).toBeCloseTo(0.8112781, 6);
  expect(min).toBeCloseTo(0.4150375, 6);
  // the model's own distribution: temperature 1, or the runbook's; a seed each; no logprobs (p() of a list counts)
  expect(a.calls.map((c) => [c.request.temperature, c.request.maxTokens, c.request.logprobs])).toEqual([
    [1, 32, undefined], [1, 32, undefined], [1, 32, undefined], [1, 32, undefined], [0.5, undefined, undefined], [0.5, undefined, undefined],
  ]);
  const seeds = a.calls.map((c) => c.request.seed);
  expect(new Set(seeds).size).toBe(6);
  expect(a.r).toMatchObject({ inferences: 6, seeded: 6 });
  const decide = a.trace.filter((e) => e.type === "decide");
  expect(decide.map((e) => e.type === "decide" && [e.sample, e.temperature])).toEqual([
    [[1, 4], 1], [[2, 4], 1], [[3, 4], 1], [[4, 4], 1], [[1, 2], 0.5], [[2, 2], 0.5],
  ]);
  expect(a.events.flatMap((e) => (e.type === "decide" ? [e.sample] : []))).toEqual([[1, 4], [2, 4], [3, 4], [4, 4], [1, 2], [2, 2]]);
  expect(a.r.lines[0]).toMatchObject({ line: 2, runs: 4, answers: { yes: 3, no: 1 } });
  // the same seed asks with the same seeds
  n = 0;
  const b = await run(source, answer, { seed });
  expect(b.calls.map((c) => c.request.seed)).toEqual(seeds);
  // how many times comes from a value too: 0 is no sample
  const zero = await run('text main() {\n    int n = 0;\n    list<bool> r = sample(?("sim?"), n);\n    return "";\n}', answer);
  expect(zero.r.error?.message).toBe("sample() asks a question 1 or more times, and this is 0");
  const empty = await run('text main() {\n    list<bool> r = [];\n    return "${p(r)}";\n}', answer);
  expect(empty.r.error?.message).toBe("p() of an empty list: there is no answer to count");
});

test("slice 5, part 4: env.seed = pulse(\"nist\") takes the seed from NIST's pulse, checked and whole in the trace; from a time on, that minute's; --seed with it draws the same", async () => {
  const b = fakeBeacon();
  process.env.KLI_NIST_BEACON = b.url;
  try {
    const source = `text main() {\n    env.seed = pulse("nist", "2026-12-05 19:00 -03:00");\n    return pick(["a", "b", "c", "d", "e", "f"]) + pick(["a", "b", "c", "d", "e", "f"]);\n}`;
    const { r, trace, events } = await run(source, () => "");
    const output = (PULSES[0]!.pulse.outputValue as string).toLowerCase();
    expect(r).toMatchObject({ ok: true, seed: output.slice(0, 64), draws: 2 });
    expect(trace.find((e) => e.type === "pulse")).toMatchObject({ source: "nist", chain: 2, index: 2051206, time: "2026-12-05T22:00:00.000Z", output, status: 0, uri: PULSES[0]!.pulse.uri, runbook: "t", line: 2 });
    expect(trace.find((e) => e.type === "seed")).toMatchObject({ seed: output.slice(0, 64), line: 2 });
    expect(events.filter((e) => e.type === "tool")).toEqual([
      { type: "tool", line: 2, label: "Pulse(nist)", ok: true, summary: expect.stringMatching(/^pulse 2051206 of 2026-12-05 .* · checked · [0-9a-f]{16}…$/) },
    ]);
    // anyone with the pulse draws the same: its seed by --seed
    expect((await run(source, () => "", { seed: output.slice(0, 64) })).r.value).toBe(r.value);
    // with no time, the latest pulse; it is a text like any other
    expect((await run('text main() {\n    return pulse("nist");\n}', () => "")).r.value).toBe((PULSES[1]!.pulse.outputValue as string).slice(0, 64).toLowerCase());
  } finally {
    delete process.env.KLI_NIST_BEACON;
    b.stop();
  }
  // a pulse that does not check stops the runbook at its line, with why
  const bad = fakeBeacon({ edit: (p) => (p.outputValue = "00" + p.outputValue.slice(2)) });
  process.env.KLI_NIST_BEACON = bad.url;
  try {
    const { r } = await run('text main() {\n    text t = "2026-12-05 22:00";\n    env.seed = pulse("nist");\n    return pulse("nist", t);\n}', () => "");
    expect(r.error?.message).toBe("pulse(): NIST's pulse 2051207 (2026-12-05T22:01:00.000Z) does not check: its output is not the hash of what it says and its signature");
    expect(r.error?.at?.line).toBe(3);
    const late = await run('text main() {\n    text t = "2026-12-05 22:00";\n    return pulse("nist", t);\n}', () => "");
    expect(late.r.error?.message).toBe('pulse()\'s time is a date, a time and its zone, so that it is the same pulse anywhere: "2026-12-06 14:00 -03:00" or "2026-12-06 17:00 UTC", not "2026-12-05 22:00"');
  } finally {
    delete process.env.KLI_NIST_BEACON;
    bad.stop();
  }
});

test("slice 5, part 6: env.seed = pulse(\"lab\") takes the seed from a physical source of the config's, healthy, with its checks and tests in the trace; a sick one stops the runbook", async () => {
  const rf = fakeRfentropy();
  try {
    const source = `text main() {\n    env.seed = pulse("lab");\n    return pick(["a", "b", "c", "d", "e", "f"]) + pick(["a", "b", "c", "d", "e", "f"]);\n}`;
    const config = { entropy: { lab: { url: rf.url } } };
    const { r, trace, events } = await run(source, () => "", { config });
    expect(r).toMatchObject({ ok: true, seed: SEED, draws: 2 });
    const pulse = trace.find((e) => e.type === "pulse");
    expect(pulse).toMatchObject({ source: "lab", url: rf.url, output: SEED, runbook: "t", line: 2, quality: { corr_lag1: { value: -0.00708, verdict: "WEAK" } } });
    expect(pulse && "health" in pulse && pulse.health.every((c) => c.ok)).toBe(true);
    expect(trace.find((e) => e.type === "seed")).toMatchObject({ seed: SEED, line: 2 });
    expect(events.filter((e) => e.type === "tool")).toEqual([{ type: "tool", line: 2, label: "Pulse(lab)", ok: true, summary: `healthy · 7 pass, 1 weak · ${SEED.slice(0, 16)}…` }]);
    // the same seed draws the same: --seed with it repeats the run
    expect((await run(source, () => "", { config, seed: SEED })).r.value).toBe(r.value);
    // a name the config has not, from a value: stops at its line
    const named = await run('text main() {\n    text s = "rf";\n    return pulse(s);\n}', () => "", { config });
    expect(named.r.error?.message).toBe('pulse() takes a source of entropy: "nist" (NIST\'s beacon), "system" (this machine\'s generator) or one of the config\'s "entropy" (lab), not "rf"');
    expect(named.r.error?.at?.line).toBe(3);
    // with a time (the check says it when the name is written; from a value, the run does)
    const timed = await run('text main() {\n    text s = "lab";\n    return pulse(s, "2026-12-06 14:00 -03:00");\n}', () => "", { config });
    expect(timed.r.error?.message).toBe('pulse("lab") takes no time: a physical source gives its bytes now, and only NIST\'s beacon has pulses of other times');
  } finally {
    rf.stop();
  }
  const sick = fakeRfentropy({ sick: true });
  try {
    const { r, trace } = await run('text main() {\n    env.seed = pulse("lab");\n    return "";\n}', () => "", { config: { entropy: { lab: { url: sick.url } } } });
    expect(r.error?.message).toBe(`pulse(): the source lab (${sick.url}) is not healthy, so it gives no seed: entropy: H=6.120 bias=0.5800`);
    expect(r.error?.at?.line).toBe(2);
    expect(trace.some((e) => e.type === "pulse")).toBe(false);
  } finally {
    sick.stop();
  }
});

test('pulse("lab") ?? pulse("nist"): a source that gives no seed leaves its place to the one after ??, said on screen and in the trace; pulse("system") is this machine\'s generator, which is always there', async () => {
  const sick = fakeRfentropy({ sick: true });
  const b = fakeBeacon();
  process.env.KLI_NIST_BEACON = b.url;
  const config = { entropy: { lab: { url: sick.url } } };
  const pulses = (trace: Awaited<ReturnType<typeof run>>["trace"]) => trace.flatMap((e) => (e.type !== "pulse" ? [] : "failed" in e ? [`${e.source} failed: ${e.failed}`] : [e.source]));
  const tools = (events: RunbookEvent[]) => events.flatMap((e) => (e.type === "tool" ? [`${e.ok ? "●" : "✕"} ${e.label} ⎿ ${e.summary}`] : []));
  const sickWhy = `the source lab (${sick.url}) is not healthy, so it gives no seed: entropy: H=6.120 bias=0.5800`;
  try {
    // the physical source is sick: NIST's latest pulse is the seed, and both are said
    const latest = (PULSES[1]!.pulse.outputValue as string).slice(0, 64).toLowerCase();
    const source = 'text main() {\n    env.seed = pulse("lab") ?? pulse("nist");\n    return pick(["a", "b", "c", "d", "e", "f"]) + pick(["a", "b", "c", "d", "e", "f"]);\n}';
    const a = await run(source, () => "", { config });
    expect(a.r).toMatchObject({ ok: true, seed: latest });
    expect(pulses(a.trace)).toEqual([`lab failed: ${sickWhy}`, "nist"]);
    expect(a.trace.find((e) => e.type === "pulse")).toMatchObject({ source: "lab", failed: sickWhy, runbook: "t", line: 2 });
    expect(tools(a.events)).toEqual([`✕ Pulse(lab) ⎿ ${sickWhy} · the ?? decides`, expect.stringMatching(/^● Pulse\(nist\) ⎿ pulse 2051207 of .* · checked · [0-9a-f]{16}…$/)]);
    // the seed it took draws the same with --seed
    expect((await run(source, () => "", { config, seed: latest })).r.value).toBe(a.r.value);
  } finally {
    delete process.env.KLI_NIST_BEACON;
    b.stop();
    sick.stop();
  }
  // a source the config does not name, then NIST not answering, then this machine's generator: a seed all the same
  process.env.KLI_NIST_BEACON = "http://127.0.0.1:9";
  try {
    const c = await run('text main() {\n    env.seed = pulse("rf") ?? pulse("nist") ?? pulse("system");\n    return pick(["a", "b", "c"]);\n}', () => "", { config });
    expect(c.r.ok).toBe(true);
    expect(c.r.seed).toMatch(/^[0-9a-f]{64}$/);
    const [rf, nist, system] = pulses(c.trace);
    expect(rf).toBe('rf failed: there is no source rf in the config\'s "entropy"');
    expect(nist).toStartWith("nist failed: NIST's beacon did not answer (http://127.0.0.1:9");
    expect(system).toBe("system");
    expect(c.trace.findLast((e) => e.type === "pulse")).toMatchObject({ source: "system", output: c.r.seed, line: 2 });
    expect(tools(c.events).at(-1)).toBe(`● Pulse(system) ⎿ from this machine's generator · ${c.r.seed!.slice(0, 16)}…`);
    // NIST not answering, with nothing after it: the runbook stops at its line, as without a ??
    const d = await run('text main() {\n    env.seed = pulse("rf") ?? pulse("nist");\n    return "";\n}', () => "", { config });
    expect(d.r.error?.message).toStartWith("pulse(): NIST's beacon did not answer (http://127.0.0.1:9");
    expect(d.r.error?.at?.line).toBe(2);
  } finally {
    delete process.env.KLI_NIST_BEACON;
  }
  // after ?? goes any seed: a text written, or one of a variable
  const e = await run('text main() {\n    env.seed = pulse("rf") ?? "9f2c";\n    return pick(["a", "b", "c"]);\n}', () => "", { config });
  expect(e.r).toMatchObject({ ok: true, seed: "9f2c".padStart(64, "0") });
  // a time for this machine's generator is the runbook's mistake, ?? or not
  const timed = await run('text main() {\n    text s = "system";\n    return pulse(s, "2026-12-06 14:00 -03:00") ?? pulse("nist");\n}', () => "", { config });
  expect(timed.r.error?.message).toBe('pulse("system") takes no time: this machine\'s generator gives its bytes now, and only NIST\'s beacon has pulses of other times');
});

test("slice 5, part 4: a run that follows a pre-registration starts with its file and its pulse in the trace, and env.seed is left aside", async () => {
  const b = fakeBeacon();
  let pulse: Pulse;
  try {
    pulse = await nistPulse(AT_2200, { beacon: b.url });
  } finally {
    b.stop();
  }
  const prereg = { file: "t.prereg.json", sha256: "ab".repeat(32) };
  const { r, trace } = await run('text main() {\n    env.seed = "1";\n    return pick(["a", "b", "c"]);\n}', () => "", { seed: pulseSeed(pulse), pulse, prereg });
  expect(r).toMatchObject({ ok: true, seed: pulseSeed(pulse) });
  const [start, first, second] = trace.filter((e) => e.type === "runbook" || e.type === "pulse" || e.type === "seed");
  expect(start).toMatchObject({ type: "runbook", phase: "start", seed: pulseSeed(pulse), given: true, prereg });
  expect(first).toMatchObject({ type: "pulse", index: 2051206, output: pulse.output, runbook: "t" });
  expect(second).toMatchObject({ type: "seed", ignored: true });
});

test("slice 5, part 5: chi2() is Pearson's χ² of a list's answers against equal shares of its categories; round() rounds", async () => {
  const source = `num main() {
    list<int> kli = [];
    for (i = 0; i < 600; i++) {
        int face = 1 + random() * 6;
        kli += [face];
    }
    list<int(1..6)> modelo = sample(?("Jogue um dado. Que face saiu?"), 12);
    print("\${round(chi2(kli, [1, 2, 3, 4, 5, 6]), 3)} \${chi2(modelo, [1, 2, 3, 4, 5, 6])} \${chi2([true, true, false, false])} \${round(2.71828, 2)} \${round(2.5)}");
    return entropy(kli);
}`;
  // a model asked for a die says 4, always
  const { r, events } = await run(source, () => "4", { seed: "1" });
  expect(r.ok).toBe(true);
  const [kli, modelo, coin, e, half] = (events.find((x) => x.type === "print") as { text: string }).text.split(" ").map(Number);
  // Kli's dice are even: far from 0.05; the model's 12 fours are χ² = 60 with 5 degrees, p ≈ 1.2·10⁻¹¹
  expect(kli).toBeGreaterThan(0.05);
  expect(modelo).toBeCloseTo(1.2e-11, 12);
  expect([coin, e, half]).toEqual([1, 2.72, 3]);
  // six faces, nearly even: nearly log2(6) bits
  expect(r.value as number).toBeGreaterThan(2.57);
  expect(r.value as number).toBeLessThanOrEqual(Math.log2(6));
  const stop = async (expr: string) => (await run(`num main() {\n    return ${expr};\n}`, () => "")).r.error?.message;
  expect(await stop("chi2([1, 7], [1, 2, 3])")).toBe("chi2(): the answer 7 is not one of the categories (1, 2, 3)");
  expect(await stop("chi2([4, 4])")).toBe("chi2() compares 2 or more categories, and the answers have only 4: give the ones the answers could be, chi2(r, [1, 2, 3, 4, 5, 6])");
  expect(await stop("chi2([])")).toBe("chi2() counts a list of answers, and this is an empty list");
  expect(await stop("round(1.5, -1)")).toBe("round()'s second argument is how many digits after the point, 0 to 15");
});

test("slice 5, part 5: orders n asks in n orders of the options, a Latin square's rows; the answer most orders gave is kept, and the trace says when the place decided", async () => {
  const source = `text main() {
    text cor = ?("Qual cor é a mais bonita?") from ["azul", "verde", "vermelho", "amarelo"] orders 4;
    text ceu = ?("Qual é a cor do céu?") from ["azul", "verde", "vermelho", "amarelo"] orders 4;
    switch (?("Bom ou ruim?") orders 2) {
        case "bom": print("bom"); break;
        case "ruim": print("ruim"); break;
    }
    return "$cor \${p(cor)} $ceu \${p(ceu)}";
}`;
  const optionsOf = (last: string) => /<format>one of these, exactly as written, and nothing else:\n([^<]*)<\/format>/.exec(last)?.[1]!.split("\n") ?? /<format>one word, one of: ([^<]*)<\/format>/.exec(last)![1]!.split(", ");
  // a model that answers the sky right, and otherwise takes the first option it sees
  const firstSeen: Answerer = (_, last) => (last.includes("céu") ? "azul" : optionsOf(last)[0]!);
  const { r, calls, trace, events } = await run(source, firstSeen, { seed: "2" });
  expect(r.ok).toBe(true);
  const [cor, pCor, ceu, pCeu] = (r.value as string).split(" ");
  expect(["azul", "verde", "vermelho", "amarelo"]).toContain(cor!);
  expect([pCor, ceu, pCeu]).toEqual(["0.25", "azul", "1"]);
  // each order is the first turned by one more place: each option once in each place
  const seen = calls.slice(0, 4).map((c) => optionsOf(c.request.messages.at(-1)!.content));
  for (const [j, o] of seen.entries()) expect(o).toEqual([...seen[0]!.slice(j), ...seen[0]!.slice(0, j)]);
  expect(calls.slice(8).map((c) => optionsOf(c.request.messages.at(-1)!.content))).toEqual([["bom", "ruim"], ["ruim", "bom"]]);
  // each order a decision of its own, with the place of its answer; then what they gave together
  const decide = trace.filter((e) => e.type === "decide");
  expect(decide.slice(0, 4).map((e) => e.type === "decide" && [e.order, e.position])).toEqual([[[1, 4], 1], [[2, 4], 1], [[3, 4], 1], [[4, 4], 1]]);
  const orders = trace.filter((e) => e.type === "orders");
  expect(orders[0]).toMatchObject({ line: 2, orders: 4, positions: [1, 1, 1, 1], value: cor, share: 0.25, tie: true });
  expect(orders[1]).toMatchObject({ line: 3, answers: ["azul", "azul", "azul", "azul"], value: "azul", share: 1 });
  expect(orders[1]).not.toHaveProperty("tie");
  expect([...(orders[1] as { positions: number[] }).positions].sort()).toEqual([1, 2, 3, 4]);
  expect(orders[2]).toMatchObject({ line: 4, answers: ["bom", "ruim"], positions: [1, 1], share: 0.5, tie: true });
  expect(events.filter((e) => e.type === "orders").map((e) => e.type === "orders" && e.share)).toEqual([0.25, 1, 0.5]);
  // the tie is drawn from the seed, in a place of its own: the same seed, the same answer
  expect((await run(source, firstSeen, { seed: "2" })).r.value).toBe(r.value);
  // more orders than options, as it runs
  const many = await run('text main() {\n    return ?("qual?") from ["a", "b"] orders 3;\n}', firstSeen);
  expect(many.r.error?.message).toBe("orders 3 of 2 options: 2 at most, each option once in each place");
});

test("slice 5, part 5: (a, b) = ?(\"…\") chooses one combination, and each variable gets its value; from a list too, in several orders, with ??", async () => {
  const source = `text main(text erro = "o login cai") {
    bool quebra;
    int(1..3) gravidade;
    (quebra, gravidade) = ?("O que faz $erro?");
    text tipo;
    bool urgente;
    (tipo, urgente) = ?("Que issue é $erro?") from [["bug", true], ["bug", false], ["docs", false]] orders 3;
    return "$quebra $gravidade $tipo $urgente \${p(tipo)} \${round(p(urgente), 3)}";
}`;
  let issue = 0;
  const answer: Answerer = (_, last) => (last.includes("quebra:") ? "quebra: yes; gravidade: 3" : ++issue < 3 ? "tipo: bug; urgente: yes" : "**tipo: bug; urgente: no**");
  const { r, calls, trace } = await run(source, answer);
  expect(r).toMatchObject({ ok: true, value: "true 3 bug true 1 0.667" });
  // one question, its combinations from the types, one per line, in an order drawn from the seed
  const first = calls[0]!.request.messages.at(-1)!.content;
  const lines = /<format>one of these, exactly as written, and nothing else:\n([^<]*)<\/format>/.exec(first)![1]!.split("\n");
  expect([...lines].sort()).toEqual(["quebra: no; gravidade: 1", "quebra: no; gravidade: 2", "quebra: no; gravidade: 3", "quebra: yes; gravidade: 1", "quebra: yes; gravidade: 2", "quebra: yes; gravidade: 3"]);
  expect(calls[0]!.request.maxTokens).toBe(32);
  const decide = trace.filter((e) => e.type === "decide");
  expect(decide[0]).toMatchObject({ token: "choice", value: "quebra: yes; gravidade: 3" });
  expect(trace.find((e) => e.type === "orders")).toMatchObject({ value: "tipo: bug; urgente: yes", share: 0.666667 });
  // without orders, a joint answer has no distribution in its first word: p() says why
  const unread = await run(source.replace("return", 'return "${p(quebra)}" +'), answer);
  expect(unread.r.error?.message).toMatch(/^p\(quebra\): it is a joint measurement: its options all begin alike/);
  // what is not one of the combinations is asked again, and then ?? gives its combination
  const vague = await run('text main() {\n    text tipo;\n    bool urgente;\n    (tipo, urgente) = ?("Que issue?") from [["bug", true], ["docs", false]] ?? ["docs", false];\n    return "$tipo $urgente";\n}', () => "não sei");
  expect(vague.r).toMatchObject({ ok: true, value: "docs false" });
  const wrong = await run('text main() {\n    text tipo;\n    bool urgente;\n    (tipo, urgente) = ?("Que issue?") from [["bug", "sim"]];\n    return tipo;\n}', () => "");
  expect(wrong.r.error?.message).toBe("expected yes or no (bool), and this is text");
});

test("slice 5, part 5: superpose runs every case, each a world from the same variables; collapse's question sees what each did and chooses the one that stays", async () => {
  const source = `text main() {
    text r = "nada";
    int n = 0;
    superpose (?("O texto $r precisa mudar?")) {
        case "manter":
            n = 1;
            print("mantive");
        case "trocar":
            r = "novo";
            n = 2;
    } collapse ?("Qual mundo ficou melhor?");
    return "$r $n";
}`;
  const { r, calls, trace, events } = await run(source, () => "trocar");
  expect(r).toMatchObject({ ok: true, value: "novo 2", inferences: 1 });
  // the superposed question is not asked: only collapse's, with the decision and each world
  expect(calls.map((c) => c.request.messages.at(-1)!.content)).toEqual([
    '<var name="r">nada</var>\n<var name="decision">O texto $r precisa mudar?</var>\n<var name="world manter">Line 7 printed: mantive\n\nThe variables it changed:\nn = 1</var>\n<var name="world trocar">The variables it changed:\nr = "novo"\nn = 2</var>\n<question>Qual mundo ficou melhor?</question>\n<format>one word, one of: manter, trocar</format>',
  ]);
  expect(events.map((e) => (e.type === "world" ? `${e.phase} ${e.label}${e.vars ? ` ${e.vars.join(",")}` : ""}` : e.type === "collapse" ? `collapse ${e.chosen}` : e.type))).toEqual(["start manter", "print", "end manter n", "start trocar", "end trocar r,n", "decide", "collapse trocar"]);
  expect(trace.filter((e) => e.type === "world").map((e) => e.type === "world" && [e.line, e.case, e.ok, e.vars])).toEqual([[5, "manter", true, ["n"]], [8, "trocar", true, ["r", "n"]]]);
  expect(trace.find((e) => e.type === "collapse")).toMatchObject({ line: 4, worlds: ["manter", "trocar"], chosen: "trocar", by: "judge" });
  // the other world is chosen: its values stay, and the first one's do not leak into it
  expect((await run(source, () => "manter")).r.value).toBe("nada 1");
  // a world that fails is left out; with one left, it is the one, and no one is asked
  const failed = await run('text main() {\n    text r = "x";\n    superpose ("ok?") {\n        case "a": r = read("falta.txt");\n        case "b": r = "b";\n    } collapse "qual?";\n    return r;\n}', () => "a");
  expect(failed.r).toMatchObject({ ok: true, value: "b", inferences: 0 });
  expect(failed.trace.find((e) => e.type === "world")).toMatchObject({ case: "a", ok: false, error: expect.stringMatching(/^line 4: Read\(falta\.txt\)/) });
  expect(failed.trace.find((e) => e.type === "collapse")).toMatchObject({ chosen: "b", by: "alone" });
  const none = await run('text main() {\n    superpose ("ok?") {\n        case "a": read("x");\n        case "b": read("y");\n    } collapse "qual?";\n    return "";\n}', () => "a");
  expect(none.r.error?.message).toMatch(/^every world of the superpose failed: a \(line 3: Read\(x\).*\); b \(line 4: Read\(y\)/);
});

test("slice 5, part 5: worlds that change the folder work in copies of it; only the chosen one's files come to the folder, asked as an edit, and every copy goes away", async () => {
  const source = `text main() {
    superpose (?("Onde anoto?")) {
        case "a": !("anote em a.txt");
        case "b": !("anote em b.txt");
    } collapse ?("Qual ficou certo?");
    return read("a.txt");
}`;
  const worker: Answerer = (_, last, request) =>
    !request.tools ? "a"
    : request.messages.at(-1)!.role === "tool" ? "Anotei."
    : { text: "", toolCalls: [{ id: "c1", name: "Write", input: { file_path: last.includes("a.txt") ? "a.txt" : "b.txt", content: "linha\n" } }] };
  const { r, calls, trace, folder } = await run(source, worker, { mode: "acceptEdits", files: { "notas.md": "já estava\n" } });
  expect(r).toMatchObject({ ok: true, value: "linha\n" });
  expect(existsSync(join(folder, "b.txt"))).toBe(false);
  expect(readFileSync(join(folder, "notas.md"), "utf8")).toBe("já estava\n");
  // collapse's question sees what each task said and the diff of what it changed
  const judged = calls.at(-1)!.request.messages.at(-1)!.content;
  expect(judged).toContain('<var name="world a">Line 3, the task !("anote em a.txt") ended saying:\nAnotei.\n\nThe files it changed:\na.txt (+1 −0)\ndiff --git a/a.txt b/a.txt');
  expect(judged).toContain('<var name="world b">Line 4, the task !("anote em b.txt") ended saying:\nAnotei.\n\nThe files it changed:\nb.txt (+1 −0)');
  const worlds = trace.filter((e) => e.type === "world");
  expect(worlds.map((e) => e.type === "world" && [e.case, e.changed])).toEqual([["a", ["a.txt"]], ["b", ["b.txt"]]]);
  expect(trace.find((e) => e.type === "collapse")).toMatchObject({ chosen: "a", applied: ["a.txt"] });
  expect(trace.find((e) => e.type === "tool" && e.name === "Apply")).toMatchObject({ detail: "Apply(a)", ok: true });
  // the copies went away; their diffs stay next to the trace
  const copies = join(dir, "sessions", `${trace[0]!.session}.copies`);
  expect(readdirSync(copies).filter((f) => !f.endsWith(".patch") && f !== ".owner")).toEqual([]);
  expect(readdirSync(copies).filter((f) => f.endsWith(".patch"))).toHaveLength(2);
  // kli run without acceptEdits has no one to ask: the chosen world's files do not come, and the run stops saying so
  const denied = await run(source, worker, { files: { "notas.md": "já estava\n" } });
  expect(denied.r.ok).toBe(false);
  expect(denied.r.error?.message).toMatch(/^collapse chose a, and what it changed did not come to the folder: Not allowed: Apply the world a of line 2: 1 file \(\+1 −0\) needs the person's permission/);
  expect(existsSync(join(denied.folder, "a.txt"))).toBe(false);
  // with someone to ask, it is asked with the diff
  let asked = "";
  const yes = await run(source, worker, { ask: async () => ((asked = "yes"), "yes") });
  expect(asked).toBe("yes");
  expect(yes.r).toMatchObject({ ok: true, value: "linha\n" });
});

test("slice 6: a design's cases run in the order the seed draws, each with its factors' levels, case and repeat; the trace keeps them, and the same seed makes them again", async () => {
  const source = `factor intencao = ["pedir código", "agradecer", "perguntar"];
factor tom = ["seco", "educado"];
factor tamanho = ["curto", "longo"];
text main() {
    design d = pairwise(intencao, tom, tamanho) exclude (intencao == "agradecer" and tamanho == "longo") repeat 2;
    text out = "";
    foreach (caso in d) {
        bool certo = ?("a mensagem de quem quer $caso.intencao, $caso.tom, pede código?");
        out += "\${caso.case}.\${caso.repeat}:\${caso.intencao}/\${caso.tom}/\${caso.tamanho}=\${certo};";
    }
    return out;
}`;
  const seed = seedOf("9f2c")!;
  const yes: Answerer = (_, last) => (last.includes("pedir código") ? "yes" : "no");
  const a = await run(source, yes, { seed });
  const b = await run(source, yes, { seed });
  expect(a.r.ok).toBe(true);
  expect(b.r.value).toBe(a.r.value);
  const rows = (a.r.value as string).split(";").filter(Boolean);
  const design = a.trace.find((e) => e.type === "design")!;
  expect(design).toMatchObject({ type: "design", name: "d", how: "pairwise", factors: ["intencao", "tom", "tamanho"], product: 12, repeat: 2, line: 5, runbook: "t" });
  const cases = design.type === "design" ? design.cases : 0;
  expect(rows.length).toBe(cases * 2);
  expect(a.r.inferences).toBe(cases * 2);
  // every case twice, none that exclude takes out, and every pair of levels that some allowed case has
  const seen = rows.map((r) => r.split(":")[1]!.split("=")[0]!);
  expect(seen.some((s) => s.startsWith("agradecer/") && s.endsWith("/longo"))).toBe(false);
  const pairs: [string, string][] = [["pedir código", "longo"], ["perguntar", "longo"], ["agradecer", "curto"], ["seco", "longo"], ["educado", "curto"]];
  for (const [x, y] of pairs) expect(seen.some((s) => s.split("/").includes(x) && s.split("/").includes(y))).toBe(true);
  expect(rows.map((r) => r.split(":")[0]).sort()).toEqual(Array.from({ length: cases }, (_, i) => [`${i + 1}.1`, `${i + 1}.2`]).flat().sort());
  expect(rows.every((r) => r.endsWith(r.includes(":pedir código/") ? "=true" : "=false"))).toBe(true);
  // the trace has each case's levels and the runs' order: the audit without the seed
  if (design.type === "design") {
    expect(design.levels.length).toBe(cases);
    expect(design.order.length).toBe(cases * 2);
    expect(design.order.map(([c, r]) => `${c}.${r}`)).toEqual(rows.map((r) => r.split(":")[0]!));
  }
  expect(a.events.find((e) => e.type === "design")).toMatchObject({ type: "design", line: 5, name: "d", cases, runs: cases * 2 });
  // another seed draws another order
  const other = await run(source, yes, { seed: seedOf("1")! });
  expect(other.r.value).not.toBe(a.r.value);
});

test("slice 6: latin gives the orders of a factor's levels; stratified n cases; a factor's levels are checked as it runs", async () => {
  const source = `factor opcoes = ["a", "b", "c"];
factor tom = ["seco", "educado"];
text main(list<text> niveis = ["x", "y"]) {
    design q = latin(opcoes);
    design s = stratified(4, opcoes, tom);
    text out = "";
    foreach (o in q) out += join(o.opcoes, "") + " ";
    foreach (c in s) out += "$c.opcoes$c.tom ";
    factor dinamico = niveis;
    design p = product(dinamico, tom);
    return out + len(p);
}`;
  const { r } = await run(source, () => "");
  expect(r.ok).toBe(true);
  const [orders, rest] = [(r.value as string).split(" ").slice(0, 3), (r.value as string).split(" ").slice(3)];
  for (let place = 0; place < 3; place++) expect(new Set(orders.map((o) => o[place])).size).toBe(3);
  expect(rest.slice(0, 4).every((c) => /^[abc](seco|educado)$/.test(c))).toBe(true);
  expect(rest.at(-1)).toBe("4");
  const twice = await run(`text main() { factor a = ["x", "x"]; design d = product(a); return "z"; }`, () => "");
  expect(twice.r.ok).toBe(false);
  expect(twice.r.error?.message).toBe("the level x is in the factor twice");
  const none = await run(`text main() { factor a = ["x", "y"]; design d = product(a) exclude (a == "x" or a == "y"); return "z"; }`, () => "");
  expect(none.r.error?.message).toBe("exclude takes out every case of d");
});

test("slice 6, part 2: analyze reads a design's results by level and by pair; the report where a text goes, the numbers elsewhere, and the trace keeps them", async () => {
  const source = `factor intencao = ["pedir código", "agradecer", "perguntar"];
factor tom = ["seco", "educado"];
text main() {
    design d = product(intencao, tom) repeat 4;
    list<bool> certos = [];
    list<num> tempos = [];
    foreach (caso in d) {
        bool codigo = ?("a mensagem de quem quer $caso.intencao, $caso.tom, pede código?");
        certos += [codigo == (caso.intencao == "pedir código")];
        tempos += [len(caso.tom) * 1.0];
    }
    a = analyze(d, certos);
    write("analise.md", analyze(d, tempos));
    return "\${a.whole.yes} \${a.factors[0].levels[2].side} \${a.pairs.examined}\\n\${analyze(d, certos)}";
}`;
  // the model never sees code in a question about asking: wrong every time on perguntar
  const { r, trace, events, folder } = await run(source, (_, last) => (last.includes("pedir código") || last.includes("perguntar") ? "yes" : "no"), { mode: "acceptEdits" });
  expect(r.ok).toBe(true);
  const [head, ...md] = (r.value as string).split("\n");
  expect(head).toBe("16 below 6");
  expect(md.slice(0, 3)).toEqual(["## certos over d", "", "**16 of 24 yes: 67%** (95%: 47–82%) · 6 cases × 4 repeats, product of intencao, tom"]);
  expect(md.join("\n")).toContain("| perguntar | 8 | 0 | 0% | 0–32% | ▼ |");
  // the levels in the order the factor declares them, whatever order the runs went in
  expect(md.join("\n")).toMatch(/\| pedir código \| 8 \|[^\n]*\n\| agradecer \| 8 \|[^\n]*\n\| perguntar \| 8 \|/);
  const means = readFileSync(join(folder, "analise.md"), "utf8");
  expect(means.split("\n")[0]).toBe("## tempos over d");
  expect(means).toContain("### tom · F p < 0.0001");
  const analyses = trace.filter((e) => e.type === "analysis");
  expect(analyses.length).toBe(3);
  expect(analyses[0]).toMatchObject({ type: "analysis", line: 12, result: "certos", kind: "rate", design: { name: "d", how: "product", cases: 6, repeat: 4 }, whole: { n: 24, yes: 16 }, pairs: { examined: 6 } });
  expect(events.find((e) => e.type === "analysis")).toMatchObject({ type: "analysis", line: 12, result: "certos", design: "d", kind: "rate", runs: 24, apart: 2, examined: 6 });
  expect(runbookLine(events.find((e) => e.type === "analysis")!, false)).toBe("  L12 analyze certos over d → 67% of 24 (95%: 47–82%) · intencao p < 0.0001 · tom p 1 · 2 of 6 pairs apart");
  // a result per run, of one kind
  const short = await run(`factor a = ["x", "y"];
text main() { design d = product(a) repeat 2; return analyze(d, [true, false, true]); }`, () => "");
  expect(short.r.error?.message).toBe("analyze() takes a result per run of d: it has 4 runs, and [true, false, true] has 3");
  const mixed = await run(`factor a = ["x", "y"];
text main() { design d = product(a); r = [true, 2]; return analyze(d, r); }`, () => "");
  expect(mixed.r.error?.message).toBe("analyze() measures yes or no (a rate) or numbers (a mean), all of one kind, and r has bool and int");
});
