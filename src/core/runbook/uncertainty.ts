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
