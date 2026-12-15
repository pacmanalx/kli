import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "../src/cli/args.ts";
import { runbookFooter, runbookLine } from "../src/cli/runbook-view.ts";
import type { ChatRequest, ChatResponse, Provider } from "../src/core/providers/provider.ts";
import { Router } from "../src/core/router.ts";
import { checkRunbook } from "../src/core/runbook/check.ts";
import { parseRunbook } from "../src/core/runbook/parser.ts";
import { readTape, TAPE, type Tape } from "../src/core/runbook/replay.ts";
import { entropySource, mainArguments, RunbookRunner, solverOf, type RunbookEvent } from "../src/core/runbook/run.ts";
import { Workspace, type PermissionMode } from "../src/core/tools.ts";
import { readTrace, Trace } from "../src/core/trace.ts";
import { shellQuote } from "../src/core/tunnels.ts";
import type { Config } from "../src/core/types.ts";
import { fakeRfentropy, SEED } from "./fixtures/fake-rfentropy.ts";

const dir = mkdtempSync(join(tmpdir(), "kli-replay-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const SOLVER = `${shellQuote(process.execPath)} ${shellQuote(join(import.meta.dir, "fixtures", "fake-solver.ts"))}`;
const base: Config = {
  locations: { laptop: { type: "machine", providers: { o: { type: "server", port: 1, model: "big" }, p: { type: "server", port: 2, model: "small" } } } },
  model: "laptop/o/big",
  solvers: { fake: { command: SOLVER } },
};

/** The model's answer to each request: its name, and the last thing it was asked. */
type Answerer = (model: string, last: string, request: ChatRequest) => string | (Partial<ChatResponse> & { text: string });

/** A folder for a run and its replays, with its own sessions. */
function place(files: Record<string, string> = {}) {
  const root = realpathSync(mkdtempSync(join(dir, "folder-")));
  // the sessions next to the folder, not in it: a superpose copies the folder
  const sessions = `${root}.sessions`;
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  return { root, sessions };
}

interface Options {
  mode?: PermissionMode;
  replay?: Tape;
  signal?: AbortSignal;
  /** The runbooks #include "x.runbook" finds, by path. */
  runbooks?: Record<string, string>;
  config?: Partial<Config>;
  /** The trace keeps the content (the config's sessions.content). */
  content?: boolean;
  /** -m. */
  model?: string;
}

async function run(at: { root: string; sessions: string }, source: string, answer: Answerer, o: Options = {}) {
  const config: Config = { ...base, sessions: { dir: at.sessions }, ...o.config };
  const calls: { model: string; last: string }[] = [];
  const router = new Router(config, (name, cfg): Provider => ({
    name,
    model: cfg.model,
    async chat(request) {
      const last = request.messages.at(-1)!.content;
      calls.push({ model: cfg.model, last });
      const a = answer(cfg.model, last, request);
      const seed = request.seed !== undefined ? { seed: request.seed } : {};
      return typeof a === "string" ? { text: a, inputTokens: 10, outputTokens: 2, ...seed } : { outputTokens: 2, ...a, inputTokens: 10, ...seed };
    },
  }));
  const resolve = (ref: string) => router.target(ref).ref;
  const options = {
    solver: (name: string) => void solverOf(config, name),
    entropy: (name: string) => void entropySource(config, name),
    ...(o.runbooks && { runbook: (path: string) => (o.runbooks![path] !== undefined ? { file: path, source: o.runbooks![path]! } : undefined) }),
  };
  const checked = checkRunbook(parseRunbook(source, join(at.root, "t.runbook")), resolve, options);
  if (checked.errors.length) throw checked.errors[0];
  const workspace = new Workspace(at.root);
  workspace.mode = o.mode ?? "acceptEdits";
  workspace.alone = "no one is asked in this test";
  // the commands that write in the folder are allowed: what matters is whether they run again
  workspace.ask = async () => "yes";
  const trace = new Trace(at.sessions, { user: "test", surface: "run" }, o.content ?? true);
  const events: RunbookEvent[] = [];
  const runner = new RunbookRunner(checked, { router, trace, workspace, config, onEvent: (e) => events.push(e), signal: o.signal, check: { resolve, options }, ...(o.replay && { replay: o.replay }), ...(o.model && { model: o.model }) });
  const r = await runner.run(mainArguments(checked.main!, {}), {});
  await workspace.close();
  return { r, events, calls, session: trace.id, trace: readTrace(at.sessions, trace.id) };
}

/** The run of t.runbook to follow, from the sessions of the folder. */
function tapeOf(at: { sessions: string }, session?: string): Tape {
  const t = readTape(at.sessions, { file: "t.runbook", ...(session && { session }) });
  if ("problem" in t) throw new Error(t.problem);
  return t;
}

const yes: Answerer = (_, last) => (last.includes("<format>") ? "yes" : "Uma nota curta.");

test("a replay gives every step back: no model is asked, the value is the same, and what changed the folder is not done again", async () => {
  const at = place();
  const source = `text main() {
    bool ok = ?("Posso seguir?");
    text nota = !("escreva uma nota curta");
    write("saida.txt", nota);
    append("log.txt", "uma vez\\n");
    x = bash("echo feito >> feito.txt");
    return "$ok $nota \${x.code}";
}`;
  const first = await run(at, source, yes);
  expect(first.r).toMatchObject({ ok: true, value: "true Uma nota curta. 0", inferences: 2 });
  expect(first.calls).toHaveLength(2);
  // what the trace keeps for a replay: the form, the answers, the task's last message, the command's output
  expect(first.trace.find((e) => e.type === "runbook" && e.phase === "start")).toMatchObject({ tape: TAPE });
  expect(first.trace.find((e) => e.type === "decide")).toMatchObject({ replay: { model: "laptop/o/big", value: true } });
  expect(first.trace.find((e) => e.type === "task")).toMatchObject({ replay: { model: "laptop/o/big", text: "Uma nota curta." } });
  expect(first.trace.find((e) => e.type === "tool" && e.name === "Bash")).toMatchObject({ replay: { key: "echo feito >> feito.txt", code: 0, out: "" } });

  // the file the run wrote was taken away: a replay does not write it again (what changed the folder happened)
  unlinkSync(join(at.root, "saida.txt"));
  const again = await run(at, source, () => {
    throw new Error("no model is asked in a replay");
  }, { replay: tapeOf(at) });
  expect(again.r).toMatchObject({ ok: true, value: "true Uma nota curta. 0", inferences: 0, replayed: { session: first.session, steps: 5 } });
  expect(again.r.replayed!.ended).toBeUndefined();
  // an answer given back is not a new one: the line's measures keep only what models answered
  expect(again.r.lines).toEqual([]);
  expect(again.calls).toEqual([]);
  expect(existsSync(join(at.root, "saida.txt"))).toBe(false);
  expect(readFileSync(join(at.root, "log.txt"), "utf8")).toBe("uma vez\n");
  expect(readFileSync(join(at.root, "feito.txt"), "utf8")).toBe("feito\n");
  // each step says it came back, on screen and in the trace
  expect(again.events.filter((e) => e.type !== "loop").map((e) => [e.type, "replayed" in e && e.replayed])).toEqual([
    ["decide", true], ["task", true], ["tool", true], ["tool", true], ["tool", true],
  ]);
  expect(again.trace.find((e) => e.type === "runbook" && e.phase === "start")).toMatchObject({ replays: first.session, tape: TAPE });
  expect(again.trace.find((e) => e.type === "runbook" && e.phase === "end")).toMatchObject({ ok: true, replayed: 5 });
  expect(again.trace.filter((e) => e.type === "decide" || e.type === "task" || e.type === "tool").every((e) => "replayed" in e && e.replayed)).toBe(true);
  expect(runbookLine(again.events[0]!, false)).toBe('  L2 ?("Posso seguir?") → yes · big · ↺ replayed');
  expect(runbookFooter("t", again.r, again.session, false)).toContain(`5 steps replayed from ${first.session}, to the end`);

  // the replay's trace is a run too: it replays as well
  const twice = await run(at, source, () => {
    throw new Error("no model");
  }, { replay: tapeOf(at, again.session) });
  expect(twice.r).toMatchObject({ ok: true, value: "true Uma nota curta. 0", replayed: { session: again.session, steps: 5 } });
});

test("the first step that is not the run's ends the replay there, and from there on it runs: a question whose text changed, another model", async () => {
  const at = place();
  const source = 'text main() {\n    bool a = ?("Primeira?");\n    bool b = ?("Segunda?");\n    bool c = ?("Terceira?");\n    return "$a $b $c";\n}';
  await run(at, source, () => "yes");
  const changed = await run(at, source.replace("Segunda?", "Segunda, agora outra?"), () => "no", { replay: tapeOf(at) });
  expect(changed.r).toMatchObject({ ok: true, value: "true false false", inferences: 2 });
  expect(changed.calls.map((c) => c.last.includes("Segunda, agora outra?") || c.last.includes("Terceira?"))).toEqual([true, true]);
  const why = "the question is not the one the run asked: a value in it or its text changed";
  expect(changed.r.replayed).toMatchObject({ steps: 1, ended: { line: 3, why } });
  expect(changed.events.map((e) => e.type)).toEqual(["decide", "replay", "decide", "decide"]);
  expect(runbookLine(changed.events[1]!, false)).toBe(`  L3 ↺ the replay ends after 1 step: ${why} · from here on it runs`);
  expect(changed.trace.find((e) => e.type === "replay")).toMatchObject({ runbook: "t", line: 3, replayed: 1, why });

  // the same question to another model is another step
  const other = await run(at, source.replace("text main() {", 'text main() {\n    env.decide = "laptop/p/small";'), () => "no", { replay: tapeOf(at) });
  expect(other.r.replayed).toMatchObject({ steps: 0, ended: { line: 3, why: "it asks laptop/p/small, and the run it replays asked laptop/o/big" } });
  expect(other.calls.map((c) => c.model)).toEqual(["small", "small", "small"]);
});

test("what only reads runs again: a file read that changed changes the next question, and the replay ends there", async () => {
  const at = place({ "entrada.txt": "versão 1" });
  const source = 'text main() {\n    text t = read("entrada.txt");\n    bool ok = ?("O texto $t está certo?");\n    return "$ok";\n}';
  await run(at, source, () => "yes");
  const same = await run(at, source, () => "no", { replay: tapeOf(at) });
  expect(same.r).toMatchObject({ value: "true", inferences: 0, replayed: { steps: 1 } });
  writeFileSync(join(at.root, "entrada.txt"), "versão 2");
  const read = await run(at, source, () => "no", { replay: tapeOf(at) });
  expect(read.r).toMatchObject({ value: "false", inferences: 1, replayed: { steps: 0, ended: { line: 3 } } });
});

test("after Esc, a replay gives back what the run did and runs the rest; a step the run stopped on is done again", async () => {
  const at = place();
  const source = 'text main() {\n    bool a = ?("Primeira?");\n    int n = ?("Quantos?");\n    bool c = ?("Terceira?");\n    return "$a $n $c";\n}';
  const controller = new AbortController();
  // Esc while the model answers: a provider stops with the request, and the question leaves no decision
  const stopped = await run(at, source, (_, last) => {
    if (!last.includes("Quantos?")) return "yes";
    controller.abort();
    throw new Error("interrupted");
  }, { signal: controller.signal });
  expect(stopped.r).toMatchObject({ ok: false, interrupted: true });
  const resumed = await run(at, source, (_, last) => (last.includes("Quantos?") ? "4" : "no"), { replay: tapeOf(at) });
  expect(resumed.r).toMatchObject({ ok: true, replayed: { steps: 1, ended: { line: 3, why: "the trace ends here: the run it replays stopped before" } } });
  expect(resumed.r.value).toBe("true 4 false");

  // a run that stopped on an error: its last step, the question with no answer, is asked again
  const failing = place();
  const failed = await run(failing, source, (_, __, request) => (request.messages.some((m) => m.content.includes("Quantos?")) ? "muitos" : "yes"));
  expect(failed.r.error?.at?.line).toBe(3);
  const fixed = await run(failing, source, (_, last) => (last.includes("Quantos?") ? "4" : "yes"), { replay: tapeOf(failing) });
  expect(fixed.r).toMatchObject({ ok: true, value: "true 4 true", inferences: 2 });
  expect(fixed.r.replayed).toMatchObject({ steps: 1, ended: { line: 3, why: 'the run it replays stopped here: not in the format asked: "muitos"' } });
});

test("a command and a check() that Esc cut are not done: the replay runs them again, whole", async () => {
  const cut = async (files: Record<string, string>, call: string, left: string) => {
    const at = place(files);
    const source = `text main() {\n    append("antes.txt", "1");\n    r = ${call};\n    return "\${r.code}";\n}`;
    const esc = new AbortController();
    // Esc once the command is at work: its first file is there
    const watch = setInterval(() => existsSync(join(at.root, "comecou")) && esc.abort(), 10);
    const stopped = await run(at, source, () => "", { mode: "acceptEdits", signal: esc.signal });
    clearInterval(watch);
    expect(stopped.r).toMatchObject({ ok: false, interrupted: true });
    expect(existsSync(join(at.root, left))).toBe(false);
    writeFileSync(join(at.root, "rapido"), "");
    const resumed = await run(at, source, () => "", { mode: "acceptEdits", replay: tapeOf(at) });
    expect(resumed.r).toMatchObject({ ok: true, value: "0", replayed: { steps: 1, ended: { line: 3, why: expect.stringMatching(/^the run it replays stopped here: stopped · \d lines$/) } } });
    expect(existsSync(join(at.root, left))).toBe(true);
    // what was done before it is not done twice
    expect(readFileSync(join(at.root, "antes.txt"), "utf8")).toBe("1");
  };
  const work = "touch comecou; test -e rapido || sleep 20; touch acabou";
  await cut({}, `bash("${work}")`, "acabou");
  await cut({ "package.json": JSON.stringify({ scripts: { test: "bash t.sh" } }), "t.sh": work }, "check()", "acabou");
}, 20_000);

test("a ?? value the run used comes back as it was, and the draws and the seeds are the run's", async () => {
  const at = place();
  const source = `text main() {
    env.temperature = 0.7;
    int n = ?("Quantos?") ?? 7;
    text cor = pick(["azul", "verde", "vermelho", "amarelo", "roxo", "cinza"]);
    text r = ?("Uma palavra para $cor");
    num x = random();
    return "$n $cor $r $x";
}`;
  const first = await run(at, source, (_, __, request) => (request.messages.some((m) => m.content.includes("Quantos?")) ? "muitos" : `palavra-${request.seed}`));
  expect(first.r).toMatchObject({ ok: true, draws: 2 });
  const again = await run(at, source, () => {
    throw new Error("no model");
  }, { replay: tapeOf(at) });
  expect(again.r).toMatchObject({ ok: true, value: first.r.value, seed: first.r.seed, draws: first.r.draws, seeded: first.r.seeded, inferences: 0 });
  expect(again.trace.find((e) => e.type === "decide")).toMatchObject({ default: true, replayed: true });
});

test("a runbook this one includes follows the same replay, and so do a solver and a physical pulse: none runs again", async () => {
  const at = place();
  const source = `#include "filho.runbook"
struct Plano { text status; list<int> solution; num objective; };
text main() {
    env.seed = pulse("lab");
    text r = filho();
    Plano p = solve("fake", json("{\\"acao\\": \\"sum\\", \\"items\\": [3, 1, 2]}"));
    bool b = ?("E agora?");
    return "$r \${p.objective} $b \${pick([1, 2, 3, 4, 5, 6])}";
}`;
  const runbooks = { "filho.runbook": 'text main() {\n    bool a = ?("No filho?");\n    return "$a";\n}' };
  const rf = fakeRfentropy();
  let first;
  try {
    first = await run(at, source, () => "yes", { runbooks, config: { entropy: { lab: { url: rf.url } } } });
  } finally {
    rf.stop();
  }
  expect(first.r).toMatchObject({ ok: true, seed: SEED });
  // the physical source is gone: the replay takes its pulse from the trace
  const again = await run(at, source, () => {
    throw new Error("no model");
  }, { runbooks, replay: tapeOf(at), config: { entropy: { lab: { url: "http://127.0.0.1:9" } } } });
  expect(again.r).toMatchObject({ ok: true, value: first.r.value, seed: SEED, inferences: 0, replayed: { steps: 4 } });
  expect(again.trace.find((e) => e.type === "decide" && e.runbook === "filho")).toMatchObject({ line: 2, replayed: true });
  expect(again.trace.find((e) => e.type === "solve")).toMatchObject({ replayed: true, ms: 0, status: "optimal", objective: 6 });
  expect(again.trace.find((e) => e.type === "pulse")).toMatchObject({ replayed: true, output: SEED });
});

test("a replay gives back a pulse whose source gave no seed, and the ?? decides as it did: the source that answers now is not asked", async () => {
  const at = place();
  const source = 'text main() {\n    env.seed = pulse("lab") ?? pulse("system");\n    return "${pick([1, 2, 3, 4, 5, 6])} ${pick([1, 2, 3, 4, 5, 6])}";\n}';
  const sick = fakeRfentropy({ sick: true });
  let first;
  try {
    first = await run(at, source, () => "", { config: { entropy: { lab: { url: sick.url } } } });
  } finally {
    sick.stop();
  }
  expect(first.r.ok).toBe(true);
  const seed = first.r.seed!;
  expect(first.trace.findLast((e) => e.type === "pulse")).toMatchObject({ source: "system", output: seed });
  // the source is healthy now: the replay still takes the failure and the generator's seed from the trace
  const rf = fakeRfentropy();
  try {
    const again = await run(at, source, () => "", { replay: tapeOf(at), config: { entropy: { lab: { url: rf.url } } } });
    expect(again.r).toMatchObject({ ok: true, value: first.r.value, seed, replayed: { steps: 2 } });
    expect(again.trace.filter((e) => e.type === "pulse").map((e) => ("failed" in e ? "failed" : e.source))).toEqual(["failed", "system"]);
    expect(again.trace.filter((e) => e.type === "pulse").every((e) => e.replayed)).toBe(true);
    expect(again.events.flatMap((e) => (e.type === "tool" ? [[e.label, e.ok, e.replayed]] : []))).toEqual([["Pulse(lab)", false, true], ["Pulse(system)", true, true]]);
  } finally {
    rf.stop();
  }
});

test("a superpose whose worlds change the folder ends the replay: the trace does not keep their copies", async () => {
  const at = place();
  const source = `text main() {
    bool a = ?("Começo?");
    superpose (?("Onde anoto?")) {
        case "a": !("anote em a.txt");
        case "b": !("anote em b.txt");
    } collapse ?("Qual ficou certo?");
    return read("a.txt");
}`;
  const worker: Answerer = (_, last, request) =>
    !request.tools ? (last.includes("Começo?") ? "yes" : "a")
    : request.messages.at(-1)!.role === "tool" ? "Anotei."
    : { text: "", toolCalls: [{ id: "c1", name: "Write", input: { file_path: last.includes("a.txt") ? "a.txt" : "b.txt", content: "linha\n" } }] };
  const first = await run(at, source, worker);
  expect(first.r).toMatchObject({ ok: true, value: "linha\n" });
  rmSync(join(at.root, "a.txt"));
  const again = await run(at, source, worker, { replay: tapeOf(at) });
  expect(again.r).toMatchObject({ ok: true, value: "linha\n", replayed: { steps: 1, ended: { line: 3, why: "a superpose whose worlds change the folder runs them again: the trace does not keep their copies" } } });
});

test("the run to follow: the file's last run in the latest sessions, or its run in a session given by the start of its id; what cannot be followed is said", async () => {
  const at = place();
  const source = 'text main() {\n    bool a = ?("Primeira?");\n    return "$a";\n}';
  const one = await run(at, source, () => "yes");
  // the latest session is the one written last: a file's clock on Linux moves in ticks of a few milliseconds, and two
  // runs in one tick would tie (then the id's random end decides), so the first one is made a minute older
  const before = new Date(Date.now() - 60_000);
  utimesSync(join(at.sessions, `${one.session}.jsonl`), before, before);
  const two = await run(at, source, () => "no");
  expect(tapeOf(at).session).toBe(two.session);
  expect(tapeOf(at, one.session.slice(0, 18)).session).toBe(one.session);
  expect(tapeOf(at)).toMatchObject({ name: "t", file: "t.runbook", args: {}, given: false, seed: two.r.seed });
  expect(readTape(at.sessions, { file: "outro.runbook" })).toEqual({ problem: "no run of outro.runbook in the latest sessions (kli sessions lists them)" });
  expect(readTape(at.sessions, { session: "20990101-000000" })).toEqual({ problem: `no session 20990101-000000 in ${at.sessions} (kli sessions lists them)` });
  // -m goes into the run's start, and a replay asks it again
  const named = await run(at, source, () => "yes", { model: "laptop/p/small" });
  expect(tapeOf(at, named.session).model).toBe("laptop/p/small");

  // a trace that keeps no content cannot be compared with
  const hidden = place();
  const h = await run(hidden, source, () => "yes", { content: false });
  expect(h.trace.find((e) => e.type === "decide")).not.toHaveProperty("replay");
  expect(readTape(hidden.sessions, { file: "t.runbook" })).toEqual({ problem: `the trace of ${h.session} keeps no content (the config's "sessions": { "content": false }), and a replay compares each question with the one the run asked` });

  // a run from before the replay, and two runs at once in one session (one in the background)
  const old = place();
  mkdirSync(old.sessions, { recursive: true });
  const ev = (o: object) => JSON.stringify({ ts: "2026-12-01T10:00:00Z", session: "20261201-100000-aaaa", ...o });
  writeFileSync(join(old.sessions, "20261201-100000-aaaa.jsonl"), [ev({ type: "runbook", name: "t", phase: "start", file: "t.runbook", seed: "a".repeat(64), runbook: "t" })].join("\n") + "\n");
  expect(readTape(old.sessions, { file: "t.runbook" })).toEqual({ problem: "the run of t.runbook in 20261201-100000-aaaa is from before Kli 0.23.0: its trace does not keep what a replay gives back (a task's last message, what a command printed)" });
  writeFileSync(
    join(old.sessions, "20261201-110000-bbbb.jsonl"),
    [
      ev({ type: "runbook", name: "t", phase: "start", file: "t.runbook", seed: "a".repeat(64), tape: 1, runbook: "t" }),
      ev({ type: "runbook", name: "u", phase: "start", file: "u.runbook", seed: "b".repeat(64), tape: 1, runbook: "u" }),
      ev({ type: "runbook", name: "u", phase: "end", ok: true, runbook: "u" }),
      ev({ type: "runbook", name: "t", phase: "end", ok: true, runbook: "t" }),
    ].join("\n") + "\n",
  );
  expect(readTape(old.sessions, { file: "t.runbook", session: "20261201-110000" })).toEqual({ problem: "the session 20261201-110000-bbbb ran another runbook while this one ran (one in the background), and their steps cannot be told apart" });
});

test("kli run --replay: the runbook's last run, or a session's; the session is optional and only a word that looks like one", () => {
  expect(parseArgs(["run", "x.runbook", "--replay"])).toMatchObject({ command: "run", id: "x.runbook", replay: {} });
  expect(parseArgs(["run", "x.runbook", "--replay", "20261206-143512-a1b2", "quem=Ana"])).toMatchObject({ command: "run", id: "x.runbook", replay: { session: "20261206-143512-a1b2" }, vars: { quem: "Ana" } });
  expect(parseArgs(["run", "x.runbook", "--replay", "quem=Ana"])).toMatchObject({ replay: {}, vars: { quem: "Ana" } });
  expect(parseArgs(["run", "--replay", "20261206-1435"])).toMatchObject({ command: "run", id: undefined, replay: { session: "20261206-1435" } });
  expect(parseArgs(["run", "--replay=20261206-1435", "quem=Ana"])).toMatchObject({ command: "run", replay: { session: "20261206-1435" }, vars: { quem: "Ana" } });
  expect(() => parseArgs(["run", "--replay"])).toThrow("--replay needs the runbook or the session of the run: kli run x.runbook --replay (its last run), or kli run --replay 20261206-143512-a1b2");
  expect(() => parseArgs(["run", "x.runbook", "--replay", "--seed", "a".repeat(64)])).toThrow("--seed does not go with --replay: a replay runs from the seed of the run it follows");
  expect(() => parseArgs(["run", "--dry", "x.runbook", "--replay"])).toThrow("--dry does not go with --replay");
  expect(() => parseArgs(["--replay", "oi"])).toThrow("--replay goes with kli run: kli run x.runbook --replay");
  expect(() => parseArgs(["prereg", "x.runbook", "--pulse", "14:00", "--replay"])).toThrow("--replay goes with kli run");
});
