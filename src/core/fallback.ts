import type { ChatOptions, RoutedResponse, Router } from "./router.ts";
import type { RescueMode, RescueOf, TraceSink } from "./trace.ts";
import type { Config, Message } from "./types.ts";

/**
 * The config's fallback as it acts: its models, in order, and whether it does the work that failed (`covers`) or
 * only explains what failed and where.
 */
export interface Fallback {
  models: string[];
  covers: boolean;
}

/** The config's fallback; undefined = none. A list (an older config, or one not validated) is models that cover. */
export function fallbackOf(config: Pick<Config, "fallback">): Fallback | undefined {
  const f = config.fallback as Config["fallback"] | string[] | undefined;
  const models = Array.isArray(f) ? f : (f?.models ?? []);
  if (!models.length) return undefined;
  return { models, covers: Array.isArray(f) || f?.effort !== false };
}

/**
 * The models a call tries after its own when it names none (a model's turn, a runbook's question or task): the
 * fallback's, when it covers; none when it only explains, so what failed stays failed and is explained.
 */
export function cascade(config: Pick<Config, "fallback">): string[] {
  const f = fallbackOf(config);
  return f?.covers ? f.models : [];
}

/** What failed, as the fallback reads it. */
export interface Failure {
  of: RescueOf;
  /** The model's name, "stack <name>", or the runbook's file and line. */
  where: string;
  /** What went wrong, one item each: the error; for a stack, each node that failed, with why. */
  errors: string[];
  /** What the person asked: the prompt, or the runbook's arguments. */
  request?: string;
  /** More to read: the runbook, numbered, and what it did before it stopped. */
  context?: string;
}

/** Longer than this, a request or a context goes cut in the middle (the cut is said). */
const KEPT = 30_000;

function cut(text: string): string {
  if (text.length <= KEPT) return text;
  const half = Math.floor(KEPT / 2);
  return `${text.slice(0, half)}\n[… ${text.length - KEPT} characters cut …]\n${text.slice(-half)}`;
}

const WHAT: Record<RescueOf, string> = {
  model: "a model's answer to the person's request",
  stack: "a stack (a graph of models that answers as one): none of its answers came",
  runbook: "a runbook (a program in which models answer the markers) stopped before it ended",
};

/** The failure as the fallback gets it: tagged blocks, the request and the context cut when they are long. */
function report(f: Failure): string {
  return [
    `<failure of="${f.of}">`,
    `What failed: ${WHAT[f.of]}.`,
    `Where: ${f.where}`,
    ...f.errors.map((e) => `Error: ${e}`),
    "</failure>",
    ...(f.request ? ["<request>", cut(f.request), "</request>"] : []),
    ...(f.context ? ["<context>", cut(f.context), "</context>"] : []),
  ].join("\n");
}

/** The system line of an explanation: program text, in English; the explanation goes in the person's language. */
export const EXPLAIN_SYSTEM =
  "You are the fallback of Kli, a terminal harness that runs models, stacks of models and runbooks. Something the person ran failed. Explain to the person what failed, where (the model, the stack's step, the runbook's line), the likely reason, and what they can do about it. Use only what the report says; say so when the reason is not clear from it. Do not do the work that failed and do not answer the request itself. Be short: a few sentences, or a short list. Write in the same language as the text in the <request> block (or, without one, as the runbook's text): a request in Portuguese gets an explanation in Portuguese. Only with neither, write in English.";

/** The messages that ask the fallback to explain a failure. */
export function explainMessages(f: Failure): Message[] {
  return [
    { role: "system", content: EXPLAIN_SYSTEM },
    { role: "user", content: report(f) },
  ];
}

/** What a fallback that covers gets when a runbook stopped: finish its work, from where it stopped. */
export function coverRunbookMessage(f: Failure): string {
  return [
    "A runbook stopped before it ended, and you are the fallback: finish the work it was doing, from where it stopped, with the tools, in the working directory.",
    "What it did before stopping stays done (the context lists it): do not do it again, and do not rewrite or run the runbook. When the error says something is missing or not allowed, look for what the runbook meant (a file with a close name, say); never make it up to get past the error (an empty file in its place, say): do what you can without it and say what is left. Say only what you did with the tools.",
    "End with a short report: what you did, and what is still left, if anything. Write it in the same language as the runbook's quoted text (its questions, tasks and prints): a runbook in Portuguese gets a report in Portuguese.",
    "",
    report(f),
  ].join("\n");
}

/** The models that take a failure, in order: never the one that just failed (it would fail again). */
export function rescuers(fallback: Fallback, failed?: string): string[] {
  return fallback.models.filter((m) => m !== failed);
}

/** Records that the fallback took a failure, and gives the trace its requests and answers go to (tagged `rescue`). */
export function rescueTrace(trace: TraceSink, failure: Failure, mode: RescueMode, to: string): TraceSink {
  const tags = { rescue: mode };
  trace.record({ type: "rescue", of: failure.of, mode, to, where: failure.where, reason: failure.errors.join("; ") }, tags);
  return { id: trace.id, file: trace.file, record: (event, more) => trace.record(event, { ...more, ...tags }) };
}

/**
 * The fallback explains a failure: what failed, where and why, as it streams. Undefined when there is no fallback, or
 * no model in it but the one that failed. Its own failure throws, as a model's does.
 */
export async function explainFailure(
  router: Router,
  config: Pick<Config, "fallback">,
  trace: TraceSink,
  failure: Failure,
  options: Pick<ChatOptions, "signal" | "onDelta" | "onEvent"> & { failed?: string } = {},
): Promise<RoutedResponse | undefined> {
  const f = fallbackOf(config);
  const models = f ? rescuers(f, options.failed) : [];
  if (!models.length) return undefined;
  const sink = rescueTrace(trace, failure, "explain", models[0]!);
  const { failed: _, ...chat } = options;
  return router.chat(explainMessages(failure), { ...chat, model: models[0], fallback: models.slice(1) }, sink);
}
