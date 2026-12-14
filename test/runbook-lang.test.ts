import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyze, complete, configModels, definition, highlights, hover, lastRun, lenses, tokenLabel, type LangContext } from "../src/core/runbook/lang.ts";
import type { Config } from "../src/core/types.ts";

const dir = mkdtempSync(join(tmpdir(), "kli-lang-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The offset of the n-th `what` in the text, plus `delta`. */
const at = (source: string, what: string, delta = 0, nth = 1) => {
  let i = -1;
  for (let k = 0; k < nth; k++) i = source.indexOf(what, i + 1);
  if (i < 0) throw new Error(`no ${what}`);
  return i + delta;
};

const runbooks: Record<string, string> = {
  "achar.runbook": 'text main(text sobre, text fonte = "src") {\n    list<text> termos = ?("os nomes citados em $sobre");\n    return join(termos, ",");\n}\n',
  "quebrado.runbook": "text main() {\n    return nada;\n}\n",
};
const ctx: LangContext = {
  resolve: (ref) => {
    if (!ref.startsWith("laptop/")) throw new Error(`location "${ref.split("/")[0]}" is not declared`);
    return ref;
  },
  options: {
    runbook: (path) => (runbooks[path] !== undefined ? { file: join(dir, path), source: runbooks[path]! } : undefined),
    skill: (name) => (name === "tom" ? { path: "/skills/tom/SKILL.md", text: "# Tom\n\n## Frases\n\nCurtas.\n" } : undefined),
  },
  defaults: { model: "laptop/ollama/big", decide: "laptop/ollama/small" },
  models: ["laptop/ollama/", "laptop/ollama/big", "laptop/ollama/small"],
  skills: [{ name: "tom", path: "/skills/tom/SKILL.md" }],
};

const docs = `#include <tom#frases>
#include "achar.runbook"

struct D {
    text trecho;
    int n;
};

int main(text pasta = "docs") {
    env.decide = "laptop/ollama/small";
    list<text> arquivos = glob("$pasta/*.md");
    int feitos = 0;
    foreach (doc in arquivos) {
        if ("$doc tem link quebrado?")
            "corrija os links de $doc";
        text termos = achar(read(doc));
        D d = ?("o pior trecho de $doc");
        print(d.trecho);
        feitos++;
    }
    return feitos;
}
`;
const file = join(dir, "docs.runbook");

test("the problems are the check's, each at its place; one of an included runbook at its #include", () => {
  expect(analyze(docs, file, ctx).problems).toEqual([]);
  const read = analyze('text main() {\n    if (algum link quebrado) print("x");\n}\n', file, ctx);
  expect(read.problems).toEqual([{ start: 22, end: 27, message: 'a question in words goes in quotes: if ("…")' }]);
  const checked = analyze('#include "quebrado.runbook"\ntext main() {\n    env.model = "gpubox/x/y";\n    return nada;\n}\n', file, ctx);
  expect(checked.problems.map((p) => [p.start, p.message])).toEqual([
    [0, "quebrado.runbook:2: nada is not declared"],
    [at(checked.source, '"gpubox'), 'location "gpubox" is not declared'],
    [at(checked.source, "nada"), "nada is not declared"],
  ]);
  // what does not read still has its tokens up to the line that does not, for the colors
  expect(read.tokens.length).toBeGreaterThan(0);
});

test("the hover on a marker or a text alone says who answers, the type and how often; on a name, what it is", () => {
  const a = analyze(docs, file, ctx);
  const free = hover(a, at(docs, "tem link"))!;
  expect(free.text).toBe(['**?("…")** question · `bool` · `laptop/ollama/small` (env.decide)', "runs per doc", '_a text alone in a condition: read as ?("…")_'].join("\n\n"));
  expect(hover(a, at(docs, "corrija"))!.text).toStartWith('**!("…")** task · its value is the model\'s last message · `laptop/ollama/big` (env.model)');
  expect(hover(a, at(docs, "o pior"))!.text).toStartWith('**?("…")** question · `D` · `laptop/ollama/big` (env.model)');
  expect(hover(a, at(docs, "achar(", 1))!.text).toStartWith("**achar()** · runbook `achar.runbook` · 1 point where a model is asked");
  expect(hover(a, at(docs, "glob(", 1))!.text).toBe("`glob(pattern) → list<text>: the files of the folder that match`");
  expect(hover(a, at(docs, "env.decide", 5))!.text).toBe("`env.decide`: model · who answers yes or no, a case, a number");
  expect(hover(a, at(docs, "arquivos)", 1))!.text).toBe("`list<text> arquivos` · a variable");
  expect(hover(a, at(docs, "$pasta", 2))!.text).toBe('`text pasta` · a parameter of main, from the command line (name=value)');
  expect(hover(a, at(docs, "d.trecho", 0))!.text).toBe("`D d` · a variable");
  expect(hover(a, at(docs, "D d", 0))!.text).toBe("`struct D { text trecho; int n; }`");
  expect(hover(a, at(docs, "#include <", 3))!.text).toBe("skill `tom`, section frases · ~5 tokens · /skills/tom/SKILL.md · goes with the tasks and with what env.model writes (not with the decisions)");
  expect(hover(a, at(docs, '#include "', 3))!.text).toBe("runbook `achar.runbook` · its main is `achar()` · 1 point where a model is asked");
  expect(hover(a, at(docs, "foreach", 2))).toBeUndefined();
  const voted = 'model a = "laptop/ollama/big";\nmodel b = "laptop/ollama/small";\ntext main() {\n    bool ok = ?[a, b]("tudo certo?") ?? false;\n    return "$ok";\n}\n';
  const v = analyze(voted, file, ctx);
  expect(v.problems).toEqual([]);
  expect(hover(v, at(voted, "tudo certo"))!.text).toStartWith("**?[a, b](\"…\")** question · `bool` · a vote of 2: `laptop/ollama/big`, `laptop/ollama/small`; the answer more than half give");
  expect(highlights(v).filter((h) => h.kind === "question").map((h) => voted.slice(h.start, h.end))).toEqual(['"tudo certo?"']);
});

test("the completion knows the place: a statement, env's fields, a model, env.mode, a $value, a skill, a runbook, a struct's fields", () => {
  const a = analyze(docs, file, ctx);
  const labels = (offset: number, source = docs) => complete(analyze(source, file, ctx), offset, ctx);
  const statement = labels(at(docs, "feitos++"));
  expect(statement.from).toBe(at(docs, "feitos++"));
  const names = statement.items.map((i) => i.label);
  for (const n of ["foreach", "return", "think", "text", "D", "glob", "achar", "arquivos", "feitos", "doc", "d", "pasta", "env"]) expect(names).toContain(n);
  expect(statement.items.find((i) => i.label === "glob")).toMatchObject({ kind: "function", insert: "glob(" });
  expect(statement.items.find((i) => i.label === "pick")).toMatchObject({ kind: "function", detail: "pick(list) → an item: one of the list's items, drawn from the run's seed" });
  expect(labels(at(docs, "decide =", 3)).items.map((i) => i.label)).toEqual(["root", "mode", "model", "decide", "fallback", "temperature", "seed"]);
  expect(labels(at(docs, 'laptop/ollama/small"', 7))).toEqual({ from: at(docs, "laptop/ollama/small"), items: ctx.models!.map((m) => ({ label: m, kind: "model" })) });
  const mode = 'text main() {\n    env.mode = "pl';
  expect(labels(mode.length, mode).items.map((i) => i.label)).toEqual(["default", "acceptEdits", "plan"]);
  const cited = complete(a, at(docs, "$doc tem", 3), ctx);
  expect(cited.from).toBe(at(docs, "$doc tem", 1));
  expect(cited.items.map((i) => i.label)).toEqual(expect.arrayContaining(["pasta", "arquivos", "feitos", "doc"]));
  expect(labels(at(docs, "tom#", 2)).items).toEqual([{ label: "tom", kind: "skill", detail: "/skills/tom/SKILL.md" }]);
  writeFileSync(join(dir, "outro.runbook"), "text main() { return \"x\"; }\n");
  expect(labels(at(docs, 'achar.runbook"', 2)).items.map((i) => i.label)).toContain("outro.runbook");
  expect(labels(at(docs, "d.trecho", 2)).items).toEqual([{ label: "trecho", kind: "field", detail: "text" }, { label: "n", kind: "field", detail: "int" }]);
  // inside a plain text, nothing
  expect(labels(at(docs, "/*.md", 2)).items).toEqual([]);
});

test("the completion of #include \"…\" lists the runbooks next to this one, .runbook and .rb", () => {
  const folder = join(dir, "vizinhos");
  mkdirSync(folder, { recursive: true });
  for (const f of ["a.runbook", "b.rb", "c.txt", "main.rb"]) writeFileSync(join(folder, f), "");
  const source = '#include "';
  const got = complete(analyze(source, join(folder, "main.rb"), ctx), source.length, ctx);
  expect(got.items.map((i) => i.label).sort()).toEqual(["a.runbook", "b.rb"]);
  expect(got.items.every((i) => i.kind === "file")).toBe(true);
});

test("the definition: a variable's declaration, a function of an included runbook, the file of an #include, a skill's section", () => {
  const a = analyze(docs, file, ctx);
  expect(definition(a, at(docs, "arquivos)", 2), ctx)).toEqual({ file, start: { line: 11, col: 16 }, end: { line: 11, col: 24 } });
  expect(definition(a, at(docs, "$doc tem", 2), ctx)).toMatchObject({ file, start: { line: 13, col: 14 } });
  expect(definition(a, at(docs, "achar(", 1), ctx)).toEqual({ file: join(dir, "achar.runbook"), start: { line: 1, col: 1 }, end: { line: 4, col: 2 } });
  expect(definition(a, at(docs, '#include "', 2), ctx)).toMatchObject({ file: join(dir, "achar.runbook"), start: { line: 1, col: 1 } });
  expect(definition(a, at(docs, "#include <", 2), ctx)).toEqual({ file: "/skills/tom/SKILL.md", start: { line: 3, col: 1 }, end: { line: 3, col: 1 } });
  expect(definition(a, at(docs, "D d", 0), ctx)).toMatchObject({ start: { line: 4, col: 8 } });
});

test("the lenses are the last run's measures of each line, found in the trace by the file's path", () => {
  const sessions = join(dir, "sessions");
  mkdirSync(sessions, { recursive: true });
  const ev = (e: object) => JSON.stringify({ ts: "2026-11-30T21:38:00.000Z", session: "s1", ...e });
  writeFileSync(
    join(sessions, "20261130-213800-0001.jsonl"),
    [
      ev({ type: "prompt", content: "x" }),
      ev({ type: "runbook", name: "docs", phase: "start", file: "docs.runbook", runbook: "docs" }),
      ev({ type: "decide", token: "bool", model: "laptop/ollama/small", ms: 300, runbook: "docs", line: 14 }),
      ev({
        type: "runbook",
        name: "docs",
        phase: "end",
        runbook: "docs",
        lines: [
          { runbook: "docs", line: 14, kind: "bool", what: "x", runs: 4, ms: 1200, inputTokens: 1, outputTokens: 1, costUsd: 0, answers: { yes: 3, no: 1 }, retried: 1, defaults: 0 },
          { runbook: "achar", line: 2, kind: "list<text>", what: "y", runs: 1, ms: 900, inputTokens: 1, outputTokens: 1, costUsd: 0, answers: {}, retried: 0, defaults: 0 },
        ],
      }),
    ].join("\n") + "\n",
  );
  const last = lastRun(sessions, file)!;
  expect(last.session).toBe("20261130-213800-0001");
  expect(lenses(last)).toEqual([{ line: 14, text: "small · 4× · 0.3s each · yes 3 · no 1 · asked again 1" }]);
  // another folder's file of the same name is another runbook
  expect(lastRun(sessions, join(dir, "x", "outro.runbook"))).toBeUndefined();
  // the hover says it too
  expect(hover(analyze(docs, file, ctx), at(docs, "tem link"), last)!.text).toEndWith(`last run (${last.when}): small · 4× · 0.3s each · yes 3 · no 1 · asked again 1`);
});

test("the colors: a question's and a task's text apart from a plain text, a text alone too; keywords, types, functions, comments line by line", () => {
  const source = '#include <tom>\n/* a\n b */\ntext main() {\n    text x = ?("pergunta") ?? "não";\n    if ("sozinho?") "faça";\n    print(env.model + 2);\n}\n';
  const h = highlights(analyze(source, file, ctx)).map((x) => [source.slice(x.start, x.end), x.kind]);
  expect(h).toEqual([
    ["#include <tom>", "macro"],
    ["/* a", "comment"],
    [" b */", "comment"],
    ["text", "type"],
    ["main", "function"],
    ["text", "type"],
    ["x", "variable"],
    ["=", "operator"],
    ["?", "keyword"],
    ['"pergunta"', "question"],
    ["??", "operator"],
    ['"não"', "string"],
    ["if", "keyword"],
    ['"sozinho?"', "question"],
    ['"faça"', "task"],
    ["print", "function"],
    ["env", "variable"],
    ["model", "property"],
    ["+", "operator"],
    ["2", "number"],
  ]);
});

test("superpose and collapse are keywords, and orders before its number; a joint measurement's point names its variables; chi2() and round() explain themselves", () => {
  const source = 'text main() {\n    int orders = 2;\n    bool a;\n    int(1..2) b;\n    (a, b) = ?("x?") orders 2;\n    superpose ("q?") {\n        case "u": a = true;\n        case "v": a = false;\n    } collapse ?("qual?");\n    num r = round(chi2([a]), 2);\n    return "$r";\n}\n';
  const a = analyze(source, file, ctx);
  expect(a.problems).toEqual([]);
  const h = highlights(a).map((x) => [source.slice(x.start, x.end), x.kind]);
  expect(h.filter(([t]) => ["orders", "superpose", "collapse"].includes(t!))).toEqual([["orders", "variable"], ["orders", "keyword"], ["superpose", "keyword"], ["collapse", "keyword"]]);
  expect(a.checked!.points.map((p) => tokenLabel(p.token))).toEqual(["(a, b) one of 4", "u | v"]);
  expect(hover(a, at(source, "chi2"))!.text).toContain("Pearson's χ²");
  expect(hover(a, at(source, "round"))!.text).toContain("digits after the point");
  expect(complete(a, at(source, "orders 2")).items.find((i) => i.label === "orders")?.detail).toContain("each option once in each place");
});

test("the models a config names, for the completion: each provider's default, where to go on from, the model and the triage's", () => {
  const config = {
    locations: { laptop: { type: "machine", providers: { ollama: { type: "server", port: 11434, model: "qwen3:14b" }, claude: { type: "cli", preset: "claude" } } }, vertex: { type: "google", project: "p", model: "gemini-x" } },
    model: "laptop/claude/sonnet",
    triage: { model: "laptop/ollama/qwen2.5:7b" },
  } as unknown as Config;
  expect(configModels(config)).toEqual(["laptop/ollama/", "laptop/ollama/qwen3:14b", "laptop/claude/", "vertex/", "vertex/gemini-x", "laptop/claude/sonnet", "laptop/ollama/qwen2.5:7b"]);
});
