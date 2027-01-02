import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Live, type LiveJobs } from "../src/cli/tracker/live.ts";
import { askedLines, clickKeys, columns, menuParts, nameParts, opensMenu, pieces, readInput, recall, seen, tabTitle, terminalKey, themeCookie, themeIn, THEMES } from "../src/cli/tracker/page/view.ts";
import { clay } from "../src/cli/output.ts";
import { formRows } from "../src/cli/form.ts";
import { pickerRows } from "../src/cli/picker.ts";
import { pickerOverlay } from "../src/cli/overlay.ts";
import { paint, TOKENS } from "../src/cli/theme.ts";
import { fold, search } from "../src/cli/tracker/search.ts";
import { startTracker, type Tracker, type TrackerMessage } from "../src/cli/tracker/server.ts";
import { Core, TurnLog, Workspace, type StoredEvent, type TraceEvent } from "../src/core/index.ts";
import { Router } from "../src/core/router.ts";
import { checkRunbook } from "../src/core/runbook/check.ts";
import { parseRunbook } from "../src/core/runbook/parser.ts";
import { mainArguments, RunbookRunner } from "../src/core/runbook/run.ts";
import { lite } from "../src/core/turns.ts";
import { readTrace } from "../src/core/trace.ts";
import type { ProviderFactory } from "../src/core/providers/index.ts";
import { Trace, TOOL_OUTPUT, type EventTags } from "../src/core/trace.ts";
import type { Config } from "../src/core/types.ts";

const dir = mkdtempSync(join(tmpdir(), "kli-tracker-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const T0 = Date.parse("2026-12-31T12:00:00.000Z");
/** An event `s` seconds after the start. */
const ev = (s: number, e: TraceEvent, tags: EventTags = {}): StoredEvent => ({ ts: new Date(T0 + s * 1000).toISOString(), session: "s", ...tags, ...e });
const log = (events: StoredEvent[]) => {
  const l = new TurnLog();
  for (const e of events) l.add(e);
  return l;
};
const ask = (s: number, content = "oi") => ev(s, { type: "prompt", content });
const request = (s: number, model = "a", tags?: EventTags) => ev(s, { type: "request", provider: "mac/o", model, messages: 1 }, tags);
const response = (s: number, ms: number, content: string, model = "a", tags?: EventTags) => ev(s, { type: "response", provider: "mac/o", model, ms, inputTokens: 10, outputTokens: 5, content }, tags);

// ---------- the turns, from the trace ----------

test("a turn has its calls and tools on its own clock, and the last answer is the turn's", () => {
  const l = log([
    ask(10),
    request(10),
    response(12, 2000, "I'll look"),
    ev(13, { type: "tool", name: "Read", detail: "Read(a.ts)", ok: true, ms: 1000, summary: "Read 1 line", content: '{"path":"a.ts"}', output: "x" }),
    request(13),
  ]);
  expect(l.turns[0]).toMatchObject({ status: "running", model: "mac/o/a" });
  expect(l.turns[0]!.steps.at(-1)).toMatchObject({ running: true, start: 3 });
  l.add(response(15, 2000, "done"));
  l.idle();
  const t = l.turns[0]!;
  expect(t).toMatchObject({ status: "done", dur: 5, answers: [{ text: "done" }] });
  expect(t.steps.map((s) => [s.kind, s.name, s.detail, s.start, s.dur])).toEqual([
    ["model", "mac/o/a", "I'll look", 0, 2],
    ["tool", "Read", "a.ts", 2, 1],
    ["model", "mac/o/a", "done", 3, 2],
  ]);
  expect(t.steps[1]).toMatchObject({ input: '{"path":"a.ts"}', output: "x" });
});

test("a turn stopped in a call or at a tool is interrupted, and one that failed says why", () => {
  const l = log([
    ask(0), request(0), ev(1, { type: "interrupted", provider: "mac/o", model: "a", ms: 1000, afterText: true }),
    ask(2), request(2), response(3, 1000, ""), ev(4, { type: "tool", name: "Bash", detail: "Bash(ls)", ok: false, ms: 1, summary: "refused" }),
    ask(5), request(5), ev(6, { type: "failure", provider: "mac/o", model: "a", ms: 1000, error: "refused", afterText: false }),
    // kli closed in the middle: nothing ended
    ask(7), request(7),
  ]);
  l.idle();
  expect(l.turns.map((t) => t.status)).toEqual(["interrupted", "interrupted", "failed", "interrupted"]);
  expect(l.turns[2]!.error).toBe("refused");
  expect(l.turns[3]!.steps[0]).toMatchObject({ running: false, stopped: true });
});

test("the fallback that answered is said, and the turn is done", () => {
  const l = log([ask(0), request(0), ev(1, { type: "failure", provider: "mac/o", model: "a", ms: 1000, error: "down", afterText: false }), ev(1, { type: "fallback", from: "mac/o/a", to: "mac/o/b", reason: "down" }), request(1, "b"), response(2, 1000, "ok", "b")]);
  l.idle();
  expect(l.turns[0]).toMatchObject({ status: "done", model: "mac/o/b", fallback: { from: "mac/o/a", reason: "down" } });
  expect(l.turns[0]!.error).toBeUndefined();
});

test("the triage goes in the turn of the prompt it read, and a stack's answers are its outputs'", () => {
  const of = (node: string) => ({ stack: "x", node });
  const node = (model: string, content: string): TraceEvent => ({ type: "node", model, status: "ok", ms: 1000, steps: 1, tools: 0, toolFailures: 0, content });
  const l = log([
    request(0, "small", of("triage")),
    response(1, 1000, "stack", "small", of("triage")),
    ev(1, { type: "triage", model: "small", route: "stack", ms: 1000 }, { stack: "x" }),
    ask(1),
    ev(1, { type: "stack", name: "x", phase: "start", nodes: ["a", "j"], graph: [{ id: "a", model: "mac/o/a" }, { id: "j", model: "mac/o/b", from: ["a"], output: true }] }),
    request(1, "a", of("a")),
    ev(1, { type: "prompt", content: "oi" }, of("a")),
    response(3, 2000, "one", "a", of("a")),
    ev(3, node("mac/o/a", "one"), of("a")),
    request(3, "b", of("j")),
    response(4, 1000, "joined", "b", of("j")),
    ev(4, node("mac/o/b", "joined"), of("j")),
    ev(4, { type: "stack", name: "x", phase: "end", ms: 3000, ok: true }),
  ]);
  l.idle();
  expect(l.turns.length).toBe(1);
  expect(l.turns[0]).toMatchObject({ status: "done", answers: [{ node: "j", text: "joined" }], stack: { name: "x" } });
  expect(l.turns[0]!.steps.map((s) => [s.node, s.start])).toEqual([["triage", 0], ["a", 1], ["j", 3]]);
  expect(Object.fromEntries(columns(l.turns[0]!.stack!.nodes))).toEqual({ a: 0, j: 1 });
});

test("a turn a CLI took by itself has its own tools, and a runbook in the background keeps its events", () => {
  const agent = (s: number, ms: number): StoredEvent => ev(s, { type: "tool", name: "Bash", detail: "Bash(x)", ok: true, ms, summary: "", agent: true });
  const later = log([ask(0), request(0), agent(1, 500), response(2, 2000, "started"), agent(9, 0), ev(9, { type: "later", provider: "mac/claude", content: "it ended" })]);
  expect(later.turns.map((t) => [t.kind, t.status, t.steps.length, t.dur])).toEqual([["prompt", "done", 2, 2], ["later", "done", 1, 0]]);

  const rb = { runbook: "r", line: 3 };
  const l = log([ev(0, { type: "runbook", name: "r", phase: "start", args: { n: "1" } }, { runbook: "r" }), request(1, "a", rb), ask(2), request(2, "b"), response(3, 2000, "x", "a", rb), response(4, 2000, "answer", "b"), ev(5, { type: "runbook", name: "r", phase: "end", ok: true, content: "42" }, { runbook: "r" })]);
  l.idle();
  expect(l.turns.map((t) => [t.prompt, t.status, t.answers[0]?.text])).toEqual([["/runbook r n=1", "done", "42"], ["oi", "done", "answer"]]);
});

/** Runs a runbook for real, with a model that answers by the question, and gives its trace. */
async function runbook(source: string, answer: (model: string, last: string) => string, included: Record<string, string> = {}, content = true) {
  const sessions = mkdtempSync(join(dir, "r-"));
  const config = { locations: { mac: { type: "machine", providers: { o: { type: "server", port: 1, model: "a" } } } }, model: "mac/o/a", sessions: { dir: sessions } } as Config;
  const factory: ProviderFactory = (name, cfg) => ({ name, model: cfg.model, chat: async (r) => ({ text: answer(cfg.model, r.messages.at(-1)!.content) }) });
  const router = new Router(config, factory);
  const resolve = (ref: string) => router.target(ref).ref;
  const options = { runbook: (path: string) => ({ file: path, source: included[path]! }) };
  const checked = checkRunbook(parseRunbook(source, "t.runbook"), resolve, options);
  if (checked.errors.length) throw checked.errors[0];
  const trace = new Trace(sessions, { user: "t", surface: "run" }, content);
  await new RunbookRunner(checked, { router, trace, workspace: new Workspace(sessions), config, check: { resolve, options } }).run(mainArguments(checked.main!, {}), {});
  return readTrace(sessions, trace.id);
}

test("a runbook's turn has each question and task: what was asked, what came back, the steps it took", async () => {
  const events = await runbook(
    `int main() {
  foreach (n in ["um", "dois", "três"]) {
    if (?("$n é par?"))
      print(n);
  }
  text t = !("escreva sobre $t0");
  return 0;
}`.replace("$t0", "corujas"),
    (_, last) => (last.includes("é par") ? (last.includes(">dois<") ? "yes" : "no") : "corujas voam\nde noite"),
  );
  const t = log(events).turns[0]!;
  expect(t).toMatchObject({ kind: "runbook", status: "done" });
  expect(t.marks!.map((m) => [m.kind, m.place, m.what, m.value, m.ok, m.steps])).toEqual([
    ["question", "L3", "$n é par?", "no", true, ["s0"]],
    ["question", "L3", "$n é par?", "yes", true, ["s1"]],
    ["question", "L3", "$n é par?", "no", true, ["s2"]],
    ["task", "L6", "escreva sobre corujas", "corujas voam", true, ["s3"]],
  ]);
  expect(t.marks!.map((m) => m.given)).toEqual(["um", "dois", "três", undefined]);
  expect(t.marks![1]!.input).toContain('<var name="n">dois</var>');
  expect(t.marks![3]).toMatchObject({ running: false, output: "corujas voam\nde noite", input: "escreva sobre corujas" });
  expect(JSON.stringify(lite(t))).not.toContain("<var");
  // the page's lines: the loop's is one, with how often each answer came
  expect(askedLines(t, Infinity).map((l) => [l.line, l.marks.length, l.tally])).toEqual([["L3", 3, [["no", 2], ["yes", 1]]], ["L6", 1, []]]);
});

test("a vote, an item of a parallel foreach and a runbook another one calls say where they are", async () => {
  const events = await runbook(
    `#include "outro.runbook"
int main() {
  model a = "mac/o/a";
  model b = "mac/o/b";
  model c = "mac/o/c";
  if (?[a, b, c]("vale?")) print("sim");
  parallel foreach (n in ["x", "y"]) { if (?("$n?")) print(n); }
  outro();
  return 0;
}`,
    (model) => (model === "c" ? "no" : "yes"),
    { "outro.runbook": `int main() {\n  if (?("dentro?")) print("d");\n  return 0;\n}` },
  );
  // the conversation before it gets nothing of the runbook's, nor a run of the same name as the included one
  const before = [ask(-9), ev(-8, { type: "runbook", name: "outro", phase: "start" }, { runbook: "outro" }), ev(-7, { type: "runbook", name: "outro", phase: "end", ok: true }, { runbook: "outro" })];
  const l = log([...before, ...events]);
  expect(l.turns.map((t) => [t.steps.length, t.marks?.length])).toEqual([[0, undefined], [0, 0], [6, 7]]);
  const marks = l.turns[2]!.marks!;
  expect(marks.find((m) => m.kind === "vote")).toMatchObject({ place: "L6", what: "vale?", value: "yes", notes: ["2 of 3"], each: [{ who: "mac/o/a", said: "yes" }, { who: "mac/o/b", said: "yes" }, { who: "mac/o/c", said: "no" }] });
  expect(marks.filter((m) => m.what === "$n?").map((m) => [m.line, m.place]).sort()).toEqual([["L7", "L7 [1]"], ["L7", "L7 [2]"]]);
  expect(marks.at(-1)).toMatchObject({ place: "outro:L2", what: "dentro?", value: "yes" });
  // three models, one answer
  expect(askedLines(l.turns[2]!, Infinity)[0]).toMatchObject({ line: "L6", tally: [["yes", 1]], came: "yes · 2 of 3", marks: [{ kind: "vote" }, {}, {}, {}] });
  // in the replay, a vote still going does not say how it ends
  const vote = marks.find((m) => m.kind === "vote")!;
  const going = askedLines({ ...l.turns[2]!, steps: [], marks: [{ ...vote, dur: 9 }] }, vote.start + 1)[0]!.marks[0]!;
  expect([going.running, going.notes, going.each, going.value]).toEqual([true, [], undefined, undefined]);
});

test("a vote begins with the first model asked, not with the first to answer", () => {
  const rb = { runbook: "r", line: 3 };
  const said = (s: number, model: string, ms: number) => ev(s, { type: "decide", token: "bool", model, ms, value: true, retried: false, content: "<question>q?</question>" }, rb);
  const t = log([
    ev(0, { type: "runbook", name: "r", phase: "start" }, { runbook: "r" }),
    said(3, "mac/o/b", 1000), // began at 2
    said(4, "mac/o/a", 3000), // began at 1
    ev(4, { type: "vote", models: ["mac/o/a", "mac/o/b"], answers: ["yes", "yes"], value: "yes", share: 1 }, rb),
  ]).turns[0]!;
  expect(t.marks!.find((m) => m.kind === "vote")).toMatchObject({ start: 1, dur: 3 });
  expect(askedLines(t, Infinity)[0]!.marks.map((m) => m.kind)).toEqual(["vote", "question", "question"]);
});

test("a question with no answer yet shows as one, a stop ends it, and a runbook that died is not running in an old session", () => {
  const rb = { runbook: "r", line: 3 };
  const l = log([ev(0, { type: "runbook", name: "r", phase: "start" }, { runbook: "r" }), request(1, "a", rb)]);
  expect(askedLines(l.turns[0]!, 2)[0]).toMatchObject({ line: "L3", marks: [{ running: true, model: "mac/o/a" }] });
  l.add(ev(3, { type: "prompt", content: '<var name="x">1</var>\nfaça' }, { runbook: "r", line: 4 }));
  expect(l.turns[0]!.marks).toMatchObject([{ kind: "task", what: "faça", given: "1", running: true }]);
  l.idle();
  expect(l.turns[0]!.status).toBe("running");
  l.over();
  expect(l.turns[0]).toMatchObject({ status: "interrupted", marks: [{ running: false, stopped: true }] });
});

test("the replay shows an answer only once it came, and a trace without content says no more than it has", async () => {
  const q = (s: number, value: boolean) => [request(s, "a", { runbook: "r", line: 3 }), response(s + 1, 1000, "x", "a", { runbook: "r", line: 3 }), ev(s + 1, { type: "decide", token: "bool", model: "mac/o/a", ms: 1000, value, retried: false, content: "<question>q?</question>" }, { runbook: "r", line: 3 })];
  const t = log([ev(0, { type: "runbook", name: "r", phase: "start" }, { runbook: "r" }), ...q(0, true), ...q(2, false)]).turns[0]!;
  expect(askedLines(t, 0.5)[0]!.marks).toMatchObject([{ running: true, value: undefined }]);
  // the third is being asked: it is one more of the same line
  expect(askedLines({ ...t, steps: [...t.steps, { id: "s9", kind: "model", name: "mac/o/a", detail: "", place: "L3", start: 4, dur: 0, ok: true, running: true }] }, 5).map((l) => [l.what, l.marks.length])).toEqual([["q?", 3]]);
  expect(askedLines(t, 2.5)[0]).toMatchObject({ tally: [["yes", 1]], marks: [{ value: "yes" }, { running: true }] });

  const bare = log(await runbook(`text main() { return ?("um texto"); }`, () => "segredo", {}, false)).turns[0]!;
  expect(bare.marks).toMatchObject([{ what: "", value: "7 characters", ok: true }]);
  expect(JSON.stringify(bare)).not.toContain("segredo");
});

test("what a CLI agent says between its tools comes apart in the answer", () => {
  const l = log([ask(0), request(0), { ...response(1, 1000, "Vou ler.São dois."), cuts: [8] } as StoredEvent]);
  expect(l.turns[0]!.answers).toEqual([{ text: "Vou ler.\n\nSão dois." }]);
});

test("before 1.8.0 a CLI agent's output was in content, and it still shows as output", () => {
  const l = log([ask(0), ev(1, { type: "tool", name: "Bash", detail: "Bash(ls)", ok: true, ms: 1, summary: "", content: "a.ts" })]);
  expect(l.turns[0]!.steps[0]).toMatchObject({ output: "a.ts" });
  expect(l.turns[0]!.steps[0]!.input).toBeUndefined();
});

// ---------- what the trace keeps ----------

test("the trace keeps the session's folder and a tool's output up to the limit, and no output without content", async () => {
  const run = async (content: boolean) => {
    const sessions = mkdtempSync(join(dir, "s-"));
    const big = "x".repeat(TOOL_OUTPUT * 2);
    writeFileSync(join(sessions, "big.txt"), big);
    let step = 0;
    const factory: ProviderFactory = (name, cfg) => ({ name, model: cfg.model, chat: async () => (step++ ? { text: "ok" } : { text: "", toolCalls: [{ id: "1", name: "Bash", input: { command: "cat big.txt" } }] }) });
    const core = new Core({ locations: { mac: { type: "machine", providers: { o: { type: "server", port: 1 } } } }, model: "mac/o/a", sessions: { dir: sessions, content } } as Config, undefined, factory);
    const trace = core.trace("test", sessions);
    await core.session("test", new Workspace(sessions), trace).send("oi");
    return readFileSync(trace.file, "utf8").trim().split("\n").map((l) => JSON.parse(l) as StoredEvent);
  };
  const kept = await run(true);
  expect(kept[0]).toMatchObject({ type: "start", root: expect.stringContaining("s-") });
  const tool = kept.find((e) => e.type === "tool") as StoredEvent & { output: string; content: string };
  expect(tool.content).toBe('{"command":"cat big.txt"}');
  expect(tool.output.length).toBeGreaterThan(1000);
  expect(tool.output.length).toBeLessThan(TOOL_OUTPUT + 100);
  const bare = (await run(false)).find((e) => e.type === "tool")!;
  expect(bare).not.toHaveProperty("output");
  expect(bare).not.toHaveProperty("content");
});

// ---------- the page's server ----------

let tracker: Tracker | undefined;
afterEach(() => tracker?.stop());

function open(more: Partial<Parameters<typeof startTracker>[1]> = {}) {
  const sessions = mkdtempSync(join(dir, "t-"));
  const live = new Live();
  const trace = new Trace(sessions, { user: "t", surface: "test" });
  tracker = startTracker(trace, { version: "1", root: sessions, live, send: () => undefined, keys: () => undefined, stop: () => false, jobs: { list: () => ({ list: [] }), output: () => undefined, stop: () => [], send: () => "nothing" }, mentions: () => ({ items: [], going: false }), ...more });
  const url = tracker.url;
  const headers = { "x-kli-token": new URL(url).searchParams.get("t")!, "content-type": "application/json" };
  const call = (path: string, body?: unknown) => fetch(new URL(path, url), body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) });
  return { sessions, live, trace, tracker, url, call };
}
type Call = ReturnType<typeof open>["call"];
/** The page's messages, one at a time. */
async function listen(call: Call, query = "") {
  const reader = (await call(`/api/events${query}`)).body!.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  const next = async (): Promise<TrackerMessage> => {
    while (!rest.includes("\n")) rest += (await reader.read()).value ?? "";
    const i = rest.indexOf("\n");
    const m = JSON.parse(rest.slice(0, i)) as TrackerMessage;
    rest = rest.slice(i + 1);
    return m;
  };
  return { next, close: () => reader.cancel() };
}

test("only the page, with its token and on this machine, reaches the session", async () => {
  const { url, call } = open();
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:/);
  expect(await (await fetch(url)).text()).toContain('<div id="root">');
  for (const path of ["/api/events", "/api/step?turn=1&step=s0", "/api/search?q=oi", "/api/mentions?q=a"]) expect((await fetch(new URL(path, url))).status).toBe(403);
  for (const path of ["/api/prompt", "/api/keys", "/api/width", "/api/stop", "/api/answer"]) expect((await fetch(new URL(path, url), { method: "POST", body: "{}" })).status).toBe(403);
  const token = new URL(url).searchParams.get("t")!;
  expect((await fetch(new URL("/api/stop", url), { method: "POST", headers: { "x-kli-token": token, host: "evil.example" } })).status).toBe(403);
  expect((await call("/api/stop", {})).status).toBe(409);
});

test("the page hears a turn as it happens: the text, the tool at work, the end; long outputs only when asked", async () => {
  const { live, trace, call } = open();
  const page = await listen(call);
  expect(await page.next()).toMatchObject({ type: "hello", past: false, turns: [], live: { busy: false } });
  live.begin();
  trace.record({ type: "prompt", content: "oi" });
  trace.record({ type: "request", provider: "mac/o", model: "a", messages: 1 });
  live.text("Vou ");
  live.text("ler");
  live.tool({ phase: "start", call: { id: "1", name: "Read", input: {} }, label: "Read(a.ts)" });
  expect(await page.next()).toMatchObject({ type: "change", begin: true, live: { busy: true, tools: [{ name: "Read", detail: "a.ts" }] }, text: [{ node: "", text: "Vou ler" }], turns: [{ id: 1, status: "running" }] });
  trace.record({ type: "tool", name: "Read", detail: "Read(a.ts)", ok: true, ms: 1, summary: "", content: "{}", output: "the file" });
  trace.record({ type: "response", provider: "mac/o", model: "a", ms: 5, content: "Li." });
  live.screen(false);
  const end = await page.next();
  expect(end).toMatchObject({ live: { busy: false, tools: [] }, turns: [{ status: "done", answers: [{ text: "Li." }] }] });
  expect(JSON.stringify(end)).not.toContain("the file");
  expect(await (await call("/api/step?turn=1&step=s1")).json()).toEqual({ input: "{}", output: "the file" });
  await page.close();
});

test("a prompt goes to the session, or the page hears why not", async () => {
  const sent: string[] = [];
  const { call } = open({ send: (t) => (t === "/new" ? "still answering" : void sent.push(t)) });
  expect((await call("/api/prompt", { text: " oi \n" })).status).toBe(200);
  expect((await call("/api/prompt", { text: " " })).status).toBe(400);
  const no = await call("/api/prompt", { text: "/new" });
  expect([no.status, await no.json()]).toEqual([409, { error: "still answering" }]);
  expect((await call("/api/prompt", { text: "/status" })).status).toBe(200);
  expect((await call("/api/prompt", { text: "!ls" })).status).toBe(200);
  expect(sent).toEqual(["oi", "/status", "!ls"]);
});

test("the page has what was sent, commands too, from before it opened and since, and after /new", async () => {
  const { sessions, live, tracker, call } = open();
  live.wrote("oi");
  live.wrote("/status");
  const page = await listen(call);
  expect(await page.next()).toMatchObject({ type: "hello", sent: ["oi", "/status"] });
  live.wrote("!ls");
  expect(await page.next()).toEqual({ type: "change", sent: ["!ls"] });
  live.wrote("/new");
  tracker.follow(new Trace(sessions, { user: "t", surface: "test" }));
  expect(await page.next()).toMatchObject({ type: "hello", sent: ["oi", "/status", "!ls", "/new"] });
  await page.close();
});

test("↑ and ↓ on the page go through what was sent, and what was being typed comes back", () => {
  const sent = ["oi", "/status"];
  expect(recall([], undefined, -1, "draft")).toBeUndefined();
  expect(recall(sent, undefined, 1, "draft")).toBeUndefined();
  const one = recall(sent, undefined, -1, "draft")!;
  expect(one).toEqual({ text: "/status", place: { at: 1, draft: "draft" } });
  const two = recall(sent, one.place, -1, one.text)!;
  expect(two.text).toBe("oi");
  expect(recall(sent, two.place, -1, two.text)).toBeUndefined();
  // one sent in the terminal meanwhile does not move it
  expect(recall([...sent, "!ls"], one.place, 1, one.text)!.text).toBe("!ls");
  expect(recall(sent, one.place, 1, "/status changed")).toEqual({ text: "draft" });
});

test("the page's @ gets Kli's suggestions as they are, and only the first ask lists the folder again", async () => {
  const asked: [string, boolean][] = [];
  const items = [{ kind: "folder" as const, value: "my notes/" }, { kind: "resource" as const, value: "docs:docs://a", detail: "A" }];
  const { call } = open({ mentions: (q, opening) => (asked.push([q, opening]), { items, going: opening }) });
  expect(await (await call("/api/mentions?q=&opening=1")).json()).toEqual({ items, going: true });
  expect(await (await call(`/api/mentions?${new URLSearchParams({ q: "../my notes/ção&x=1" })}`)).json()).toEqual({ items, going: false });
  expect(asked).toEqual([["", true], ["../my notes/ção&x=1", false]]);
  for (const q of ["a\nb", "a\0", "a".repeat(5000)]) expect((await call(`/api/mentions?${new URLSearchParams({ q })}`)).status).toBe(400);
  expect(asked).toHaveLength(2);
});

test("typing and erasing open the page's menu of @; a paste, an undo and a line break do not", () => {
  for (const t of ["insertText", "insertCompositionText", "insertReplacementText", "deleteContentBackward", "deleteWordBackward", "deleteSoftLineBackward"]) expect([t, opensMenu(t)]).toEqual([t, true]);
  for (const t of ["insertFromPaste", "insertFromDrop", "insertLineBreak", "historyUndo", "historyRedo", "deleteByCut", undefined]) expect([t, opensMenu(t)]).toEqual([t, false]);
  expect(nameParts("src/cli/tui.ts")).toEqual(["src/cli/", "tui.ts"]);
  expect(nameParts("src/cli/")).toEqual(["src/", "cli/"]);
  expect(nameParts("a.ts")).toEqual(["", "a.ts"]);
});

test("the browser tab begins with the folder's name, and an older session says which one", () => {
  const session = { id: "20270101-1000", past: false };
  expect(tabTitle("tracker", { ...session, folder: "~/dev/shop" })).toBe("shop · kli tracker");
  expect(tabTitle("turns", { ...session, folder: "~/dev/shop/" })).toBe("shop · kli turns");
  expect(tabTitle("tracker", { ...session, folder: "~/dev/shop", past: true })).toBe("shop · 20270101-1000 · kli tracker");
  expect(tabTitle("tracker", { ...session, folder: "/srv" })).toBe("srv · kli tracker");
  expect(tabTitle("tracker", { ...session, folder: "~" })).toBe("~ · kli tracker");
  expect(tabTitle("tracker", { ...session, folder: "/" })).toBe("/ · kli tracker");
  // a session from before 1.8.0 did not keep its folder
  expect(tabTitle("tracker", { ...session, past: true })).toBe("20270101-1000 · kli tracker");
  expect(tabTitle("tracker")).toBe("kli tracker");
});

test("the page gets the terminal's menu and what Kli said, in its rows, and its keys go back", async () => {
  const got: string[] = [];
  const { live, call } = open({ keys: (k) => (live.terminal.menu ? void got.push(...k) : "that menu is closed") });
  live.shows({ said: { id: 1, rows: ["› /status"] } });
  const page = await listen(call);
  expect(await page.next()).toMatchObject({ type: "hello", terminal: { said: { id: 1 } } });
  expect((await call("/api/keys", { keys: ["\r"] })).status).toBe(409);
  live.shows({ menu: { rows: [" Model"], cursor: [0, 2] } });
  // the same frame again is no news
  const same = live.terminal;
  live.shows({ menu: { rows: [" Model"], cursor: [0, 2] } });
  expect(live.terminal).toBe(same);
  expect(await page.next()).toEqual({ type: "change", terminal: { menu: { rows: [" Model"], cursor: [0, 2] } } });
  const keys = ["\x1b[A", "\x1b[Z", "\r", "\x1b", "\x7f", "text:ação", "paste:a\nb"];
  expect((await call("/api/keys", { keys })).status).toBe(200);
  expect(got).toEqual(keys);
  for (const bad of [[], "\r", [1], ["text:a\r"], ["hello"], ["\x1b[A\r"], ["paste:\x1b[201~"]]) expect((await call("/api/keys", { keys: bad })).status).toBe(400);
  expect(got).toEqual(keys);
  let redrawn = 0;
  live.onCols = () => redrawn++;
  for (const cols of [60, 60, 5]) expect((await call("/api/width", { cols })).status).toBe(200);
  expect([live.cols, redrawn, (await call("/api/width", { cols: "9" })).status]).toEqual([40, 2, 400]);
  await page.close();
});

test("a terminal row on the page: its colors are the scheme's, the charts' too", () => {
  expect(pieces("\x1b[2m a\x1b[0m b \x1b[1;32mc\x1b[0m")).toEqual([{ text: " a", dim: true }, { text: " b " }, { text: "c", bold: true, color: "var(--good)" }]);
  expect(pieces(clay("x", true))[0]!.color).toBe("var(--accent)");
  expect(pieces("\x1b[38;2;1;2;3mx\x1b[39my\x1b[K")).toEqual([{ text: "x", color: "rgb(1,2,3)" }, { text: "y", color: undefined }]);
  for (const tokens of Object.values(TOKENS)) for (const rgb of Object.values(tokens)) expect(pieces(paint(rgb, "x", true))[0]!.color).toStartWith("var(");
});

test("a key or a click on the page is the terminal's key", () => {
  const key = (key: string, more = {}) => terminalKey({ key, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...more });
  expect([key("Enter"), key("Tab", { shiftKey: true }), key("ArrowUp"), key("u", { ctrlKey: true })]).toEqual(["\r", "\x1b[Z", "\x1b[A", "\x15"]);
  // text comes as text, with its accents; copy, paste and the browser's shortcuts stay the browser's
  expect([key("a"), key("Dead"), key("c", { ctrlKey: true }), key("v", { ctrlKey: true }), key("Enter", { metaKey: true }), key("constructor")]).toEqual(Array(6).fill(undefined));
  const rows = pickerRows({ title: "T", options: ["a", "b", "c"].map((v) => ({ label: v, value: v })), index: 1 }, 80, 20);
  const row = (label: string) => rows.findIndex((r) => Bun.stripANSI(r).includes(`. ${label}`));
  expect(clickKeys(rows, row("c"))).toEqual(["\x1b[B", "\r"]);
  expect(clickKeys(rows, row("a"))).toEqual(["\x1b[A", "\r"]);
  expect(clickKeys(rows, row("b"))).toEqual(["\r"]);
  expect(clickKeys(rows, 0)).toBeUndefined();
});

test("the page knows where a menu is, to keep it in view, and what goes around its options", () => {
  const options = Array.from({ length: 90 }, (_, i) => ({ label: `s${i + 1}` }));
  const at = (index: number, more = {}) => {
    const rows = pickerRows({ title: "T", subtitle: "S", filter: "", options, index, ...more }, 100, 40);
    const parts = menuParts(rows);
    return { ...parts, row: Bun.stripANSI(rows[parts.at!]!), first: Bun.stripANSI(rows[parts.from]!), last: Bun.stripANSI(rows[parts.to - 1]!), rest: rows.slice(parts.to).map((r) => Bun.stripANSI(r)).join("\n") };
  };
  const a = at(43);
  expect(a.row).toStartWith(" ❯ 44. s44");
  expect([a.from, a.first.includes(". s"), a.last.includes(". s")]).toEqual([4, true, true]);
  expect(a.rest).toContain("↑/↓ choose");
  // the terminal's window scrolls with the option marked on the same row: it is another place all the same
  const b = at(44);
  expect(b.at).toBe(a.at!);
  expect(b.place).not.toBe(a.place);
  // a message takes rows, and shows with the keys
  expect(at(43, { message: { kind: "busy", text: "merge it?" } }).rest).toContain("merge it?");

  // a form: the field in focus, then the button
  const form = { title: "F", fields: [{ key: "a", label: "A", type: "text" as const, value: "" }, { key: "b", label: "B", type: "text" as const, value: "" }], buttons: ["Save"], index: 1, cursor: 0 };
  const field = formRows(form, 80).rows;
  expect(menuParts(field)).toMatchObject({ from: 0, to: field.length, at: field.findIndex((r) => r.includes("❯")) });
  const button = formRows({ ...form, index: 2 }, 80).rows;
  expect(menuParts(button).at).toBe(button.findIndex((r) => r.includes("[ Save ]")));
  expect(menuParts(["only text"]).at).toBeUndefined();
});

test("a menu drawn narrower for the page cuts nothing of the option marked, and the terminal's rows stay the same", () => {
  const options = ["a", "b", "c"].map((v) => ({ label: `model ${v}`, value: v, detail: "on the server gpubox", note: "32k of context and tools", problem: "the key is missing" }));
  let got = "";
  const picker = { title: "Model", options, index: 1, message: { kind: "error" as const, text: "what went wrong, ".repeat(20) } };
  const o = pickerOverlay(picker, (r) => (got = String(r)));
  const text = (rows: string[]) => rows.map((r) => Bun.stripANSI(r));
  const before = o.rows(160, 30).rows;
  const { rows } = o.rows(44, 30, true);
  expect(o.rows(160, 30).rows).toEqual(before);
  for (const r of rows) expect(Bun.stringWidth(r)).toBeLessThanOrEqual(44);
  const { from, to, at, end } = menuParts(rows);
  const marked = text(rows.slice(at, end)).join(" ").replace(/\s+/g, " ");
  expect(marked).toContain("⎿ on the server gpubox · 32k of context and tools · ✕ the key is missing");
  // the others say they go on, and a click still finds them around what is under the one marked
  expect(text(rows)[from]).toEndWith("…");
  expect(clickKeys(rows, to - 1)).toEqual(["\x1b[B", "\r"]);
  expect(clickKeys(rows, at! + 1)).toBeUndefined();
  // with the last one marked, what is under it is still of the options
  const last = pickerRows({ ...picker, index: 2 }, 44, 30, true, true);
  expect(menuParts(last)).toMatchObject({ to: menuParts(last).end! });
  const all = text(rows.slice(to)).join(" ").replace(/\s+/g, " ");
  expect(all.match(/what went wrong/g)).toHaveLength(20);
  expect(all).toContain("Esc back");
  // as wide as the terminal, and with room for it all, both are the same
  expect(o.rows(300, 30, true).rows).toEqual(o.rows(300, 30).rows);
  expect(got).toBe("");
});

test("a form drawn for the page keeps its buttons, its message and the caret within the width", () => {
  const form = { title: "F", fields: [{ key: "a", label: "Address", type: "text" as const, value: "x".repeat(70) }], buttons: ["Save and test", "Save", "Delete", "Cancel"], index: 0, cursor: 70, message: { kind: "error" as const, text: "the server did not answer in ten seconds: is it on, and is the port right?" } };
  const { rows, cursor } = formRows(form, 44, true, Infinity, true);
  for (const r of rows) expect(Bun.stringWidth(r)).toBeLessThanOrEqual(44);
  const all = rows.map((r) => Bun.stripANSI(r)).join(" ").replace(/\s+/g, " ");
  for (const b of form.buttons) expect(all).toContain(`[ ${b} ]`);
  expect(all).toContain("is the port right?");
  expect(cursor![1]).toBeLessThan(44);
  expect(Bun.stripANSI(rows[cursor![0]]!)).toContain("Address");
});

test("a permission is answered once, by the page or the terminal, whichever comes first", async () => {
  const { live, call } = open();
  const answers: string[] = [];
  const put = (scope: Parameters<Live["permission"]>[0]["scope"]) => live.permission({ tool: "Bash", title: "Run ls", command: "ls", scope }, (a) => (answers.push(a), live.asked()));
  put({ kind: "once", why: "outside" });
  const id = live.state.ask!.id;
  // nothing to always allow: the page cannot ask for it either
  expect((await call("/api/answer", { id, answer: "always" })).status).toBe(409);
  expect((await call("/api/answer", { id, answer: "maybe" })).status).toBe(400);
  expect((await call("/api/answer", { id, answer: "yes" })).status).toBe(200);
  expect((await call("/api/answer", { id, answer: "no" })).status).toBe(409);
  // the terminal answers the next one; the page's late answer does not reach it, nor the one after
  put({ kind: "edits" })("no");
  put({ kind: "edits" });
  expect((await call("/api/answer", { id: id + 1, answer: "yes" })).status).toBe(409);
  expect(answers).toEqual(["yes", "no"]);
});

test("the page hears of the jobs by itself, asks for the output of one, stops it and sends what is at work, also during an answer", async () => {
  let list: LiveJobs = { list: [] };
  const stopped: string[] = [];
  let outputs = 0;
  const { call, live, url } = open({
    jobs: {
      list: () => list,
      output: (id) => (id === "b1" ? (outputs++, { version: "3", text: "up\n" }) : undefined),
      stop: (id) => (id === "b1" || id === "all" ? (stopped.push(id), ["b1"]) : []),
      send: () => (list.sendable ? ((list = { list: list.list }), undefined) : "nothing to send"),
    },
  });
  const page = await listen(call);
  expect(await page.next()).toMatchObject({ type: "hello", jobs: { list: [] } });
  live.begin();
  expect(await page.next()).toMatchObject({ type: "change", live: { busy: true } });
  // nothing in the terminal says so: the server looks
  list = { list: [{ id: "b1", kind: "command", what: "bun dev", started: 1, state: "running", tail: ["up"] }], sendable: "sleep 9" };
  expect(await page.next()).toEqual({ type: "change", jobs: list });

  expect(await (await call("/api/job?id=b1&have=")).json()).toEqual({ version: "3", text: "up\n" });
  expect(await (await call("/api/job?id=b1&have=3")).json()).toEqual({ version: "3" });
  expect((await call("/api/job?id=b7")).status).toBe(404);
  expect(await (await call("/api/job/stop", { id: "b1" })).json()).toEqual({ stopping: ["b1"] });
  expect((await call("/api/job/stop", { id: "b7" })).status).toBe(409);
  expect((await call("/api/job/stop", {})).status).toBe(400);
  expect((await call("/api/background", {})).status).toBe(200);
  expect((await page.next() as { jobs: LiveJobs }).jobs.sendable).toBeUndefined();
  expect((await call("/api/background", {})).status).toBe(409);

  // without the key, nothing is read nor stopped
  const before = outputs;
  for (const [path, method] of [["/api/job?id=b1", "GET"], ["/api/job/stop", "POST"], ["/api/background", "POST"]] as const)
    expect((await fetch(new URL(path, url), { method, ...(method === "POST" && { body: '{"id":"all"}' }) })).status).toBe(403);
  expect([stopped, outputs]).toEqual([["b1"], before]);
  await page.close();
});

test("/new shows the new session, and an older one opens by the start of its id, to read", async () => {
  const { sessions, trace, tracker, call } = open();
  trace.record({ type: "prompt", content: "primeira" });
  const page = await listen(call);
  await page.next();
  const second = new Trace(sessions, { user: "t", surface: "test" }, true, "20990101-000000-aaaa");
  tracker.follow(second);
  expect(await page.next()).toMatchObject({ type: "hello", session: second.id, turns: [] });
  await page.close();
  const url = tracker.older(trace.id.slice(0, -1))!;
  const old = await listen(call, `?s=${new URL(url).searchParams.get("s")}`);
  expect(await old.next()).toMatchObject({ type: "hello", past: true, turns: [{ prompt: "primeira", status: "interrupted" }] });
  await old.close();
  expect(tracker.older("nada")).toBeUndefined();
  expect((await call(`/api/events?s=${encodeURIComponent("../x")}`)).status).toBe(404);
});

test("leaving kli says goodbye to every page, an older session's too, and does not wait for one that is not there", async () => {
  const { sessions, trace, tracker, call } = open();
  trace.record({ type: "prompt", content: "oi" });
  tracker.follow(new Trace(sessions, { user: "t", surface: "test" }, true, "20990101-000000-bbbb"));
  const page = await listen(call);
  const old = await listen(call, `?s=${encodeURIComponent(trace.id)}`);
  await page.next();
  await old.next();
  const before = performance.now();
  const stopped = tracker.stop();
  expect(await page.next()).toEqual({ type: "bye" });
  expect(await old.next()).toEqual({ type: "bye" });
  await stopped;
  expect(performance.now() - before).toBeLessThan(1000);
  expect(call("/")).rejects.toThrow();
});

test("the page reads an edit as a diff, and the speed from the last second's text", () => {
  expect(readInput("Edit", '{"path":"a.ts","old_string":"x","new_string":"y"}')).toEqual({ text: "a.ts\n-x\n+y", diff: true });
  expect(readInput("Bash", '{"command":"ls\\npwd"}')).toEqual({ text: "ls\npwd", diff: false });
  expect(seen([{ t: 1, chars: 400 }, { t: 2.5, chars: 40 }], 3)).toBe(10);
});

test("the page's colors are the ones picked before, in any session, and the system's when there are none", () => {
  expect(themeIn(`a=1; ${themeCookie("matrix").split(";")[0]}; b=2`)).toBe("matrix");
  for (const cookies of ["", "kli-tracker-theme=pink", "kli-tracker-theme=constructor", "x-kli-tracker-theme=blue"]) expect(themeIn(cookies)).toBe("system");
});

test("every color scheme on the list is in the page's style", async () => {
  const css = await Bun.file(new URL("../src/cli/tracker/page/style.css", import.meta.url)).text();
  // system and light are the style's own colors
  for (const id of Object.keys(THEMES)) if (id !== "system" && id !== "light") expect(css).toContain(`:root[data-theme="${id}"]`);
});

// ---------- the search ----------

const find = (l: TurnLog, q: string) => search(l.turns, q).hits.map((h) => [h.turn, h.kind, h.id, h.before + "[" + h.match + "]" + h.after]);

test("the search finds a text wherever a turn keeps it, the newest turn first, without case or accents", () => {
  const l = log([
    ask(0, "Leia a CONFIGURAÇÃO"),
    request(0),
    response(1, 1000, "vou ler"),
    ev(2, { type: "tool", name: "Read", detail: "Read(a.ts)", ok: true, ms: 1, summary: "", content: '{"path":"a.ts","note":"diga \\"oi\\""}', output: "x\n  configuracao = 1\nconfiguração = 2" }),
    request(3),
    response(4, 1000, "A **configuração** está certa"),
    ask(10, "outra"),
    request(10),
    response(11, 1000, "Configuração nova"),
  ]);
  l.idle();
  expect(find(l, " configuração ")).toEqual([
    [2, "answer", undefined, "[Configuração] nova"],
    [1, "prompt", undefined, "Leia a [CONFIGURAÇÃO]"],
    [1, "answer", undefined, "A **[configuração]** está certa"],
    [1, "step", "s1", "x [configuracao] = 1 configuração = 2"],
  ]);
  expect(search(l.turns, "configuracao")).toMatchObject({ total: 4, turns: 2 });
  expect(search(l.turns, "configuracao").hits.at(-1)).toMatchObject({ times: 2, title: "Read a.ts" });
  // an input as the page shows it, not its JSON; an answer as it is read
  expect(find(l, 'diga "oi"')).toMatchObject([[1, "step", "s1", expect.any(String)]]);
  expect(find(l, "a configuração está")).toMatchObject([[1, "answer", undefined, expect.any(String)]]);
  // what a call said before the answer is its own; the answer does not come twice
  expect(find(l, "vou ler")).toEqual([[1, "step", "s0", "[vou ler]"]]);
  expect(search(l.turns, "nada disso")).toEqual({ hits: [], total: 0, turns: 0 });
  expect(search(l.turns, " ").total).toBe(0);
});

test("the search folds each character in its place, and accents apart are found too", () => {
  for (const s of ["AÇÃO İstanbul ß 🎉 É", "ﬁm Ω"]) expect(fold(s)).toHaveLength(s.length);
  expect(find(log([ask(0, "abra o relato\u0301rio.pdf")]), "relatório")).toEqual([[1, "prompt", undefined, "abra o [relatório].pdf"]]);
});

test("the search goes in a runbook's questions, and says how many places there are past the ones it shows", async () => {
  const l = log([
    ev(0, { type: "runbook", name: "r", phase: "start" }, { runbook: "r" }),
    ev(2, { type: "decide", token: "bool", provider: "mac/o", model: "a", ms: 1000, value: true, content: '<var name="n">coruja</var>\n<question>é uma ave?</question>' } as unknown as TraceEvent, { runbook: "r", line: 7 }),
  ]);
  expect(search(l.turns, "coruja").hits).toMatchObject([{ kind: "mark", id: "m0", title: 'L7 ?("é uma ave?")' }]);
  const many = search(log(Array.from({ length: 300 }, (_, i) => ask(i, `eco ${i}`))).turns, "eco");
  expect(many).toMatchObject({ total: 300, turns: 300 });
  expect(many.hits).toHaveLength(200);
  expect(many.hits[0]!.turn).toBe(300);
});

test("the page searches the open session, or the older one it shows", async () => {
  const { sessions, trace, tracker, call } = open();
  trace.record({ type: "prompt", content: "primeira" });
  trace.record({ type: "tool", name: "Bash", detail: "Bash(ls)", ok: true, ms: 1, summary: "", content: '{"command":"ls"}', output: "agulha.txt" });
  const get = async (q: string) => (await call(`/api/search?${q}`)).json();
  expect(await get("q=agulha")).toMatchObject({ total: 1, hits: [{ turn: 1, kind: "step", id: "s0", match: "agulha" }] });
  tracker.follow(new Trace(sessions, { user: "t", surface: "test" }, true, "20990101-000000-cccc"));
  expect(await get("q=agulha")).toMatchObject({ total: 0 });
  expect(await get(`q=agulha&s=${encodeURIComponent(trace.id)}`)).toMatchObject({ total: 1 });
  for (const q of ["", "q=a", `q=${"a".repeat(201)}`]) expect((await call(`/api/search?${q}`)).status).toBe(400);
  expect((await call(`/api/search?q=oi&s=${encodeURIComponent("../x")}`)).status).toBe(404);
});
