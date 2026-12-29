import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { parseRunbook, RunbookError, type Ask, type Design, type Expr, type Func, type Include, type Program, type Span, type Stmt, type StructDecl, type Task, type TypeRef } from "./parser.ts";
import { HOWS } from "./design.ts";
import { SEED_FORMAT, seedOf } from "./chance.ts";
import { BUILT_IN, timeless, ZONED_FORMAT, zonedTime } from "../entropy.ts";
import { readJson, shapeLabel, shapeOf, type Shape } from "./shape.ts";
import type { Value } from "./ask.ts";
import { skillBody, skillSection, type SkillFile } from "./skills.ts";

/**
 * Checks a runbook before it runs: names, calls, `break` and `return` where they belong. And it gives each marker its
 * token: the type comes from where the marker is (an if asks yes or no, a switch one of its cases, an int a number),
 * and with the type, who answers (env.decide for what closes in a word or a number, env.model for a text).
 */

/** What a marker asks for: a word, a number, a text, or JSON of a known form (a list<T>, a struct). */
export type Token =
  | { kind: "bool" }
  | { kind: "option"; labels: string[] }
  | { kind: "int" | "num"; min?: number; max?: number }
  | { kind: "text" }
  | { kind: "json"; shape: Shape }
  /**
   * `from list`: one of the list's items, known only as it runs (the options are given then). A joint measurement,
   * (a, b) = ?("…"), is one too: its options are the combinations, each giving a value to every variable in `joint`.
   */
  | { kind: "choice"; options?: string[]; joint?: string[] };

type CallExpr = Extract<Expr, { kind: "call" }>;

/** The points where a model is asked: a call to an included runbook counts the ones it has, not itself. */
export function askedIn(points: Point[]): number {
  return points.reduce((n, p) => n + (p.runbook ? p.runbook.points : 1), 0);
}

/** What checking can know of a value. */
type SType = "bool" | "int" | "num" | "text" | "list" | "model" | "struct" | "shell" | "thread" | "any" | "void";

/** What the place of a marker asks of it. */
type Want = { type: SType; of?: SType; min?: number; max?: number; ref?: TypeRef } | { type: "option"; labels: string[] };

/** A point where the runbook asks a model: what --dry lists. */
export interface Point {
  /** A question (?("…")), a task (!("…")), or a call to an included runbook. */
  marker: Ask | Task | CallExpr;
  /** What a question asks for; a task gives its last message. */
  token?: Token;
  /** A call to an included runbook: its file and how many points it has. */
  runbook?: { file: string; points: number };
  /** "env.decide", "env.model", or the model variable of a ?name("…") or !name("…"); a vote's, joined by commas. */
  who: string;
  /** `?[a, b, c]("…")`: the model variables that vote, in order. */
  voters?: string[];
  /** How often it runs: "once", "per idioma · if L7 is yes". */
  where: string;
  /** The design whose cases the loop it is in goes over (the innermost): --dry multiplies by its runs. */
  design?: Design;
}

/** A design, with what --dry needs to count its cases: each factor's levels, as written in its declaration. */
export interface DesignInfo {
  stmt: Design;
  factors: { name: string; levels?: Expr }[];
  /** main's arguments it reads (in its factors' levels, size, excludes or repeat) that main never changes: --dry knows them. */
  args: string[];
}

/** A skill the runbook forces: whole, or one section; with the decisions of env.decide or not. */
export interface Skill {
  name: string;
  section?: string;
  decisions: boolean;
  path: string;
  /** What goes in the system prompt: the body without front matter, or the section. */
  text: string;
}

export interface Checked {
  program: Program;
  main?: Func;
  errors: RunbookError[];
  points: Point[];
  tokens: Map<Ask, Token>;
  structs: Map<string, StructDecl>;
  skills: Skill[];
  /** The Kli functions it calls (read, write, bash…). */
  calls: Set<string>;
  /** The sources of entropy its pulse() calls name ("nist", "system", the config's physical ones); "" for one the run computes. */
  pulses: Set<string>;
  /**
   * Each pulse() with a ?? after it, as the sources in the order they are tried (pulse("lab") ?? pulse("nist") is
   * ["lab", "nist"]); a value that is not a pulse() is "?? value".
   */
  pulseOrders: string[][];
  /** The sources a pulse() with a ?? names and the config does not: the ?? takes their place as the run starts. */
  unnamed: Set<string>;
  /** It reads the distribution behind an answer (p(), entropy() or minentropy() of a variable): its questions ask for logprobs. */
  spreads: boolean;
  /** The models the text gives at the top of main and in its declarations, as the config names them ("stack:x" for a stack). */
  models: { model?: string; decide?: string; vars: Record<string, string>; changed?: ("model" | "decide")[] };
  /** The runbooks it includes, by the function their main becomes. */
  uses: Map<string, Checked>;
  /** The superposes whose worlds may change the folder (a task, write(), bash()…): each world works in a copy of it. */
  copies: Set<Stmt>;
  /** The functions that come from an included runbook: their name → the include's (its main's function). */
  imported: Map<string, string>;
  /** The designs it declares, in the order written. */
  designs: DesignInfo[];
  /** The superposes inside a loop, each with the design the loop goes over, if it is one: their worlds come each round. */
  looped: Map<Stmt, Design | undefined>;
  /** Each analyze(…): text where the place wants a text (the report, in markdown), the numbers as a value elsewhere. */
  analyses: Map<Expr, "text" | "value">;
  /** The solvers its solve() calls name (the config's "solvers"); "" for one the run computes. */
  solvers: Set<string>;
  /** Each solve(…) and the type of its place, when it has one: the contract's fields the solver leaves out hold their zero there. */
  solves: Map<Expr, TypeRef | undefined>;
}

/** Another runbook's file and text, read by its path as written and the file that names it. */
export type RunbookLoader = (path: string, from: string) => { file: string; source: string } | undefined;

/** Reads an included runbook from the disk, next to the file that includes it. */
export const diskRunbook: RunbookLoader = (path, from) => {
  const file = resolvePath(dirname(from), path);
  return existsSync(file) ? { file, source: readFileSync(file, "utf8") } : undefined;
};

export interface CheckOptions {
  /** The SKILL.md of a name, where the runbook looks (skills.ts); without it, #include is not checked. */
  skill?: (name: string) => SkillFile | undefined;
  /** Throws when the config has no such stack, or one that a marker cannot take; without it, stack() is not checked. */
  stack?: (name: string) => void;
  /** Throws when the config's "entropy" has no such source; without it, a pulse() of a name other than "nist" is not checked. */
  entropy?: (name: string) => void;
  /** Throws when the config's "solvers" has no such solver; without it, solve() is not checked. */
  solver?: (name: string) => void;
  /** Reads an included runbook (default: from the disk, next to the file). */
  runbook?: RunbookLoader;
  /** The files being checked, from the first one: an include of one of them is a cycle. */
  chain?: string[];
}

/** A stack as a model's value: "stack:revisao". */
export const STACK = "stack:";

/** The Kli functions: how many arguments, and what they give back. */
export const BUILTINS: Record<string, { min: number; max: number; returns: SType; of?: SType; asks?: boolean }> = {
  read: { min: 1, max: 1, returns: "text" },
  write: { min: 2, max: 2, returns: "void", asks: true },
  append: { min: 2, max: 2, returns: "void", asks: true },
  glob: { min: 1, max: 1, returns: "list", of: "text" },
  grep: { min: 1, max: 3, returns: "list", of: "text" },
  bash: { min: 1, max: 1, returns: "shell", asks: true },
  // the project's own check, found in its files: it never asks, and runs fenced (core/project.ts, projectHere)
  check: { min: 0, max: 0, returns: "shell" },
  print: { min: 1, max: 1, returns: "void" },
  json: { min: 1, max: 1, returns: "any" },
  len: { min: 1, max: 1, returns: "int" },
  split: { min: 2, max: 2, returns: "list", of: "text" },
  join: { min: 2, max: 2, returns: "text" },
  sleep: { min: 1, max: 1, returns: "void" },
  now: { min: 0, max: 0, returns: "text" },
  // the draws, from the run's master seed (chance.ts): pick gives an item of the list, shuffle the list (call())
  random: { min: 0, max: 0, returns: "num" },
  pick: { min: 1, max: 1, returns: "any" },
  shuffle: { min: 1, max: 1, returns: "list" },
  // the uncertainty (uncertainty.ts): the same question asked n times, and the distribution of an answer or a list
  sample: { min: 2, max: 2, returns: "list" },
  p: { min: 1, max: 1, returns: "num" },
  entropy: { min: 1, max: 1, returns: "num" },
  minentropy: { min: 1, max: 1, returns: "num" },
  // Pearson's χ² of a list's answers against equal shares of its categories: the p-value
  chi2: { min: 1, max: 2, returns: "num" },
  // a design's results, one per run, by factor and by pair of levels (analysis.ts): a report or the numbers
  analyze: { min: 2, max: 2, returns: "any" },
  // a solver of the config's, by name: the problem as JSON on its input, the solution on its output (solve.ts); it
  // never asks, and runs fenced
  solve: { min: 2, max: 3, returns: "any" },
  round: { min: 1, max: 2, returns: "num" },
  // a seed from a source of entropy anyone can check afterwards (entropy.ts): NIST's beacon, its latest pulse or the
  // first one from a time on
  pulse: { min: 1, max: 2, returns: "text" },
  stack: { min: 1, max: 1, returns: "model" },
  run: { min: 1, max: 20, returns: "any" },
  runbooks: { min: 0, max: 1, returns: "list", of: "text" },
};

/** At most this many combinations come from the variables' types in a joint measurement (more are given with from). */
export const JOINT_MAX = 50;

/** What changes the folder: a world that calls one of these works in a copy of it. */
const FOLDER = ["write", "append", "bash", "check", "run"];

/**
 * The combinations a joint measurement's types give, each with a value for every variable: yes and no for a bool,
 * each number of an int(a..b). Undefined for a type that has no options of its own (a text: give them with from).
 */
export function combinations(types: TypeRef[]): Value[][] | undefined {
  let out: Value[][] = [[]];
  for (const t of types) {
    const options: Value[] | undefined =
      t.name === "bool" ? [true, false]
      : t.name === "int" && t.min !== undefined && t.max! - t.min <= JOINT_MAX ? Array.from({ length: t.max! - t.min + 1 }, (_, i) => t.min! + i)
      : undefined;
    if (!options) return undefined;
    out = out.flatMap((c) => options.map((o) => [...c, o]));
  }
  return out;
}

/** A combination as the model reads it, one line: tipo: bug; urgente: yes. */
export function combinationLabel(names: string[], values: Value[]): string {
  const shown = (v: Value): string => (typeof v === "boolean" ? (v ? "yes" : "no") : typeof v === "string" ? v : JSON.stringify(v));
  return names.map((n, i) => `${n}: ${shown(values[i] ?? null)}`).join("; ");
}

/** env's fields and their types. */
export const ENV: Record<string, SType> = { root: "text", mode: "text", model: "model", decide: "model", fallback: "list", temperature: "num", seed: "text" };

/** The types main's arguments can have: they come from the command line. */
const ARGUMENT_TYPES = new Set(["bool", "int", "num", "text", "list"]);

interface Var {
  type: SType;
  of?: SType;
  ref?: TypeRef;
  /** Measured together with others ((a, b) = ?("…")): p() reads the share of the orders it was asked in, whatever its type. */
  joint?: boolean;
  /** Declared with factor: a design can cover it. */
  factor?: boolean;
  /** A factor's levels, as its declaration writes them. */
  levels?: Expr;
  /** A design's case (or a list of them): its fields, one per factor, case and repeat. */
  fields?: Record<string, Var>;
  /** The design a variable holds. */
  design?: Design;
  /** One of main's arguments that main never changes: its value is the command line's or the default, already in --dry. */
  arg?: boolean;
  /** A factor's: main's arguments its levels read. */
  args?: string[];
}

class Scope {
  private readonly vars = new Map<string, Var>();
  constructor(readonly parent?: Scope) {}
  find(name: string): Var | undefined {
    return this.vars.get(name) ?? this.parent?.find(name);
  }
  has(name: string): boolean {
    return this.vars.has(name);
  }
  set(name: string, v: Var): void {
    this.vars.set(name, v);
  }
}

/**
 * A parallel foreach being walked: the scope outside it, the loop and switch it is the body of (where a break would
 * leave it), and what its body adds to and reads of the variables from outside.
 */
interface Parallel {
  outer: Scope;
  line: number;
  loops: number;
  switches: number;
  added: Map<string, Span>;
  read: Map<string, Span>;
}

// a factor is a list of levels, and a design a list of cases (records)
/** The variables a body changes: what an assignment, a ++, a -- or a joint measurement writes (a field or an item, its variable). */
function changedNames(body: Stmt): Set<string> {
  const out = new Set<string>();
  const base = (e: Expr): string | undefined => (e.kind === "name" ? e.name : e.kind === "member" || e.kind === "index" ? base(e.object) : undefined);
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    const n = node as { kind?: string; target?: Expr; targets?: { name: string }[] };
    if ((n.kind === "assign" || n.kind === "step") && n.target) {
      const b = base(n.target);
      if (b) out.add(b);
    }
    if (n.kind === "joint") for (const t of n.targets ?? []) out.add(t.name);
    for (const [k, v] of Object.entries(n)) if (k !== "span") walk(v);
  };
  walk(body);
  return out;
}

/** The variables a body declares (with a type, or by its first assignment): its own, whatever the names outside it. */
function declaredIn(body: Stmt): Set<string> {
  const out = new Set<string>();
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    const n = node as { kind?: string; name?: string };
    if ((n.kind === "var" || n.kind === "foreach" || n.kind === "design") && n.name) out.add(n.name);
    for (const [k, v] of Object.entries(n)) if (k !== "span") walk(v);
  };
  walk(body);
  return out;
}

const typeOf = (t: TypeRef): Var =>
  t.name === "factor" ? { type: "list", factor: true }
  : t.name === "design" ? { type: "list", of: "struct" }
  : { type: t.name as SType, ...(t.of && { of: t.of.name as SType }), ref: t };
const wantOf = (t: TypeRef): Want =>
  t.name === "factor" || t.name === "design" ? { type: "list" } : { type: t.name as SType, ...(t.of && { of: t.of.name as SType }), ...(t.min !== undefined && { min: t.min, max: t.max }), ref: t };
/** A thread where a value goes. */
const threadValue = (name: string) => `${name} is a thread, a conversation and not a value: it goes after a question, ?("…") in ${name}; what was answered is in the variables`;
/** A stack asked in a conversation. */
export const stackInThread = (stack: string, thread: string) => `a stack takes one message, not a conversation, and ${stack} is a stack: ask a model in ${thread}, or ask it without in, with the earlier answer in a variable ($x)`;
/** The functions an exclude may call: they only compute. */
const PURE = new Set(["len", "split", "join", "round"]);
/** The types a factor's levels can have. */
const LEVELS = new Set<SType>(["text", "int", "num", "bool", "any"]);
const numeric = (t: SType) => t === "int" || t === "num" || t === "any";

/**
 * Checks `program`. `resolve` names a model as the config does ("laptop/ollama/qwen3:14b"), and throws when the config
 * does not have it: a model written in the text is checked before anything runs. The skills and stacks it names are
 * checked with `options`.
 */
export function checkRunbook(program: Program, resolve?: (ref: string) => string, options: CheckOptions = {}): Checked {
  return new Checker(program, resolve, options).run();
}

class Checker {
  private readonly errors: RunbookError[] = [];
  private readonly points: Point[] = [];
  private readonly tokens = new Map<Ask, Token>();
  private readonly calls = new Set<string>();
  private readonly pulses = new Set<string>();
  private readonly pulseOrders: string[][] = [];
  private readonly unnamed = new Set<string>();
  /** The pulse() calls after a ??, whose order is the one of the pulse() before them. */
  private readonly fallbacks = new WeakSet<Expr>();
  private spreads = false;
  private readonly models: Checked["models"] = { vars: {} };
  /** main's first statements that give env.model or env.decide a model by name: what --dry shows. */
  private readonly given = new Set<Stmt>();
  private readonly functions = new Map<string, Func>();
  private readonly structs = new Map<string, StructDecl>();
  private readonly skills: Skill[] = [];
  private readonly uses = new Map<string, Checked>();
  private readonly imported = new Map<string, string>();
  private readonly copies = new Set<Stmt>();
  private readonly designs: DesignInfo[] = [];
  /** The designs whose cases the loops being walked go over, the innermost last. */
  private readonly designLoops: Design[] = [];
  private readonly looped = new Map<Stmt, Design | undefined>();
  private readonly analyses = new Map<Expr, "text" | "value">();
  private readonly solvers = new Set<string>();
  private readonly solves = new Map<Expr, TypeRef | undefined>();
  /** Where a problem of an included runbook goes in the list: at its #include. */
  private readonly order = new Map<RunbookError, number>();
  /** Where the walk is, for --dry: "per idioma", "if L7 is yes". */
  private readonly context: string[] = [];
  private loops = 0;
  private switches = 0;
  /** Inside a superpose's world: a world ends at its case's end, and does not split again. */
  private worlds = 0;
  /** The parallel foreaches being walked, the innermost last. */
  private readonly parallels: Parallel[] = [];
  private func?: Func;

  constructor(
    private readonly program: Program,
    private readonly resolve?: (ref: string) => string,
    private readonly options: CheckOptions = {},
  ) {}

  private err(message: string, at: Span): void {
    this.errors.push(new RunbookError(message, at));
  }

  run(): Checked {
    this.includes(this.program.includes);
    for (const s of this.program.structs) {
      if (this.structs.has(s.name)) this.err(`struct ${s.name} is declared twice`, s.span);
      else this.structs.set(s.name, s);
    }
    this.runbooks();
    for (const s of this.structs.values())
      for (const f of s.fields) {
        if (!this.known(f.type)) continue;
        if (["void", "model", "factor", "design"].includes(f.type.name)) this.err(`a struct's field is a value: ${f.type.name} cannot be one`, f.type.span);
        else if (!shapeOf(f.type, this.structs, new Set([s.name]))) this.err(`struct ${s.name} contains itself (through ${f.name}): a JSON value has an end`, f.span);
      }
    for (const f of this.program.functions) {
      if (BUILTINS[f.name]) this.err(`${f.name} is one of Kli's functions: give yours another name`, f.span);
      else if (this.imported.has(f.name)) this.err(`${f.name}() comes from the runbook ${this.imported.get(f.name)} includes: give yours another name`, f.span);
      else if (this.functions.has(f.name)) this.err(`${f.name}() is declared twice`, f.span);
      else this.functions.set(f.name, f);
    }
    const globals = new Scope();
    for (const s of this.program.globals) {
      this.stmt(s, globals);
      if (s.kind === "var" && s.type.name === "model" && s.init) {
        const named = this.modelValue(s.init);
        if (named) this.models.vars[s.name] = named;
      }
    }
    const main = this.functions.get("main");
    if (!main) this.err("a runbook needs a main(): text main() { … }", { start: 0, end: 0, line: 1, col: 1 });
    else {
      for (const p of main.params) if (!ARGUMENT_TYPES.has(p.type.name)) this.err(`main's ${p.name} comes from the command line: bool, int, num, text or list`, p.type.span);
      // the models main gives env before anything else: what --dry shows
      for (const s of main.body.kind === "block" ? main.body.body : []) {
        if (s.kind !== "assign" || s.op !== "=" || s.target.kind !== "member" || s.target.object.kind !== "name" || s.target.object.name !== "env") continue;
        const field = s.target.field;
        if (field !== "model" && field !== "decide") continue;
        const named = this.modelValue(s.value);
        if (named) this.models[field] = named;
        // a text written there is a model by name (one the config lacks is said as such), not one set as it runs
        if (named || s.value.kind === "text") this.given.add(s);
      }
    }
    for (const f of this.program.functions) if (this.functions.get(f.name) === f) this.function(f, globals);
    this.stacksInThreads(main);
    return {
      program: this.program,
      main,
      errors: this.errors.sort((a, b) => (this.order.get(a) ?? a.at!.start) - (this.order.get(b) ?? b.at!.start)),
      points: this.points,
      tokens: this.tokens,
      structs: this.structs,
      skills: this.skills,
      calls: this.calls,
      pulses: this.pulses,
      pulseOrders: this.pulseOrders,
      unnamed: this.unnamed,
      spreads: this.spreads,
      models: this.models,
      uses: this.uses,
      imported: this.imported,
      copies: this.copies,
      designs: this.designs,
      looped: this.looped,
      analyses: this.analyses,
      solvers: this.solvers,
      solves: this.solves,
    };
  }

  /**
   * The runbooks of `#include "x.runbook"`: each one read, checked on its own (its problems said in its file), and
   * its functions given to this one: its main as the function named after the file, the others by their names. A
   * runbook that includes itself, or one that includes it back, is a cycle.
   */
  private runbooks(): void {
    const load = this.options.runbook ?? diskRunbook;
    const chain = this.options.chain ?? [this.program.file];
    for (const u of this.program.uses) {
      if (BUILTINS[u.name]) {
        this.err(`#include "${u.path}" would be ${u.name}(), one of Kli's functions: rename the file`, u.span);
        continue;
      }
      if (this.uses.has(u.name)) {
        this.err(`#include "${u.path}": a runbook that is ${u.name}() is included already`, u.span);
        continue;
      }
      const found = load(u.path, this.program.file);
      if (!found) {
        this.err(`runbook ${u.path} not found next to ${this.program.file.split("/").pop()}`, u.span);
        continue;
      }
      if (chain.includes(found.file)) {
        this.err(`#include cycle: ${[...chain.slice(chain.indexOf(found.file)), found.file].map((f) => f.split("/").pop()).join(" → ")}`, u.span);
        continue;
      }
      const theirs = (e: RunbookError) => {
        const x = e.where ? e : new RunbookError(e.message, e.at, { file: found.file, source: found.source });
        this.order.set(x, u.span.start);
        this.errors.push(x);
      };
      let child: Checked;
      try {
        child = checkRunbook(parseRunbook(found.source, found.file), this.resolve, { ...this.options, chain: [...chain, found.file] });
      } catch (e) {
        if (!(e instanceof RunbookError)) throw e;
        theirs(e);
        continue;
      }
      child.errors.forEach(theirs);
      if (!child.main) continue;
      this.uses.set(u.name, child);
      this.functions.set(u.name, { ...child.main, name: u.name });
      this.imported.set(u.name, u.name);
      for (const f of child.program.functions) {
        if (f.name === "main") continue;
        if (this.imported.has(f.name)) this.err(`${f.name}() comes from two included runbooks`, u.span);
        else {
          this.functions.set(f.name, f);
          this.imported.set(f.name, u.name);
        }
      }
      for (const [name, s] of child.structs) {
        const mine = this.structs.get(name);
        if (mine && mine !== s) this.err(`struct ${name} is declared here and in ${u.path}`, u.span);
        else this.structs.set(name, s);
      }
    }
  }

  /** A model written in the text, as the config names it: "location/provider/model", or stack("name"). */
  private modelValue(e: Expr): string | undefined {
    if (e.kind === "call" && e.callee === "stack" && e.args.length === 1) {
      const name = this.literal(e.args[0]!);
      return name === undefined ? undefined : `${STACK}${name}`;
    }
    const ref = this.literal(e);
    if (ref === undefined) return undefined;
    const named = this.model(ref, e.span);
    return named || !this.resolve ? (named ?? ref) : undefined;
  }

  /** The skills of #include, found and cut to their section; with no way to find them, only their form is checked. */
  private includes(list: Include[]): void {
    const seen = new Set<string>();
    for (const inc of list) {
      const key = `${inc.name}#${inc.section ?? ""}`;
      if (seen.has(key)) this.err(`#include <${inc.name}${inc.section ? `#${inc.section}` : ""}> is here twice`, inc.span);
      seen.add(key);
      if (!this.options.skill) continue;
      const file = this.options.skill(inc.name);
      if (!file) {
        this.err(`skill ${inc.name} not found: looked for ${inc.name}/SKILL.md in ~/.kli/skills, ~/.claude/skills and .claude/skills from / to the runbook's folder`, inc.span);
        continue;
      }
      const body = skillBody(file.text);
      let text = body;
      if (inc.section) {
        const part = skillSection(body, inc.section);
        if ("problem" in part) {
          this.err(`skill ${inc.name} (${file.path}): ${part.problem}`, inc.span);
          continue;
        }
        text = part.text;
      }
      this.skills.push({ name: inc.name, ...(inc.section && { section: inc.section }), decisions: inc.decisions, path: file.path, text });
    }
  }

  /** A struct type that is not declared here nor in an included runbook is said at its place; false then. */
  private known(t: TypeRef): boolean {
    if (t.name === "thread") {
      this.err("a thread is a conversation, not a value: declare it in the function that asks, thread t;, and put its questions in it, ?(\"…\") in t", t.span);
      return false;
    }
    if (t.of) return this.known(t.of);
    if (t.name !== "struct" || this.structs.has(t.struct!)) return true;
    this.err(`${t.struct} is not a type: declare struct ${t.struct} { … };, or include the runbook that declares it`, t.span);
    return false;
  }

  /** A text without values in it ("…"), or undefined. */
  private literal(e: Expr): string | undefined {
    return e.kind === "text" && e.parts.every((p) => typeof p === "string") ? (e.parts as string[]).join("") : undefined;
  }

  private model(ref: string, at: Span): string | undefined {
    if (!this.resolve) return undefined;
    try {
      return this.resolve(ref);
    } catch (e) {
      this.err((e as Error).message, at);
      return undefined;
    }
  }

  private function(f: Func, globals: Scope): void {
    this.func = f;
    const scope = new Scope(globals);
    const changed = f.name === "main" ? changedNames(f.body) : undefined;
    this.known(f.returns);
    for (const p of f.params) {
      this.known(p.type);
      if (scope.has(p.name)) this.err(`${p.name} is a parameter twice`, p.span);
      if (p.default) this.expr(p.default, scope, wantOf(p.type));
      scope.set(p.name, { ...typeOf(p.type), ...(changed && !changed.has(p.name) && { arg: true }) });
    }
    if (f.name !== "main") this.context.push(`in ${f.name}()`);
    this.stmt(f.body, scope);
    if (f.name !== "main") this.context.pop();
    this.func = undefined;
  }

  private within<T>(label: string, f: () => T): T {
    this.context.push(label);
    try {
      return f();
    } finally {
      this.context.pop();
    }
  }

  private stmt(s: Stmt, scope: Scope): void {
    switch (s.kind) {
      case "var": {
        if (s.type.name === "factor") return this.factor(s, scope);
        if (s.type.name === "thread") {
          if (scope.has(s.name)) this.err(`${s.name} is already declared here`, s.span);
          if (!this.func) this.err(`a thread belongs to the function that asks in it: declare thread ${s.name}; inside the function`, s.span);
          if (s.init) this.err(`a thread starts empty: thread ${s.name};, and each ?("…") in ${s.name} adds a turn to it`, s.init.span);
          scope.set(s.name, typeOf(s.type));
          return;
        }
        if (s.type.name === "void") this.err("a variable cannot be void", s.type.span);
        // two words and a ; read as a declaration (R r;): with no such type, they were a task in words
        if (!s.init && s.type.name === "struct" && !this.structs.has(s.type.struct!))
          this.err(`${s.type.struct} ${s.name} is not code: a line in words is a task in quotes ("${s.type.struct} ${s.name}";), and ${s.type.struct} is not a type`, s.span);
        else this.known(s.type);
        if (scope.has(s.name)) this.err(`${s.name} is already declared here`, s.span);
        if (s.init) this.expr(s.init, scope, wantOf(s.type));
        scope.set(s.name, typeOf(s.type));
        return;
      }
      case "assign":
        return this.assign(s, scope);
      case "step": {
        this.changes(s.target, s.op, scope);
        const t = this.target(s.target, scope);
        if (t && !numeric(t.type)) this.err(`${s.op} counts: ${this.shown(s.target)} is ${t.type}`, s.span);
        return;
      }
      case "expr":
        // ?("…"); alone: its answer goes nowhere (a ! typed as ?)
        if (s.expr.kind === "ask") this.err('the answer of this question goes nowhere: a task, which does something, is !("…")', s.expr.span);
        this.expr(s.expr, scope);
        return;
      case "block": {
        const inner = new Scope(scope);
        for (const x of s.body) this.stmt(x, inner);
        return;
      }
      case "if": {
        this.expr(s.cond, scope, { type: "bool" });
        const asked = s.cond.kind === "ask";
        this.within(`if L${s.cond.span.line}${asked ? " is yes" : ""}`, () => this.stmt(s.then, new Scope(scope)));
        if (s.else) {
          const otherwise = s.else;
          this.within(asked ? `if L${s.cond.span.line} is no` : `else of L${s.cond.span.line}`, () => this.stmt(otherwise, new Scope(scope)));
        }
        return;
      }
      case "while":
      case "do":
        // in the order they are written (and run): a do's body comes before its condition
        if (s.kind === "while") this.expr(s.cond, scope, { type: "bool" });
        this.loop(`${s.kind === "while" ? "while" : "do"} L${s.span.line}`, () => this.stmt(s.body, new Scope(scope)));
        if (s.kind === "do") this.expr(s.cond, scope, { type: "bool" });
        return;
      case "for": {
        const inner = new Scope(scope);
        if (s.init) this.stmt(s.init, inner);
        if (s.cond) this.expr(s.cond, inner, { type: "bool" });
        this.loop(`per round of L${s.span.line}`, () => {
          if (s.step) this.stmt(s.step, inner);
          this.stmt(s.body, new Scope(inner));
        });
        return;
      }
      case "foreach": {
        const list = this.expr(s.list, scope);
        if (list.type !== "list" && list.type !== "any") this.err(`foreach goes over a list: ${this.shown(s.list)} is ${list.type}`, s.list.span);
        const inner = new Scope(scope);
        if (s.type) this.known(s.type);
        inner.set(s.name, s.type ? typeOf(s.type) : { type: list.of ?? "any", ...(list.ref?.of && { ref: list.ref.of }), ...(list.fields && { fields: list.fields }) });
        // the points in a loop over a design's cases run once per run of it: --dry multiplies
        if (list.design) this.designLoops.push(list.design);
        const per = `per ${s.name}${list.design ? ` of ${list.design.name}` : ""}`;
        if (s.parallel) this.parallel(s, per, () => this.stmt(s.body, inner), scope);
        else this.loop(per, () => this.stmt(s.body, inner));
        if (list.design) this.designLoops.pop();
        return;
      }
      case "switch": {
        const labels = s.cases.flatMap((c) => c.labels);
        const asked = s.subject.kind === "ask";
        if (asked && labels.some((l) => typeof l === "number")) this.err('a switch on a question chooses between words: its cases are texts (case "detalhe":)', s.span);
        const words = labels.map(String);
        const seen = new Set<string>();
        for (const w of words) {
          if (seen.has(w.toLowerCase())) this.err(`case ${w} appears twice`, s.span);
          seen.add(w.toLowerCase());
        }
        if (s.cases.filter((c) => c.isDefault).length > 1) this.err("a switch has one default", s.span);
        this.expr(s.subject, scope, asked || s.subject.kind === "task" ? { type: "option", labels: words } : undefined);
        const inner = new Scope(scope);
        this.switches++;
        for (const c of s.cases) this.within(c.isDefault && !c.labels.length ? `default of L${s.span.line}` : `case ${c.labels.join(", ")}`, () => c.body.forEach((x) => this.stmt(x, inner)));
        this.switches--;
        return;
      }
      case "joint":
        return this.joint(s, scope);
      case "superpose":
        return this.superpose(s, scope);
      case "design":
        return this.design(s, scope);
      case "break": {
        if (!this.loops && !this.switches) this.err("break goes inside a loop or a switch", s.span);
        const par = this.parallels.at(-1);
        if (par && this.loops === par.loops && this.switches === par.switches)
          this.err(`the items of the parallel foreach at L${par.line} run at the same time, with no order to break out of: continue ends this item`, s.span);
        return;
      }
      case "continue":
        if (!this.loops) this.err("continue goes inside a loop", s.span);
        return;
      case "return": {
        const f = this.func;
        if (!f) return this.err("return goes inside a function", s.span);
        if (this.worlds) this.err("a world ends at the end of its case: return goes after collapse, with what the chosen world left", s.span);
        const par = this.parallels[0];
        if (par) this.err(`return inside the parallel foreach at L${par.line}: its items run at the same time, and a function returns once; add each item's to a variable (+=) and return it after the loop`, s.span);
        if (f.returns.name === "void" && s.value) this.err(`${f.name}() is void: it returns no value`, s.span);
        if (f.returns.name !== "void" && !s.value) this.err(`${f.name}() returns ${f.returns.name}: return needs a value`, s.span);
        if (s.value) this.expr(s.value, scope, wantOf(f.returns));
        return;
      }
    }
  }

  private loop(label: string, f: () => void): void {
    this.loops++;
    this.within(label, f);
    this.loops--;
  }

  private assign(s: Extract<Stmt, { kind: "assign" }>, scope: Scope): void {
    const t = s.target;
    this.changes(t, s.op, scope);
    if (t.kind === "name" && !scope.find(t.name)) {
      if (s.op !== "=") return this.err(`${t.name} is not declared`, t.span);
      // x = 3 declares x here, with the value's type
      const v = this.expr(s.value, scope);
      scope.set(t.name, v);
      return;
    }
    if (t.kind === "member" && !(t.object.kind === "name" && t.object.name === "env")) {
      const o = this.expr(t.object, scope);
      if (o.fields) return this.err(`a design's case is read as it came: copy what you change to a variable of yours (${t.field} = ${this.shown(t)};)`, t.span);
      if (o.type !== "struct" && o.type !== "any") return this.err(`only env's fields and a struct's take a value: ${this.shown(t.object)} is ${o.type}`, t.span);
      if (o.type === "any") {
        this.expr(s.value, scope);
        return;
      }
    }
    const target = this.target(t, scope);
    if (!target) {
      this.expr(s.value, scope);
      return;
    }
    if (this.worlds && t.kind === "member" && t.object.kind === "name" && t.object.name === "env" && ["root", "mode", "seed"].includes(t.field))
      this.err(`a world runs where the superpose put it, with the run's permission and seed: env.${t.field} goes before superpose`, t.span);
    if (t.kind === "member" && t.field === "mode" && s.value.kind === "name" && ["default", "acceptEdits", "plan"].includes(s.value.name))
      return this.err(`env.mode takes a text: env.mode = "${s.value.name}";`, s.value.span);
    // env.model or env.decide changed anywhere else (in a loop, from a variable): --dry cannot say who answers
    if (t.kind === "member" && t.object.kind === "name" && t.object.name === "env" && (t.field === "model" || t.field === "decide") && !this.given.has(s)) {
      const changed = (this.models.changed ??= []);
      if (!changed.includes(t.field)) changed.push(t.field);
    }
    // a seed written in the text is checked here; one that comes from a value, when it runs
    if (t.kind === "member" && t.field === "seed" && t.object.kind === "name" && t.object.name === "env") {
      const written = this.literal(s.value);
      if (s.value.kind === "literal" || (written !== undefined && !seedOf(written)))
        return this.err(`env.seed is a text of ${SEED_FORMAT}: env.seed = "9f2c";`, s.value.span);
    }
    const want: Want =
      s.op === "=" && target.ref ? wantOf(target.ref)
      : s.op === "+=" && target.type === "text" ? { type: "text" }
      : { type: target.type, ...(target.of && { of: target.of }), ...(target.ref && { ref: target.ref }) };
    const v = this.expr(s.value, scope, want);
    if (s.op !== "=" && s.op !== "+=" && !numeric(target.type)) this.err(`${s.op} counts: ${this.shown(t)} is ${target.type}`, s.span);
    if (s.op === "+=" && target.type === "list" && v.type !== "list" && v.type !== "any") this.err(`to add to a list, add a list: ${this.shown(t)} += [item]`, s.span);
  }

  /** What an assignment, a ++ or a -- changes. */
  private target(t: Expr, scope: Scope): Var | undefined {
    if (t.kind === "name") {
      const v = scope.find(t.name);
      if (!v) this.err(`${t.name} is not declared`, t.span);
      if (v?.type === "thread") {
        this.err(threadValue(t.name), t.span);
        return undefined;
      }
      return v;
    }
    if (t.kind === "member") return this.expr(t, scope);
    if (t.kind === "index") {
      this.expr(t, scope);
      return { type: "any" };
    }
    return undefined;
  }

  private shown(e: Expr): string {
    return this.program.source.slice(e.span.start, e.span.end);
  }

  private expr(e: Expr, scope: Scope, want?: Want): Var {
    switch (e.kind) {
      case "literal":
        return { type: typeof e.value === "boolean" ? "bool" : Number.isInteger(e.value) ? "int" : "num" };
      case "text":
        // ("…") as a value: a marker that lost its sign (a ? deleted), which would be a text that never changes
        if (e.paren) this.err('a text alone in parentheses: a question is ?("…"), a task !("…")', e.span);
        // an analyze() in a text is its report
        for (const p of e.parts) if (typeof p !== "string") this.expr(p, scope, p.kind === "call" && p.callee === "analyze" ? { type: "text" } : undefined);
        return { type: "text" };
      case "list": {
        const items = e.items.map((x) => this.expr(x, scope, want?.type === "list" && want.of ? { type: want.of } : undefined));
        const first = items[0]?.type;
        return { type: "list", ...(first && items.every((i) => i.type === first) && { of: first }) };
      }
      case "name": {
        const v = scope.find(e.name);
        if (v?.type === "thread") {
          this.err(threadValue(e.name), e.span);
          return { type: "any" };
        }
        if (v) {
          for (const par of this.outside(e.name, scope)) if (!par.read.has(e.name)) par.read.set(e.name, e.span);
          return v;
        }
        if (e.name === "env") this.err("env is used by its fields: env.model, env.decide, env.root…", e.span);
        else if (this.functions.has(e.name) || BUILTINS[e.name]) this.err(`${e.name} is a function: call it with ${e.name}(…)`, e.span);
        else this.err(`${e.name} is not declared`, e.span);
        return { type: "any" };
      }
      case "member": {
        if (e.object.kind === "name" && e.object.name === "env" && !scope.find("env")) {
          const t = ENV[e.field];
          if (!t) this.err(`env has no ${e.field}: it has ${Object.keys(ENV).join(", ")}`, e.span);
          return { type: t ?? "any", ...(e.field === "fallback" && { of: "model" as SType }) };
        }
        const o = this.expr(e.object, scope);
        if (o.type === "shell") {
          if (e.field === "code") return { type: "int" };
          if (e.field === "out") return { type: "text" };
          this.err(`${e.object.kind === "call" ? `${e.object.callee}()` : this.shown(e.object)} gives code and out, not ${e.field}`, e.span);
          return { type: "any" };
        }
        if (o.fields) {
          const f = o.fields[e.field];
          if (f) return f;
          this.err(`${this.shown(e.object)} is a case of a design: it has ${Object.keys(o.fields).join(", ")}, not ${e.field}`, e.span);
          return { type: "any" };
        }
        if (o.type === "struct" && o.ref?.struct) {
          const s = this.structs.get(o.ref.struct);
          const f = s?.fields.find((x) => x.name === e.field);
          if (f) return typeOf(f.type);
          if (s) this.err(`${this.shown(e.object)} is a ${s.name}: it has ${s.fields.map((x) => x.name).join(", ")}, not ${e.field}`, e.span);
          return { type: "any" };
        }
        if (o.type !== "any") this.err(`${this.shown(e.object)} is ${o.type}: it has no field ${e.field}`, e.span);
        return { type: "any" };
      }
      case "index": {
        const o = this.expr(e.object, scope);
        this.expr(e.index, scope, { type: "int" });
        if (o.type !== "list" && o.type !== "text" && o.type !== "any") this.err(`${this.shown(e.object)} is ${o.type}: only a list or a text takes [ ]`, e.span);
        return { type: o.type === "text" ? "text" : (o.of ?? "any"), ...(o.type === "list" && o.ref?.of && { ref: o.ref.of }), ...(o.type === "list" && o.fields && { fields: o.fields }) };
      }
      case "call":
        return this.call(e, scope, want);
      case "unary":
        if (e.op === "not") {
          this.expr(e.operand, scope, { type: "bool" });
          return { type: "bool" };
        }
        return { type: this.expr(e.operand, scope, { type: "num" }).type === "int" ? "int" : "num" };
      case "binary":
        return this.binary(e, scope);
      case "ask":
        return this.ask(e, scope, want);
      case "task":
        return this.task(e, scope, want);
    }
  }

  private call(e: Extract<Expr, { kind: "call" }>, scope: Scope, want?: Want): Var {
    const b = BUILTINS[e.callee];
    if (b) {
      this.calls.add(e.callee);
      if (e.args.length < b.min || e.args.length > b.max)
        this.err(`${e.callee}() takes ${b.min === b.max ? b.min : `${b.min} to ${b.max}`} argument${b.max === 1 ? "" : "s"}, not ${e.args.length}`, e.span);
      if (e.callee === "sample") return this.sample(e, scope, want);
      if (e.callee === "p" || e.callee === "entropy" || e.callee === "minentropy") return this.spread(e, scope);
      if (e.callee === "analyze") return this.analyze(e, scope, want);
      if (e.callee === "solve") return this.solve(e, scope, want);
      const drawn = e.callee === "pick" || e.callee === "shuffle";
      const wanted = (i: number): Want | undefined =>
        (e.callee === "grep" && i === 2) || e.callee === "sleep" || (e.callee === "round" && i === 1) ? { type: "int" }
        : e.callee === "round" ? { type: "num" }
        : e.callee === "run" && i > 0 ? undefined
        : drawn || e.callee === "chi2" ? { type: "list" }
        : { type: "text" };
      const given = e.args.map((a, i) => this.expr(a, scope, wanted(i)));
      if (e.callee === "chi2") given.forEach((l, i) => l.type !== "list" && l.type !== "any" && this.err(`chi2() takes ${i ? "the categories" : "the answers"} in a list, and ${this.shown(e.args[i]!)} is ${l.type}`, e.args[i]!.span));
      // pick and shuffle draw from a list: pick gives one of its items, with the items' type; shuffle the list
      if (drawn && given[0]) {
        const l = given[0];
        if (l.type !== "list" && l.type !== "any") this.err(`${e.callee}() takes a list, and ${this.shown(e.args[0]!)} is ${l.type}`, e.args[0]!.span);
        else if (l.type === "list") return e.callee === "shuffle" ? { ...l, design: undefined } : { type: l.of ?? "any", ...(l.ref?.of && { ref: l.ref.of }), ...(l.fields && { fields: l.fields }) };
      }
      if (e.callee === "pulse") this.pulse(e, scope);
      if (e.callee === "stack" && e.args[0] && this.options.stack) {
        const name = this.literal(e.args[0]);
        if (name !== undefined)
          try {
            this.options.stack(name);
          } catch (err) {
            this.err((err as Error).message, e.args[0].span);
          }
      }
      return { type: b.returns, ...(b.of && { of: b.of }) };
    }
    const f = this.functions.get(e.callee);
    if (!f && (HOWS as readonly string[]).includes(e.callee)) {
      this.err(`${e.callee}() makes a design: design d = ${e.callee}(${e.callee === "cover" ? "2, " : e.callee === "stratified" ? "20, " : ""}a, b);, and foreach (c in d) goes over its cases`, e.span);
      e.args.forEach((a) => this.expr(a, scope));
      return { type: "any" };
    }
    if (!f) {
      this.err(`${e.callee}() is not one of Kli's functions nor declared in the runbook`, e.span);
      e.args.forEach((a) => this.expr(a, scope));
      return { type: "any" };
    }
    const required = f.params.filter((p) => !p.default).length;
    if (e.args.length < required || e.args.length > f.params.length)
      this.err(`${f.name}() takes ${required === f.params.length ? required : `${required} to ${f.params.length}`} argument${f.params.length === 1 ? "" : "s"}, not ${e.args.length}`, e.span);
    e.args.forEach((a, i) => this.expr(a, scope, f.params[i] ? wantOf(f.params[i]!.type) : undefined));
    // a call to an included runbook is a line of --dry, with the points where it asks a model (the ones of the
    // runbooks it calls too): the call itself asks no one
    const child = this.uses.get(e.callee);
    if (child) this.points.push({ marker: e, who: "runbook", where: this.context.join(" · ") || "once", runbook: { file: child.program.file, points: askedIn(child.points) }, ...this.inDesign() });
    return typeOf(f.returns);
  }

  /**
   * sample(?("…"), n): the same question asked n times, each with a seed of its own. What each answer is comes from
   * where the list goes (list<bool> r = sample(…) asks yes or no), as a marker's comes from its place.
   */
  private sample(e: Extract<Expr, { kind: "call" }>, scope: Scope, want?: Want): Var {
    const [q, n] = e.args;
    if (n) this.expr(n, scope, { type: "int" });
    if (n?.kind === "literal" && (typeof n.value !== "number" || !Number.isInteger(n.value) || n.value < 1)) this.err("sample() asks a question 1 or more times: sample(?(\"…\"), 20)", n.span);
    if (!q || q.kind !== "ask") {
      if (q) this.expr(q, scope);
      this.err('sample() takes a question and how many times to ask it: sample(?("…"), 20)', (q ?? e).span);
      return { type: "list" };
    }
    if (q.voters) this.err('sample() asks one model n times, and a vote asks several models once: sample(?("…"), 20), or ?[a, b, c]("…")', q.span);
    if (q.thread) this.err("sample() asks the same question n times, each on its own, and a conversation goes on from one answer: ask it without in", q.thread.span);
    const item: Want | undefined = want?.type === "list" ? (want.ref?.of ? wantOf(want.ref.of) : { type: want.of ?? "text" }) : undefined;
    const times = n?.kind === "literal" && typeof n.value === "number" ? `${n.value} sample${n.value === 1 ? "" : "s"}` : "samples";
    const v = this.within(times, () => this.expr(q, scope, item));
    return { type: "list", of: v.type, ...(v.ref && { ref: { name: "list", of: v.ref, span: e.span } }) };
  }

  /**
   * pulse("nist"), pulse("nist", "2026-12-06 14:00 -03:00"), pulse("lab"), pulse("system"): a source Kli knows (NIST's
   * beacon, a physical one of the config's "entropy", or this machine's generator), and for NIST a time with its zone,
   * so that a runbook run anywhere takes the same pulse. A physical source and the generator give their bytes now: they
   * have no pulses of other times. After ??, what takes the place of a source that gives no seed: a text, as the seed
   * is (another pulse(), in turn); a source the config does not name is then no mistake, the ?? decides.
   */
  private pulse(e: Extract<Expr, { kind: "call" }>, scope: Scope): void {
    const [source, time] = e.args;
    const name = source && this.literal(source);
    this.pulses.add(name ?? "");
    if (name !== undefined && !BUILT_IN.includes(name) && this.options.entropy)
      try {
        this.options.entropy(name);
      } catch (err) {
        if (e.orElse) this.unnamed.add(name);
        else this.err((err as Error).message, source!.span);
      }
    const at = time && this.literal(time);
    if (time && name !== undefined && name !== "nist") this.err(timeless(name), time.span);
    else if (at !== undefined && !zonedTime(at)) this.err(`pulse()'s time is ${ZONED_FORMAT}, not "${at}"`, time!.span);
    if (!e.orElse) return;
    // the order the sources are tried in, for --dry: written once, for the first pulse() of the chain
    if (!this.fallbacks.has(e)) {
      const order: string[] = [];
      for (let p: Expr | undefined = e; p; p = p.kind === "call" && p.callee === "pulse" ? p.orElse : undefined) {
        if (p.kind !== "call" || p.callee !== "pulse") {
          order.push("?? value");
          break;
        }
        order.push((p.args[0] && this.literal(p.args[0])) ?? "");
        if (p.orElse) this.fallbacks.add(p.orElse);
      }
      this.pulseOrders.push(order);
    }
    const v = this.expr(e.orElse, scope, { type: "text" });
    if (v.type !== "text" && v.type !== "any") this.err(`after pulse() ?? goes a seed, a text (another pulse(), pulse("nist")), and ${this.shown(e.orElse)} is ${v.type}`, e.orElse.span);
  }

  /**
   * p(x), entropy(x), minentropy(x): of a list (samples), the share of each answer in it; of a variable a question
   * answered, the distribution behind its answer, which only yes or no and a from list's option have in their first word.
   */
  private spread(e: Extract<Expr, { kind: "call" }>, scope: Scope): Var {
    const a = e.args[0];
    if (!a) return { type: "num" };
    const t = this.expr(a, scope);
    if (t.type === "list") return { type: "num" };
    // a value of any type may be a list or an answer: known as it runs
    if (t.type === "any") {
      if (a.kind === "name") this.spreads = true;
      return { type: "num" };
    }
    const f = e.callee;
    if (a.kind !== "name") this.err(`${f}() takes the variable a question answered, ${f}(limpo), or a list of answers, ${f}(sample(?("…"), 20))`, a.span);
    else if (t.type !== "bool" && t.type !== "text" && !t.joint) this.err(`${f}() of ${a.name}, ${t.type}: only yes or no and a from list's option have their distribution in one answer; sample the question: list<${t.type === "struct" && t.ref?.struct ? t.ref.struct : t.type}> r = sample(?("…"), 20); ${f}(r)`, a.span);
    else this.spreads = true;
    return { type: "num" };
  }

  private binary(e: Extract<Expr, { kind: "binary" }>, scope: Scope): Var {
    const { op, left, right } = e;
    if (op === "and" || op === "or") {
      this.expr(left, scope, { type: "bool" });
      this.expr(right, scope, { type: "bool" });
      return { type: "bool" };
    }
    // a marker on one side takes its type from the other side (?("quantos?") > 3 asks a number)
    const [a, b] = left.kind === "ask" && right.kind !== "ask" ? [right, left] : [left, right];
    const ta = this.expr(a, scope);
    const want: Want | undefined =
      op === "+" ? (ta.type === "text" ? { type: "text" } : ta.type === "list" ? undefined : { type: ta.type === "int" ? "int" : "num" })
      : op === "==" || op === "!=" ? (ta.type === "any" ? undefined : { type: ta.type })
      : { type: "num" };
    const tb = this.expr(b, scope, want);
    if (op === "==" || op === "!=" || op === "<" || op === "<=" || op === ">" || op === ">=") return { type: "bool" };
    if (op === "+" && (ta.type === "text" || tb.type === "text")) return { type: "text" };
    if (op === "+" && ta.type === "list" && tb.type === "list") return { type: "list" };
    return { type: ta.type === "int" && tb.type === "int" && op !== "/" ? "int" : "num" };
  }

  private ask(e: Ask, scope: Scope, want?: Want): Var {
    for (const p of e.parts) if (!("text" in p)) this.expr("ref" in p ? p.expr : p.inline, scope);
    if (e.from) return this.choice(e, scope);
    let token: Token;
    if (!want || want.type === "text" || want.type === "any") token = { kind: "text" };
    else if (want.type === "option") token = { kind: "option", labels: want.labels };
    else if (want.type === "bool") token = { kind: "bool" };
    else if (want.type === "int" || want.type === "num") token = { kind: want.type, ...(want.min !== undefined && { min: want.min, max: want.max }) };
    else if ((want.type === "list" || want.type === "struct") && (want.ref || want.type === "list")) {
      const shape = shapeOf(want.ref ?? { name: "list", span: e.span }, this.structs);
      token = shape ? { kind: "json", shape } : { kind: "text" };
    } else {
      this.err(`a question cannot give a ${want.type}`, e.span);
      token = { kind: "text" };
    }
    if (token.kind === "option" && !token.labels.length) this.err("this switch has no case to choose from", e.span);
    if (e.think && token.kind === "text") this.err("think asks for reasoning before an answer that closes in a word, a number or JSON; a text is written out already", e.span);
    // what is written (a text, JSON) goes to env.model; what closes in a word or a number, to env.decide
    let who = token.kind === "text" || token.kind === "json" ? "env.model" : "env.decide";
    if (e.model) who = this.named("?", e.model, scope, e.span) ?? who;
    if (e.voters) who = this.vote(e, token, scope);
    this.examples(e, token);
    this.orders(e, token);
    this.thread(e, token, scope);
    this.tokens.set(e, token);
    this.points.push({ marker: e, token, who, ...(e.voters && { voters: e.voters }), where: this.where(e), ...this.inDesign() });
    // a question after ?? is asked as this one is (?? ?forte("…"): when the vote did not agree, a stronger model),
    // and after it: --dry lists it after the one it stands in for
    if (e.orElse) this.expr(e.orElse, scope, e.orElse.kind === "ask" ? want : want && want.type !== "option" ? want : { type: "text" });
    if (token.kind === "json") return want && "ref" in want && want.ref ? typeOf(want.ref) : { type: "list", of: "text" };
    return { type: token.kind === "option" || token.kind === "text" ? "text" : token.kind };
  }

  /**
   * `?("…") from list`: env.decide chooses one of the list's items, known only as it runs (files, runbooks); the value
   * is the item itself.
   */
  private choice(e: Ask, scope: Scope): Var {
    const list = this.expr(e.from!, scope);
    if (list.type !== "list" && list.type !== "any") this.err(`from takes a list to choose from: ${this.shown(e.from!)} is ${list.type}`, e.from!.span);
    const token: Token = { kind: "choice" };
    const who = e.voters ? this.vote(e, token, scope) : (e.model && this.named("?", e.model, scope, e.span)) || "env.decide";
    this.orders(e, token);
    this.thread(e, token, scope);
    this.tokens.set(e, token);
    this.points.push({ marker: e, token, who, ...(e.voters && { voters: e.voters }), where: this.where(e), ...this.inDesign() });
    if (e.orElse) this.expr(e.orElse, scope);
    return { type: list.of ?? "any", ...(list.ref?.of && { ref: list.ref.of }) };
  }

  /**
   * `?("…") in t`: the question goes with the turns the conversation has so far, and its answer is the next one. Only
   * a text: that is where a conversation did better than the earlier answer in a variable (the lab, 26/12/2026: to
   * rewrite its own draft); a decision did the same without it, for less. The thread is the function's, and in a
   * parallel foreach the item's: two items cannot take turns in one conversation.
   */
  private thread(e: Ask, token: Token, scope: Scope): void {
    if (!e.thread) return;
    const { name, span } = e.thread;
    const v = scope.find(name);
    if (!v) this.err(`${name} is not declared: thread ${name}; before the question opens the conversation`, span);
    else if (v.type !== "thread") this.err(`${name} is ${v.type}, not a thread: in goes with a conversation, thread t;`, span);
    const par = v && this.outside(name, scope)[0];
    if (par) this.err(`${name} is from outside the parallel foreach at L${par.line}, whose items run at the same time: declare thread ${name}; inside it, one conversation per item`, span);
    if (token.kind !== "text") {
      const gives = token.kind === "bool" ? "yes or no" : token.kind === "option" ? "one of the cases" : token.kind === "choice" ? "one of the options" : token.kind === "json" ? "JSON" : "a number";
      this.err(`in ${name} is for a question that gives a text, and this one gives ${gives}: ask it without in, with the earlier answer in a variable ($x)`, span);
    }
    // what stands in for this answer is this turn already: asked in the same conversation, it would be there twice
    const walk = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(walk);
      const n = node as { kind?: string; thread?: Ask["thread"] };
      if (n.kind === "ask" && n.thread?.name === name) this.err(`the value after ?? is this turn's answer in ${name} already: ask it without in ${name}`, n.thread.span);
      for (const [k, x] of Object.entries(n)) if (k !== "span") walk(x);
    };
    walk(e.orElse);
  }

  /**
   * A stack takes one message, not the turns of a conversation: said before anything runs where the text alone says
   * that a stack answers (a model variable nothing changes, main's only env.model, before the question); a model known
   * only as it runs is checked then.
   */
  private stacksInThreads(main: Func | undefined): void {
    const asks = this.points.flatMap((p) => (p.marker.kind === "ask" && p.marker.thread ? [{ e: p.marker, who: p.who }] : []));
    if (!asks.length) return;
    const own = new Set(this.program.functions.flatMap((f) => [...f.params.map((p) => p.name), ...declaredIn(f.body), ...changedNames(f.body)]));
    const set = [...this.given].filter((s) => s.kind === "assign" && s.target.kind === "member" && s.target.field === "model");
    for (const { e, who } of asks) {
      const before = set.length === 1 && !this.models.changed?.includes("model") && !!main && set[0]!.span.start < e.span.start && e.span.end <= main.span.end;
      const model = who === "env.model" ? (before ? this.models.model : undefined) : own.has(who) ? undefined : this.models.vars[who];
      if (model?.startsWith(STACK)) this.err(stackInThread(model.slice(STACK.length), e.thread!.name), e.thread!.span);
    }
  }

  /** Where a marker runs, for --dry: "per idioma · if L7 is yes", how many orders it is asked in, the conversation it goes on in. */
  private where(e: Ask): string {
    const at = this.context.join(" · ") || "once";
    return e.orders ? `${at} · in ${e.orders} orders` : e.voters ? `${at} · a vote of ${e.voters.length}` : e.thread ? `${at} · in ${e.thread.name}` : at;
  }

  /**
   * `?[a, b, c]("…")`: each model variable answers the question once, and the answer is the one more than half of them
   * gave. Only answers that can be the same vote: yes or no, a case, a number, a from list's item, a combination. A
   * text or JSON is never quite the same twice, and several orders would ask each model in each of them.
   */
  private vote(e: Ask, token: Token, scope: Scope): string {
    const voters = e.voters!;
    const shown = `?[${voters.join(", ")}]`;
    if (voters.length < 2) this.err(`a vote is of two models or more: ?[a, b, c]("…")`, e.span);
    for (const v of voters) this.named(shown, v, scope, e.span);
    if (token.kind === "text" || token.kind === "json")
      this.err(`a vote counts the answers that are the same, and a ${token.kind === "text" ? "text" : "JSON answer"} is never quite the same twice: a vote is of yes or no, a case, a number or a from list's item`, e.span);
    if (e.orders) this.err("a vote goes in one order: each model would answer in every order; vote, or ask one model in several orders", e.span);
    return voters.join(", ");
  }

  /**
   * `orders n`: the options asked in n orders, so a choice made by position shows (the lab's experiment 7); only a
   * question with options to reorder takes it, and a switch has as many orders as cases at most.
   */
  private orders(e: Ask, token: Token): void {
    if (e.orders === undefined) return;
    if (e.orders < 2) return this.err("orders asks in 2 or more orders of the options: orders 4", e.span);
    if (token.kind === "choice") return;
    if (token.kind === "option") {
      if (e.orders > token.labels.length) this.err(`orders ${e.orders} of ${token.labels.length} cases: ${token.labels.length} at most, each case once in each place`, e.span);
      return;
    }
    const gives = token.kind === "bool" ? "yes or no" : token.kind === "int" || token.kind === "num" ? "a number" : token.kind === "json" ? "JSON" : "a text";
    this.err(`orders asks in several orders of the options (a switch's cases, a from list, a joint measurement's combinations), and this question gives ${gives}`, e.span);
  }

  /**
   * (a, b) = ?("…"): one answer among the combinations gives each variable its value, so they always agree with each
   * other (the design's 5.2). The combinations come from the list after from, or from the types: yes and no, an
   * int(a..b)'s numbers. Each variable is declared before: its type says what it holds.
   */
  private joint(s: Extract<Stmt, { kind: "joint" }>, scope: Scope): void {
    const e = s.value;
    const names = s.targets.map((t) => t.name);
    if (s.targets.length < 2) this.err('a joint measurement is of two or more variables: (a, b) = ?("…")', s.span);
    const seen = new Set<string>();
    const types: TypeRef[] = [];
    for (const t of s.targets) {
      if (seen.has(t.name)) this.err(`${t.name} is measured twice here`, t.span);
      seen.add(t.name);
      const v = scope.find(t.name);
      const par = this.outside(t.name, scope)[0];
      if (par) this.err(`${t.name} is from outside the parallel foreach at L${par.line}, whose items run at the same time: measure into a variable of the item, and add it to ${t.name} (+=)`, t.span);
      if (!v) this.err(`${t.name} is not declared: declare each variable first (bool ${t.name};), its type says what it holds`, t.span);
      else if (!v.ref) this.err(`${t.name} has no type written: declare it with one (bool ${t.name};) before measuring it`, t.span);
      else if (!["bool", "int", "num", "text"].includes(v.type)) this.err(`${t.name} is ${v.type}: a joint measurement gives each variable one value, a bool, an int, a num or a text`, t.span);
      else {
        types.push(v.ref);
        v.joint = true;
      }
    }
    for (const p of e.parts) if (!("text" in p)) this.expr("ref" in p ? p.expr : p.inline, scope);
    const token: Token = { kind: "choice", joint: names };
    if (e.from) {
      const list = this.expr(e.from, scope);
      if (list.type !== "list" && list.type !== "any") this.err(`from takes the list of combinations, one list of ${names.length} values each: ${this.shown(e.from)} is ${list.type}`, e.from.span);
    } else if (types.length === s.targets.length) {
      const all = combinations(types);
      const loose = s.targets.find((_, i) => !combinations([types[i]!]));
      if (loose) this.err(`${loose.name} has no options of its own: give the combinations, (${names.join(", ")}) = ?("…") from [[…], …]; a bool or an int(a..b) needs none`, loose.span);
      else if (!all || all.length > JOINT_MAX) this.err(`(${names.join(", ")}) makes ${all ? all.length : "too many"} combinations, more than ${JOINT_MAX}: give the ones that can be, with from`, s.span);
      else token.options = all.map((c) => combinationLabel(names, c));
    }
    const who = e.voters ? this.vote(e, token, scope) : (e.model && this.named("?", e.model, scope, e.span)) || "env.decide";
    this.orders(e, token);
    this.thread(e, token, scope);
    this.tokens.set(e, token);
    this.points.push({ marker: e, token, who, ...(e.voters && { voters: e.voters }), where: this.where(e), ...this.inDesign() });
    if (e.orElse) this.expr(e.orElse, scope, { type: "list" });
  }

  /**
   * parallel foreach: its items run at the same time. A variable from outside takes only +=, -=, *=, /=, ++ and --,
   * applied in the list's order after the loop, and is not read inside (its value is whole only after); a break, a
   * return and a superpose have no place in it, nor env.root, env.mode and env.seed, in its body or in a function it
   * calls.
   */
  private parallel(s: Extract<Stmt, { kind: "foreach" }>, per: string, body: () => void, scope: Scope): void {
    const par: Parallel = { outer: scope, line: s.span.line, loops: this.loops + 1, switches: this.switches, added: new Map(), read: new Map() };
    this.parallels.push(par);
    this.loop(`${per}, in parallel`, body);
    this.parallels.pop();
    for (const [name, at] of par.read)
      if (par.added.has(name)) this.err(`each item of the parallel foreach at L${par.line} adds to ${name}, and the items run at the same time: ${name} is whole only after the loop, so read it there`, at);
    // the functions it calls run in each item too
    const seen = new Set<string>();
    const walk = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(walk);
      const n = node as { kind?: string; callee?: string; span?: Span };
      if (n.kind === "call" && n.callee && this.functions.has(n.callee) && !seen.has(n.callee)) {
        seen.add(n.callee);
        const why = this.unparallel(n.callee, new Set());
        if (why) this.err(`${why}, and the parallel foreach at L${par.line} runs its items at the same time`, n.span!);
      }
      for (const [k, v] of Object.entries(n)) if (k !== "span") walk(v);
    };
    walk(s.body);
  }

  /** The parallel foreaches a variable is from outside of (not a variable of their items). */
  private outside(name: string, scope: Scope): Parallel[] {
    const v = this.parallels.length ? scope.find(name) : undefined;
    return v ? this.parallels.filter((p) => p.outer.find(name) === v) : [];
  }

  /**
   * What an assignment, a ++ or a -- does inside a parallel foreach: a variable from outside takes only what adds to it
   * (+=, -=, *=, /=, ++, --), and neither a field nor an item of it; env's root, mode and seed are the run's.
   */
  private changes(t: Expr, op: string, scope: Scope): void {
    if (!this.parallels.length) return;
    const line = this.parallels[0]!.line;
    if (t.kind === "member" && t.object.kind === "name" && t.object.name === "env" && !scope.find("env")) {
      if (["root", "mode", "seed"].includes(t.field)) this.err(`each item of the parallel foreach at L${line} runs with the run's folder, permission and seed: env.${t.field} goes before the loop`, t.span);
      return;
    }
    const base = (e: Expr): Expr => (e.kind === "member" || e.kind === "index" ? base(e.object) : e);
    const b = base(t);
    if (b.kind !== "name") return;
    const pars = this.outside(b.name, scope);
    if (!pars.length) return;
    if (b !== t) return this.err(`${this.shown(t)} changes ${b.name}, from outside the parallel foreach at L${pars[0]!.line}, whose items run at the same time: a variable from outside only takes +=, -=, *=, /=, ++ and --`, t.span);
    if (op === "=") return this.err(`${b.name} is from outside the parallel foreach at L${pars[0]!.line}, whose items run at the same time: which item's value would stay? Each one may add to it (${b.name} += …, ${b.name}++), in the list's order after the loop`, t.span);
    for (const p of pars) if (!p.added.has(b.name)) p.added.set(b.name, t.span);
  }

  /** Why a function cannot run in the items of a parallel foreach (or one it calls): undefined when it can. */
  private unparallel(name: string, seen: Set<string>): string | undefined {
    const f = this.functions.get(name);
    if (!f || seen.has(name)) return undefined;
    seen.add(name);
    const globals = new Set(this.program.globals.flatMap((g) => (g.kind === "var" ? [g.name] : [])));
    const own = new Set([...f.params.map((p) => p.name), ...declaredIn(f.body)]);
    let why: string | undefined;
    const walk = (node: unknown): void => {
      if (why || !node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(walk);
      const n = node as { kind?: string; span: Span; target?: Expr; callee?: string };
      const t = n.target;
      if (n.kind === "superpose") why = `${name}() has a superpose (L${n.span.line}), whose worlds work one superpose at a time`;
      else if ((n.kind === "assign" || n.kind === "step") && t?.kind === "member" && t.object.kind === "name" && t.object.name === "env" && ["root", "mode", "seed"].includes(t.field))
        why = `${name}() changes env.${t.field} (L${n.span.line}), the run's for every item`;
      else if (n.kind === "assign" || n.kind === "step" || n.kind === "joint") {
        const g = [...changedNames(n as Stmt)].find((x) => globals.has(x) && !own.has(x));
        if (g) why = `${name}() changes ${g} (L${n.span.line}), a variable of the whole runbook`;
      } else if (n.kind === "call" && n.callee) why = this.unparallel(n.callee, seen);
      if (!why) for (const [k, v] of Object.entries(n)) if (k !== "span") walk(v);
    };
    walk(f.body);
    return why;
  }

  /**
   * superpose (?("…")) { case "a": … } collapse ?("…");: every case runs, as a world of its own, and the question after
   * collapse chooses one. Its own question is not asked: it tells the one that chooses what was decided. A world
   * ends at its case's end (break ends it sooner); one that may change the folder works in a copy of it.
   */
  private superpose(s: Extract<Stmt, { kind: "superpose" }>, scope: Scope): void {
    if (this.worlds) this.err("a superpose inside a world: the worlds do not split again", s.span);
    if (this.parallels.length) this.err(`a superpose inside the parallel foreach at L${this.parallels[0]!.line}: its worlds work one superpose at a time, each in a copy of the folder, and one is chosen; superpose before or after the loop`, s.span);
    if (this.loops) this.looped.set(s, this.designLoops.at(-1));
    const q = s.subject;
    for (const p of q.parts) if (!("text" in p)) this.expr("ref" in p ? p.expr : p.inline, scope);
    if (q.model || q.voters || q.think || q.from || q.orders || q.thread || q.orElse || q.examples.length)
      this.err("superpose's question is not asked: every case runs, and collapse's question chooses; a model, a vote, think, from, orders, in, ex() and ?? go on that one", q.span);
    const labels = s.cases.map((c) => String(c.labels[0]));
    const seen = new Set<string>();
    for (const [i, l] of labels.entries()) {
      if (seen.has(l.toLowerCase())) this.err(`case ${l} appears twice`, s.cases[i]!.span);
      seen.add(l.toLowerCase());
    }
    if (s.cases.length < 2) this.err('a superpose has two or more worlds: case "a": … case "b": …', s.span);
    const saved = { loops: this.loops, switches: this.switches };
    this.worlds++;
    for (const c of s.cases) {
      // break ends the world; continue and return do not leave it
      this.loops = 0;
      this.switches = 1;
      this.within(`world ${c.labels[0]}`, () => {
        const inner = new Scope(scope);
        c.body.forEach((x) => this.stmt(x, inner));
      });
    }
    this.worlds--;
    Object.assign(this, saved);
    if (s.judge.from) this.err("collapse's question chooses one of the worlds: it takes no from", s.judge.from.span);
    this.within(`collapse of L${s.span.line}`, () => this.expr(s.judge, scope, { type: "option", labels }));
    if (this.touches(s.cases.map((c) => c.body), new Set())) this.copies.add(s);
  }

  /** Whether running a part of the tree may change the folder: a task, a function of FOLDER, or a function that has one. */
  private touches(node: unknown, seen: Set<string>): boolean {
    if (!node || typeof node !== "object") return false;
    if (Array.isArray(node)) return node.some((n) => this.touches(n, seen));
    const n = node as { kind?: string; callee?: string };
    if (n.kind === "task") return true;
    if (n.kind === "call" && n.callee) {
      if (FOLDER.includes(n.callee)) return true;
      const child = this.uses.get(this.imported.get(n.callee) ?? "");
      if (child) return child.points.some((p) => p.marker.kind === "task") || FOLDER.some((f) => child.calls.has(f));
      const f = this.functions.get(n.callee);
      if (f && !seen.has(n.callee)) {
        seen.add(n.callee);
        if (this.touches(f.body, seen)) return true;
      }
    }
    return Object.entries(node).some(([k, v]) => k !== "span" && this.touches(v, seen));
  }

  /** The design whose cases the walk is in, for a point. */
  private inDesign(): { design?: Design } {
    const d = this.designLoops.at(-1);
    return d ? { design: d } : {};
  }

  /** `factor tom = ["seco", "educado"];`: a list of levels (texts, numbers or yes and no) that a design can cover. */
  private factor(s: Extract<Stmt, { kind: "var" }>, scope: Scope): void {
    if (scope.has(s.name)) this.err(`${s.name} is already declared here`, s.span);
    if (!s.init) {
      this.err(`a factor has its levels: factor ${s.name} = ["a", "b"];`, s.span);
      scope.set(s.name, { type: "list", factor: true });
      return;
    }
    const v = this.expr(s.init, scope, { type: "list" });
    if (v.type !== "list" && v.type !== "any") this.err(`a factor's levels come in a list: factor ${s.name} = ["a", "b"];, and this is ${v.type}`, s.init.span);
    else if (v.of && !LEVELS.has(v.of)) this.err(`a factor's levels are texts, numbers or yes and no, and these are ${v.of}`, s.init.span);
    if (s.name === "repeat") this.err("a factor named repeat would hide which repeat a case is: give it another name", s.span);
    scope.set(s.name, { type: "list", ...(v.of && v.of !== "any" && { of: v.of }), factor: true, levels: s.init, args: this.argsIn(s.init, scope) });
  }

  /**
   * `design d = pairwise(a, b) exclude (…) repeat k;`: the factors it covers, by name; what exclude may use (the
   * factors' levels, values in scope, operators and the functions that only compute: no model); and the fields of its
   * cases, one per factor, case and repeat.
   */
  private design(s: Design, scope: Scope): void {
    if (scope.has(s.name)) this.err(`${s.name} is already declared here`, s.span);
    const n = s.factors.length;
    const how = s.how;
    if (!(HOWS as readonly string[]).includes(how)) this.err(`${how}() is not a design: product, pairwise, cover(t, …), latin or stratified(n, …)`, s.span);
    else if (how === "pairwise" && n < 2) this.err("pairwise covers the pairs of two or more factors: with one, it is product(x)", s.span);
    else if (how === "latin" && n !== 1) this.err("latin orders the levels of one factor: latin(x), each order a case", s.span);
    else if (how === "latin" && s.excludes.length) this.err("latin gives orders of all the levels: there is nothing for exclude to take out", s.excludes[0]!.span);
    if (s.size) {
      this.expr(s.size, scope, { type: "int" });
      const k = s.size.kind === "literal" ? s.size.value : undefined;
      if (typeof k === "number" && (!Number.isInteger(k) || k < 1)) this.err(`${how}'s ${how === "cover" ? "strength" : "number of cases"} is a whole number, 1 or more`, s.size.span);
      else if (how === "cover" && typeof k === "number" && k > n) this.err(`cover(${k}, …) covers ${k}-tuples, and it has ${n} factor${n === 1 ? "" : "s"}`, s.size.span);
    }
    const fields: Record<string, Var> = {};
    const levels = new Scope(scope);
    const seen = new Set<string>();
    const factors: DesignInfo["factors"] = [];
    const args = new Set<string>();
    for (const f of s.factors) {
      if (seen.has(f.name)) this.err(`${f.name} is in ${how}() twice`, f.span);
      seen.add(f.name);
      const v = scope.find(f.name);
      if (!v) this.err(`${f.name} is not declared: factor ${f.name} = ["a", "b"];`, f.span);
      else if (!v.factor) this.err(`${f.name} is not a factor: a design covers the ones declared as factor ${f.name} = [ … ];`, f.span);
      const level: Var = { type: v?.of ?? "any" };
      fields[f.name] = how === "latin" ? { type: "list", ...(v?.of && { of: v.of }) } : level;
      levels.set(f.name, level);
      factors.push({ name: f.name, ...(v?.levels && { levels: v.levels }) });
      for (const a of v?.args ?? []) args.add(a);
    }
    fields.case = { type: "int" };
    fields.repeat = { type: "int" };
    for (const x of s.excludes) {
      if (!this.pure(x)) continue;
      // the factors' names there are the levels of the case it looks at
      if (!this.names(x).some((name) => seen.has(name))) this.err(`this exclude names none of ${s.name}'s factors: it would take out every case or none`, x.span);
      this.expr(x, levels, { type: "bool" });
    }
    if (s.repeat) {
      this.expr(s.repeat, scope, { type: "int" });
      const k = s.repeat.kind === "literal" ? s.repeat.value : undefined;
      if (typeof k === "number" && (!Number.isInteger(k) || k < 1)) this.err("repeat is how many times each case runs, a whole number from 1", s.repeat.span);
    }
    for (const x of [s.size, s.repeat, ...s.excludes]) if (x) for (const a of this.argsIn(x, scope)) args.add(a);
    scope.set(s.name, { type: "list", of: "struct", fields, design: s });
    this.designs.push({ stmt: s, factors, args: [...args] });
  }

  /** Whether an exclude only computes: no question, no task, no function that reads, writes, draws or asks. */
  private pure(e: Expr): boolean {
    let ok = true;
    const walk = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(walk);
      const n = node as Expr;
      if (n.kind === "ask" || n.kind === "task") {
        this.err("exclude decides in code, from the levels: a question or a task has no place in it", n.span);
        ok = false;
        return;
      }
      if (n.kind === "call" && !PURE.has(n.callee)) {
        this.err(`exclude decides in code, from the levels: ${n.callee}() has no place in it (${[...PURE].join(", ")} do)`, n.span);
        ok = false;
      }
      for (const [k, v] of Object.entries(n)) if (k !== "span") walk(v);
    };
    walk(e);
    return ok;
  }

  /** The variable names an expression reads. */
  /**
   * analyze(d, resultados): a design's cases and a list with a result per run, yes or no (a rate) or numbers (a mean).
   * Where the place wants a text, it is the report in markdown; elsewhere, the numbers, as a value to read fields of.
   */
  private analyze(e: Extract<Expr, { kind: "call" }>, scope: Scope, want?: Want): Var {
    const [d, r] = e.args;
    if (d) {
      const cases = this.expr(d, scope);
      if (cases.type !== "any" && !(cases.type === "list" && cases.fields)) this.err(`analyze() takes a design's cases first, analyze(d, certos), and ${this.shown(d)} is ${cases.type === "list" ? "a list that is not one" : cases.type}`, d.span);
    }
    if (r) {
      const results = this.expr(r, scope, { type: "list" });
      if (results.type !== "list" && results.type !== "any") this.err(`analyze() measures a list with a result per run, and ${this.shown(r)} is ${results.type}`, r.span);
      else if (results.of && !["bool", "int", "num", "any"].includes(results.of)) this.err(`analyze() measures yes or no (a rate) or numbers (a mean), and ${this.shown(r)} is a list of ${results.of}`, r.span);
    }
    const text = want?.type === "text";
    this.analyses.set(e, text ? "text" : "value");
    return { type: text ? "text" : "any" };
  }

  /**
   * solve("horario", problema) or solve("horario", problema, 30s): a solver the config names, a problem that goes as
   * JSON (not a model or nothing) and a time limit. The value is the solver's answer, read as the place's type.
   */
  private solve(e: Extract<Expr, { kind: "call" }>, scope: Scope, want?: Want): Var {
    const [name, problem, limit] = e.args;
    if (name) {
      const v = this.expr(name, scope, { type: "text" });
      if (v.type !== "text" && v.type !== "any") this.err(`solve() takes the name of a solver of the config's "solvers" first, and ${this.shown(name)} is ${v.type}`, name.span);
      const written = this.literal(name);
      this.solvers.add(written ?? "");
      if (written !== undefined && this.options.solver)
        try {
          this.options.solver(written);
        } catch (err) {
          this.err((err as Error).message, name.span);
        }
    }
    if (problem) {
      const v = this.expr(problem, scope);
      if (v.type === "void" || v.type === "model") this.err(`solve() sends the problem to the solver as JSON, and ${this.shown(problem)} is ${v.type === "void" ? "nothing" : "a model"}`, problem.span);
    }
    if (limit) {
      const v = this.expr(limit, scope, { type: "int" });
      if (!numeric(v.type)) this.err(`solve()'s third argument is the solver's time limit, as 30s or 5min, and ${this.shown(limit)} is ${v.type}`, limit.span);
    }
    this.solves.set(e, want && "ref" in want ? want.ref : undefined);
    return { type: "any" };
  }

  /** main's arguments an expression reads, which main never changes. */
  private argsIn(e: Expr, scope: Scope): string[] {
    return [...new Set(this.names(e).filter((n) => scope.find(n)?.arg))];
  }

  private names(e: Expr): string[] {
    const out: string[] = [];
    const walk = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(walk);
      const n = node as Expr;
      if (n.kind === "name") out.push(n.name);
      for (const [k, v] of Object.entries(n)) if (k !== "span") walk(v);
    };
    walk(e);
    return out;
  }

  /** A task: the values it cites, who does it; it gives the model's last message, a text. */
  private task(e: Task, scope: Scope, want?: Want): Var {
    // !("…") where a yes or no, a case, a number or JSON goes: a ? typed as !, or C's ! for not
    const asked =
      want?.type === "bool" ? "yes or no"
      : want?.type === "option" ? "one of the cases"
      : want?.type === "int" || want?.type === "num" ? "a number"
      : want?.type === "list" || want?.type === "struct" ? "JSON"
      : undefined;
    if (asked) this.err(`a task gives a text, not ${asked}: a question is ?("…")${want!.type === "bool" ? ", and not is written not" : ""}`, e.span);
    for (const p of e.parts) if (!("text" in p)) this.expr("ref" in p ? p.expr : p.inline, scope);
    const who = (e.model && this.named("!", e.model, scope, e.span)) || "env.model";
    this.points.push({ marker: e, who, where: this.context.join(" · ") || "once", ...this.inDesign() });
    return { type: "text" };
  }

  /** The model variable of a ?name("…") or !name("…"). */
  private named(sign: string, name: string, scope: Scope, at: Span): string | undefined {
    const v = scope.find(name);
    // in a vote, the sign is the whole ?[a, b, c]
    const marker = sign.startsWith("?[") ? sign : `${sign}${name}`;
    if (!v) this.err(`${marker}(…): ${name} is not declared (model ${name} = "location/provider/model";)`, at);
    else if (v.type !== "model") this.err(`${marker}(…): ${name} is ${v.type}, not a model`, at);
    else return name;
    return undefined;
  }

  /** An `ex:` line puts its value in the question's place and answers as the token would. */
  private examples(e: Ask, token: Token): void {
    if (!e.examples.length) return;
    const refs = new Set(e.parts.flatMap((p) => ("ref" in p ? [p.ref] : [])));
    if (refs.size > 1) this.err(`an ex: line puts one value in the question, and this one cites ${refs.size} ($${[...refs].join(", $")})`, e.examples[0]!.span);
    for (const x of e.examples) {
      const a = x.answer.toLowerCase();
      const ok =
        token.kind === "bool" ? ["yes", "no"].includes(a)
        : token.kind === "option" ? token.labels.some((l) => l.toLowerCase() === a)
        : token.kind === "int" || token.kind === "num" ? /^-?\d+(\.\d+)?$/.test(a) && (token.min === undefined || (Number(a) >= token.min && Number(a) <= token.max!))
        : token.kind === "json" ? readJson(token.shape, x.answer) !== undefined
        : true;
      const asked =
        token.kind === "bool" ? "yes or no"
        : token.kind === "option" ? `one of: ${token.labels.join(", ")}`
        : token.kind === "int" || token.kind === "num" ? `a number${token.min !== undefined ? ` from ${token.min} to ${token.max}` : ""}`
        : token.kind === "json" ? `JSON of a ${shapeLabel(token.shape)}`
        : "a text";
      if (!ok) this.err(`this ex: answers ${x.answer}, but the marker asks ${asked}`, x.span);
    }
  }
}
