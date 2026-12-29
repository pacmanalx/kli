import { createHash } from "node:crypto";
import { basename, resolve as resolvePath } from "node:path";
import { listSessions, readTrace, type StoredEvent } from "../trace.ts";
import type { Turn } from "./ask.ts";

/**
 * The form in which a run's trace keeps its steps for a replay (the runbook event of its start says it). A run from
 * before Kli 0.23.0 has none: its trace does not keep a task's last message or what a command printed.
 */
export const TAPE = 1;

/** A step a replay gives back: a question, a task, a function that changes the folder, a solver, a pulse. */
export type StepKind = "decide" | "task" | "tool" | "solve" | "pulse";

/** One step of a run, as its trace keeps it. */
export interface Step {
  kind: StepKind;
  /** The runbook it ran in (an included one, or one run() ran, has its own name) and its line. */
  runbook: string;
  line: number;
  /**
   * What the step was called with, whole: the model asked, the conversation before it (`in t`) and the exact message it got; the command; the file and the
   * SHA-256 of what was written; the solver and its input; the source and the time of a pulse. A replay gives a step
   * back only for the same.
   */
  key: string;
  /** The run stopped here, on this step (a model that gave no answer, a task that failed, a refused command, one the Esc cut): why. */
  failed?: string;
  /** The item of a parallel foreach it was taken in (its place, as the trace tags it): each item follows its own steps. */
  item?: string;
  /** The event the step left, with what the replay gives back. */
  event: StoredEvent;
}

/** The turns a question in a thread went with, as one SHA-256: undefined for none, as for a question in no thread. */
export function historyOf(turns: Turn[] | undefined): string | undefined {
  return turns?.length ? createHash("sha256").update(JSON.stringify(turns.map((t) => [t.asked, t.said]))).digest("hex") : undefined;
}

/** A question's key: the model asked, the conversation before it (empty for none) and the exact message. */
export const decideKey = (model: string, history: string | undefined, content: string) => `${model}\n${history ?? ""}\n${content}`;

/** A run a replay follows: where it is, what it ran with, and its steps in order. */
export interface Tape {
  session: string;
  /** The runbook's name, and its file as the run gave it (relative to the folder it ran in). */
  name: string;
  file?: string;
  args: Record<string, string>;
  /** The master seed the run started from, and whether it was given (kli run --seed, a pre-registration). */
  seed: string;
  given: boolean;
  /** The model named with -m. */
  model?: string;
  steps: Step[];
}

/**
 * The run a replay follows: the last run of `file` in `session`, the last run of `file` in the latest sessions, or
 * the last run in `session`. A problem is said in a sentence: no such run, a run from before the replay, a trace that
 * keeps no content, two runs at once in one session.
 */
export function readTape(dir: string, o: { session?: string; file?: string }): Tape | { problem: string } {
  const named = o.file ? ` of ${basename(o.file)}` : "";
  let found: { session: string; events: StoredEvent[]; run: Run } | undefined;
  // a session by its id or the start of it, as kli sessions takes it; else the latest ones
  const given = o.session && (listSessions(dir, Infinity).find((s) => s === o.session) ?? listSessions(dir, Infinity).find((s) => s.startsWith(o.session!)));
  if (o.session && !given) return { problem: `no session ${o.session} in ${dir} (kli sessions lists them)` };
  for (const session of given ? [given] : listSessions(dir, 60)) {
    const events = readTrace(dir, session);
    const run = runsIn(events).filter((r) => !o.file || (r.file !== undefined && sameFile(r.file, o.file))).at(-1);
    if (run) {
      found = { session, events, run };
      break;
    }
  }
  if (!found) return { problem: given ? `the session ${given} has no run${named}` : `no run${named} in the latest sessions (kli sessions lists them)` };
  const { session, events, run } = found;
  const start = events[run.start]! as Extract<StoredEvent, { type: "runbook" }>;
  if (start.tape === undefined) return { problem: `the run${named} in ${session} is from before Kli 0.23.0: its trace does not keep what a replay gives back (a task's last message, what a command printed)` };
  if (start.tape > TAPE) return { problem: `the run${named} in ${session} is from a newer Kli: its trace keeps the steps in a form this one does not read` };
  if (run.overlaps) return { problem: `the session ${session} ran another runbook while this one ran (one in the background), and their steps cannot be told apart` };
  const steps: Step[] = [];
  for (const e of events.slice(run.start + 1, run.end)) {
    if (!e.runbook || e.rescue) continue;
    const at = { runbook: e.runbook, line: e.line ?? 0, event: e, ...(e.item && { item: e.item }) };
    switch (e.type) {
      case "decide":
        if (e.content === undefined || !e.replay) return { problem: noContent(session) };
        steps.push({ kind: "decide", key: decideKey(e.replay.model, e.replay.history, e.content), ...at });
        break;
      case "task":
        if (e.content === undefined) return { problem: noContent(session) };
        steps.push({ kind: "task", key: `${e.replay?.model ?? e.model}\n${e.content}`, ...at });
        break;
      case "tool":
        if (e.replay) steps.push({ kind: "tool", key: `${e.name}\n${e.replay.key}`, ...at });
        break;
      case "solve":
        steps.push({ kind: "solve", key: `${e.solver}\n${e.input}`, ...at });
        break;
      case "pulse":
        // the pre-registration's pulse is the run's seed, not a step of it
        if (e.line !== undefined) steps.push({ kind: "pulse", key: `${e.source}\n${"asked" in e ? (e.asked ?? "") : ""}`, ...at });
        break;
    }
  }
  // the run stopped on its last step (an error there, or the Esc that cut a command in the middle): the replay does
  // that one again
  const end = run.end === undefined ? undefined : (events[run.end] as Extract<StoredEvent, { type: "runbook" }>);
  const last = steps.at(-1);
  if (last && (end?.error || end?.interrupted)) {
    const why = failure(last.event);
    if (why) last.failed = why;
    // in a parallel foreach, the step that stopped the run is the one that failed, wherever it is (the others stopped)
    for (const s of steps) if (s.item && !s.failed) {
      const failed = failure(s.event);
      if (failed) s.failed = failed;
    }
  }
  return { session, name: start.name, ...(start.file && { file: start.file }), args: start.args ?? {}, seed: start.seed ?? "", given: !!start.given, ...(start.model && { model: start.model }), steps };
}

/**
 * Where a replay is in the run it follows. Each step the runbook takes is looked for as the next one of the run: the
 * same gives it back, without doing it again; anything else ends the replay there, once, and from there on the run
 * runs. The runbooks it calls follow the same one. Each item of a parallel foreach follows its own steps (the items
 * left them in the trace as they ended, one among the others): one that differs ends the replay of that item (and of
 * the items inside it), and the others go on.
 */
export class Replay {
  /** How many steps it gave back. */
  replayed = 0;
  /** The steps of the run, by the item they were taken in ("" outside any), and how far each is. */
  private readonly lists = new Map<string, Step[]>();
  private readonly next = new Map<string, number>();
  /** The items where the replay ended ("": the run's own line, and with it everything after). */
  private readonly stopped = new Map<string, string>();

  constructor(
    readonly tape: Tape,
    private readonly onEnd: (why: string, runbook: string, line: number, item: string) => void,
  ) {
    for (const s of tape.steps) {
      const key = s.item ?? "";
      const list = this.lists.get(key);
      if (list) list.push(s);
      else this.lists.set(key, [s]);
    }
  }

  /** Why the replay ended where an item is (it, or one it is inside), when it has. */
  private endedFor(item: string): string | undefined {
    for (const [at, why] of this.stopped) if (at === "" || at === item || item.startsWith(`${at}@`)) return why;
    return undefined;
  }

  /** Still following the run here, with steps of it ahead: what the runbook does now, the run did and went past. */
  following(item = ""): boolean {
    return !this.endedFor(item) && (this.next.get(item) ?? 0) < (this.lists.get(item)?.length ?? 0);
  }

  /** Why it stopped following the run, once it has, on the run's own line. */
  get ended(): string | undefined {
    return this.stopped.get("");
  }

  /** The run's step here, given back when it is the same as this one; else the replay ends here, and undefined. */
  take(kind: StepKind, runbook: string, line: number, key: string, item = ""): Step | undefined {
    if (this.endedFor(item)) return undefined;
    const at = this.next.get(item) ?? 0;
    const step = this.lists.get(item)?.[at];
    const why = !step ? "the trace ends here: the run it replays stopped before"
      : step.failed ? `the run it replays stopped here: ${step.failed}`
      : step.kind !== kind || step.runbook !== runbook ? `the run it replays ${did(step)} here, and this one ${does(kind, key)}`
      : step.key !== key ? differs(step, key)
      : undefined;
    if (why) {
      this.end(why, runbook, line, item);
      return undefined;
    }
    this.next.set(item, at + 1);
    this.replayed++;
    return step;
  }

  /** Stops following the run here (a superpose whose worlds change the folder, which the trace cannot give back). */
  end(why: string, runbook: string, line: number, item = ""): void {
    if (this.endedFor(item)) return;
    this.stopped.set(item, why);
    this.onEnd(why, runbook, line, item);
  }
}

/** A top-level run in a session's events: its start and end, and whether another one ran meanwhile. */
interface Run {
  start: number;
  end?: number;
  name: string;
  file?: string;
  overlaps?: boolean;
}

/** The runs of a session (a runbook a run calls leaves no start of its own): in order, each with its start and end. */
function runsIn(events: StoredEvent[]): Run[] {
  const runs: Run[] = [];
  const open: Run[] = [];
  for (const [i, e] of events.entries()) {
    if (e.type !== "runbook") continue;
    if (e.phase === "start") {
      const r: Run = { start: i, name: e.name, ...(e.file && { file: e.file }) };
      if (open.length) {
        r.overlaps = true;
        for (const o of open) o.overlaps = true;
      }
      open.push(r);
      runs.push(r);
    } else {
      const k = open.findLastIndex((r) => r.name === e.name);
      if (k >= 0) open.splice(k, 1)[0]!.end = i;
    }
  }
  return runs;
}

/** The trace keeps the file as the run gave it, relative to where it ran: it matches the end of the path. */
function sameFile(kept: string, file: string): boolean {
  const abs = resolvePath(file);
  return abs === resolvePath(kept) || abs.endsWith(`/${kept}`);
}

function noContent(session: string): string {
  return `the trace of ${session} keeps no content (the config's "sessions": { "content": false }), and a replay compares each question with the one the run asked`;
}

/** Why a step failed, when it did: a question with no answer, a task that failed, a function refused, a solver that failed. */
function failure(e: StoredEvent): string | undefined {
  switch (e.type) {
    case "decide":
      return e.replay?.value === undefined && !e.default ? (e.error ?? "no answer in the format asked") : undefined;
    case "task":
      return e.replay ? undefined : (e.error ?? "the task failed");
    case "tool":
      return e.ok ? undefined : e.summary;
    case "solve":
      return e.error;
  }
  return undefined;
}

/** A step of the run, as the replay says it: asked a model at L12. */
function did(s: Step): string {
  const where = `${s.runbook}:L${s.line}`;
  switch (s.kind) {
    case "decide":
      return `asked a model (${where})`;
    case "task":
      return `gave a model a task (${where})`;
    case "solve":
      return `ran a solver (${where})`;
    case "pulse":
      return `took a pulse (${where})`;
    case "tool":
      return `${effect(s.key.slice(0, s.key.indexOf("\n")))} (${where})`;
  }
}

/** What this run does where the run it replays did something else. */
function does(kind: StepKind, key: string): string {
  switch (kind) {
    case "decide":
      return "asks a model";
    case "task":
      return "gives a model a task";
    case "solve":
      return "runs a solver";
    case "pulse":
      return "takes a pulse";
    case "tool":
      return effect(key.slice(0, key.indexOf("\n"))).replace(/^wrote/, "writes").replace(/^added/, "adds").replace(/^ran/, "runs");
  }
}

function effect(name: string): string {
  return name === "Write" ? "wrote a file" : name === "Append" ? "added to a file" : name === "Check" ? "ran the project's check" : "ran a command";
}

/** The same kind of step, called with something else: what changed, in a sentence. */
function differs(s: Step, key: string): string {
  const [was, ...wasRest] = s.key.split("\n");
  const [now, ...nowRest] = key.split("\n");
  switch (s.kind) {
    case "decide":
    case "task":
      if (was !== now) return `it asks ${now}, and the run it replays asked ${was}`;
      // the question is the same, and what was said before it is not (a ?? value, a question put in or out of the thread)
      if (s.kind === "decide" && wasRest[0] !== nowRest[0] && wasRest.slice(1).join("\n") === nowRest.slice(1).join("\n")) return "the conversation before the question (in …) is not the one the run had: an earlier turn changed, came in or went out";
      return s.kind === "decide" ? "the question is not the one the run asked: a value in it or its text changed" : "the task is not the one the run gave: a value in it or its text changed";
    case "solve":
      return was !== now ? `it runs the solver ${now}, and the run ran ${was}` : "the problem or the seed is not the one the run sent to the solver";
    case "pulse":
      return was !== now ? `it takes a pulse of ${now}, and the run took one of ${was}` : "the pulse asked for is not the one the run took";
    case "tool": {
      if (was === "Check") return "the project's check is not the one the run ran";
      if (was === "Bash") return "the command is not the one the run ran";
      const [pathWas] = wasRest;
      const [pathNow] = nowRest;
      return pathWas !== pathNow ? `it writes ${pathNow}, and the run wrote ${pathWas}` : `it writes ${pathNow} with something else than the run wrote`;
    }
  }
}
