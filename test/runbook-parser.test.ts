import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isRunbookFile, lex, looksLikeRunbook, parseRunbook, RUNBOOK_EXTENSIONS, runbookFunction, runbookName, RunbookError, type Ask, type Expr, type Program, type Stmt } from "../src/core/runbook/parser.ts";

const hello = readFileSync(join(import.meta.dir, "..", "examples", "hello.runbook"), "utf8");

const body = (p: Program, fn = "main"): Stmt[] => {
  const f = p.functions.find((x) => x.name === fn)!;
  return f.body.kind === "block" ? f.body.body : [];
};

function problem(source: string): { line: number; col: number; message: string } {
  try {
    parseRunbook(source);
  } catch (e) {
    const r = e as RunbookError;
    return { line: r.at!.line, col: r.at!.col, message: r.message };
  }
  throw new Error("it parsed");
}

test("the tokens, spaces and comments included, give the text back as it was", () => {
  for (const source of [hello, "text main() {\r\n  /* a\n comment */ return \"x\"; // end\n}\n", "  \n"]) expect(lex(source).map((t) => t.text).join("")).toBe(source);
  expect(parseRunbook(hello).tokens.map((t) => t.text).join("")).toBe(hello);
});

test("the hello world: main with an argument, a list, a foreach, an if with a marker, and where each one is", () => {
  const p = parseRunbook(hello, "hello.runbook");
  const main = p.functions[0]!;
  expect(main.name).toBe("main");
  expect(main.returns.name).toBe("text");
  expect(main.params.map((x) => [x.name, x.type.name])).toEqual([["quem", "text"]]);
  const stmts = body(p);
  expect(stmts.map((s) => s.kind)).toEqual(["var", "var", "foreach", "expr", "return"]);
  const each = stmts[2] as Extract<Stmt, { kind: "foreach" }>;
  expect(each.name).toBe("idioma");
  const ifs = (each.body as Extract<Stmt, { kind: "block" }>).body[0] as Extract<Stmt, { kind: "if" }>;
  const cond = ifs.cond as Ask;
  expect(cond.kind).toBe("ask");
  expect(cond.span.line).toBe(14);
  // the value cited goes in a <var> block; the question keeps $idioma, in the quotes the runbook writes as \"
  expect(cond.parts.map((x) => ("text" in x ? x.text : "ref" in x ? `$${x.ref}` : "${…}"))).toEqual(['"', "$idioma", '" é uma língua de um povo de verdade?']);
  expect(ifs.else?.kind).toBe("expr");
});

test("a marker: its question in one paragraph, $name and $name.field cited, ${…} inline, ex: lines and ??", () => {
  const p = parseRunbook(`text main() {
    x = ?("por que o CI falhou, pela saída $saida e $d.trecho (\${len(itens)} itens), custa \\$5?", ex("ECONNRESET while downloading bun", "instavel"), ex("no space left", "infraestrutura")) ?? "codigo";
    return x;
  }`);
  const ask = (body(p)[0] as Extract<Stmt, { kind: "assign" }>).value as Ask;
  expect(ask.parts.map((x) => ("text" in x ? x.text : "ref" in x ? `<${x.ref}>` : "<inline>"))).toEqual([
    "por que o CI falhou, pela saída ",
    "<saida>",
    " e ",
    "<d.trecho>",
    " (",
    "<inline>",
    " itens), custa $5?",
  ]);
  expect(ask.examples.map((e) => [e.input, e.answer])).toEqual([
    ["ECONNRESET while downloading bun", "instavel"],
    ["no space left", "infraestrutura"],
  ]);
  expect(ask.orElse).toMatchObject({ kind: "text", parts: ["codigo"] });
});

test("a marker with a model of its own, ranges, durations, switch cases that share a body, for and do", () => {
  const p = parseRunbook(`model forte = "vertex/google/gemini-3.1-pro-preview";
  void main() {
    int(0..10) n = ?forte("quantos?");
    num(-1..1) z = 0.5;
    sleep(10min);
    for (int i = 0; i < 3; i++) { continue; }
    do { n--; } while (n > 0);
    switch (?("qual?")) {
      case "a": case "b c":
        break;
      case -1:
      default:
        print("x");
    }
  }`);
  expect(p.globals[0]).toMatchObject({ kind: "var", name: "forte", type: { name: "model" } });
  const [n, z, sleep, loop, again, sw] = body(p) as any[];
  expect(n.type).toMatchObject({ name: "int", min: 0, max: 10 });
  expect(n.init).toMatchObject({ kind: "ask", model: "forte" });
  expect(z.type).toMatchObject({ min: -1, max: 1 });
  expect(sleep.expr.args[0].value).toBe(600_000);
  expect(loop).toMatchObject({ kind: "for", init: { kind: "var", name: "i" }, step: { kind: "step", op: "++" } });
  expect(again).toMatchObject({ kind: "do", cond: { kind: "binary", op: ">" } });
  expect(sw.cases.map((c: any) => [c.labels, c.isDefault])).toEqual([
    [["a", "b c"], false],
    [[-1], true],
  ]);
});

test("precedence: not before and before or; comparison before and; * before +; env.model is a field", () => {
  const p = parseRunbook(`void main() { x = not a and b or c == 1 + 2 * 3; env.model = "m"; }`);
  const [x, env] = body(p) as any[];
  expect(x.value).toMatchObject({ op: "or", left: { op: "and", left: { op: "not" } }, right: { op: "==", right: { op: "+", right: { op: "*" } } } });
  expect(env.target).toMatchObject({ kind: "member", field: "model", object: { name: "env" } });
});

test("a problem says where it is and what to write instead", () => {
  expect(problem("text main() {\n  if (a && b) x();\n}")).toEqual({ line: 2, col: 9, message: "write and instead of &&" });
  expect(problem("text main() { x = !y; }").message).toBe("write not instead of ! (the ! is for tasks, !(\"…\"))");
  expect(problem('text main() { x = "a\nb"; }').message).toBe("this text has no closing quote on its line");
  expect(problem("text main() { sleep(10seg); }").message).toMatch(/a duration is written 10s, 5min/);
  expect(problem("text main() { return 1 }")).toEqual({ line: 1, col: 24, message: "expected ; before }" });
  expect(problem("text main() { return 1")).toMatchObject({ message: "expected ; at the end" });
  expect(problem("text main() {\n  x = ?{ sem fim };\n}")).toMatchObject({ line: 2, col: 7, message: 'write ?("…"): a marker\'s text goes in quotes, as any text (the ?{ } form changed in Kli 0.7)' });
  expect(problem("text main() { int(5..1) x = 3; }").message).toBe("the range 5..1 is empty");
  expect(problem("main() {}").message).toMatch(/expected a function/);
});

test("thread t; opens a conversation, and in t puts a question in it, before its ??", () => {
  const source = 'text main() {\n  thread t;\n  text a = ?("um") in t;\n  return ?forte("dois") in t ?? "nada"; // fim\n}';
  const p = parseRunbook(source);
  expect(p.tokens.map((t) => t.text).join("")).toBe(source);
  const body = (p.functions[0]!.body as { body: { kind: string; init?: unknown; value?: unknown; type?: { name: string } }[] }).body;
  expect(body[0]).toMatchObject({ kind: "var", name: "t", type: { name: "thread" } });
  expect(body[1]!.init).toMatchObject({ kind: "ask", thread: { name: "t", span: { line: 3, col: 23 } } });
  expect(body[2]!.value).toMatchObject({ kind: "ask", model: "forte", thread: { name: "t" }, orElse: { kind: "text" } });
  // the in of a foreach is the loop's
  expect(() => parseRunbook('void main() { foreach (x in split(?("a"), ",")) print(x); }')).not.toThrow();
  expect(problem('void main() { !("faça") in t; }').message).toMatch(/^a task is not part of a conversation/);
  expect(problem('void main() { "faça" in t; }').message).toMatch(/^a task is not part of a conversation/);
  expect(problem('void main() { if ("é?" in t) print("x"); }').message).toMatch(/with in, write the marker/);
  expect(problem('text main() { return ?("a") ?? "b" in t; }').message).toMatch(/^in goes before the \?\?/);
  expect(problem('text main() { return ?("a") in t from l; }').message).toMatch(/^from has no place in a conversation/);
  expect(problem('text main() { return ?("a") in 3; }').message).toMatch(/^expected the thread after in/);
});

test("slice 5, part 5: orders after a question, (a, b) = ?(\"…\") and superpose, with its worlds and collapse", () => {
  const source = `text main() {
    text c = ?("qual?") from cores orders 4 ?? "azul";
    (tipo, urgente) = ?("que issue é $i?") from combos;
    switch (?("bom?") orders 2) { case "a": break; case "b": break; }
    superpose ("$d é detalhe?") {
        case "detalhe": !("corrija");
        case "sentido": r += "x";
    } collapse ?forte("qual ficou certo?") orders 2;
    return c;
}`;
  const p = parseRunbook(source);
  expect(p.tokens.map((t) => t.text).join("")).toBe(source);
  const [c, joint, sw, sup] = body(p);
  expect(c).toMatchObject({ kind: "var", init: { kind: "ask", orders: 4, from: { kind: "name", name: "cores" }, orElse: { kind: "text" } } });
  expect(joint).toMatchObject({ kind: "joint", targets: [{ name: "tipo" }, { name: "urgente" }], value: { kind: "ask", from: { kind: "name", name: "combos" } }, span: { line: 3 } });
  expect(sw).toMatchObject({ kind: "switch", subject: { kind: "ask", orders: 2 } });
  expect(sup).toMatchObject({ kind: "superpose", subject: { kind: "ask", free: true }, cases: [{ labels: ["detalhe"], body: [{ kind: "expr" }] }, { labels: ["sentido"], body: [{ kind: "assign" }] }], judge: { kind: "ask", model: "forte", orders: 2 }, span: { line: 5 } });
  // what is not one of them is said
  expect(problem('text main() { x = ?("a") from l orders; }').message).toBe('orders takes how many orders, a whole number: ?("…") from list orders 4');
  expect(problem('text main() { if ("a" orders 2) {} }').message).toBe('a text alone is asked as it is: with orders, write the marker, ?("…") orders …');
  expect(problem('text main() { superpose (?("a")) { case "a": break; default: break; } collapse ?("b"); }').message).toBe("superpose runs every case: a default has no place in it");
  expect(problem('text main() { superpose (?("a")) { case "a": case "b": break; } collapse ?("b"); }').message).toBe("superpose runs each case on its own, as a world: one label each, with its body (a world that does nothing is break;)");
  expect(problem('text main() { superpose (?("a")) { case 1: break; } collapse ?("b"); }').message).toBe('a world is named by a text: case "detalhe":');
  expect(problem('text main() { superpose (?("a")) { case "a": break; case "b": break; } }').message).toMatch(/^a superpose ends with collapse/);
  expect(problem('text main() { superpose (x) { case "a": break; } collapse ?("b"); }').message).toMatch(/^superpose takes the question whose answers all run/);
  expect(problem('text main() { superpose (?("a")) { case "a": break; } collapse x; }').message).toMatch(/^collapse takes a question/);
  expect(problem('text main() { collapse ?("b"); }').message).toMatch(/^collapse goes after the \} of a superpose/);
  expect(problem("text main() { (a, b) = 3; }").message).toBe('(a, b) = takes a question, ?("…"): one answer gives each its value');
  expect(problem('superpose (?("a")) {}').message).toBe("superpose goes inside a function");
});

test("slice 2: a struct, #include of a skill (a section, for decisions), a task, think after a question", () => {
  const source = `#include <kli-entrega>          // the tone of the texts
#include <kli-stacks#junção> for decisions

struct Divergencia {
    text trecho;
    list<int(1..4)> aulas;
};

Divergencia uma(text t) { return ?("onde $t?"); }

int main() {
    list<Divergencia> achadas = ?("onde?") think ?? [];
    foreach (Divergencia d in achadas) !forte("corrija $d.trecho");
    text r = !("resuma");
    return 0;
}
`;
  const p = parseRunbook(source);
  expect(p.tokens.map((t) => t.text).join("")).toBe(source);
  // a comment after a directive is a comment
  expect(p.tokens.find((t) => t.kind === "directive")!.text).toBe("#include <kli-entrega>");
  expect(p.tokens.find((t) => t.kind === "comment")!.text).toBe("// the tone of the texts");
  expect(p.includes.map(({ span, ...i }) => [span.line, i])).toEqual([
    [1, { name: "kli-entrega", decisions: false }],
    [2, { name: "kli-stacks", section: "junção", decisions: true }],
  ]);
  expect(p.structs).toMatchObject([{ name: "Divergencia", fields: [{ name: "trecho", type: { name: "text" } }, { name: "aulas", type: { name: "list", of: { name: "int", min: 1, max: 4 } } }] }]);
  expect(p.functions[0]).toMatchObject({ name: "uma", returns: { name: "struct", struct: "Divergencia" } });
  const [list, each, task] = body(p);
  expect(list).toMatchObject({ kind: "var", type: { name: "list", of: { name: "struct", struct: "Divergencia" } }, init: { kind: "ask", think: true, orElse: { kind: "list" } } });
  expect(each).toMatchObject({ kind: "foreach", type: { name: "struct", struct: "Divergencia" }, body: { kind: "expr", expr: { kind: "task", model: "forte", parts: [{ text: "corrija " }, { ref: "d.trecho" }] } } });
  expect(task).toMatchObject({ kind: "var", init: { kind: "task", parts: [{ text: "resuma" }] } });
});

test("slice 2's problems say what to write", () => {
  expect(problem("#include <x> for decisions\ntext main() {}").message).toMatch(/^for decisions takes a section: #include <name#section> for decisions/);
  expect(problem("#include kli\ntext main() {}").message).toMatch(/^#include takes a skill/);
  expect(problem("#define X 1\ntext main() {}").message).toMatch(/^unknown directive #define/);
  expect(problem("struct D { text a; }\ntext main() {}").message).toMatch(/^expected ; after the \} of struct D, as in C/);
  expect(problem("struct D { };").message).toBe("struct D has no fields");
  expect(problem('text main() { !("faça") ?? "x"; }').message).toMatch(/^a task has no \?\? value/);
  expect(problem("text main() { struct D { text a; }; }").message).toMatch(/^a struct is declared at the top of the file/);
  expect(problem('text main() { x = !("   "); }').message).toBe("this task says nothing to do");
});

test("slice 3: #include of a runbook becomes a function named after the file; from list after a marker", () => {
  const p = parseRunbook('#include "ops/achar-codigo.runbook"\ntext main() { text r = ?("qual?") think from opcoes ?? "x"; return r; }');
  expect(p.uses.map(({ span, ...u }) => u)).toEqual([{ path: "ops/achar-codigo.runbook", name: "achar_codigo" }]);
  const [decl] = body(p);
  expect(decl).toMatchObject({ init: { kind: "ask", think: true, from: { kind: "name", name: "opcoes" }, orElse: { kind: "text" } } });
  expect(problem('#include "notas.txt"\ntext main() {}').message).toMatch(/a runbook's file ends in .runbook/);
  expect(problem('#include "2-passos.runbook"\ntext main() {}').message).toMatch(/would be the function 2_passos\(\), which is not a name/);
});

test("texts in quotes: a marker's text is a text, texts side by side are one, examples are ex(…), and the old forms are said", () => {
  const p = parseRunbook(`text main() {
    text a = ?forte("onde $c contradiz "
                    "\${len(c)} linhas?", ex("um 'valor'", "nada"), ex("dois", "tudo"));
    !("corrija $d.trecho");
    text q = "uma pergunta pronta";
    text b = ?(q) think;
    return "um " "texto";
}`);
  const [a, task, , b, ret] = body(p);
  expect(a).toMatchObject({
    init: {
      kind: "ask",
      model: "forte",
      parts: [{ text: "onde " }, { ref: "c" }, { text: " contradiz " }, { inline: { kind: "call", callee: "len" } }, { text: " linhas?" }],
      examples: [{ input: "um 'valor'", answer: "nada" }, { input: "dois", answer: "tudo" }],
    },
  });
  expect(task).toMatchObject({ expr: { kind: "task", parts: [{ text: "corrija " }, { ref: "d.trecho" }] } });
  // a text kept in a variable goes as it is
  expect(b).toMatchObject({ init: { kind: "ask", think: true, parts: [{ inline: { kind: "name", name: "q" } }] } });
  expect(ret).toMatchObject({ value: { kind: "text", parts: ["um ", "texto"] } });
  expect(problem('text main() { x = ?{ qual? }; }').message).toMatch(/^write \?\("…"\): a marker's text goes in quotes/);
  expect(problem('text main() { switch (x) { case detalhe: break; } }').message).toBe('write case "detalhe": a text goes in quotes');
  expect(problem('text main() { !("faça", ex("a", "b")); }').message).toBe("a task takes only its text");
  expect(problem('text main() { x = ?("qual?", "outro"); }').message).toMatch(/^after the text, a question takes examples: ex\("a value", "its answer"\)/);
  expect(problem('text main() { x = ?("qual?", ex("$a", "b")); }').message).toMatch(/^the example's value is a plain text, without \$/);
});

test("slice 4: a text alone in a condition is a question, and alone as a line a task; anywhere else it is a text", () => {
  const p = parseRunbook(`text main(text doc = "a.md") {
    if ("algum link de $doc aponta para"
        " um arquivo que não existe")
        "corrija os links quebrados de $doc";
    while (not "acabou?" and n < 3) n++;
    switch ("detalhe ou sentido?") { case "detalhe": break; }
    for (i = 0; "mais uma volta?"; i++) break;
    do { "mais um passo"; } while ("de novo?" or "ainda?");
    if ("a" + doc) print("x");
    text t = "um texto";
    return "fim";
}`);
  const [ifs, wh, sw, fr, dw, plus, t, ret] = body(p);
  expect(ifs).toMatchObject({
    kind: "if",
    cond: { kind: "ask", free: true, examples: [], parts: [{ text: "algum link de " }, { ref: "doc" }, { text: " aponta para um arquivo que não existe" }] },
    then: { kind: "expr", expr: { kind: "task", free: true, parts: [{ text: "corrija os links quebrados de " }, { ref: "doc" }] } },
  });
  expect(wh).toMatchObject({ cond: { kind: "binary", op: "and", left: { kind: "unary", op: "not", operand: { kind: "ask", free: true, parts: [{ text: "acabou?" }] } } } });
  expect(sw).toMatchObject({ subject: { kind: "ask", free: true, parts: [{ text: "detalhe ou sentido?" }] } });
  expect(fr).toMatchObject({ cond: { kind: "ask", free: true } });
  expect(dw).toMatchObject({
    body: { body: [{ expr: { kind: "task", free: true } }] },
    cond: { kind: "binary", op: "or", left: { kind: "ask", free: true }, right: { kind: "ask", free: true } },
  });
  // a text made with others, a value, a return: texts, as before
  expect(plus).toMatchObject({ cond: { kind: "binary", op: "+" } });
  expect(t).toMatchObject({ init: { kind: "text" } });
  expect(ret).toMatchObject({ value: { kind: "text" } });
  expect(p.tokens.map((x) => x.text).join("")).toBe(p.source);
});

test("slice 4's problems: words without quotes, a $ outside a text, and what only a marker takes", () => {
  expect(problem('text main() {\n  if (algum link quebrado) print("x");\n}')).toEqual({ line: 2, col: 7, message: 'a question in words goes in quotes: if ("…")' });
  expect(problem('text main() { while (falta algo) break; }').message).toBe('a question in words goes in quotes: while ("…")');
  expect(problem('text main() { corrija os links; }').message).toBe('a line in words is a task: write it in quotes, "…";');
  expect(problem('text main() { corrija os links de $doc; }').message).toMatch(/^a \$ cites a value inside a text \("… \$doc …"\); a question or a task in words goes in quotes/);
  expect(problem('text main() { if ("x?" ?? false) print("x"); }').message).toBe('a text alone is asked as it is: with ??, write the marker, ?("…") ?? …');
  expect(problem('text main() { if ("x?" think) print("x"); }').message).toBe('a text alone is asked as it is: with think, write the marker, ?("…") think …');
  expect(problem('text main() { "faça" ?? 1; }').message).toBe("a task has no ?? value: when it cannot be done, the runbook stops at its line");
  expect(problem('text main() { if ("  ") print("x"); }').message).toBe("this question is empty");
  expect(problem('text main() { ""; }').message).toBe("this task says nothing to do");
});

test("?? goes after a question or a pulse(), where it chains (pulse(\"lab\") ?? pulse(\"nist\") ?? pulse(\"system\")); anywhere else it is said where it goes", () => {
  const p = parseRunbook('text main() {\n    env.seed = pulse("lab") ?? pulse("nist") ?? pulse("system");\n    return "";\n}', "t.runbook");
  const set = (p.functions[0]!.body as Extract<Stmt, { kind: "block" }>).body[0] as Extract<Stmt, { kind: "assign" }>;
  const chain: string[] = [];
  for (let e: Expr | undefined = set.value; e; e = e.kind === "call" ? e.orElse : undefined) if (e.kind === "call") chain.push(`${e.callee}(${(e.args[0] as Extract<Expr, { kind: "text" }>).parts[0]})`);
  expect(chain).toEqual(["pulse(lab)", "pulse(nist)", "pulse(system)"]);
  expect(set.value.span).toMatchObject({ line: 2 });
  for (const wrong of ['text main() {\n    int x = 3 ?? 4;\n    return "";\n}', 'text main() {\n    text x = read("a") ?? "b";\n    return x;\n}'])
    expect(() => parseRunbook(wrong, "t.runbook")).toThrow('?? goes after a question, ?("…") ?? value, or after a pulse(), pulse("lab") ?? pulse("nist")');
  // a text alone keeps saying it needs the marker
  expect(() => parseRunbook('text main() {\n    if ("está pronto?" ?? false) {\n        return "";\n    }\n    return "";\n}', "t.runbook")).toThrow('a text alone is asked as it is: with ??, write the marker, ?("…") ?? …');
});

test("slice 4: a text alone after a ; on the same line is not a task (an = typed as ;, measured in the lab's experiment 5)", () => {
  const typo = 'a text alone after a ; on the same line looks like a typo (an = written as ;?): a task in words goes on a line of its own, or as !("…")';
  expect(problem('text main() {\n  env.model ; "laptop/ollama/qwen3:14b";\n  return "x";\n}')).toEqual({ line: 2, col: 15, message: typo });
  expect(problem('text main() { text r ; "# Docs em dia"; return r; }').message).toBe(typo);
  // after a { , a ) or a case's :, on its own line, it is a task
  const p = parseRunbook('text main() {\n  int n = 0;\n  "faça";\n  if ("x?") "faça";\n  { "faça"; }\n  switch ("a ou b?") { case "a": "faça"; break; }\n  return "x";\n}');
  expect(body(p).map((s) => s.kind)).toEqual(["var", "expr", "if", "block", "switch", "return"]);
});

test("a runbook's file is .runbook or .rb: its name without either, its main's function, #include of both; a .rb reads as one only with a main() of the language", () => {
  expect(RUNBOOK_EXTENSIONS).toEqual([".runbook", ".rb"]);
  expect(["a.runbook", "ops/b.rb"].map(isRunbookFile)).toEqual([true, true]);
  expect(["a.c", "a.rbs", "a.runbook.bak", "rb"].map(isRunbookFile)).toEqual([false, false, false, false]);
  expect([runbookName("ops/ola.rb"), runbookName("ola.runbook"), runbookFunction("ops/achar-codigo.rb")]).toEqual(["ola", "ola", "achar_codigo"]);
  const p = parseRunbook('#include "parte.rb"\n#include "outra.runbook"\ntext main() { return parte() + outra(); }', "x.rb");
  expect(p.uses.map((u) => [u.path, u.name])).toEqual([["parte.rb", "parte"], ["outra.runbook", "outra"]]);
  expect(() => parseRunbook('#include "parte.c"\ntext main() { return ""; }')).toThrow('#include "parte.c": a runbook\'s file ends in .runbook or .rb');
  // a runbook, whatever its main gives back; Ruby, never (a struct counts only when the file declares it)
  for (const rb of [hello, "void main() {}", "  list<text> main(text a) {", "int(0..10) main() {", "struct Plano { text a; };\nPlano main() {"]) expect(looksLikeRunbook(rb)).toBe(true);
  for (const ruby of ["def main(args)\n  puts main(1)\nend", "class Foo\n  def main; end\nend", "x = main(3)", "Plano main() {", ""]) expect(looksLikeRunbook(ruby)).toBe(false);
});
