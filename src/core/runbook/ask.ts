import { cutMiddle } from "../jobs.ts";
import type { Router } from "../router.ts";
import type { TraceSink } from "../trace.ts";
import type { Message } from "../types.ts";
import type { Token } from "./check.ts";

/**
 * A marker's request and the reading of its answer, as the lab measured them (experiments of 29/11/2026): an
 * English request with the values in <var> blocks, the question as written and the format; the value read by the
 * token's type, wrapping tolerated; asked once more, saying what came wrong, when the answer is not in the format.
 */

/** The system line every marker sends. */
export const SYSTEM = "You are one step of a runbook. Answer only what is asked, in the format asked.";
/** A value longer than this is cut in the middle, as a command's output is, and the cut is said. */
export const VALUE_MAX = 30_000;
/** What closes in a word or a number is cut here (a small model may go on talking); a text is not. */
const SHORT_ANSWER = 32;
/**
 * Room to think, for a model that thinks before it answers (gpt-oss, Gemini 2.5): it spends the cut on thinking and
 * answers nothing (30/11/2026: gpt-oss-20b on llama.cpp, empty twice). The lab gave such models 2048 to 4096.
 */
export const THINKING_ROOM = 4096;

export type Value = boolean | number | string | Value[] | { [field: string]: Value } | null;

export interface AskRequest {
  /** The question as written, with $name where a value is cited. */
  question: string;
  /** The cited values, by name ("idioma", "d.trecho"), already as text. */
  vars: [string, string][];
  /** `ex:` lines: a question with the example's value in place, and its answer. */
  examples: [string, string][];
  token: Token;
}

/** The format line, as measured (v2: "and nothing else" on a number); a text has none. */
export function formatOf(t: Token): string | undefined {
  switch (t.kind) {
    case "bool":
      return "one word: yes or no";
    case "option":
      return `one word, one of: ${t.labels.join(", ")}`;
    case "int":
      return t.min !== undefined ? `only the number, an integer from ${t.min} to ${t.max}, and nothing else` : "only the number, an integer, and nothing else";
    case "num":
      return t.min !== undefined ? `only the number, from ${t.min} to ${t.max}, and nothing else` : "only the number, and nothing else";
    case "text":
      return undefined;
  }
}

/** A value as the model reads it in a <var> block: a list one item per line, cut in the middle when long. */
export function asText(v: Value): string {
  if (v === null) return "";
  if (Array.isArray(v)) return v.map(asText).join("\n");
  if (typeof v === "object") return JSON.stringify(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  return String(v);
}

export function askMessages(r: AskRequest): Message[] {
  const format = formatOf(r.token);
  const tail = format ? `\n<format>${format}</format>` : "";
  const vars = r.vars.map(([k, v]) => `<var name="${k}">${cutMiddle(v, VALUE_MAX)}</var>`).join("\n");
  return [
    { role: "system", content: SYSTEM },
    ...r.examples.flatMap(([q, a]): Message[] => [
      { role: "user", content: `<question>${q}</question>${tail}` },
      { role: "assistant", content: a },
    ]),
    { role: "user", content: `${vars ? vars + "\n" : ""}<question>${r.question}</question>${tail}` },
  ];
}

/**
 * The answer without what wraps it: tags (<var>no</var>, as Gemini 3.5 Flash Lite answered when the request explained
 * the tags), code fences, backticks, bold, quotes, and the format said back before it ("one word: yes", as devstral
 * did in 11 answers). Reading a wrapped yes costs less than asking again.
 */
export function unwrap(text: string): string {
  let s = text
    .replace(/<\/?[A-Za-z][\w-]*(\s[^>]*)?>/g, " ")
    .replace(/```[\w-]*/g, " ")
    .replace(/[`*]/g, "")
    .trim();
  s = s.replace(/^(one word|only the number|the number|an integer|answer|resposta)\s*(,[^:]*)?:\s*/i, "");
  const quoted = /^["'“‘](.*)["'”’]$/s.exec(s);
  return (quoted ? quoted[1]! : s).trim();
}

const YES = new Set(["yes", "sim", "true"]);
const NO = new Set(["no", "não", "nao", "false"]);

/** The value in an answer, read by the token's type; undefined when it is not there. */
export function readAnswer(t: Token, text: string): Value | undefined {
  if (t.kind === "text") {
    // a text keeps its markdown; only quotes around the whole of it go ("Olá, mundo")
    const s = text.trim();
    const quoted = /^["“](.*)["”]$/s.exec(s);
    return (quoted ? quoted[1]!.trim() : s) || undefined;
  }
  const s = unwrap(text);
  const words = (x: string) => x.toLowerCase().split(/[^\p{L}\p{N}_-]+/u).filter(Boolean);
  switch (t.kind) {
    case "bool": {
      // the first word, as the triage reads; else the last line, when it is just the word
      const first = words(s)[0];
      const last = words(s.split("\n").at(-1) ?? "");
      for (const w of [first, last.length === 1 ? last[0] : undefined]) {
        if (w && YES.has(w)) return true;
        if (w && NO.has(w)) return false;
      }
      return undefined;
    }
    case "option": {
      const labels = new Map(t.labels.map((l) => [l.toLowerCase(), l]));
      for (const w of words(s)) if (labels.has(w)) return labels.get(w)!;
      return undefined;
    }
    case "int":
    case "num": {
      // a model that shows its work ends with the number ("2+5+1 = 8\n\n8"): the last line's, when there are several
      const pattern = t.kind === "int" ? /-?\d+/g : /-?\d+(?:[.,]\d+)?/g;
      const all = [...s.matchAll(pattern)].map((m) => m[0]);
      if (!all.length) return undefined;
      const lastLine = s.split("\n").map((l) => l.trim()).filter(Boolean).at(-1) ?? "";
      const pick = all.length > 1 ? (lastLine.match(pattern)?.at(-1) ?? all.at(-1)!) : all[0]!;
      const v = Number(pick.replace(",", "."));
      if (t.min !== undefined && (v < t.min || v > t.max!)) return undefined;
      return v;
    }
  }
}

export interface Decision {
  value?: Value;
  /** The message the model got: the values, the question and the format, exactly. */
  asked: string;
  /** The last answer, as it came. */
  raw: string;
  /** Who answered, as the config names it. */
  model: string;
  ms: number;
  retried: boolean;
  /** It thought through the cut and was asked again with room to think. */
  thought?: boolean;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  /** The model could not be asked (a failure, not an answer out of format). */
  error?: string;
}

export interface AskOptions {
  model: string;
  fallback?: string[];
  temperature?: number;
  signal?: AbortSignal;
}

/**
 * Asks: one call, and one more saying what came wrong when the answer is not in the format. A model that answered
 * nothing and spent the whole cut (it was thinking) is asked the same again first, with room to think.
 */
export async function decide(router: Router, trace: TraceSink, r: AskRequest, o: AskOptions): Promise<Decision> {
  const messages = askMessages(r);
  let maxTokens = r.token.kind === "text" ? undefined : SHORT_ANSWER;
  const d: Decision = { asked: messages.at(-1)!.content, raw: "", model: o.model, ms: 0, retried: false, inputTokens: 0, outputTokens: 0, costUsd: 0 };
  let thinking = false;
  const call = async (m: Message[]) => {
    const a = await router.chat(m, { model: o.model, fallback: o.fallback ?? [], temperature: o.temperature ?? 0, ...(maxTokens && { maxTokens }), signal: o.signal }, trace);
    d.ms += a.ms;
    d.inputTokens += a.inputTokens ?? 0;
    d.outputTokens += a.outputTokens ?? 0;
    d.costUsd += a.costUsd ?? 0;
    d.model = a.ref;
    d.raw = a.text;
    thinking = !a.text.trim() && !!maxTokens && ((a.outputTokens ?? 0) >= maxTokens || (a.thinkingTokens ?? 0) > 0);
    return readAnswer(r.token, a.text);
  };
  try {
    let value = await call(messages);
    if (value === undefined && thinking) {
      d.thought = true;
      maxTokens = SHORT_ANSWER + THINKING_ROOM;
      value = await call(messages);
    }
    if (value === undefined) {
      d.retried = true;
      const format = formatOf(r.token);
      const again = format ? `That is not in the format asked (${format}). Answer again, only in that format.` : "The answer was empty. Answer the question.";
      value = await call([...messages, { role: "assistant", content: d.raw }, { role: "user", content: again }]);
    }
    if (value !== undefined) d.value = value;
  } catch (e) {
    if (o.signal?.aborted) throw e;
    d.error = (e as Error).message;
  }
  return d;
}
