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
  const r = { ok: false, error: new RunbookError("x", { start: 0, end: 1, line: 20, col: 5 }), ms: 30_700, seed: "", inferences: 7, inputTokens: 578, outputTokens: 23, costUsd: 0 };
  expect(runbookFooter("hello", r, "20261130-073435-ad69", false)).toBe("✕ runbook hello stopped at line 20 · 30.7s · 7 inferences · 578→23 tokens · session 20261130-073435-ad69");
  expect(returned("olá\n")).toBe("olá\n");
  expect(returned(["a", "b"])).toBe('[\n  "a",\n  "b"\n]\n');
  expect(returned(null)).toBeUndefined();
});
