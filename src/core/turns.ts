import type { GraphNode, StoredEvent } from "./trace.ts";

type Decide = StoredEvent & { type: "decide" };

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
  /** Where in the runbook it happened: "L7", "L7 [3]" in an item, "other:L7" in a runbook it calls. */
  place?: string;
  /** What went in and came out: asked for one step at a time (see `lite`). */
  input?: string;
  output?: string;
}

/** What a runbook asked of a model at a line: a question, a task, or what a vote or several orders came to. */
export interface Mark {
  /** Its place in the turn: it stays the same as the turn grows. */
  id: string;
  kind: "question" | "task" | "vote" | "orders";
  /** As a step's; `line` is the same without the item. */
  place: string;
  line: string;
  /** Its words, cut; the whole message is in `input`. */
  what: string;
  /** The values it cites, cut, on one line: "coruja", or "n: 1 · de: x" when there are more. */
  given?: string;
  /** What the answer had to be: bool, option, number, text, json list<D>… */
  token?: string;
  model: string;
  start: number;
  dur: number;
  ok: boolean;
  running?: boolean;
  stopped?: boolean;
  /** The answer on one line; none: there was no answer that could be used. */
  value?: string;
  /** What is worth knowing of how it was answered: "asked again", "?? value", "replayed"… */
  notes: string[];
  error?: string;
  /** Each answer's probability, when the runbook reads it. */
  spread?: Record<string, number>;
  /** What each model of a vote, or each order, said (null: nothing that counts). */
  each?: { who: string; said: string | null }[];
  /** The files a task changed. */
  changed?: string[];
  /** The model calls and the tools it took, by their id. */
  steps: string[];
  input?: string;
  output?: string;
}

export type TurnStatus = "running" | "done" | "failed" | "interrupted";

export interface Turn {
  id: number;
  /** `later`: a CLI that stayed after its answer took a turn of its own. `merge`: another session came into this one. */
  kind: "prompt" | "runbook" | "later" | "merge";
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
  /** A runbook's questions and tasks. */
  marks?: Mark[];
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

/** What a wake-up sent in the place of the person's words. */
const WAKE = '<note from="kli">';
export const isWake = (prompt: string) => prompt.startsWith(WAKE);

/** A turn without what went in and out of its steps and marks, which can be long. */
export const lite = (t: Turn): Turn => ({ ...t, steps: t.steps.map(({ input, output, ...s }) => s), ...(t.marks && { marks: t.marks.map(({ input, output, ...m }) => m) }) });

/** Which item of a parallel foreach, from its tag: 3; 3.2 for the second of a loop inside the third. */
export const itemLabel = (item: string) => item.split("@").filter(Boolean).map((p) => p.split(":").at(-1)).join(".");

/** The question as the runbook asks it, from the message the model got: the last one, after the values and the examples. */
function questionIn(message = ""): string {
  const from = message.lastIndexOf("<question>");
  const to = message.lastIndexOf("</question>");
  return from < 0 || to < from ? "" : message.slice(from + "<question>".length, to);
}
/** The values that go before the words. */
function givenIn(message = ""): string | undefined {
  // an answer in an example, or a value with tags of its own, is not one of them: they are at the start, one after another
  const found: [string, string][] = [];
  const one = /<var name="([^"]+)">([\s\S]*?)<\/var>\n/y;
  for (let m = one.exec(message); m; m = one.exec(message)) found.push([m[1]!, m[2]!.trim().replace(/\s+/g, " ").slice(0, 80)]);
  return found.length > 1 ? found.map(([k, v]) => `${k}: ${v}`).join(" · ").slice(0, 200) : found[0]?.[1];
}
/** A task's words, after the values it cites. */
function taskIn(message = ""): string {
  const end = "</var>\n";
  return message.startsWith("<var ") ? message.slice(message.lastIndexOf(end) + end.length) : message;
}
const words = (text: string) => {
  const one = text.trim().replace(/\s+/g, " ");
  return one.length > 200 ? `${one.slice(0, 199)}…` : one;
};
const plain = (v: unknown) => (typeof v === "boolean" ? (v ? "yes" : "no") : typeof v === "string" ? v : JSON.stringify(v));

/** What came of a question: on one line, and whole. */
function answerOf(e: Decide): { value?: string; output?: string } {
  if (e.value !== undefined) return { value: plain(e.value) };
  const read = e.default ? undefined : e.replay?.value;
  const output = read === undefined ? undefined : typeof read === "string" ? read : JSON.stringify(read, null, 2);
  if (e.items !== undefined) return { value: e.token.startsWith("json list") ? `${e.items} item${e.items === 1 ? "" : "s"}` : "1 object", output };
  if (e.chars !== undefined) return { value: line(output) || `${e.chars} characters`, output };
  return {};
}

const notesOf = (e: Decide): string[] => [
  ...(e.sample ? [`sample ${e.sample[0]} of ${e.sample[1]}`] : []),
  ...(e.order ? [`order ${e.order[0]} of ${e.order[1]}`] : []),
  ...(e.vote ? [`vote ${e.vote[0]} of ${e.vote[1]}`] : []),
  ...(e.thread ? [`in ${e.thread}${e.turns ? `, after ${e.turns} turn${e.turns === 1 ? "" : "s"}` : ""}`] : []),
  ...(e.think === "cot" ? ["reasoned first"] : e.think === "own" ? ["its own reasoning"] : []),
  ...(e.thought ? ["thought: asked with room"] : []),
  ...(e.retried ? ["asked again"] : []),
  ...(e.default ? ["?? value"] : []),
  ...(e.fallbackOf ? [`fallback of ${e.fallbackOf}`] : []),
  ...(e.forced ? ["forced in the debugger"] : []),
  ...(e.replayed ? ["replayed"] : []),
];

export class TurnLog {
  readonly turns: Turn[] = [];
  root?: string;
  /** The turn of the conversation; a runbook in the background has its own. */
  private current?: Turn;
  private readonly runbooks = new Map<string, Turn>();
  /** What was done at each place of a runbook and no question or task has taken yet; the task at work there; its last question. */
  private readonly loose = new Map<string, Step[]>();
  private readonly tasks = new Map<string, Mark>();
  private readonly asked = new Map<string, string>();
  /** The triage comes before the prompt it reads. */
  private held: StoredEvent[] = [];
  /** The model calls with no answer yet, by who made them. */
  private readonly open = new Map<string, Step>();
  /** How each turn would end if nothing else came. */
  private readonly outcome = new Map<Turn, TurnStatus>();

  /** Takes the next event; gives the turn it changed. */
  add(e: StoredEvent): Turn | undefined {
    if (e.type === "start") return void (this.root = e.root);
    if (e.type === "resume") {
      // what the kli before it left running ended with it
      this.over();
      return void (this.root = e.root ?? this.root);
    }
    if (e.type === "triage" || (e.node === "triage" && e.stack)) return void this.held.push(e);
    if (e.type === "prompt" && !e.node && !e.runbook && !e.rescue) return this.begin(e, "prompt", e.content ?? "");
    if (e.type === "runbook" && e.phase === "start") {
      const args = Object.entries(e.args ?? {}).map(([k, v]) => ` ${k}=${v}`).join("");
      const t = this.begin(e, "runbook", `/runbook ${e.name}${args}`);
      t.marks = [];
      this.runbooks.delete(e.runbook ?? e.name);
      this.runbooks.set(e.runbook ?? e.name, t);
      return t;
    }
    if (e.type === "later") return this.later(e);
    if (e.type === "merge") return this.merge(e);
    const t = e.runbook ? this.runOf(e) : this.current;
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

  /** Nothing goes on: a session that is over, whose runbooks may have died with it. */
  over(): void {
    this.idle();
    for (const t of this.turns) if (t.status === "running") this.end(t);
  }

  /**
   * The run an event is of. A runbook that another one calls says its own name and has no turn: it is the newest run
   * still going (with two at once, in the background, the trace does not say which).
   */
  private runOf(e: StoredEvent): Turn | undefined {
    const own = this.runbooks.get(e.runbook!);
    if (own && (own.status === "running" || e.rescue)) return own;
    return [...this.runbooks.values()].findLast((t) => t.status === "running") ?? own;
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
    for (const [key, mark] of this.tasks)
      if (t.marks?.includes(mark)) {
        Object.assign(mark, { running: false, stopped: true, dur: Math.max(0, t.dur - mark.start) });
        this.tasks.delete(key);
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

  /** A session that came into this one is one turn, with what was asked and answered there as its text. */
  private merge(e: StoredEvent & { type: "merge" }): Turn {
    const inner = new TurnLog();
    for (const x of e.events ?? []) inner.add(x);
    inner.over();
    const n = inner.turns.length;
    const t = this.begin(e, "merge", `Merged the session ${e.from}${e.root ? `, from ${e.root}` : ""}${e.events ? ` · ${n} turn${n === 1 ? "" : "s"}` : ""}`);
    const text = inner.turns.map((x) => {
      const asked = isWake(x.prompt) ? "(work in the background ended)" : x.prompt || (x.kind === "later" ? "(it went on in the background)" : "(its text was not kept)");
      const came = x.answers.map((a) => (x.answers.length > 1 && a.node ? `[${a.node}]\n${a.text}` : a.text)).join("\n\n");
      return `**${asked.trim()}**\n\n${came || x.error || "(no answer)"}`;
    });
    if (text.length) t.answers = [{ text: text.join("\n\n---\n\n") }];
    this.end(t, "done");
    return t;
  }

  private apply(t: Turn, e: StoredEvent): void {
    const at = (Date.parse(e.ts) - t.at) / 1000;
    const who = [e.node, e.runbook, e.line, e.item, e.rescue].join("|");
    const own = !e.node;
    // where in the runbook; the fallback after it is not of any line
    const lineAt = t.marks && e.line && !e.rescue ? `${this.runbooks.get(e.runbook!) === t ? "" : `${e.runbook}:`}L${e.line}` : undefined;
    const place = lineAt && `${lineAt}${e.item ? ` [${itemLabel(e.item)}]` : ""}`;
    const key = [t.id, e.runbook, e.line, e.item].join("|");
    const settle = (s: TurnStatus) => {
      if (!own) return;
      this.outcome.set(t, s);
      // a fallback after a runbook's end
      if (t.status !== "running" && t.kind === "runbook" && s !== "interrupted") t.status = s;
    };
    const step = (s: Omit<Step, "id">): Step => {
      const made: Step = { id: `s${t.steps.length}`, ...s, start: Math.max(0, s.start), ...(e.node && { node: e.node }), ...(place && { place }) };
      t.steps.push(made);
      if (place) {
        if (!this.loose.has(key)) this.loose.set(key, []);
        this.loose.get(key)!.push(made);
      }
      return made;
    };
    /** The call that ends now, with how long it took. */
    const close = (ms: number, more: Partial<Step>) => {
      const made = this.open.get(who) ?? step({ kind: "model", name: name(e as { provider: string; model?: string }), detail: "", start: at - ms / 1000, dur: 0, ok: true });
      this.open.delete(who);
      Object.assign(made, { running: false, dur: ms / 1000, ...more });
    };
    const mark = (m: Omit<Mark, "id" | "place" | "line" | "steps">): Mark => {
      const made: Mark = { id: `m${t.marks!.length}`, place: place!, line: lineAt!, steps: [], ...m, start: Math.max(0, m.start) };
      t.marks!.push(made);
      return made;
    };
    /** The steps a question or a task took: from its first model call on (what came before is the runbook's own). */
    const taken = (tools: boolean): string[] => {
      const all = this.loose.get(key) ?? [];
      this.loose.delete(key);
      const first = all.findIndex((s) => s.kind === "model");
      return first < 0 ? [] : all.slice(first).filter((s) => tools || s.kind === "model" || s.node).map((s) => s.id);
    };
    switch (e.type) {
      case "prompt":
        // a task's own conversation starts
        if (place && own) this.tasks.set(key, mark({ kind: "task", what: words(taskIn(e.content)), given: givenIn(e.content), model: "", start: at, dur: 0, ok: true, running: true, notes: [], input: e.content }));
        break;
      case "decide": {
        if (!place) break;
        const what = words(questionIn(e.content));
        this.asked.set(key, what);
        const a = answerOf(e);
        mark({ kind: "question", what, given: givenIn(e.content), token: e.token, model: e.model, start: at - e.ms / 1000, dur: e.ms / 1000, ok: a.value !== undefined, ...a, notes: notesOf(e), error: e.error, spread: e.spread, input: e.content }).steps = taken(false);
        break;
      }
      case "task": {
        if (!place) break;
        const m = this.tasks.get(key) ?? mark({ kind: "task", what: words(taskIn(e.content)), given: givenIn(e.content), model: "", start: at - e.ms / 1000, dur: 0, ok: true, notes: [], input: e.content });
        this.tasks.delete(key);
        const text = e.replay?.text;
        // with no step it did not get to work; an error after some is what the provider said along the way
        const ok = e.steps > 0 || !e.error;
        Object.assign(m, { running: false, model: e.model, dur: e.ms / 1000, ok, value: ok ? line(text) || "done" : undefined, output: text, error: e.error, changed: e.changed, steps: taken(true) });
        m.notes = [...(e.fallbackOf ? [`fallback of ${e.fallbackOf}`] : []), ...(e.replayed ? ["replayed"] : [])];
        break;
      }
      case "vote":
      case "orders": {
        if (!place) break;
        const vote = e.type === "vote";
        const n = e.answers.length;
        const starts = t.marks!.filter((m) => m.kind === "question" && m.place === place).slice(-n).map((m) => m.start);
        // they are asked at once: the first to answer may not be the first that began
        const start = starts.length ? Math.min(...starts) : at;
        const each = e.answers.map((said, i) => ({ who: vote ? e.models[i]! : `order ${i + 1}${e.positions[i] ? `, place ${e.positions[i]}` : ""}`, said }));
        const agreed = e.share === 1 ? `all ${n} agreed` : e.value === undefined ? "no majority" : `${Math.round(e.share * n)} of ${n}`;
        const notes = [agreed, ...(!vote && e.tie ? ["a tie, drawn from the seed"] : []), ...(e.default ? [vote ? "the ?? decides" : "?? value"] : [])];
        mark({ kind: e.type, what: this.asked.get(key) ?? "", model: "", start, dur: Math.max(0, at - start), ok: e.value !== undefined || !!e.default, value: e.value, notes, each });
        break;
      }
      case "request":
        this.open.set(who, step({ kind: "model", name: name(e), detail: "", start: at, dur: 0, ok: true, running: true }));
        if (own) t.model = name(e);
        settle("interrupted");
        break;
      case "response": {
        const said = apart(e.content, e.cuts);
        close(e.ms, { detail: line(e.content), inTokens: e.inputTokens, outTokens: e.outputTokens, output: said });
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
        if (e.content && (node.output || !t.stack!.nodes.some((n) => n.output))) {
          // in the order the screen shows them, not the one they ended in: "the second" is the same one later
          const place = (id?: string) => t.stack!.nodes.findIndex((n) => n.id === id);
          t.answers = [...t.answers, { node: node.id, text: e.content }].sort((a, b) => place(a.node) - place(b.node));
        }
        break;
      }
      case "runbook":
        if (e.content) t.answers = [{ text: e.content }];
        if (e.error) t.error = e.error;
        // code that asks no model takes time too
        t.dur = Math.max(t.dur, at);
        this.end(t, e.interrupted ? "interrupted" : e.ok ? "done" : "failed");
        this.outcome.set(t, t.status);
        break;
    }
    for (const s of [...t.steps, ...(t.marks ?? [])]) t.dur = Math.max(t.dur, s.start + s.dur);
  }
}
