import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkRunbook } from "../src/core/runbook/check.ts";
import { parseRunbook } from "../src/core/runbook/parser.ts";
import { entropySource } from "../src/core/runbook/run.ts";
import type { Config } from "../src/core/types.ts";
import type { Shape } from "../src/core/runbook/shape.ts";

const check = (source: string, resolve?: (ref: string) => string) => checkRunbook(parseRunbook(source, "t.runbook"), resolve);
const errors = (source: string, resolve?: (ref: string) => string) => check(source, resolve).errors.map((e) => `${e.at!.line}: ${e.message}`);

test("the token comes from where the marker is, and with it who answers", () => {
  const c = check(`model forte = "x";
  text main() {
    if (?("a?")) print("1");
    while (not ?("b?") and ?("c?")) break;
    int(0..10) n = ?("quantos?");
    num m = ?("quanto?") ?? 0.5;
    switch (?("qual?")) { case "detalhe": case "sentido": break; default: break; }
    text t = ?("escreva");
    t += ?("mais") + "\\n";
    if (?("quantos?") > 3) print("x");
    bool b = ?forte("difícil?");
    return ?("fim");
  }`);
  expect(c.errors).toEqual([]);
  expect(c.points.map((p) => [p.marker.span.line, p.token, p.who])).toEqual([
    [3, { kind: "bool" }, "env.decide"],
    [4, { kind: "bool" }, "env.decide"],
    [4, { kind: "bool" }, "env.decide"],
    [5, { kind: "int", min: 0, max: 10 }, "env.decide"],
    [6, { kind: "num" }, "env.decide"],
    [7, { kind: "option", labels: ["detalhe", "sentido"] }, "env.decide"],
    [8, { kind: "text" }, "env.model"],
    [9, { kind: "text" }, "env.model"],
    [10, { kind: "num" }, "env.decide"],
    [11, { kind: "bool" }, "forte"],
    [12, { kind: "text" }, "env.model"],
  ]);
});

test("--dry's how often: per item of a foreach, inside an if's yes or no, in a function", () => {
  const c = check(readFileSync(join(import.meta.dir, "..", "examples", "hello.runbook"), "utf8"));
  expect(c.errors).toEqual([]);
  expect(c.points.map((p) => p.where)).toEqual(["per idioma", "per idioma · if L14 is yes"]);
  expect([...c.calls].sort()).toEqual(["print", "write"]);
  const f = check(`text pergunta(text x) { return ?("$x?"); }
  text main() { for (int i = 0; i < 2; i++) { if (len("a") > 0) print("x"); else pergunta("a"); } return ""; }`);
  expect(f.points.map((p) => p.where)).toEqual(["in pergunta()"]);
});

test("the models written in the text are named as the config names them, and checked before anything runs", () => {
  const known: Record<string, string> = { small: "laptop/o/small", big: "laptop/o/big" };
  const resolve = (ref: string) => {
    if (!known[ref]) throw new Error(`location "${ref}" is not declared`);
    return known[ref]!;
  };
  const c = check(`model forte = "big"; text main() { env.decide = "small"; env.model = "nope"; return ?forte("x"); }`, resolve);
  expect(c.models).toEqual({ decide: "laptop/o/small", vars: { forte: "laptop/o/big" } });
  expect(c.errors.map((e) => [e.at!.line, e.message])).toEqual([[1, 'location "nope" is not declared']]);
});

test("names, calls, break and return are checked, every problem at once", () => {
  expect(
    errors(`text main(model m) {
    print(y);
    x += 1;
    foo();
    read();
    break;
    if (true) { continue; }
    int z = 1;
    int z = 2;
    env.color = "red";
    q.f = 1;
    return;
  }
  void f() { return 1; }
  text read(text a) { return a; }`),
  ).toEqual([
    "1: main's m comes from the command line: bool, int, num, text or list",
    "2: y is not declared",
    "3: x is not declared",
    "4: foo() is not one of Kli's functions nor declared in the runbook",
    "5: read() takes 1 argument, not 0",
    "6: break goes inside a loop or a switch",
    "7: continue goes inside a loop",
    "9: z is already declared here",
    "10: env has no color: it has root, mode, model, decide, fallback, temperature, seed",
    "11: q is not declared",
    "12: main() returns text: return needs a value",
    "14: f() is void: it returns no value",
    "15: read is one of Kli's functions: give yours another name",
  ]);
  expect(errors("void f() {}")).toEqual(["1: a runbook needs a main(): text main() { … }"]);
});

test("a marker's problems: an unknown model, ex: lines that do not fit, a switch on numbers", () => {
  expect(
    errors(`text main() {
    bool a = ?forte("x");
    list<text> l = ?("quais?");
    bool b = ?("$x e $y?", ex("a", "yes"));
    switch (?("qual?", ex("a", "outro"))) { case "um": break; }
    int(1..3) n = ?("quantos?", ex("x", "7"));
    switch (?("qual?")) { case 1: break; }
    return "";
  }`).map((e) => e.replace(/^\d+: /, "")),
  ).toEqual([
    "?forte(…): forte is not declared (model forte = \"location/provider/model\";)",
    "x is not declared",
    "y is not declared",
    "an ex: line puts one value in the question, and this one cites 2 ($x, $y)",
    "this ex: answers outro, but the marker asks one of: um",
    "this ex: answers 7, but the marker asks a number from 1 to 3",
    'a switch on a question chooses between words: its cases are texts (case "detalhe":)',
  ]);
});

test("slice 2: a list or a struct asks env.model for JSON of its form; a task is a point of env.model; a struct's fields are checked", () => {
  const c = check(`struct D { text trecho; int(0..5) n; };
model forte = "x";
text main() {
    list<D> ds = ?("quais?") think;
    D um = ?("qual?");
    list<text> termos = ?("quais termos?");
    list nomes = ?("quais nomes?");
    foreach (d in ds) print(d.trecho + "\${d.n}");
    um.n = ?("quantos?");
    text r = !("corrija $um.trecho");
    !forte("revise");
    bool b = ?("ok?") think;
    return r;
}`);
  expect(c.errors).toEqual([]);
  const D: Shape = { kind: "struct", name: "D", fields: [["trecho", { kind: "text" }], ["n", { kind: "int", min: 0, max: 5 }]] };
  expect(c.points.map((p) => [p.marker.span.line, p.marker.kind, p.token, p.who])).toEqual([
    [4, "ask", { kind: "json", shape: { kind: "list", of: D } }, "env.model"],
    [5, "ask", { kind: "json", shape: D }, "env.model"],
    [6, "ask", { kind: "json", shape: { kind: "list", of: { kind: "text" } } }, "env.model"],
    [7, "ask", { kind: "json", shape: { kind: "list", of: { kind: "text" } } }, "env.model"],
    [9, "ask", { kind: "int", min: 0, max: 5 }, "env.decide"],
    [10, "task", undefined, "env.model"],
    [11, "task", undefined, "forte"],
    [12, "ask", { kind: "bool" }, "env.decide"],
  ]);
});

test("slice 2's problems: a field that is not there, think on a text, a struct in itself, an ex: that is not the JSON asked", () => {
  expect(
    errors(`struct A { text x; A a; };
struct D { text t; };
text main() {
    D d = ?("qual?");
    print(d.nada);
    text s = ?("escreva") think;
    list<D> l = ?("quais em $s?", ex("a", "[{\\"t\\": 1}]"), ex("b", "nada"));
    !nao("faça");
    3.x = 1;
    return "";
}`),
  ).toEqual([
    "1: struct A contains itself (through a): a JSON value has an end",
    "5: d is a D: it has t, not nada",
    "6: think asks for reasoning before an answer that closes in a word, a number or JSON; a text is written out already",
    "7: this ex: answers nada, but the marker asks JSON of a list<D>",
    "8: !nao(…): nao is not declared (model nao = \"location/provider/model\";)",
    "9: only env's fields and a struct's take a value: 3 is int",
  ]);
});

test("#include: the skill found, without its front matter, whole or a section; a missing one or section is said at its line", () => {
  const files: Record<string, string> = {
    tom: "---\nname: tom\ndescription: o tom\n---\n\n# Tom\n\nSeja breve.\n",
    regras: "# Regras\n\n## 1. Junção\n\nJunte tudo.\n\n### Detalhe\n\nMais.\n\n## 2. Saídas\n\nVárias.\n",
  };
  const skill = (name: string) => (files[name] ? { path: `/s/${name}/SKILL.md`, text: files[name]! } : undefined);
  const c = checkRunbook(parseRunbook(`#include <tom>\n#include <regras#juncao> for decisions\n#include <regras#saida>\n#include <falta>\n#include <regras#nenhuma>\ntext main() { return ""; }`), undefined, { skill });
  expect(c.skills).toEqual([
    { name: "tom", decisions: false, path: "/s/tom/SKILL.md", text: "# Tom\n\nSeja breve." },
    { name: "regras", section: "juncao", decisions: true, path: "/s/regras/SKILL.md", text: "## 1. Junção\n\nJunte tudo.\n\n### Detalhe\n\nMais." },
    { name: "regras", section: "saida", decisions: false, path: "/s/regras/SKILL.md", text: "## 2. Saídas\n\nVárias." },
  ]);
  expect(c.errors.map((e) => `${e.at!.line}: ${e.message}`)).toEqual([
    "4: skill falta not found: looked for falta/SKILL.md in ~/.kli/skills, ~/.claude/skills and .claude/skills from / to the runbook's folder",
    "5: skill regras (/s/regras/SKILL.md): no section is \"nenhuma\": the sections are Regras, 1. Junção, Detalhe, 2. Saídas",
  ]);
});

test("stack(): a model that is a stack, checked by the config", () => {
  const stack = (name: string) => {
    if (name !== "banca") throw new Error(`the config has no stack ${name}`);
  };
  const c = checkRunbook(parseRunbook(`model banca = stack("banca");\nmodel outra = stack("nada");\ntext main() { bool b = ?banca("ok?"); return ""; }`), undefined, { stack });
  expect(c.models.vars).toEqual({ banca: "stack:banca", outra: "stack:nada" });
  expect(c.errors.map((e) => `${e.at!.line}: ${e.message}`)).toEqual(["2: the config has no stack nada"]);
});

test("#include \"x.runbook\": its functions are checked like ours; a missing file, a cycle and a problem inside it are said, each in its file", () => {
  const files: Record<string, string> = {
    "a.runbook": '#include "b.runbook"\ntext main(text x) { return b(x); }',
    "b.runbook": '#include "a.runbook"\ntext main(text y) { return y; }',
    "ok.runbook": 'struct R { text t; };\nR main(text s, int n = 1) { return ?("resuma $s"); }\nint dobro(int n) { return n * 2; }',
    "ruim.runbook": "text main() {\n  return nada;\n}",
  };
  const runbook = (path: string) => (files[path] !== undefined ? { file: path, source: files[path]! } : undefined);
  const c = checkRunbook(
    parseRunbook(`#include "ok.runbook"\n#include "falta.runbook"\n#include "ruim.runbook"\n#include "a.runbook"\ntext main() {\n  R r = ok("x");\n  ok();\n  int d = dobro(2);\n  return r.t;\n}`, "main.runbook"),
    undefined,
    { runbook },
  );
  expect(c.errors.map((e) => `${e.where?.file ?? "main.runbook"}:${e.at!.line}: ${e.message}`)).toEqual([
    "main.runbook:2: runbook falta.runbook not found next to main.runbook",
    "ruim.runbook:2: nada is not declared",
    "b.runbook:1: #include cycle: a.runbook → b.runbook → a.runbook",
    "main.runbook:7: ok() takes 1 to 2 arguments, not 0",
  ]);
  // a call to an included runbook is a point of --dry, with how many points it has
  expect(c.points.filter((p) => p.runbook).map((p) => [p.marker.span.line, p.runbook])).toEqual([
    [6, { file: "ok.runbook", points: 1 }],
    [7, { file: "ok.runbook", points: 1 }],
  ]);
  expect([...c.imported]).toEqual([["ok", "ok"], ["dobro", "ok"], ["ruim", "ruim"], ["a", "a"]]);
});

test("from list: env.decide chooses one of the items; the value has the item's type; a value that is not a list is said", () => {
  const c = check(`struct P { text n; };\ntext main() {\n  list<P> ps = [];\n  P p = ?("qual?") from ps;\n  text t = ?("qual?") from "abc";\n  return p.n;\n}`);
  expect(c.points.map((p) => [p.marker.span.line, p.token, p.who])).toEqual([
    [4, { kind: "choice" }, "env.decide"],
    [5, { kind: "choice" }, "env.decide"],
  ]);
  expect(c.errors.map((e) => `${e.at!.line}: ${e.message}`)).toEqual(['5: from takes a list to choose from: "abc" is text']);
});

test("env.mode takes a text: the word alone is said, with how to write it", () => {
  expect(errors('text main() { env.mode = plan; return ""; }')).toEqual(['1: env.mode takes a text: env.mode = "plan";']);
  expect(errors('text main() { env.mode = "acceptEdits"; return ""; }')).toEqual([]);
});

test("slice 4: a text alone asks what a marker in its place would, and two words without quotes are said", () => {
  const c = check(`text main() {
    if ("a?") print("1");
    while (not "b?" or "c?") break;
    switch ("qual?") { case "detalhe": case "sentido": break; }
    "faça";
    do {
      "melhore";
    } while ("de novo?");
    return "fim";
  }`);
  expect(c.errors).toEqual([]);
  expect(c.points.map((p) => [p.marker.span.line, p.marker.kind, p.token ?? null, p.who])).toEqual([
    [2, "ask", { kind: "bool" }, "env.decide"],
    [3, "ask", { kind: "bool" }, "env.decide"],
    [3, "ask", { kind: "bool" }, "env.decide"],
    [4, "ask", { kind: "option", labels: ["detalhe", "sentido"] }, "env.decide"],
    [5, "task", null, "env.model"],
    // a do's body before its condition, as written and as it runs
    [7, "task", null, "env.model"],
    [8, "ask", { kind: "bool" }, "env.decide"],
  ]);
  expect(errors('text main() { corrija tudo; return "x"; }')).toEqual(['1: corrija tudo is not code: a line in words is a task in quotes ("corrija tudo";), and corrija is not a type']);
  // a declaration of a type that is there is code
  expect(errors('struct R { text a; };\ntext main() { R r; return r.a; }')).toEqual([]);
});

test("slice 4: what a typo makes of a marker is said (the lab's experiment 5): a lost sign, a ? typed as !, a ! typed as ?", () => {
  expect(errors(`text main() {
    text a = ("escreva");
    if (!("acabou?")) print("x");
    list<text> l = !("os nomes");
    switch (!("a ou b?")) { case "a": break; }
    int n = !("quantos?");
    ?("corrija o texto");
    if (("acabou?")) print("y");
    return a + !("resuma");
  }`)).toEqual([
    '2: a text alone in parentheses: a question is ?("…"), a task !("…")',
    '3: a task gives a text, not yes or no: a question is ?("…"), and not is written not',
    '4: a task gives a text, not JSON: a question is ?("…")',
    '5: a task gives a text, not one of the cases: a question is ?("…")',
    '6: a task gives a text, not a number: a question is ?("…")',
    '7: the answer of this question goes nowhere: a task, which does something, is !("…")',
  ]);
});

test("check() takes nothing: it runs the project's own check, never a command written in the text; it gives code and out", () => {
  expect(errors(`text main() { x = check("rm -rf ."); return ""; }`)).toEqual(["1: check() takes 0 arguments, not 1"]);
  expect(errors(`text main() { x = check(); int c = x.code; text o = x.out; return x.ok; }`)).toEqual(["1: x gives code and out, not ok"]);
  expect(errors(`text main() { return check().status; }`)).toEqual(["1: check() gives code and out, not status"]);
  expect(errors(`text check() { return ""; } text main() { return check(); }`)).toEqual(["1: check is one of Kli's functions: give yours another name"]);
});

test("slice 5: random, pick and shuffle; pick gives the list's item, with its type; env.seed is a text of hex digits", () => {
  const c = check(`struct P { text nome; };
text main() {
    num r = random();
    list<P> ps = json("[]");
    text t = pick(ps).idade;
    list<text> cores = shuffle(?("liste três cores"));
    text c = pick(cores) + pick(shuffle(ps)).nome;
    int n = pick(3);
    num q = random(1);
    env.seed = 42;
    env.seed = "xyz";
    env.seed = "9F2C";
    text s = "vem de um valor";
    env.seed = s;
    return env.seed;
}`);
  const seed = 'env.seed is a text of hex digits, up to 64 (a run\'s seed, as kli sessions and the end of kli run show it): env.seed = "9f2c";';
  expect(c.errors.map((e) => `${e.at!.line}: ${e.message}`)).toEqual([
    "5: pick(ps) is a P: it has nome, not idade",
    "8: pick() takes a list, and 3 is int",
    "9: random() takes 0 arguments, not 1",
    `10: ${seed}`,
    `11: ${seed}`,
  ]);
  // a marker given to shuffle or pick is asked for a list
  expect(c.points.map((p) => p.token)).toEqual([{ kind: "json", shape: { kind: "list", of: { kind: "text" } } }]);
});

test("slice 5, part 3: sample() asks what its list holds, n times; p(), entropy() and minentropy() take an answer's variable or a list", () => {
  const c = check(`struct D { text trecho; };
text main() {
    list<bool> r = sample(?("é trabalho da stack?"), 20);
    list<D> ds = sample(?("um trecho"), 3);
    list<text> fs = sample(?("qual arquivo?") from ["a", "b"], 5);
    num x = p(r) + entropy(fs) + minentropy(sample(?("cor?"), 2));
    list<bool> t = sample("é trabalho?", 3);
    list<bool> z = sample(?("sim?"), 0);
    int n = ?("quantos?");
    D d = ?("um trecho");
    num y = p(n) + p(d) + entropy(3);
    return "";
}`);
  expect(c.errors.map((e) => `${e.at!.line}: ${e.message}`)).toEqual([
    '7: sample() takes a question and how many times to ask it: sample(?("…"), 20)',
    '8: sample() asks a question 1 or more times: sample(?("…"), 20)',
    '11: p() of n, int: only yes or no and a from list\'s option have their distribution in one answer; sample the question: list<int> r = sample(?("…"), 20); p(r)',
    '11: p() of d, struct: only yes or no and a from list\'s option have their distribution in one answer; sample the question: list<D> r = sample(?("…"), 20); p(r)',
    '11: entropy() takes the variable a question answered, entropy(limpo), or a list of answers, entropy(sample(?("…"), 20))',
  ]);
  // each sample's question is the list's item: yes or no, a struct's JSON, a choice; a list with no type, a text
  expect(c.points.slice(0, 4).map((p) => [p.token?.kind, p.where])).toEqual([
    ["bool", "20 samples"], ["json", "3 samples"], ["choice", "5 samples"], ["text", "2 samples"],
  ]);
  // only a variable's answer asks for logprobs; lists count
  expect(c.spreads).toBe(false);
  expect(check('text main() {\n    bool b = ?("sim?");\n    return "${p(b)}";\n}').spreads).toBe(true);
});

test("slice 5, part 4: pulse() takes a source Kli knows and, to start from a time, one with its date and zone, the same pulse anywhere", () => {
  expect(
    errors(`text main(text t) {
    env.seed = pulse("nist");
    text a = pulse("nist", "2026-12-06 14:00 -03:00") + pulse("nist", "2026-12-06T17:00Z") + pulse("nist", t);
    text b = pulse("rf") + pulse("nist", "14:00") + pulse("nist", "2026-12-06 14:00");
    text c = pulse();
    return a + b + c;
}`),
  ).toEqual([
    '4: pulse()\'s time is a date, a time and its zone, so that it is the same pulse anywhere: "2026-12-06 14:00 -03:00" or "2026-12-06 17:00 UTC", not "14:00"',
    '4: pulse()\'s time is a date, a time and its zone, so that it is the same pulse anywhere: "2026-12-06 14:00 -03:00" or "2026-12-06 17:00 UTC", not "2026-12-06 14:00"',
    "5: pulse() takes 1 to 2 arguments, not 0",
  ]);
  // a runbook's own function cannot take the name
  expect(errors(`text pulse() {\n    return "";\n}\ntext main() {\n    return pulse("nist");\n}`)).toEqual(["1: pulse is one of Kli's functions: give yours another name"]);
});

test("slice 5, part 6: pulse() also takes a physical source the config names in \"entropy\", and with it no time: it gives its bytes now", () => {
  const source = `text main(text t) {
    env.seed = pulse("lab");
    text a = pulse("rf") + pulse("lab", "2026-12-06 14:00 -03:00") + pulse(t);
    return a + pulse("nist");
}`;
  const program = () => parseRunbook(source, "t.runbook");
  // where Kli runs, the config says which sources there are
  const config = { entropy: { lab: { url: "http://lab:8787" } } } as unknown as Config;
  const c = checkRunbook(program(), undefined, { entropy: (name) => void entropySource(config, name) });
  expect(c.errors.map((e) => `${e.at!.line}: ${e.message}`)).toEqual([
    '3: pulse() takes a source of entropy: "nist" (NIST\'s beacon), "system" (this machine\'s generator) or one of the config\'s "entropy" (lab), not "rf"',
    '3: pulse("lab") takes no time: a physical source gives its bytes now, and only NIST\'s beacon has pulses of other times',
  ]);
  expect([...c.pulses]).toEqual(["lab", "rf", "", "nist"]);
  // a config with no "entropy" says how to name one
  expect(checkRunbook(program(), undefined, { entropy: (name) => void entropySource({} as Config, name) }).errors[0]?.message).toBe(
    'pulse() takes a source of entropy: "nist" (NIST\'s beacon), "system" (this machine\'s generator), or a physical one the config names in "entropy", as "lab": { "url": "http://…:8787" }',
  );
  // without a config (an editor with none), only the time is checked
  expect(errors(source)).toEqual(['3: pulse("lab") takes no time: a physical source gives its bytes now, and only NIST\'s beacon has pulses of other times']);
});

test('pulse() ?? : a source the config does not name is no mistake then, the ?? decides; after ?? goes a seed, a text; pulse("system") takes no time; --dry gets the order', () => {
  const source = `text main(text t) {
    env.seed = pulse("rf") ?? pulse("nist") ?? pulse("system");
    text a = pulse("lab") ?? pulse(t) ?? "9f2c";
    text b = pulse("lab") ?? 3;
    return a + pulse("system", "2026-12-06 14:00 -03:00") + pulse("gone");
}`;
  const config = { entropy: { lab: { url: "http://lab:8787" } } } as unknown as Config;
  const c = checkRunbook(parseRunbook(source, "t.runbook"), undefined, { entropy: (name) => void entropySource(config, name) });
  expect(c.errors.map((e) => `${e.at!.line}: ${e.message}`)).toEqual([
    "4: after pulse() ?? goes a seed, a text (another pulse(), pulse(\"nist\")), and 3 is int",
    '5: pulse("system") takes no time: this machine\'s generator gives its bytes now, and only NIST\'s beacon has pulses of other times',
    '5: pulse() takes a source of entropy: "nist" (NIST\'s beacon), "system" (this machine\'s generator) or one of the config\'s "entropy" (lab), not "gone"',
  ]);
  expect(c.pulseOrders).toEqual([["rf", "nist", "system"], ["lab", "", "?? value"], ["lab", "?? value"]]);
  expect([...c.unnamed]).toEqual(["rf"]);
  expect([...c.pulses]).toEqual(["rf", "nist", "system", "lab", "", "gone"]);
});

test("slice 5, part 5: orders on a question with options; (a, b) = ?(\"…\") takes its combinations from the types or from a list", () => {
  const c = check(`text main() {
    text cor = ?("qual?") from ["a", "b", "c"] orders 3;
    switch (?("bom?") orders 2) { case "sim": break; case "não": break; }
    bool quebra;
    int(1..3) gravidade;
    (quebra, gravidade) = ?("o que $cor faz?");
    text tipo;
    bool urgente;
    (tipo, urgente) = ?("que issue?") from [["bug", true], ["docs", false]] ?? ["bug", false];
    num x = p(gravidade) + chi2([1, 2], [1, 2, 3]) + round(2.555, 2);
    return cor;
}`);
  expect(c.errors).toEqual([]);
  expect(c.points.map((p) => [p.marker.span.line, p.token?.kind, p.where])).toEqual([
    [2, "choice", "once · in 3 orders"],
    [3, "option", "once · in 2 orders"],
    [6, "choice", "once"],
    [9, "choice", "once"],
  ]);
  // from the types, the combinations are known before it runs: yes and no, each number of the range
  expect(c.points[2]!.token).toEqual({
    kind: "choice",
    joint: ["quebra", "gravidade"],
    options: ["quebra: yes; gravidade: 1", "quebra: yes; gravidade: 2", "quebra: yes; gravidade: 3", "quebra: no; gravidade: 1", "quebra: no; gravidade: 2", "quebra: no; gravidade: 3"],
  });
  expect(c.points[3]!.token).toEqual({ kind: "choice", joint: ["tipo", "urgente"] });
  expect(c.points.every((p) => p.who === "env.decide")).toBe(true);
  expect(
    errors(`text main() {
    bool b = ?("sim?") orders 2;
    text t = ?("qual?") from ["a"] orders 1;
    switch (?("bom?") orders 3) { case "sim": break; case "não": break; }
    text tipo;
    list l;
    int n = 3;
    (tipo, b) = ?("o quê?");
    (b, l) = ?("o quê?") from [];
    (b, novo) = ?("o quê?");
    (b, b) = ?("o quê?");
    int(1..40) m;
    (n, m, b) = ?("o quê?");
    x = 3;
    (b, x) = ?("o quê?");
    num y = chi2(3) + round("a");
    return "";
}`),
  ).toEqual([
    "2: orders asks in several orders of the options (a switch's cases, a from list, a joint measurement's combinations), and this question gives yes or no",
    "3: orders asks in 2 or more orders of the options: orders 4",
    "4: orders 3 of 2 cases: 2 at most, each case once in each place",
    '8: tipo has no options of its own: give the combinations, (tipo, b) = ?("…") from [[…], …]; a bool or an int(a..b) needs none',
    "9: l is list: a joint measurement gives each variable one value, a bool, an int, a num or a text",
    "10: novo is not declared: declare each variable first (bool novo;), its type says what it holds",
    "11: b is measured twice here",
    "13: n has no options of its own: give the combinations, (n, m, b) = ?(\"…\") from [[…], …]; a bool or an int(a..b) needs none",
    "15: x has no type written: declare it with one (bool x;) before measuring it",
    "16: chi2() takes the answers in a list, and 3 is int",
  ]);
  expect(errors('text main() {\n    int(1..10) a;\n    int(1..10) b;\n    (a, b) = ?("o quê?");\n    return "";\n}')).toEqual(["4: (a, b) makes 100 combinations, more than 50: give the ones that can be, with from"]);
});

test("slice 5, part 5: superpose's worlds are checked each in its own scope; collapse asks one of their cases; a world that may change the folder works in a copy", () => {
  const c = check(`text main(text d) {
    text r = "";
    superpose (?("$d é detalhe ou muda o sentido?")) {
        case "detalhe": !("corrija $d");
        case "sentido":
            r += "muda";
            break;
    } collapse ?("qual resultado está certo?");
    superpose ("vale a pena?") {
        case "sim": r = "s";
        case "não": r = "n";
    } collapse "qual ficou melhor?";
    return r;
}`);
  expect(c.errors).toEqual([]);
  expect(c.points.map((p) => [p.marker.span.line, p.marker.kind, p.token?.kind, p.where])).toEqual([
    [4, "task", undefined, "world detalhe"],
    [8, "ask", "option", "collapse of L3"],
    [12, "ask", "option", "collapse of L9"],
  ]);
  expect(c.points[1]!.token).toEqual({ kind: "option", labels: ["detalhe", "sentido"] });
  // the first one's worlds may change the folder (a task): they work in copies; the second's only change variables
  expect([...c.copies].map((s) => s.span.line)).toEqual([3]);
  expect(
    errors(`text main() {
    superpose (?forte("a?") think) {
        case "a":
            env.root = "x";
            return "a";
        case "A":
            superpose (?("b")) { case "x": break; case "y": break; } collapse ?("c");
            continue;
    } collapse ?("c") from ["a"];
    superpose (?("a")) { case "só": break; } collapse ?("c");
    return "";
}`),
  ).toEqual([
    "2: superpose's question is not asked: every case runs, and collapse's question chooses; a model, a vote, think, from, orders, in, ex() and ?? go on that one",
    "4: a world runs where the superpose put it, with the run's permission and seed: env.root goes before superpose",
    "5: a world ends at the end of its case: return goes after collapse, with what the chosen world left",
    "6: case A appears twice",
    "7: a superpose inside a world: the worlds do not split again",
    "8: continue goes inside a loop",
    "9: collapse's question chooses one of the worlds: it takes no from",
    '10: a superpose has two or more worlds: case "a": … case "b": …',
  ]);
});
