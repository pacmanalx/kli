import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyRunbookEvent, dryRun, measuresRows, returned, runbookFooter, runbookLine, runbookProblem, runbookRows, runbookView, seedLine } from "../src/cli/runbook-view.ts";
import { checkRunbook } from "../src/core/runbook/check.ts";
import { entropySource, type LineMeasure } from "../src/core/runbook/run.ts";
import type { Config } from "../src/core/types.ts";
import { parseRunbook, RunbookError } from "../src/core/runbook/parser.ts";

const hello = readFileSync(join(import.meta.dir, "..", "examples", "hello.runbook"), "utf8");

test("--dry lists main's arguments, the functions that ask, and each point with its token, model and how often", () => {
  const checked = checkRunbook(parseRunbook(hello, "examples/hello.runbook"));
  expect(dryRun(checked, "examples/hello.runbook", { model: "gpubox/llama.cpp/qwen2.5-7b", decide: "laptop/ollama/qwen3:14b" }, false).split("\n")).toEqual([
    'examples/hello.runbook · main(quem = "mundo") · tools: write (asks)',
    // the question as the runbook writes it, with the quotes around $idioma escaped
    '  L14  ?("\\"$idioma\\" é uma língua de um povo de verdade?")  bool  laptop/ollama/qwen3:14b      per idioma',
    `  L15  ?("escreva 'olá, $quem' em $idioma, só a frase")      text  gpubox/llama.cpp/qwen2.5-7b  per idioma · if L14 is yes`,
    "2 points where a model is asked; nothing was asked now",
  ]);
});

test("--dry shows a marker's words as the runbook writes them: \\ and \" escaped, a ${…} as it is", () => {
  const source = `text main(text x = "a") { list<text> l = ["b"]; bool b = ?("\\"$x\\" ou \${join(l, "+")} em C:\\\\d?"); return ""; }`;
  const row = dryRun(checkRunbook(parseRunbook(source, "q.runbook")), "q.runbook", { model: "a/b/big", decide: "a/b/small" }, false).split("\n")[1]!;
  expect(row).toContain('?("\\"$x\\" ou ${join(l, "+")} em C:\\\\d?")');
});

test("--dry says the command check() runs where kli runs, and why it stops when the project has none", () => {
  const checked = checkRunbook(parseRunbook(`text main() { x = check(); return x.out; }`, "c.runbook"));
  const head = (check: Parameters<typeof dryRun>[5]) => dryRun(checked, "c.runbook", { model: "a/b/big", decide: "a/b/small" }, false, undefined, check).split("\n");
  expect(head({ command: "bun test", fence: {} })[0]).toBe("c.runbook · main() · tools: check (runs bun test)");
  expect(head({ command: "go test ./...", fence: { none: "no fence on win32" } })[0]).toBe("c.runbook · main() · tools: check (runs go test ./..., without a fence: no fence on win32)");
  const none = head({ why: "bun.lock shows no tests (no test script, no test files)", fence: {} });
  expect(none[0]).toBe("c.runbook · main() · tools: check (finds none here)");
  expect(none[1]).toBe("  check() stops the runbook here: bun.lock shows no tests (no test script, no test files)");
});

test("--dry says a runbook takes a pulse from NIST's beacon: it goes to the network", () => {
  const checked = checkRunbook(parseRunbook(`text main() {\n    env.seed = pulse("nist");\n    return "";\n}`, "s.runbook"));
  expect(dryRun(checked, "s.runbook", { model: "a/b/big", decide: "a/b/small" }, false).split("\n")[0]).toBe("s.runbook · main() · tools: pulse (NIST's beacon, on the network)");
  // a physical source of the config's, and one the run names from a value
  const both = checkRunbook(parseRunbook(`text main(text s) {\n    env.seed = pulse("lab");\n    return pulse("nist") + pulse(s);\n}`, "s.runbook"));
  expect(dryRun(both, "s.runbook", { model: "a/b/big", decide: "a/b/small" }, false).split("\n")[0]).toBe("s.runbook · main(s) · tools: pulse (NIST's beacon; the physical source lab; a source the run names, on the network)");
  // with ??, the sources in the order they are tried, and a name the config has not said; the generator alone stays home
  const config = { entropy: { lab: { url: "http://lab:8787" } } } as unknown as Config;
  const tried = checkRunbook(parseRunbook(`text main() {\n    env.seed = pulse("rf") ?? pulse("nist") ?? pulse("system");\n    return pulse("lab") ?? "9f2c";\n}`, "s.runbook"), undefined, { entropy: (name) => void entropySource(config, name) });
  expect(dryRun(tried, "s.runbook", { model: "a/b/big", decide: "a/b/small" }, false).split("\n")[0]).toBe(
    "s.runbook · main() · tools: pulse (the physical source rf, which the config does not name, else NIST's beacon, else this machine's generator; the physical source lab, else the value after ??, on the network)",
  );
  const home = checkRunbook(parseRunbook(`text main() {\n    env.seed = pulse("system");\n    return "";\n}`, "s.runbook"));
  expect(dryRun(home, "s.runbook", { model: "a/b/big", decide: "a/b/small" }, false).split("\n")[0]).toBe("s.runbook · main() · tools: pulse (this machine's generator)");
});

test("--dry shows each world's points and collapse's, and says when the worlds work in copies of the folder", () => {
  const source = 'text main() {\n    text r = "";\n    superpose (?("Como?")) {\n        case "a": r = ?("um título");\n        case "b": !("anote em b.txt");\n    } collapse ?("Qual?");\n    superpose ("Só variáveis?") {\n        case "c": r = "c";\n        case "d": r = "d";\n    } collapse "Qual?";\n    return r;\n}';
  const out = dryRun(checkRunbook(parseRunbook(source, "w.runbook")), "w.runbook", { model: "a/b/big", decide: "a/b/small" }, false).split("\n");
  expect(out.slice(1)).toEqual([
    '  L4   ?("um título")       text   a/b/big    world a',
    '  L5   !("anote em b.txt")  task   a/b/big    world b',
    '  L6   ?("Qual?")           a | b  a/b/small  collapse of L3',
    '  L10  ?("Qual?")           c | d  a/b/small  collapse of L7',
    "  L3 superpose: each world works in a copy of the folder; only the one collapse chooses comes to it, as an edit (it asks; kli run, with --permission-mode acceptEdits)",
    "4 points where a model is asked (1 from a text alone, read as ?(\"…\") or !(\"…\"): L10); nothing was asked now",
  ]);
});

test("--dry says when the runbook changes env.model or env.decide as it runs: a loop or a variable decides who answers", () => {
  const models = { model: "a/b/big", decide: "a/b/small" };
  const rows = (source: string) => dryRun(checkRunbook(parseRunbook(source, "m.runbook")), "m.runbook", models, false).split("\n").slice(1, -1).map((l) => l.split(/ {2,}/)[4]);
  // written at main's start, by name: that model (kli run gives it to --dry), with nothing more to say
  expect(rows('text main() {\n    env.model = "a/b/big";\n    return ?("q");\n}')).toEqual(["a/b/big"]);
  // changed in a loop, from a variable: the one before, or the runbook's
  expect(rows('text main() {\n    list<text> ms = ["a/b/x", "a/b/y"];\n    text out = "";\n    foreach (m in ms) {\n        env.model = m;\n        out += ?("q");\n        if (?("ok?")) out += "!";\n    }\n    return out;\n}')).toEqual(["a/b/big, or as env.model is set", "a/b/small"]);
  expect(rows('text main(text m = "a/b/x") {\n    env.decide = m;\n    text out = ?("q");\n    if (?("ok?")) out += "!";\n    return out;\n}')).toEqual(["a/b/big", "a/b/small, or as env.decide is set"]);
});

test("a problem shows the line it is on, with a mark under the place", () => {
  const source = "text main() {\n  x = y + 1;\n  return \"\";\n}";
  const e = checkRunbook(parseRunbook(source)).errors[0]!;
  expect(runbookProblem("t.runbook", source, e, false)).toBe("t.runbook:2:7: y is not declared\n  2 |   x = y + 1;\n    |       ^");
  expect(runbookProblem("t.runbook", source, new RunbookError("main() has no argument z"), false)).toBe("t.runbook: main() has no argument z");
});

test("the run as it goes: a decision with its value, model and time; a tool; the last line; what goes to stdout", () => {
  expect(runbookLine({ type: "decide", line: 14, question: "$idioma é uma língua de um povo de verdade?", token: { kind: "bool" }, model: "laptop/ollama/qwen3:14b", value: true, ms: 480, retried: true }, false)).toBe(
    "  L14 ?(\"$idioma é uma língua de um povo de verdade?\") → yes · qwen3:14b · 0.5s · asked again",
  );
  // quotes and a backslash in the words show as the runbook writes them, in a question and in a task
  expect(runbookLine({ type: "decide", line: 14, question: '"$idioma" é latina? (C:\\temp)', token: { kind: "bool" }, model: "a/b/c", value: false, ms: 100, retried: false }, false)).toBe(
    '  L14 ?("\\"$idioma\\" é latina? (C:\\\\temp)") → no · c · 0.1s',
  );
  expect(runbookLine({ type: "task", line: 9, phase: "start", text: 'corrija "$d.trecho"', model: "a/b/c" }, false)).toBe('  L9 !("corrija \\"$d.trecho\\"") · c · working');
  expect(runbookLine({ type: "decide", line: 3, question: "x?", token: { kind: "bool" }, model: "a/b/c", value: false, ms: 100, retried: true, default: true, error: 'not in the format asked: "hmm"' }, false)).toBe(
    '  L3 ?("x?") → no · c · 0.1s · asked again, ?? value\n      not in the format asked: "hmm"',
  );
  expect(runbookLine({ type: "tool", line: 20, label: "Write(hello.txt)", ok: true, summary: "Wrote 3 lines to hello.txt" }, false)).toBe("  ● Write(hello.txt) ⎿ Wrote 3 lines to hello.txt");
  const r = { ok: false, error: new RunbookError("x", { start: 0, end: 1, line: 20, col: 5 }), ms: 30_700, seed: "", draws: 0, seeded: 0, inferences: 7, inputTokens: 578, outputTokens: 23, costUsd: 0, fallbacks: 0, lines: [] };
  expect(runbookFooter("hello", r, "20261130-073435-ad69", false)).toBe("✕ runbook hello stopped at line 20 · 30.7s · 7 inferences · 578→23 tokens · session 20261130-073435-ad69");
  // the fallback answered in the place of the model asked: on the line, and counted at the end (the lab, 03/12)
  expect(runbookLine({ type: "decide", line: 4, question: "é falha de código?", token: { kind: "bool" }, model: "mac/ollama/lfm3", fallbackOf: "mac/ollama/qwen2.5:7b-16k", value: true, ms: 3800, retried: false }, false)).toBe(
    '  L4 ?("é falha de código?") → yes · lfm3 (fallback of qwen2.5:7b-16k) · 3.8s',
  );
  expect(runbookLine({ type: "task", line: 9, phase: "end", text: "corrija", model: "a/b/c", fallbackOf: "a/b/d", ms: 1200, steps: 2, changed: ["x.ts"] }, false)).toBe('  L9 !("corrija") → 2 steps · c (fallback of d) · 1.2s · changed x.ts');
  expect(runbookFooter("triagem", { ...r, ok: true, error: undefined, fallbacks: 60 }, "s1", false)).toBe("✓ runbook triagem · 30.7s · 7 inferences · 578→23 tokens · session s1 · 60 answered by the fallback");
  // with draws, the seed they came from, whole: what --seed takes to draw them again
  expect(seedLine(r, false)).toBeUndefined();
  expect(seedLine({ seed: "9f2c", draws: 3, seeded: 0 }, false)).toBe("  3 draws from seed 9f2c · --seed repeats them");
  expect(seedLine({ seed: "9f2c", draws: 1, seeded: 2 }, false)).toBe("  1 draw and 2 seeded answers from seed 9f2c · --seed repeats them");
  expect(seedLine({ seed: "9f2c", draws: 0, seeded: 1 }, false)).toBe("  1 seeded answer from seed 9f2c · --seed repeats them");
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
    list<D> ds = ?("quais?");
    bool ok = ?banca("certo?") think;
    !("corrija tudo");
    return "";
}`;
  const skill = (name: string) => ({ path: `/s/${name}/SKILL.md`, text: `# Grande\n\n${"x".repeat(8000)}\n\n## Parte\n\nCurta.` });
  const checked = checkRunbook(parseRunbook(source, "r.runbook"), undefined, { skill });
  expect(checked.errors).toEqual([]);
  const out = dryRun(checked, "r.runbook", { model: "laptop/ollama/qwen3:14b", decide: "gpubox/llama.cpp/qwen2.5-7b" }, false, (m) => m.includes("/ollama/"));
  expect(out.split("\n")).toEqual([
    "r.runbook · main() · skills: grande (~2.0k tokens), grande#parte (~4 tokens, decisions too) · tasks: the tools in the folder (Write, Edit and Bash ask)",
    "  L6  ?(\"quais?\")        list<D>  laptop/ollama/qwen3:14b  once",
    "  L7  ?banca(\"certo?\")   bool     stack revisao            once",
    "  L8  !(\"corrija tudo\")  task     laptop/ollama/qwen3:14b  once",
    "  L6: ~2011 tokens of skills go to laptop/ollama/qwen3:14b, and Ollama cuts a prompt longer than the model's context (num_ctx) without saying; give the model a bigger num_ctx, or include only a section (#include <name#section>)",
    "  L8: ~2011 tokens of skills go to laptop/ollama/qwen3:14b, and Ollama cuts a prompt longer than the model's context (num_ctx) without saying; give the model a bigger num_ctx, or include only a section (#include <name#section>)",
    "3 points where a model is asked; nothing was asked now",
  ]);
});

test("the run with slice 2: a task as it starts and ends, the tools it used, a decision with reasoning, a list by its size", () => {
  expect(runbookLine({ type: "task", phase: "start", line: 33, text: "em $doc, corrija $d.trecho", model: "laptop/claude/sonnet" }, false)).toBe("  L33 !(\"em $doc, corrija $d.trecho\") · sonnet · working");
  expect(runbookLine({ type: "tool", line: 33, label: "Edit(docs/kli.md)", ok: true, summary: "Added 1 line", inTask: true }, false)).toBe("    ● Edit(docs/kli.md) ⎿ Added 1 line");
  expect(runbookLine({ type: "task", phase: "end", line: 33, text: "em $doc, corrija", model: "laptop/claude/sonnet", ms: 12_100, steps: 3, changed: ["docs/kli.md"] }, false)).toBe(
    "  L33 !(\"em $doc, corrija\") → 3 steps · sonnet · 12.1s · changed docs/kli.md",
  );
  expect(runbookLine({ type: "decide", line: 4, question: "é primo?", token: { kind: "bool" }, model: "a/b/c", value: true, ms: 900, retried: false, think: "cot" }, false)).toBe("  L4 ?(\"é primo?\") → yes · c · 0.9s · reasoned first");
  // the probability of the answer, from the logprobs (p()), and which of sample()'s answers it is
  expect(runbookLine({ type: "decide", line: 3, question: "vale a pena?", token: { kind: "bool" }, model: "a/b/c", value: true, ms: 100, retried: false, p: 0.5188 }, false)).toBe("  L3 ?(\"vale a pena?\") → yes · c · 0.1s · p 0.52");
  expect(runbookLine({ type: "decide", line: 5, question: "vale a pena?", token: { kind: "bool" }, model: "a/b/c", value: false, ms: 100, retried: false, sample: [3, 30] }, false)).toBe("  L5 ?(\"vale a pena?\") → no · c · 0.1s · sample 3/30");
  const many = Array.from({ length: 12 }, (_, i) => ({ trecho: `trecho ${i}`, codigo: "x" }));
  expect(runbookLine({ type: "decide", line: 5, question: "onde?", token: { kind: "json", shape: { kind: "list", of: { kind: "text" } } }, model: "a/b/c", value: many, ms: 2000, retried: false }, false)).toBe("  L5 ?(\"onde?\") → 12 items · c · 2.0s");
});

test("slice 3: a problem shown in the runbook it is in; --dry shows a call to an included one; the measures by line", () => {
  const inner = { file: "achar.runbook", source: "text main() {\n  return nada;\n}" };
  expect(runbookProblem("t.runbook", "x", new RunbookError("nada is not declared", { start: 23, end: 27, line: 2, col: 10 }, inner), false)).toBe(
    "achar.runbook:2:10: nada is not declared\n  2 |   return nada;\n    |          ^^^^",
  );
  const runbook = (path: string) => (path === "achar.runbook" ? { file: path, source: 'text main(text s) { return ?("resuma $s"); }' } : undefined);
  const checked = checkRunbook(parseRunbook('#include "achar.runbook"\ntext main() {\n  return achar("x");\n}', "t.runbook"), undefined, { runbook });
  expect(dryRun(checked, "t.runbook", { model: "a/b/big", decide: "a/b/small" }, false).split("\n").slice(1)).toEqual([
    "  L3  achar()  runbook  achar.runbook · 1 point  once",
    "1 point where a model is asked, 1 of them in the runbooks it calls; nothing was asked now",
  ]);
  // the call asks no one: a runbook that calls one with no point asks none, and one included in another counts too
  const sources: Record<string, string> = {
    "conferir.runbook": "text main() { x = check(); return x.out; }",
    "meio.runbook": '#include "achar.runbook"\ntext main() { bool b = ?("ok?"); return achar("y"); }',
    "achar.runbook": runbook("achar.runbook")!.source,
  };
  const many = (path: string) => (sources[path] !== undefined ? { file: path, source: sources[path]! } : undefined);
  const none = checkRunbook(parseRunbook('#include "conferir.runbook"\ntext main() {\n  return conferir();\n}', "t.runbook"), undefined, { runbook: many });
  expect(dryRun(none, "t.runbook", { model: "a/b/big", decide: "a/b/small" }, false).split("\n").slice(1)).toEqual(["  L3  conferir()  runbook  conferir.runbook · 0 points  once", "no point where a model is asked"]);
  const deep = checkRunbook(parseRunbook('#include "meio.runbook"\ntext main() {\n  bool c = ?("e então?");\n  return meio();\n}', "t.runbook"), undefined, { runbook: many });
  expect(dryRun(deep, "t.runbook", { model: "a/b/big", decide: "a/b/small" }, false).split("\n").slice(-2)).toEqual([
    "  L4  meio()         runbook  meio.runbook · 2 points  once",
    "3 points where a model is asked, 2 of them in the runbooks it calls; nothing was asked now",
  ]);
  const lines: LineMeasure[] = [
    { runbook: "t", line: 14, kind: "bool", what: "x", runs: 4, ms: 2000, inputTokens: 40, outputTokens: 8, costUsd: 0, answers: { yes: 3, no: 1 }, retried: 1, defaults: 0 },
    { runbook: "achar", line: 6, kind: "list<text>", what: "y", runs: 4, ms: 8000, inputTokens: 0, outputTokens: 0, costUsd: 0.0123, answers: { "2 items": 4 }, retried: 0, defaults: 2 },
    { runbook: "t", line: 3, kind: "runbook", what: "conferir()", runs: 1, ms: 100, inputTokens: 0, outputTokens: 0, costUsd: 0, answers: {}, retried: 0, defaults: 0, inferences: 0 },
  ];
  expect(measuresRows(lines, false, "t")).toEqual([
    "by line",
    "  L14       bool        4×  0.5s each  yes 3 · no 1 · asked again 1 · 40→8 tokens",
    "  achar:L6  list<text>  4×  2.0s each  2 items 4 · ?? 2 · $0.012",
    "  L3        runbook     1×  0.1s each  0 inferences",
  ]);
  // in a narrow terminal the answers go on under their own column, not back at the margin
  expect(measuresRows(lines, false, "t", 70).slice(1, 3)).toEqual([
    "  L14       bool        4×  0.5s each  yes 3 · no 1 · asked again 1 ·",
    "                                       40→8 tokens",
  ]);
  // narrower still, the rest of the row goes just in from the margin: under its column it would not fit
  expect(measuresRows(lines, false, "t", 60)[2]).toBe("    again 1 · 40→8 tokens");
  // and --dry in a terminal too narrow for its table: each point on two rows, its token, model and where under it
  expect(dryRun(deep, "t.runbook", { model: "a/b/big", decide: "a/b/small" }, false, undefined, undefined, undefined, undefined, undefined, 50).split("\n").slice(-4)).toEqual([
    "  L4  meio()",
    "      runbook · meio.runbook · 2 points · once",
    "3 points where a model is asked, 2 of them in the",
    "  runbooks it calls; nothing was asked now",
  ]);
});

test("/runbook on the full screen: the head, the loop it is in, what it did, the last rows in sight, the background", () => {
  const view = runbookView("hello", "quem=Ana", 0);
  applyRunbookEvent(view, { type: "loop", line: 13, name: "idioma", index: 1, total: 4, item: "português" });
  applyRunbookEvent(view, { type: "decide", line: 14, question: "é língua?", token: { kind: "bool" }, model: "a/b/qwen", value: true, ms: 500, retried: false });
  applyRunbookEvent(view, { type: "decide", line: 15, question: "escreva", token: { kind: "text" }, model: "a/b/qwen", value: "Olá", ms: 900, retried: false });
  applyRunbookEvent(view, { type: "loop", line: 13, name: "idioma", index: 2, total: 4, item: "inglês" });
  expect(runbookRows(view, 80, 1500, false)).toEqual([
    "● runbook hello (quem=Ana) · 1.5s · 2 inferences",
    "  ├ foreach idioma 2/4  inglês",
    "  L14 ?(\"é língua?\") → yes · qwen · 0.5s",
    '  L15 ?("escreva") → "Olá" · qwen · 0.9s',
  ]);
  // little room: the head, the loop and the last rows
  expect(runbookRows(view, 80, 1500, false, 3)).toEqual(["● runbook hello (quem=Ana) · 1.5s · 2 inferences", "  ├ foreach idioma 2/4  inglês", '  L15 ?("escreva") → "Olá" · qwen · 0.9s']);
  view.background = "r1";
  expect(runbookRows(view, 120, 2000, false)[0]).toBe("● runbook hello (quem=Ana) · 2.0s · 2 inferences · in the background as r1 · /jobs r1 follows it");
  view.result = { ok: true, ms: 4100, seed: "", draws: 0, seeded: 0, inferences: 7, inputTokens: 0, outputTokens: 0, costUsd: 0, fallbacks: 0, lines: [] };
  expect(runbookRows(view, 80, 9000, false).slice(0, 2)).toEqual(["● runbook hello (quem=Ana) · 4.1s · 7 inferences", "  L14 ?(\"é língua?\") → yes · qwen · 0.5s"]);
});

test("slice 4: --dry lists a text alone as the marker it stands for, and says which lines are", () => {
  const checked = checkRunbook(parseRunbook('text main() {\n  if ("tem link quebrado?")\n    "corrija os links";\n  return ?("resuma");\n}', "t.runbook"));
  expect(dryRun(checked, "t.runbook", { model: "m/o/big", decide: "m/o/small" }, false).split("\n")).toEqual([
    "t.runbook · main() · tasks: the tools in the folder (Write, Edit and Bash ask)",
    '  L2  ?("tem link quebrado?")  bool  m/o/small  once',
    '  L3  !("corrija os links")    task  m/o/big    if L2 is yes',
    '  L4  ?("resuma")              text  m/o/big    once',
    '3 points where a model is asked (2 from a text alone, read as ?("…") or !("…"): L2, L3); nothing was asked now',
  ]);
});
