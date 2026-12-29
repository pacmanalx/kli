import { cutMiddle } from "../jobs.ts";
import type { TokenChoice } from "../providers/provider.ts";
import type { Router } from "../router.ts";
import type { TraceSink } from "../trace.ts";
import type { Message } from "../types.ts";
import type { Token } from "./check.ts";
import { jsonFormat, readJson } from "./shape.ts";
import { keyOf, spreadOf, TOP_LOGPROBS, type Spread, type Unread } from "./uncertainty.ts";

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
/**
 * Reasoning asked for (`think`), for a model that does not reason by itself: a few lines, then the answer on a last
 * line (the lab's "cot": in the 40 hard decisions it took most models to 37–40, and the 1.7B one from 13 to 32). The
 * room is the lab's, for an answer that closes in a word or a number.
 */
export const COT = "First think it through in a few short lines. Then write the answer alone on the last line, as: ANSWER: <the answer, in the format above>";
export const COT_ROOM = 700;

export type Value = boolean | number | string | Value[] | { [field: string]: Value } | null;

export interface AskRequest {
  /** The question as written, with $name where a value is cited. */
  question: string;
  /** The cited values, by name ("idioma", "d.trecho"), already as text. */
  vars: [string, string][];
  /** `ex:` lines: a question with the example's value in place, and its answer. */
  examples: [string, string][];
  token: Token;
  /** `in t`: the turns the conversation has so far, which go before the question. */
  turns?: Turn[];
  /** The forced skills that go with this marker, as <skill> blocks before the system line. */
  skills?: string;
  /**
   * Reasoning asked for: "cot" asks for a few lines before an ANSWER: line; "own" is for a model that reasons by
   * itself (the cot did not help the gpt-oss: 38 to 37, 36 to 33), which only gets room for it.
   */
  think?: "cot" | "own";
}

/**
 * A turn of a thread: the message the model got, exactly, and the answer the runbook went on with (the one read, or the
 * ?? value; an answer that was asked again is not one). A type, not an interface: a thread's turns are its value.
 */
export type Turn = { asked: string; said: string };

/** The turns that go to a model: one with an empty answer (?? "") says nothing, and some APIs refuse an empty message. */
export const spoken = (turns: Turn[]): Turn[] => turns.filter((t) => t.said.trim());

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
    case "json":
      return jsonFormat(t.shape);
    case "choice":
      // the options are known only as it runs (files, runbooks): one per line, as they are written
      return `one of these, exactly as written, and nothing else:\n${(t.options ?? []).join("\n")}`;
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

/** A skill as it goes before the system line, as the lab sent it (experiment 3). */
export const skillBlock = (name: string, text: string) => `<skill name="${name}">\n${text}\n</skill>`;

/**
 * The question of an ex: line: the example's value in quotes where the question cites one, as the lab measured. A
 * name the runbook already puts in quotes ("$idioma" é…, so that a model does not read the name as a word) gets the
 * value alone in them, not a second pair.
 */
export const exampleQuestion = (question: string, cited: string | undefined, input: string) =>
  cited ? question.split(`"$${cited}"`).join(`"${input}"`).split(`$${cited}`).join(`"${input}"`) : input;

export function askMessages(r: AskRequest): Message[] {
  const format = formatOf(r.token);
  const tail = format ? `\n<format>${format}</format>` : "";
  const vars = r.vars.map(([k, v]) => `<var name="${k}">${cutMiddle(v, VALUE_MAX)}</var>`).join("\n");
  return [
    { role: "system", content: r.skills ? `${r.skills}\n${SYSTEM}` : SYSTEM },
    ...r.examples.flatMap(([q, a]): Message[] => [
      { role: "user", content: `<question>${q}</question>${tail}` },
      { role: "assistant", content: a },
    ]),
    // the conversation after the examples: they show how to answer, and are no part of what was said
    ...(r.turns ?? []).flatMap((t): Message[] => [
      { role: "user", content: t.asked },
      { role: "assistant", content: t.said },
    ]),
    { role: "user", content: `${vars ? vars + "\n" : ""}<question>${r.question}</question>${tail}${r.think === "cot" ? `\n${COT}` : ""}` },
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

/**
 * The answers a question has, each with the words that say it, as the reader takes them: yes or no, the cases of a
 * switch, the options of a from list. A text, JSON or a number has none: its distribution is not in one word.
 */
export function answersOf(t: Token): [string, string[]][] | undefined {
  if (t.kind === "bool") return [["yes", [...YES]], ["no", [...NO]]];
  if (t.kind === "option") return t.labels.map((l) => [l, [l.toLowerCase()]]);
  if (t.kind === "choice") return (t.options ?? []).map((o) => [o, [o.toLowerCase()]]);
  return undefined;
}

/** The value in an answer, read by the token's type; undefined when it is not there. */
export function readAnswer(t: Token, text: string): Value | undefined {
  if (t.kind === "json") return readJson(t.shape, text);
  if (t.kind === "choice") return readChoice(t.options ?? [], text);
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

/**
 * One of the options in an answer: the option as it is (case aside), or the only one the answer contains (an option
 * inside another one that is also there does not count: "a.runbook" in "ops/a.runbook").
 */
function readChoice(options: string[], text: string): string | undefined {
  const s = unwrap(text).trim();
  const exact = options.find((o) => o === s) ?? options.find((o) => o.toLowerCase() === s.toLowerCase());
  if (exact) return exact;
  const low = s.toLowerCase();
  const found = options.filter((o) => low.includes(o.toLowerCase()));
  const outer = found.filter((o) => !found.some((x) => x !== o && x.toLowerCase().includes(o.toLowerCase())));
  return outer.length === 1 ? outer[0] : undefined;
}

/** The answer after reasoning: what follows the last ANSWER:, else the last line (JSON: else the whole of it). */
export function readReasoned(t: Token, text: string): Value | undefined {
  const i = text.toUpperCase().lastIndexOf("ANSWER:");
  if (i >= 0) return readAnswer(t, text.slice(i + 7));
  if (t.kind === "json") return readAnswer(t, text);
  return readAnswer(t, text.trim().split("\n").at(-1) ?? "");
}

/** What the one retry says: the phrase the lab measured, or, after reasoning, the one its cot design used. */
export function again(r: AskRequest): string {
  const format = formatOf(r.token);
  if (!format) return "The answer was empty. Answer the question.";
  return r.think === "cot" ? `End with one last line, ANSWER: followed by the answer in the format asked (${format}).` : `That is not in the format asked (${format}). Answer again, only in that format.`;
}

export interface Decision {
  value?: Value;
  /** The message the model got: the values, the question and the format, exactly. */
  asked: string;
  /** The last answer, as it came. */
  raw: string;
  /** Who answered, as the config names it. */
  model: string;
  /** The model asked, when a fallback answered in its place. */
  fallbackOf?: string;
  ms: number;
  retried: boolean;
  /** It thought through the cut and was asked again with room to think. */
  thought?: boolean;
  /** How it was asked to reason (`think`). */
  think?: "cot" | "own";
  inputTokens: number;
  outputTokens: number;
  /** Of the output, how many were the model's own thinking (when the provider says): a model that reasons by itself. */
  thinkingTokens: number;
  costUsd: number;
  /** The model could not be asked (a failure, not an answer out of format). */
  error?: string;
  /** The seeds the answers came with, in order, where the provider took one (asked with a temperature above 0). */
  seeds?: number[];
  /** The distribution behind the answer, when asked for (a runbook's p()), or why it could not be read. */
  spread?: Spread | Unread;
  /** The answer came back from the trace of the run a replay follows: no model was asked. */
  replayed?: boolean;
  /** A person forced the answer in the debugger (kli dap): in the place of asking, or over the model's answer. */
  forced?: "instead" | "over";
}

export interface AskOptions {
  model: string;
  fallback?: string[];
  temperature?: number;
  /** The seed of each request, one after the other (the run's, for a question asked with a temperature above 0). */
  seeds?: () => number;
  /** Read the distribution behind the answer, from the logprobs of its first word (yes or no, a from list's option). */
  logprobs?: boolean;
  signal?: AbortSignal;
}

/**
 * Asks: one call, and one more saying what came wrong when the answer is not in the format. A model that answered
 * nothing and spent the whole cut (it was thinking) is asked the same again first, with room to think.
 */
export async function decide(router: Router, trace: TraceSink, r: AskRequest, o: AskOptions): Promise<Decision> {
  const messages = askMessages(r);
  // a text and JSON are written out, not cut; a word or a number is cut short, unless reasoning comes before it
  const written = r.token.kind === "text" || r.token.kind === "json";
  // an option that is a path is longer than a word: room for the longest one
  const short = r.token.kind === "choice" ? Math.max(SHORT_ANSWER, Math.ceil(Math.max(0, ...(r.token.options ?? []).map((o) => o.length)) / 2) + 8) : SHORT_ANSWER;
  let maxTokens = written ? undefined : r.think === "cot" ? COT_ROOM : r.think === "own" ? short + THINKING_ROOM : short;
  const read = r.think === "cot" ? readReasoned : readAnswer;
  const d: Decision = { asked: messages.at(-1)!.content, raw: "", model: o.model, ms: 0, retried: false, ...(r.think && { think: r.think }), inputTokens: 0, outputTokens: 0, thinkingTokens: 0, costUsd: 0 };
  let thinking = false;
  // the tokens of the answer that is read, the last one
  let tokens: TokenChoice[] | undefined;
  const call = async (m: Message[]) => {
    const a = await router.chat(m, { model: o.model, fallback: o.fallback ?? [], temperature: o.temperature ?? 0, ...(maxTokens && { maxTokens }), ...(o.seeds && { seed: o.seeds() }), ...(o.logprobs && r.think !== "cot" && { logprobs: TOP_LOGPROBS }), signal: o.signal }, trace);
    if (a.seed !== undefined) (d.seeds ??= []).push(a.seed);
    tokens = a.logprobs;
    d.ms += a.ms;
    d.inputTokens += a.inputTokens ?? 0;
    d.outputTokens += a.outputTokens ?? 0;
    d.thinkingTokens += a.thinkingTokens ?? 0;
    d.costUsd += a.costUsd ?? 0;
    d.model = a.ref;
    if (a.fallback) d.fallbackOf = a.fallback.failed[0]?.provider ?? a.fallback.from;
    else delete d.fallbackOf;
    d.raw = a.text;
    thinking = !a.text.trim() && !!maxTokens && ((a.outputTokens ?? 0) >= maxTokens || (a.thinkingTokens ?? 0) > 0);
    return read(r.token, a.text);
  };
  try {
    let value = await call(messages);
    if (value === undefined && thinking && maxTokens! < THINKING_ROOM) {
      d.thought = true;
      maxTokens = maxTokens! + THINKING_ROOM;
      value = await call(messages);
    }
    if (value === undefined) {
      d.retried = true;
      value = await call([...messages, { role: "assistant", content: d.raw }, { role: "user", content: again(r) }]);
    }
    if (value !== undefined) d.value = value;
    if (o.logprobs && value !== undefined) d.spread = spread(r, value, tokens, d.model);
  } catch (e) {
    if (o.signal?.aborted) throw e;
    d.error = (e as Error).message;
  }
  return d;
}

/** Why a question's answer has no distribution to read, when it has none: a text, JSON or a number. */
export function unspread(t: Token): string | undefined {
  if (answersOf(t)) return undefined;
  return `its question gives ${t.kind === "int" || t.kind === "num" ? "a number" : t.kind === "text" ? "a text" : "JSON"}, and only yes or no and a from list's option have their distribution in the first word`;
}

/** The distribution behind an answer, or why it is not there. */
function spread(r: AskRequest, value: Value, tokens: TokenChoice[] | undefined, model: string): Spread | Unread {
  const answers = answersOf(r.token);
  if (!answers) return { why: unspread(r.token)! };
  if (r.think === "cot") return { why: "it was asked with think, and the answer came after the reasoning, not in the first word" };
  if (!tokens?.length) return { why: `${model} gave no logprobs (the OpenAI-compatible servers give them: llama.cpp, vLLM, Ollama)` };
  return spreadOf(answers, tokens, keyOf(value));
}
