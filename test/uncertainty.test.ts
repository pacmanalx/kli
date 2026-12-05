import { expect, test } from "bun:test";
import { answersOf } from "../src/core/runbook/ask.ts";
import { entropy, keyOf, minEntropy, shares, spreadOf } from "../src/core/runbook/uncertainty.ts";

const tok = (token: string, p: number, top: [string, number][] = []) => ({ token, logprob: Math.log(p), top: top.map(([t, q]) => ({ token: t, logprob: Math.log(q) })) });
const yesNo = answersOf({ kind: "bool" })!;

test("the distribution of a yes or no: each alternative of the first word counted for the answer it begins, over what was counted", () => {
  const s = spreadOf(yesNo, [tok("Yes", 0.6, [["Yes", 0.6], ["No", 0.25], [" yes", 0.05], ["S", 0.05], ["Python", 0.05]])], "yes");
  expect("probs" in s).toBe(true);
  if (!("probs" in s)) return;
  // Yes, " yes" and S (sim) are yes; No is no; Python is neither: 0.7 and 0.25 of 0.95
  expect(s.probs.yes).toBeCloseTo(0.7 / 0.95, 10);
  expect(s.probs.no).toBeCloseTo(0.25 / 0.95, 10);
  expect(s.mass).toBeCloseTo(0.95, 10);
});

test("what wraps the answer is passed over; a first word that is no answer, or not the one read, gives no distribution, and says why", () => {
  // bold before the word, and the chosen token not among the alternatives
  const s = spreadOf(yesNo, [tok("**", 0.9), tok("No", 0.8, [["Yes", 0.2]])], "no");
  expect(s).toEqual({ probs: { no: 0.8, yes: 0.2 }, mass: 1 });
  expect(spreadOf(yesNo, [tok("Python", 0.9, [["Yes", 0.1]])], "yes")).toEqual({ why: 'its first word, "Python", is not one of the answers' });
  expect(spreadOf(yesNo, [tok("No", 0.9)], "yes")).toEqual({ why: 'its first word, "No", is no, and the answer read is yes' });
  expect(spreadOf(yesNo, [tok("**", 1)], "yes")).toEqual({ why: "its answer had no word to read the logprobs of" });
});

test("a case or an option counts a token that begins only one of them: one that begins two is left out", () => {
  const cases = answersOf({ kind: "option", labels: ["bug", "bugfix", "docs"] })!;
  const s = spreadOf(cases, [tok("docs", 0.5, [["docs", 0.5], ["bug", 0.3], ["d", 0.1], ["bu", 0.1]])], "docs");
  // "bug" and "bu" begin both bug and bugfix: not counted
  expect(s).toEqual({ probs: { docs: 1 }, mass: 0.6 });
  const options = answersOf({ kind: "choice", options: ["src/a.ts", "test/a.test.ts"] })!;
  expect(spreadOf(options, [tok("test", 0.7, [["test", 0.7], ["src", 0.3]]), tok("/a", 1)], "test/a.test.ts")).toEqual({ probs: { "test/a.test.ts": 0.7, "src/a.ts": 0.3 }, mass: 1 });
  expect(answersOf({ kind: "text" })).toBeUndefined();
  expect(answersOf({ kind: "int" })).toBeUndefined();
});

test("entropy and min-entropy in bits: P(yes) = 0.62 is 0.96 and 0.69, as the design says; certain is 0, a coin is 1", () => {
  expect(entropy([0.62, 0.38])).toBeCloseTo(0.958, 3);
  expect(minEntropy([0.62, 0.38])).toBeCloseTo(0.69, 2);
  expect(Object.is(entropy([1]), 0)).toBe(true);
  expect(Object.is(minEntropy([1]), 0)).toBe(true);
  expect(entropy([0.5, 0.5])).toBe(1);
  expect(entropy([0.25, 0.25, 0.25, 0.25])).toBe(2);
});

test("the share of each answer among samples, by what the answer is: yes or no, a text, a record as JSON", () => {
  expect(shares([true, false, true, true])).toEqual({ yes: 0.75, no: 0.25 });
  expect(shares(["a", "b", "a", "a", "c"])).toEqual({ a: 0.6, b: 0.2, c: 0.2 });
  expect(shares([{ n: 1 }, { n: 1 }])).toEqual({ '{"n":1}': 1 });
  expect([keyOf(true), keyOf(false), keyOf("x"), keyOf(3)]).toEqual(["yes", "no", "x", "3"]);
});
