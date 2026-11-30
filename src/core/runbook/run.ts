import { basename, isAbsolute, relative, resolve } from "node:path";
import type { Router } from "../router.ts";
import type { TraceSink } from "../trace.ts";
import { shellQuote } from "../tunnels.ts";
import { Workspace, type PermissionMode, type ToolResult } from "../tools.ts";
import type { Config } from "../types.ts";
import { asText, decide, formatOf, type Value } from "./ask.ts";
import type { Checked, Token } from "./check.ts";
import { RunbookError, type Ask, type Expr, type Func, type Param, type Span, type Stmt, type TypeRef } from "./parser.ts";

/**
 * Runs a checked runbook. Kli is the interpreter: it walks the tree, keeps the variables, counts and loops; a model is
 * asked only at the markers. Each marker is an inference of its own, with no conversation hidden between them: what
 * goes from one to the next is in the variables. Every decision and every read, write and command goes to the trace,
 * tagged with the runbook and the line.
 */

export interface RunbookOptions {
  router: Router;
  trace: TraceSink;
  workspace: Workspace;
  config: Config;
  /** env.model before main sets it: the model named with -m, else the config's. */
  model?: string;
  signal?: AbortSignal;
  onEvent?: (e: RunbookEvent) => void;
}

/** What a surface shows while a runbook runs. */
export type RunbookEvent =
  | { type: "decide"; line: number; question: string; token: Token; model: string; value?: Value; ms: number; retried: boolean; thought?: boolean; default?: boolean; error?: string }
  | { type: "tool"; line: number; label: string; ok: boolean; summary: string }
  | { type: "print"; line: number; text: string };

export interface RunbookResult {
  ok: boolean;
  value?: Value;
  error?: RunbookError;
  interrupted?: boolean;
  ms: number;
  /** The master seed of this run (64 hex digits): kept in the trace from the start, for a replay. */
  seed: string;
  inferences: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

type Completion = undefined | { kind: "break" } | { kind: "continue" } | { kind: "return"; value: Value };

interface Slot {
  value: Value;
  type?: TypeRef;
}

class Frame {
  private readonly vars = new Map<string, Slot>();
  constructor(readonly parent?: Frame) {}
  find(name: string): Slot | undefined {
    return this.vars.get(name) ?? this.parent?.find(name);
  }
  define(name: string, slot: Slot): void {
    this.vars.set(name, slot);
  }
}

/** How much a mode lets through: env.mode only ever takes the stricter one (a runbook never loosens). */
const LOOSENESS: Record<PermissionMode, number> = { plan: 0, default: 1, acceptEdits: 2 };
const MODES = new Set(Object.keys(LOOSENESS));
/** How deep user functions may call each other before it is surely a loop. */
const MAX_DEPTH = 500;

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

export class RunbookRunner {
  readonly name: string;
  private ws: Workspace;
  /** The folder the person gave: env.root can only go inside it. */
  private readonly home: string;
  /** The mode the person gave: env.mode can only be stricter. */
  private readonly given: PermissionMode;
  private env: { model?: string; decide?: string; fallback?: string[]; temperature?: number } = {};
  private globals = new Frame();
  private readonly functions = new Map<string, Func>();
  private depth = 0;
  private ticks = 0;
  private line = 0;
  private readonly totals = { inferences: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };

  constructor(
    private readonly checked: Checked,
    private readonly o: RunbookOptions,
  ) {
    if (checked.errors.length) throw checked.errors[0]!;
    this.name = basename(checked.program.file).replace(/\.runbook$/, "");
    this.ws = o.workspace;
    this.home = o.workspace.root;
    this.given = o.workspace.mode;
    for (const f of checked.program.functions) this.functions.set(f.name, f);
  }

  /** The trace, with this runbook's tags and the line being run. */
  private sink(line = this.line): TraceSink {
    const { trace } = this.o;
    return { id: trace.id, file: trace.file, record: (event, more) => trace.record(event, { runbook: this.name, line, ...more }) };
  }

  async run(args: Map<string, Value>, raw: Record<string, string> = {}): Promise<RunbookResult> {
    const started = performance.now();
    const seed = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const file = relative(this.home, resolve(this.checked.program.file)) || this.checked.program.file;
    this.o.trace.record({ type: "runbook", name: this.name, phase: "start", file, args: raw, seed }, { runbook: this.name });
    const result: RunbookResult = { ok: false, ms: 0, seed, ...this.totals };
    try {
      for (const s of this.checked.program.globals) await this.exec(s, this.globals);
      const main = this.checked.main!;
      result.value = await this.call(main, main.params.map((p) => args.get(p.name)), main.span, args);
      result.ok = true;
    } catch (e) {
      if (this.o.signal?.aborted) result.interrupted = true;
      else if (e instanceof RunbookError) result.error = e;
      else if (e instanceof Error && (e.name === "ConfigError" || e.name === "ProviderError")) result.error = new RunbookError(e.message, this.at());
      else throw e;
    }
    Object.assign(result, this.totals, { ms: Math.round(performance.now() - started) });
    const returned = result.value !== undefined && result.value !== null ? (typeof result.value === "string" ? result.value : JSON.stringify(result.value)) : undefined;
    this.o.trace.record(
      {
        type: "runbook",
        name: this.name,
        phase: "end",
        ms: result.ms,
        ok: result.ok,
        ...(result.interrupted && { interrupted: true }),
        ...(result.error && { error: `${result.error.at ? `line ${result.error.at.line}: ` : ""}${result.error.message}` }),
        ...(returned !== undefined && { content: returned }),
      },
      { runbook: this.name },
    );
    return result;
  }

  private at(): Span | undefined {
    return this.line ? { start: 0, end: 0, line: this.line, col: 1 } : undefined;
  }

  private fail(message: string, at: Span): never {
    throw new RunbookError(message, at);
  }

  /** Lets the person's Esc in, now and then, even in a loop that never asks a model. */
  private async tick(): Promise<void> {
    this.o.signal?.throwIfAborted();
    if (++this.ticks % 256 === 0) await new Promise((r) => setImmediate(r));
  }

  // ---------------------------------------------------------------- statements

  private async exec(s: Stmt, frame: Frame): Promise<Completion> {
    await this.tick();
    this.line = s.span.line;
    switch (s.kind) {
      case "var": {
        const value = s.init ? await this.eval(s.init, frame) : zero(s.type);
        frame.define(s.name, { value: this.fit(value, s.type, s.init?.span ?? s.span), type: s.type });
        return;
      }
      case "assign":
        await this.assign(s, frame);
        return;
      case "step": {
        const old = await this.eval(s.target, frame);
        if (typeof old !== "number") this.fail(`${s.op} counts: this is ${kindOf(old)}`, s.span);
        await this.store(s.target, (old as number) + (s.op === "++" ? 1 : -1), frame);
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
        for (const item of list as Value[]) {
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
      case "break":
      case "continue":
        return { kind: s.kind };
      case "return":
        return { kind: "return", value: s.value ? await this.eval(s.value, frame) : null };
    }
  }

  private async assign(s: Extract<Stmt, { kind: "assign" }>, frame: Frame): Promise<void> {
    const t = s.target;
    if (t.kind === "member" && t.object.kind === "name" && t.object.name === "env" && !frame.find("env")) {
      // env.mode = acceptEdits: the modes are words, as in the screen
      const value = t.field === "mode" && s.value.kind === "name" && MODES.has(s.value.name) ? s.value.name : await this.eval(s.value, frame);
      return this.setEnv(t.field, value, s.value.span);
    }
    const value = await this.eval(s.value, frame);
    if (t.kind === "name" && !frame.find(t.name)) {
      frame.define(t.name, { value });
      return;
    }
    if (s.op === "=") return this.store(t, value, frame);
    const old = await this.eval(t, frame);
    await this.store(t, arithmetic(s.op[0] as "+", old, value, s.span), frame);
  }

  /** Puts a value where an assignment says: a variable (fitted to its type) or a list's item. */
  private async store(t: Expr, value: Value, frame: Frame): Promise<void> {
    if (t.kind === "name") {
      const slot = frame.find(t.name);
      if (!slot) return this.fail(`${t.name} is not declared`, t.span);
      slot.value = slot.type ? this.fit(value, slot.type, t.span) : value;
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
        return v;
      case "model":
        if (typeof v !== "string") this.fail(`a model is named in a text ("location/provider/model"), and this is ${kindOf(v)}`, at);
        return this.ref(v as string, at);
      case "void":
        return null;
    }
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
        if (typeof v !== "string" || !MODES.has(v)) this.fail('env.mode is default, acceptEdits or plan ("default" in quotes: default is a word of the switch)', at);
        // a runbook only restricts: the mode the person gave, or a stricter one
        const asked = v as PermissionMode;
        this.ws.mode = LOOSENESS[asked] < LOOSENESS[this.given] ? asked : this.given;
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
        return this.env.fallback ?? this.o.config.fallback ?? [];
      case "temperature":
        return this.env.temperature ?? 0;
      case "mode":
        return this.ws.mode;
      case "root":
        return this.ws.root;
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

  /** env.decide: what main gave it, else the triage's model (already chosen to decide a word), else env.model. */
  private decider(at: Span): string {
    if (this.env.decide) return this.env.decide;
    const triage = this.o.config.triage?.model;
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
    }
  }

  private async callExpr(e: Extract<Expr, { kind: "call" }>, frame: Frame): Promise<Value> {
    const f = this.functions.get(e.callee);
    if (f) {
      const args: Value[] = [];
      for (const a of e.args) args.push(await this.eval(a, frame));
      return this.call(f, args, e.span);
    }
    return this.builtin(e, frame);
  }

  /** Calls a function of the runbook: its own frame, over the declarations outside the functions. */
  private async call(f: Func, args: (Value | undefined)[], at: Span, given?: Map<string, Value>): Promise<Value> {
    if (++this.depth > MAX_DEPTH) this.fail(`${f.name}() called itself ${MAX_DEPTH} times deep: a loop with no end?`, at);
    try {
      const frame = new Frame(this.globals);
      for (const [i, p] of f.params.entries()) {
        const v = args[i] !== undefined ? args[i]! : given?.get(p.name) !== undefined ? given.get(p.name)! : p.default ? await this.eval(p.default, frame) : undefined;
        if (v === undefined) this.fail(`${f.name}() needs ${p.name}`, at);
        frame.define(p.name, { value: this.fit(v!, p.type, at), type: p.type });
      }
      const done = await this.exec(f.body, frame);
      const value = done?.kind === "return" ? done.value : null;
      return f.returns.name === "void" ? null : this.fit(value, f.returns, done?.kind === "return" ? at : f.span);
    } finally {
      this.depth--;
    }
  }

  // ---------------------------------------------------------------- the marker

  private async ask(e: Ask, frame: Frame): Promise<Value> {
    const token = this.checked.tokens.get(e)!;
    const line = e.span.line;
    this.line = line;
    let question = "";
    const vars: [string, string][] = [];
    for (const p of e.parts) {
      if ("text" in p) question += p.text;
      else if ("ref" in p) {
        question += `$${p.ref}`;
        if (!vars.some(([name]) => name === p.ref)) vars.push([p.ref, asText(await this.eval(p.expr, frame))]);
      } else question += show(await this.eval(p.inline, frame));
    }
    // an ex: line puts its value where the question cites one, in quotes, as the lab measured
    const cited = vars[0]?.[0];
    const examples = e.examples.map((x): [string, string] => [cited ? question.split(`$${cited}`).join(`"${x.input}"`) : x.input, x.answer]);
    const model = e.model ? this.named(e.model, frame, e.span) : token.kind === "text" ? this.model(e.span) : this.decider(e.span);
    const d = await decide(this.o.router, this.sink(line), { question, vars, examples, token }, { model, fallback: this.env.fallback ?? this.o.config.fallback, temperature: this.env.temperature ?? 0, signal: this.o.signal });
    this.totals.inferences++;
    this.totals.inputTokens += d.inputTokens;
    this.totals.outputTokens += d.outputTokens;
    this.totals.costUsd += d.costUsd;
    let value = d.value;
    const fallback = value === undefined && e.orElse !== undefined;
    if (fallback) value = await this.eval(e.orElse!, frame);
    const why = d.error ?? (d.value === undefined ? `not in the format asked: ${JSON.stringify(d.raw.slice(0, 200))}` : undefined);
    this.sink(line).record({
      type: "decide",
      token: token.kind,
      model: d.model,
      ms: d.ms,
      ...(value !== undefined && value !== null && token.kind !== "text" && (typeof value === "boolean" || typeof value === "number" || typeof value === "string") && { value }),
      ...(token.kind === "text" && typeof value === "string" && { chars: value.length }),
      retried: d.retried,
      ...(d.thought && { thought: true }),
      ...(fallback && { default: true }),
      ...(why && { error: why }),
      content: d.asked,
    });
    this.o.onEvent?.({ type: "decide", line, question, token, model: d.model, ...(value !== undefined && { value }), ms: d.ms, retried: d.retried, ...(d.thought && { thought: true }), ...(fallback && { default: true }), ...(why && { error: why }) });
    if (value === undefined)
      this.fail(
        d.error
          ? `${d.model}: ${d.error}`
          : `${d.model} did not answer in the format asked (${formatOf(token)}), even when asked again; it said ${JSON.stringify(d.raw.trim().slice(0, 200))}. With ?? and a value after the marker, the runbook goes on with that value.`,
        e.span,
      );
    return value!;
  }

  /** The model of a ?name{ }: a model variable. */
  private named(name: string, frame: Frame, at: Span): string {
    const slot = frame.find(name) ?? this.globals.find(name);
    if (!slot || typeof slot.value !== "string") return this.fail(`${name} has no model`, at);
    return slot.value;
  }

  // ---------------------------------------------------------------- Kli's functions

  private tool(name: string, label: string, result: ToolResult, ms: number, at: Span): void {
    this.sink(at.line).record({ type: "tool", name, detail: label, ok: result.ok, ms, summary: result.summary });
    this.o.onEvent?.({ type: "tool", line: at.line, label, ok: result.ok, summary: result.summary });
    if (!result.ok) this.fail(`${label}: ${result.output}`, at);
  }

  private async builtin(e: Extract<Expr, { kind: "call" }>, frame: Frame): Promise<Value> {
    const at = e.span;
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
        const r = await this.ws.readText(path);
        this.tool("Read", `Read(${path})`, r.result, ms(), at);
        return r.text!;
      }
      case "write":
      case "append": {
        const path = text(0, "path");
        const r = await this.ws.writeText(path, show(args[1] ?? null), e.callee === "append");
        this.tool("Write", `${e.callee === "append" ? "Append" : "Write"}(${path})`, r, ms(), at);
        return null;
      }
      case "glob": {
        const pattern = text(0, "pattern");
        const r = await this.ws.files(pattern);
        this.tool("Glob", `Glob(${pattern})`, r.result, ms(), at);
        return r.paths!;
      }
      case "grep": {
        const pattern = text(0, "text");
        const where = args[1] === undefined ? "." : text(1, "place");
        const max = args[2] === undefined ? 100 : args[2];
        if (typeof max !== "number" || max < 1) return this.fail("grep()'s third argument is how many lines, at most", at);
        const r = await this.ws.search(pattern, where, max, this.o.signal);
        this.tool("Grep", `Grep(${pattern})`, r.result, ms(), at);
        return r.lines!;
      }
      case "bash":
        return this.bash(text(0, "command"), at);
      case "print": {
        const out = show(args[0] ?? null);
        this.sink(at.line).record({ type: "print", content: out });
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
        const signal = this.o.signal;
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
      case "now": {
        const d = new Date();
        const p = (n: number) => String(n).padStart(2, "0");
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
      }
    }
    return this.fail(`${e.callee}() is not one of Kli's functions`, at);
  }

  private async bash(command: string, at: Span): Promise<Value> {
    const started = performance.now();
    const r = await this.ws.command(command, this.o.signal);
    this.tool("Bash", `Bash(${command.length > 80 ? command.slice(0, 79) + "…" : command})`, r.result, Math.round(performance.now() - started), at);
    return { code: r.code, out: r.out };
  }
}

function zero(t: TypeRef): Value {
  switch (t.name) {
    case "bool":
      return false;
    case "int":
    case "num":
      return t.min !== undefined && t.min > 0 ? t.min : 0;
    case "text":
      return "";
    case "list":
      return [];
    default:
      return null;
  }
}

/** As in C: zero, an empty text and an empty list are false. */
function truthy(v: Value): boolean {
  if (Array.isArray(v)) return v.length > 0;
  return !!v;
}

function equal(a: Value, b: Value): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => equal(x, b[i]!));
  return a === b;
}

function arithmetic(op: "+" | "-" | "*" | "/" | "%", a: Value, b: Value, at: Span): Value {
  if (op === "+" && (typeof a === "string" || typeof b === "string")) return show(a) + show(b);
  if (op === "+" && Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
  if (typeof a !== "number" || typeof b !== "number") throw new RunbookError(`${op} works on numbers${op === "+" ? ", texts or two lists" : ""}, not ${kindOf(a)} and ${kindOf(b)}`, at);
  if ((op === "/" || op === "%") && b === 0) throw new RunbookError("division by zero", at);
  return op === "+" ? a + b : op === "-" ? a - b : op === "*" ? a * b : op === "/" ? a / b : a % b;
}
