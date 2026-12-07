import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/core/config.ts";
import { resolveRef } from "../src/core/locations.ts";
import type { Provider } from "../src/core/providers/provider.ts";
import { Router } from "../src/core/router.ts";
import { checkRunbook } from "../src/core/runbook/check.ts";
import { parseRunbook } from "../src/core/runbook/parser.ts";
import { mainArguments, RunbookRunner, solverOf } from "../src/core/runbook/run.ts";
import { stackProblems } from "../src/core/stack.ts";
import { Workspace } from "../src/core/tools.ts";
import { readTrace, Trace } from "../src/core/trace.ts";
import { shellQuote } from "../src/core/tunnels.ts";
import type { Config } from "../src/core/types.ts";

const root = join(import.meta.dir, "..");
const files = ["kli.example.json", ...readdirSync(join(root, "examples")).filter((f) => f.endsWith(".json")).map((f) => `examples/${f}`)];

const runbooks = readdirSync(join(root, "examples")).filter((f) => f.endsWith(".runbook"));

test.each(runbooks)("examples/%s reads and checks with no problem", (file) => {
  // by its whole path: a runbook it includes is next to it
  const checked = checkRunbook(parseRunbook(readFileSync(join(root, "examples", file), "utf8"), join(root, "examples", file)));
  expect(checked.errors).toEqual([]);
  expect(checked.points.length).toBeGreaterThan(0);
});

test.each(files)("%s loads as it is, and every model its stacks name is in it", (file) => {
  const config = loadConfig(join(root, file));
  const stacks = Object.entries(config.stacks ?? {});
  expect(stacks.length).toBeGreaterThan(0);
  for (const [name, stack] of stacks) {
    expect(stackProblems(name, stack)).toEqual([]);
    for (const node of Object.values(stack.nodes)) if (node.model) expect(() => resolveRef(config, node.model!)).not.toThrow();
  }
});

// ---------- the example solver (examples/solvers/mochila.ts), by solve()'s contract ----------

const MOCHILA = `${shellQuote(process.execPath)} ${shellQuote(join(root, "examples", "solvers", "mochila.ts"))}`;
const dir = mkdtempSync(join(tmpdir(), "kli-examples-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function mochila(problem: unknown, seed = 1): Promise<{ code: number; out: unknown; err: string }> {
  const proc = Bun.spawn(["bash", "-c", MOCHILA], { stdin: new Blob([JSON.stringify({ problem, seed })]), stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, out: out.trim() ? JSON.parse(out) : undefined, err };
}

test("the example solver: the most value that fits, the required items always in, the seed between plans of the same value", async () => {
  const items = [
    { nome: "a", tamanho: 4, valor: 5 },
    { nome: "b", tamanho: 6, valor: 5 },
    { nome: "c", tamanho: 4, valor: 5 },
    { nome: "d", tamanho: 2, valor: 1, obrigatorio: true },
  ];
  expect((await mochila({ capacidade: 10, itens: items })).out).toEqual({ status: "optimal", solution: ["a", "c", "d"], objective: 11 });
  // three items of the same value, two fit: the seed chooses which, and the same seed chooses the same
  const tie = { capacidade: 8, itens: ["a", "b", "c"].map((nome) => ({ nome, tamanho: 4, valor: 5 })) };
  const plans = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map(async (seed) => JSON.stringify((await mochila(tie, seed)).out)));
  expect(new Set(plans).size).toBeGreaterThan(1);
  expect(JSON.stringify((await mochila(tie, 3)).out)).toBe(plans[2]!);
  // the required alone do not fit: infeasible, with a set that is already enough not to fit
  const required = ["a", "b", "c"].map((nome, i) => ({ nome, tamanho: [4, 3, 1][i], valor: 5, obrigatorio: true }));
  expect((await mochila({ capacidade: 5, itens: required })).out).toEqual({ status: "infeasible", conflict: ["a", "b"] });
  // what it cannot read goes to its errors, with a non-zero exit
  expect(await mochila({ capacidade: -1, itens: [] })).toMatchObject({ code: 2, out: undefined, err: expect.stringContaining('"capacidade" is a whole number from 0') });
});

test("examples/o-que-cabe.runbook: the model reads the tasks, the example solver chooses in its fence, the model explains", async () => {
  const config: Config = {
    locations: { laptop: { type: "machine", providers: { o: { type: "server", port: 1, model: "big" } } } },
    model: "laptop/o/big",
    sessions: { dir: join(dir, "sessions") },
    solvers: { mochila: { command: MOCHILA } },
  };
  const tasks = [
    { nome: "relatório", tamanho: 12, valor: 9, obrigatorio: true },
    { nome: "testes", tamanho: 10, valor: 7, obrigatorio: false },
    { nome: "slides", tamanho: 8, valor: 3, obrigatorio: false },
    { nome: "revisão", tamanho: 6, valor: 6, obrigatorio: false },
  ];
  const asked: string[] = [];
  const router = new Router(config, (name, cfg): Provider => ({
    name,
    model: cfg.model,
    async chat(request) {
      const q = String(request.messages.at(-1)!.content);
      asked.push(q);
      return { text: q.includes("Quais tarefas") ? JSON.stringify(tasks) : "Porque o relatório é obrigatório, e testes e revisão valem mais que os slides.", inputTokens: 1, outputTokens: 1 };
    },
  }));
  const file = join(root, "examples", "o-que-cabe.runbook");
  const resolve = (ref: string) => router.target(ref).ref;
  const options = { solver: (name: string) => void solverOf(config, name) };
  const checked = checkRunbook(parseRunbook(readFileSync(file, "utf8"), file), resolve, options);
  expect(checked.errors).toEqual([]);
  const folder = realpathSync(mkdtempSync(join(dir, "folder-")));
  writeFileSync(join(folder, "semana.txt"), "Esta semana: o relatório (obrigatório, 12 h), os testes (10 h), os slides (8 h) e a revisão (6 h).");
  const workspace = new Workspace(folder);
  workspace.alone = "no one is asked in this test";
  const trace = new Trace(join(dir, "sessions"), { user: "test", surface: "run" });
  const r = await new RunbookRunner(checked, { router, trace, workspace, config, check: { resolve, options } }).run(mainArguments(checked.main!, {}), {});
  expect(r).toMatchObject({ ok: true, value: expect.stringContaining("relatório é obrigatório") });
  // 30 hours: the report (required), then the tests and the review, 22 of value; the slides are left out
  const solved = readTrace(join(dir, "sessions"), trace.id).find((e) => e.type === "solve") as { status?: string; objective?: number } | undefined;
  expect(solved).toMatchObject({ status: "optimal", objective: 22 });
  expect(asked.at(-1)).toContain('<var name="h.solution">');
});
