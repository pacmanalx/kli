import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { chosenTriage, KLI_DIR } from "../config.ts";
import { claimCopies, Copy, removeLeftovers, repoOf, runIn, Snapshots, type Changes, type Repo } from "../copies.ts";
import { patchDiff } from "../diff.ts";
import { Fence } from "../fence.ts";
import { cascade, coverRunbookMessage, explainFailure, fallbackOf, rescueTrace, type Failure } from "../fallback.ts";
import { EntropyError, nistPulse, physicalPulse, physicalSeed, pulseSeed, qualityLine, shownTime, SYSTEM, timeless, ZONED_FORMAT, zonedTime, type Pulse } from "../entropy.ts";
import { cutMiddle } from "../jobs.ts";
import { projectHere, type ProjectCommands } from "../project.ts";
import type { Router } from "../router.ts";
import { Session, type ToolEvent } from "../session.ts";
import { stackOutputs } from "../stack.ts";
import { StackRunner } from "../stack-run.ts";
import type { ReplayEffect, RescueMode, StoredEvent, TaggedTrace, TraceEvent } from "../trace.ts";
import { Slots, slotsOf } from "../slots.ts";
import { shellQuote } from "../tunnels.ts";
import { Workspace, type PermissionMode, type ToolResult } from "../tools.ts";
import type { Config, EntropyConfig, SolverConfig, StackConfig } from "../types.ts";
import { again, askMessages, asText, decide, exampleQuestion, formatOf, readAnswer, readReasoned, skillBlock, spoken, unspread, VALUE_MAX, type AskRequest, type Decision, type Turn, type Value } from "./ask.ts";
import { below, Chance, newSeed, numbers, SEED_FORMAT, seedOf, shuffled } from "./chance.ts";
import { checkRunbook, combinationLabel, combinations, STACK, stackInThread, type Checked, type CheckOptions, type DesignInfo, type Token } from "./check.ts";
import { combos, cover, latin, levelKey, product, PRODUCT_MAX, productSize, runs, stratified, Validity, type Constraint } from "./design.ts";
import { shapeLabel } from "./shape.ts";
import { chiSquare, entropy, keyOf, minEntropy, rounded, shares, type Spread, type Unread } from "./uncertainty.ts";
import { analyse, report, type Row } from "./analysis.ts";
import { findSkill, skillFolders } from "./skills.ts";
import { readSolution, runSolver, solverFailed, solverFence, SOMETIMES, type SolveInput, type SolverRun } from "./solve.ts";
import { decideKey, historyOf, Replay, TAPE, type Tape } from "./replay.ts";
import type { DebugAnswer, Debugger, DebugMarker, DebugScope, DebugSlot } from "./debug.ts";
import { isRunbookFile, parseRunbook, RunbookError, runbookName, type Ask, type Design, type Expr, type Func, type Param, type QuestionPart, type Span, type Stmt, type StructDecl, type Task, type TypeRef } from "./parser.ts";

/**
 * Runs a checked runbook. Kli is the interpreter: it walks the tree, keeps the variables, counts and loops; a model is
 * asked only at the markers. Each marker is an inference of its own, with no conversation hidden between them: what
 * goes from one to the next is in the variables, or in a thread the text declares (`in t`). Every decision and every read, write and command goes to the trace,
 * tagged with the runbook and the line.
 */

export interface RunbookOptions {
  router: Router;
  trace: TaggedTrace;
  workspace: Workspace;
  config: Config;
  /** env.model before main sets it: the model named with -m, else the config's. */
  model?: string;
  /** kli run --seed: the master seed to run with (64 hex digits), to draw again what a run drew; env.seed keeps it. */
  seed?: string;
  /** The pulse the given seed came from (kli run --prereg): the trace keeps it with the run's start. */
  pulse?: Pulse;
  /** kli run --prereg: the pre-registration the run follows, its file and its SHA-256, for the trace. */
  prereg?: { file: string; sha256: string };
  signal?: AbortSignal;
  onEvent?: (e: RunbookEvent) => void;
  /** How a runbook that run() reads is checked: its skills, stacks and models (as kli run checks the first one). */
  check?: { resolve?: (ref: string) => string; options?: CheckOptions };
  /**
   * kli run --replay: the run to follow, from its trace. Its steps come back without asking a model or doing them again
   * (a question, a task, a function that changes the folder, a solver, a pulse), from its seed, up to the first step
   * that is not its; from there on the run runs. What only reads runs again.
   */
  replay?: Tape;
  /**
   * kli dap: the debugger the run stops for (a breakpoint, a step, a question's request and answer, an error). Its
   * yes-or-no and from-list questions ask for the logprobs, for the P it shows.
   */
  debug?: Debugger;
}

/** What a surface shows while a runbook runs. */
export type RunbookEvent = (
  | {
      type: "decide";
      line: number;
      question: string;
      token: Token;
      model: string;
      fallbackOf?: string;
      value?: Value;
      ms: number;
      retried: boolean;
      thought?: boolean;
      think?: "cot" | "own";
      default?: boolean;
      /** The probability of the answer, read from the logprobs (the runbook reads it with p()). */
      p?: number;
      /** One of sample()'s answers: which, of how many. */
      sample?: [number, number];
      /** Asked in several orders: which order, of how many. */
      order?: [number, number];
      /** One of a vote's models: which, of how many. */
      vote?: [number, number];
      /** Asked in a thread (`in t`): its name, and how many turns went before the question. */
      thread?: { name: string; turns: number };
      /** The answer came back from the run a replay follows: no model was asked. */
      replayed?: boolean;
      /** A person forced the answer in the debugger (kli dap): in the place of asking, or over the model's answer. */
      forced?: "instead" | "over";
      error?: string;
    }
  /** A question asked in several orders, after them: each order's answer, the one kept and its share; a tie was drawn. */
  | { type: "orders"; line: number; question: string; orders: number; answers: (string | null)[]; value?: string; share: number; tie?: boolean; default?: boolean }
  /** A vote, after each model answered: what each said, the answer more than half gave (none: no majority) and its share. */
  | { type: "vote"; line: number; question: string; models: string[]; answers: (string | null)[]; value?: string; share: number; default?: boolean }
  /** A world of a superpose starts and ends: its case, and what it changed (variables, files), or why it failed. */
  | { type: "world"; phase: "start" | "end"; line: number; label: string; ms?: number; vars?: string[]; changed?: string[]; error?: string }
  /** A superpose collapsed into one of its worlds: by collapse's question, or the only one that ended; the files it brought. */
  | { type: "collapse"; line: number; chosen: string; alone?: boolean; applied?: string[] }
  /** A task starts (before its tools show) and ends. */
  | { type: "task"; phase: "start" | "end"; line: number; text: string; model: string; fallbackOf?: string; ms?: number; steps?: number; changed?: string[]; replayed?: boolean; error?: string }
  /** A Kli function (read, write, bash…), or a tool a task used (inTask); replayed: given back by a replay, not done again. */
  | { type: "tool"; line: number; label: string; ok: boolean; summary: string; inTask?: boolean; replayed?: boolean }
  /** A replay stopped following the run it replays here: how many steps it gave back, and why; from here on it runs. */
  | { type: "replay"; line: number; replayed: number; why: string }
  | { type: "print"; line: number; text: string }
  /** A loop's round: foreach x in a list of total (index from 1), and the item. */
  | { type: "loop"; line: number; name: string; index: number; total: number; item: string }
  /**
   * A parallel foreach starts, an item of it ends (how many ended, how many run now) and it ends: how long, and the
   * most requests to models that went at once (the slots of their servers say how many can).
   */
  | { type: "parallel"; phase: "start" | "item" | "end"; line: number; name: string; total: number; done: number; running: number; most?: number; ms?: number; error?: string }
  /** A design made its cases: how, how many (and of how many combinations), the repeats and the runs. */
  | { type: "design"; line: number; name: string; how: string; factors: string[]; cases: number; product: number; repeat: number; runs: number }
  | { type: "analysis"; line: number; result: string; design?: string; kind: "rate" | "mean"; runs: number; value: number; lo?: number; hi?: number; tests: [string, number][]; apart: number; examined: number }
  /** Another runbook (included, or by run()) starts or ends. */
  | { type: "call"; phase: "start" | "end"; line: number; name: string; ms?: number; error?: string }
) & {
  /** The runbook it happens in, when it is not the first one (an included runbook, or one run() runs). */
  runbook?: string;
  /** The item of a parallel foreach it happens in: which (from 1), of how many. */
  inItem?: [number, number];
};

/** What one line of a runbook cost and answered over a run: what shows which decision is dear, unsteady or never changes. */
export interface LineMeasure {
  runbook: string;
  line: number;
  /** The token's type, "task", or "runbook" for a call to another one. */
  kind: string;
  /** The marker's text, cut. */
  what: string;
  runs: number;
  ms: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  /** Each answer and how many times it came (a word, a number; a text or JSON by its kind). */
  answers: Record<string, number>;
  retried: number;
  /** How many times the ?? value was used. */
  defaults: number;
  /** A call to another runbook: the inferences it made, in all its runs (it has no answers of its own). */
  inferences?: number;
}

export interface RunbookResult {
  ok: boolean;
  value?: Value;
  error?: RunbookError;
  interrupted?: boolean;
  ms: number;
  /** The master seed of this run (64 hex digits): every draw came from it; kept in the trace, for a replay. */
  seed: string;
  /** How many draws the run made (random, pick, shuffle, a from list's order). */
  draws: number;
  /** How many answers came from a request that went with a seed from the run's (a temperature above 0, a provider that takes one). */
  seeded: number;
  inferences: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  /** How many questions and tasks the config's fallback answered in the place of the model asked. */
  fallbacks: number;
  /** Each line that asked a model, ran a task or called a runbook, in the order they first ran. */
  lines: LineMeasure[];
  /**
   * A replay: the session of the run it followed, how many steps it gave back from its trace, and where it stopped
   * following it and why (none: it followed it to the end).
   */
  replayed?: { session: string; steps: number; ended?: { runbook?: string; line: number; why: string } };
}

/** What the config's fallback did with a run that stopped on an error. */
export interface RunbookRescue {
  /** It finished the work as a task (`cover`), or explained what failed and where (`explain`). */
  mode: RescueMode;
  /** Who answered. */
  model: string;
  /** Its last message: what it did and what is left, or the explanation. */
  text: string;
  ms: number;
  steps: number;
  /** The files it changed (Write and Edit that went through). */
  changed: string[];
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

/** How many of the run's last steps the fallback reads when a run stops (the earlier ones are counted, not listed). */
const DONE_KEPT = 200;

/**
 * The runbooks there are to run by name: `runbooks/` in the folder, then `~/.kli/runbooks/` (one in the folder
 * hides one of the same name at home). What /runbook lists and runbooks() gives.
 */
export function listRunbooks(root: string, home = join(KLI_DIR, "runbooks")): { name: string; path: string }[] {
  const out = new Map<string, string>();
  for (const dir of [home, join(root, "runbooks")]) {
    if (!existsSync(dir)) continue;
    // ola.rb and ola.runbook are both ola: in the same folder, the .runbook (it sorts after)
    for (const f of readdirSync(dir).sort()) if (isRunbookFile(f)) out.set(runbookName(f), join(dir, f));
  }
  return [...out].map(([name, path]) => ({ name, path })).sort((a, b) => a.name.localeCompare(b.name));
}

type Completion = undefined | { kind: "break" } | { kind: "continue" } | { kind: "return"; value: Value };

/** What a question is asked with, besides its marker: a joint measurement's combinations, a collapse's worlds, a sample's place. */
interface AskWith {
  temperature?: number;
  sample?: [number, number];
  joint?: { names: string[]; items: Value[][]; labels: string[] };
  judge?: { labels: string[]; vars: [string, string][] };
}

/** A question as it is asked, once or in several orders: the same text, values, model and settings each time. */
interface Asking {
  e: Ask;
  line: number;
  question: string;
  vars: [string, string][];
  examples: [string, string][];
  model: string;
  skills?: string;
  temperature: number;
  /** It asks for the logprobs, to read the distribution behind the answer. */
  spreads: boolean;
  sample?: [number, number];
  /** `in t`: the conversation, with the turns that go before the question. */
  thread?: { name: string; turns: Turn[] };
  /** One of a vote's models: which, of how many, and the models voting (none of them answers as another's fallback). */
  vote?: { at: [number, number]; voters: string[] };
}

/** Why a joint measurement's answer has no distribution in its first word. */
const JOINT_UNSPREAD = "it is a joint measurement: its options all begin alike, so the first word says nothing; asked in several orders (orders 4), p() is the share of the orders";

/** How many items of a parallel foreach start at once, at most; the slots of the servers they ask say how many go on. */
const PARALLEL_MAX = 64;

/**
 * What a run of a runbook's code has of its own, apart from the variables: the line it is on, the last answer and its
 * distribution, env, the folder and the mode, the world of a superpose it is in, how deep its calls go. The run has one,
 * and each item of a parallel foreach one of its own, from what was there when the item started.
 */
interface Local {
  line: number;
  answered?: { from: Ask; spread: Spread | Unread; answers?: (Value | undefined)[] };
  env: Env;
  ws: Workspace;
  given: PermissionMode;
  world?: World;
  depth: number;
}

/**
 * An item of a parallel foreach: its place in the run ("@<runbook>:<line>:<column>:<k>:<j>", the k-th run of the loop,
 * the j-th item, after the place of the one it is in), which steps of a replay are its own and which draws; what it
 * adds to the variables from outside, applied in the list's order when the loop ends; its stop.
 */
class Item {
  readonly locals = new Map<RunbookRunner, Local>();
  readonly added: { runner: RunbookRunner; where: Frame; name: string; op: "+" | "-" | "*" | "/"; value: Value; at: Span }[] = [];
  constructor(
    readonly parent: Item | undefined,
    readonly scope: string,
    readonly signal: AbortSignal,
    readonly index: number,
    readonly total: number,
  ) {}
}

/** The item of a parallel foreach the code runs in, through every await; none outside one. */
const current = new AsyncLocalStorage<Item>();

/** The inferences a call to another runbook made (and the call it is in): items of a parallel foreach call at once. */
interface Tally {
  n: number;
  parent?: Tally;
}
const tallies = new AsyncLocalStorage<Tally>();

interface Slot {
  value: Value;
  type?: TypeRef;
  /** The distribution behind the value, when a question gave it (p(x) reads it), or why it could not be read. */
  spread?: Spread | Unread;
}

class Frame {
  private readonly vars = new Map<string, Slot>();
  /** The item of a parallel foreach it was made in: a variable of another one's frame is from outside the item. */
  readonly item = current.getStore();
  constructor(readonly parent?: Frame) {}
  find(name: string): Slot | undefined {
    return this.vars.get(name) ?? this.parent?.find(name);
  }
  /** The frame that has the variable, seen from here. */
  where(name: string): Frame | undefined {
    return this.vars.has(name) ? this : this.parent?.where(name);
  }
  define(name: string, slot: Slot): void {
    this.vars.set(name, slot);
  }
  /** Every variable seen from here, the nearest of each name: what a superpose's worlds start from and leave. */
  all(): [string, Slot][] {
    const out = new Map<string, Slot>();
    for (let f: Frame | undefined = this; f; f = f.parent) for (const [n, slot] of f.vars) if (!out.has(n)) out.set(n, slot);
    return [...out];
  }
  /** The variables from here up to `stop` (not its), the nearest of each name: a function's, without the globals. */
  until(stop: Frame): [string, Slot][] {
    const out = new Map<string, Slot>();
    for (let f: Frame | undefined = this; f && f !== stop; f = f.parent) for (const [n, slot] of f.vars) if (!out.has(n)) out.set(n, slot);
    return [...out];
  }
}

/** A world of a superpose: its case, how it ended, and what it left (variables, env, the files in its copy). */
interface World {
  label: string;
  ok: boolean;
  error?: string;
  ms: number;
  values: Value[];
  spreads: (Spread | Unread | undefined)[];
  env: Env;
  /** The variables it changed, with their values then. */
  vars: [string, Value][];
  /** What its tasks said and what it printed, in order, for the question that chooses. */
  said: string[];
  copy?: Copy;
  changes?: Changes;
}

/** How much of a world the question that chooses reads: a task's last message, a variable, the diff. */
const WORLD_SAID = 4000;
const WORLD_DIFF = 20_000;

/** A world as the question after collapse reads it, in its <var> block: what its tasks said and printed, the variables and the files it changed. */
function worldReport(w: World): string {
  const parts = [...w.said];
  if (w.vars.length) parts.push(`The variables it changed:\n${w.vars.map(([n, v]) => `${n} = ${cutMiddle(typeof v === "string" ? JSON.stringify(v) : asText(v), WORLD_SAID)}`).join("\n")}`);
  const c = w.changes;
  if (c?.files.length) parts.push(`The files it changed:\n${c.files.map((f) => `${f.path} (${f.binary ? "binary" : `+${f.added} −${f.removed}`})`).join("\n")}\n${cutMiddle(c.patch, WORLD_DIFF)}`);
  return parts.join("\n\n") || "It changed nothing.";
}

/** How much a mode lets through: env.mode only ever takes the stricter one (a runbook never loosens). */
const LOOSENESS: Record<PermissionMode, number> = { plan: 0, default: 1, acceptEdits: 2 };
const MODES = new Set(Object.keys(LOOSENESS));
/** How deep user functions may call each other before it is surely a loop. */
const MAX_DEPTH = 500;
/** The tools that change files: what a task changed, for the trace. */
const WRITES = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

/** A physical source of entropy the config names in "entropy": pulse("lab"). "nist" and "system" are built in. */
export function entropySource(config: Config, name: string): EntropyConfig {
  const source = config.entropy?.[name];
  if (source) return source;
  const names = Object.keys(config.entropy ?? {});
  throw new RunbookError(
    names.length
      ? `pulse() takes a source of entropy: "nist" (NIST's beacon), "system" (this machine's generator) or one of the config's "entropy" (${names.join(", ")}), not "${name}"`
      : `pulse() takes a source of entropy: "nist" (NIST's beacon), "system" (this machine's generator), or a physical one the config names in "entropy", as "${name}": { "url": "http://…:8787" }`,
  );
}

/** A solver the config names in "solvers": solve("horario", problema). The runbook never writes its command. */
export function solverOf(config: Config, name: string): SolverConfig {
  const solver = config.solvers?.[name];
  if (solver) return solver;
  const names = Object.keys(config.solvers ?? {});
  throw new RunbookError(
    names.length
      ? `solve() takes a solver the config names in "solvers" (${names.join(", ")}), not "${name}"`
      : `solve() takes a solver the config names in "solvers", as "${name}": { "command": "python3 ~/solvers/${name}.py" }`,
  );
}

/**
 * A stack a marker can take: one the config has, with one answer (a join, a judge or a single last node). A stack
 * that gives several answers to compare needs a person to choose, and a marker has no one.
 */
export function markerStack(config: Config, name: string): StackConfig {
  const stack = config.stacks?.[name];
  if (!stack) {
    const names = Object.keys(config.stacks ?? {});
    throw new RunbookError(`the config has no stack ${name}${names.length ? ` (it has ${names.join(", ")})` : ""}`);
  }
  const outputs = stackOutputs(stack);
  if (outputs.length !== 1) throw new RunbookError(`stack ${name} gives ${outputs.length} answers to compare (${outputs.join(", ")}): a marker takes a stack with one answer, a join or a judge at the end`);
  return stack;
}

/** The values main gets from the command line (`name=value`), by the type of each parameter. */
export function mainArguments(main: Func, raw: Record<string, string>): Map<string, Value> {
  const out = new Map<string, Value>();
  for (const name of Object.keys(raw))
    if (!main.params.some((p) => p.name === name))
      throw new RunbookError(`main() has no argument ${name}${main.params.length ? `: it takes ${main.params.map((p) => p.name).join(", ")}` : ": it takes none"}`);
  for (const p of main.params) {
    const v = raw[p.name];
    if (v === undefined) {
      if (!p.default) throw new RunbookError(`main() needs ${p.name}: kli run <file> ${p.name}=…`, p.span);
      continue;
    }
    out.set(p.name, fromCommandLine(p, v));
  }
  return out;
}

/**
 * main's arguments as --dry knows them, before anything runs: the command line's, or the default when it only
 * computes. One that is missing or does not read is left out (the run says why).
 */
export function dryArguments(main: Func | undefined, raw: Record<string, string>): Map<string, Value> {
  const out = new Map<string, Value>();
  const unknown = (name: string, at: Span): never => {
    throw new RunbookError(`${name} has its value only as it runs`, at);
  };
  for (const p of main?.params ?? []) {
    try {
      if (raw[p.name] !== undefined) out.set(p.name, fromCommandLine(p, raw[p.name]!));
      else if (p.default) out.set(p.name, pureValue(p.default, unknown));
    } catch {}
  }
  return out;
}

function fromCommandLine(p: Param, v: string): Value {
  const fail = (what: string): never => {
    throw new RunbookError(`${p.name}=${v}: ${p.name} is ${what}`, p.span);
  };
  switch (p.type.name) {
    case "int":
      return /^-?\d+$/.test(v) ? Number(v) : fail("a whole number");
    case "num":
      return v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : fail("a number");
    case "bool":
      return ["yes", "true"].includes(v) ? true : ["no", "false"].includes(v) ? false : fail("yes or no");
    case "list":
      if (v.trim().startsWith("[")) {
        try {
          const list = JSON.parse(v);
          if (Array.isArray(list)) return list as Value[];
        } catch {}
        return fail("a list: a,b,c or a JSON list");
      }
      return v.split(",").map((s) => s.trim()).filter(Boolean);
    default:
      return v;
  }
}

/** A question's answer as the debugger shows it: as it came, what was read, who answered, and the P behind it. */
function answerOf(d: Decision): DebugAnswer {
  const s = d.spread;
  return {
    raw: d.raw,
    ...(d.value !== undefined && { value: d.value }),
    model: d.model,
    ms: d.ms,
    retried: d.retried,
    ...(d.replayed && { replayed: true }),
    ...(d.forced && { forced: d.forced }),
    ...(d.error && { error: d.error }),
    ...(s && "probs" in s ? { probs: s.probs, ...(d.value !== undefined && { p: s.probs[keyOf(d.value)] ?? 0 }) } : s && { unread: s.why }),
  };
}

/** A value inside a text: a list's items separated by commas. */
function show(v: Value): string {
  return Array.isArray(v) ? v.map(show).join(", ") : asText(v);
}

function kindOf(v: Value): string {
  if (v === null) return "nothing";
  if (Array.isArray(v)) return "a list";
  if (typeof v === "object") return "a record";
  if (typeof v === "boolean") return "bool";
  if (typeof v === "number") return Number.isInteger(v) ? "int" : "num";
  return "text";
}

type Env = { model?: string; decide?: string; fallback?: string[]; temperature?: number };

export class RunbookRunner {
  readonly name: string;
  /** The folder the person gave: env.root can only go inside it. */
  private home: string;
  /** What the run's code has of its own outside a parallel foreach: its items have theirs (Local). */
  private readonly root: Local;
  /** The slots of the servers the run asks, shared with the runbooks it calls. */
  private slots = new Slots();
  /** The run's master seed and its draws, shared with the runbooks it calls. */
  private chance = new Chance();
  /** The run a replay follows, shared with the runbooks it calls. */
  private replay?: Replay;
  /** The included runbooks and the ones run() read, each a runner of its own, made on first use. */
  private readonly children = new Map<string, RunbookRunner>();
  /** The cases of each design made in this run (the list itself), with what analyze shows of it: its levels in order. */
  private readonly designed = new WeakMap<object, { name: string; how: string; cases: number; repeat: number; factors: { name: string; levels: string[] }[] }>();
  /** The globals, run once, before the first call: a promise, as two items of a parallel foreach may call at once. */
  private preparing?: Promise<void>;
  /** The measures of each line, shared with the runbooks it calls. */
  private measures = new Map<string, LineMeasure>();
  /** The whole runbook's variables: made outside any item, they are from outside every one. */
  private globals = current.exit(() => new Frame());
  private readonly functions = new Map<string, Func>();
  /** The models seen reasoning by themselves in this run (thinking tokens, or an empty answer that spent the cut): their short answers get room from the start, and `think` gives them only that. */
  private reasoners = new Set<string>();
  /** How many superposes this run has split: each one's copies have a folder of their own. */
  private superposed = 0;
  private ticks = { n: 0 };
  private totals = { inferences: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, fallbacks: 0 };
  /** What the run did, one line each, as the fallback reads it when the run stops: the last DONE_KEPT. */
  private done: string[] = [];
  private dropped = 0;
  /** The arguments as given (name=value), for the fallback. */
  private raw: Record<string, string> = {};

  constructor(
    private readonly checked: Checked,
    private readonly o: RunbookOptions,
  ) {
    if (checked.errors.length) throw checked.errors[0]!;
    // what the run does goes to the surface and, one line each, to what the fallback reads if it stops; in an item of
    // a parallel foreach, with which
    const shown = o.onEvent;
    this.o = {
      ...o,
      onEvent: (e) => {
        const item = current.getStore();
        const it = item && !e.inItem ? { ...e, inItem: [item.index, item.total] as [number, number] } : e;
        this.log(it);
        shown?.(it);
      },
    };
    this.name = runbookName(checked.program.file);
    this.root = { line: 0, env: {}, ws: o.workspace, given: o.workspace.mode, depth: 0 };
    this.home = o.workspace.root;
    for (const f of checked.program.functions) this.functions.set(f.name, f);
  }

  /** A runbook this one includes or runs: a runner of its own, with this run's seed, totals and measures. */
  private child(checked: Checked): RunbookRunner {
    const c: RunbookRunner = new RunbookRunner(checked, { ...this.o, onEvent: this.o.onEvent && ((e) => this.o.onEvent!({ ...e, runbook: e.runbook ?? c.name })) });
    c.home = this.home;
    c.chance = this.chance;
    c.replay = this.replay;
    c.totals = this.totals;
    c.measures = this.measures;
    c.reasoners = this.reasoners;
    c.ticks = this.ticks;
    c.slots = this.slots;
    return c;
  }

  /** What the code running now has of its own: the run's, or an item's, made from what its parent had when it started. */
  private local(): Local {
    return this.localIn(current.getStore());
  }
  private localIn(item: Item | undefined): Local {
    if (!item) return this.root;
    let l = item.locals.get(this);
    if (!l) {
      const from = this.localIn(item.parent);
      l = { ...from, env: { ...from.env }, answered: undefined };
      item.locals.set(this, l);
    }
    return l;
  }
  private get line(): number {
    return this.local().line;
  }
  private set line(n: number) {
    this.local().line = n;
  }
  private get answered(): Local["answered"] {
    return this.local().answered;
  }
  private set answered(a: Local["answered"]) {
    this.local().answered = a;
  }
  private get env(): Env {
    return this.local().env;
  }
  private set env(e: Env) {
    this.local().env = e;
  }
  private get ws(): Workspace {
    return this.local().ws;
  }
  private set ws(ws: Workspace) {
    this.local().ws = ws;
  }
  private get given(): PermissionMode {
    return this.local().given;
  }
  private set given(m: PermissionMode) {
    this.local().given = m;
  }
  private get world(): World | undefined {
    return this.local().world;
  }
  private set world(w: World | undefined) {
    this.local().world = w;
  }
  private get depth(): number {
    return this.local().depth;
  }
  private set depth(n: number) {
    this.local().depth = n;
  }
  /** What stops the code running now: the Esc, and in an item of a parallel foreach, another item that failed. */
  private get signal(): AbortSignal | undefined {
    return current.getStore()?.signal ?? this.o.signal;
  }
  /** The item's place, for the draws and the replay: empty outside a parallel foreach. */
  private get scope(): string {
    return current.getStore()?.scope ?? "";
  }

  /**
   * Calls a function of this runbook for another one: main, or one of the others. It starts from the caller's env
   * and folder, may change its models for itself, and its permission only restricts the caller's; a problem is said
   * in this runbook's file.
   */
  private async invoke(name: string, args: Value[], env: Env, ws: Workspace, at: Span): Promise<Value> {
    // the globals run outside any item: their frame is the whole runbook's
    this.preparing ??= current.exit(() => this.declarations());
    await this.preparing;
    const mode = ws.mode;
    this.env = { ...env };
    this.ws = ws;
    this.given = mode;
    try {
      return await this.call(this.functions.get(name)!, args, at);
    } catch (e) {
      if (e instanceof RunbookError && !e.where) {
        const said = new RunbookError(e.message, e.at, { file: this.checked.program.file, source: this.checked.program.source });
        this.o.debug?.same(e, said);
        throw said;
      }
      throw e;
    } finally {
      ws.mode = mode;
    }
  }

  /** The trace, with this runbook's tags and the line being run. */
  private sink(line = this.line): TaggedTrace {
    const item = this.scope;
    return this.o.trace.tagged({ runbook: this.name, line, ...(item && { item }) });
  }

  async run(args: Map<string, Value>, raw: Record<string, string> = {}): Promise<RunbookResult> {
    const started = performance.now();
    // the seed comes from kli run --seed, else from the system's generator; env.seed may set it before the first draw;
    // a replay starts from the seed of the run it follows, as that run did (given, or for env.seed to change)
    const tape = this.o.replay;
    this.chance = tape ? new Chance(tape.seed, tape.given) : new Chance(this.o.seed ?? newSeed(), this.o.seed !== undefined);
    const seed = this.chance.seed;
    let ended: { runbook?: string; line: number; why: string } | undefined;
    this.replay = tape && new Replay(tape, (why, runbook, line, item) => {
      const replayed = this.replay!.replayed;
      // the run's own line ended, or the first item that did
      if (!item || !ended) ended = { ...(runbook !== this.name && { runbook }), line, why };
      this.o.trace.record({ type: "replay", of: tape.session, replayed, why }, { runbook, line, ...(item && { item }) });
      this.o.onEvent?.({ type: "replay", line, replayed, why, ...(runbook !== this.name && { runbook }) });
    });
    this.raw = raw;
    this.done = [];
    this.dropped = 0;
    const file = relative(this.home, resolve(this.checked.program.file)) || this.checked.program.file;
    this.o.trace.record(
      { type: "runbook", name: this.name, phase: "start", file, args: raw, seed, ...(this.chance.given && { given: true }), ...(this.o.prereg && { prereg: this.o.prereg }), tape: TAPE, ...(this.o.model && { model: this.o.model }), ...(tape && { replays: tape.session }) },
      { runbook: this.name },
    );
    // the seed came from a pulse (a pre-registration's): the pulse goes with it, whole, for anyone to check at NIST
    if (this.o.pulse) this.o.trace.record({ type: "pulse", ...this.o.pulse }, { runbook: this.name });
    const result: RunbookResult = { ok: false, ms: 0, seed, draws: 0, seeded: 0, ...this.totals, lines: [] };
    try {
      this.preparing = this.declarations();
      await this.preparing;
      const main = this.checked.main!;
      result.value = await this.call(main, main.params.map((p) => args.get(p.name)), main.span, args);
      result.ok = true;
    } catch (e) {
      if (this.o.signal?.aborted) result.interrupted = true;
      else if (e instanceof RunbookError) result.error = e;
      else if (e instanceof Error && (e.name === "ConfigError" || e.name === "ProviderError")) result.error = new RunbookError(e.message, this.at());
      else throw e;
    } finally {
      // env.mode held for the run: the screen's mode is the person's again
      this.o.workspace.mode = this.given;
    }
    Object.assign(result, this.totals, { ms: Math.round(performance.now() - started), seed: this.chance.seed, draws: this.chance.draws, seeded: this.chance.seeded, lines: [...this.measures.values()] });
    if (tape) result.replayed = { session: tape.session, steps: this.replay!.replayed, ...(ended && { ended }) };
    const returned = result.value !== undefined && result.value !== null ? (typeof result.value === "string" ? result.value : JSON.stringify(result.value)) : undefined;
    const where = result.error?.where ? `${basename(result.error.where.file)} ` : "";
    this.o.trace.record(
      {
        type: "runbook",
        name: this.name,
        phase: "end",
        ms: result.ms,
        ok: result.ok,
        // the seed the draws and the seeded answers came from (env.seed may have set it), and how many there were
        seed: result.seed,
        ...(result.draws && { draws: result.draws }),
        ...(result.seeded && { seeded: result.seeded }),
        ...(result.interrupted && { interrupted: true }),
        ...(result.error && { error: `${where}${result.error.at ? `line ${result.error.at.line}: ` : ""}${result.error.message}` }),
        ...(result.lines.length && { lines: result.lines }),
        ...(result.replayed && { replayed: result.replayed.steps }),
        ...(returned !== undefined && { content: returned }),
      },
      { runbook: this.name },
    );
    return result;
  }

  /** One line of what the run did, for the fallback (a decision and its value, a task, a function, a print, a loop's round). */
  private log(e: RunbookEvent): void {
    const at = `${e.runbook ? `${e.runbook}:` : ""}L${e.line}`;
    let line: string | undefined;
    switch (e.type) {
      case "decide":
        line = `${at} ?("${e.question}") → ${e.value === undefined ? "no answer" : show(e.value)}${e.default ? " (the ?? value)" : ""}`;
        break;
      case "task":
        if (e.phase === "end") line = `${at} !("${e.text}") → ${e.error && !e.steps ? `failed: ${e.error}` : e.changed?.length ? `changed ${e.changed.join(", ")}` : "changed no file"}`;
        break;
      case "tool":
        if (!e.inTask) line = `${at} ${e.label} → ${e.ok ? "" : "failed: "}${e.summary}`;
        break;
      case "print":
        line = `${at} print: ${e.text}`;
        break;
      case "loop":
        line = `${at} ${e.name}: ${e.index} of ${e.total} (${e.item})`;
        break;
      case "call":
        line = `${at} ${e.name}() ${e.phase === "start" ? "starts" : e.error ? `failed: ${e.error}` : "ended"}`;
        break;
    }
    if (line === undefined) return;
    this.done.push(line.length > 300 ? line.slice(0, 299) + "…" : line);
    if (this.done.length > DONE_KEPT) this.dropped += this.done.splice(0, this.done.length - DONE_KEPT).length;
  }

  /** A run that stopped, as the fallback reads it: where, why, the arguments, the runbook numbered, and what it did. */
  failure(error: RunbookError): Failure {
    const file = error.where?.file ?? this.checked.program.file;
    const source = error.where?.source ?? this.checked.program.source;
    // relative to the folder where kli runs when it is in it (~/.kli/runbooks is not)
    const rel = relative(this.home, resolve(file));
    const shown = rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : file;
    const line = error.at?.line;
    const numbered = source
      .split("\n")
      .map((l, i) => `${String(i + 1).padStart(4)}${i + 1 === line ? ">" : " "} ${l}`)
      .join("\n");
    const given = Object.entries(this.raw).map(([k, v]) => `${k}=${v}`);
    const done = [...(this.dropped ? [`(${this.dropped} earlier steps left out)`] : []), ...this.done];
    return {
      of: "runbook",
      where: `${shown}${line ? `, line ${line}` : ""}${error.where ? ` (run by the runbook ${this.name})` : ""}`,
      errors: [error.message],
      ...(given.length && { request: `kli run ${shown} ${given.join(" ")}` }),
      context: [`<runbook file="${shown}">`, numbered, "</runbook>", "<done>", done.join("\n") || "(nothing yet)", "</done>"].join("\n"),
    };
  }

  /**
   * The config's fallback takes a run that stopped on an error: when it covers, it finishes the work as a task, in
   * the folder where kli runs and with the person's permission (Esc stops it); when it explains, it says what failed
   * and where. Undefined when there is nothing to take (the run ended, or was stopped) or no fallback.
   */
  async rescue(result: RunbookResult, o: { onDelta?: (text: string) => void; onTool?: (e: ToolEvent) => void; onStart?: (mode: RescueMode, model: string) => void } = {}): Promise<RunbookRescue | undefined> {
    const f = fallbackOf(this.o.config);
    if (result.ok || result.interrupted || !result.error || !f) return undefined;
    const failure = this.failure(result.error);
    const trace = this.o.trace.tagged({ runbook: this.name });
    const started = performance.now();
    if (!f.covers) {
      o.onStart?.("explain", f.models[0]!);
      const r = await explainFailure(this.o.router, this.o.config, trace, failure, { signal: this.o.signal, onDelta: o.onDelta });
      return r && { mode: "explain", model: r.ref, text: r.text, ms: Math.round(performance.now() - started), steps: 1, changed: [], inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd };
    }
    const [model, ...rest] = f.models;
    o.onStart?.("cover", model!);
    const session = new Session(this.o.router, rescueTrace(trace, failure, "cover", model!), this.o.config.instructions, this.o.workspace);
    session.model = model;
    const changed = new Set<string>();
    const r = await session.send(coverRunbookMessage(failure), {
      signal: this.o.signal,
      fallback: rest,
      onDelta: o.onDelta,
      onTool: (t) => {
        if (t.phase === "end" && t.result!.ok && WRITES.has(t.call.name)) changed.add(/^\w+\((.*)\)$/.exec(t.label)?.[1] ?? t.label);
        o.onTool?.(t);
      },
    });
    return { mode: "cover", model: r.ref, text: r.text, ms: Math.round(performance.now() - started), steps: r.steps, changed: [...changed], inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd };
  }

  /** What a line did, added to its measures. */
  private measure(line: number, kind: string, what: string, m: { ms: number; inputTokens?: number; outputTokens?: number; costUsd?: number; answer?: string; retried?: boolean; default?: boolean; inferences?: number }): void {
    const key = `${this.name}:${line}`;
    let x = this.measures.get(key);
    if (!x) this.measures.set(key, (x = { runbook: this.name, line, kind, what: what.length > 48 ? what.slice(0, 47) + "…" : what, runs: 0, ms: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, answers: {}, retried: 0, defaults: 0 }));
    x.runs++;
    x.ms += m.ms;
    x.inputTokens += m.inputTokens ?? 0;
    x.outputTokens += m.outputTokens ?? 0;
    x.costUsd += m.costUsd ?? 0;
    if (m.answer !== undefined) x.answers[m.answer] = (x.answers[m.answer] ?? 0) + 1;
    if (m.inferences !== undefined) x.inferences = (x.inferences ?? 0) + m.inferences;
    if (m.retried) x.retried++;
    if (m.default) x.defaults++;
  }

  private at(): Span | undefined {
    return this.line ? { start: 0, end: 0, line: this.line, col: 1 } : undefined;
  }

  private fail(message: string, at: Span): never {
    throw new RunbookError(message, at);
  }

  /** Lets the person's Esc in, now and then, even in a loop that never asks a model. */
  private async tick(): Promise<void> {
    this.signal?.throwIfAborted();
    if (++this.ticks.n % 256 === 0) await new Promise((r) => setImmediate(r));
  }

  // ---------------------------------------------------------------- statements

  /** The declarations outside the functions, run once before the first call: for a debugger, a frame of their own. */
  private async declarations(): Promise<void> {
    const globals = this.checked.program.globals;
    if (!globals.length) return;
    const debug = this.o.debug;
    debug?.enter(this.scope, { runbook: this.name, file: this.checked.program.file, name: "", line: globals[0]!.span.line, col: globals[0]!.span.col });
    try {
      for (const s of globals) await this.exec(s, this.globals);
    } finally {
      debug?.leave(this.scope);
    }
  }

  /** A statement; with a debugger, it may stop the run before it, and where it fails. */
  private async exec(s: Stmt, frame: Frame): Promise<Completion> {
    await this.tick();
    this.line = s.span.line;
    const debug = this.o.debug;
    // a block is not a statement of its own: the debugger stops at what is in it
    if (!debug || s.kind === "block") return this.statement(s, frame);
    // what it sees is read while the run is held: in this item's own line, env and folder
    const item = current.getStore();
    await debug.statement(this.scope, s.span.line, s.span.col, () => (item ? current.run(item, () => this.seen(frame)) : current.exit(() => this.seen(frame))));
    try {
      return await this.statement(s, frame);
    } catch (e) {
      if (e instanceof RunbookError && !this.signal?.aborted) await debug.failed(this.scope, e);
      throw e;
    }
  }

  /** What the debugger shows at a statement: the function's variables (and its blocks'), the globals, env. */
  private seen(frame: Frame): DebugScope {
    const slot = ([name, s]: [string, Slot]): [string, DebugSlot] => [name, { value: s.value, ...(s.type && { type: s.type }), ...(s.spread && { spread: s.spread }) }];
    const at = { start: 0, end: 0, line: this.line, col: 1 };
    const env: [string, Value][] = [];
    for (const field of ["model", "decide", "fallback", "temperature", "mode", "root", "seed"]) {
      try {
        env.push([field, this.getEnv(field, at)]);
      } catch (e) {
        env.push([field, `(${(e as Error).message})`]);
      }
    }
    return { locals: frame === this.globals ? [] : frame.until(this.globals).map(slot), globals: this.globals.all().map(slot), env };
  }

  private async statement(s: Stmt, frame: Frame): Promise<Completion> {
    switch (s.kind) {
      case "var": {
        const value = s.init ? await this.eval(s.init, frame) : zero(s.type, this.checked.structs);
        const spread = s.init && this.spreadIn(s.init, frame);
        frame.define(s.name, { value: this.fit(value, s.type, s.init?.span ?? s.span), type: s.type, ...(spread && { spread }) });
        return;
      }
      case "assign":
        await this.assign(s, frame);
        return;
      case "step": {
        const t = s.target;
        const old = await this.eval(t, frame);
        if (typeof old !== "number") this.fail(`${s.op} counts: this is ${kindOf(old)}`, s.span);
        // a variable: added now, or at the end of the parallel foreach whose item this is, when it is from outside
        const where = t.kind === "name" ? frame.where(t.name) : undefined;
        if (where) {
          this.add(where, (t as { name: string }).name, s.op === "++" ? "+" : "-", 1, s.span);
          return;
        }
        await this.store(t, (old as number) + (s.op === "++" ? 1 : -1), frame);
        return;
      }
      case "expr":
        await this.eval(s.expr, frame);
        return;
      case "block": {
        const inner = new Frame(frame);
        for (const x of s.body) {
          const c = await this.exec(x, inner);
          if (c) return c;
        }
        return;
      }
      case "if":
        if (truthy(await this.eval(s.cond, frame))) return this.exec(s.then, new Frame(frame));
        return s.else ? this.exec(s.else, new Frame(frame)) : undefined;
      case "while":
        while (truthy(await this.eval(s.cond, frame))) {
          const c = await this.exec(s.body, new Frame(frame));
          if (c?.kind === "break") break;
          if (c?.kind === "return") return c;
        }
        return;
      case "do":
        do {
          const c = await this.exec(s.body, new Frame(frame));
          if (c?.kind === "break") break;
          if (c?.kind === "return") return c;
        } while (truthy(await this.eval(s.cond, frame)));
        return;
      case "for": {
        const inner = new Frame(frame);
        if (s.init) await this.exec(s.init, inner);
        while (!s.cond || truthy(await this.eval(s.cond, inner))) {
          const c = await this.exec(s.body, new Frame(inner));
          if (c?.kind === "break") break;
          if (c?.kind === "return") return c;
          if (s.step) await this.exec(s.step, inner);
        }
        return;
      }
      case "foreach": {
        const list = await this.eval(s.list, frame);
        if (!Array.isArray(list)) this.fail(`foreach goes over a list, and this is ${kindOf(list)}`, s.list.span);
        if (s.parallel) return this.parallel(s, list as Value[], frame);
        for (const [i, item] of (list as Value[]).entries()) {
          const shown = show(item);
          this.o.onEvent?.({ type: "loop", line: s.span.line, name: s.name, index: i + 1, total: (list as Value[]).length, item: shown.length > 60 ? shown.slice(0, 59) + "…" : shown });
          const inner = new Frame(frame);
          inner.define(s.name, { value: s.type ? this.fit(item, s.type, s.list.span) : item, ...(s.type && { type: s.type }) });
          const c = await this.exec(s.body, inner);
          if (c?.kind === "break") break;
          if (c?.kind === "return") return c;
        }
        return;
      }
      case "switch": {
        const subject = await this.eval(s.subject, frame);
        const same = (l: string | number) => (typeof l === "number" ? subject === l : typeof subject === "string" && subject.toLowerCase() === l.toLowerCase());
        let from = s.cases.findIndex((c) => c.labels.some(same));
        if (from < 0) from = s.cases.findIndex((c) => c.isDefault);
        if (from < 0) return;
        const inner = new Frame(frame);
        // as in C, a case without break goes on into the next
        for (const c of s.cases.slice(from))
          for (const x of c.body) {
            const done = await this.exec(x, inner);
            if (done?.kind === "break") return;
            if (done) return done;
          }
        return;
      }
      case "joint":
        await this.joint(s, frame);
        return;
      case "design":
        await this.design(s, frame);
        return;
      case "superpose":
        await this.superpose(s, frame);
        return;
      case "break":
      case "continue":
        return { kind: s.kind };
      case "return":
        return { kind: "return", value: s.value ? await this.eval(s.value, frame) : null };
    }
  }

  /**
   * parallel foreach (x in list): every item runs at the same time (up to PARALLEL_MAX start at once; the slots of the
   * servers they ask say how many go on), each with its own line, env and draws (Item). What an item adds to a variable
   * from outside waits, and is added in the list's order when every item ended: the same as a foreach would leave. An
   * item that fails stops the others, and the loop fails with it.
   */
  private async parallel(s: Extract<Stmt, { kind: "foreach" }>, list: Value[], frame: Frame): Promise<Completion> {
    const line = s.span.line;
    const parent = current.getStore();
    const k = this.chance.visit(this.name, s.span, this.scope);
    const stop = new AbortController();
    const signal = this.signal ? AbortSignal.any([this.signal, stop.signal]) : stop.signal;
    const made = list.map((_, j) => new Item(parent, `${this.scope}@${this.name}:${line}:${s.span.col}:${k}:${j + 1}`, signal, j + 1, list.length));
    const started = performance.now();
    const total = list.length;
    let next = 0;
    let done = 0;
    let running = 0;
    const requests = this.slots.watch();
    let failed: { error: unknown } | undefined;
    // at the start, the workers that begin right after it, each with an item (some will wait for a slot)
    const event = (phase: "start" | "item" | "end", more: { ms?: number; error?: string } = {}) =>
      this.o.onEvent?.({ type: "parallel", phase, line, name: s.name, total, done, running: phase === "start" ? Math.min(PARALLEL_MAX, total) : running, ...(phase === "end" && { most: requests.most }), ...more });
    event("start");
    const worker = async () => {
      while (next < total && !failed) {
        const j = next++;
        running++;
        try {
          await current.run(made[j]!, () => this.item(s, list[j]!, frame));
        } catch (e) {
          // the first that failed stops the others; theirs are only the stop
          if (!failed) {
            failed = { error: e };
            stop.abort(e);
          }
        }
        running--;
        done++;
        event("item");
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL_MAX, total) }, worker));
    requests.stop();
    const ms = Math.round(performance.now() - started);
    if (failed) {
      event("end", { ms, error: failed.error instanceof Error ? failed.error.message : String(failed.error) });
      throw failed.error;
    }
    // what each item added, in the list's order: as the items of a foreach would have, one after the other
    for (const item of made) for (const a of item.added) a.runner.add(a.where, a.name, a.op, a.value, a.at);
    this.sink(line).record({ type: "parallel", name: s.name, items: total, most: requests.most, ms });
    event("end", { ms });
    return undefined;
  }

  /** One item of a parallel foreach, in its own Item: the body, with the item in its variable. */
  private async item(s: Extract<Stmt, { kind: "foreach" }>, item: Value, frame: Frame): Promise<void> {
    try {
      const inner = new Frame(frame);
      inner.define(s.name, { value: s.type ? this.fit(item, s.type, s.list.span) : item, ...(s.type && { type: s.type }) });
      const c = await this.exec(s.body, inner);
      // the check refuses them in the body; one that comes anyway has no place to go
      if (c?.kind === "break" || c?.kind === "return") this.fail(`${c.kind} inside a parallel foreach: its items run at the same time`, s.span);
    } finally {
      // for a debugger, the item's thread ends
      this.o.debug?.ended(this.scope);
    }
  }

  /**
   * x += v, x++ on a variable: done now, or, when the variable is from outside the item of a parallel foreach running
   * this, kept for when the loop ends (and added then, in the list's order).
   */
  private add(where: Frame, name: string, op: "+" | "-" | "*" | "/", value: Value, at: Span): void {
    const item = current.getStore();
    if (item && where.item !== item) {
      item.added.push({ runner: this, where, name, op, value, at });
      return;
    }
    const slot = where.find(name)!;
    const v = arithmetic(op, slot.value, value, at);
    slot.value = slot.type ? this.fit(v, slot.type, at) : v;
    delete slot.spread;
  }

  /** A variable from outside the item of a parallel foreach that runs this: it only takes what adds to it. */
  private outside(name: string, frame: Frame, at: Span): void {
    const item = current.getStore();
    const where = item && frame.where(name);
    if (where && where.item !== item) this.fail(`${name} is from outside the parallel foreach, whose items run at the same time: each one may only add to it (${name} += …, ${name}++)`, at);
  }

  /**
   * design d = how(…) exclude (…) repeat k: the cases, from the factors' levels and the run's draws (the generator's
   * ties and the order of the runs), as records with a field per factor, case (its number, in the order generated) and
   * repeat. The trace keeps how many and each case's levels; the seed makes them again.
   */
  private async design(s: Design, frame: Frame): Promise<void> {
    const at = s.span;
    const factors = s.factors.map((f) => this.fit((frame.find(f.name) ?? this.globals.find(f.name) ?? this.fail(`${f.name} is not declared`, f.span)).value, { name: "factor", span: f.span }, f.span) as Value[]);
    const size = s.size ? await this.eval(s.size, frame) : undefined;
    const repeat = s.repeat ? await this.eval(s.repeat, frame) : 1;
    if (typeof repeat !== "number" || !Number.isInteger(repeat) || repeat < 1) this.fail(`repeat is how many times each case runs, a whole number from 1, and this is ${show(repeat)}`, s.repeat!.span);
    const read = (name: string, span: Span): Value => (frame.find(name) ?? this.globals.find(name) ?? this.fail(`${name} is not declared`, span)).value;
    let cases: number[][];
    try {
      cases = designCases(s, factors, size, read, this.chance.draw(this.name, at, this.scope));
    } catch (e) {
      if (e instanceof RunbookError) throw e;
      return this.fail((e as Error).message, at);
    }
    const order = runs(cases.length, repeat as number, this.chance.draw(this.name, at, this.scope));
    const records: Value[] = order.map((r) => {
      const c = cases[r.case - 1]!;
      const record: { [field: string]: Value } = {};
      s.factors.forEach((f, i) => (record[f.name] = s.how === "latin" ? c.map((j) => factors[0]![j]!) : factors[i]![c[i]!]!));
      record.case = r.case;
      record.repeat = r.repeat;
      return record;
    });
    frame.define(s.name, { value: records, type: s.type });
    const names = s.factors.map((f) => f.name);
    this.designed.set(records, { name: s.name, how: s.how, cases: cases.length, repeat: repeat as number, factors: s.factors.map((f, i) => ({ name: f.name, levels: s.how === "latin" ? [...new Set(cases.map((c) => levelText(c.map((j) => factors[0]![j]!))))] : factors[i]!.map(levelText) })) });
    const all = s.how === "latin" ? cases.length : productSize(factors.map((f) => f.length));
    // each case's levels, in the order generated, and the runs' order by case and repeat: the audit without the seed
    const levels = cases.map((c) => (s.how === "latin" ? { [names[0]!]: c.map((j) => factors[0]![j]!) } : Object.fromEntries(names.map((n, i) => [n, factors[i]![c[i]!]!]))));
    this.sink(s.span.line).record({ type: "design", name: s.name, how: s.how, factors: names, cases: cases.length, product: all, repeat: repeat as number, runs: records.length, levels, order: order.map((r) => [r.case, r.repeat]) });
    this.o.onEvent?.({ type: "design", line: s.span.line, name: s.name, how: s.how, factors: names, cases: cases.length, product: all, repeat: repeat as number, runs: records.length });
  }

  /**
   * (a, b) = ?("…"): one answer among the combinations gives each variable its value, so they never contradict each
   * other. The combinations come from the list after from (one list of values each, fitted to the variables' types),
   * or from the types: yes and no, an int(a..b)'s numbers.
   */
  private async joint(s: Extract<Stmt, { kind: "joint" }>, frame: Frame): Promise<void> {
    const e = s.value;
    const names = s.targets.map((t) => t.name);
    const slots = s.targets.map((t) => frame.find(t.name) ?? this.fail(`${t.name} is not declared`, t.span));
    let items: Value[][];
    if (e.from) {
      const list = await this.eval(e.from, frame);
      if (!Array.isArray(list) || !list.length) return this.fail(`from takes the combinations, a list with something in it, and this is ${Array.isArray(list) ? "an empty list" : kindOf(list)}`, e.from.span);
      items = list.map((c, i) => {
        if (!Array.isArray(c) || c.length !== names.length) return this.fail(`from's combination ${i + 1}, ${show(c)}, is not a list of ${names.length} values, one for each of ${names.join(", ")}`, e.from!.span);
        return c.map((v, k) => (slots[k]!.type ? this.fit(v, slots[k]!.type!, e.from!.span) : v));
      });
    } else items = combinations(slots.map((sl) => sl.type!)) ?? this.fail(`(${names.join(", ")}) has no combinations of its own: give them with from`, e.span);
    const value = await this.ask(e, frame, { joint: { names, items, labels: items.map((c) => combinationLabel(names, c)) } });
    // the ?? value, too, is a combination
    if (!Array.isArray(value) || value.length !== names.length) return this.fail(`a joint measurement's ?? value is a list of ${names.length} values, one for each of ${names.join(", ")}, and this is ${show(value)}`, e.orElse?.span ?? e.span);
    // in several orders, each variable's distribution is the share of the orders that gave each of its values
    const orders = this.answered?.from === e ? this.answered.answers : undefined;
    for (const [i, t] of s.targets.entries()) {
      await this.store({ kind: "name", name: t.name, span: t.span }, value[i]!, frame);
      const given = orders?.filter((c): c is Value[] => Array.isArray(c)).map((c) => c[i]!);
      slots[i]!.spread = given?.length ? { probs: shares(given), mass: given.length / orders!.length } : { why: JOINT_UNSPREAD };
    }
  }

  /**
   * superpose (?("…")) { case "a": … } collapse ?("…");: every case runs, one after the other, each a world that starts
   * from the variables as they were (and env); a world that may change the folder works in a copy of it, as a stack's
   * nodes that write do. Then the question after collapse sees what each world that ended did, with the decision
   * superposed, and chooses one: its variables stay, and what it changed in its copy comes to the folder, asked as an
   * edit is (kli run lets it through with acceptEdits). Every copy goes away; the diffs stay next to the trace.
   */
  private async superpose(s: Extract<Stmt, { kind: "superpose" }>, frame: Frame): Promise<void> {
    if (this.world) this.fail("a superpose inside a world: the worlds do not split again", s.span);
    if (current.getStore()) this.fail("a superpose inside a parallel foreach: its worlds work one superpose at a time, each in a copy of the folder; superpose before or after the loop", s.span);
    const line = s.span.line;
    const decision = await this.cite(s.subject.parts, frame);
    const slots = frame.all();
    const start: Pick<World, "values" | "spreads" | "env"> = { values: structuredClone(slots.map(([, sl]) => sl.value)), spreads: slots.map(([, sl]) => sl.spread), env: { ...this.env } };
    const back = (w: Pick<World, "values" | "spreads" | "env">) => {
      const values = structuredClone(w.values);
      slots.forEach(([, sl], i) => {
        sl.value = values[i]!;
        if (w.spreads[i]) sl.spread = w.spreads[i];
        else delete sl.spread;
      });
      this.env = { ...w.env };
    };
    // worlds that change the folder work in copies the trace does not keep: they run again, from here on
    if (this.checked.copies.has(s)) this.replay?.end("a superpose whose worlds change the folder runs them again: the trace does not keep their copies", this.name, line);
    const home = this.ws;
    const n = ++this.superposed;
    let store: { dir: string; snapshots: Snapshots; repo?: Repo } | undefined;
    const worlds: World[] = [];
    try {
      for (const [i, c] of s.cases.entries()) {
        back(start);
        const label = String(c.labels[0]);
        const w: World = { label, ok: true, ms: 0, ...start, vars: [], said: [] };
        worlds.push(w);
        this.o.onEvent?.({ type: "world", phase: "start", line, label });
        if (this.checked.copies.has(s)) {
          try {
            store ??= await this.copiesStore();
            w.copy = await Copy.make(home.root, join(store.dir, `${this.name}-L${line}-${n}-${i + 1}`), store.snapshots, store.repo);
          } catch (err) {
            return this.fail(`superpose: ${(err as Error).message}`, s.span);
          }
          // the copy is the world's own: its edits ask no one, and what comes to the folder is asked when it collapses
          const ws = new Workspace(w.copy.root);
          ws.mode = home.mode === "plan" ? "plan" : "acceptEdits";
          ws.ask = home.ask;
          ws.alone = home.alone;
          ws.editsWay = home.editsWay;
          ws.passes = home.passes;
          this.ws = ws;
        }
        const started = performance.now();
        this.world = w;
        try {
          const inner = new Frame(frame);
          // break ends the world
          for (const x of c.body) if (await this.exec(x, inner)) break;
        } catch (err) {
          if (this.signal?.aborted || !(err instanceof Error)) throw err;
          w.ok = false;
          w.error = err instanceof RunbookError && err.at ? `line ${err.at.line}: ${err.message}` : err.message;
        } finally {
          this.world = undefined;
          if (this.ws !== home) await this.ws.close();
          this.ws = home;
        }
        w.ms = Math.round(performance.now() - started);
        w.values = structuredClone(slots.map(([, sl]) => sl.value));
        w.spreads = slots.map(([, sl]) => sl.spread);
        w.env = { ...this.env };
        // a thread is no value of the runbook's: what was said in it is in the variables
        w.vars = slots.flatMap(([name, sl], k) => (sl.type?.name === "thread" || equal(start.values[k]!, sl.value) ? [] : [[name, sl.value] as [string, Value]]));
        if (w.copy) {
          w.changes = await w.copy.changes();
          if (w.changes.files.length) w.changes.patchFile = w.copy.savePatch(w.changes);
        }
        const files = w.changes?.files.map((f) => f.path) ?? [];
        this.sink(c.span.line).record({ type: "world", case: label, ok: w.ok, ms: w.ms, ...(w.vars.length && { vars: w.vars.map(([v]) => v) }), ...(files.length && { changed: files, added: w.changes!.added, removed: w.changes!.removed }), ...(w.changes?.patchFile && { patch: w.changes.patchFile }), ...(w.error && { error: w.error }) });
        this.o.onEvent?.({ type: "world", phase: "end", line, label, ms: w.ms, ...(w.vars.length && { vars: w.vars.map(([v]) => v) }), ...(files.length && { changed: files }), ...(w.error && { error: w.error }) });
      }
      back(start);
      this.line = line;
      const ended = worlds.filter((w) => w.ok);
      if (!ended.length) return this.fail(`every world of the superpose failed: ${worlds.map((w) => `${w.label} (${w.error})`).join("; ")}`, s.span);
      let chosen = ended[0]!;
      if (ended.length > 1) {
        const vars: [string, string][] = [...decision.vars, ["decision", decision.text], ...ended.map((w): [string, string] => [`world ${w.label}`, worldReport(w)])];
        const label = await this.ask(s.judge, frame, { judge: { labels: ended.map((w) => w.label), vars } });
        chosen = ended.find((w) => typeof label === "string" && w.label.toLowerCase() === label.toLowerCase()) ?? this.fail(`collapse chose ${show(label)}, which is not one of the worlds that ended (${ended.map((w) => w.label).join(", ")})`, s.judge.span);
      }
      const applied = chosen.changes?.files.length ? await this.applyWorld(chosen, s.span) : [];
      back(chosen);
      this.sink(line).record({ type: "collapse", worlds: ended.map((w) => w.label), chosen: chosen.label, by: ended.length > 1 ? "judge" : "alone", ...(applied.length && { applied }) });
      this.o.onEvent?.({ type: "collapse", line, chosen: chosen.label, ...(ended.length === 1 && { alone: true }), ...(applied.length && { applied }) });
    } finally {
      this.world = undefined;
      this.ws = home;
      await Promise.all(worlds.map((w) => w.copy?.remove()));
      await store?.snapshots.remove();
    }
  }

  /** Where a superpose's copies go: next to the trace, as a stack's (the diffs stay there); what a Kli that died left goes first. */
  private async copiesStore(): Promise<{ dir: string; snapshots: Snapshots; repo?: Repo }> {
    const dir = this.o.trace.file.replace(/\.jsonl$/, "") + ".copies";
    await removeLeftovers(dirname(dir), dir).catch(() => {});
    claimCopies(dir);
    const repo = await repoOf(this.ws.root);
    const snapshots = await Snapshots.open(join(dir, `.snapshots-${this.name}-${this.superposed}`), repo);
    return { dir, snapshots, ...(repo && { repo }) };
  }

  /**
   * What the chosen world changed in its copy comes to the folder: asked as an edit is, with its diff (kli run, with
   * no one to ask, lets it through with acceptEdits). If the person changed one of those files meanwhile, nothing comes.
   */
  private async applyWorld(w: World, at: Span): Promise<string[]> {
    const c = w.changes!;
    const files = c.files.map((f) => f.path);
    const title = `Apply the world ${w.label} of line ${at.line}: ${files.length} file${files.length === 1 ? "" : "s"} (+${c.added} −${c.removed})`;
    const started = performance.now();
    const stop = await this.ws.permitEdits(title, patchDiff(c.patch), this.signal);
    if (stop) return this.fail(`collapse chose ${w.label}, and what it changed did not come to the folder: ${stop.output} Its diff is in ${c.patchFile}`, at);
    try {
      await w.copy!.apply(c);
    } catch (e) {
      return this.fail(`collapse chose ${w.label}: ${(e as Error).message}; its diff is in ${c.patchFile}`, at);
    }
    this.tool("Apply", `Apply(${w.label})`, { ok: true, output: "", summary: `${files.length} file${files.length === 1 ? "" : "s"}: ${files.slice(0, 3).join(", ")}${files.length > 3 ? ` and ${files.length - 3} more` : ""} (+${c.added} −${c.removed})` }, Math.round(performance.now() - started), at);
    return files;
  }

  private async assign(s: Extract<Stmt, { kind: "assign" }>, frame: Frame): Promise<void> {
    const t = s.target;
    if (t.kind === "member" && t.object.kind === "name" && t.object.name === "env" && !frame.find("env")) {
      const value = await this.eval(s.value, frame);
      return this.setEnv(t.field, value, s.value.span);
    }
    const value = await this.eval(s.value, frame);
    const spread = s.op === "=" ? this.spreadIn(s.value, frame) : undefined;
    if (t.kind === "name" && !frame.find(t.name)) {
      frame.define(t.name, { value, ...(spread && { spread }) });
      return;
    }
    if (s.op === "=") {
      await this.store(t, value, frame);
      if (t.kind === "name" && spread) frame.find(t.name)!.spread = spread;
      return;
    }
    const where = t.kind === "name" ? frame.where(t.name) : undefined;
    if (where) return this.add(where, (t as { name: string }).name, s.op[0] as "+", value, s.span);
    const old = await this.eval(t, frame);
    await this.store(t, arithmetic(s.op[0] as "+", old, value, s.span), frame);
  }

  /** Puts a value where an assignment says: a variable (fitted to its type), a list's item or a struct's field. */
  private async store(t: Expr, value: Value, frame: Frame): Promise<void> {
    const base = (e: Expr): Expr => (e.kind === "member" || e.kind === "index" ? base(e.object) : e);
    const b = base(t);
    if (b.kind === "name") this.outside(b.name, frame, t.span);
    if (t.kind === "name") {
      const slot = frame.find(t.name);
      if (!slot) return this.fail(`${t.name} is not declared`, t.span);
      slot.value = slot.type ? this.fit(value, slot.type, t.span) : value;
      // another value: the distribution was the old one's
      delete slot.spread;
      return;
    }
    if (t.kind === "member") {
      const o = await this.eval(t.object, frame);
      if (!o || typeof o !== "object" || Array.isArray(o)) return this.fail(`only a struct's fields take a value, and this is ${kindOf(o)}`, t.span);
      if (!(t.field in o)) return this.fail(`${kindOf(o)} has no field ${t.field}`, t.span);
      const type = this.typeAt(t, frame);
      o[t.field] = type ? this.fit(value, type, t.span) : value;
      return;
    }
    if (t.kind === "index") {
      const list = await this.eval(t.object, frame);
      const i = await this.eval(t.index, frame);
      if (!Array.isArray(list)) return this.fail(`only a list's items take a value, and this is ${kindOf(list)}`, t.span);
      if (typeof i !== "number" || !Number.isInteger(i) || i < 0 || i >= list.length) return this.fail(`there is no item ${show(i)}: the list has ${list.length}`, t.index.span);
      list[i] = value;
      return;
    }
    this.fail("only a variable, env's fields or a list's item take a value", t.span);
  }

  /** The declared type of what an expression names, when there is one: a variable's, a struct's field, a list's item. */
  private typeAt(e: Expr, frame: Frame): TypeRef | undefined {
    if (e.kind === "name") return (frame.find(e.name) ?? this.globals.find(e.name))?.type;
    if (e.kind === "index") return this.typeAt(e.object, frame)?.of;
    if (e.kind === "member") {
      const o = this.typeAt(e.object, frame);
      return o?.name === "struct" ? this.checked.structs.get(o.struct!)?.fields.find((f) => f.name === e.field)?.type : undefined;
    }
    return undefined;
  }

  /** A value as a declared type takes it: an int drops what is after the point, as in C; a range is checked. */
  private fit(v: Value, type: TypeRef, at: Span): Value {
    const range = (n: number) => {
      if (type.min !== undefined && (n < type.min || n > type.max!)) this.fail(`${show(n)} is out of ${type.name}(${type.min}..${type.max})`, at);
      return n;
    };
    switch (type.name) {
      case "int":
        if (typeof v !== "number") this.fail(`expected a whole number, and this is ${kindOf(v)}`, at);
        return range(Math.trunc(v as number));
      case "num":
        if (typeof v !== "number") this.fail(`expected a number, and this is ${kindOf(v)}`, at);
        return range(v as number);
      case "bool":
        if (typeof v !== "boolean") this.fail(`expected yes or no (bool), and this is ${kindOf(v)}`, at);
        return v;
      case "text":
        return typeof v === "string" ? v : show(v);
      case "list":
        if (!Array.isArray(v)) this.fail(`expected a list, and this is ${kindOf(v)}`, at);
        return type.of ? (v as Value[]).map((x) => this.fit(x, type.of!, at)) : v;
      case "factor":
        return factorLevels(v, at);
      case "design":
        if (!Array.isArray(v)) this.fail(`expected a design's cases, and this is ${kindOf(v)}`, at);
        return v;
      case "struct": {
        const s = this.checked.structs.get(type.struct!)!;
        if (!v || typeof v !== "object" || Array.isArray(v)) return this.fail(`expected a ${s.name}, and this is ${kindOf(v)}`, at);
        const out: { [field: string]: Value } = {};
        for (const f of s.fields) {
          if (!(f.name in v)) this.fail(`this ${s.name} has no ${f.name}`, at);
          out[f.name] = this.fit(v[f.name]!, f.type, at);
        }
        return out;
      }
      case "model":
        if (typeof v !== "string") this.fail(`a model is named in a text ("location/provider/model"), or is stack("name"), and this is ${kindOf(v)}`, at);
        return (v as string).startsWith(STACK) ? this.stack((v as string).slice(STACK.length), at) : this.ref(v as string, at);
      case "void":
        return null;
      case "thread":
        return v;
    }
  }

  /** A stack as a model: one the config has, with one answer. */
  private stack(name: string, at: Span): string {
    try {
      markerStack(this.o.config, name);
    } catch (e) {
      return this.fail((e as Error).message, at);
    }
    return `${STACK}${name}`;
  }

  /** A model as the config names it; a model the config does not have stops the runbook here. */
  private ref(ref: string, at: Span): string {
    try {
      return this.o.router.target(ref).ref;
    } catch (e) {
      return this.fail((e as Error).message, at);
    }
  }

  private setEnv(field: string, v: Value, at: Span): void {
    if (current.getStore() && ["mode", "seed", "root"].includes(field))
      this.fail(`each item of a parallel foreach runs with the run's folder, permission and seed: env.${field} goes before the loop`, at);
    switch (field) {
      case "model":
      case "decide":
        this.env[field] = this.fit(v, { name: "model", span: at }, at) as string;
        return;
      case "fallback":
        if (!Array.isArray(v)) this.fail("env.fallback is a list of models", at);
        this.env.fallback = (v as Value[]).map((x) => this.fit(x, { name: "model", span: at }, at) as string);
        return;
      case "temperature":
        if (typeof v !== "number" || v < 0) this.fail("env.temperature is a number, 0 or more", at);
        this.env.temperature = v as number;
        return;
      case "mode": {
        if (typeof v !== "string" || !MODES.has(v)) this.fail('env.mode is "default", "acceptEdits" or "plan"', at);
        // a runbook only restricts: the mode the person gave, or a stricter one
        const asked = v as PermissionMode;
        this.ws.mode = LOOSENESS[asked] < LOOSENESS[this.given] ? asked : this.given;
        return;
      }
      case "seed": {
        // one master seed per run: set before the first draw, every draw comes from it; with kli run --seed, the
        // given one stays (the run repeats another), and the trace says this one was left aside
        const seed = typeof v === "string" ? seedOf(v) : undefined;
        if (!seed) this.fail(`env.seed is a text of ${SEED_FORMAT}: env.seed = "9f2c";`, at);
        const n = this.chance.used;
        if (n) this.fail(`env.seed goes before the seed's first use (a draw: random, pick, shuffle, a from list's order; a question asked with a temperature above 0): this run already used it ${n === 1 ? "once" : `${n} times`}`, at);
        const ignored = this.chance.given;
        if (!ignored) this.chance.seed = seed!;
        this.sink(at.line).record({ type: "seed", seed: seed!, ...(ignored && { ignored: true }) });
        return;
      }
      case "root": {
        if (typeof v !== "string") this.fail("env.root is a folder, in a text", at);
        const abs = resolve(this.home, v as string);
        const rel = relative(this.home, abs);
        if (rel.startsWith("..") || isAbsolute(rel)) this.fail(`env.root goes inside the folder where kli runs (${this.home}), not to ${abs}`, at);
        const ws = new Workspace(abs);
        ws.mode = this.ws.mode;
        ws.ask = this.ws.ask;
        ws.alone = this.ws.alone;
        ws.editsWay = this.ws.editsWay;
        ws.passes = this.ws.passes;
        // the MCP servers stay: a folder inside is still the person's
        ws.mcp = this.ws.mcp;
        this.ws = ws;
        return;
      }
    }
    this.fail(`env has no ${field}`, at);
  }

  private getEnv(field: string, at: Span): Value {
    switch (field) {
      case "model":
        return this.model(at);
      case "decide":
        return this.decider(at);
      case "fallback":
        return this.env.fallback ?? cascade(this.o.config);
      case "temperature":
        return this.env.temperature ?? 0;
      case "mode":
        return this.ws.mode;
      case "root":
        return this.ws.root;
      case "seed":
        return this.chance.seed;
    }
    return this.fail(`env has no ${field}`, at);
  }

  /** env.model: what main gave it, else -m, else the config's model. */
  private model(at: Span): string {
    if (this.env.model) return this.env.model;
    try {
      return this.o.model ? this.o.router.target(this.o.model).ref : this.o.router.defaultModel();
    } catch (e) {
      return this.fail(`no model to ask: set env.model in main, or a model in the config (${(e as Error).message})`, at);
    }
  }

  /** env.decide: what main gave it, else the model chosen for the triage (already trusted to decide a word), else env.model. */
  private decider(at: Span): string {
    if (this.env.decide) return this.env.decide;
    const triage = chosenTriage(this.o.config);
    return triage ? this.ref(triage, at) : this.model(at);
  }

  // ---------------------------------------------------------------- expressions

  private async eval(e: Expr, frame: Frame): Promise<Value> {
    switch (e.kind) {
      case "literal":
        return e.value;
      case "text": {
        let out = "";
        for (const p of e.parts) out += typeof p === "string" ? p : show(await this.eval(p, frame));
        return out;
      }
      case "list": {
        const items: Value[] = [];
        for (const x of e.items) items.push(await this.eval(x, frame));
        return items;
      }
      case "name": {
        const slot = frame.find(e.name) ?? this.globals.find(e.name);
        if (!slot) return this.fail(`${e.name} is not declared`, e.span);
        return slot.value;
      }
      case "member": {
        if (e.object.kind === "name" && e.object.name === "env" && !frame.find("env")) return this.getEnv(e.field, e.span);
        const o = await this.eval(e.object, frame);
        if (o && typeof o === "object" && !Array.isArray(o) && e.field in o) return o[e.field]!;
        return this.fail(`${kindOf(o)} has no field ${e.field}`, e.span);
      }
      case "index": {
        const o = await this.eval(e.object, frame);
        const i = await this.eval(e.index, frame);
        if (typeof i !== "number" || !Number.isInteger(i)) return this.fail(`an index is a whole number, and this is ${kindOf(i)}`, e.index.span);
        if (Array.isArray(o) || typeof o === "string") {
          if (i < 0 || i >= o.length) return this.fail(`there is no item ${i}: ${Array.isArray(o) ? "the list" : "the text"} has ${o.length}`, e.index.span);
          return o[i]!;
        }
        return this.fail(`only a list or a text takes [ ], and this is ${kindOf(o)}`, e.span);
      }
      case "call":
        return this.callExpr(e, frame);
      case "unary": {
        const v = await this.eval(e.operand, frame);
        if (e.op === "not") return !truthy(v);
        if (typeof v !== "number") return this.fail(`- goes before a number, and this is ${kindOf(v)}`, e.span);
        return -v;
      }
      case "binary": {
        if (e.op === "and") return truthy(await this.eval(e.left, frame)) && truthy(await this.eval(e.right, frame));
        if (e.op === "or") return truthy(await this.eval(e.left, frame)) || truthy(await this.eval(e.right, frame));
        const a = await this.eval(e.left, frame);
        const b = await this.eval(e.right, frame);
        switch (e.op) {
          case "==":
            return equal(a, b);
          case "!=":
            return !equal(a, b);
          case "<":
          case "<=":
          case ">":
          case ">=": {
            if (!((typeof a === "number" && typeof b === "number") || (typeof a === "string" && typeof b === "string"))) this.fail(`${e.op} compares two numbers or two texts, not ${kindOf(a)} and ${kindOf(b)}`, e.span);
            const x = a as number | string;
            const y = b as number | string;
            return e.op === "<" ? x < y : e.op === "<=" ? x <= y : e.op === ">" ? x > y : x >= y;
          }
          default:
            return arithmetic(e.op, a, b, e.span);
        }
      }
      case "ask":
        return this.ask(e, frame);
      case "task":
        return this.task(e, frame);
    }
  }

  private async callExpr(e: Extract<Expr, { kind: "call" }>, frame: Frame): Promise<Value> {
    const f = this.functions.get(e.callee);
    if (f) {
      const args: Value[] = [];
      const spreads: (Spread | Unread | undefined)[] = [];
      for (const a of e.args) {
        args.push(await this.eval(a, frame));
        spreads.push(this.spreadIn(a, frame));
      }
      return this.call(f, args, e.span, undefined, spreads);
    }
    // a function of an included runbook: its main is named after the file
    const from = this.checked.imported.get(e.callee);
    if (from) {
      let c = this.children.get(from);
      if (!c) this.children.set(from, (c = this.child(this.checked.uses.get(from)!)));
      const args: Value[] = [];
      for (const a of e.args) args.push(await this.eval(a, frame));
      if (e.callee !== from) return c.invoke(e.callee, args, this.env, this.ws, e.span);
      return this.another(c, args, e.span, e.callee);
    }
    return this.builtin(e, frame);
  }

  /** Another runbook's main, called from a line of this one (as `name`): its start and end on screen, and its measures. */
  private async another(c: RunbookRunner, args: Value[], at: Span, name = c.name): Promise<Value> {
    const line = at.line;
    this.line = line;
    const tally: Tally = { n: 0, parent: tallies.getStore() };
    const started = performance.now();
    this.o.onEvent?.({ type: "call", phase: "start", line, name });
    try {
      const value = await tallies.run(tally, () => c.invoke("main", args, this.env, this.ws, at));
      this.o.onEvent?.({ type: "call", phase: "end", line, name, ms: Math.round(performance.now() - started) });
      return value;
    } catch (e) {
      if (!this.signal?.aborted) this.o.onEvent?.({ type: "call", phase: "end", line, name, ms: Math.round(performance.now() - started), error: (e as Error).message });
      throw e;
    } finally {
      // the inferences it made, added up: as an answer counted by runs, one call with none read "0 inferences 1"
      this.measure(line, "runbook", `${name}()`, { ms: Math.round(performance.now() - started), inferences: tally.n });
    }
  }

  /** Calls a function of the runbook: its own frame, over the declarations outside the functions. */
  private async call(f: Func, args: (Value | undefined)[], at: Span, given?: Map<string, Value>, spreads: (Spread | Unread | undefined)[] = []): Promise<Value> {
    if (++this.depth > MAX_DEPTH) this.fail(`${f.name}() called itself ${MAX_DEPTH} times deep: a loop with no end?`, at);
    this.o.debug?.enter(this.scope, { runbook: this.name, file: this.checked.program.file, name: f.name, line: f.span.line, col: f.span.col });
    try {
      const frame = new Frame(this.globals);
      for (const [i, p] of f.params.entries()) {
        const v = args[i] !== undefined ? args[i]! : given?.get(p.name) !== undefined ? given.get(p.name)! : p.default ? await this.eval(p.default, frame) : undefined;
        if (v === undefined) this.fail(`${f.name}() needs ${p.name}`, at);
        frame.define(p.name, { value: this.fit(v!, p.type, at), type: p.type, ...(spreads[i] && { spread: spreads[i] }) });
      }
      const done = await this.exec(f.body, frame);
      const value = done?.kind === "return" ? done.value : null;
      return f.returns.name === "void" ? null : this.fit(value, f.returns, done?.kind === "return" ? at : f.span);
    } finally {
      this.o.debug?.leave(this.scope);
      this.depth--;
    }
  }

  // ---------------------------------------------------------------- the marker

  /** A marker's text with the values it cites: $name stays in the text and its value goes apart; ${…} goes in place. */
  private async cite(parts: QuestionPart[], frame: Frame): Promise<{ text: string; vars: [string, string][] }> {
    let text = "";
    const vars: [string, string][] = [];
    for (const p of parts) {
      if ("text" in p) text += p.text;
      else if ("ref" in p) {
        text += `$${p.ref}`;
        if (!vars.some(([name]) => name === p.ref)) vars.push([p.ref, asText(await this.eval(p.expr, frame))]);
      } else text += show(await this.eval(p.inline, frame));
    }
    return { text, vars };
  }

  /**
   * The forced skills, as <skill> blocks: all of them with a task and with what env.model writes (a text, JSON); with
   * a decision of env.decide only the sections included `for decisions` (a whole skill made small models worse).
   */
  private skillsFor(token?: Token): string {
    const all = this.checked.skills;
    const chosen = !token || token.kind === "text" || token.kind === "json" ? all : all.filter((s) => s.decisions);
    return chosen.map((s) => skillBlock(s.name, s.text)).join("\n");
  }

  /**
   * A question to a model, as a marker or one of sample()'s (`sample`, at its temperature). When the runbook reads the
   * distribution behind an answer (p() of a variable), a question of yes or no or of a from list asks for the
   * logprobs of its first word, and the variable the answer goes into keeps it. With `orders n`, it is asked once in
   * each of n orders of its options (inOrders). A joint measurement gives its combinations in `o.joint`, and a
   * collapse the worlds that ended in `o.judge`.
   */
  private async ask(e: Ask, frame: Frame, o: AskWith = {}): Promise<Value> {
    let token = this.checked.tokens.get(e)!;
    const line = e.span.line;
    this.line = line;
    const cited = await this.cite(e.parts, frame);
    const question = cited.text;
    // a collapse's question also sees the decision superposed and what each world did
    const vars = [...cited.vars, ...(o.judge?.vars.filter(([n]) => !cited.vars.some(([m]) => m === n)) ?? [])];
    // from list: the options are its items, in an order drawn from the run's seed (the order of a list sways a
    // choice with no right answer: the lab saw a model choose by position); a joint measurement's combinations too
    let items: Value[] = [];
    if (o.joint) {
      const order = shuffled(o.joint.items.map((_, i) => i), this.chance.draw(this.name, e.span, this.scope));
      items = order.map((i) => o.joint!.items[i]!);
      token = { kind: "choice", options: order.map((i) => o.joint!.labels[i]!), joint: o.joint.names };
    } else if (e.from) {
      const list = await this.eval(e.from, frame);
      if (!Array.isArray(list) || !list.length) return this.fail(`from takes a list with something in it, and this is ${Array.isArray(list) ? "an empty list" : kindOf(list)}`, e.from.span);
      items = shuffled(list as Value[], this.chance.draw(this.name, e.span, this.scope));
      token = { kind: "choice", options: items.map(show) };
    } else if (o.judge) token = { kind: "option", labels: o.judge.labels };
    // an ex: line puts its value where the question cites one, in quotes, as the lab measured
    const examples = e.examples.map((x): [string, string] => [exampleQuestion(question, cited.vars[0]?.[0], x.input), x.answer]);
    const voters = e.voters?.map((v) => this.named(v, frame, e.span));
    const model = voters ? voters[0]! : e.model ? this.named(e.model, frame, e.span) : token.kind === "text" || token.kind === "json" ? this.model(e.span) : this.decider(e.span);
    // in t: the conversation as it is now, after what the question cites was read (a ${…} may have asked in it)
    const thread = e.thread && this.conversation(e.thread, frame);
    if (thread && model.startsWith(STACK)) return this.fail(stackInThread(model.slice(STACK.length), e.thread!.name), e.thread!.span);
    const skills = this.skillsFor(token);
    const temperature = o.temperature ?? this.env.temperature ?? 0;
    const shapeless = unspread(token);
    const joint = token.kind === "choice" && !!token.joint;
    // collapse's question in several orders: no more than the worlds that ended
    const k = o.judge ? Math.min(e.orders ?? 1, o.judge.labels.length) : (e.orders ?? 1);
    // a switch's answer goes into no variable: no p() reads it; in several orders, the distribution is theirs; a joint
    // measurement's options all begin alike
    const spreads = (this.checked.spreads || !!this.o.debug) && !o.sample && !shapeless && token.kind !== "option" && k === 1 && !joint && !voters;
    const a: Asking = { e, line, question, vars, examples, model, ...(skills && { skills }), temperature, spreads, ...(o.sample && { sample: o.sample }), ...(thread && { thread: { name: e.thread!.name, turns: spoken(thread.value as Turn[]) } }) };
    if (voters) return this.vote(a, token, items, voters, frame);
    if (k > 1) return this.inOrders(a, token, items, k, frame);
    const d = await this.once(a, token);
    let value = d.value;
    // a choice gives the item itself (a struct, a path, a combination), not its text
    if (token.kind === "choice" && typeof value === "string") value = items[token.options!.indexOf(value)] ?? value;
    const fallback = value === undefined && e.orElse !== undefined;
    if (fallback) value = await this.eval(e.orElse!, frame);
    // the distribution behind the answer; a choice's answers are its items
    let spread: Spread | Unread = shapeless ? { why: shapeless }
      : joint ? { why: JOINT_UNSPREAD }
      : o.sample ? { why: "it is one of sample()'s answers: p() of the list counts them" }
      : !spreads ? { why: "the runbook did not ask for its distribution" }
      : fallback ? { why: "the answer was the ?? value, not the model's" }
      : d.forced ? { why: "the answer was forced in the debugger, not a model's" }
      : model.startsWith(STACK) ? { why: "a stack answered it, and a stack gives no logprobs" }
      : (d.spread ?? { why: `${d.model} did not answer` });
    if ("probs" in spread && token.kind === "choice") {
      const options = token.options!;
      spread = { ...spread, probs: Object.fromEntries(Object.entries(spread.probs).map(([o, p]) => [keyOf(items[options.indexOf(o)] ?? o), p])) };
    }
    this.answered = { from: e, spread };
    const p = "probs" in spread && value !== undefined ? (spread.probs[keyOf(value)] ?? 0) : undefined;
    this.decided(a, token, d, value, { ...(fallback && { fallback }), ...(p !== undefined && "probs" in spread && { p, spread }), ...(spreads && "why" in spread && { unread: spread.why }) });
    if (value === undefined)
      this.fail(
        d.error
          ? `${d.model}: ${d.error}`
          : `${d.model} did not answer in the format asked (${formatOf(token)}), even when asked again; it said ${JSON.stringify(d.raw.trim().slice(0, 200))}. With ?? and a value after the marker, the runbook goes on with that value.`,
        e.span,
      );
    // the turn, as the runbook went on with it; a new list, so what a world of a superpose keeps is not changed
    if (thread) thread.value = [...(thread.value as Turn[]), { asked: d.asked, said: show(value!) }];
    return value!;
  }

  /** The variable that holds a thread's turns: of this function and, in a parallel foreach, of this item. */
  private conversation(t: NonNullable<Ask["thread"]>, frame: Frame): Slot {
    const where = frame.where(t.name);
    const slot = where?.find(t.name);
    if (slot?.type?.name !== "thread") return this.fail(`${t.name} is not a thread`, t.span);
    if (where!.item !== current.getStore()) return this.fail(`${t.name} is from outside the parallel foreach, whose items run at the same time: one conversation per item`, t.span);
    return slot;
  }

  /**
   * One request of a question (and its asking again): to a model, or to a stack. A model seen reasoning by itself in
   * this run gets room for it from the start on a short answer, think or not: in the cut of 32 it spends them
   * thinking, says nothing and is asked again (gpt-oss-20b on llama.cpp, 03/12/2026: 10 of 11 decisions paid two
   * requests, about 3.5 s each).
   */
  private async once(a: Asking, token: Token): Promise<Decision> {
    const cut = token.kind !== "text" && token.kind !== "json";
    const think = this.reasoners.has(a.model) && (a.e.think || cut) ? "own" : a.e.think ? "cot" : undefined;
    const request: AskRequest = { question: a.question, vars: a.vars, examples: a.examples, token, ...(a.thread?.turns.length && { turns: a.thread.turns }), ...(a.skills && { skills: a.skills }), ...(think && { think }) };
    const replayed = this.replay && this.replayedAnswer(a, request);
    const debug = this.o.debug;
    if (!debug) return replayed || this.asked(a, request);
    // the debugger sees the request built, and may hold the run before it is asked and with its answer: a person may
    // force the answer at either
    const marker = this.marker(a, request, !!replayed);
    const before = await debug.marker(this.scope, marker, "ask");
    if (before !== undefined) return this.forced(a, request, before);
    if (!replayed) await debug.real(this.scope, a.line, `a question to ${a.model}`);
    const d = replayed || (await this.asked(a, request));
    const after = await debug.marker(this.scope, { ...marker, answer: answerOf(d) }, "answered");
    return after !== undefined ? this.forced(a, request, after, d) : d;
  }

  /** A question asked of a model or a stack, with what it cost counted. */
  private async asked(a: Asking, request: AskRequest): Promise<Decision> {
    const d = a.model.startsWith(STACK) ? await this.askStack(a.model.slice(STACK.length), request, a.line) : await this.decideSeeded(request, a.model, a.e.span, a.temperature, a.spreads, a.vote?.voters);
    if (d.thought || d.thinkingTokens > 0) this.reasoners.add(a.model);
    this.inferred(1);
    if (d.fallbackOf) this.totals.fallbacks++;
    this.totals.inputTokens += d.inputTokens;
    this.totals.outputTokens += d.outputTokens;
    this.totals.costUsd += d.costUsd;
    return d;
  }

  /** A question as the debugger shows it: where its marker is, who is asked, and the messages the model gets. */
  private marker(a: Asking, request: AskRequest, replayed: boolean): DebugMarker {
    const source = this.checked.program.source;
    const before = source.slice(0, a.e.span.end);
    const messages = a.model.startsWith(STACK) ? [{ role: "user", content: stackPrompt(request) }] : askMessages(request).map((m) => ({ role: m.role, content: m.content }));
    return {
      runbook: this.name,
      file: this.checked.program.file,
      line: a.e.span.line,
      col: a.e.span.col,
      endLine: before.split("\n").length,
      endCol: a.e.span.end - before.lastIndexOf("\n"),
      question: a.question,
      token: request.token,
      model: a.model,
      messages,
      ...(replayed && { replayed: true }),
    };
  }

  /**
   * The answer a person forced in the debugger, read as a model's would be: in the place of asking, or of the answer
   * the model gave. A replay the run follows ends here: from here on, this run goes its own way.
   */
  private forced(a: Asking, request: AskRequest, text: string, over?: Decision): Decision {
    this.replay?.end(`the answer was forced in the debugger at line ${a.line}`, this.name, a.line, this.scope);
    const { error: _error, spread: _spread, replayed: _replayed, ...kept } = over ?? { model: a.model, ms: 0, retried: false, inputTokens: 0, outputTokens: 0, thinkingTokens: 0, costUsd: 0 };
    const asked = a.model.startsWith(STACK) ? stackPrompt(request) : askMessages(request).at(-1)!.content;
    return { ...kept, value: readAnswer(request.token, text)!, asked, raw: text, forced: over ? "over" : "instead" };
  }

  /**
   * The answer the run a replay follows got here, when it asked the same model the same message: given back, with no
   * request. The place's seeds go on counting as if it had asked, so the draws and seeds after it are the run's.
   */
  private replayedAnswer(a: Asking, request: AskRequest): Decision | undefined {
    const stack = a.model.startsWith(STACK);
    const asked = stack ? stackPrompt(request) : askMessages(request).at(-1)!.content;
    const step = this.replay!.take("decide", this.name, a.line, decideKey(a.model, historyOf(request.turns), asked), this.scope);
    if (step?.event.type !== "decide") return undefined;
    const e = step.event;
    const r = e.replay!;
    if (a.temperature > 0 && !stack) this.chance.seeds(this.name, a.e.span, this.scope);
    this.chance.seeded += e.seeds?.length ?? 0;
    if (r.reasoned) this.reasoners.add(a.model);
    return {
      ...(r.value !== undefined && { value: r.value }),
      asked,
      raw: "",
      model: e.model,
      ...(e.fallbackOf && { fallbackOf: e.fallbackOf }),
      ms: 0,
      retried: e.retried,
      ...(e.thought && { thought: true }),
      ...(request.think && { think: request.think }),
      inputTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      costUsd: 0,
      ...(e.seeds && { seeds: e.seeds }),
      ...(r.spread && { spread: r.spread }),
      ...(r.value === undefined && e.error && { error: e.error }),
      // a forced answer comes back as forced: the run it follows did not have it from a model
      ...(e.forced && { forced: e.forced }),
      replayed: true,
    };
  }

  /** A decision, where it is kept: the line's measures, the trace (with the exact message the model got) and the screen. */
  private decided(a: Asking, token: Token, d: Decision, value: Value | undefined, x: { fallback?: boolean; p?: number; spread?: Spread; unread?: string; order?: [number, number]; position?: number; vote?: [number, number] } = {}): void {
    const { line, question } = a;
    const history = historyOf(a.thread?.turns);
    // a joint measurement's answer as the model chose it: tipo: bug; urgente: yes
    const said = token.kind === "choice" && token.joint && typeof d.value === "string" && value !== undefined && !x.fallback ? d.value : undefined;
    // an answer a replay gave back, or one forced in the debugger, is not a new one: the line's measures keep only what
    // models answered
    if (!d.replayed && !d.forced) this.measure(line, token.kind === "json" ? shapeName(token) : token.kind, question, {
      ms: d.ms,
      inputTokens: d.inputTokens,
      outputTokens: d.outputTokens,
      costUsd: d.costUsd,
      answer: value === undefined ? "✕" : said ?? (token.kind === "text" ? "text" : token.kind === "json" ? (Array.isArray(value) ? `${value.length} items` : "1 object") : typeof value === "boolean" ? (value ? "yes" : "no") : show(value as Value)),
      retried: d.retried,
      default: x.fallback,
    });
    const why = d.error ?? (d.value === undefined ? `not in the format asked: ${JSON.stringify(d.raw.slice(0, 200))}` : undefined);
    const scalar = typeof value === "boolean" || typeof value === "number" || typeof value === "string";
    this.sink(line).record({
      type: "decide",
      token: token.kind === "json" ? `json ${shapeName(token)}` : token.kind,
      model: d.model,
      ...(d.fallbackOf && { fallbackOf: d.fallbackOf }),
      ms: d.ms,
      ...(said !== undefined ? { value: said } : scalar && token.kind !== "text" && { value: value as boolean | number | string }),
      ...(said === undefined && token.kind === "choice" && value !== undefined && !scalar && { value: show(value as Value) }),
      ...(token.kind === "text" && typeof value === "string" && { chars: value.length }),
      ...(token.kind === "json" && value !== undefined && value !== null && { items: Array.isArray(value) ? value.length : 1 }),
      retried: d.retried,
      ...(d.thought && { thought: true }),
      ...(d.think && { think: d.think }),
      ...(x.fallback && { default: true }),
      ...(a.temperature > 0 && { temperature: a.temperature }),
      ...(d.seeds && { seeds: d.seeds }),
      ...(a.sample && { sample: a.sample }),
      ...(x.order && { order: x.order }),
      ...(x.position !== undefined && { position: x.position }),
      ...(x.vote && { vote: x.vote }),
      ...(a.thread && { thread: a.thread.name, turns: a.thread.turns.length }),
      ...(x.p !== undefined && x.spread && { p: rounded(x.p), spread: Object.fromEntries(Object.entries(x.spread.probs).map(([k, p]) => [k, rounded(p)])), mass: rounded(x.spread.mass) }),
      ...(x.unread && { unread: x.unread }),
      // what a replay gives back in the place of asking: what was read from the answer, before a choice's item
      replay: { model: a.model, ...(d.value !== undefined && { value: d.value }), ...(d.spread && { spread: d.spread }), ...(this.reasoners.has(a.model) && { reasoned: true }), ...(history && { history }) },
      ...(d.replayed && { replayed: true }),
      ...(d.forced && { forced: d.forced }),
      ...(why && { error: why }),
      content: d.asked,
    });
    this.o.onEvent?.({
      type: "decide",
      line,
      question,
      token,
      model: d.model,
      ...(d.fallbackOf && { fallbackOf: d.fallbackOf }),
      ...(value !== undefined && { value: said ?? value }),
      ms: d.ms,
      retried: d.retried,
      ...(d.thought && { thought: true }),
      ...(d.think && { think: d.think }),
      ...(x.fallback && { default: true }),
      ...(x.p !== undefined && { p: x.p }),
      ...(a.sample && { sample: a.sample }),
      ...(x.order && { order: x.order }),
      ...(x.vote && { vote: x.vote }),
      ...(a.thread && { thread: { name: a.thread.name, turns: a.thread.turns.length } }),
      ...(d.replayed && { replayed: true }),
      ...(d.forced && { forced: d.forced }),
      ...(why && { error: why }),
    });
  }

  /**
   * A question asked in k orders of its options (`orders k`): order j is the first order turned by j·n/k places, so
   * with k = n each option is once in each place, as the rows of a Latin square (a from list's first order is drawn
   * from the seed; a switch's is its cases as written). Each order is a decision of its own, with the place its answer
   * had. The answer is the one most orders gave (a tie is drawn from the seed); when they disagreed, the place decided
   * some of them, and the trace says so. p() of the variable is the share of the orders that gave each answer.
   */
  private async inOrders(a: Asking, token: Token, items: Value[], k: number, frame: Frame): Promise<Value> {
    const { e, line } = a;
    const first = token.kind === "option" ? token.labels : token.kind === "choice" ? token.options! : [];
    const n = first.length;
    if (k > n) return this.fail(`orders ${k} of ${n} options: ${n} at most, each option once in each place`, e.span);
    const answers: (Value | undefined)[] = [];
    const said: (string | null)[] = [];
    const positions: (number | null)[] = [];
    for (let j = 0; j < k; j++) {
      const turn = Math.floor((j * n) / k);
      const turned = <T>(l: T[]): T[] => [...l.slice(turn), ...l.slice(0, turn)];
      const t: Token = token.kind === "option" ? { kind: "option", labels: turned(token.labels) } : { ...(token as Extract<Token, { kind: "choice" }>), options: turned(first) };
      const options = t.kind === "option" ? t.labels : (t as Extract<Token, { kind: "choice" }>).options!;
      const d = await this.once(a, t);
      const place = typeof d.value === "string" ? options.indexOf(d.value) : -1;
      const value = place < 0 ? d.value : t.kind === "choice" ? turned(items)[place] : d.value;
      answers.push(value);
      said.push(place < 0 ? null : options[place]!);
      positions.push(place < 0 ? null : place + 1);
      this.decided(a, t, d, value, { order: [j + 1, k], ...(place >= 0 && { position: place + 1 }) });
    }
    const answered = answers.filter((v): v is Value => v !== undefined);
    let value: Value | undefined;
    let tie = false;
    if (answered.length) {
      const counts = new Map<string, { v: Value; n: number }>();
      for (const v of answered) {
        const c = counts.get(keyOf(v));
        if (c) c.n++;
        else counts.set(keyOf(v), { v, n: 1 });
      }
      const most = Math.max(...[...counts.values()].map((c) => c.n));
      const top = [...counts.values()].filter((c) => c.n === most);
      tie = top.length > 1;
      // a tie is drawn from the seed, in a place of its own: the from list's order does not move with it
      value = (tie ? top[below(top.length, this.chance.tie(this.name, e.span, this.scope))]! : top[0]!).v;
    }
    const share = value === undefined ? 0 : answered.filter((v) => keyOf(v) === keyOf(value!)).length / k;
    const kept = value === undefined ? undefined : said[answers.findIndex((v) => v !== undefined && keyOf(v) === keyOf(value!))] ?? show(value);
    const fallback = value === undefined && e.orElse !== undefined;
    if (fallback) value = await this.eval(e.orElse!, frame);
    this.answered = { from: e, spread: answered.length ? { probs: shares(answered), mass: answered.length / k } : { why: "no order was answered" }, answers };
    this.sink(line).record({ type: "orders", orders: k, answers: said, positions, ...(value !== undefined && { value: kept ?? show(value) }), share: rounded(share), ...(tie && { tie: true }), ...(fallback && { default: true }) });
    this.o.onEvent?.({ type: "orders", line, question: a.question, orders: k, answers: said, ...(value !== undefined && { value: kept ?? show(value) }), share, ...(tie && { tie: true }), ...(fallback && { default: true }) });
    if (value === undefined) return this.fail(`${a.model} answered none of the ${k} orders in the format asked (${formatOf(token)}). With ?? and a value after the marker, the runbook goes on with that value.`, e.span);
    return value;
  }

  /**
   * A vote, ?[a, b, c]("…"): each model answers the question once, one after the other, as the orders and the samples
   * are asked; the answer is the one more than half of the models gave. A model that gives no answer in the format
   * abstains, and counts against a majority. With none, the ?? value ("?? ?forte(…)": when they disagree, a stronger
   * model answers); without it, the runbook stops at the line with the votes. p() of the variable is the share of the
   * votes the answer had.
   */
  private async vote(a: Asking, token: Token, items: Value[], voters: string[], frame: Frame): Promise<Value> {
    const { e, line } = a;
    const n = voters.length;
    const answers: (Value | undefined)[] = [];
    const said: (string | null)[] = [];
    const models: string[] = [];
    for (const [i, model] of voters.entries()) {
      const at: [number, number] = [i + 1, n];
      const v: Asking = { ...a, model, vote: { at, voters } };
      const d = await this.once(v, token);
      // a choice gives the item itself (a struct, a path, a combination), not its text
      const value = token.kind === "choice" && typeof d.value === "string" ? (items[token.options!.indexOf(d.value)] ?? d.value) : d.value;
      answers.push(value);
      said.push(value === undefined ? null : token.kind === "choice" && typeof d.value === "string" ? d.value : typeof value === "boolean" ? (value ? "yes" : "no") : show(value));
      models.push(d.model);
      this.decided(v, token, d, value, { vote: at });
    }
    const answered = answers.filter((v): v is Value => v !== undefined);
    const counts = new Map<string, { v: Value; n: number; said: string }>();
    for (const [i, v] of answers.entries()) {
      if (v === undefined) continue;
      const c = counts.get(keyOf(v));
      if (c) c.n++;
      else counts.set(keyOf(v), { v, n: 1, said: said[i]! });
    }
    const most = [...counts.values()].sort((x, y) => y.n - x.n)[0];
    // more than half of the models, not of the ones that answered: two of three, three of four
    const won = most && most.n * 2 > n ? most : undefined;
    let value = won?.v;
    const fallback = value === undefined && e.orElse !== undefined;
    // the vote is said before the ?? value is worked out: a stronger model asked there comes after it
    this.sink(line).record({ type: "vote", models, answers: said, ...(won && { value: won.said }), share: rounded(won ? won.n / n : 0), ...(fallback && { default: true }) });
    this.o.onEvent?.({ type: "vote", line, question: a.question, models, answers: said, ...(won && { value: won.said }), share: won ? won.n / n : 0, ...(fallback && { default: true }) });
    if (fallback) value = await this.eval(e.orElse!, frame);
    this.answered = { from: e, spread: answered.length ? { probs: shares(answered), mass: answered.length / n } : { why: "no model of the vote answered" }, answers };
    if (value === undefined) {
      const votes = models.map((m, i) => `${m} ${said[i] ?? "gave no answer"}`).join(", ");
      return this.fail(`no answer had a majority of the ${n} models (${votes}). With ?? after the marker, the runbook goes on: a value, or ?? ?strong("…"), a stronger model's answer.`, e.span);
    }
    return value;
  }

  /**
   * A question to a model. With a temperature above 0 the answer is sampled, and each request goes with a seed derived
   * from the run's (seeds()): where the server honors it (llama.cpp, vLLM, Ollama), the same seed gives the same
   * answer, and kli run --seed asks the same again. At 0 the answer does not depend on a seed, and none is sent.
   */
  private async decideSeeded(request: AskRequest, model: string, at: Span, temperature: number, logprobs: boolean, voting?: string[]): Promise<Decision> {
    const seeds = temperature > 0 ? this.chance.seeds(this.name, at, this.scope) : undefined;
    // in a vote, a model that is voting does not answer for another: it would vote twice
    const fallback = (this.env.fallback ?? cascade(this.o.config)).filter((m) => !voting?.includes(m));
    const d = await this.inSlot(model, () => decide(this.o.router, this.sink(at.line), request, { model, fallback, temperature, ...(seeds && { seeds }), ...(logprobs && { logprobs }), signal: this.signal }));
    this.chance.seeded += d.seeds?.length ?? 0;
    return d;
  }

  /** Inferences made: the run's, and those of the calls to other runbooks this one is in. */
  private inferred(n: number): void {
    this.totals.inferences += n;
    for (let t = tallies.getStore(); t; t = t.parent) t.n += n;
  }

  /**
   * A request to a model in a slot of its server: in a parallel foreach, it waits for one when the server answers as
   * many as it can at once (its "slots" in the config; 1 for a server without them and for a CLI, 4 for an API).
   */
  private inSlot<T>(model: string, work: () => Promise<T>): Promise<T> {
    const s = slotsOf(this.o.config, model);
    return s ? this.slots.in(s.server, s.slots, work, this.signal) : work();
  }

  /**
   * A ?( ) that a stack answers: the request goes to it as one message (the system line and the skills on top, the
   * ex: lines as examples in it: a stack takes a message, not turns), and its one answer is read as a model's. A new
   * stack each time, as each marker is an inference of its own; asked again in the same conversation when the answer
   * is not in the format.
   */
  private async askStack(name: string, r: AskRequest, line: number): Promise<Decision> {
    const prompt = stackPrompt(r);
    const runner = new StackRunner(this.o.router, this.sink(line), name, markerStack(this.o.config, name), { instructions: this.o.config.instructions, root: this.ws.root, passes: this.ws.passes, sources: this.o.config.sources });
    const d: Decision = { asked: prompt, raw: "", model: `stack ${name}`, ms: 0, retried: false, ...(r.think && { think: r.think }), inputTokens: 0, outputTokens: 0, thinkingTokens: 0, costUsd: 0 };
    const read = r.think === "cot" ? readReasoned : readAnswer;
    const send = async (text: string) => {
      const res = await runner.send(text, { signal: this.signal });
      d.ms += res.ms;
      d.inputTokens += res.inputTokens ?? 0;
      d.outputTokens += res.outputTokens ?? 0;
      d.costUsd += res.costUsd ?? 0;
      const out = res.outputs[0];
      if (!out || out.status !== "ok") throw new Error(out?.error ?? "the stack gave no answer");
      d.raw = out.text;
      return read(r.token, out.text);
    };
    try {
      let value = await send(prompt);
      if (value === undefined) {
        d.retried = true;
        value = await send(again(r));
      }
      if (value !== undefined) d.value = value;
    } catch (e) {
      if (this.signal?.aborted) throw e;
      d.error = (e as Error).message;
    } finally {
      await runner.close();
    }
    return d;
  }

  /**
   * A task: the model works in the folder with the tools (Kli's loop, or a CLI as an agent), with the runbook's
   * permission and no cap on steps or time (Esc stops it); its last message is the value. The values it cites go in
   * <var> blocks, as a question's do; the forced skills go in its system prompt, after the config's instructions.
   */
  private async task(e: Task, frame: Frame): Promise<Value> {
    const line = e.span.line;
    this.line = line;
    const { text, vars } = await this.cite(e.parts, frame);
    const model = e.model ? this.named(e.model, frame, e.span) : this.model(e.span);
    if (model.startsWith(STACK)) this.fail(`a task goes to one model, and ${model.slice(STACK.length)} is a stack: a stack answers questions, ?("…")`, e.span);
    const message = [...vars.map(([k, v]) => `<var name="${k}">${cutMiddle(v, VALUE_MAX)}</var>`), text].join("\n");
    // the run a replay follows gave the same model the same task here: its last message comes back, and what it
    // changed is in the folder already (the replay does not do it again)
    const step = this.replay?.take("task", this.name, line, `${model}\n${message}`, this.scope);
    if (step?.event.type === "task" && step.event.replay) {
      const t = step.event;
      const back = t.replay!;
      const files = t.changed ?? [];
      this.sink(line).record({ type: "task", model: t.model, ms: 0, steps: t.steps, ...(files.length && { changed: files }), chars: back.text.length, ...(t.fallbackOf && { fallbackOf: t.fallbackOf }), replay: back, replayed: true, content: message });
      this.world?.said.push(`Line ${line}, the task !("${text}") ended saying:\n${cutMiddle(back.text, WORLD_SAID)}`);
      this.o.onEvent?.({ type: "task", phase: "end", line, text, model: t.model, ...(t.fallbackOf && { fallbackOf: t.fallbackOf }), ms: 0, steps: t.steps, changed: files, replayed: true });
      return back.text;
    }
    await this.real(line, `a task for ${model}`);
    const instructions = [this.o.config.instructions, this.skillsFor()].filter(Boolean).join("\n\n");
    const session = new Session(this.o.router, this.sink(line), instructions || undefined, this.ws);
    session.model = model;
    const changed = new Set<string>();
    const started = performance.now();
    this.o.onEvent?.({ type: "task", phase: "start", line, text, model });
    let r;
    try {
      r = await this.inSlot(model, () => session.send(message, {
        signal: this.signal,
        fallback: this.env.fallback ?? cascade(this.o.config),
        onTool: (t) => {
          if (t.phase !== "end") return;
          const ok = t.result!.ok;
          if (ok && WRITES.has(t.call.name)) changed.add(/^\w+\((.*)\)$/.exec(t.label)?.[1] ?? t.label);
          this.o.onEvent?.({ type: "tool", line, label: t.label, ok, summary: t.result!.summary, inTask: true });
        },
      }));
    } catch (err) {
      if (this.signal?.aborted) throw err;
      const ms = Math.round(performance.now() - started);
      const why = (err as Error).message;
      this.sink(line).record({ type: "task", model, ms, steps: 0, error: why, content: message });
      this.o.onEvent?.({ type: "task", phase: "end", line, text, model, ms, steps: 0, error: why });
      this.measure(line, "task", text, { ms, answer: "✕" });
      return this.fail(`${model}: ${why}`, e.span);
    }
    const ms = Math.round(performance.now() - started);
    this.measure(line, "task", text, { ms, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd, answer: changed.size ? "changed files" : "no change" });
    this.inferred(r.steps);
    this.totals.inputTokens += r.inputTokens ?? 0;
    this.totals.outputTokens += r.outputTokens ?? 0;
    this.totals.costUsd += r.costUsd ?? 0;
    const files = [...changed];
    // the fallback answered the task's last step: the model asked is said with it
    const fallbackOf = r.fallback && (r.fallback.failed[0]?.provider ?? r.fallback.from);
    if (fallbackOf) this.totals.fallbacks++;
    this.sink(line).record({ type: "task", model: r.ref, ms, steps: r.steps, ...(files.length && { changed: files }), chars: r.text.length, ...(fallbackOf && { fallbackOf }), replay: { model, text: r.text }, ...(r.notice && { error: r.notice }), content: message });
    this.world?.said.push(`Line ${line}, the task !("${text}") ended saying:\n${cutMiddle(r.text, WORLD_SAID)}`);
    this.o.onEvent?.({ type: "task", phase: "end", line, text, model: r.ref, ...(fallbackOf && { fallbackOf }), ms, steps: r.steps, changed: files, ...(r.notice && { error: r.notice }) });
    return r.text;
  }

  /** The model of a ?name("…") or a !name("…"): a model variable. */
  private named(name: string, frame: Frame, at: Span): string {
    const slot = frame.find(name) ?? this.globals.find(name);
    if (!slot || typeof slot.value !== "string") return this.fail(`${name} has no model`, at);
    return slot.value;
  }

  // ---------------------------------------------------------------- Kli's functions

  /** A Kli function's call, in the trace and on screen; `replay`: what a replay gives back of one that changes the folder. */
  private tool(name: string, label: string, result: ToolResult, ms: number, at: Span, replay?: ReplayEffect): void {
    this.sink(at.line).record({ type: "tool", name, detail: label, ok: result.ok, ms, summary: result.summary, ...(replay && { replay }) });
    this.o.onEvent?.({ type: "tool", line: at.line, label, ok: result.ok, summary: result.summary });
    if (!result.ok) this.fail(`${label}: ${result.output}`, at);
  }

  /**
   * A function that changes the folder (write, append, bash, check) at the step where the run a replay follows called
   * it with the same (`key`): what it gave back, without doing it again; undefined to do it now.
   */
  private replayedEffect(name: string, label: string, key: string, at: Span): ReplayEffect | undefined {
    const step = this.replay?.take("tool", this.name, at.line, `${name}\n${key}`, this.scope);
    if (step?.event.type !== "tool" || !step.event.replay) return undefined;
    const t = step.event;
    this.sink(at.line).record({ type: "tool", name, detail: label, ok: true, ms: 0, summary: t.summary, replay: t.replay!, replayed: true });
    this.o.onEvent?.({ type: "tool", line: at.line, label, ok: true, summary: t.summary, replayed: true });
    return t.replay!;
  }

  /**
   * A step the replay did not give back runs now, for real: a debugger going back in time, whose run went another way
   * here, stops before it.
   */
  private async real(line: number, what: string): Promise<void> {
    await this.o.debug?.real(this.scope, line, what);
  }

  /** A function that changes the folder, given back by a replay; else, before it runs, what a debugger may stop at. */
  private async effect(name: string, label: string, key: string, at: Span): Promise<ReplayEffect | undefined> {
    const back = this.replayedEffect(name, label, key, at);
    if (!back) await this.real(at.line, label);
    return back;
  }

  /** The pulse the run a replay follows took here, of the same source and time: given back, without fetching it again. */
  private replayedPulse(source: string, asked: string | undefined, at: Span): Extract<StoredEvent, { type: "pulse" }> | undefined {
    const step = this.replay?.take("pulse", this.name, at.line, `${source}\n${asked ?? ""}`, this.scope);
    if (step?.event.type !== "pulse") return undefined;
    const { ts: _ts, session: _session, stack: _stack, node: _node, runbook: _runbook, line: _line, rescue: _rescue, ...pulse } = step.event;
    this.sink(at.line).record({ ...(pulse as TraceEvent), ms: 0, replayed: true } as TraceEvent);
    const e = step.event;
    const summary = "failed" in e ? `${e.failed} · the ?? decides` : `${"url" in e ? "from the physical source" : "uri" in e ? `pulse ${e.index}` : "from this machine's generator"} · ${e.output.slice(0, 16)}…`;
    this.o.onEvent?.({ type: "tool", line: at.line, label: `Pulse(${source})`, ok: !("failed" in e), summary, replayed: true });
    return e;
  }

  /**
   * pulse("nist") (its latest pulse, or the first from a time on), pulse("lab") (a physical source of the config's),
   * pulse("system") (this machine's generator): a seed, with the pulse in the trace. A source that gives none (not in
   * the config, not healthy, not answering, an answer that is not a seed) stops the runbook at its line; with a ??
   * after the pulse(), the value after it takes its place, said on screen and in the trace. A mistake of the runbook's
   * own (a time for a source that has none, a time that is not one) stops it either way.
   */
  private async pulse(e: Extract<Expr, { kind: "call" }>, frame: Frame, source: string, time: string | undefined): Promise<Value> {
    const at = e.span;
    if (time !== undefined && source !== "nist") return this.fail(timeless(source), e.args[1]!.span);
    const from = time === undefined ? undefined : zonedTime(time);
    if (time !== undefined && !from) return this.fail(`pulse()'s time is ${ZONED_FORMAT}, not "${time}"`, e.args[1]!.span);
    const label = `Pulse(${source})`;
    const back = this.replayedPulse(source, time, at);
    let failed: string;
    if (back && !("failed" in back)) return "url" in back ? physicalSeed(back) : "uri" in back ? pulseSeed(back as unknown as Pulse) : back.output;
    if (back && "failed" in back) failed = back.failed;
    else {
      const started = performance.now();
      const ms = () => Math.round(performance.now() - started);
      let url: string | undefined;
      if (source !== "nist" && source !== SYSTEM)
        try {
          url = entropySource(this.o.config, source).url;
        } catch (err) {
          if (!e.orElse) return this.fail((err as Error).message, e.args[0]!.span);
        }
      await this.real(at.line, label);
      if (source === SYSTEM) {
        // this machine's generator: private, as a physical source, and always there
        const output = newSeed();
        this.sink(at.line).record({ type: "pulse", source: SYSTEM, output, ms: ms() });
        this.o.onEvent?.({ type: "tool", line: at.line, label, ok: true, summary: `from this machine's generator · ${output.slice(0, 16)}…` });
        return output;
      }
      try {
        if (source !== "nist" && url === undefined) throw new EntropyError(`there is no source ${source} in the config's "entropy"`);
        if (url !== undefined) {
          // a physical source of the config's: its bytes now, with its health and its tests in the trace
          const p = await physicalPulse(source, url, { signal: this.signal });
          this.sink(at.line).record({ type: "pulse", ...p, ms: ms() });
          this.o.onEvent?.({ type: "tool", line: at.line, label, ok: true, summary: `healthy · ${qualityLine(p.quality)} · ${p.output.slice(0, 16)}…` });
          return physicalSeed(p);
        }
        // a seed anyone can check afterwards: NIST's pulse, checked, whole in the trace
        const p = await nistPulse(from, { signal: this.signal, onWait: (f) => this.o.onEvent?.({ type: "tool", line: at.line, label, ok: true, summary: `waits for the pulse of ${shownTime(f)}: NIST gives it about a minute later` }) });
        this.sink(at.line).record({ type: "pulse", ...p, ms: ms(), ...(time !== undefined && { asked: time }) });
        this.o.onEvent?.({ type: "tool", line: at.line, label, ok: true, summary: `pulse ${p.index} of ${shownTime(new Date(p.time))} · checked · ${p.output.slice(0, 16)}…` });
        return pulseSeed(p);
      } catch (err) {
        if (this.signal?.aborted || !(err instanceof EntropyError)) throw err;
        if (!e.orElse) return this.fail(`pulse(): ${err.message}`, at);
        failed = err.message;
      }
      this.sink(at.line).record({ type: "pulse", source, failed, ...(time !== undefined && { asked: time }), ms: ms() });
      this.o.onEvent?.({ type: "tool", line: at.line, label, ok: false, summary: `${failed} · the ?? decides` });
    }
    if (!e.orElse) return this.fail(`pulse(): ${failed}`, at);
    return this.eval(e.orElse, frame);
  }

  private async builtin(e: Extract<Expr, { kind: "call" }>, frame: Frame): Promise<Value> {
    const at = e.span;
    if (e.callee === "sample") return this.sample(e, frame);
    if (e.callee === "p" || e.callee === "entropy" || e.callee === "minentropy") return this.uncertainty(e, frame);
    // what goes into a command goes in shell quotes: a value a model wrote never becomes another command
    if (e.callee === "bash" && e.args[0]?.kind === "text") {
      let command = "";
      for (const p of e.args[0].parts) command += typeof p === "string" ? p : shellQuote(show(await this.eval(p, frame)));
      return this.bash(command, at);
    }
    const args: Value[] = [];
    for (const a of e.args) args.push(await this.eval(a, frame));
    const text = (i: number, what: string): string => {
      const v = args[i];
      if (typeof v !== "string") return this.fail(`${e.callee}()'s ${what} is a text, and this is ${kindOf(v ?? null)}`, e.args[i]?.span ?? at);
      return v;
    };
    const started = performance.now();
    const ms = () => Math.round(performance.now() - started);
    switch (e.callee) {
      case "read": {
        const path = text(0, "path");
        const r = await this.ws.readText(path, this.signal);
        this.tool("Read", `Read(${path})`, r.result, ms(), at);
        return r.text!;
      }
      case "write":
      case "append": {
        const path = text(0, "path");
        const content = show(args[1] ?? null);
        const label = `${e.callee === "append" ? "Append" : "Write"}(${path})`;
        // what was written goes into what it is called with by its SHA-256: a replay gives back only the same
        const key = `${label}\n${createHash("sha256").update(content).digest("hex")}`;
        if (await this.effect("Write", label, key, at)) return null;
        const r = await this.ws.writeText(path, content, e.callee === "append", this.signal);
        this.tool("Write", label, r, ms(), at, { key });
        return null;
      }
      case "glob": {
        const pattern = text(0, "pattern");
        const r = await this.ws.files(pattern, this.signal);
        this.tool("Glob", `Glob(${pattern})`, r.result, ms(), at);
        return r.paths!;
      }
      case "grep": {
        const pattern = text(0, "text");
        const where = args[1] === undefined ? "." : text(1, "place");
        const max = args[2] === undefined ? 100 : args[2];
        if (typeof max !== "number" || max < 1) return this.fail("grep()'s third argument is how many lines, at most", at);
        const r = await this.ws.search(pattern, where, max, this.signal);
        this.tool("Grep", `Grep(${pattern})`, r.result, ms(), at);
        return r.lines!;
      }
      case "bash":
        return this.bash(text(0, "command"), at);
      case "check":
        return this.check(at);
      case "solve":
        return this.solve(args, e);
      case "print": {
        const out = show(args[0] ?? null);
        this.sink(at.line).record({ type: "print", content: out });
        this.world?.said.push(`Line ${at.line} printed: ${cutMiddle(out, WORLD_SAID)}`);
        this.o.onEvent?.({ type: "print", line: at.line, text: out });
        return null;
      }
      case "json": {
        try {
          return JSON.parse(text(0, "text")) as Value;
        } catch (err) {
          return this.fail(`json(): ${(err as Error).message}`, at);
        }
      }
      case "len": {
        const v = args[0];
        if (Array.isArray(v) || typeof v === "string") return v.length;
        return this.fail(`len() measures a list or a text, and this is ${kindOf(v ?? null)}`, at);
      }
      case "split":
        return text(0, "text").split(text(1, "separator"));
      case "join": {
        const list = args[0];
        if (!Array.isArray(list)) return this.fail(`join()'s first argument is a list, and this is ${kindOf(list ?? null)}`, at);
        return list.map(show).join(text(1, "separator"));
      }
      case "sleep": {
        const wait = args[0];
        if (typeof wait !== "number" || wait < 0) return this.fail("sleep() takes a duration: sleep(10s), sleep(5min)", at);
        // the run a replay follows waited here and went on: the wait happened already
        if (this.replay?.following(this.scope)) return null;
        const signal = this.signal;
        await new Promise<void>((done, stop) => {
          const abort = () => {
            clearTimeout(timer);
            stop(new Error("interrupted"));
          };
          const timer = setTimeout(() => {
            signal?.removeEventListener("abort", abort);
            done();
          }, wait);
          signal?.addEventListener("abort", abort, { once: true });
        });
        return null;
      }
      case "stack":
        return this.stack(text(0, "name"), at);
      case "runbooks": {
        // with a pattern, the runbooks it matches; without, the ones there are to run by name
        if (args[0] === undefined) return listRunbooks(this.home).map((r) => relative(this.ws.root, r.path).startsWith("..") ? r.path : relative(this.ws.root, r.path));
        const pattern = text(0, "pattern");
        const r = await this.ws.files(pattern, this.signal);
        this.tool("Glob", `Glob(${pattern})`, r.result, ms(), at);
        return r.paths!.filter(isRunbookFile);
      }
      case "run":
        return this.runFile(text(0, "path"), args.slice(1), at);
      // the draws: each from the run's master seed, by its place in the runbook and how many times the place drew
      case "random":
        return this.chance.draw(this.name, at, this.scope)();
      case "pick": {
        const list = args[0];
        if (!Array.isArray(list) || !list.length) return this.fail(`pick() takes a list with something in it, and this is ${Array.isArray(list) ? "an empty list" : kindOf(list ?? null)}`, e.args[0]?.span ?? at);
        return list[below(list.length, this.chance.draw(this.name, at, this.scope))]!;
      }
      case "shuffle": {
        const list = args[0];
        if (!Array.isArray(list)) return this.fail(`shuffle() takes a list, and this is ${kindOf(list ?? null)}`, e.args[0]?.span ?? at);
        return shuffled(list, this.chance.draw(this.name, at, this.scope));
      }
      case "chi2":
        return this.chi2(args, e);
      case "analyze":
        return this.analyze(args, e);
      case "round": {
        const [x, digits = 0] = args;
        if (typeof x !== "number") return this.fail(`round() takes a number, and this is ${kindOf(x ?? null)}`, e.args[0]!.span);
        if (typeof digits !== "number" || !Number.isInteger(digits) || digits < 0 || digits > 15) return this.fail("round()'s second argument is how many digits after the point, 0 to 15", e.args[1]!.span);
        const k = 10 ** digits;
        return Math.round(x * k) / k;
      }
      case "pulse":
        return this.pulse(e, frame, text(0, "source"), args[1] === undefined ? undefined : text(1, "time"));
      case "now": {
        const d = new Date();
        const p = (n: number) => String(n).padStart(2, "0");
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
      }
    }
    return this.fail(`${e.callee}() is not one of Kli's functions`, at);
  }

  /** The distribution a value comes with: an answer's, as the question gave it, or a variable's, which kept one. */
  private spreadIn(e: Expr, frame: Frame): Spread | Unread | undefined {
    if (e.kind === "ask") return this.answered?.from === e ? this.answered.spread : undefined;
    if (e.kind === "name") return (frame.find(e.name) ?? this.globals.find(e.name))?.spread;
    return undefined;
  }

  /**
   * sample(?("…"), n): the same question asked n times, one after the other (a server that batches requests answers
   * differently), each with a seed of its own from the run's; at the runbook's temperature, or at 1 when it has none:
   * the model's own distribution, the one its logprobs give. The answers, in order.
   */
  private async sample(e: Extract<Expr, { kind: "call" }>, frame: Frame): Promise<Value> {
    const q = e.args[0] as Ask;
    const n = await this.eval(e.args[1]!, frame);
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1) return this.fail(`sample() asks a question 1 or more times, and this is ${show(n)}`, e.args[1]!.span);
    const t = this.env.temperature ?? 0;
    const out: Value[] = [];
    for (let i = 1; i <= n; i++) out.push(await this.ask(q, frame, { temperature: t > 0 ? t : 1, sample: [i, n] }));
    return out;
  }

  /**
   * p(x), entropy(x), minentropy(x). Of a list (samples), the share of each answer in it, and p is the share of the
   * one that came most. Of a variable a question answered, the distribution behind its answer, and p is its answer's.
   */
  private async uncertainty(e: Extract<Expr, { kind: "call" }>, frame: Frame): Promise<Value> {
    const f = e.callee;
    const a = e.args[0]!;
    const slot = a.kind === "name" ? (frame.find(a.name) ?? this.globals.find(a.name)) : undefined;
    const value = slot ? slot.value : await this.eval(a, frame);
    let probs: Record<string, number>;
    let p: number;
    if (Array.isArray(value)) {
      if (!value.length) return this.fail(`${f}() of an empty list: there is no answer to count`, a.span);
      probs = shares(value);
      p = Math.max(...Object.values(probs));
    } else {
      const spread = slot?.spread;
      if (!spread || !("probs" in spread)) {
        const why = a.kind !== "name" ? "it takes a variable a question answered, or a list" : spread ? spread.why : `${a.name} did not get its value from a question`;
        return this.fail(`${f}(${a.kind === "name" ? a.name : "…"}): ${why}. Sample the question to measure it: list<${typeof value === "boolean" ? "bool" : "text"}> r = sample(?("…"), 20); ${f}(r)`, a.span);
      }
      probs = spread.probs;
      p = probs[keyOf(value)] ?? 0;
    }
    const all = Object.values(probs);
    return f === "p" ? p : f === "entropy" ? entropy(all) : minEntropy(all);
  }

  /**
   * analyze(d, results): the results of a design's runs (one each, in the order of d: yes or no, or numbers) by factor
   * and by pair of levels. The report in markdown where the place wants a text, the numbers elsewhere; the trace keeps
   * the numbers either way.
   */
  private analyze(args: Value[], e: Extract<Expr, { kind: "call" }>): Value {
    const [cases, results] = args;
    const shown = (x: Expr) => this.checked.program.source.slice(x.span.start, x.span.end);
    const [dName, rName] = [shown(e.args[0]!), shown(e.args[1]!)];
    if (!Array.isArray(cases) || !cases.length) return this.fail(`analyze() takes a design's cases, and ${dName} is ${Array.isArray(cases) ? "an empty list" : kindOf(cases ?? null)}`, e.args[0]!.span);
    if (!Array.isArray(results)) return this.fail(`analyze() measures a list with a result per run, and ${rName} is ${kindOf(results ?? null)}`, e.args[1]!.span);
    if (results.length !== cases.length) return this.fail(`analyze() takes a result per run of ${dName}: it has ${cases.length} runs, and ${rName} has ${results.length}`, e.args[1]!.span);
    const kind = results.every((r) => typeof r === "boolean") ? "rate" : results.every((r) => typeof r === "number") ? "mean" : undefined;
    if (!kind) return this.fail(`analyze() measures yes or no (a rate) or numbers (a mean), all of one kind, and ${rName} has ${[...new Set(results.map((r) => kindOf(r)))].join(" and ")}`, e.args[1]!.span);
    const rows: Row[] = [];
    for (const c of cases) {
      if (!c || typeof c !== "object" || Array.isArray(c)) return this.fail(`analyze() takes a design's cases, and ${dName} has ${kindOf(c)}`, e.args[0]!.span);
      rows.push({ levels: Object.fromEntries(Object.entries(c).filter(([k]) => k !== "case" && k !== "repeat").map(([k, v]) => [k, levelText(v)])), result: 0 });
    }
    results.forEach((r, i) => (rows[i]!.result = typeof r === "boolean" ? (r ? 1 : 0) : (r as number)));
    // the design's own levels, in the order declared; cases that came another way, in the order they first appear
    const meta = this.designed.get(cases);
    const factors = meta?.factors ?? Object.keys(rows[0]!.levels).map((name) => ({ name, levels: [...new Set(rows.map((r) => r.levels[name]!))] }));
    const a = analyse(rows, factors, kind, { result: rName, ...(meta && { design: { name: meta.name, how: meta.how, cases: meta.cases, repeat: meta.repeat } }) });
    const numbers = JSON.parse(JSON.stringify(a)) as Value;
    const line = e.span.line;
    this.sink(line).record({ type: "analysis", ...a });
    this.o.onEvent?.({
      type: "analysis",
      line,
      result: rName,
      ...(meta && { design: meta.name }),
      kind,
      runs: a.whole.n,
      value: a.whole.value,
      ...(a.whole.lo !== undefined && { lo: a.whole.lo, hi: a.whole.hi }),
      tests: a.factors.flatMap((f): [string, number][] => (f.test ? [[f.name, f.test.p]] : [])),
      apart: a.pairs.apart.length,
      examined: a.pairs.examined,
    });
    return this.checked.analyses.get(e) === "text" ? report(a) : numbers;
  }

  /**
   * chi2(list, categories): the p-value of Pearson's χ² of the list's answers against equal shares of the categories
   * (the answers a question could give: [1, 2, 3, 4, 5, 6] for a die). Without them, the answers that came, and yes
   * and no both for a list of yes or no. An answer that is not a category stops: it would be counted nowhere.
   */
  private chi2(args: Value[], e: Extract<Expr, { kind: "call" }>): Value {
    const [list, given] = args;
    if (!Array.isArray(list) || !list.length) return this.fail(`chi2() counts a list of answers, and this is ${Array.isArray(list) ? "an empty list" : kindOf(list ?? null)}`, e.args[0]!.span);
    if (given !== undefined && !Array.isArray(given)) return this.fail(`chi2()'s categories are a list, and this is ${kindOf(given)}`, e.args[1]!.span);
    const categories = given ? [...new Set(given.map(keyOf))] : [...new Set([...(list.every((v) => typeof v === "boolean") ? ["yes", "no"] : []), ...list.map(keyOf)])];
    if (categories.length < 2) return this.fail(`chi2() compares 2 or more categories, and ${given ? "the list of categories has" : "the answers have"} ${categories.length === 1 ? `only ${categories[0]}` : "none"}: give the ones the answers could be, chi2(r, [1, 2, 3, 4, 5, 6])`, e.args[given ? 1 : 0]!.span);
    const counts = new Map(categories.map((c) => [c, 0]));
    for (const v of list) {
      const k = keyOf(v);
      if (!counts.has(k)) return this.fail(`chi2(): the answer ${show(v)} is not one of the categories (${categories.join(", ")})`, e.args[0]!.span);
      counts.set(k, counts.get(k)! + 1);
    }
    return chiSquare([...counts.values()]).p;
  }

  /**
   * run(path, args…): a runbook decided as it runs (a model may have chosen it). It is read with the folder's
   * permission, checked as kli run checks one, and its main gets the arguments in order; its problems stop this line.
   */
  private async runFile(path: string, args: Value[], at: Span): Promise<Value> {
    let c = this.children.get(`run:${path}`);
    if (!c) {
      if (!isRunbookFile(path)) return this.fail(`run() takes a runbook, a file that ends in .runbook or .rb: ${path}`, at);
      const r = await this.ws.readText(path, this.signal);
      this.tool("Read", `Read(${path})`, r.result, 0, at);
      const file = resolve(this.ws.root, path);
      let checked: Checked;
      try {
        checked = checkRunbook(parseRunbook(r.text!, file), this.o.check?.resolve, this.o.check?.options);
      } catch (e) {
        if (e instanceof RunbookError) return this.fail(`${path}${e.at ? `:${e.at.line}` : ""}: ${e.message}`, at);
        throw e;
      }
      const problem = checked.errors[0];
      if (problem) return this.fail(`${path}${problem.at ? `:${problem.at.line}` : ""}: ${problem.message}${checked.errors.length > 1 ? ` (and ${checked.errors.length - 1} more: kli run --dry ${path})` : ""}`, at);
      if (!checked.main) return this.fail(`${path} has no main()`, at);
      this.children.set(`run:${path}`, (c = this.child(checked)));
    }
    const main = c.checked.main!;
    if (args.length > main.params.length) return this.fail(`${c.name}'s main() takes ${main.params.length} argument${main.params.length === 1 ? "" : "s"}, not ${args.length}`, at);
    return this.another(c, args, at);
  }

  /**
   * check(): the project's own check, the command Kli finds in its files (`.kli/write.json`, a package.json's test
   * script, go.mod…), never one from the text or from a model. It runs as a stack's one node that writes has it run in
   * the folder: without asking, in the fence around the folder, for up to 10 minutes (Esc stops it). Plan mode runs
   * only what reads.
   */
  private async check(at: Span): Promise<Value> {
    if (this.ws.mode === "plan") return this.fail("check() runs the project's tests, and plan mode only runs commands that read", at);
    let found: Awaited<ReturnType<typeof projectCheck>>;
    try {
      found = await projectCheck(this.ws.root);
    } catch (e) {
      return this.fail(`check(): ${(e as Error).message}`, at);
    }
    if (!found.command) return this.fail(`check(): ${found.why}`, at);
    const label = `Check(${found.command.length > 80 ? found.command.slice(0, 79) + "…" : found.command})`;
    const back = await this.effect("Check", label, found.command, at);
    if (back) return { code: back.code ?? null, out: back.out ?? "" };
    const r = await runIn(found.root, found.command, this.signal, found.fence instanceof Fence ? found.fence : undefined);
    const n = r.output ? r.output.split("\n").length : 0;
    const summary = `${r.code === null ? "stopped" : `exit ${r.code}`} · ${n} line${n === 1 ? "" : "s"}`;
    // one the stop cut in the middle is not done: a replay runs it again
    this.tool("Check", label, { ok: r.ok || !this.signal?.aborted, output: "Stopped: the person stopped this turn.", summary }, r.ms, at, { key: found.command, code: r.code, out: r.output });
    return { code: r.code, out: r.output };
  }

  /**
   * solve(name, problem, limit?): the config's solver by name, without asking, in a fence where it writes only in the
   * temporary folders (solve.ts), with the problem, a seed of the run's for its ties (the first 31 bits of
   * "seed:<runbook>:<line>:<column>:<k>:0", as a question's first request) and the limit. Its answer is read by the
   * contract; the contract's fields the place's struct has and the solver left out (no solution when infeasible) hold
   * their zero. Plan mode runs it only in a fence, where it cannot write.
   */
  private async solve(args: Value[], e: Extract<Expr, { kind: "call" }>): Promise<Value> {
    const at = e.span;
    const name = args[0];
    if (typeof name !== "string") return this.fail(`solve()'s first argument is the name of a solver, and this is ${kindOf(name ?? null)}`, e.args[0]!.span);
    let solver: SolverConfig;
    try {
      solver = solverOf(this.o.config, name);
    } catch (err) {
      return this.fail((err as Error).message, e.args[0]!.span);
    }
    const limit = args[2];
    if (limit !== undefined && (typeof limit !== "number" || limit <= 0)) return this.fail("solve()'s third argument is the solver's time limit, as 30s or 5min", e.args[2]!.span);
    const fence = solverFence();
    if (this.ws.mode === "plan" && !(fence instanceof Fence)) return this.fail(`solve() would run ${name} without a fence here (${fence.none}), and plan mode only runs what cannot write`, at);
    const seed = this.chance.seeds(this.name, at, this.scope)();
    this.chance.seeded++;
    const input: SolveInput = { problem: args[1] ?? null, seed, ...(limit !== undefined && { limit: Math.round(limit) }) };
    const sent = JSON.stringify(input);
    // the run a replay follows sent the same to the same solver here: what it answered comes back
    const step = this.replay?.take("solve", this.name, at.line, `${name}\n${sent}`, this.scope);
    const back = step?.event.type === "solve" ? step.event : undefined;
    if (!back) await this.real(at.line, `Solve(${name})`);
    const r: SolverRun = back ? { code: back.code, out: back.output, err: back.errors ?? "", ms: 0 } : await runSolver(solver.command, sent, fence instanceof Fence ? fence : undefined, this.signal);
    if (this.signal?.aborted) throw new Error("interrupted");
    const read = r.code === 0 ? readSolution(r.out) : { problem: `${name} ${solverFailed(r)}` };
    const value = "value" in read ? read.value : undefined;
    const objective = typeof value?.objective === "number" ? value.objective : undefined;
    this.sink(at.line).record({
      type: "solve",
      solver: name,
      command: solver.command,
      fence: fence instanceof Fence ? fence.describe("the temporary folders") : `none: ${fence.none}`,
      seed,
      ...(limit !== undefined && { limit: input.limit }),
      code: r.code,
      ms: r.ms,
      ...(value && { status: value.status as string }),
      ...(objective !== undefined && { objective }),
      ...("problem" in read && { error: read.problem }),
      input: sent,
      output: r.out,
      ...(r.err.trim() && { errors: cutMiddle(r.err.trim(), 4000) }),
      ...(back && { replayed: true }),
    });
    const took = `${(r.ms / 1000).toFixed(1)}s`;
    this.o.onEvent?.({ type: "tool", line: at.line, label: `Solve(${name})`, ok: !!value, summary: value ? `${value.status}${objective !== undefined ? ` · objective ${show(objective)}` : ""} · seed ${seed} · ${took}` : `failed · ${took}` });
    if (!value) return this.fail(`solve("${name}"): ${"problem" in read ? read.problem : ""}`, at);
    // the contract's fields that come only with some statuses: the ones the place's struct has, at their zero
    const place = this.checked.solves.get(e);
    if (place?.name === "struct")
      for (const f of this.checked.structs.get(place.struct!)?.fields ?? []) if (SOMETIMES.includes(f.name) && !(f.name in value)) value[f.name] = zero(f.type, this.checked.structs);
    return value;
  }

  private async bash(command: string, at: Span): Promise<Value> {
    const label = `Bash(${command.length > 80 ? command.slice(0, 79) + "…" : command})`;
    const back = await this.effect("Bash", label, command, at);
    if (back) return { code: back.code ?? null, out: back.out ?? "" };
    const started = performance.now();
    const r = await this.ws.command(command, this.signal);
    this.tool("Bash", label, r.result, Math.round(performance.now() - started), at, { key: command, code: r.code, out: r.out });
    return { code: r.code, out: r.out };
  }
}

/**
 * A question as a stack gets it: one message, with the system line and the skills on top and the ex: lines as
 * examples in it (a stack takes a message, not turns). What it got, and what a replay compares.
 */
function stackPrompt(r: AskRequest): string {
  const messages = askMessages(r);
  const examples = r.examples.map(([q, a]) => `<example>\n<question>${q}</question>\n<answer>${a}</answer>\n</example>`);
  return [messages[0]!.content, ...examples, messages.at(-1)!.content].join("\n\n");
}

/** What a declared variable holds before a value: as C's zero, a struct with each field's. */
function zero(t: TypeRef, structs: Map<string, StructDecl>): Value {
  switch (t.name) {
    case "bool":
      return false;
    case "int":
    case "num":
      return t.min !== undefined && t.min > 0 ? t.min : 0;
    case "text":
      return "";
    case "list":
    case "factor":
    case "design":
    case "thread":
      return [];
    case "struct": {
      const s = structs.get(t.struct!);
      return s ? Object.fromEntries(s.fields.map((f) => [f.name, zero(f.type, structs)])) : null;
    }
    default:
      return null;
  }
}

/** A JSON token's type, as written: list<Divergencia>. */
function shapeName(t: Extract<Token, { kind: "json" }>): string {
  return shapeLabel(t.shape);
}

/** A factor's levels: a list with something in it, of texts, numbers or yes and no, none twice. */
/** A level as analyze and the screen name it: yes or no, a number, a text; a latin case's order, its items with commas. */
function levelText(v: Value): string {
  return Array.isArray(v) ? v.map(levelText).join(", ") : typeof v === "boolean" ? (v ? "yes" : "no") : typeof v === "string" ? v : JSON.stringify(v);
}

function factorLevels(v: Value, at: Span): Value[] {
  if (!Array.isArray(v) || !v.length) throw new RunbookError(`a factor's levels are a list with something in it, and this is ${Array.isArray(v) ? "an empty list" : kindOf(v)}`, at);
  for (const [i, x] of v.entries()) {
    if (typeof x !== "string" && typeof x !== "number" && typeof x !== "boolean") throw new RunbookError(`a factor's levels are texts, numbers or yes and no, and level ${i + 1} is ${kindOf(x)}`, at);
    if (v.findIndex((y) => equal(x, y)) < i) throw new RunbookError(`the level ${show(x)} is in the factor twice`, at);
  }
  return v;
}

/**
 * A design's cases, as each factor's level index (for latin, the orders of its one factor's levels): the excludes
 * worked out into the level tuples they take out, then the generator, with the draws of `next`. The run and --dry
 * (which counts them before anything runs) both come here. `read` gives a value an exclude reads that is not one of
 * the factors.
 */
export function designCases(s: Design, factors: Value[][], size: Value | undefined, read: (name: string, at: Span) => Value, next: () => number): number[][] {
  const levels = factors.map((f) => f.length);
  const whole = (v: Value | undefined, what: string): number => {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1) throw new RunbookError(`${what} is a whole number from 1, and this is ${show(v ?? null)}`, s.size?.span ?? s.span);
    return v;
  };
  if (s.how === "latin") return latin(levels[0]!, next);
  const names = s.factors.map((f) => f.name);
  const constraints: Constraint[] = s.excludes.map((x) => {
    // the factors it names: each combination of their levels, worked out once
    const named = [...new Set(names.filter((n) => mentions(x, n)))].map((n) => names.indexOf(n)).sort((a, b) => a - b);
    const size = productSize(named.map((f) => levels[f]!));
    if (size > PRODUCT_MAX) throw new RunbookError(`this exclude names factors with ${size} combinations of levels, more than ${PRODUCT_MAX}: split it in several excludes`, x.span);
    const forbidden = new Set<string>();
    for (const c of combos(named.map((f) => levels[f]!))) {
      const bound = new Map(named.map((f, j) => [names[f]!, factors[f]![c[j]!]!]));
      if (truthy(pureValue(x, (name, at) => (bound.has(name) ? bound.get(name)! : read(name, at))))) forbidden.add(levelKey(c));
    }
    return { factors: named, forbidden };
  });
  const validity = new Validity(levels, constraints);
  let cases: number[][];
  switch (s.how) {
    case "product":
      cases = product(levels, validity);
      break;
    case "pairwise":
      cases = cover(2, levels, validity, next);
      break;
    case "cover": {
      const t = whole(size, "cover's strength");
      if (t > levels.length) throw new RunbookError(`cover(${t}, …) covers ${t}-tuples, and it has ${levels.length} factors`, s.size!.span);
      cases = cover(t, levels, validity, next);
      break;
    }
    case "stratified":
      cases = stratified(whole(size, "stratified's number of cases"), levels, validity, next);
      break;
    default:
      throw new RunbookError(`${s.how}() is not a design: product, pairwise, cover(t, …), latin or stratified(n, …)`, s.span);
  }
  if (!cases.length) throw new RunbookError(`exclude takes out every case of ${s.name}`, s.span);
  return cases;
}

/** Whether an expression reads a name. */
function mentions(e: unknown, name: string): boolean {
  if (!e || typeof e !== "object") return false;
  if (Array.isArray(e)) return e.some((x) => mentions(x, name));
  const n = e as Expr;
  if (n.kind === "name" && n.name === name) return true;
  return Object.entries(n).some(([k, v]) => k !== "span" && mentions(v, name));
}

/**
 * An exclude's expression, worked out with the levels of a case: the part of the language that only computes (the
 * check lets nothing else in), as eval does it, without waiting for anything.
 */
export function pureValue(e: Expr, read: (name: string, at: Span) => Value): Value {
  const fail = (message: string, at: Span): never => {
    throw new RunbookError(message, at);
  };
  switch (e.kind) {
    case "literal":
      return e.value;
    case "text":
      return e.parts.map((p) => (typeof p === "string" ? p : show(pureValue(p, read)))).join("");
    case "list":
      return e.items.map((x) => pureValue(x, read));
    case "name":
      return read(e.name, e.span);
    case "member": {
      const o = pureValue(e.object, read);
      if (o && typeof o === "object" && !Array.isArray(o) && e.field in o) return o[e.field]!;
      return fail(`${kindOf(o)} has no field ${e.field}`, e.span);
    }
    case "index": {
      const o = pureValue(e.object, read);
      const i = pureValue(e.index, read);
      if (typeof i !== "number" || !Number.isInteger(i)) return fail(`an index is a whole number, and this is ${kindOf(i)}`, e.index.span);
      if (Array.isArray(o) || typeof o === "string") {
        if (i < 0 || i >= o.length) return fail(`there is no item ${i}: ${Array.isArray(o) ? "the list" : "the text"} has ${o.length}`, e.index.span);
        return o[i]!;
      }
      return fail(`only a list or a text takes [ ], and this is ${kindOf(o)}`, e.span);
    }
    case "unary": {
      const v = pureValue(e.operand, read);
      if (e.op === "not") return !truthy(v);
      if (typeof v !== "number") return fail(`- goes before a number, and this is ${kindOf(v)}`, e.span);
      return -v;
    }
    case "binary": {
      if (e.op === "and") return truthy(pureValue(e.left, read)) && truthy(pureValue(e.right, read));
      if (e.op === "or") return truthy(pureValue(e.left, read)) || truthy(pureValue(e.right, read));
      const a = pureValue(e.left, read);
      const b = pureValue(e.right, read);
      if (e.op === "==") return equal(a, b);
      if (e.op === "!=") return !equal(a, b);
      if (e.op === "<" || e.op === "<=" || e.op === ">" || e.op === ">=") {
        if (!((typeof a === "number" && typeof b === "number") || (typeof a === "string" && typeof b === "string"))) return fail(`${e.op} compares two numbers or two texts, not ${kindOf(a)} and ${kindOf(b)}`, e.span);
        const x = a as number | string;
        const y = b as number | string;
        return e.op === "<" ? x < y : e.op === "<=" ? x <= y : e.op === ">" ? x > y : x >= y;
      }
      return arithmetic(e.op, a, b, e.span);
    }
    case "call": {
      const args = e.args.map((x) => pureValue(x, read));
      const text = (i: number, what: string): string => (typeof args[i] === "string" ? (args[i] as string) : fail(`${e.callee}()'s ${what} is a text, and this is ${kindOf(args[i] ?? null)}`, e.args[i]?.span ?? e.span));
      switch (e.callee) {
        case "len": {
          const v = args[0];
          return Array.isArray(v) || typeof v === "string" ? v.length : fail(`len() measures a list or a text, and this is ${kindOf(v ?? null)}`, e.span);
        }
        case "split":
          return text(0, "text").split(text(1, "separator"));
        case "join": {
          const list = args[0];
          return Array.isArray(list) ? list.map(show).join(text(1, "separator")) : fail(`join()'s first argument is a list, and this is ${kindOf(list ?? null)}`, e.span);
        }
        case "round": {
          const [x, digits = 0] = args;
          if (typeof x !== "number") return fail(`round() takes a number, and this is ${kindOf(x ?? null)}`, e.span);
          if (typeof digits !== "number" || !Number.isInteger(digits) || digits < 0 || digits > 15) return fail("round()'s second argument is how many digits after the point, 0 to 15", e.span);
          const k = 10 ** digits;
          return Math.round(x * k) / k;
        }
      }
      return fail(`exclude decides in code, from the levels: ${e.callee}() has no place in it`, e.span);
    }
    default:
      return fail("exclude decides in code, from the levels: a question or a task has no place in it", e.span);
  }
}

/**
 * What --dry says of a design before anything runs: its cases, counted with `seed` (the draws break the generator's
 * ties, so another seed may give a few more or fewer), the combinations they come from and the runs. `args` are
 * main's, as --dry knows them (dryArguments). Unknown, with why, when the levels, an exclude or the repeat come only
 * as it runs.
 */
export function designPreview(d: DesignInfo, runbook: string, seed: string, args?: ReadonlyMap<string, Value>): { cases: number; product: number; repeat: number; runs: number } | { unknown: string } {
  const s = d.stmt;
  // main's arguments that main never changes have the value --dry was given (or the default); the rest come as it runs
  const unknown = (name: string, at: Span): Value => {
    if (d.args.includes(name) && args?.has(name)) return args.get(name)!;
    throw new RunbookError(`${name} has its value only as it runs`, at);
  };
  // a value that needs more than computing (a draw, a file, a model) comes as it runs, too
  const value = (e: Expr, later: string): Value => {
    try {
      return pureValue(e, unknown);
    } catch (x) {
      if (x instanceof RunbookError && x.message.endsWith("only as it runs")) throw x;
      throw new RunbookError(later, e.span);
    }
  };
  try {
    const factors = d.factors.map((f) => {
      if (!f.levels) throw new RunbookError(`the levels of ${f.name} come only as it runs`, s.span);
      return factorLevels(value(f.levels, `the levels of ${f.name} come only as it runs`), f.levels.span);
    });
    const size = s.size ? value(s.size, `${s.how}'s ${s.how === "cover" ? "strength" : "number of cases"} comes only as it runs`) : undefined;
    const repeat = s.repeat ? value(s.repeat, "the repeat comes only as it runs") : 1;
    if (typeof repeat !== "number" || !Number.isInteger(repeat) || repeat < 1) return { unknown: "its repeat is not a whole number from 1" };
    // the same draw the run makes first at the design's place
    const cases = designCases(s, factors, size, unknown, numbers(seed, `draw:${runbook}:${s.span.line}:${s.span.col}:1`));
    const all = s.how === "latin" ? cases.length : productSize(factors.map((f) => f.length));
    return { cases: cases.length, product: all, repeat, runs: cases.length * repeat };
  } catch (e) {
    return { unknown: e instanceof Error ? e.message : String(e) };
  }
}

/** As in C: zero, an empty text and an empty list are false. */
function truthy(v: Value): boolean {
  if (Array.isArray(v)) return v.length > 0;
  return !!v;
}

function equal(a: Value, b: Value): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => equal(x, b[i]!));
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => k in b && equal(a[k]!, b[k]!));
  }
  return a === b;
}

function arithmetic(op: "+" | "-" | "*" | "/" | "%", a: Value, b: Value, at: Span): Value {
  if (op === "+" && (typeof a === "string" || typeof b === "string")) return show(a) + show(b);
  if (op === "+" && Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
  if (typeof a !== "number" || typeof b !== "number") throw new RunbookError(`${op} works on numbers${op === "+" ? ", texts or two lists" : ""}, not ${kindOf(a)} and ${kindOf(b)}`, at);
  if ((op === "/" || op === "%") && b === 0) throw new RunbookError("division by zero", at);
  return op === "+" ? a + b : op === "-" ? a - b : op === "*" ? a * b : op === "/" ? a / b : a % b;
}

/**
 * The check a runbook's check() runs in `folder`, as a stack's one node that writes has it run there (`projectHere`):
 * the command, the fence (or why there is none) and where they came from; with no command, why. `kli run --dry` says
 * it too.
 */
export async function projectCheck(folder: string): Promise<{ root: string; command?: string; why?: string; source?: string; fence: Fence | { none: string } }> {
  const root = realpathSync(folder);
  const { commands, fence } = projectHere(root, (await repoOf(root))?.top);
  return { root, ...(commands.check ? { command: commands.check } : { why: noCheck(commands) }), ...(commands.source && { source: commands.source }), fence };
}

/** Why the project has no check: nothing Kli knows in the folder, a tool that is not installed, or no tests. */
function noCheck(commands: ProjectCommands): string {
  const say = 'say it in .kli/write.json: {"check": "…"}';
  if (!commands.source) return `Kli finds no tests here: no .kli/write.json, and no package.json, go.mod, Cargo.toml, .NET project or Python tests; ${say}`;
  if (/ is not installed/.test(commands.source)) return `Kli finds no tests it can run here: ${commands.source}`;
  return `${commands.source} shows no tests (no test script, no test files); ${say}`;
}

/**
 * How a runbook is checked where Kli runs: the models as the config names them, the skills from `dir` up, the stacks
 * with one answer. What kli run, /runbook and run() use.
 */
export function runbookChecks(config: Config, router: Router, dir: string): { resolve: (ref: string) => string; options: CheckOptions } {
  const folders = skillFolders(dir);
  return {
    resolve: (ref) => router.target(ref).ref,
    options: {
      skill: (name) => findSkill(name, folders),
      stack: (name) => void markerStack(config, name),
      entropy: (name) => void entropySource(config, name),
      solver: (name) => void solverOf(config, name),
    },
  };
}
