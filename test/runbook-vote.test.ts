import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dryRun, runbookLine } from "../src/cli/runbook-view.ts";
import type { ChatRequest, ChatResponse, Provider } from "../src/core/providers/provider.ts";
import { Router } from "../src/core/router.ts";
import { checkRunbook } from "../src/core/runbook/check.ts";
import { parseRunbook } from "../src/core/runbook/parser.ts";
import { readTape } from "../src/core/runbook/replay.ts";
import { mainArguments, RunbookRunner, type RunbookEvent } from "../src/core/runbook/run.ts";
import { Workspace } from "../src/core/tools.ts";
import { readTrace, Trace, type StoredEvent } from "../src/core/trace.ts";
import { ProviderError, type Config } from "../src/core/types.ts";
import type { Tape } from "../src/core/runbook/replay.ts";

const dir = mkdtempSync(join(tmpdir(), "kli-vote-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const base: Config = {
  locations: { laptop: { type: "machine", providers: { o: { type: "server", port: 1, model: "a" } } } },
  model: "laptop/o/a",
};

/** The models a vote names, declared at the top of main. */
const MODELS = `model a = "laptop/o/a"; model b = "laptop/o/b"; model c = "laptop/o/c"; model forte = "laptop/o/forte";`;

/** Each model's answer to a request: its name, and the whole request. */
type Answerer = (model: string, request: ChatRequest) => string;

const check = (source: string) => {
  const router = new Router(base, (name, cfg): Provider => ({ name, model: cfg.model, chat: async () => ({ text: "" }) }));
  return checkRunbook(parseRunbook(source, "t.runbook"), (ref) => router.target(ref).ref);
};
const problems = (source: string) => check(source).errors.map((e) => e.message);

async function run(source: string, answer: Answerer, o: { config?: Partial<Config>; replay?: Tape; sessions?: string } = {}) {
  const root = realpathSync(mkdtempSync(join(dir, "folder-")));
  const sessions = o.sessions ?? `${root}.sessions`;
  const config: Config = { ...base, sessions: { dir: sessions }, ...o.config };
  const calls: string[] = [];
  const router = new Router(config, (name, cfg): Provider => ({
    name,
    model: cfg.model,
    async chat(request) {
      calls.push(cfg.model!);
      if (cfg.model === "down") throw new ProviderError(name, "cannot connect");
      return { text: answer(cfg.model!, request), inputTokens: 10, outputTokens: 2 } as ChatResponse;
    },
  }));
  const checked = checkRunbook(parseRunbook(source, join(root, "t.runbook")), (ref) => router.target(ref).ref);
  if (checked.errors.length) throw checked.errors[0];
  const workspace = new Workspace(root);
  workspace.mode = "acceptEdits";
  workspace.alone = "no one is asked in this test";
  const trace = new Trace(sessions, { user: "test", surface: "run" }, true);
  const events: RunbookEvent[] = [];
  const runner = new RunbookRunner(checked, { router, trace, workspace, config, onEvent: (e) => events.push(e), ...(o.replay && { replay: o.replay }) });
  const r = await runner.run(mainArguments(checked.main!, {}), {});
  await workspace.close();
  return { r, events, calls, sessions, trace: readTrace(sessions, trace.id) };
}

/** a and b say yes, c says no: a majority of two in three. */
const twoToOne: Answerer = (model) => (model === "c" ? "no" : "yes");
const of = <T extends StoredEvent["type"]>(trace: StoredEvent[], type: T) => trace.filter((e): e is Extract<StoredEvent, { type: T }> => e.type === type);

test("?[a, b, c](\"…\") reads as a vote of its models, the text comes back whole, and the old {} form and a task's vote say how to write them", () => {
  const source = `text main() { ${MODELS} bool ok = ?[a, b,c]("Posso seguir?"); return "$ok"; }`;
  const p = parseRunbook(source);
  expect(p.tokens.map((t) => t.text).join("")).toBe(source);
  const marker = p.tokens.find((t) => t.kind === "ask")!;
  expect(marker.text).toBe("?[a, b,c]");
  expect(marker.voters?.map((v) => [v.name, source.slice(v.start, v.end)])).toEqual([["a", "a"], ["b", "b"], ["c", "c"]]);
  expect((check(source).points[0]!.marker as { voters?: string[] }).voters).toEqual(["a", "b", "c"]);
  expect(() => parseRunbook(`text main() { bool ok = ?[a, b]{ Posso? }; return ""; }`)).toThrow('write ?[a, b, c]("…")');
  expect(() => parseRunbook(`text main() { text t = ![a, b]("faça"); return t; }`)).toThrow("a vote is a question's");
  // ?? then a vote: the vote is the value when the first question gives none
  const after = parseRunbook(`text main() { bool ok = ?("ok?") ?? ?[a, b]("ok?"); return ""; }`);
  expect(after.tokens.filter((t) => t.kind === "ask").map((t) => t.text)).toEqual(["?", "?[a, b]"]);
});

test("the check: two models or more, each a model variable; only answers that can be the same; no orders, no sample(), no superpose", () => {
  expect(problems(`text main() { ${MODELS} bool ok = ?[a, b, c]("ok?"); return "$ok"; }`)).toEqual([]);
  expect(problems(`text main() { ${MODELS} bool ok = ?[a]("ok?"); return "$ok"; }`)).toEqual(['a vote is of two models or more: ?[a, b, c]("…")']);
  expect(problems(`text main() { ${MODELS} bool ok = ?[a, z]("ok?"); return "$ok"; }`)).toEqual(['?[a, z](…): z is not declared (model z = "location/provider/model";)']);
  expect(problems(`text main() { ${MODELS} int n = 3; bool ok = ?[a, n]("ok?"); return "$ok"; }`)).toEqual(["?[a, n](…): n is int, not a model"]);
  expect(problems(`text main() { ${MODELS} text t = ?[a, b]("Resuma."); return t; }`)[0]).toContain("a text is never quite the same twice");
  expect(problems(`struct R { text x; }; text main() { ${MODELS} R r = ?[a, b]("R?"); return r.x; }`)[0]).toContain("a JSON answer is never quite the same twice");
  expect(problems(`text main() { ${MODELS} list l = ["x", "y"]; text e = ?[a, b]("Qual?") from l orders 2; return e; }`)[0]).toContain("a vote goes in one order");
  expect(problems(`text main() { ${MODELS} list<bool> r = sample(?[a, b]("ok?"), 3); return ""; }`)[0]).toContain("sample() asks one model n times");
  expect(problems(`text main() { ${MODELS} superpose (?[a, b]("qual?")) { case "x": print("x"); case "y": print("y"); } collapse ?("qual?"); return ""; }`)[0]).toContain("a model, a vote, think");
  // a switch's cases, a number, a from list's item, a combination and a collapse's worlds can be voted
  expect(problems(`text main() { ${MODELS} switch (?[a, b, c]("Qual?")) { case "x": print("x"); case "y": print("y"); } int n = ?[a, b]("Quantos?"); list l = ["p", "q"]; text e = ?[a, b]("Qual?") from l; bool u; bool v; (u, v) = ?[a, b]("ambos?"); return "$n $e"; }`)).toEqual([]);
  expect(problems(`text main() { ${MODELS} superpose (?("qual?")) { case "x": print("x"); case "y": print("y"); } collapse ?[a, b, c]("qual fica?"); return ""; }`)).toEqual([]);
});

test("--dry says the vote's models and that it is a vote of how many", () => {
  // the models declared outside the functions, which --dry knows before anything runs
  const checked = check(`${MODELS} text main() { bool ok = ?[a, b, c]("Posso seguir?"); return "$ok"; }`);
  const point = checked.points[0]!;
  expect(point).toMatchObject({ voters: ["a", "b", "c"], who: "a, b, c", where: "once · a vote of 3" });
  const dry = dryRun(checked, "t.runbook", { model: "laptop/o/a", decide: "laptop/o/a" }, false);
  expect(dry).toContain('?[a, b, c]("Posso seguir?")');
  expect(dry).toContain("laptop/o/a, laptop/o/b, laptop/o/c");
  expect(dry).toContain("a vote of 3");
});

test("each model answers once, in order; the answer more than half gave is the value, p() its share, and the line counts every vote", async () => {
  const { r, events, calls, trace } = await run(`text main() { ${MODELS} bool ok = ?[a, b, c]("Posso seguir?"); return "$ok \${p(ok)}"; }`, twoToOne);
  expect(r).toMatchObject({ ok: true, value: "true 0.6666666666666666", inferences: 3 });
  expect(calls).toEqual(["a", "b", "c"]);
  expect(of(trace, "decide").map((e) => [e.model, e.value, e.vote])).toEqual([["laptop/o/a", true, [1, 3]], ["laptop/o/b", true, [2, 3]], ["laptop/o/c", false, [3, 3]]]);
  expect(of(trace, "vote")).toMatchObject([{ models: ["laptop/o/a", "laptop/o/b", "laptop/o/c"], answers: ["yes", "yes", "no"], value: "yes", share: 0.666667, line: 1 }]);
  expect(r.lines?.[0]).toMatchObject({ runs: 3, answers: { yes: 2, no: 1 } });
  const vote = events.find((e) => e.type === "vote")!;
  expect(runbookLine(vote, false)).toBe('  L1 ?("Posso seguir?") → yes · 2 of 3 votes');
  expect(runbookLine(events.find((e) => e.type === "decide")!, false)).toContain("vote 1/3");
  const all = await run(`text main() { ${MODELS} bool ok = ?[a, b, c]("Posso seguir?"); return "$ok"; }`, () => "yes");
  expect(runbookLine(all.events.find((e) => e.type === "vote")!, false)).toBe('  L1 ?("Posso seguir?") → yes · the 3 votes agreed');
});

test("without a majority the ?? value decides, and ?? ?forte(\"…\") asks a stronger model after the vote; without ??, the runbook stops with the votes", async () => {
  const split: Answerer = (model) => (model === "a" ? "yes" : model === "b" ? "no" : model === "forte" ? "no" : "hmm");
  const up = await run(`text main() { ${MODELS} bool ok = ?[a, b, c]("Posso seguir?") ?? ?forte("Posso seguir?"); return "$ok"; }`, split);
  expect(up.r).toMatchObject({ ok: true, value: "false", inferences: 4 });
  expect(up.calls).toEqual(["a", "b", "c", "c", "forte"]);
  // the votes, the vote without a majority, then the stronger model
  expect(up.trace.filter((e) => e.type === "decide" || e.type === "vote").map((e) => (e.type === "vote" ? `vote ${e.value ?? "-"} ${e.default ?? false}` : e.model))).toEqual(["laptop/o/a", "laptop/o/b", "laptop/o/c", "vote - true", "laptop/o/forte"]);
  expect(runbookLine(up.events.find((e) => e.type === "vote")!, false)).toBe('  L1 ?("Posso seguir?") → no majority of 3 (yes 1, no 1, ✕ 1) · the ?? decides');
  const value = await run(`text main() { ${MODELS} bool ok = ?[a, b]("Posso seguir?") ?? false; return "$ok"; }`, split);
  expect(value.r).toMatchObject({ ok: true, value: "false" });
  const stop = await run(`text main() { ${MODELS} bool ok = ?[a, b, c]("Posso seguir?"); return "$ok"; }`, split);
  expect(stop.r.ok).toBe(false);
  expect(stop.r.error?.message).toBe("no answer had a majority of the 3 models (laptop/o/a yes, laptop/o/b no, laptop/o/c gave no answer). With ?? after the marker, the runbook goes on: a value, or ?? ?strong(\"…\"), a stronger model's answer.");
  expect(stop.r.error?.at?.line).toBe(1);
  // in a switch, the stronger model is asked for one of the cases too
  const cases = await run(`text main() { ${MODELS} switch (?[a, b, c]("Qual?") ?? ?forte("Qual?")) { case "x": return "x"; case "y": return "y"; } return ""; }`, (model, request) => {
    if (model === "forte") return request.messages.at(-1)!.content.includes("x") && request.messages.at(-1)!.content.includes("y") ? "y" : "?";
    return model === "a" ? "x" : model === "b" ? "y" : "z";
  });
  expect(cases.r).toMatchObject({ ok: true, value: "y" });
});

test("a from list's vote gives the item; a vote of two needs both", async () => {
  const items = await run(`text main() { ${MODELS} list l = ["leia.md", "guia.md"]; text e = ?[a, b, c]("Qual arquivo?") from l; return e; }`, (model) => (model === "c" ? "leia.md" : "guia.md"));
  expect(items.r).toMatchObject({ ok: true, value: "guia.md" });
  const two = await run(`text main() { ${MODELS} bool ok = ?[a, b]("ok?") ?? false; return "$ok"; }`, (model) => (model === "a" ? "yes" : "no"));
  expect(two.r).toMatchObject({ ok: true, value: "false" });
  expect(of(two.trace, "vote")[0]).toMatchObject({ answers: ["yes", "no"], share: 0, default: true });
});

test("a model of the vote that fails is answered by the fallback, never by a model that is voting", async () => {
  const source = `text main() { model a = "laptop/o/a"; model b = "laptop/o/b"; model d = "laptop/o/down"; bool ok = ?[a, b, d]("ok?"); return "$ok"; }`;
  const { r, trace, calls } = await run(source, (model) => (model === "z" ? "no" : "yes"), { config: { fallback: { models: ["laptop/o/a", "laptop/o/z"], effort: true } } });
  expect(r).toMatchObject({ ok: true, value: "true" });
  expect(calls).toEqual(["a", "b", "down", "z"]);
  expect(of(trace, "decide")[2]).toMatchObject({ model: "laptop/o/z", fallbackOf: "laptop/o/down", value: false, vote: [3, 3] });
  expect(of(trace, "vote")[0]).toMatchObject({ models: ["laptop/o/a", "laptop/o/b", "laptop/o/z"], answers: ["yes", "yes", "no"] });
});

test("a replay gives the votes back, in order, without asking", async () => {
  const source = `text main() { ${MODELS} bool ok = ?[a, b, c]("Posso seguir?") ?? ?forte("Posso seguir?"); return "$ok"; }`;
  const first = await run(source, twoToOne);
  const tape = readTape(first.sessions, { file: "t.runbook" });
  if ("problem" in tape) throw new Error(tape.problem);
  const again = await run(source, twoToOne, { replay: tape, sessions: first.sessions });
  expect(again.r).toMatchObject({ ok: true, value: "true", inferences: 0, replayed: { steps: 3 } });
  expect(again.calls).toEqual([]);
  expect(of(again.trace, "vote")[0]).toMatchObject({ answers: ["yes", "yes", "no"], value: "yes" });
});
