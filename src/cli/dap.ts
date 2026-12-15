/**
 * kli dap: the runbook debugger (docs/kli.md, "O depurador"), speaking the Debug Adapter Protocol on stdin and stdout,
 * written by hand like kli lsp. It runs a runbook as kli run does (no one to ask: the permission mode says what goes
 * through), with a Debugger (src/core/runbook/debug.ts) that holds it at a breakpoint, a step, a question's request
 * and its answer (with the P), and where it fails. A person sees the variables, forces a question's answer, and goes
 * back in time: the run runs again from its own trace, without asking a model, to the statement before.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import {
  checkRunbook,
  Debugger,
  formatOf,
  mainArguments,
  MODES,
  parseRunbook,
  readTape,
  RunbookError,
  runbookChecks,
  RunbookRunner,
  runbookName,
  statementLines,
  typeText,
  Workspace,
  type Checked,
  type Config,
  type DebugFrame,
  type DebugMarker,
  type DebugScope,
  type DebugSlot,
  type DebugStop,
  type DebugTarget,
  type PermissionMode,
  type RunbookEvent,
  type RunbookResult,
  type Tape,
  type Value,
} from "../core/index.ts";
import type { Router } from "../core/router.ts";
import type { Trace } from "../core/trace.ts";
import { returned, runbookFooter, runbookLine, runbookProblem } from "./runbook-view.ts";

/** What kli dap runs a runbook with: Kli's config, its router, where the traces are, and a trace for the debugging. */
export interface DapCore {
  config: Config;
  router: Router;
  sessionsDir: string;
  trace(): Trace;
}

export interface DapEnv {
  /** Kli's config, opened when the editor launches a runbook; it throws when there is none, or it does not load. */
  open(): DapCore;
  version?: string;
}

interface Request {
  seq: number;
  type: string;
  command: string;
  /** JSON of many forms, one per command. */
  arguments?: any;
}

/** What the editor launches: launch.json's configuration, or the one the extension makes for F5. */
export interface Launch {
  program: string;
  cwd?: string;
  /** main's arguments: { name: value }, or ["name=value", …]. */
  args?: Record<string, string> | string[];
  permissionMode?: string;
  stopOnEntry?: boolean;
  /** Run without debugging (Ctrl+F5): no stops. */
  noDebug?: boolean;
  /** Follow a run from its trace: true for the runbook's last one, or a session's id. */
  replay?: boolean | string;
  /** -m: the model when the runbook names none. */
  model?: string;
}

/** A variable as the protocol shows it. */
interface Variable {
  name: string;
  value: string;
  type?: string;
  variablesReference: number;
  evaluateName?: string;
}

/** One launch: the runbook checked, its arguments, where and how it runs, the trace its runs go to. */
interface Program {
  file: string;
  source: string;
  checked: Checked;
  values: Map<string, Value>;
  raw: Record<string, string>;
  cwd: string;
  mode: PermissionMode;
  noDebug: boolean;
  stopOnEntry: boolean;
  model?: string;
  tape?: Tape;
  core: DapCore;
  trace: Trace;
}

/** A run of the launch: the first, or the one going back started, from the trace. */
interface Running {
  runner: RunbookRunner;
  controller: AbortController;
  debugger?: Debugger;
  done: Promise<void>;
  /** Going back ended it: the run after it is the one shown. */
  superseded?: boolean;
}

/** What a reference of the Variables view opens: its children; the question's (whose answer can be set). */
interface Ref {
  children: () => Variable[];
  question?: true;
}

/** A frame of the Call Stack: a function's, or the question the run is at. */
type ShownFrame = { thread: string; frame: DebugFrame; scope?: DebugScope } | { thread: string; marker: NonNullable<DebugStop["marker"]> };

/** A file as one name: the editor and the run may name it by two paths (a link, /tmp and /private/tmp). */
const keys = new Map<string, string>();
export function fileKey(path: string): string {
  let k = keys.get(path);
  if (k === undefined) {
    try {
      k = realpathSync(path);
    } catch {
      k = resolve(path);
    }
    keys.set(path, k);
  }
  return k;
}

const PATH = /^(env\.)?[\p{L}_][\p{L}\p{N}_]*(\.[\p{L}_][\p{L}\p{N}_]*|\[\d+\])*$/u;

export class DapServer {
  private seq = 1;
  /** The protocol's lines and columns may start at 0: the editor says so in initialize. */
  private lineBase = 1;
  private colBase = 1;
  private program?: Program;
  private running?: Running;
  /** The breakpoints' lines, by file. */
  private readonly breakpoints = new Map<string, number[]>();
  /** The threads' ids: the run's own line is 1, each item of a parallel foreach the next one, by its place. */
  private readonly threadIds = new Map<string, number>([["", 1]]);
  private refs = new Map<number, Ref>();
  private frames = new Map<number, ShownFrame>();
  private nextId = 1;
  private stop?: DebugStop;
  /** What follows a response: the initialized event, the run starting, going back, the end. */
  private after?: () => void;

  constructor(
    private readonly send: (m: object) => void,
    private readonly env: DapEnv,
    private readonly exit: (code: number) => void = (code) => process.exit(code),
  ) {}

  handle(m: Request): void {
    if (m.type !== "request") return;
    void this.dispatch(m.command, m.arguments ?? {}).then(
      (body) => this.respond(m, true, body),
      (e) => this.respond(m, false, undefined, (e as Error).message),
    );
  }

  private respond(m: Request, success: boolean, body?: unknown, message?: string): void {
    this.send({ seq: this.seq++, type: "response", request_seq: m.seq, success, command: m.command, ...(message && { message }), ...(body !== undefined && body !== null && { body }) });
    const after = this.after;
    this.after = undefined;
    after?.();
  }

  private event(event: string, body?: object): void {
    this.send({ seq: this.seq++, type: "event", event, ...(body && { body }) });
  }

  private output(category: "console" | "stdout" | "stderr", text: string, at?: { file: string; line: number }): void {
    this.event("output", { category, output: text.endsWith("\n") ? text : `${text}\n`, ...(at && { source: { name: basename(at.file), path: at.file }, line: this.outLine(at.line) }) });
  }

  private outLine(line: number): number {
    return line - 1 + this.lineBase;
  }
  private inLine(line: number): number {
    return line + 1 - this.lineBase;
  }

  private async dispatch(command: string, args: any): Promise<unknown> {
    switch (command) {
      case "initialize":
        this.lineBase = args.linesStartAt1 === false ? 0 : 1;
        this.colBase = args.columnsStartAt1 === false ? 0 : 1;
        this.after = () => this.event("initialized");
        return {
          supportsConfigurationDoneRequest: true,
          supportsStepBack: true,
          supportsSetVariable: true,
          supportsEvaluateForHovers: true,
          supportsTerminateRequest: true,
          supportsExceptionInfoRequest: true,
        };
      case "launch":
        this.program = this.load(args as Launch);
        return undefined;
      case "setBreakpoints":
        return this.setBreakpoints(args);
      case "setExceptionBreakpoints":
        return {};
      case "configurationDone":
        this.after = () => this.start();
        return undefined;
      case "threads":
        return { threads: this.threads() };
      case "stackTrace":
        return this.stackTrace(args);
      case "scopes":
        return this.scopes(args.frameId);
      case "variables":
        return { variables: this.refs.get(args.variablesReference)?.children() ?? [] };
      case "setVariable":
        return this.setVariable(args);
      case "evaluate":
        return this.evaluate(args);
      // the run goes on after the response: a stop it reaches is said after it, as the editor expects
      case "continue":
        this.after = () => this.resume("continue");
        return { allThreadsContinued: true };
      case "next":
        this.after = () => this.resume("next");
        return undefined;
      case "stepIn":
        this.after = () => this.resume("in");
        return undefined;
      case "stepOut":
        this.after = () => this.resume("out");
        return undefined;
      case "pause":
        this.running?.debugger?.pause();
        return undefined;
      case "stepBack":
      case "reverseContinue":
        return this.back(command === "stepBack" ? "step" : "continue");
      case "exceptionInfo": {
        const e = this.stop?.error;
        if (!e) throw new Error("the run is not stopped at an error");
        return { exceptionId: "RunbookError", description: e.message, breakMode: "always" };
      }
      case "terminate":
        await this.end();
        return undefined;
      case "disconnect":
        await this.end();
        this.after = () => this.exit(0);
        return undefined;
    }
    throw new Error(`kli dap does not do ${command}`);
  }

  // ------------------------------------------------------------ the launch

  /** The runbook the editor launches, read and checked as kli run does; its problems, each with its line. */
  private load(l: Launch): Program {
    if (!l.program) throw new Error("launch needs program: the runbook's path");
    let core: DapCore;
    try {
      core = this.env.open();
    } catch (e) {
      throw new Error(`Kli's config: ${(e as Error).message}`);
    }
    const cwd = resolve(l.cwd ?? process.cwd());
    // the path as the editor names it: the frames point the editor at it (fileKey only matches the breakpoints)
    const file = resolve(cwd, l.program);
    if (!existsSync(file)) throw new Error(`runbook not found: ${file}`);
    let tape: Tape | undefined;
    if (l.replay) {
      const t = readTape(core.sessionsDir, { ...(typeof l.replay === "string" && { session: l.replay }), file });
      if ("problem" in t) throw new Error(t.problem);
      tape = t;
    }
    const model = l.model ?? tape?.model;
    if (model) core.router.target(model);
    const source = readFileSync(file, "utf8");
    const { resolve: models, options } = runbookChecks(core.config, core.router, dirname(file));
    let checked: Checked;
    try {
      checked = checkRunbook(parseRunbook(source, file), models, options);
    } catch (e) {
      if (e instanceof RunbookError) throw this.problems(file, source, [e]);
      throw e;
    }
    if (checked.errors.length) throw this.problems(file, source, checked.errors);
    const given: Record<string, string> = Array.isArray(l.args)
      ? Object.fromEntries(l.args.map((a) => (a.includes("=") ? [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)] : [a, ""])))
      : (l.args ?? {});
    const raw = Object.keys(given).length ? given : (tape?.args ?? {});
    let values: Map<string, Value>;
    try {
      values = mainArguments(checked.main!, raw);
    } catch (e) {
      if (e instanceof RunbookError) throw this.problems(file, source, [e]);
      throw e;
    }
    const mode = MODES.find((m) => m === l.permissionMode) ?? "default";
    return { file, source, checked, values, raw, cwd, mode, noDebug: !!l.noDebug, stopOnEntry: !!l.stopOnEntry, ...(model && { model }), ...(tape && { tape }), core, trace: core.trace() };
  }

  /** The problems, each with its line, in the Debug Console; the launch fails saying the first. */
  private problems(file: string, source: string, errors: RunbookError[]): Error {
    for (const e of errors) this.output("stderr", runbookProblem(file, source, e, false));
    const first = errors[0]!;
    return new Error(`${basename(file)}${first.at ? `:${first.at.line}` : ""}: ${first.message}`);
  }

  /** The lines that stop the run in a file: a line with no statement moves to the next one that has. */
  private setBreakpoints(args: any): { breakpoints: object[] } {
    const path: string | undefined = args.source?.path;
    if (!path) return { breakpoints: [] };
    const file = fileKey(path);
    const asked: number[] = (args.breakpoints ?? (args.lines ?? []).map((line: number) => ({ line }))).map((b: { line: number }) => this.inLine(b.line));
    let lines: number[] | undefined;
    try {
      lines = statementLines(parseRunbook(readFileSync(file, "utf8"), file));
    } catch {
      lines = undefined;
    }
    const out = asked.map((line) => {
      if (!lines) return { verified: false, line: this.outLine(line), message: "the runbook does not read: its problems first" };
      const at = lines.find((x) => x >= line);
      return at ? { verified: true, line: this.outLine(at) } : { verified: false, line: this.outLine(line), message: "no statement from this line on" };
    });
    const set = out.filter((b) => b.verified).map((b) => this.inLine(b.line));
    this.breakpoints.set(file, set);
    this.running?.debugger?.setBreakpoints(file, set);
    return { breakpoints: out };
  }

  // ------------------------------------------------------------ the run

  /** A run of the launch: the first one, or one going back in time, which follows the trace to its target. */
  private start(target?: DebugTarget, tape?: Tape): void {
    const p = this.program;
    if (!p) {
      this.event("terminated");
      return;
    }
    const controller = new AbortController();
    const workspace = new Workspace(p.cwd);
    workspace.mode = p.mode;
    workspace.alone = "kli dap has no one to ask";
    workspace.editsWay = "the launch's permissionMode (kli.runbook.permissionMode) lets file edits through";
    const debug = p.noDebug
      ? undefined
      : new Debugger({ fileKey, onStop: (s) => this.stopped(s), onThread: (t, phase) => this.event("thread", { reason: phase === "start" ? "started" : "exited", threadId: this.threadId(t) }), stopOnEntry: p.stopOnEntry && !target, ...(target && { target }) });
    if (debug) for (const [f, lines] of this.breakpoints) debug.setBreakpoints(f, lines);
    const replay = tape ?? p.tape;
    const running = {} as Running;
    const runner = new RunbookRunner(p.checked, {
      router: p.core.router,
      trace: p.trace,
      workspace,
      config: p.core.config,
      ...(p.model && { model: p.model }),
      ...(replay && { replay }),
      signal: controller.signal,
      check: runbookChecks(p.core.config, p.core.router, p.cwd),
      ...(debug && { debug }),
      onEvent: (e) => this.shown(e, running),
    });
    Object.assign(running, { runner, controller, debugger: debug });
    running.done = runner
      .run(p.values, p.raw)
      .then((r) => this.ended(running, r), (e) => this.crashed(running, e))
      .finally(() => workspace.close());
    this.running = running;
  }

  /** What the run does, in the Debug Console as kli run says it; going back, only where it stops following its trace. */
  private shown(e: RunbookEvent, running: Running): void {
    if (running.superseded) return;
    if (running.debugger?.travelling && e.type !== "replay") return;
    const line = runbookLine(e, false);
    if (line === undefined) return;
    const p = this.program!;
    // a line of the runbook launched links to it; one of a runbook it includes says its name (achar-codigo:L7)
    this.output(e.type === "print" ? "stdout" : "console", line, e.runbook || typeof e.line !== "number" ? undefined : { file: p.file, line: e.line });
  }

  private ended(running: Running, r: RunbookResult): void {
    if (running.superseded) return;
    const p = this.program!;
    // one of a runbook it includes is said in that one's file (runbookProblem reads where)
    if (r.error) this.output("stderr", runbookProblem(p.file, p.source, r.error, false));
    this.output("console", runbookFooter(running.runner.name, r, p.trace.id, false));
    const out = returned(r.value);
    if (r.ok && out) this.output("stdout", out);
    this.finish(r.interrupted ? 130 : r.ok ? 0 : 1);
  }

  private crashed(running: Running, e: unknown): void {
    if (running.superseded) return;
    this.output("stderr", `kli dap: ${(e as Error).stack ?? e}`);
    this.finish(1);
  }

  private finish(code: number): void {
    this.running = undefined;
    this.stop = undefined;
    this.event("exited", { exitCode: code });
    this.event("terminated");
  }

  /** The person ended the debugging: the run stops (interrupted), and says so. */
  private async end(): Promise<void> {
    const r = this.running;
    if (!r) return;
    r.debugger?.abort();
    r.controller.abort();
    await Promise.race([r.done, new Promise((y) => setTimeout(y, 5000))]);
  }

  private stopped(s: DebugStop): void {
    this.stop = s;
    this.clear();
    const marker = s.marker && (s.marker.phase === "ask" ? `the request to ${s.marker.model}${s.marker.replayed ? " (the trace gives its answer back)" : ""}` : `the answer of ${s.marker.answer?.model ?? s.marker.model}`);
    this.event("stopped", {
      reason: s.reason,
      threadId: this.threadId(s.thread),
      allThreadsStopped: true,
      ...((s.description ?? marker) && { description: s.description ?? marker }),
      ...(s.error && { text: s.error.message }),
    });
  }

  private resume(how: "continue" | "in" | "next" | "out"): void {
    const d = this.running?.debugger;
    if (!d) return;
    this.stop = undefined;
    this.clear();
    d.resume(how);
  }

  /**
   * Going back in time: the run that is held ends, and the launch runs again from its own trace, without asking a model
   * or doing again what changes the folder, until the statement before (or the last breakpoint before). What it read
   * is read again, and a file that changed ends the trace there; the files it wrote stay as they are.
   */
  private back(how: "step" | "continue"): undefined {
    const d = this.running?.debugger;
    const p = this.program;
    if (!d || !p) throw new Error("the run is not stopped in the debugger");
    if (p.core.config.sessions?.content === false) throw new Error('going back runs the run again from its trace, and this trace keeps no content (the config\'s "sessions": { "content": false })');
    const target = d.back(how);
    if (!target) throw new Error("nothing before this: the run is at its first statement");
    this.after = () => void this.travel(target);
    return undefined;
  }

  private async travel(target: DebugTarget): Promise<void> {
    const r = this.running!;
    const p = this.program!;
    r.superseded = true;
    r.debugger?.abort();
    r.controller.abort();
    await r.done;
    this.stop = undefined;
    this.clear();
    const tape = readTape(p.core.sessionsDir, { session: p.trace.id, file: p.file });
    if ("problem" in tape) {
      this.output("stderr", `kli dap: going back: ${tape.problem}`);
      this.finish(1);
      return;
    }
    this.output("console", `↺ ${target.description ?? "back"}: the run again from its trace, without asking a model or doing again what it did`);
    this.start(target, tape);
  }

  // ------------------------------------------------------------ what the editor shows

  private threadId(thread: string): number {
    let id = this.threadIds.get(thread);
    if (id === undefined) this.threadIds.set(thread, (id = this.threadIds.size + 1));
    return id;
  }

  private threadOf(id: number): string {
    for (const [t, i] of this.threadIds) if (i === id) return t;
    return "";
  }

  private threads(): { id: number; name: string }[] {
    const name = this.running?.runner.name ?? (this.program ? runbookName(this.program.file) : "runbook");
    const out = [{ id: 1, name: `runbook ${name}` }];
    for (const t of this.running?.debugger?.threads ?? []) {
      if (!t) continue;
      // @<runbook>:<line>:<col>:<k>:<j>: the item j of the loop at that line
      const [rb, line, , , j] = t.slice(t.lastIndexOf("@") + 1).split(":");
      out.push({ id: this.threadId(t), name: `item ${j} · ${rb}:L${line}` });
    }
    return out;
  }

  private stackTrace(args: any): { stackFrames: object[]; totalFrames: number } {
    const thread = this.threadOf(args.threadId ?? 1);
    const d = this.running?.debugger;
    const stop = this.stop;
    const frames = stop?.thread === thread ? stop.frames : (d?.framesOf(thread) ?? []);
    const main = this.running?.runner.name;
    const out: object[] = [];
    if (stop?.thread === thread && stop.marker) {
      const m = stop.marker;
      const id = this.id();
      this.frames.set(id, { thread, marker: m });
      // the text as written, as the screen shows a marker: \ and " escaped
      const text = m.question.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\s+/g, " ");
      const q = text.length > 48 ? `${text.slice(0, 47)}…` : text;
      out.push({ id, name: `?("${q}") · ${m.phase === "ask" ? "asks" : "answered by"} ${m.answer?.model ?? m.model}`, source: { name: basename(m.file), path: m.file }, line: this.outLine(m.line), column: m.col - 1 + this.colBase, endLine: this.outLine(m.endLine), endColumn: m.endCol - 1 + this.colBase });
    }
    for (const f of frames) {
      const id = this.id();
      this.frames.set(id, { thread, frame: f });
      out.push({ id, name: `${f.runbook !== main ? `${f.runbook}: ` : ""}${f.name ? `${f.name}()` : "(declarations)"}`, source: { name: basename(f.file), path: f.file }, line: this.outLine(f.line), column: f.col - 1 + this.colBase });
    }
    return { stackFrames: out, totalFrames: out.length };
  }

  private scopes(frameId: number): { scopes: object[] } {
    const f = this.frames.get(frameId);
    if (!f) return { scopes: [] };
    if ("marker" in f) {
      const m = f.marker;
      return { scopes: [{ name: m.phase === "ask" ? "Question · before it is asked" : "Question · answered", variablesReference: this.ref({ children: () => this.question(m), question: true }), expensive: false, presentationHint: "locals" }] };
    }
    const seen = (): DebugScope => (f.scope ??= f.frame.scope?.() ?? { locals: [], globals: [], env: [] });
    return {
      scopes: [
        { name: "Locals", variablesReference: this.ref({ children: () => seen().locals.map(([n, s]) => this.slot(n, s)) }), expensive: false, presentationHint: "locals" },
        { name: "Globals", variablesReference: this.ref({ children: () => seen().globals.map(([n, s]) => this.slot(n, s)) }), expensive: false },
        { name: "env", variablesReference: this.ref({ children: () => seen().env.map(([n, v]) => this.variable(n, v, undefined, `env.${n}`)) }), expensive: false },
      ],
    };
  }

  /** The question the run is at: its answer (which can be set), who is asked, the format, the request, and the P. */
  private question(m: NonNullable<DebugStop["marker"]>): Variable[] {
    const a = m.answer;
    const forced = this.running?.debugger?.forcedAnswer;
    const format = formatOf(m.token);
    const out: Variable[] = [];
    const answer = forced !== undefined ? `${shown(forced)} · forced: ${m.phase === "ask" ? "no model is asked" : "in the place of the model's answer"}`
      : a ? (a.value !== undefined ? `${shown(a.value)}${a.forced ? " · forced" : ""}` : `no answer: ${a.error ?? "not in the format asked"}`)
      : m.replayed ? "not asked: the trace gives it back (set it to force another)"
      : "not asked yet (set it to answer without asking)";
    out.push({ name: "answer", value: answer, type: format ?? "text", variablesReference: 0 });
    out.push({ name: "model", value: m.model, variablesReference: 0 });
    out.push({ name: "format", value: format ?? "a text: no format line", variablesReference: 0 });
    out.push({ name: "question", value: JSON.stringify(m.question), variablesReference: 0 });
    out.push({ name: "request", value: `${m.messages.length} message${m.messages.length === 1 ? "" : "s"}, as the model gets them`, variablesReference: this.ref({ children: () => m.messages.map((x, i) => ({ name: `${i + 1} ${x.role}`, value: x.content, variablesReference: 0 })) }) });
    if (a) {
      out.push({ name: "raw", value: a.replayed ? "(given back from the trace: no model was asked)" : JSON.stringify(a.raw), variablesReference: 0 });
      if (a.p !== undefined) out.push({ name: "p", value: a.p.toFixed(4), variablesReference: 0 });
      if (a.probs) {
        const probs = Object.entries(a.probs).sort((x, y) => y[1] - x[1]);
        out.push({ name: "distribution", value: probs.slice(0, 4).map(([k, p]) => `${k} ${p.toFixed(3)}`).join(" · "), variablesReference: this.ref({ children: () => probs.map(([k, p]) => ({ name: k, value: p.toFixed(6), variablesReference: 0 })) }) });
      } else if (a.unread) out.push({ name: "p", value: `none: ${a.unread}`, variablesReference: 0 });
      out.push({ name: "time", value: a.replayed ? "↺ replayed" : `${(a.ms / 1000).toFixed(1)}s${a.retried ? " · asked again" : ""}`, variablesReference: 0 });
      if (a.model !== m.model) out.push({ name: "answered by", value: a.model, variablesReference: 0 });
    }
    return out;
  }

  private slot(name: string, s: DebugSlot): Variable {
    return this.variable(name, s.value, s.type ? typeText(s.type) : undefined, name, s.spread);
  }

  private variable(name: string, v: Value, type: string | undefined, path: string, spread?: DebugSlot["spread"]): Variable {
    const probs = spread && "probs" in spread ? Object.entries(spread.probs).sort((a, b) => b[1] - a[1]) : undefined;
    const children: (() => Variable[]) | undefined = Array.isArray(v)
      ? () => v.map((x, i) => this.variable(`[${i}]`, x, undefined, `${path}[${i}]`))
      : v !== null && typeof v === "object"
        ? () => Object.entries(v).map(([k, x]) => this.variable(k, x, undefined, `${path}.${k}`))
        : probs
          ? () => probs.map(([k, p]) => ({ name: `p(${k})`, value: p.toFixed(6), variablesReference: 0 }))
          : undefined;
    const p = probs && v !== null && typeof v !== "object" ? spread && "probs" in spread ? spread.probs[typeof v === "boolean" ? (v ? "yes" : "no") : String(v)] : undefined : undefined;
    return { name, value: `${shown(v)}${p !== undefined ? ` · p ${p.toFixed(3)}` : ""}`, ...(type && { type }), variablesReference: children ? this.ref({ children }) : 0, evaluateName: path };
  }

  /** Only a question's answer is set: the other variables are what the runbook made of the answers. */
  private setVariable(args: any): { value: string } {
    const r = this.refs.get(args.variablesReference);
    if (!r?.question || args.name !== "answer") throw new Error("only a question's answer can be set: step into the question (F11) and set its answer; the other variables are what the runbook made of the answers");
    const d = this.running?.debugger;
    let text = String(args.value ?? "").trim();
    // typed with quotes, as the Variables view shows a text
    if (/^".*"$/s.test(text)) {
      try {
        text = JSON.parse(text);
      } catch {}
    }
    const why = d ? d.force(text) : "the run is not stopped in the debugger";
    if (why) throw new Error(why);
    return { value: `${shown(text)} · forced` };
  }

  /** The Debug Console and the hover read variables as the runbook names them: x, x.campo, x[0], env.model. */
  private evaluate(args: any): { result: string; variablesReference: number } {
    const expression = String(args.expression ?? "").trim();
    const f = args.frameId !== undefined ? this.frames.get(args.frameId) : undefined;
    const frame = f && "frame" in f ? f : undefined;
    const scope = frame ? (frame.scope ??= frame.frame.scope?.() ?? { locals: [], globals: [], env: [] }) : this.stop?.frames[0]?.scope?.();
    if (!PATH.test(expression) || !scope) throw new Error("the debug console reads the variables as the runbook names them: x, x.campo, x[0], env.model");
    const parts = expression.match(/[\p{L}_][\p{L}\p{N}_]*|\[\d+\]/gu)!;
    let v: Value | undefined;
    let type: string | undefined;
    let spread: DebugSlot["spread"];
    if (parts[0] === "env" && expression.startsWith("env.")) {
      v = scope.env.find(([n]) => n === parts[1])?.[1];
      parts.splice(0, 2);
    } else {
      const s = scope.locals.find(([n]) => n === parts[0])?.[1] ?? scope.globals.find(([n]) => n === parts[0])?.[1];
      v = s?.value;
      type = s?.type ? typeText(s.type) : undefined;
      spread = s?.spread;
      parts.shift();
    }
    for (const part of parts) {
      if (v === undefined || v === null) break;
      v = part.startsWith("[") ? (Array.isArray(v) ? v[Number(part.slice(1, -1))] : undefined) : !Array.isArray(v) && typeof v === "object" ? (v as Record<string, Value>)[part] : undefined;
      type = undefined;
      spread = undefined;
    }
    if (v === undefined) throw new Error(`no ${expression} here`);
    const x = this.variable(expression, v, type, expression, spread);
    return { result: x.value, variablesReference: x.variablesReference };
  }

  private id(): number {
    return this.nextId++;
  }

  private ref(r: Ref): number {
    const id = this.id();
    this.refs.set(id, r);
    return id;
  }

  /** What a stop showed goes when the run goes on: its frames and references. */
  private clear(): void {
    this.refs = new Map();
    this.frames = new Map();
  }
}

/** A value as the runbook writes it: true and false, a text in quotes, a list's items, a struct's fields. */
function shown(v: Value): string {
  if (v === null) return "nothing";
  if (typeof v === "string") return JSON.stringify(v.length > 2000 ? `${v.slice(0, 1999)}…` : v);
  if (typeof v !== "object") return String(v);
  if (Array.isArray(v)) {
    const items = v.slice(0, 5).map((x) => (x !== null && typeof x === "object" ? (Array.isArray(x) ? `[…]` : "{…}") : shown(x)));
    return `[${items.join(", ")}${v.length > 5 ? ", …" : ""}] (${v.length})`;
  }
  const fields = Object.entries(v).slice(0, 4).map(([k, x]) => `${k}: ${x !== null && typeof x === "object" ? "…" : shown(x)}`);
  return `{${fields.join(", ")}${Object.keys(v).length > 4 ? ", …" : ""}}`;
}

/** Reads the protocol's messages from stdin until the editor goes away, and answers on stdout. */
export async function serveDap(env: DapEnv): Promise<number> {
  const write = (m: object) => {
    const body = Buffer.from(JSON.stringify(m), "utf8");
    process.stdout.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body]));
  };
  // after disconnect: out once what was written is (a pipe takes it later), or the editor reads a broken message
  const server = new DapServer(write, env, (code) => process.stdout.write("", () => process.exit(code)));
  let buf = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    buf = Buffer.concat([buf, chunk as Buffer]);
    for (;;) {
      const head = buf.indexOf("\r\n\r\n");
      if (head < 0) break;
      const length = Number(/content-length:\s*(\d+)/i.exec(buf.subarray(0, head).toString("ascii"))?.[1]);
      if (!Number.isFinite(length)) {
        buf = buf.subarray(head + 4);
        continue;
      }
      if (buf.length < head + 4 + length) break;
      const body = buf.subarray(head + 4, head + 4 + length).toString("utf8");
      buf = buf.subarray(head + 4 + length);
      let m: Request;
      try {
        m = JSON.parse(body);
      } catch {
        continue;
      }
      server.handle(m);
    }
  }
  return 0;
}
