import { readAnswer, type Value } from "./ask.ts";
import type { Token } from "./check.ts";
import type { Program, RunbookError, Stmt, TypeRef } from "./parser.ts";
import type { Spread, Unread } from "./uncertainty.ts";

/**
 * The debugger's side of a run (kli dap): the run calls it before each statement, at each question to a model and
 * when it stops in an error, and waits while it holds the run there. It keeps the breakpoints, each thread's frames
 * (the run's own line, and each item of a parallel foreach), how a step goes on, the answer a person forces, and each
 * thread's statements in order, for going back in time. It speaks no protocol: src/cli/dap.ts speaks DAP over it.
 */

/** A variable as the debugger shows it: its value, its type as the text writes it, and the distribution behind it. */
export interface DebugSlot {
  value: Value;
  type?: TypeRef;
  /** What p(x) reads: each answer's probability (from the logprobs, the orders, the votes), or why there is none. */
  spread?: Spread | Unread;
}

/** What a frame sees at its line: the function's variables and its blocks' (the nearest of each name), the globals, env. */
export interface DebugScope {
  locals: [string, DebugSlot][];
  globals: [string, DebugSlot][];
  env: [string, Value][];
}

/** A call of a runbook's function (or its declarations outside the functions, before main) and where it is. */
export interface DebugFrame {
  runbook: string;
  file: string;
  /** The function; "" for the declarations outside the functions. */
  name: string;
  line: number;
  col: number;
  scope?: () => DebugScope;
}

/** What a model answered to a question (or what the run a replay follows got, or what a person forced). */
export interface DebugAnswer {
  /** The answer as it came, before it was read. */
  raw: string;
  value?: Value;
  model: string;
  ms: number;
  retried: boolean;
  replayed?: boolean;
  forced?: "instead" | "over";
  error?: string;
  /** The answer's probability and each answer's, from the logprobs of its first word; or why they could not be read. */
  p?: number;
  probs?: Record<string, number>;
  unread?: string;
}

/** A question to a model the run is at: the request built for it and, once asked, the answer. */
export interface DebugMarker {
  runbook: string;
  file: string;
  line: number;
  col: number;
  endLine: number;
  endCol: number;
  /** The question as written, with $name where a value is cited. */
  question: string;
  token: Token;
  model: string;
  /** The messages the model gets: the system line, the examples, the values and the question with its format. */
  messages: { role: string; content: string }[];
  /** The answer comes back from the trace of the run a replay follows: no model is asked. */
  replayed?: boolean;
  answer?: DebugAnswer;
}

export type StopReason = "entry" | "breakpoint" | "step" | "pause" | "exception" | "goto";

/** Where the debugger holds the run, and why. */
export interface DebugStop {
  thread: string;
  reason: StopReason;
  /** Said with the reason: where a step back landed, why the run went another way. */
  description?: string;
  /** The thread's frames, the innermost first. */
  frames: DebugFrame[];
  /** The question it is at: before asking (ask), or with the answer (answered). */
  marker?: DebugMarker & { phase: "ask" | "answered" };
  error?: RunbookError;
  /** The statement's place in its thread (from 1): where a step back goes from. */
  n: number;
}

/** Where a step back lands: the n-th statement of a thread. */
export interface DebugTarget {
  thread: string;
  n: number;
  /** Said when it stops there. */
  description?: string;
}

/** How the run goes on after a stop: freely, to the next statement (into calls and questions, over them, out of one). */
type Mode = { kind: "run" } | { kind: "in" | "next" | "out"; thread: string; depth: number };

/** A thread's place, apart from where a thread of an item started: "" is the run's own; "@t:4:5:1:3" an item's. */
const parentOf = (thread: string) => (thread ? thread.slice(0, thread.lastIndexOf("@")) : undefined);

export interface DebuggerOptions {
  /** A file as the breakpoints name it (the same file may be named by two paths: a link, /tmp and /private/tmp). */
  fileKey?: (file: string) => string;
  /** The run is held: show where, and wait for resume(). */
  onStop: (stop: DebugStop) => void;
  /** A thread (an item of a parallel foreach) starts or ends. */
  onThread?: (thread: string, phase: "start" | "end") => void;
  stopOnEntry?: boolean;
  /** Going back in time: the run runs again without stopping until this statement, and stops there. */
  target?: DebugTarget;
}

export class Debugger {
  /** The lines that stop the run, by file. */
  private readonly breakpoints = new Map<string, Set<number>>();
  private readonly stacks = new Map<string, DebugFrame[]>();
  /** Each thread's statements in order, with how deep in calls and where: what going back looks through. */
  private readonly history = new Map<string, { depth: number; file: string; line: number }[]>();
  private mode: Mode = { kind: "run" };
  private pausing = false;
  /** The stop the run is held at, and how it is let go (or stopped, when the person ends it). */
  private held?: { stop: DebugStop; release: Promise<void>; resolve: () => void; reject: (e: Error) => void };
  private forced?: string;
  /** The errors it stopped on: one that goes up through the calls stops only where it happened. */
  private readonly shown = new WeakSet<Error>();
  private aborted = false;
  private target?: DebugTarget;

  constructor(private readonly o: DebuggerOptions) {
    this.target = o.target;
    if (o.stopOnEntry && !o.target) this.mode = { kind: "in", thread: "", depth: Infinity };
  }

  // ------------------------------------------------------------ what the person sets

  /** The lines of a file that stop the run, replacing the ones it had. */
  setBreakpoints(file: string, lines: number[]): void {
    if (lines.length) this.breakpoints.set(file, new Set(lines));
    else this.breakpoints.delete(file);
  }

  get breakpointLines(): Map<string, Set<number>> {
    return this.breakpoints;
  }

  /** Where the run is held, when it is. */
  get stopped(): DebugStop | undefined {
    return this.held?.stop;
  }

  /** The threads the run has now: its own, and the items of a parallel foreach that have not ended. */
  get threads(): string[] {
    return [...this.stacks.keys()];
  }

  framesOf(thread: string): DebugFrame[] {
    return [...(this.stacks.get(thread) ?? [])].reverse();
  }

  /** Lets the held run go on: freely, or to the next statement (into a call or a question, over them, out of one). */
  resume(how: "continue" | "in" | "next" | "out"): void {
    const h = this.held;
    if (!h) return;
    const { stop } = h;
    // a question is one deeper than the statement it is in: next from its request stops at its answer
    const depth = stop.frames.length + (stop.marker ? 1 : 0);
    this.mode = how === "continue" ? { kind: "run" } : { kind: how, thread: stop.thread, depth };
    this.held = undefined;
    h.resolve();
  }

  /** Holds the run at the next statement or question any thread reaches. */
  pause(): void {
    if (!this.held) this.pausing = true;
  }

  /**
   * The answer of the question the run is held at, as if the model had said it (read as its answer is read): asked,
   * no model is asked; answered, it takes the answer's place. Undefined when it is taken, else why not.
   */
  force(text: string): string | undefined {
    const m = this.held?.stop.marker;
    if (!m) return "the run is not at a question: step into one (F11) to force its answer";
    if (readAnswer(m.token, text) === undefined) return `not an answer to this question: ${formatHint(m.token)}`;
    this.forced = text;
    return undefined;
  }

  /** Going back in time: the run follows its trace to the target, and does not stop (or show) until it gets there. */
  get travelling(): boolean {
    return !!this.target;
  }

  /** The answer forced at the question the run is held at, until it goes on. */
  get forcedAnswer(): string | undefined {
    return this.forced;
  }

  /** The person ended the debugging: the held run, and any that comes to a stop, fails with the stop. */
  abort(): void {
    this.aborted = true;
    const h = this.held;
    this.held = undefined;
    h?.reject(abortError());
  }

  /**
   * Where a step back from the stop lands: the statement before (one that is not deeper in calls), or, going back to
   * the last breakpoint, the last statement before that is on one (else the first). From a question, the start of its
   * statement. Undefined when there is nothing before.
   */
  back(how: "step" | "continue"): DebugTarget | undefined {
    const stop = this.held?.stop;
    if (!stop) return undefined;
    const { thread, n } = stop;
    if (stop.marker) return { thread, n, description: `back to the start of line ${stop.marker.line}` };
    const hist = this.history.get(thread) ?? [];
    const depth = hist[n - 1]?.depth ?? 0;
    for (let m = n - 1; m >= 1; m--) {
      const h = hist[m - 1]!;
      if (how === "step" ? h.depth <= depth : this.breaks(h.file, h.line)) return { thread, n: m, description: `back to line ${h.line}` };
    }
    return how === "continue" && n > 1 ? { thread, n: 1, description: `back to the start, line ${hist[0]?.line ?? "?"}` } : undefined;
  }

  // ------------------------------------------------------------ what the run calls

  /** The frames of a thread, made on its first statement from those of the thread it started in. */
  private stackOf(thread: string): DebugFrame[] {
    let s = this.stacks.get(thread);
    if (!s) {
      const parent = parentOf(thread);
      const from = parent !== undefined ? (this.stacks.get(parent) ?? []) : [];
      // an item runs in the function the loop is in: the same frames, and its own copy of the innermost one
      s = from.length ? [...from.slice(0, -1), { ...from.at(-1)! }] : [];
      this.stacks.set(thread, s);
      if (thread) this.o.onThread?.(thread, "start");
    }
    return s;
  }

  /** A function (or the declarations outside the functions) starts in a thread. */
  enter(thread: string, frame: DebugFrame): void {
    this.stackOf(thread).push(frame);
  }

  /** It ended. */
  leave(thread: string): void {
    this.stacks.get(thread)?.pop();
  }

  /** An item of a parallel foreach ended. */
  ended(thread: string): void {
    if (!thread || !this.stacks.has(thread)) return;
    this.stacks.delete(thread);
    this.o.onThread?.(thread, "end");
  }

  /** Before a statement: where it is, what it sees; the run waits here when the debugger stops it. */
  async statement(thread: string, line: number, col: number, scope: () => DebugScope): Promise<void> {
    while (this.held || this.aborted) await this.gate();
    const stack = this.stackOf(thread);
    const top = stack.at(-1);
    if (top) Object.assign(top, { line, col, scope });
    const hist = this.history.get(thread) ?? [];
    this.history.set(thread, hist);
    hist.push({ depth: stack.length, file: top?.file ?? "", line });
    const n = hist.length;
    if (this.target) {
      if (thread !== this.target.thread || n !== this.target.n) return;
      const { description } = this.target;
      this.target = undefined;
      return this.stop({ thread, reason: "goto", ...(description && { description }), n });
    }
    const reason = this.pausing ? "pause" : this.stepped(thread, stack.length) ? (this.mode.kind === "in" && this.mode.depth === Infinity ? "entry" : "step") : top && this.breaks(top.file, line) ? "breakpoint" : undefined;
    if (reason) return this.stop({ thread, reason, n });
  }

  /**
   * At a question to a model: before it is asked (ask), and with its answer (answered). Stepping into it stops at
   * both; the answer a person forces there comes back, as the model's (or in its place).
   */
  async marker(thread: string, m: DebugMarker, phase: "ask" | "answered"): Promise<string | undefined> {
    while (this.held || this.aborted) await this.gate();
    if (this.target) return undefined;
    const depth = this.stackOf(thread).length + 1;
    if (!this.pausing && !this.stepped(thread, depth)) return undefined;
    // a step over a statement goes over its questions; from a question's request, next goes to its answer
    if (phase === "ask" && this.mode.kind !== "in" && !this.pausing && this.mode.kind === "next" && depth > this.mode.depth) return undefined;
    this.forced = undefined;
    await this.stop({ thread, reason: this.pausing ? "pause" : "step", marker: { ...m, phase }, n: this.history.get(thread)?.length ?? 0 });
    const forced = this.forced;
    this.forced = undefined;
    return forced;
  }

  /**
   * A step the trace did not give back is about to run for real (a model asked, a task, a file written, a command):
   * going back in time, the run had gone another way here (a file it read changed, the text changed). It stops before
   * doing it.
   */
  async real(thread: string, line: number, what: string): Promise<void> {
    while (this.held || this.aborted) await this.gate();
    if (!this.target) return;
    this.target = undefined;
    await this.stop({ thread, reason: "step", description: `going back stopped at line ${line}: the run went another way here, and ${what} would run for real`, n: this.history.get(thread)?.length ?? 0 });
  }

  /** The run stops in an error: held where it happened (the innermost statement), once. */
  async failed(thread: string, error: RunbookError): Promise<void> {
    if (this.shown.has(error) || this.aborted) return;
    this.shown.add(error);
    while (this.held || this.aborted) await this.gate();
    if (this.target) return;
    await this.stop({ thread, reason: "exception", error, n: this.history.get(thread)?.length ?? 0 });
  }

  /** The same error, said again in another runbook's file as it goes up: it stopped once. */
  same(from: Error, to: Error): void {
    if (this.shown.has(from)) this.shown.add(to);
  }

  private breaks(file: string, line: number): boolean {
    return !!this.breakpoints.get(this.o.fileKey ? this.o.fileKey(file) : file)?.has(line);
  }

  /** Whether the step the person asked for ends here: in its thread, as deep as it allows. */
  private stepped(thread: string, depth: number): boolean {
    const m = this.mode;
    if (m.kind === "run" || m.thread !== thread) return false;
    return m.kind === "in" || (m.kind === "next" ? depth <= m.depth : depth < m.depth);
  }

  /**
   * Another thread is held: this one waits with it (the protocol stops every thread at once). Called in a loop that
   * checks again with no await between the check and the stop: two items that reach a statement together would each
   * see no stop, and each stop, one over the other.
   */
  private async gate(): Promise<void> {
    while (this.held) await this.held.release;
    if (this.aborted) throw abortError();
  }

  private stop(s: Omit<DebugStop, "frames">): Promise<void> {
    if (this.aborted) return Promise.reject(abortError());
    this.mode = { kind: "run" };
    this.pausing = false;
    let resolve!: () => void;
    let reject!: (e: Error) => void;
    const release = new Promise<void>((y, n) => {
      resolve = y;
      reject = n;
    });
    // the waiting threads see the end of the debugging as their own stop
    release.catch(() => {});
    const stop: DebugStop = { ...s, frames: this.framesOf(s.thread) };
    this.held = { stop, release, resolve, reject };
    this.o.onStop(stop);
    return release;
  }
}

/** The lines where a statement starts, where the run can stop: a breakpoint elsewhere moves to the next of them. */
export function statementLines(p: Program): number[] {
  const lines = new Set<number>();
  const walk = (s: Stmt | undefined): void => {
    if (!s) return;
    if (s.kind !== "block") lines.add(s.span.line);
    switch (s.kind) {
      case "block":
        s.body.forEach(walk);
        break;
      case "if":
        walk(s.then);
        walk(s.else);
        break;
      case "while":
      case "do":
      case "foreach":
        walk(s.body);
        break;
      case "for":
        walk(s.init);
        walk(s.step);
        walk(s.body);
        break;
      case "switch":
      case "superpose":
        for (const c of s.cases) c.body.forEach(walk);
        break;
    }
  };
  p.globals.forEach(walk);
  for (const f of p.functions) walk(f.body);
  return [...lines].sort((a, b) => a - b);
}

function abortError(): Error {
  return Object.assign(new Error("the debugging ended"), { name: "AbortError" });
}

/** What an answer to a question looks like, for a person forcing one. */
function formatHint(t: Token): string {
  switch (t.kind) {
    case "bool":
      return "yes or no";
    case "option":
      return `one of ${t.labels.join(", ")}`;
    case "choice":
      return `one of the options, as written: ${(t.options ?? []).slice(0, 6).join(" · ")}${(t.options?.length ?? 0) > 6 ? " · …" : ""}`;
    case "int":
    case "num":
      return t.min !== undefined ? `a number from ${t.min} to ${t.max}` : "a number";
    case "json":
      return "JSON of the shape asked";
    default:
      return "a text";
  }
}
