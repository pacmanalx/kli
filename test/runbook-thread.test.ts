import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dryRun, runbookLine } from "../src/cli/runbook-view.ts";
import type { ChatRequest, Provider } from "../src/core/providers/provider.ts";
import { Router } from "../src/core/router.ts";
import { checkRunbook } from "../src/core/runbook/check.ts";
import { analyze, complete, highlights, hover } from "../src/core/runbook/lang.ts";
import { parseRunbook } from "../src/core/runbook/parser.ts";
import { readTape, type Tape } from "../src/core/runbook/replay.ts";
import { mainArguments, RunbookRunner, type RunbookEvent } from "../src/core/runbook/run.ts";
import { Workspace } from "../src/core/tools.ts";
import { readTrace, Trace } from "../src/core/trace.ts";
import { ProviderError, type Config } from "../src/core/types.ts";

const dir = mkdtempSync(join(tmpdir(), "kli-thread-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const base: Config = {
  locations: { laptop: { type: "machine", providers: { o: { type: "server", port: 1, model: "big", slots: 4 } } } },
  model: "laptop/o/big",
  stacks: { dupla: { nodes: { a: { model: "laptop/o/big" } } } } as unknown as Config["stacks"],
};
const place = () => {
  const root = realpathSync(mkdtempSync(join(dir, "folder-")));
  return { root, sessions: `${root}.sessions` };
};
type Answerer = (last: string, request: ChatRequest) => string | Promise<string>;

async function run(source: string, answer: Answerer, o: { at?: ReturnType<typeof place>; replay?: Tape; model?: string } = {}) {
  const at = o.at ?? place();
  const config: Config = { ...base, sessions: { dir: at.sessions } };
  const calls: ChatRequest[] = [];
  const router = new Router(config, (name, cfg): Provider => ({
    name,
    model: cfg.model,
    async chat(request) {
      calls.push(request);
      const last = request.messages.at(-1)!.content;
      if (last.includes("caia")) throw new ProviderError(name, "cannot connect");
      return { text: await answer(last, request), inputTokens: 1, outputTokens: 1 };
    },
  }));
  const resolve = (ref: string) => router.target(ref).ref;
  const checked = checkRunbook(parseRunbook(source, join(at.root, "t.runbook")), resolve);
  if (checked.errors.length) throw checked.errors[0];
  const workspace = new Workspace(at.root);
  const trace = new Trace(at.sessions, { user: "test", surface: "run" });
  const events: RunbookEvent[] = [];
  const runner = new RunbookRunner(checked, { router, trace, workspace, config, onEvent: (e) => events.push(e), check: { resolve }, ...(o.replay && { replay: o.replay }), ...(o.model && { model: o.model }) });
  const r = await runner.run(mainArguments(checked.main!, {}), {});
  await workspace.close();
  return { at, r, calls, events, trace: readTrace(at.sessions, trace.id) };
}
const tapeOf = (at: ReturnType<typeof place>): Tape => {
  const t = readTape(at.sessions, { file: "t.runbook" });
  if ("problem" in t) throw new Error(t.problem);
  return t;
};
/** The messages of a request after the system line: [role, content]. */
const said = (r: ChatRequest) => r.messages.slice(1).map((m) => [m.role, m.content]);
const q = (text: string) => `<question>${text}</question>`;
/** The question's own words, as the answer: "um" → "R(um)". */
const echo: Answerer = (last) => `R(${/<question>([\s\S]*)<\/question>/.exec(last)![1]})`;
const errors = (source: string) => checkRunbook(parseRunbook(source, "t.runbook"), (r) => r).errors.map((e) => e.message);

test("a question in a thread goes with the turns before it, as they were asked and answered; one without in stays alone", async () => {
  const { r, calls, events, trace } = await run(
    `text main() {
  thread t;
  text s = "Fretes";
  text a = ?("apresente $s") in t;
  s = "outro"; a = "mudei";
  text fora = ?("sozinha");
  text b = ?("encurte", ex("x", "exemplo")) in t;
  return ?("de novo") in t;
}`,
    echo,
  );
  expect(r).toMatchObject({ ok: true, value: "R(de novo)" });
  const first = ["user", `<var name="s">Fretes</var>\n${q("apresente $s")}`];
  expect(said(calls[0]!)).toEqual([first]);
  expect(said(calls[1]!)).toEqual([["user", q("sozinha")]]);
  // the examples come before the conversation and are no part of it; a variable changed later does not change it
  expect(said(calls[2]!)).toEqual([["user", q("x")], ["assistant", "exemplo"], first, ["assistant", "R(apresente $s)"], ["user", q("encurte")]]);
  expect(said(calls[3]!)).toEqual([first, ["assistant", "R(apresente $s)"], ["user", q("encurte")], ["assistant", "R(encurte)"], ["user", q("de novo")]]);
  const decide = trace.filter((e) => e.type === "decide");
  expect(decide.map((e) => [e.thread, e.turns])).toEqual([["t", 0], [undefined, undefined], ["t", 1], ["t", 2]]);
  expect(decide.map((e) => e.replay?.history?.length)).toEqual([undefined, undefined, 64, 64]);
  const lines = events.map((e) => runbookLine(e, false)!);
  expect(lines[0]).toEndWith(" · in t");
  expect(lines[2]).toEndWith(" · in t, after 1 turn");
  expect(lines[3]).toEndWith(" · in t, after 2 turns");
});

test("the turn is the answer the runbook went on with: the ?? value, not the failed try; an empty one is not sent", async () => {
  let empty = true;
  const { calls } = await run(
    `text main() {
  thread t;
  text a = ?("caia") in t ?? "reserva";
  text b = ?("caia de novo") in t ?? "";
  text c = ?("vazia uma vez") in t;
  return ?("fim") in t;
}`,
    (last, request) => {
      if (last.includes("vazia uma vez") && empty) return (empty = false), "";
      return request.messages.at(-1)!.content.includes("The answer was empty") ? "agora sim" : echo(last, request);
    },
  );
  expect(said(calls.at(-1)!)).toEqual([["user", q("caia")], ["assistant", "reserva"], ["user", q("vazia uma vez")], ["assistant", "agora sim"], ["user", q("fim")]]);
});

test("a thread ends with its block: each round has its own, and a parallel foreach's items do not mix", async () => {
  for (const parallel of ["", "parallel "]) {
    const { r, calls } = await run(
      `list<text> main() {
  list<text> fim = [];
  ${parallel}foreach (s in ["a", "b", "c"]) {
    thread t;
    text x = ?("um \${s}") in t;
    x = ?("dois \${s}") in t;
    fim += [x];
  }
  return fim;
}`,
      async (last, request) => (await Bun.sleep(last.includes("a<") ? 15 : 1), echo(last, request)),
    );
    expect(r.value).toEqual(["R(dois a)", "R(dois b)", "R(dois c)"]);
    const second = calls.filter((c) => c.messages.at(-1)!.content.includes("dois")).map((c) => said(c).slice(0, 2).flat());
    expect(second.map((s) => s.join("|")).sort()).toEqual(["a", "b", "c"].map((s) => `user|${q(`um ${s}`)}|assistant|R(um ${s})`));
  }
});

test("each world of a superpose goes on from the same conversation, and the chosen one's stays", async () => {
  const { r, calls } = await run(
    `text main() {
  thread t;
  text x = ?("base") in t;
  superpose (?("como?")) {
    case "curto": x = ?("curto") in t;
    case "longo": x = ?("longo") in t;
  } collapse ?("qual?");
  return ?("fim") in t;
}`,
    (last, request) => (last.includes("qual?") ? "longo" : echo(last, request)),
  );
  expect(r.ok).toBe(true);
  const of = (text: string) => calls.find((c) => c.messages.at(-1)!.content.endsWith(q(text)))!;
  const before = [["user", q("base")], ["assistant", "R(base)"]];
  expect(said(of("curto"))).toEqual([...before, ["user", q("curto")]]);
  expect(said(of("longo"))).toEqual([...before, ["user", q("longo")]]);
  expect(said(of("fim"))).toEqual([...before, ["user", q("longo")], ["assistant", "R(longo)"], ["user", q("fim")]]);
  // the one that chooses sees what the worlds left in the variables, not the thread as one of them
  const judge = calls.find((c) => c.messages.at(-1)!.content.includes("qual?"))!.messages.at(-1)!.content;
  expect(judge).toContain('x = "R(longo)"');
  expect(judge).not.toContain("t = ");
});

const chat = (o: { value?: string; second?: string; third?: string } = {}) => `text main() {
  thread t;
  text a = ?("caia") in t ?? "${o.value ?? "reserva"}";
  text b = ?("dois")${o.second ?? " in t"};
  return ?("três")${o.third ?? " in t"};
}`;

test("a replay gives a conversation back; one that differs only in what was said before ends it, and says so", async () => {
  const at = place();
  await run(chat(), echo, { at });
  const tape = tapeOf(at);
  const same = await run(chat(), () => { throw new Error("no model is asked"); }, { at, replay: tape });
  expect(same.r).toMatchObject({ ok: true, value: "R(três)", replayed: { steps: 3 } });
  expect(same.r.replayed!.ended).toBeUndefined();
  // a replay's own trace replays too
  expect((await run(chat(), echo, { at, replay: tapeOf(at) })).r.replayed!.ended).toBeUndefined();

  const conversation = /^the conversation before the question/;
  const value = await run(chat({ value: "outra" }), echo, { at, replay: tape });
  expect(value.r.replayed).toMatchObject({ steps: 1, ended: { line: 4, why: expect.stringMatching(conversation) } });
  expect(said(value.calls[0]!)[1]).toEqual(["assistant", "outra"]);
  // taken out of the thread: itself, or the one before
  expect((await run(chat({ third: "" }), echo, { at, replay: tape })).r.replayed).toMatchObject({ steps: 2, ended: { line: 5, why: expect.stringMatching(conversation) } });
  expect((await run(chat({ second: "" }), echo, { at, replay: tape })).r.replayed).toMatchObject({ steps: 1, ended: { line: 4 } });
  const text = await run(chat().replace("dois", "2"), echo, { at, replay: tape });
  expect(text.r.replayed!.ended!.why).toMatch(/^the question is not the one the run asked/);
});

test("a run from before the threads (no history in its trace) still replays", async () => {
  const at = place();
  await run(chat({ second: "", third: "" }), echo, { at });
  const tape = tapeOf(at);
  // the first question of a thread goes with nothing before it: the same request as without in
  expect(tape.steps.every((s) => s.event.type === "decide" && !("history" in s.event.replay!))).toBe(true);
  expect((await run(chat({ second: "", third: "" }), echo, { at, replay: tape })).r.replayed).toMatchObject({ steps: 3 });
});

test("what a thread does not take is said, with what to write instead", () => {
  const inside = (body: string, top = "") => errors(`${top}struct D { text a; };\ntext main() { thread t; ${body} return ""; }`);
  const text = /^in t is for a question that gives a text, and this one gives (.*): ask it without in, with the earlier answer in a variable/;
  const gives = (body: string) => inside(body).map((m) => text.exec(m)?.[1] ?? m);
  expect(gives('if (?("a") in t) print("x");')).toEqual(["yes or no"]);
  expect(gives('int n = ?("a") in t;')).toEqual(["a number"]);
  expect(gives('switch (?("a") in t) { case "x": break; }')).toEqual(["one of the cases"]);
  expect(gives('list<text> l = ?("a") in t;')).toEqual(["JSON"]);
  expect(gives('D d = ?("a") in t;')).toEqual(["JSON"]);
  expect(gives('text x = ?("a") from ["b"] in t;')).toEqual(["one of the options"]);
  expect(gives('bool a; bool b; (a, b) = ?("a") in t;')).toEqual(["one of the options"]);
  expect(inside('list<text> l = sample(?("a") in t, 3);')[0]).toMatch(/^sample\(\) asks the same question n times/);
  expect(inside('text x = ?[m, m2]("a") in t;', 'model m = "a"; model m2 = "b"; ')[0]).toMatch(/^a vote counts the answers/);
  expect(inside('superpose (?("a") in t) { case "x": break; case "y": break; } collapse ?("b");')[0]).toMatch(/is not asked/);
  // the value after ?? is this turn's answer: in the same thread it would be there twice; in another, or alone, fine
  expect(inside('text x = ?("a") in t ?? ?("b") in t;')[0]).toMatch(/^the value after \?\? is this turn's answer in t already/);
  expect(inside('text x = ?("a") in t ?? ?("b");')).toEqual([]);
  expect(inside('thread u; text x = ?("a") in t ?? ?("b") in u;')).toEqual([]);

  expect(inside('text x = ?("a") in u;')[0]).toMatch(/^u is not declared: thread u;/);
  expect(inside('text u = "a"; text x = ?("a") in u;')[0]).toMatch(/^u is text, not a thread/);
  expect(inside('foreach (i in [1]) thread u; text x = ?("a") in u;')[0]).toMatch(/^u is not declared/);
  expect(inside('parallel foreach (i in [1, 2]) { text x = ?("a") in t; }')).toEqual([expect.stringMatching(/^t is from outside the parallel foreach at L2.*one conversation per item/)]);
  // a thread is no value, and belongs to its function
  for (const use of ["print(t);", 'print("$t");', "x = t;", "t = 3;", "t += 1;", "t++;", "print(len(t));"]) expect(inside(use)).toEqual([expect.stringMatching(/^t is a thread, a conversation and not a value/)]);
  expect(inside('thread u = "a";')[0]).toMatch(/^a thread starts empty/);
  expect(inside("thread t;")).toEqual(["t is already declared here"]);
  expect(inside("list<thread> l;")[0]).toMatch(/^a thread is a conversation, not a value/);
  expect(errors('thread g; text main() { return ?("a"); }')).toEqual([expect.stringMatching(/^a thread belongs to the function that asks in it/)]);
  expect(errors('text f(thread u) { return "a"; } text main() { return ""; }')).toEqual([expect.stringMatching(/^a thread is a conversation, not a value/)]);
  expect(errors('struct D { thread u; }; text main() { return ""; }')).toEqual([expect.stringMatching(/^a thread is a conversation, not a value/)]);
  expect(errors('text f() { return ?("a") in t; } text main() { thread t; return f(); }')).toEqual([expect.stringMatching(/^t is not declared/)]);
});

test("a stack takes no conversation: said by the check when the text names it, and at the line when it comes as it runs", async () => {
  const stack = /^a stack takes one message, not a conversation, and dupla is a stack/;
  expect(errors('model s = stack("dupla"); text main() { thread t; return ?s("a") in t; }')).toEqual([expect.stringMatching(stack)]);
  expect(errors('text main() { env.model = stack("dupla"); thread t; return ?("a") in t; }')).toEqual([expect.stringMatching(stack)]);
  // asked before env.model is a stack, or by a variable the run changes: not known, not said
  expect(errors('text main() { thread t; text x = ?("a") in t; env.model = stack("dupla"); return x; }')).toEqual([]);
  expect(errors('model s = stack("dupla"); text main() { s = "a"; thread t; return ?s("a") in t; }')).toEqual([]);
  const { r, calls } = await run('text main() { thread t; list<text> l = ["stack:dupla"]; model s = l[0]; return ?s("a") in t; }', echo);
  expect(r.ok).toBe(false);
  expect(r.error!.message).toMatch(stack);
  expect(calls).toEqual([]);
});

test("--dry marks the questions in a thread, and the editor knows the word", () => {
  const source = 'text main() {\n  thread t;\n  text a = ?("um") in t;\n  return ?("dois") in t;\n}';
  const checked = checkRunbook(parseRunbook(source, "t.runbook"));
  const dry = (cuts?: () => boolean) => dryRun(checked, "t.runbook", { model: "a/b/c", decide: "a/b/c" }, false, cuts);
  expect(checked.points.map((p) => p.where)).toEqual(["once · in t", "once · in t"]);
  expect(dry()).toContain("L3, L4 in a thread: each question goes with the turns before it, whole");
  expect(dry()).not.toContain("num_ctx");
  expect(dry(() => true)).toContain("num_ctx");
  const a = analyze(source, join(dir, "t.runbook"));
  expect(a.problems).toEqual([]);
  expect(hover(a, source.indexOf('?("dois'))!.text).toContain("in the conversation `t`");
  expect(hover(a, source.lastIndexOf("t;"))?.text ?? hover(a, source.indexOf("t;"))!.text).toContain("t");
  expect(hover(a, source.indexOf("thread t") + 7)!.text).toContain("a conversation: each");
  const color = (what: string) => highlights(a).find((h) => h.start === source.indexOf(what))?.kind;
  expect([color("thread"), color("in t")]).toEqual(["type", "keyword"]);
  const items = complete(a, source.length - 3).items;
  expect(items.filter((i) => i.label === "in")).toHaveLength(1);
  expect(items.some((i) => i.label === "thread")).toBe(true);
});
