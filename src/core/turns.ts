import type { GraphNode, StoredEvent } from "./trace.ts";

/**
 * A session's turns, put together from its trace, event by event: what was asked, each model call and each tool on
 * the turn's clock, and the answer. The /tracker page draws them; nothing here reads a file or a screen, so it goes
 * in the page too.
 */

export interface Step {
  /** Its place in the turn: it stays the same as the turn grows. */
  id: string;
  kind: "model" | "tool";
  /** "laptop/ollama/qwen3", or the tool's name. */
  name: string;
  /** The stack's node it belongs to ("triage": the triage before a stack). */
  node?: string;
  /** A tool's label without its name; the first line a model said. */
  detail: string;
  /** Seconds from the start of the turn. */
  start: number;
  dur: number;
  ok: boolean;
  running?: boolean;
  /** The person stopped it: not a failure. */
  stopped?: boolean;
  summary?: string;
  inTokens?: number;
  outTokens?: number;
  /** What went in and came out: asked for one step at a time (see `lite`). */
  input?: string;
  output?: string;
}

export type TurnStatus = "running" | "done" | "failed" | "interrupted";

export interface Turn {
  id: number;
  /** `later`: a CLI that stayed after its answer took a turn of its own. */
  kind: "prompt" | "runbook" | "later";
  prompt: string;
  /** One, or each of a stack's that answers side by side. */
  answers: { node?: string; text: string }[];
  error?: string;
  /** Who answered last. */
  model: string;
  /** When it started, in ms since 1970. */
  at: number;
  dur: number;
  status: TurnStatus;
  steps: Step[];
  stack?: { name: string; nodes: GraphNode[] };
  fallback?: { from: string; reason: string };
  costUsd?: number;
}

const name = (e: { provider: string; model?: string }) => (e.model ? `${e.provider}/${e.model}` : e.provider);
const line = (text = "") => (text.trim().split("\n")[0] ?? "").slice(0, 120);

/** What a CLI agent said between its tools, each message apart. */
function apart(text: string | undefined, cuts?: number[]): string | undefined {
  if (!text || !cuts?.length) return text;
  return [0, ...cuts].map((c, i) => text.slice(c, cuts[i] ?? text.length).trim()).filter(Boolean).join("\n\n");
}

/** "Bash(ls -la)" → Bash, ls -la; "docs - search (MCP)(kli)" → docs - search, kli. */
export function splitLabel(tool: string, label: string): [string, string] {
  if (label.startsWith(`${tool}(`)) return [tool, label.slice(tool.length + 1).replace(/\)$/, "")];
  const mcp = /^(.*?) \(MCP\)(?:\(([\s\S]*)\))?$/.exec(label);
  if (mcp) return [mcp[1]!, mcp[2] ?? ""];
  return [tool, label === tool ? "" : label];
}

/** A turn without what went in and out of its steps, which can be long. */
export const lite = (t: Turn): Turn => ({ ...t, steps: t.steps.map(({ input, output, ...s }) => s) });

export class TurnLog {
  readonly turns: Turn[] = [];
  root?: string;
  /** The turn of the conversation; a runbook in the background has its own. */
  private current?: Turn;
  private readonly runbooks = new Map<string, Turn>();
  /** The triage comes before the prompt it reads. */
  private held: StoredEvent[] = [];
  /** The model calls with no answer yet, by who made them. */
  private readonly open = new Map<string, Step>();
  /** How each turn would end if nothing else came. */
  private readonly outcome = new Map<Turn, TurnStatus>();

  /** Takes the next event; gives the turn it changed. */
  add(e: StoredEvent): Turn | undefined {
    if (e.type === "start") return void (this.root = e.root);
    if (e.type === "triage" || (e.node === "triage" && e.stack)) return void this.held.push(e);
    if (e.type === "prompt" && !e.node && !e.runbook && !e.rescue) return this.begin(e, "prompt", e.content ?? "");
    if (e.type === "runbook" && e.phase === "start") {
      const args = Object.entries(e.args ?? {}).map(([k, v]) => ` ${k}=${v}`).join("");
      const t = this.begin(e, "runbook", `/runbook ${e.name}${args}`);
      this.runbooks.set(e.runbook ?? e.name, t);
      return t;
    }
    if (e.type === "later") return this.later(e);
    const t = (e.runbook && this.runbooks.get(e.runbook)) || this.current;
    if (t) this.apply(t, e);
    return t;
  }

  /** Nothing is being answered any more: the turn of the conversation ends as it is. */
  idle(): Turn | undefined {
    const t = this.current;
    if (t?.status !== "running") return undefined;
    this.end(t);
    return t;
  }

  private begin(e: StoredEvent, kind: Turn["kind"], prompt: string): Turn {
    const held = kind === "prompt" ? this.held.splice(0) : [];
    if (kind !== "runbook") this.idle();
    // the first thing held is the triage's request
    const t: Turn = { id: this.turns.length + 1, kind, prompt, answers: [], model: "", at: Date.parse(held[0]?.ts ?? e.ts), dur: 0, status: "running", steps: [] };
    this.turns.push(t);
    this.outcome.set(t, "interrupted");
    if (kind !== "runbook") this.current = t;
    for (const h of held) this.apply(t, h);
    return t;
  }

  private end(t: Turn, status = this.outcome.get(t) ?? "interrupted"): void {
    for (const [key, step] of this.open)
      if (t.steps.includes(step)) {
        Object.assign(step, { running: false, stopped: true });
        this.open.delete(key);
      }
    t.status = status;
  }

  /** The tools of a CLI's own turn come just before it, with no time of their own: they are its, not the last turn's. */
  private later(e: StoredEvent & { type: "later" }): Turn {
    const before = this.current;
    const tools: Step[] = [];
    while (before?.steps.at(-1)?.kind === "tool" && before.steps.at(-1)!.dur === 0) tools.unshift(before.steps.pop()!);
    if (before) {
      before.dur = before.steps.reduce((m, s) => Math.max(m, s.start + s.dur), 0);
      // as the last call left it: a tool that comes after a call looks like a stop, and these were not of this turn
      const call = before.steps.findLast((s) => s.kind === "model" && !s.node);
      if (before.status === "running" && call && !call.running) this.outcome.set(before, call.stopped ? "interrupted" : call.ok ? "done" : "failed");
    }
    const t = this.begin(e, "later", "");
    t.model = e.provider;
    t.steps = tools.map((s, i) => ({ ...s, id: `s${i}`, start: 0 }));
    if (e.content) t.answers = [{ text: e.content }];
    if (e.error) t.error = e.error;
    this.end(t, e.error ? "failed" : "done");
    return t;
  }

  private apply(t: Turn, e: StoredEvent): void {
    const at = (Date.parse(e.ts) - t.at) / 1000;
    const who = [e.node, e.runbook, e.line, e.item, e.rescue].join("|");
    const own = !e.node;
    const settle = (s: TurnStatus) => {
      if (!own) return;
      this.outcome.set(t, s);
      // a fallback after a runbook's end
      if (t.status !== "running" && t.kind === "runbook" && s !== "interrupted") t.status = s;
    };
    const step = (s: Omit<Step, "id">): Step => {
      const made: Step = { id: `s${t.steps.length}`, ...s, start: Math.max(0, s.start), ...(e.node && { node: e.node }) };
      t.steps.push(made);
      return made;
    };
    /** The call that ends now, with how long it took. */
    const close = (ms: number, more: Partial<Step>) => {
      const made = this.open.get(who) ?? step({ kind: "model", name: name(e as { provider: string; model?: string }), detail: "", start: at - ms / 1000, dur: 0, ok: true });
      this.open.delete(who);
      Object.assign(made, { running: false, dur: ms / 1000, ...more });
    };
    switch (e.type) {
      case "request":
        this.open.set(who, step({ kind: "model", name: name(e), detail: e.line ? `L${e.line}` : "", start: at, dur: 0, ok: true, running: true }));
        if (own) t.model = name(e);
        settle("interrupted");
        break;
      case "response": {
        const said = apart(e.content, e.cuts);
        close(e.ms, { detail: line(e.content) || (e.line ? `L${e.line}` : ""), inTokens: e.inputTokens, outTokens: e.outputTokens, output: said });
        if (e.costUsd !== undefined) t.costUsd = (t.costUsd ?? 0) + e.costUsd;
        if (own && said && (t.kind !== "runbook" || e.rescue)) t.answers = [{ text: said }];
        settle("done");
        break;
      }
      case "failure":
        close(e.ms, { ok: false, detail: line(e.error), output: e.error });
        if (own) t.error = e.error;
        settle("failed");
        break;
      case "interrupted":
        close(e.ms, { stopped: true, detail: "interrupted" });
        settle("interrupted");
        break;
      case "fallback":
        if (own) {
          t.fallback = { from: e.from, reason: e.reason };
          t.error = undefined;
        }
        break;
      case "rescue":
        t.fallback = { from: e.where, reason: e.reason };
        break;
      case "tool": {
        const [tool, detail] = splitLabel(e.name, e.detail);
        // before 1.8.0 a CLI agent's output was in `content`, where Kli's tools have their input as JSON
        const input = !e.agent && e.content?.startsWith("{") ? e.content : undefined;
        const output = e.output ?? (input === undefined ? e.content : undefined);
        step({ kind: "tool", name: tool, detail, start: at - e.ms / 1000, dur: e.ms / 1000, ok: e.ok, summary: e.summary, input, output });
        // Kli's own tools run between two calls: a turn that ends at one was stopped there
        if (!this.open.has(who)) settle("interrupted");
        break;
      }
      case "stack":
        if (e.phase === "start") {
          if (t.kind === "prompt" && !t.stack) t.stack = { name: e.name, nodes: e.graph ?? (e.nodes ?? []).map((id) => ({ id, model: "" })) };
        } else if (t.stack) this.outcome.set(t, e.interrupted ? "interrupted" : e.ok ? "done" : "failed");
        break;
      case "node": {
        const node = t.stack?.nodes.find((n) => n.id === e.node);
        if (!node) break;
        node.model = e.model;
        // without the graph (before 1.8.0) every answer shows
        if (e.content && (node.output || !t.stack!.nodes.some((n) => n.output))) t.answers = [...t.answers, { node: node.id, text: e.content }];
        break;
      }
      case "runbook":
        if (e.content) t.answers = [{ text: e.content }];
        if (e.error) t.error = e.error;
        this.end(t, e.interrupted ? "interrupted" : e.ok ? "done" : "failed");
        this.outcome.set(t, t.status);
        break;
    }
    t.dur = t.steps.reduce((m, s) => Math.max(m, s.start + s.dur), t.dur);
  }
}
