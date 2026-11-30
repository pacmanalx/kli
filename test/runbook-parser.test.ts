import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lex, parseRunbook, RunbookError, type Ask, type Program, type Stmt } from "../src/core/runbook/parser.ts";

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
  // the value cited goes in a <var> block; the question keeps $idioma
  expect(cond.parts.map((x) => ("text" in x ? x.text : "ref" in x ? `$${x.ref}` : "${…}"))).toEqual(["$idioma", " é uma língua de um povo de verdade?"]);
  expect(ifs.else?.kind).toBe("expr");
});

test("a marker: its question in one paragraph, $name and $name.field cited, ${…} inline, ex: lines and ??", () => {
  const p = parseRunbook(`text main() {
    x = ?{ por que o CI
           falhou, pela saída $saida e $d.trecho (\${len(itens)} itens), custa \\$5?
           ex: "ECONNRESET while downloading bun" -> instavel
           ex: no space left -> infraestrutura } ?? "codigo";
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
    int(0..10) n = ?forte{ quantos? };
    num(-1..1) z = 0.5;
    sleep(10min);
    for (int i = 0; i < 3; i++) { continue; }
    do { n--; } while (n > 0);
    switch (?{ qual? }) {
      case a: case "b c":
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
  expect(problem("text main() { x = !y; }").message).toBe("write not instead of ! (the ! is for tasks, !{ … })");
  expect(problem('text main() { x = "a\nb"; }').message).toBe("this text has no closing quote on its line");
  expect(problem("text main() { sleep(10seg); }").message).toMatch(/a duration is written 10s, 5min/);
  expect(problem("text main() { return 1 }")).toEqual({ line: 1, col: 24, message: "expected ; before }" });
  expect(problem("text main() { return 1")).toMatchObject({ message: "expected ; at the end" });
  expect(problem("text main() {\n  x = ?{ sem fim;\n")).toMatchObject({ line: 2, col: 7, message: "this ?{ has no closing }" });
  expect(problem("text main() { int(5..1) x = 3; }").message).toBe("the range 5..1 is empty");
  expect(problem("main() {}").message).toMatch(/expected a function/);
});

test("what comes in later slices is said by name, not as a syntax error", () => {
  expect(problem("#include <kli-entrega>\ntext main() {}").message).toMatch(/^#include comes in a later slice/);
  expect(problem("text main() { !{ corrija tudo }; }").message).toBe("tasks (!{ … }) come in the next slice (kli#4)");
  expect(problem("struct D { text a; };").message).toMatch(/^struct comes with JSON/);
  expect(problem("text main() { x = ?{ qual? } from lista; }").message).toMatch(/from a list comes with uncertainty/);
});
