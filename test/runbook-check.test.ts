import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkRunbook } from "../src/core/runbook/check.ts";
import { parseRunbook } from "../src/core/runbook/parser.ts";

const check = (source: string, resolve?: (ref: string) => string) => checkRunbook(parseRunbook(source, "t.runbook"), resolve);
const errors = (source: string, resolve?: (ref: string) => string) => check(source, resolve).errors.map((e) => `${e.at!.line}: ${e.message}`);

test("the token comes from where the marker is, and with it who answers", () => {
  const c = check(`model forte = "x";
  text main() {
    if (?{ a? }) print("1");
    while (not ?{ b? } and ?{ c? }) break;
    int(0..10) n = ?{ quantos? };
    num m = ?{ quanto? } ?? 0.5;
    switch (?{ qual? }) { case detalhe: case sentido: break; default: break; }
    text t = ?{ escreva };
    t += ?{ mais } + "\\n";
    if (?{ quantos? } > 3) print("x");
    bool b = ?forte{ difícil? };
    return ?{ fim };
  }`);
  expect(c.errors).toEqual([]);
  expect(c.points.map((p) => [p.ask.span.line, p.token, p.who])).toEqual([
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
  const f = check(`text pergunta(text x) { return ?{ $x? }; }
  text main() { for (int i = 0; i < 2; i++) { if (len("a") > 0) print("x"); else pergunta("a"); } return ""; }`);
  expect(f.points.map((p) => p.where)).toEqual(["in pergunta()"]);
});

test("the models written in the text are named as the config names them, and checked before anything runs", () => {
  const known: Record<string, string> = { small: "laptop/o/small", big: "laptop/o/big" };
  const resolve = (ref: string) => {
    if (!known[ref]) throw new Error(`location "${ref}" is not declared`);
    return known[ref]!;
  };
  const c = check(`model forte = "big"; text main() { env.decide = "small"; env.model = "nope"; return ?forte{ x }; }`, resolve);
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
    "10: env has no color: it has root, mode, model, decide, fallback, temperature",
    "11: only env's fields take a value (env.model = …)",
    "12: main() returns text: return needs a value",
    "14: f() is void: it returns no value",
    "15: read is one of Kli's functions: give yours another name",
  ]);
  expect(errors("void f() {}")).toEqual(["1: a runbook needs a main(): text main() { … }"]);
});

test("a marker's problems: an unknown model, a list (next slice), ex: lines that do not fit", () => {
  expect(
    errors(`text main() {
    bool a = ?forte{ x };
    list<text> l = ?{ quais? };
    bool b = ?{ $x e $y?
      ex: "a" -> yes };
    switch (?{ qual?
      ex: "a" -> outro }) { case um: break; }
    int(1..3) n = ?{ quantos?
      ex: "x" -> 7 };
    switch (?{ qual? }) { case 1: break; }
    return "";
  }`).map((e) => e.replace(/^\d+: /, "")),
  ).toEqual([
    "?forte{ }: forte is not declared (model forte = \"location/provider/model\";)",
    "a list from a ?{ } comes with JSON, in the next slice (kli#4)",
    "x is not declared",
    "y is not declared",
    "an ex: line puts one value in the question, and this one cites 2 ($x, $y)",
    "this ex: answers outro, but the marker asks one of: um",
    "this ex: answers 7, but the marker asks a number from 1 to 3",
    "a switch on a ?{ } chooses between words: its cases are words or texts",
  ]);
});
