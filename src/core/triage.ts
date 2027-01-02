import { cutMiddle } from "./jobs.ts";
import type { Router } from "./router.ts";
import { THINKING_ROOM } from "./runbook/ask.ts";
import type { TraceSink } from "./trace.ts";
import type { Message } from "./types.ts";

/**
 * The triage before a stack (docs/kli.md, "Triagem"): a small, fast model reads the person's new message, with the
 * last exchange, and says whether it asks for the work the stack is for (`stackPurpose`). When it does not (a question
 * outside that work, thanks, a quick command such as a push), one model answers it, as when no stack is chosen.
 * What it cannot decide goes to the stack: a wrong "stack" costs time; a wrong "one" would cost the comparison.
 */

export type Route = "one" | "stack";

/** The last thing said: the person's message and the answer they got. */
export interface Exchange {
  prompt: string;
  answer: string;
  /** Each answer and the node that gave it, when a stack gave several side by side (`answer` has them all). */
  answers?: SideAnswer[];
  /** One model answered, and the conversation may still be about these: the last answers side by side before it. */
  since?: Exchange;
}

export interface SideAnswer {
  from: string;
  text: string;
}

/** What a stack answered: its one answer, or all of them, each under its node's name and kept apart in `answers`. */
export function exchangeOf(prompt: string, answers: SideAnswer[]): Exchange {
  if (answers.length < 2) return { prompt, answer: answers[0]?.text ?? "" };
  return { prompt, answer: answers.map((a) => `[${a.from}]\n${a.text}`).join("\n\n"), answers };
}

export interface TriageResult {
  route: Route;
  /** The triage model, as the config names it. */
  model: string;
  ms: number;
  /** What the triage model said the message asks for. */
  why?: string;
  /** Why the triage did not decide (it failed, or its answer could not be read): the stack runs. */
  error?: string;
  /** The model thought through the cut and said nothing: it was asked the same again, with room to think. */
  thought?: boolean;
}

/** How much of the last exchange the triage reads: what was proposed is usually at the end of the answer. */
const BEFORE_PROMPT = 400;
const BEFORE_ANSWER = 1200;
/** The triage's answer is one word; a model that talks on is cut here (a CLI is not: it has no such cap). */
const ANSWER_TOKENS = 32;
/**
 * How much of an answer the other side of the conversation hears (the stack's nodes, or the model). A longer one is cut
 * in the middle: what it offered to do, which the next message says yes to, is at its end. Answers side by side are cut
 * one by one: cut as one text, the first lost its end and the second its beginning, with its name.
 */
const HEARD_ANSWER = 3000;

/** What one model answered after `last`: answers side by side stay in reach until a stack answers again. */
export function exchangeAfter(exchange: Exchange, last?: Exchange): Exchange {
  const since = last?.answers ? { prompt: last.prompt, answer: last.answer, answers: last.answers } : last?.since;
  return since ? { ...exchange, since } : exchange;
}

/**
 * What the triage model reads: the rules for a stack whose work is `purpose`, examples for another purpose, a few
 * turns that show the answer (small models follow turns better than rules), then the last exchange and the message.
 * Measured on 03/11/2026, on 78 labeled messages: qwen2.5-7b got 74 of 78 messages right with this, against 61 with a
 * plain yes/no question; Gemini 3.5 Flash Lite, 76.
 *
 * When the last exchange had several answers side by side (`before.answers`), a rule and two turns more: a message about
 * those answers ("which is better?", "join them") is for one model, which has them all; a node has only its own. The
 * text is the same as before in every other case.
 */
export function triageMessages(purpose: string, message: string, before?: Exchange): Message[] {
  const sides = (before?.answers ?? before?.since?.answers)?.length;
  const work = purpose.trim();
  const system = [
    "You are the triage of Kli, a terminal harness that runs models. You decide who handles the person's new message: the stack or one model.",
    "",
    `The stack is for: ${work}`,
    "The stack is slow and costly (several models work on the same request), so it gets only the messages that ask for that work.",
    "",
    'Answer "stack" when the message asks for the kind of work the stack is for, whether it asks with a question or an order, in many words or in a few: a short "go ahead", "do option 2" or "next slice" asks for the work of the plan or options the conversation just proposed.',
    'Answer "one" when it asks for something else: a question outside that work, small talk, thanks, a question about what was just done, or one quick command or action (list, read or show something; git status, commit, push or merge; run the tests or the linter; install; create a branch).',
    "",
    'Examples, for a stack that is for "writing and editing marketing copy":',
    "- New message: write three slogans for the new perfume → stack",
    "- New message: what is a slogan? → one",
    "- New message: thanks! → one",
    "- Before: Kli proposed two directions for the campaign. New message: the second one → stack",
    "- New message: save it to slogans.txt → one",
    "",
    ...(sides
      ? [
          `The stack just gave ${sides} answers side by side, and each of its models knows only its own. So a message about those answers is "one": which is better, how they differ, join them, or go on with one of them ("I like the second, continue with it"). A new question or a new request is still "stack", and so is a follow-up that each model can do on its own answer ("shorter", "give an example").`,
          "",
        ]
      : []),
    "Reply with one word: stack or one.",
  ].join("\n");
  // the turns: the "stack" one asks, in the purpose's own words, for its work
  const shots: [string, Route][] = [
    ["New message: thanks, that was great", "one"],
    ["New message: git push", "one"],
    [`New message: ${work.split(":")[0]!.replace(/[.\s]+$/, "")}, please`, "stack"],
    ["New message: what time is it in Tokyo?", "one"],
    ["Before: Kli proposed a plan in three steps for that work.\nNew message: go ahead", "stack"],
    ["New message: run the tests", "one"],
    ...(sides
      ? ([
          ["Before: Kli showed 2 answers side by side.\nNew message: which of the two is better?", "one"],
          ["Before: Kli showed 2 answers side by side.\nNew message: make it shorter", "stack"],
        ] as [string, Route][])
      : []),
  ];
  return [
    { role: "system", content: system },
    ...shots.flatMap(([user, answer]): Message[] => [
      { role: "user", content: user },
      { role: "assistant", content: answer },
    ]),
    { role: "user", content: triageInput(message, before) },
  ];
}

/** The triage's last turn: the last exchange, cut, and the new message. */
export function triageInput(message: string, before?: Exchange): string {
  if (!before) return `New message: ${message}`;
  const prompt = before.prompt.length > BEFORE_PROMPT ? before.prompt.slice(0, BEFORE_PROMPT) + "…" : before.prompt;
  if (before.answers) {
    const each = Math.floor(BEFORE_ANSWER / before.answers.length);
    const shown = before.answers.map((a, i) => `Answer ${i + 1}, from ${a.from}: ${a.text.length > each ? "…" + a.text.slice(-each) : a.text}`);
    return `Before: the person said "${prompt}", and Kli showed ${before.answers.length} answers side by side.\n${shown.join("\n")}\nNew message: ${message}`;
  }
  const answer = before.answer.length > BEFORE_ANSWER ? "…" + before.answer.slice(-BEFORE_ANSWER) : before.answer;
  const earlier = before.since?.answers ? `Before: Kli showed ${before.since.answers.length} answers side by side to "${before.since.prompt.slice(0, BEFORE_PROMPT)}". Then the` : "Before: the";
  return `${earlier} person said "${prompt}", and Kli answered: ${answer}\nNew message: ${message}`;
}

/**
 * The route in the triage's answer. Its first word, when it is "stack" or "one": that is what was asked, and a small
 * model may go on talking after it (lfm3 wrote "one", then "Wait, let me parse this…" for 2,000 tokens). Else its last
 * line, when it is just the word, with what came before as why; else the last of the two words in it.
 */
export function readTriage(text: string): { route: Route; why?: string } | undefined {
  const word = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
  const isRoute = (w: string): w is Route => w === "stack" || w === "one";
  const first = word(text.trim().split(/\s+/)[0] ?? "");
  if (isRoute(first)) return { route: first };
  const lines = text.trim().split("\n").map((l) => l.trim()).filter(Boolean);
  const last = word(lines.at(-1) ?? "");
  const why = lines.length > 1 ? lines.slice(0, -1).join(" ").slice(0, 200) : undefined;
  if (isRoute(last)) return { route: last, ...(why && { why }) };
  const words = [...text.toLowerCase().matchAll(/\b(stack|one)\b/g)].map((m) => m[1]!);
  const route = words.at(-1);
  return route && isRoute(route) ? { route } : undefined;
}

/**
 * Asks `model` (no tools, temperature 0, no fallback: another model in its place would decide differently) whether
 * `message` asks for the stack's work. A failure or an answer that cannot be read sends the message to the stack;
 * only the person stopping it (Esc) throws.
 *
 * A model that thinks before it answers spends the cut on thinking and says nothing (the lfm3 of 06/12/2026, 1,737
 * tokens of thought for a one-line message, empty in all 150 triages): it is asked the same again with room to think,
 * as a runbook's decision is (`THINKING_ROOM`), and `thinkers`, kept by the session, remembers it, so that its next
 * triages go with the room at once, in one request.
 */
export async function triage(router: Router, model: string, purpose: string, message: string, before: Exchange | undefined, trace: TraceSink, signal?: AbortSignal, thinkers?: Set<string>): Promise<TriageResult> {
  const started = performance.now();
  const ms = () => Math.round(performance.now() - started);
  const messages = triageMessages(purpose, message, before);
  let room = thinkers?.has(model) ? ANSWER_TOKENS + THINKING_ROOM : ANSWER_TOKENS;
  const ask = async () => {
    const r = await router.chat(messages, { model, fallback: [], temperature: 0, maxTokens: room, signal }, trace);
    // a provider that did not hear the stop in time: the person stopped it all the same
    signal?.throwIfAborted();
    return r;
  };
  try {
    let r = await ask();
    let read = readTriage(r.text);
    let thought = false;
    if (!read && room === ANSWER_TOKENS && !r.text.trim() && ((r.outputTokens ?? 0) >= ANSWER_TOKENS || (r.thinkingTokens ?? 0) > 0)) {
      thought = true;
      room += THINKING_ROOM;
      r = await ask();
      read = readTriage(r.text);
    }
    if (thought || (r.thinkingTokens ?? 0) > 0) thinkers?.add(model);
    const more = { ...(thought && { thought }) };
    if (!read) return { route: "stack", model, ms: ms(), error: `could not read its answer: ${r.text.trim().slice(0, 80) || "(empty)"}`, ...more };
    return { route: read.route, model, ms: ms(), ...(read.why && { why: read.why }), ...more };
  } catch (e) {
    if (signal?.aborted) throw e;
    return { route: "stack", model, ms: ms(), error: (e as Error).message };
  }
}

/** What one side of the conversation tells the other: `who` answered the person, and what. */
export function heardNote(exchange: Exchange, who = "one model alone (the triage saw it was not the stack's work)"): string {
  const said = exchange.answers
    ? `It gave ${exchange.answers.length} answers, which the person saw side by side:\n${exchange.answers.map((a, i) => `── answer ${i + 1}, from ${a.from} ──\n${cutMiddle(a.text, HEARD_ANSWER)}`).join("\n\n")}`
    : `The answer: ${cutMiddle(exchange.answer, HEARD_ANSWER)}`;
  return `Meanwhile, ${who} answered the person.\nThe person: ${exchange.prompt}\n${said}`;
}
