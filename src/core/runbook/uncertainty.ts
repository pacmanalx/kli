import type { TokenChoice } from "../providers/provider.ts";
import type { Value } from "./ask.ts";

/**
 * The uncertainty of a decision: the distribution behind an answer, read from the logprobs of its first word (the
 * lab's experiment 6, 29/11/2026), or the share of each answer among samples; and its measures in bits, Shannon's
 * entropy and the min-entropy. The if still decides by the answer read: this only says how sure it was.
 */

/** How many alternatives a request asks for with each token: the most the OpenAI API gives. */
export const TOP_LOGPROBS = 20;

/** The distribution behind an answer: the probability of each answer (they add up to 1). */
export interface Spread {
  probs: Record<string, number>;
  /** How much of the first word's probability went to the answers (the rest went to other words). */
  mass: number;
}

/** An answer whose distribution could not be read, and why. */
export interface Unread {
  why: string;
}

/** An answer as a distribution names it: yes or no for a bool, the text of anything else. */
export function keyOf(v: Value): string {
  return typeof v === "boolean" ? (v ? "yes" : "no") : typeof v === "string" ? v : JSON.stringify(v);
}

/** A token as it is compared with the answers: lower case, without what is not a letter or a digit at its ends. */
const bare = (token: string) => token.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");

/**
 * The answer a token begins, when it is only one of them: a token that is the start of one of the answer's words,
 * or one that starts with it, as the lab counted ("N" and "No" are no; "S" is sim, so yes).
 */
function answerOf(token: string, answers: [string, string[]][]): string | undefined {
  const w = bare(token);
  if (!w) return undefined;
  const hits = answers.filter(([, words]) => words.some((x) => x.startsWith(w) || w.startsWith(x)));
  return hits.length === 1 ? hits[0]![0] : undefined;
}

/**
 * The distribution behind an answer, from its tokens: the first one with a letter or a digit (a quote, a backtick or
 * bold before it is wrapping) and the alternatives the model weighed there, each one's probability counted for the
 * answer it begins; each answer's share of what was counted. `answers` are the answers the question has, each with
 * the words that say it; `read` is the one read from the text, which the first word must begin.
 */
export function spreadOf(answers: [string, string[]][], tokens: TokenChoice[], read: string): Spread | Unread {
  const first = tokens.find((t) => /[\p{L}\p{N}]/u.test(t.token));
  if (!first) return { why: "its answer had no word to read the logprobs of" };
  const chosen = answerOf(first.token, answers);
  if (chosen !== read) return { why: `its first word, ${JSON.stringify(first.token.trim())}, ${chosen === undefined ? "is not one of the answers" : `is ${chosen}, and the answer read is ${read}`}` };
  const mass = new Map<string, number>();
  const seen = new Set<string>();
  // the chosen token comes among the alternatives too
  for (const t of [first, ...first.top]) {
    if (seen.has(t.token)) continue;
    seen.add(t.token);
    const a = answerOf(t.token, answers);
    if (a !== undefined) mass.set(a, (mass.get(a) ?? 0) + Math.exp(t.logprob));
  }
  const total = [...mass.values()].reduce((a, b) => a + b, 0);
  return { probs: Object.fromEntries([...mass].map(([a, m]) => [a, m / total])), mass: Math.min(1, total) };
}

/** The share of each answer in a list of answers (samples): how many times it came, over how many there are. */
export function shares(values: Value[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(keyOf(v), (counts.get(keyOf(v)) ?? 0) + 1);
  return Object.fromEntries([...counts].map(([k, n]) => [k, n / values.length]));
}

/** Shannon's entropy, in bits: 0 is certain; between two answers, 1 is a coin. */
export function entropy(probs: number[]): number {
  return Math.max(0, -probs.reduce((h, p) => (p > 0 ? h + p * Math.log2(p) : h), 0));
}

/** The min-entropy, in bits: how sure of the likeliest answer (0 is certain), the worst case. */
export function minEntropy(probs: number[]): number {
  return Math.max(0, -Math.log2(Math.max(...probs)));
}

/** A probability as the trace keeps it: six digits are plenty to audit, and the line stays short. */
export const rounded = (p: number) => Math.round(p * 1e6) / 1e6;

/**
 * Pearson's χ² of counts against equal shares (the test the design's 5.3 takes from a random generator's own checks):
 * the statistic, its degrees of freedom (one less than the categories) and its p-value, the chance of counts at least
 * this uneven if every category were as likely. Near 1, as even as luck makes them; below 0.05, rarely by luck.
 */
export function chiSquare(counts: number[]): { stat: number; df: number; p: number } {
  const n = counts.reduce((a, b) => a + b, 0);
  const df = counts.length - 1;
  if (df < 1 || n === 0) return { stat: 0, df: Math.max(0, df), p: 1 };
  const expected = n / counts.length;
  const stat = counts.reduce((s, c) => s + (c - expected) ** 2 / expected, 0);
  return { stat, df, p: gammaQ(df / 2, stat / 2) };
}

/** ln Γ(z), Lanczos' approximation (g = 7, 9 terms): 15 digits, plenty for a p-value. */
export function lnGamma(z: number): number {
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z);
  const x = z - 1;
  let sum = c[0]!;
  for (let i = 1; i < c.length; i++) sum += c[i]! / (x + i);
  const t = x + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(sum);
}

/**
 * Q(a, x), the regularized upper incomplete gamma: the χ² distribution's tail is Q(df/2, χ²/2). Its series below
 * a + 1, its continued fraction (Lentz) above, as Numerical Recipes does.
 */
export function gammaQ(a: number, x: number): number {
  if (x <= 0) return 1;
  const EPS = 1e-15;
  const TINY = 1e-300;
  const front = Math.exp(-x + a * Math.log(x) - lnGamma(a));
  if (x < a + 1) {
    let term = 1 / a;
    let sum = term;
    for (let n = 1; n < 1000 && Math.abs(term) > Math.abs(sum) * EPS; n++) {
      term *= x / (a + n);
      sum += term;
    }
    return Math.min(1, Math.max(0, 1 - sum * front));
  }
  let b = x + 1 - a;
  let c = 1 / TINY;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < TINY) d = TINY;
    c = b + an / c;
    if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    const step = d * c;
    h *= step;
    if (Math.abs(step - 1) < EPS) break;
  }
  return Math.min(1, Math.max(0, front * h));
}
