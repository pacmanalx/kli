import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dryRun, runbookLine } from "../src/cli/runbook-view.ts";
import { validateConfig } from "../src/core/config.ts";
import { runIn } from "../src/core/copies.ts";
import { Fence } from "../src/core/fence.ts";
import type { Provider } from "../src/core/providers/provider.ts";
import { Router } from "../src/core/router.ts";
import { below, numbers, REQUEST_SEEDS } from "../src/core/runbook/chance.ts";
import { checkRunbook } from "../src/core/runbook/check.ts";
import { parseRunbook } from "../src/core/runbook/parser.ts";
import { mainArguments, RunbookRunner, solverOf, type RunbookEvent } from "../src/core/runbook/run.ts";
import { readSolution, runSolver, solverFence } from "../src/core/runbook/solve.ts";
import { Workspace, type PermissionMode } from "../src/core/tools.ts";
import { readTrace, Trace } from "../src/core/trace.ts";
import { shellQuote } from "../src/core/tunnels.ts";
import type { Config } from "../src/core/types.ts";

const dir = mkdtempSync(join(tmpdir(), "kli-solve-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The fake solver (test/fixtures/fake-solver.ts), as a person would name it in the config: a command line. */
const SOLVER = `${shellQuote(process.execPath)} ${shellQuote(join(import.meta.dir, "fixtures", "fake-solver.ts"))}`;
const config: Config = {
  locations: { laptop: { type: "machine", providers: { o: { type: "server", port: 1, model: "big" } } } },
  model: "laptop/o/big",
  sessions: { dir: join(dir, "sessions") },
  solvers: { fake: { command: SOLVER } },
};

function check(source: string) {
  const router = new Router(config, (name, cfg): Provider => ({
    name,
    model: cfg.model,
    async chat() {
      throw new Error("no model is asked in these tests");
    },
  }));
  const resolve = (ref: string) => router.target(ref).ref;
  const options = { solver: (name: string) => void solverOf(config, name) };
  return { checked: checkRunbook(parseRunbook(source, "t.runbook"), resolve, options), router, resolve, options };
}

async function run(source: string, o: { mode?: PermissionMode; seed?: string; signal?: AbortSignal } = {}) {
  const { checked, router, resolve, options } = check(source);
  if (checked.errors.length) throw checked.errors[0];
  const folder = realpathSync(mkdtempSync(join(dir, "folder-")));
  const workspace = new Workspace(folder);
  workspace.mode = o.mode ?? "default";
  workspace.alone = "no one is asked in this test";
  const trace = new Trace(join(dir, "sessions"), { user: "test", surface: "run" });
  const events: RunbookEvent[] = [];
  const runner = new RunbookRunner(checked, { router, trace, workspace, config, onEvent: (e) => events.push(e), signal: o.signal, check: { resolve, options }, ...(o.seed && { seed: o.seed }) });
  const r = await runner.run(mainArguments(checked.main!, {}), {});
  return { r, events, folder, trace: readTrace(join(dir, "sessions"), trace.id) };
}

const PLANO = `struct Problema { text acao; list<int> items; text path; };
struct Plano { text status; list<int> solution; num objective; list<text> conflict; };
`;
const solving = (acao: string, place = "Plano h", tail = "return len(h.conflict);") => `${PLANO}
int main() {
    Problema p;
    p.acao = "${acao}";
    p.items = [3, 1, 2];
    ${place} = solve("fake", p, 30s);
    ${tail}
}`;

test("slice 6, part 3: the config names a solver and its command; a runbook calls it by name, and the check says what is wrong", () => {
  expect(() => validateConfig({ ...config, solvers: { "a b": { command: "x" }, vazio: { command: " " } } } as Config)).toThrow(
    /solver "a b": use letters, digits, dot, dash or underscore\n {2}- solver "vazio": "command" is the command line that runs it, as "python3 ~\/solvers\/horario.py"/,
  );
  expect(() => validateConfig({ ...config, solvers: [] } as unknown as Config)).toThrow(/"solvers" is an object: name → \{ "command": "…" \}/);
  const errors = (source: string) => check(source).checked.errors.map((e) => `${e.at!.line}: ${e.message}`);
  expect(
    errors(`int main() {
    model m = "laptop/o/big";
    x = solve("horario", 1);
    y = solve(3, 1);
    z = solve("fake", m);
    w = solve("fake", 1, "muito");
    v = solve("fake");
    return 0;
}`),
  ).toEqual([
    '3: solve() takes a solver the config names in "solvers" (fake), not "horario"',
    '4: solve() takes the name of a solver of the config\'s "solvers" first, and 3 is int',
    "5: solve() sends the problem to the solver as JSON, and m is a model",
    "6: solve()'s third argument is the solver's time limit, as 30s or 5min, and \"muito\" is text",
    "7: solve() takes 2 to 3 arguments, not 1",
  ]);
  expect(() => solverOf({ ...config, solvers: undefined }, "horario")).toThrow('solve() takes a solver the config names in "solvers", as "horario": { "command": "python3 ~/solvers/horario.py" }');
  // a name that comes as it runs is checked then
  expect(check(`int main(text s = "fake") { x = solve(s, 1); return 0; }`).checked.solvers).toEqual(new Set([""]));
});

test("slice 6, part 3: solve() sends the problem, a seed from the run's and the limit; the answer is read as the place's struct, the contract's fields it left out at their zero", async () => {
  const seed = "ab".repeat(32);
  const source = solving("sum", "Plano h", "print(\"${h.solution}\");\n    return h.objective * 10 + len(h.conflict);");
  const { r, events, trace } = await run(source, { seed });
  expect(r.ok).toBe(true);
  // 1 + 2 + 3, and no conflict: the solver gave none, so the struct's list is empty
  expect(r.value).toBe(60);
  expect(events.find((e) => e.type === "print")).toMatchObject({ text: "1, 2, 3" });
  // the seed of the place, as a question's first request takes it: "seed:<runbook>:<line>:<column>:<k>:0"
  const line = source.split("\n").findIndex((l) => l.includes("solve(")) + 1;
  const col = source.split("\n")[line - 1]!.indexOf("solve(") + 1;
  const want = below(REQUEST_SEEDS, numbers(seed, `seed:t:${line}:${col}:1`));
  const solved = trace.find((e) => e.type === "solve")!;
  expect(solved).toMatchObject({ type: "solve", line, solver: "fake", command: SOLVER, seed: want, limit: 30_000, code: 0, status: "optimal", objective: 6 });
  // exactly what went to it and what came back: enough to check the plan, and to run the solver again
  expect(solved.type === "solve" && JSON.parse(solved.input)).toEqual({ problem: { acao: "sum", items: [3, 1, 2], path: "" }, seed: want, limit: 30_000 });
  expect(solved.type === "solve" && JSON.parse(solved.output)).toMatchObject({ status: "OPTIMAL", objective: 6, extra: "left out" });
  const tool = events.find((e) => e.type === "tool")!;
  expect(tool).toMatchObject({ type: "tool", line, label: "Solve(fake)", ok: true });
  expect(tool.type === "tool" && tool.summary).toMatch(new RegExp(`^optimal · objective 6 · seed ${want} · \\d+\\.\\ds$`));
  expect(runbookLine(tool, false)).toContain(`Solve(fake)`);
  // the seed was used: the end says it, for --seed
  expect(r.seeded).toBe(1);
  // the same seed, the same input: a run repeats
  const again = await run(source, { seed });
  expect(again.trace.find((e) => e.type === "solve")).toMatchObject({ seed: want });
});

test("slice 6, part 3: infeasible is an answer, with the conflict and no solution; a place without a type takes the answer as it came", async () => {
  const { r } = await run(solving("infeasible", "Plano h", 'if (h.status == "infeasible") return len(h.conflict) * 10 + len(h.solution);\n    return -1;'));
  expect(r).toMatchObject({ ok: true, value: 20 });
  // without a type, the fields are the solver's, and the status in lower case
  const free = await run(solving("infeasible", "x", "return len(x.conflict);"));
  expect(free.r).toMatchObject({ ok: true, value: 2 });
  // the problem is any value: one read from a JSON file goes as it is
  const echo = await run(`struct Eco { text status; text solution; };
text main() {
    Eco e = solve("fake", json("{\\"acao\\": \\"echo\\", \\"n\\": [1, 2]}"), 2s);
    return e.solution;
}`);
  expect(echo.r.ok).toBe(true);
  expect(JSON.parse(echo.r.value as string)).toEqual({ problem: { acao: "echo", n: [1, 2] }, seed: expect.any(Number), limit: 2000 });
});

test("slice 6, part 3: a solver that fails, writes no JSON or says another status stops the runbook at the line with what it said", async () => {
  const crash = await run(solving("crash"));
  expect(crash.r.ok).toBe(false);
  expect(crash.r.error?.message).toBe('solve("fake"): fake it ended with 3: no license for this solver');
  expect(crash.events.find((e) => e.type === "tool")).toMatchObject({ label: "Solve(fake)", ok: false });
  expect(crash.trace.find((e) => e.type === "solve")).toMatchObject({ code: 3, error: "fake it ended with 3: no license for this solver", errors: "no license for this solver" });
  const junk = await run(solving("junk"));
  expect(junk.r.error?.message).toBe('solve("fake"): the solver\'s output is not JSON (Solving...\nDone.): it answers with one JSON object, and writes anything else (its log) on its errors');
  const status = await run(solving("status"));
  expect(status.r.error?.message).toBe('solve("fake"): the solver\'s status is "unknown": it is one of optimal, feasible, infeasible, limit');
  expect(readSolution("")).toEqual({ problem: 'the solver wrote nothing on its output: it answers with one JSON object, as {"status": "optimal", "solution": …}' });
  expect(readSolution("[1]")).toMatchObject({ problem: expect.stringContaining("is not an object") });
  expect(readSolution('{"status": "Limit", "solution": null}')).toEqual({ value: { status: "limit", solution: null } });
});

const where = (path: string) => `struct Lugar { text status; list<text> solution; };
struct Problema { text acao; text path; };
list<text> main() {
    Problema p;
    p.acao = "where";
    p.path = "${path}";
    Lugar l = solve("fake", p);
    return l.solution;
}`;

test("slice 6, part 3: the solver runs in a temporary folder of its own, gone after; without a fence, plan mode does not run it", async () => {
  const { r } = await run(where("x"));
  const [cwd] = r.value as string[];
  expect(cwd).toMatch(/kli-solve-/);
  expect(existsSync(cwd!)).toBe(false);
  // without a fence (here, as Kli inside one), plan mode does not run it
  process.env.KLI_FENCE = "1";
  try {
    const plan = await run(where("x"), { mode: "plan" });
    expect(plan.r.error?.message).toBe("solve() would run fake without a fence here (Kli itself runs inside a fence, which still holds), and plan mode only runs what cannot write");
  } finally {
    delete process.env.KLI_FENCE;
  }
});

/** Whether this system has the box a fence needs (sandbox-exec on macOS, bwrap on Linux). */
const fenced = solverFence() instanceof Fence;
/** The probe goes next to this test: in a clone inside a temporary folder, the fence lets it be written. */
const underTemp = [tmpdir(), "/tmp", "/var/tmp"].some((t) => existsSync(t) && realpathSync(import.meta.dir).startsWith(realpathSync(t) + "/"));

test.skipIf(!fenced || underTemp)("slice 6, part 3: the solver runs in a fence: it writes nowhere but the temporary folders, and plan mode runs it", async () => {
  // a place outside the temporary folders and the caches: next to this test
  const outside = join(import.meta.dir, `.solve-probe-${process.pid}`);
  try {
    const inside = await run(where(outside));
    expect((inside.r.value as string[])[1]).toMatch(/^(EPERM|EROFS)$/);
    expect(existsSync(outside)).toBe(false);
    const fence = solverFence() as Fence;
    expect(inside.trace.find((e) => e.type === "solve")).toMatchObject({ fence: `${fence.tool}: writes only in the temporary folders, no network` });
    expect((await run(where("x"), { mode: "plan" })).r.ok).toBe(true);
  } finally {
    rmSync(outside, { force: true });
  }
});

test("slice 6, part 3: Esc stops a solver that is still working", async () => {
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 300);
  const started = performance.now();
  const { r } = await run(solving("wait"), { signal: stop.signal });
  expect(r.interrupted).toBe(true);
  expect(performance.now() - started).toBeLessThan(5000);
});

test("a stop that came before: neither a solver nor the project's check starts", async () => {
  const left = join(dir, "comecou");
  await expect(runSolver(`touch ${shellQuote(left)}`, "{}", undefined, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  expect(await runIn(dir, `touch ${shellQuote(left)}`, AbortSignal.abort())).toMatchObject({ ok: false, code: null, output: "" });
  expect(existsSync(left)).toBe(false);
});

test("slice 6, part 3: --dry says which solver runs and its command, and whether in a fence", () => {
  const { checked } = check(solving("sum"));
  const fenced = dryRun(checked, "t.runbook", { model: "laptop/o/big", decide: "laptop/o/big" }, false, undefined, undefined, undefined, {}, { solvers: config.solvers!, fence: {} });
  expect(fenced.split("\n")[0]).toBe(`t.runbook · main() · tools: solve (fake runs ${SOLVER}; in a fence: writes only in the temporary folders, no network)`);
  const open = dryRun(checked, "t.runbook", { model: "laptop/o/big", decide: "laptop/o/big" }, false, undefined, undefined, undefined, {}, { solvers: {}, fence: { none: "bwrap is not installed" } });
  expect(open.split("\n")[0]).toBe("t.runbook · main() · tools: solve (fake, which the config does not name; without a fence: bwrap is not installed)");
});
