import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dryRun, returned, runbookFooter, runbookLine, runbookProblem } from "../src/cli/runbook-view.ts";
import { checkRunbook } from "../src/core/runbook/check.ts";
import { parseRunbook, RunbookError } from "../src/core/runbook/parser.ts";

const hello = readFileSync(join(import.meta.dir, "..", "examples", "hello.runbook"), "utf8");

test("--dry lists main's arguments, the functions that ask, and each point with its token, model and how often", () => {
  const checked = checkRunbook(parseRunbook(hello, "examples/hello.runbook"));
  expect(dryRun(checked, "examples/hello.runbook", { model: "gpubox/llama.cpp/qwen2.5-7b", decide: "laptop/ollama/qwen3:14b" }, false).split("\n")).toEqual([
    'examples/hello.runbook · main(quem = "mundo") · tools: write (asks)',
    "  L14  ?{ $idioma é uma língua de um povo de verdade? }  bool  laptop/ollama/qwen3:14b      per idioma",
    '  L15  ?{ escreva "olá, $quem" em $idioma, só a frase }  text  gpubox/llama.cpp/qwen2.5-7b  per idioma · if L14 is yes',
    "2 points where a model is asked; nothing was asked now",
  ]);
});

test("a problem shows the line it is on, with a mark under the place", () => {
  const source = "text main() {\n  x = y + 1;\n  return \"\";\n}";
  const e = checkRunbook(parseRunbook(source)).errors[0]!;
  expect(runbookProblem("t.runbook", source, e, false)).toBe("t.runbook:2:7: y is not declared\n  2 |   x = y + 1;\n    |       ^");
  expect(runbookProblem("t.runbook", source, new RunbookError("main() has no argument z"), false)).toBe("t.runbook: main() has no argument z");
});

test("the run as it goes: a decision with its value, model and time; a tool; the last line; what goes to stdout", () => {
  expect(runbookLine({ type: "decide", line: 14, question: "$idioma é uma língua de um povo de verdade?", token: { kind: "bool" }, model: "laptop/ollama/qwen3:14b", value: true, ms: 480, retried: true }, false)).toBe(
    "  L14 ?{ $idioma é uma língua de um povo de verdade? } → yes · qwen3:14b · 0.5s · asked again",
  );
  expect(runbookLine({ type: "decide", line: 3, question: "x?", token: { kind: "bool" }, model: "a/b/c", value: false, ms: 100, retried: true, default: true, error: 'not in the format asked: "hmm"' }, false)).toBe(
    '  L3 ?{ x? } → no · c · 0.1s · asked again, ?? value\n      not in the format asked: "hmm"',
  );
  expect(runbookLine({ type: "tool", line: 20, label: "Write(hello.txt)", ok: true, summary: "Wrote 3 lines to hello.txt" }, false)).toBe("  ● Write(hello.txt) ⎿ Wrote 3 lines to hello.txt");
  const r = { ok: false, error: new RunbookError("x", { start: 0, end: 1, line: 20, col: 5 }), ms: 30_700, seed: "", inferences: 7, inputTokens: 578, outputTokens: 23, costUsd: 0, lines: [] };
  expect(runbookFooter("hello", r, "20261130-073435-ad69", false)).toBe("✕ runbook hello stopped at line 20 · 30.7s · 7 inferences · 578→23 tokens · session 20261130-073435-ad69");
  expect(returned("olá\n")).toBe("olá\n");
  expect(returned(["a", "b"])).toBe('[\n  "a",\n  "b"\n]\n');
  expect(returned(null)).toBeUndefined();
});

test("--dry with slice 2: the skills and their size, the tasks, a JSON token, a stack, and a warning where Ollama would cut the skills", () => {
  const source = `#include <grande>
#include <grande#parte> for decisions
struct D { text t; };
model banca = stack("revisao");
text main() {
    list<D> ds = ?{ quais? };
    bool ok = ?banca{ certo? } think;
    !{ corrija tudo };
    return "";
}`;
  const skill = (name: string) => ({ path: `/s/${name}/SKILL.md`, text: `# Grande\n\n${"x".repeat(8000)}\n\n## Parte\n\nCurta.` });
  const checked = checkRunbook(parseRunbook(source, "r.runbook"), undefined, { skill });
  expect(checked.errors).toEqual([]);
  const out = dryRun(checked, "r.runbook", { model: "laptop/ollama/qwen3:14b", decide: "gpubox/llama.cpp/qwen2.5-7b" }, false, (m) => m.includes("/ollama/"));
  expect(out.split("\n")).toEqual([
    "r.runbook · main() · skills: grande (~2.0k tokens), grande#parte (~4 tokens, decisions too) · tasks: the tools in the folder (Write, Edit and Bash ask)",
    "  L6  ?{ quais? }        list<D>  laptop/ollama/qwen3:14b  once",
    "  L7  ?banca{ certo? }   bool     stack revisao            once",
    "  L8  !{ corrija tudo }  task     laptop/ollama/qwen3:14b  once",
    "  L6: ~2011 tokens of skills go to laptop/ollama/qwen3:14b, and Ollama cuts a prompt longer than the model's context (num_ctx) without saying; give the model a bigger num_ctx, or include only a section (#include <name#section>)",
    "  L8: ~2011 tokens of skills go to laptop/ollama/qwen3:14b, and Ollama cuts a prompt longer than the model's context (num_ctx) without saying; give the model a bigger num_ctx, or include only a section (#include <name#section>)",
    "3 points where a model is asked; nothing was asked now",
  ]);
});

test("the run with slice 2: a task as it starts and ends, the tools it used, a decision with reasoning, a list by its size", () => {
  expect(runbookLine({ type: "task", phase: "start", line: 33, text: "em $doc, corrija $d.trecho", model: "laptop/claude/sonnet" }, false)).toBe("  L33 !{ em $doc, corrija $d.trecho } · sonnet · working");
  expect(runbookLine({ type: "tool", line: 33, label: "Edit(docs/kli.md)", ok: true, summary: "Added 1 line", inTask: true }, false)).toBe("    ● Edit(docs/kli.md) ⎿ Added 1 line");
  expect(runbookLine({ type: "task", phase: "end", line: 33, text: "em $doc, corrija", model: "laptop/claude/sonnet", ms: 12_100, steps: 3, changed: ["docs/kli.md"] }, false)).toBe(
    "  L33 !{ em $doc, corrija } → 3 steps · sonnet · 12.1s · changed docs/kli.md",
  );
  expect(runbookLine({ type: "decide", line: 4, question: "é primo?", token: { kind: "bool" }, model: "a/b/c", value: true, ms: 900, retried: false, think: "cot" }, false)).toBe("  L4 ?{ é primo? } → yes · c · 0.9s · reasoned first");
  const many = Array.from({ length: 12 }, (_, i) => ({ trecho: `trecho ${i}`, codigo: "x" }));
  expect(runbookLine({ type: "decide", line: 5, question: "onde?", token: { kind: "json", shape: { kind: "list", of: { kind: "text" } } }, model: "a/b/c", value: many, ms: 2000, retried: false }, false)).toBe("  L5 ?{ onde? } → 12 items · c · 2.0s");
});
