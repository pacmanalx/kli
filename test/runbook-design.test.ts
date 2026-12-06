import { expect, test } from "bun:test";
import { dryRun } from "../src/cli/runbook-view.ts";
import { numbers, seedOf } from "../src/core/runbook/chance.ts";
import { checkRunbook } from "../src/core/runbook/check.ts";
import { choose, combos, cover, latin, levelKey, product, runs, stratified, uncovered, Validity, type Constraint } from "../src/core/runbook/design.ts";
import { parseRunbook } from "../src/core/runbook/parser.ts";
import { designPreview } from "../src/core/runbook/run.ts";

const check = (source: string) => checkRunbook(parseRunbook(source, "t.runbook"));
const errors = (source: string) => check(source).errors.map((e) => `${e.at!.line}: ${e.message}`);
const draws = (k: string | number) => numbers(seedOf(String(k))!, "draw:t:1:1:1");

/** A small generator of its own (not the run's draws), for the property tests. */
function lcg(seed: number): () => number {
  let x = seed >>> 0;
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 2 ** 32;
  };
}

test("slice 6: a cover leaves no allowed t-tuple out and takes in no case exclude forbids, for many factors, levels, strengths and constraints", () => {
  const rand = lcg(7);
  for (let round = 0; round < 120; round++) {
    const k = 2 + Math.floor(rand() * 5);
    const levels = Array.from({ length: k }, () => 1 + Math.floor(rand() * 4));
    const constraints: Constraint[] = [];
    for (let c = Math.floor(rand() * 3); c > 0; c--) {
      // a constraint on two or three factors, forbidding some of their combinations
      const factors = choose([...levels.keys()], Math.min(k, 2 + Math.floor(rand() * 2)))[0]!.map((f) => (f + Math.floor(rand() * k)) % k);
      const unique = [...new Set(factors)].sort((a, b) => a - b);
      const forbidden = new Set<string>();
      for (const combo of combos(unique.map((f) => levels[f]!))) if (rand() < 0.3) forbidden.add(levelKey(combo));
      constraints.push({ factors: unique, forbidden });
    }
    const validity = new Validity(levels, constraints);
    const all = product(levels, validity);
    for (const t of [1, 2, 3]) {
      const rows = cover(t, levels, validity, lcg(round * 10 + t));
      expect(uncovered(t, levels, validity, rows)).toEqual([]);
      expect(rows.every((r) => validity.ok(r) && r.length === k && r.every((v, f) => v >= 0 && v < levels[f]!))).toBe(true);
      // never more cases than the product has
      if (all.length) expect(rows.length).toBeLessThanOrEqual(Math.max(all.length, 1));
    }
  }
});

test("slice 6: pairwise of 4 × 3 × 2 × 2 is 12 cases, the fewest there can be; 3^13 and 5^10 far below their products, and t = 3 covers every triple", () => {
  const levels = [4, 3, 2, 2];
  const free = new Validity(levels, []);
  for (const k of [1, 2, 3, "9f2c"]) {
    const rows = cover(2, levels, free, draws(k));
    expect(rows.length).toBeGreaterThanOrEqual(12);
    expect(rows.length).toBeLessThanOrEqual(13);
    expect(uncovered(2, levels, free, rows)).toEqual([]);
  }
  expect(cover(2, Array(13).fill(3), new Validity(Array(13).fill(3), []), draws(1)).length).toBeLessThanOrEqual(25);
  const big = Array(10).fill(5);
  const t3 = cover(3, big, new Validity(big, []), draws(1));
  expect(t3.length).toBeLessThan(400);
  expect(uncovered(3, big, new Validity(big, []), t3)).toEqual([]);
  // a strength as large as the factors is the product
  expect(cover(4, levels, free, draws(1)).length).toBe(48);
});

test("slice 6: the same draws give the same cases; the draws only break ties", () => {
  const levels = [4, 3, 2, 2];
  const v = new Validity(levels, [{ factors: [0, 2], forbidden: new Set(["1,1"]) }]);
  expect(cover(2, levels, v, draws(5))).toEqual(cover(2, levels, v, draws(5)));
  const many = new Set([1, 2, 3, 4, 5, 6].map((k) => JSON.stringify(cover(2, levels, v, draws(k)))));
  expect(many.size).toBeGreaterThan(1);
});

test("slice 6: product takes out what exclude forbids; validity looks ahead, so a partial case that no allowed case completes is out", () => {
  const levels = [3, 3, 2];
  // a=0 forbids b=0, and b=1 or 2 with c=1 is out, and a=0 with c=0 is out: a=0 needs b in 1..2 and c=1, which b forbids
  const v = new Validity(levels, [
    { factors: [0, 1], forbidden: new Set(["0,0"]) },
    { factors: [1, 2], forbidden: new Set(["1,1", "2,1"]) },
    { factors: [0, 2], forbidden: new Set(["0,0"]) },
  ]);
  expect(v.ok([0, undefined, undefined])).toBe(false);
  expect(v.ok([1, undefined, undefined])).toBe(true);
  const all = product(levels, v);
  expect(all.some((r) => r[0] === 0)).toBe(false);
  expect(all.length).toBe(product(levels, new Validity(levels, [])).filter((r) => !(r[0] === 0) && !(r[1]! > 0 && r[2] === 1)).length);
  expect(() => product([1000, 1000], new Validity([1000, 1000], []))).toThrow("more than 100000");
});

test("slice 6: stratified keeps each factor's levels even and swaps its way around exclude; latin puts each level once in each place; the runs come in a drawn order", () => {
  const levels = [4, 3];
  const v = new Validity(levels, [{ factors: [0, 1], forbidden: new Set(["1,2"]) }]);
  const rows = stratified(10, levels, v, draws(3));
  expect(rows.length).toBe(10);
  expect(rows.every((r) => v.ok(r))).toBe(true);
  for (const [f, n] of levels.entries()) {
    const counts = [...Array(n).keys()].map((l) => rows.filter((r) => r[f] === l).length);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
  }
  expect(() => stratified(4, [2, 2], new Validity([2, 2], [{ factors: [0, 1], forbidden: new Set(["0,0", "0,1"]) }]), draws(1))).toThrow("no swap");
  const square = latin(4, draws(2));
  expect(square.length).toBe(4);
  for (const order of square) expect([...order].sort()).toEqual([0, 1, 2, 3]);
  for (let place = 0; place < 4; place++) expect(new Set(square.map((o) => o[place])).size).toBe(4);
  const order = runs(3, 2, draws(4));
  expect(order.map((r) => `${r.case}.${r.repeat}`).sort()).toEqual(["1.1", "1.2", "2.1", "2.2", "3.1", "3.2"]);
  expect(runs(3, 2, draws(4))).toEqual(order);
});

const scenarios = `factor intencao = ["pedir código", "agradecer", "perguntar sobre o projeto", "pedir um push"];
factor tom      = ["seco", "educado", "irritado"];
factor tamanho  = ["curto", "longo"];
factor modelo   = ["laptop/ollama/lfm3", "gpubox/llama.cpp/qwen2.5-7b"];

int main() {
    design d = pairwise(intencao, tom, tamanho, modelo)
               exclude (intencao == "agradecer" and tamanho == "longo")
               repeat 5;
    int certos = 0;
    foreach (caso in d) {
        text msg = ?("escreva a mensagem de quem quer $caso.intencao, num tom $caso.tom, $caso.tamanho");
        if (?("a mensagem pede código? $msg") == (caso.intencao == "pedir código")) certos++;
    }
    return certos;
}`;

test("slice 6: factor and design read as the design writes them; each case has a field per factor, case and repeat", () => {
  const c = check(scenarios);
  expect(c.errors).toEqual([]);
  const d = c.designs[0]!.stmt;
  expect(d).toMatchObject({ kind: "design", name: "d", how: "pairwise", factors: [{ name: "intencao" }, { name: "tom" }, { name: "tamanho" }, { name: "modelo" }] });
  expect(d.excludes.length).toBe(1);
  expect(d.repeat).toMatchObject({ kind: "literal", value: 5 });
  // the two points in the loop over d run once per run of it
  expect(c.points.map((p) => [p.where, p.design?.name])).toEqual([["per caso of d", "d"], ["per caso of d", "d"]]);
  expect(c.designs[0]!.factors.map((f) => f.name)).toEqual(["intencao", "tom", "tamanho", "modelo"]);
  // the text goes back as it was
  expect(parseRunbook(scenarios).tokens.map((t) => t.text).join("")).toBe(scenarios);
});

test("slice 6: the check says what a design cannot be", () => {
  expect(
    errors(`factor a = ["x", "y"];
factor b = [1, 2];
factor c = [[1], [2]];
list<text> l = ["p", "q"];
int main(int n = 3) {
    design d1 = pairwise(a);
    design d2 = triwise(a, b);
    design d3 = latin(a, b);
    design d4 = cover(3, a, b);
    design d5 = product(a, l);
    design d6 = product(a, a);
    design d7 = product(a, b) exclude (?("isso existe?"));
    design d8 = product(a, b) exclude (read("x") == "y");
    design d9 = product(a, b) exclude (n > 2);
    design e1 = latin(a) exclude (a == "x");
    design e2 = product(a, b) repeat 0;
    design e3 = stratified(0, a, b);
    design ok = product(a, b);
    foreach (k in ok) {
        k.a = "z";
        print(k.nada);
    }
    list<text> p = pairwise(a, b);
    factor vazio;
    return 0;
}`),
  ).toEqual([
    "3: a factor's levels are texts, numbers or yes and no, and these are list",
    "6: pairwise covers the pairs of two or more factors: with one, it is product(x)",
    "7: triwise() is not a design: product, pairwise, cover(t, …), latin or stratified(n, …)",
    "8: latin orders the levels of one factor: latin(x), each order a case",
    "9: cover(3, …) covers 3-tuples, and it has 2 factors",
    "10: l is not a factor: a design covers the ones declared as factor l = [ … ];",
    "11: a is in product() twice",
    '12: exclude decides in code, from the levels: a question or a task has no place in it',
    "13: exclude decides in code, from the levels: read() has no place in it (len, split, join, round do)",
    "14: this exclude names none of d9's factors: it would take out every case or none",
    "15: latin gives orders of all the levels: there is nothing for exclude to take out",
    "16: repeat is how many times each case runs, a whole number from 1",
    "17: stratified's number of cases is a whole number, 1 or more",
    "20: a design's case is read as it came: copy what you change to a variable of yours (a = k.a;)",
    "21: k is a case of a design: it has a, b, case, repeat, not nada",
    "23: pairwise() makes a design: design d = pairwise(a, b);, and foreach (c in d) goes over its cases",
    '24: a factor has its levels: factor vazio = ["a", "b"];',
  ]);
  expect(() => parseRunbook("int main() { design d; return 0; }")).toThrow("a design says how it covers its factors");
  expect(() => parseRunbook('int main() { factor a = ["x"]; design d = product(a) repeat 2 repeat 3; return 0; }')).toThrow("a design repeats once");
  expect(() => parseRunbook('int main() { factor a = ["x"]; design d = product(a[0]); return 0; }')).toThrow("product takes factors by name");
});

test("slice 6: --dry counts a design's cases and runs before anything runs, and the inferences of the points in its loop; with --seed, that run's", () => {
  const c = check(scenarios);
  const models = { model: "a/b/big", decide: "a/b/small" };
  const about = dryRun(c, "cenarios.runbook", models, false).split("\n");
  expect(about.find((l) => l.includes("design d"))).toMatch(
    /^ {2}L7 design d: pairwise\(intencao, tom, tamanho, modelo\) · ~1[23] cases of 48 combinations × 5 repeats = ~\d+ runs · 2 points per run: up to ~\d+ inferences \(the seed breaks the generator's ties: --seed counts that run's\)$/,
  );
  const seed = seedOf("9f2c")!;
  const exact = designPreview(c.designs[0]!, "cenarios", seed);
  expect(exact).toMatchObject({ product: 48, repeat: 5 });
  const n = (exact as { cases: number }).cases;
  expect(dryRun(c, "cenarios.runbook", models, false, undefined, undefined, seed).split("\n").find((l) => l.includes("design d"))).toBe(
    `  L7 design d: pairwise(intencao, tom, tamanho, modelo) · ${n} cases of 48 combinations × 5 repeats = ${n * 5} runs · 2 points per run: up to ${n * 10} inferences`,
  );
  // levels that come only as it runs are counted then
  const later = check(`int main(list<text> tons = ["a", "b"]) {
    factor tom = shuffle(tons);
    factor x = [1, 2];
    design d = product(tom, x) repeat len(read("vezes.txt"));
    design e = product(x) repeat round(random() * 3) + 1;
    return len(d);
}`);
  const shown = dryRun(later, "l.runbook", models, false).split("\n");
  expect(shown[1]).toBe("  L4 design d: product(tom, x) · its cases are counted as it runs (the levels of tom come only as it runs)");
  expect(shown[2]).toBe("  L5 design e: product(x) · its cases are counted as it runs (the repeat comes only as it runs)");
  // cover's strength and stratified's number of cases are said as written
  const sized = check(`factor a = ["x", "y", "z"];
factor b = [1, 2];
factor c = [true, false];
int main(int n = 4) {
    design s = stratified(4, a, b);
    design t = cover(3, a, b, c);
    design u = stratified(n, a, b);
    return 0;
}`);
  const rows = dryRun(sized, "s.runbook", models, false).split("\n");
  expect(rows[1]).toBe("  L5 design s: stratified(4, a, b) · 4 cases of 6 combinations");
  expect(rows[2]).toMatch(/^ {2}L6 design t: cover\(3, a, b, c\) · ~12 cases of 12 combinations/);
  expect(rows[3]).toBe("  L7 design u: stratified(n, a, b) · 4 cases of 6 combinations");
});

test("slice 6: --dry counts with main's arguments, the command line's or the defaults, when main never changes them", () => {
  const models = { model: "a/b/big", decide: "a/b/small" };
  const source = (more = "") => `factor a = ["x", "y", "z"];
int main(int vezes = 3, int n = 2, list<text> tons = ["seco", "educado"]) {
    factor tom = tons;
    design d = product(a, tom) repeat vezes;
    design s = stratified(n, a, tom);${more}
    return 0;
}`;
  const shown = (src: string, given?: Record<string, string>) => dryRun(check(src), "a.runbook", models, false, undefined, undefined, undefined, given).split("\n");
  const defaults = shown(source());
  expect(defaults[0]).toBe("a.runbook · main(vezes = 3, n = 2, tons = [\"seco\", \"educado\"])");
  expect(defaults[1]).toBe("  L4 design d: product(a, tom) · 6 cases of 6 combinations × 3 repeats = 18 runs");
  expect(defaults[2]).toBe("  L5 design s: stratified(n, a, tom) · 2 cases of 6 combinations");
  const given = shown(source(), { vezes: "5", n: "4", tons: "seco,educado,irritado" });
  expect(given[0]).toBe("a.runbook · main(vezes = 5, n = 4, tons = seco,educado,irritado)");
  expect(given[1]).toBe("  L4 design d: product(a, tom) · 9 cases of 9 combinations × 5 repeats = 45 runs");
  expect(given[2]).toBe("  L5 design s: stratified(n, a, tom) · 4 cases of 9 combinations");
  // an argument main changes has its value only as it runs, wherever the change is
  const changed = shown(source("\n    if (n > 1) vezes++;"));
  expect(changed[1]).toBe("  L4 design d: product(a, tom) · its cases are counted as it runs (vezes has its value only as it runs)");
  expect(changed[2]).toBe("  L5 design s: stratified(n, a, tom) · 2 cases of 6 combinations");
});

test("slice 6: a superpose in a loop says its worlds come each round, and how many over a design's runs", () => {
  const c = check(`factor a = ["x", "y", "z"];
int main() {
    design d = product(a) repeat 2;
    foreach (k in d)
        superpose (?("qual?")) {
            case "um": !("faça um");
            case "dois": print("dois");
        } collapse ?("qual ficou certo?");
    return 0;
}`);
  expect(c.errors).toEqual([]);
  expect(dryRun(c, "s.runbook", { model: "a/b/big", decide: "a/b/small" }, false).split("\n")).toContain("  L5 superpose in a loop: 2 worlds each round, each in a copy of the folder · 6 runs of d: 12 worlds");
});
