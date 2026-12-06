import { expect, test } from "bun:test";
import { analyse, betaI, independence, report, statOf, tQuantile, variance, wilson, type Row } from "../src/core/runbook/analysis.ts";
import { checkRunbook } from "../src/core/runbook/check.ts";
import { parseRunbook } from "../src/core/runbook/parser.ts";

const close = (x: number | undefined, y: number, digits = 4) => expect(x!).toBeCloseTo(y, digits);

test("slice 6, part 2: Wilson's interval, Student's t, the incomplete beta, χ² of independence and F give the values the tables give", () => {
  // 8 of 10: the interval every reference prints, and one that stays in 0..1 at 0 of 10
  const w = wilson(8, 10);
  close(w.lo, 0.4902);
  close(w.hi, 0.9433);
  expect(wilson(0, 10).lo).toBe(0);
  close(wilson(0, 10).hi, 0.2775);
  // the t table's 97.5% points
  close(tQuantile(0.975, 1), 12.7062);
  close(tQuantile(0.975, 10), 2.2281);
  close(tQuantile(0.975, 30), 2.0423);
  // I_0.5(2, 3) = 11/16
  close(betaI(0.5, 2, 3), 0.6875, 10);
  // 4 of 5 against 1 of 5: χ² = 3.6, 1 degree of freedom
  const chi = independence([[1, 1, 1, 1, 0], [0, 0, 0, 0, 1]])!;
  close(chi.stat, 3.6, 10);
  expect(chi.df).toEqual([1]);
  close(chi.p, 0.0578);
  expect(independence([[1, 1], [1, 1, 1]])!.p).toBe(1);
  expect(independence([[1, 0]])).toBeUndefined();
  // 1, 2, 3 against 4, 5, 6: F = 13.5 on (1, 4), the t test's p
  const f = variance([[1, 2, 3], [4, 5, 6]])!;
  close(f.stat, 13.5, 10);
  expect(f.df).toEqual([1, 4]);
  close(f.p, 0.0213);
  // with two levels in the numerator, the tail is (1 + 2F/d2)^(-d2/2)
  const three = variance([[1, 3, 2, 4, 3], [2, 4, 3, 5, 6], [5, 7, 6, 8, 4]])!;
  close(three.p, (1 + (2 * three.stat) / 12) ** -6, 8);
  // a mean: its interval is t × sd / √n; one run, or all the same, has none
  const m = statOf([2, 4, 4, 4, 5, 5, 7, 9], "mean");
  close(m.value, 5, 10);
  close(m.sd, 2.1381);
  close(m.hi! - m.value, (tQuantile(0.975, 7) * m.sd!) / Math.sqrt(8), 10);
  expect(statOf([3], "mean").lo).toBeUndefined();
  expect(statOf([3, 3, 3], "mean").lo).toBeUndefined();
});

test("slice 6, part 2: a level and a pair of levels are apart from the whole when the whole's value is outside their interval; the report says it in markdown", () => {
  // 3 × 2 × 2, 10 runs each: everything right but one pair (b, irritado), which is always wrong
  const rows: Row[] = [];
  for (const x of ["a", "b", "c"]) for (const tom of ["seco", "irritado"]) for (const t of ["curto", "longo"]) for (let k = 0; k < 10; k++) rows.push({ levels: { x, tom, t }, result: x === "b" && tom === "irritado" ? 0 : 1 });
  const factors = [{ name: "x", levels: ["a", "b", "c"] }, { name: "tom", levels: ["seco", "irritado"] }, { name: "t", levels: ["curto", "longo"] }];
  const a = analyse(rows, factors, "rate", { result: "certos", design: { name: "d", how: "product", cases: 12, repeat: 10 } });
  expect(a.whole).toMatchObject({ n: 120, yes: 100 });
  const x = a.factors[0]!;
  expect(x.test!.p).toBeLessThan(0.0001);
  expect(x.levels.map((l) => [l.level, l.side ?? ""])).toEqual([["a", "above"], ["b", "below"], ["c", "above"]]);
  // t has nothing to do with it
  expect(a.factors[2]!.test!.p).toBe(1);
  expect(a.factors[2]!.levels.every((l) => !l.side)).toBe(true);
  // the pairs: 3·2 + 3·2 + 2·2 = 16 examined; the bad one first
  expect(a.pairs.examined).toBe(16);
  expect(a.pairs.apart[0]).toMatchObject({ levels: { x: "b", tom: "irritado" }, n: 20, yes: 0, side: "below" });
  const md = report(a);
  expect(md.split("\n").slice(0, 3)).toEqual(["## certos over d", "", "**100 of 120 yes: 83%** (95%: 76–89%) · 12 cases × 10 repeats, product of x, tom, t"]);
  expect(md).toContain("### x · χ² p < 0.0001\n\n| x | runs | yes | rate | 95% |  |\n|---|--:|--:|--:|---|---|\n| a | 40 | 40 | 100% | 91–100% | ▲ |\n| b | 40 | 20 | 50% | 35–65% | ▼ |");
  expect(md).toContain("### t · χ² p = 1");
  expect(md).toContain("Of 16 pairs of levels, ");
  expect(md).toContain("| x | tom | runs | yes | rate | 95% |  |\n|---|---|--:|--:|--:|---|---|\n| b | irritado | 20 | 0 | 0% | 0–16% | ▼ |");
  // a mean, without a design
  const times = analyse(rows.map((r) => ({ ...r, result: r.levels.t === "longo" ? 4 + (r.result ? 0 : 1) : 2 })), factors, "mean", { result: "tempo" });
  const mean = report(times);
  expect(mean.split("\n")[0]).toBe("## tempo");
  expect(mean).toMatch(/^\*\*mean 3\.\d+\*\* \(95%: [\d.]+–[\d.]+\) · sd [\d.]+ · 120 runs$/m);
  expect(times.factors[2]!.test!.name).toBe("F");
  expect(times.factors[2]!.test!.p).toBeLessThan(0.0001);
  expect(mean).toContain("| longo | 60 | 4.1");
  // none apart: said
  const even = report(analyse(rows.map((r) => ({ ...r, result: 1 })), factors, "rate", { result: "c" }));
  expect(even).toContain("Of 16 pairs of levels, none has the whole's 100% outside its 95% interval.");
});

test("slice 6, part 2: analyze takes a design's cases and a list of yes or no or of numbers; in a text it is the report, elsewhere the numbers", () => {
  const errors = (source: string) => checkRunbook(parseRunbook(source, "t.runbook")).errors.map((e) => `${e.at!.line}: ${e.message}`);
  expect(
    errors(`factor a = ["x", "y"];
int main() {
    design d = product(a);
    list<bool> certos = [];
    list<text> nomes = [];
    text r1 = analyze(certos, certos);
    text r2 = analyze(d, nomes);
    text r3 = analyze(d, 3);
    text r4 = analyze(d);
    return 0;
}`),
  ).toEqual([
    "6: analyze() takes a design's cases first, analyze(d, certos), and certos is a list that is not one",
    "7: analyze() measures yes or no (a rate) or numbers (a mean), and nomes is a list of text",
    "8: analyze() measures a list with a result per run, and 3 is int",
    "9: analyze() takes 2 arguments, not 1",
  ]);
  const c = checkRunbook(
    parseRunbook(
      `factor a = ["x", "y"];
text main() {
    design d = product(a);
    list<bool> certos = [true, false];
    text r = analyze(d, certos);
    x = analyze(d, certos);
    print("\${analyze(d, certos)}");
    write("a.md", analyze(d, certos));
    return x.whole.value + r;
}`,
      "t.runbook",
    ),
  );
  expect(c.errors).toEqual([]);
  expect([...c.analyses.values()]).toEqual(["text", "value", "text", "text"]);
});
