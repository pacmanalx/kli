import { readFileSync } from "node:fs";
import { join } from "node:path";
import { laterNote, mergeNote, shellNote, withNotes } from "./notes.ts";
import { exchangeAfter, type Exchange } from "./triage.ts";
import { listSessions, readTrace, type StoredEvent, type TraceEvent } from "./trace.ts";
import { isWake, TurnLog, type Turn } from "./turns.ts";
import type { Message, ToolCall } from "./types.ts";

/**
 * A session that goes on (/timemachine): the list of the ones a folder of traces has, and the conversation of one,
 * put together again from its trace, as the model had it. Nothing here writes: the trace goes on with Trace.
 */

export interface SessionSummary {
  id: string;
  /** The folder kli ran in; none in sessions from before 1.8.0. */
  root?: string;
  /** What the person wrote, in order; empty when the trace keeps no content. */
  prompts: string[];
  /** How many turns of conversation. */
  turns: number;
  /** Who was asked last. */
  model?: string;
  /** Its last event, in ms since 1970. */
  at: number;
}

/** An event's line, when it is one of `types`: the others (a tool's output can be long) are not even parsed. */
const TYPE = /"type":"(\w+)"/;
function eventIn(line: string, types: Set<string>): StoredEvent | undefined {
  const type = TYPE.exec(line.slice(0, 600))?.[1];
  if (!type || !types.has(type)) return undefined;
  try {
    return JSON.parse(line) as StoredEvent;
  } catch {
    return undefined; // a line cut by a kli that died writing it
  }
}

const LISTED = new Set(["start", "resume", "prompt", "request", "merge"]);

function summaryOf(dir: string, id: string): SessionSummary | undefined {
  const s: SessionSummary = { id, prompts: [], turns: 0, at: 0 };
  const lines = readFileSync(join(dir, `${id}.jsonl`), "utf8").split("\n").filter(Boolean);
  const take = (e: StoredEvent, merged = false): void => {
    // what another session brought is found by its words too; the folder and the model are this one's
    if (e.type === "merge") for (const x of e.events ?? []) take(x, true);
    else if (merged && e.type !== "prompt") return;
    else if (e.type === "start" || e.type === "resume") s.root = e.root ?? s.root;
    // a stack's nodes and a runbook's tasks have prompts of their own, and so does the fallback
    else if (e.type === "prompt" && !e.node && !e.runbook && !e.rescue) {
      s.turns++;
      if (e.content && !isWake(e.content)) s.prompts.push(e.content);
    } else if (e.type === "request" && e.node !== "triage") s.model = e.model ? `${e.provider}/${e.model}` : e.provider;
  };
  for (const line of lines) {
    const e = eventIn(line, LISTED);
    if (e) take(e);
  }
  if (!s.turns) return undefined;
  s.at = Date.parse(/"ts":"([^"]+)"/.exec(lines.at(-1)!)?.[1] ?? "") || 0;
  return s;
}

/** The sessions with a conversation in `dir`, the last one used first. A run of a runbook alone is not one. */
export function sessionSummaries(dir: string): SessionSummary[] {
  const found: SessionSummary[] = [];
  for (const id of listSessions(dir, Infinity))
    try {
      const s = summaryOf(dir, id);
      if (s) found.push(s);
    } catch {} // gone, or not ours to read: the others are still listed
  return found.sort((a, b) => b.at - a.at);
}

export interface Past {
  /** The conversation as the model goes on from it, without the system prompt (made again for today and this folder). */
  messages: Message[];
  /** What happened after the last answer, for the next prompt. */
  notes: string[];
  /** What the screen shows. */
  turns: Turn[];
  /** The turns answered, for a stack's nodes, which start their own conversations again. */
  exchanges: Told[];
  /** The same, of the sessions merged into this one. */
  merged: Told[];
  tokens: number;
}

/** A turn answered, and who answered it. */
export type Told = Exchange & { who: string };
type Merge = TraceEvent & { type: "merge" };

const answerOf = (t: Turn): string => (t.answers.length === 1 ? t.answers[0]!.text : t.answers.map((a) => (a.node ? `[${a.node}]\n${a.text}` : a.text)).join("\n\n"));

/** The model's calls and tools in one turn, as Session.send kept them; none when it ended without an answer. */
function turnMessages(events: StoredEvent[], calls: { n: number; name: string }): Message[] {
  const out: Message[] = [];
  let answered = false;
  for (const e of events) {
    if (e.node || e.runbook) continue;
    if (e.type === "failure" || e.type === "interrupted") answered = false;
    else if (e.type === "response") {
      answered = true;
      out.push({ role: "assistant", content: e.content ?? "" });
    } else if (e.type === "tool" && !e.agent) {
      // a CLI agent's tools are its own: the model that goes on gets what it said, as in the session
      const asked = out.findLast((m) => m.role === "assistant");
      if (!asked) continue;
      let input: ToolCall["input"] = {};
      try {
        input = JSON.parse(e.content ?? "{}");
      } catch {}
      const id = `${calls.name}_${++calls.n}`;
      (asked.toolCalls ??= []).push({ id, name: e.name, input });
      out.push({ role: "tool", content: e.output ?? `(what it gave back was not kept: ${e.summary})`, toolCallId: id, toolName: e.name });
    }
  }
  return answered ? out.filter((m) => m.role !== "assistant" || m.content || m.toolCalls) : [];
}

/**
 * The conversation of a session, from its trace. As in the session itself, a prompt that got no answer (a failure, an
 * Esc) stays out of what the model has. What the trace does not keep is missing: a file named with @ (its name stays),
 * the middle of a long output. `name` begins the ids of its tool calls, which are its own in the whole conversation.
 */
export function pastOf(events: StoredEvent[], name = "past"): Past {
  const log = new TurnLog();
  const of = new Map<Turn, StoredEvent[]>();
  const order: (Turn | (StoredEvent & { type: "shell" }))[] = [];
  let tokens = 0;
  for (const e of events) {
    if (e.type === "response") tokens += (e.inputTokens ?? 0) + (e.outputTokens ?? 0);
    if (e.type === "shell") {
      order.push(e);
      continue;
    }
    const t = log.add(e);
    if (!t) continue;
    if (!of.has(t)) {
      of.set(t, []);
      order.push(t);
    }
    of.get(t)!.push(e);
  }
  log.over();

  const messages: Message[] = [];
  const exchanges: Past["exchanges"] = [];
  const merged: Told[] = [];
  const calls = { n: 0, name };
  let notes: string[] = [];
  for (const t of order) {
    if ("type" in t) {
      notes.push(shellNote(t.command, { code: t.code, output: t.content }));
      continue;
    }
    if (t.kind === "later") {
      notes.push(laterNote(t.model, t.steps.map((s) => (s.detail ? `${s.name}(${s.detail})` : s.name)), answerOf(t), t.error));
      continue;
    }
    if (t.kind === "merge") {
      const other = mergedPast(of.get(t)![0] as StoredEvent & Merge);
      messages.unshift(...other.messages);
      notes.push(...other.notes);
      merged.push(...other.told);
      continue;
    }
    if (t.kind === "runbook") {
      const how = t.status === "done" ? `It returned:\n${answerOf(t) || "(nothing)"}` : t.status === "failed" ? `It stopped: ${t.error ?? "a problem"}` : "It was stopped before it ended.";
      notes.push(`The person ran ${t.prompt}. ${how}`);
      continue;
    }
    const own = of.get(t)!;
    // the fallback that explains says what failed: that is not the answer
    if (!t.prompt || own.some((e) => e.type === "rescue" && e.mode === "explain")) continue;
    const answer = answerOf(t);
    const said: Message[] = t.stack ? (t.status === "done" && answer ? [{ role: "assistant", content: answer }] : []) : turnMessages(own, calls);
    if (!said.length) continue;
    const wake = isWake(t.prompt);
    const first = own.find((e) => e.type === "prompt");
    const named = first?.type === "prompt" ? (first.mentions ?? []).filter((m) => m.ok).map((m) => m.what) : [];
    if (named.length) notes.push(`The message names ${named.join(", ")}. What was read then is not in this conversation, which was continued later: read it again if you need it.`);
    // a wake-up's words have the notes that waited for it
    messages.push({ role: "user", content: wake ? t.prompt : withNotes(notes, t.prompt) }, ...said);
    notes = [];
    const sides = t.stack && t.answers.length > 1 ? t.answers.map((a) => ({ from: a.node ?? "", text: a.text })) : undefined;
    const exchange: Exchange = { prompt: t.prompt, answer, ...(sides && { answers: sides }) };
    if (!wake) exchanges.push({ ...(t.stack ? exchange : exchangeAfter(exchange, exchanges.at(-1))), who: t.stack ? `the stack ${t.stack.name}` : t.model || "the model" });
  }
  return { messages, notes, turns: log.turns, exchanges, merged, tokens };
}

/** What a merge brings: the messages that go before the session's own, what the next prompt says of it, and its turns. */
export function mergedPast(e: Merge): Pick<Past, "messages" | "notes"> & { told: Told[] } {
  const p = pastOf(e.events ?? [], e.from);
  const own = [...p.merged, ...p.exchanges];
  const told = own.map((x) => ({ ...x, who: `${x.who}, in the session ${e.from} (merged into this one),` }));
  return { messages: p.messages, notes: own.length ? [...p.notes, mergeNote(e.from, { root: e.root, at: e.events?.at(-1)?.ts, prompts: own.map((x) => x.prompt) })] : p.notes, told };
}

/** The sessions merged into one, and into those. */
function mergedIn(events: StoredEvent[]): string[] {
  return events.flatMap((e) => (e.type === "merge" ? [e.from, ...mergedIn(e.events ?? [])] : []));
}

/** The trace without what the other side has already. */
function without(events: StoredEvent[], known: Set<string>): StoredEvent[] {
  return events.flatMap((e): StoredEvent[] => (e.type !== "merge" ? [e] : known.has(e.from) ? [] : [{ ...e, ...(e.events && { events: without(e.events, known) }) }]));
}

/**
 * The event that brings the session `from` into `into`, to record there. The other file is only read. Throws, with
 * what to tell the person, when there is nothing to bring.
 */
export function mergeOf(dir: string, from: string, into: { id: string; events: StoredEvent[] }): Merge {
  if (from === into.id) throw new Error("this is the session on screen");
  const has = mergedIn(into.events);
  if (has.includes(from)) throw new Error("that session was merged into this one already");
  const events = without(readTrace(dir, from), new Set([into.id, ...has]));
  const root = events.findLast((e) => (e.type === "start" || e.type === "resume") && e.root) as { root?: string } | undefined;
  const event: Merge = { type: "merge", from, ...(root?.root && { root: root.root }), events };
  if (!mergedPast(event).told.length) throw new Error("nothing was answered in that session, so there is nothing to merge");
  return event;
}
