import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chosenTriage, loadConfig, removeLocation, setTriage, triageModel, validateConfig } from "../src/core/config.ts";
import { Core } from "../src/core/index.ts";
import type { ChatRequest, Provider } from "../src/core/providers/provider.ts";
import { Router } from "../src/core/router.ts";
import { StackRunner } from "../src/core/stack-run.ts";
import { stackPurpose } from "../src/core/stack.ts";
import { readTrace, Trace } from "../src/core/trace.ts";
import { exchangeAfter, exchangeOf, heardNote, readTriage, triage, triageInput, triageMessages } from "../src/core/triage.ts";
import { ProviderError, type Config, type StackConfig } from "../src/core/types.ts";

const dir = mkdtempSync(join(tmpdir(), "kli-triage-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const base: Config = {
  locations: { mac: { type: "machine", providers: { o: { type: "server", port: 1, model: "a" } } } },
  model: "mac/o/a",
  fallback: { models: ["mac/o/reserve"] },
};

/**
 * Fake models: "triage-one" and "triage-stack" answer that word (the first after a line on what the message asks),
 * "triage-mumble" answers neither, "triage-fail" cannot connect, "triage-slow" takes 2 s; the others say who they are.
 */
function fakes() {
  const calls: { model: string; request: ChatRequest }[] = [];
  const router = new Router(base, (name, cfg): Provider => ({
    name,
    model: cfg.model,
    async chat(request) {
      calls.push({ model: cfg.model, request: { ...request, messages: [...request.messages] } });
      const m = cfg.model;
      if (m === "triage-fail") throw new ProviderError(name, "cannot connect");
      if (m === "triage-slow") await new Promise((resolve) => setTimeout(resolve, 2000));
      // thinks before it answers, as the lfm3 of 06/12/2026: within 32 tokens it only thought, and said nothing
      if (m === "triage-thinks") {
        const text = (request.maxTokens ?? Infinity) > 1000 ? "one" : "";
        return { text, inputTokens: 10, outputTokens: text ? 900 : request.maxTokens };
      }
      const text = m === "triage-one" ? "Asks to push what was applied.\none" : m === "triage-stack" ? "Stack" : m === "triage-mumble" ? "I am not sure." : `${m}: ok`;
      request.onDelta?.(text);
      return { text, inputTokens: 10, outputTokens: 2 };
    },
  }));
  return { router, calls };
}

const coding: StackConfig = { purpose: "implementing and fixing the project's code", nodes: { a: { model: "mac/o/a" }, b: { model: "mac/o/b" } } };

test("the triage's answer: the word on its last line, what it said before that, or nothing", () => {
  expect(readTriage("stack")).toEqual({ route: "stack" });
  expect(readTriage("One.")).toEqual({ route: "one" });
  expect(readTriage("**stack**")).toEqual({ route: "stack" });
  expect(readTriage("Asks to push the change.\none")).toEqual({ route: "one", why: "Asks to push the change." });
  // the line on what it asks can say "one": the last line decides
  expect(readTriage("Asks for one quick command.\nstack")).toEqual({ route: "stack", why: "Asks for one quick command." });
  expect(readTriage("I would say one model is enough")?.route).toBe("one");
  // the first word decides: a small model that goes on talking after it (lfm3, 03/11) is not read further
  expect(readTriage("one\n\nWait, let me parse this carefully. Maybe it is the stack's work after all: stack")).toEqual({ route: "one" });
  expect(readTriage("")).toBeUndefined();
  expect(readTriage("I am not sure.")).toBeUndefined();
});

test("the triage reads the stack's purpose, turns that show the answer, and the end of the last answer", () => {
  const messages = triageMessages("answering questions about people: who they are", "quem é brás cubas");
  expect(messages[0]!.content).toContain("The stack is for: answering questions about people: who they are");
  // six turns, then the message; the "stack" turn asks for the purpose's work in its own words
  expect(messages.map((m) => m.role)).toEqual(["system", ...Array(6).fill(["user", "assistant"]).flat(), "user"]);
  expect(messages.filter((m) => m.role === "assistant").map((m) => m.content)).toEqual(["one", "one", "stack", "one", "stack", "one"]);
  expect(messages[5]!.content).toBe("New message: answering questions about people, please");
  expect(messages.at(-1)!.content).toBe("New message: quem é brás cubas");
  expect(triageInput("ok para push")).toBe("New message: ok para push");
  const long = "x".repeat(5000) + " Shall I implement slices 3 to 5?";
  const input = triageInput("go ahead", { prompt: "plan it", answer: long });
  expect(input).toContain("Shall I implement slices 3 to 5?");
  expect(input.length).toBeLessThan(2000);
  expect(input.endsWith("New message: go ahead")).toBe(true);
});

test("after answers side by side, a message about them is for one model; the triage's text is the same in any other case", async () => {
  const two = exchangeOf("name the app", [{ from: "left", text: "x".repeat(4000) + " Falta." }, { from: "right", text: "Sacola. " + "y".repeat(4000) + " Shall I go on?" }]);
  const joined = { prompt: two.prompt, answer: two.answer };
  // one answer is an exchange as before
  expect(exchangeOf("p", [{ from: "a", text: "x" }])).toEqual({ prompt: "p", answer: "x" });
  const rule = "a message about those answers is \"one\"";
  expect(triageMessages("code", "hi", two)[0]!.content).toContain(rule);
  expect(triageMessages("code", "hi", joined)[0]!.content).toBe(triageMessages("code", "hi")[0]!.content);
  expect(triageMessages("code", "hi", joined)).toHaveLength(14);
  // the end of each answer, not only of the last one
  const input = triageInput("which is better?", two);
  expect(input).toContain("Answer 1, from left: …");
  expect(input).toContain("Falta.\nAnswer 2, from right: …");
  expect(input).toEndWith("Shall I go on?\nNew message: which is better?");
  expect(input.length).toBeLessThan(2000);

  // one model said which is better: the two are still what "it" and "both" are about, until a stack answers again
  const said = exchangeAfter({ prompt: "which is better?", answer: "The second." }, two);
  const thanked = exchangeAfter({ prompt: "thanks", answer: "You're welcome." }, said);
  for (const e of [said, thanked]) expect(triageMessages("code", "go on with it", e)[0]!.content).toContain(rule);
  expect(triageInput("go on with it", said)).toStartWith('Before: Kli showed 2 answers side by side to "name the app". Then the person said "which is better?"');
  expect(exchangeAfter({ prompt: "p", answer: "x" }, { prompt: "q", answer: "y" })).toEqual({ prompt: "p", answer: "x" });

  const { router, calls } = fakes();
  const ask = async (stack: StackConfig) => {
    await new StackRunner(router, new Trace(dir, { user: "t", surface: "test" }), "s", stack, { triage: () => "mac/o/triage-one" }).triage("join them", two);
    return calls.at(-1)!.request.messages[0]!.content.includes(rule);
  };
  const [a, b] = [{ model: "mac/o/a" }, { model: "mac/o/b" }];
  expect(await ask({ nodes: { a, b } })).toBe(true);
  // chosen after it: one that writes can join them in the files, and one with a single answer reviews both
  expect(await ask({ nodes: { a: { ...a, tools: "write" }, b: { ...b, tools: "write" } } })).toBe(false);
  expect(await ask({ nodes: { a, b, v: { ...a, role: "verdict", from: ["a", "b"] } } })).toBe(false);
});

test("answers side by side are cut one by one: each is heard with its name, its beginning and its end", () => {
  const note = heardNote(exchangeOf("p", [{ from: "left", text: "L-start " + "x".repeat(5000) + " L-end" }, { from: "right", text: "R-start " + "y".repeat(5000) + " R-end" }]), "the stack compare");
  for (const s of ["── answer 1, from left ──\nL-start", "L-end\n\n── answer 2, from right ──\nR-start"]) expect(note).toContain(s);
  expect(note).toEndWith("R-end");
  expect(note.length).toBeLessThan(6500);
});

test("the triage model answers with no tools, at temperature 0 and with no fallback; what it cannot decide goes to the stack", async () => {
  const { router, calls } = fakes();
  const trace = new Trace(dir, { user: "t", surface: "test" });
  expect(await triage(router, "mac/o/triage-one", "code", "ok para push", undefined, trace)).toMatchObject({ route: "one", why: "Asks to push what was applied.", model: "mac/o/triage-one" });
  expect(calls[0]!.request.tools).toBeUndefined();
  expect(calls[0]!.request.temperature).toBe(0);
  expect(calls[0]!.request.maxTokens).toBe(32);
  expect(calls[0]!.request.messages.at(-1)).toEqual({ role: "user", content: "New message: ok para push" });
  expect((await triage(router, "mac/o/triage-stack", "code", "implement it", undefined, trace)).route).toBe("stack");
  // an answer with neither word, or a model that fails: the stack runs, and why is said; the fallback is not tried
  expect(await triage(router, "mac/o/triage-mumble", "code", "hi", undefined, trace)).toMatchObject({ route: "stack", error: "could not read its answer: I am not sure." });
  const before = calls.length;
  expect(await triage(router, "mac/o/triage-fail", "code", "hi", undefined, trace)).toMatchObject({ route: "stack", error: "cannot connect" });
  expect(calls.slice(before).map((c) => c.model)).toEqual(["triage-fail"]);
});

test("a triage model that thinks through the cut is asked again with room to think, and the session remembers it", async () => {
  const { router, calls } = fakes();
  const trace = new Trace(dir, { user: "t", surface: "test" });
  const runner = new StackRunner(router, trace, "code", coding, { triage: () => "mac/o/triage-thinks" });
  // the warm-up already shows it thinks: the person's first message goes with the room at once
  runner.warmTriage();
  await Bun.sleep(50);
  expect(calls.map((c) => c.request.maxTokens)).toEqual([32, 32 + 4096]);
  expect(await runner.triage("ok para push")).toMatchObject({ route: "one" });
  expect(calls.map((c) => c.request.maxTokens)).toEqual([32, 32 + 4096, 32 + 4096]);
  // without a session's memory: each triage pays the cut first, and says it thought
  const alone = await triage(router, "mac/o/triage-thinks", "code", "ok", undefined, trace);
  expect(alone).toMatchObject({ route: "one", thought: true });
  expect(calls.slice(3).map((c) => c.request.maxTokens)).toEqual([32, 32 + 4096]);
  // a model that answers within the cut is not asked again: an answer that cannot be read goes to the stack, as before
  const before = calls.length;
  expect(await triage(router, "mac/o/triage-mumble", "code", "hi", undefined, trace, undefined, new Set())).toMatchObject({ route: "stack" });
  expect(calls.length - before).toBe(1);
  const thoughtIn = readTrace(dir, trace.id).filter((e) => e.type === "triage");
  expect(thoughtIn).toEqual([expect.objectContaining({ route: "one", model: "mac/o/triage-thinks" })]);
  expect((thoughtIn[0] as { thought?: boolean }).thought).toBeUndefined();
});

test("Esc stops the triage: it throws instead of sending the message anywhere", async () => {
  const { router } = fakes();
  const trace = new Trace(dir, { user: "t", surface: "test" });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 100);
  const started = performance.now();
  // the fake does not listen to the signal: the triage's own check, when the answer comes back, is what throws
  await expect(triage(router, "mac/o/triage-slow", "code", "hi", undefined, trace, controller.signal)).rejects.toThrow();
  expect(performance.now() - started).toBeLessThan(3000);
});

test("every stack triages while there is a triage model, with a purpose or not; the decision goes to the trace", async () => {
  const { router, calls } = fakes();
  const trace = new Trace(dir, { user: "t", surface: "test" });
  let model: string | undefined = "mac/o/triage-one";
  const runner = new StackRunner(router, trace, "code", coding, { triage: () => model });
  expect(runner.triages).toBe(true);
  expect(await runner.triage("ok para push")).toMatchObject({ route: "one" });
  // the person turned it off (/triage off): read again at each message
  model = undefined;
  expect(runner.triages).toBe(false);
  expect(await runner.triage("ok para push")).toBeUndefined();
  const noPurpose = new StackRunner(router, trace, "any", { nodes: coding.nodes }, { triage: () => "mac/o/triage-one" });
  expect(noPurpose.triages).toBe(true);
  expect(await noPurpose.triage("thanks")).toMatchObject({ route: "one" });
  expect(calls.at(-1)!.request.messages[0]!.content).toContain(`The stack is for: ${stackPurpose({ nodes: coding.nodes })}`);
  const events = readTrace(dir, trace.id);
  const decided = events.filter((e) => e.type === "triage" && e.stack === "code");
  expect(decided).toHaveLength(1);
  expect(decided[0]).toMatchObject({ type: "triage", stack: "code", model: "mac/o/triage-one", route: "one", content: "ok para push" });
  // the triage's own request and answer carry the stack's tags, so the stats count them for the model, not as a question
  expect(events.find((e) => e.type === "response")).toMatchObject({ stack: "code", node: "triage" });
  expect(events.some((e) => e.type === "prompt")).toBe(false);
});

test("what one model answered outside the stack reaches every node with its next prompt, even one that had not run yet", async () => {
  const { router, calls } = fakes();
  const trace = new Trace(dir, { user: "t", surface: "test" });
  const runner = new StackRunner(router, trace, "code", coding, { triage: () => "mac/o/triage-one" });
  runner.note({ prompt: "ok para push", answer: "Pushed to origin." });
  await runner.send("now fix the login");
  const prompts = calls.filter((c) => c.model === "a" || c.model === "b").map((c) => c.request.messages.at(-1)!.content);
  expect(prompts).toHaveLength(2);
  for (const p of prompts) {
    expect(p).toContain("Meanwhile, one model alone");
    expect(p).toContain("Pushed to origin.");
    expect(p.endsWith("now fix the login")).toBe(true);
  }
  // heard once: the next prompt does not carry it again
  calls.length = 0;
  await runner.send("thanks");
  for (const c of calls) expect(c.request.messages.at(-1)!.content).toBe("thanks");
  expect(heardNote({ prompt: "p", answer: "y".repeat(5000) }, "the stack code").length).toBeLessThan(3200);
  // what a long answer offers at its end is what the next message says yes to
  expect(heardNote({ prompt: "p", answer: "y".repeat(5000) + " Shall I implement it?" })).toEndWith("Shall I implement it?");
});

test("the config's triage: its model must exist, a rename follows it and removing its location gives the triage back to the model", () => {
  const config = validateConfig({ ...base, triage: { model: "mac/o/small" }, stacks: { code: coding }, stack: "code" });
  expect(chosenTriage(config)).toBe("mac/o/small");
  expect(() => validateConfig({ ...base, triage: { model: "nowhere/x" } })).toThrow('triage model "nowhere/x"');
  expect(() => validateConfig({ ...base, triage: "mac/o/small" })).toThrow('"triage" is { "model": "location/provider/model" }');
  expect(() => validateConfig({ ...base, stacks: { code: { ...coding, purpose: " " } } })).toThrow('"purpose" is the work the stack is for');
  expect(setTriage(config, "mac/o/other").triage).toEqual({ model: "mac/o/other" });
  expect(setTriage(config).triage).toBeUndefined();
  expect(setTriage(config, false).triage).toBe(false);
  expect(() => validateConfig({ ...base, triage: null })).toThrow('"triage" is');
  expect(() => validateConfig({ ...base, triage: true })).toThrow('"triage" is');
  const two: Config = { ...config, locations: { ...config.locations, gpu: { type: "machine", providers: { o: { type: "server", port: 2, model: "s" } } } }, triage: { model: "gpu/o/s" } };
  const { config: without, changed } = removeLocation(validateConfig(two), "gpu");
  expect(without.triage).toBeUndefined();
  expect(changed.join(" ")).toContain("triage model gpu/o/s removed: the model does the triage");
  expect(triageModel(without)).toBe("mac/o/a");
  // off stays off when a location goes away
  expect(removeLocation(validateConfig({ ...two, triage: false }), "gpu").config.triage).toBe(false);
});

test("the triage is on with the config's model, unless another is chosen for it or it is off", async () => {
  expect(triageModel(validateConfig(base))).toBe("mac/o/a");
  // the default is not a choice: a runbook's env.decide follows env.model, not it
  expect(chosenTriage(base)).toBeUndefined();
  expect(triageModel({ ...base, triage: { model: "mac/o/small" } })).toBe("mac/o/small");
  expect(triageModel({ ...base, triage: false })).toBeUndefined();
  expect(triageModel({ locations: base.locations })).toBeUndefined();

  const file = join(dir, "config.json");
  writeFileSync(file, JSON.stringify({ ...base, sessions: { dir }, stacks: { code: coding, any: { nodes: coding.nodes } } }));
  const core = new Core(loadConfig(file), file);
  const runner = core.stack("code");
  expect(runner.triages).toBe(true);
  // a stack that says no purpose is triaged too
  expect(core.stack("any").triages).toBe(true);
  // off is kept in the file, and the runner reads it at the next message
  expect(core.setTriage(false)).toBeUndefined();
  expect(JSON.parse(readFileSync(file, "utf8")).triage).toBe(false);
  expect(runner.triages).toBe(false);
  expect(core.setTriage("mac/o/small")).toBe("mac/o/small");
  // back to the default: it follows the model
  expect(core.setTriage()).toBe("mac/o/a");
  expect("triage" in JSON.parse(readFileSync(file, "utf8"))).toBe(false);
  core.setDefaultModel("mac/o/b");
  expect(core.triageModel).toBe("mac/o/b");
});

test("warming the triage calls its model once, in the background, decides nothing and leaves no trace", async () => {
  const { router, calls } = fakes();
  const trace = new Trace(dir, { user: "t", surface: "test" });
  new StackRunner(router, trace, "code", coding, { triage: () => "mac/o/triage-stack" }).warmTriage();
  // off: nothing is called
  new StackRunner(router, trace, "code", coding, { triage: () => undefined }).warmTriage();
  await Bun.sleep(50);
  expect(calls.map((c) => c.model)).toEqual(["triage-stack"]);
  // a Kli that opens and closes leaves no empty session behind
  expect(readTrace(dir, trace.id)).toEqual([]);
});

test("a stack's work: its own purpose, else what its nodes do", () => {
  const a = { model: "mac/o/a" };
  const b = { model: "mac/o/b" };
  expect(stackPurpose({ ...coding, purpose: " writing letters " })).toBe("writing letters");
  expect(stackPurpose({ nodes: { a, b } })).toStartWith("answering a question or writing something");
  expect(stackPurpose({ nodes: { a, b, c: { ...a, role: "choose", from: ["a", "b"] } } })).toStartWith("answering a question");
  expect(stackPurpose({ nodes: { a, b, v: { ...a, role: "verdict", from: ["a", "b"] } } })).toStartWith("reviewing something that exists");
  // a graph that writes changes files, whoever judges it
  expect(stackPurpose({ nodes: { a: { ...a, tools: "write" }, b: { ...b, tools: "write" }, j: { ...a, role: "verify", from: ["a", "b"] } } })).toStartWith("changing the files");
});
