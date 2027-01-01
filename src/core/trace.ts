import type { Analysis } from "./runbook/analysis.ts";
import type { Value } from "./runbook/ask.ts";
import type { Spread, Unread } from "./runbook/uncertainty.ts";
import type { LineMeasure } from "./runbook/run.ts";
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

/** Every step leaves a trace. One session = one JSONL file, one event per line. */
export type TraceEvent =
  /** `root`: the folder kli ran in. `profile` only in sessions from before locations. */
  | { type: "start"; user: string; surface: string; root?: string; profile?: string }
  /** The session goes on, in another kli (/timemachine): what comes after it is in the same conversation. */
  | { type: "resume"; user: string; surface: string; root?: string }
  /**
   * Another session's conversation came into this one (m in /timemachine): `events` is its trace as it was then, whole,
   * so this file needs no other (left out when the config keeps no content); `root` is the folder it was in.
   */
  | { type: "merge"; from: string; root?: string; events?: StoredEvent[] }
  /**
   * `editor`: the file of the linked editor, and the lines selected in it, that went with the words. `mentions`: what
   * the words named with @ (as typed) and how reading each went; what they have is not kept here.
   */
  | { type: "prompt"; content?: string; editor?: { file: string; lines?: string }; mentions?: { what: string; ok: boolean; summary: string }[] }
  | { type: "request"; provider: string; model: string; messages: number }
  | {
      type: "response";
      provider: string;
      model: string;
      ms: number;
      inputTokens?: number;
      outputTokens?: number;
      costUsd?: number;
      /** The seed the request went with, when the provider sent one (a runbook's question with a temperature above 0). */
      seed?: number;
      content?: string;
      /** Where in it a CLI agent stopped to use tools. */
      cuts?: number[];
    }
  | { type: "failure"; provider: string; model?: string; ms: number; error: string; afterText: boolean }
  /** The user interrupted (Ctrl+C): not a provider failure, and it never triggers the fallback. */
  | { type: "interrupted"; provider: string; model?: string; ms: number; afterText: boolean }
  | { type: "fallback"; from: string; to: string; reason: string }
  /**
   * Something failed and the config's fallback took it (its requests, responses and tools carry the `rescue` tag): a
   * model's answer, a stack's (none of its answers came) or a runbook's (it stopped); `cover` = it does the work,
   * `explain` = it says what failed and where. `where` is the model, the stack or the runbook's file and line.
   */
  | { type: "rescue"; of: RescueOf; mode: RescueMode; to: string; where: string; reason: string }
  /**
   * A tool the model used: `content` is its input and `output` what it gave back, up to TOOL_OUTPUT characters (both
   * left out when the config keeps no content). `agent`: a CLI agent ran it, which says only its label as the input
   * (before 1.8.0 the start of its output went in `content`).
   */
  | {
      type: "tool";
      name: string;
      detail: string;
      ok: boolean;
      ms: number;
      summary: string;
      /** A runbook's function that changes the folder (write, append, bash, check): what a replay gives back in its place. */
      replay?: ReplayEffect;
      /** A runbook's step a replay gave back from the trace of the run it follows, without doing it again. */
      replayed?: boolean;
      agent?: boolean;
      content?: string;
      output?: string;
    }
  /** A command the person ran with ! (`content` is what it printed). */
  | { type: "shell"; command: string; code: number | null; ms: number; content?: string }
  /** An MCP server connected (with how many tools) or failed, at the start of a session or later. */
  | { type: "mcp"; server: string; ok: boolean; ms: number; tools?: number; error?: string }
  /**
   * An MCP server asked the person something in the middle of a call (elicitation): a form's fields or a page's host,
   * and what the person did. `content` is the question; what the person answered is never kept.
   */
  | { type: "elicit"; server: string; mode: "form" | "url" | "unknown"; action: "accept" | "decline" | "cancel" | "refused"; ms: number; fields?: string[]; host?: string; error?: string; content?: string }
  /** A CLI that stayed after its answer took a turn of its own (work it left running ended, a schedule fired). */
  | { type: "later"; provider: string; content?: string; error?: string }
  /**
   * The triage read a message before a stack (with the stack's tag): `one` = one model answers it, `stack` = the stack
   * runs. `error` = the triage failed or its answer could not be read, so the stack runs; `content` is the message.
   */
  | { type: "triage"; model: string; route: "one" | "stack"; ms: number; why?: string; error?: string; thought?: boolean; content?: string }
  /** A stack took a prompt, and when it ended: `ok` = at least one of its outputs answered. */
  | { type: "stack"; name: string; phase: "start" | "end"; nodes?: string[]; graph?: GraphNode[]; ms?: number; ok?: boolean; interrupted?: boolean }
  /** One node of a stack ended; it goes with the node's tags, like the node's own requests, responses and tools. */
  | {
      type: "node";
      model: string;
      status: NodeStatus;
      ms: number;
      firstTokenMs?: number;
      inputTokens?: number;
      outputTokens?: number;
      costUsd?: number;
      steps: number;
      tools: number;
      toolFailures: number;
      error?: string;
      /** An aggregator's: node → share of its answer. */
      contributions?: Record<string, number>;
      /** A verifier's: the requirements, and each judged node's marks and adherence. */
      verdict?: { requirements: string[]; judged: { node: string; adherence: number; items: string[] }[] };
      /** A chooser's: the answer it chose (node and letter), who chose it and why. */
      choice?: { node: string; label: string; by: string; why?: string; passed?: string[] };
      /** A node that writes: what it changed in its copy (the diff is in `patch`, a file next to the trace). */
      changes?: { files: number; added: number; removed: number; patch?: string };
      /** A node that writes: how the project's check ended in its copy. */
      check?: { command: string; ok: boolean; code: number | null; ms: number };
      /** A node that writes: where its check came from, and its fence (or why it had none); `setup` only in older traces. */
      project?: { source?: string; setup?: string; fence?: string; unfenced?: string };
      /** How many times it was refused something no one in a stack can allow (a command, a file outside). */
      refused?: number;
      /** What its provider said along the way (the server's context reached, calls written as text). */
      notice?: string;
      content?: string;
    }
  /** The person applied a node's changes to the folder; it goes with the node's tags. */
  | { type: "apply"; files: string[]; added: number; removed: number; patch?: string }
  /**
   * A runbook ran (`kli run`): its start, with the arguments and the master seed (kept from the start, so a replay
   * can always use it), and its end, with the seed the draws came from and how many; `content` is what it returned.
   */
  | {
      type: "runbook";
      name: string;
      phase: "start" | "end";
      file?: string;
      args?: Record<string, string>;
      seed?: string;
      /** The seed came with kli run --seed (the run repeats another one's draws) or from a pre-registration's pulse. */
      given?: boolean;
      /** kli run --prereg: the pre-registration the run follows (its file and SHA-256); its pulse is the next event. */
      prereg?: { file: string; sha256: string };
      /** At the end: how many draws (random, pick, shuffle, a from list's order) came from the seed. */
      draws?: number;
      /** At the end: how many answers came from a request that went with a seed derived from it. */
      seeded?: number;
      ms?: number;
      ok?: boolean;
      interrupted?: boolean;
      error?: string;
      /** At the end: each line's measures (runs, time, tokens, cost, the answers and how often). */
      lines?: LineMeasure[];
      /** At the start: the form in which the trace keeps the run's steps for a replay (TAPE in runbook/replay.ts). */
      tape?: number;
      /** At the start: the model named with -m, env.model before main sets it (a replay asks it again). */
      model?: string;
      /** At the start: the session of the run this one replays. */
      replays?: string;
      /** At the end: how many steps the replay gave back from the trace (questions, tasks, functions that change the folder). */
      replayed?: number;
      content?: string;
    }
  /**
   * A replay stopped following the trace of the run it replays (with its runbook and line tags), at the first step
   * that is not the run's, and from there on the run ran: the session it followed, how many steps it gave back, why.
   */
  | { type: "replay"; of: string; replayed: number; why: string }
  /**
   * A runbook set its master seed (`env.seed`, with its runbook and line tags): from here on every draw comes from
   * it; `ignored` when kli run --seed gave the run's seed, which stays.
   */
  | { type: "seed"; seed: string; ignored?: boolean }
  /**
   * A pulse of a source of entropy (with its runbook and line tags): pulse("nist"), or the one a pre-registration
   * names. Whole, as Kli checked it (its certificate, its signature, its output): anyone fetches it again at `uri`
   * and checks it; the seed is the output's first 64 hex digits.
   */
  | {
      type: "pulse";
      source: string;
      uri: string;
      chain: number;
      index: number;
      time: string;
      output: string;
      status: number;
      certificate: string;
      ms?: number;
      /** pulse()'s time, as the runbook gave it (none: the latest pulse): a replay gives the pulse back only for the same. */
      asked?: string;
      replayed?: boolean;
    }
  /**
   * A seed from a physical source (with its runbook and line tags): pulse("name") of the config's "entropy", an
   * rfentropy's API at `url`. The seed is `output`; no one fetches it again, so the trace keeps the source's own
   * checks just before (`health`) and its tests just after (`quality`).
   */
  | { type: "pulse"; source: string; url: string; time: string; output: string; health: { name: string; ok: boolean; detail: string }[]; quality?: Record<string, { value: number; verdict: string }>; ms?: number; replayed?: boolean }
  /** pulse("system"): a seed from this machine's generator, private and always there; the trace keeps it for the replay. */
  | { type: "pulse"; source: "system"; output: string; ms?: number; replayed?: boolean }
  /**
   * A pulse whose source gave no seed, where a ?? after it took its place: why (the message names the source and its
   * address). A replay gives the failure back, and the ?? decides again.
   */
  | { type: "pulse"; source: string; failed: string; asked?: string; ms?: number; replayed?: boolean }
  /**
   * A runbook's `?("…")` (with its runbook and line tags): the token's type, who answered, the value (left out of a
   * text, which is in the response event), whether it asked again, whether the `??` value was used, and why;
   * `content` is the message the model got: the values, the question and the format, exactly.
   */
  | {
      type: "decide";
      token: string;
      model: string;
      ms: number;
      value?: boolean | number | string;
      chars?: number;
      /** A list's or a struct's JSON: how many items (an object counts 1). */
      items?: number;
      retried: boolean;
      thought?: boolean;
      /** Reasoning asked with `think`: in a few lines before the answer (cot), or the model's own. */
      think?: "cot" | "own";
      default?: boolean;
      /** The model asked, when a fallback answered in its place. */
      fallbackOf?: string;
      /** The temperature it was asked at, when above 0 (sample() asks at 1 when the runbook sets none). */
      temperature?: number;
      /** The seeds its answers came with (a temperature above 0, a provider that takes one): kli run --seed asks the same again. */
      seeds?: number[];
      /** One of sample()'s answers: which, of how many. */
      sample?: [number, number];
      /** Asked in several orders (`orders n`): which order this is, of how many, and the place its answer had in it (from 1). */
      order?: [number, number];
      position?: number;
      /** One of a vote's models (`?[a, b, c]("…")`): which, of how many. */
      vote?: [number, number];
      /** Asked in a thread (`in t`): its name, and how many turns of the conversation went before the question. */
      thread?: string;
      turns?: number;
      /**
       * The distribution behind the answer, read from the logprobs of its first word (the runbook reads it with p()):
       * the answer's probability, each answer's, and how much of the first word's went to the answers.
       */
      p?: number;
      spread?: Record<string, number>;
      mass?: number;
      /** Why the distribution the runbook reads could not be read (no logprobs, a ?? value, a stack…). */
      unread?: string;
      /** What a replay gives back in the place of asking again: the model asked and what was read from its answer. */
      replay?: ReplayAnswer;
      replayed?: boolean;
      /**
       * A person forced the answer in the debugger (kli dap): in the place of asking (instead), or over the model's
       * answer (over: its response is in the trace before this). A replay gives the forced answer back.
       */
      forced?: "instead" | "over";
      error?: string;
      content?: string;
    }
  /**
   * A runbook's `!("…")` (with its runbook and line tags; its requests and tools carry them too): who did it, how many
   * steps, the files it changed and how its last message ended; `content` is the message the model got.
   */
  | {
      type: "task";
      model: string;
      ms: number;
      steps: number;
      changed?: string[];
      chars?: number;
      fallbackOf?: string;
      /** What a replay gives back in the place of the task: the model asked and its last message, the task's value. */
      replay?: { model: string; text: string };
      replayed?: boolean;
      error?: string;
      content?: string;
    }
  /** A runbook's print(). */
  | { type: "print"; content?: string }
  /**
   * A question asked in several orders (`orders n`), after its decide events: each order's answer and the place it
   * had, the answer kept (the one most orders gave; a tie drawn from the seed) and its share. A share below 1 is a
   * choice the options' place decided in some orders.
   */
  | { type: "orders"; orders: number; answers: (string | null)[]; positions: (number | null)[]; value?: string; share: number; tie?: boolean; default?: boolean }
  /** A parallel foreach that ended: how many items, the most requests to models at once, how long. Each item's events carry its place (item). */
  | { type: "parallel"; name: string; items: number; most: number; ms: number }
  /**
   * A vote (`?[a, b, c]("…")`), after its decide events: the model that answered each vote (a fallback's, in its
   * place), what each said (null: no answer), the answer more than half of them gave and its share. No value: no
   * majority, and `default` when the ?? value was worked out after it.
   */
  | { type: "vote"; models: string[]; answers: (string | null)[]; value?: string; share: number; default?: boolean }
  /**
   * A world of a superpose, when it ended: its case, how long, the variables and the files it changed (the diff saved
   * in `patch`), or why it failed.
   */
  | { type: "world"; case: string; ok: boolean; ms: number; vars?: string[]; changed?: string[]; added?: number; removed?: number; patch?: string; error?: string }
  /** A superpose collapsed: the worlds that ended, the one chosen (by collapse's question, or the only one), and the files it brought to the folder. */
  | { type: "collapse"; worlds: string[]; chosen: string; by: "judge" | "alone"; applied?: string[] }
  /**
   * A runbook's design made its cases (with the line): how, the factors, how many cases of how many combinations,
   * each case's levels in the order generated, the repeats, and the runs' order as [case, repeat].
   */
  | { type: "design"; name: string; how: string; factors: string[]; cases: number; product: number; repeat: number; runs: number; levels: Record<string, unknown>[]; order: [number, number][] }
  // analyze(d, results): the whole, each factor's levels with its test, the pairs of levels apart from the whole
  | ({ type: "analysis" } & Analysis)
  /**
   * A runbook's solve(…) (with the line): the config's solver and its command, the fence it ran in, the seed and the
   * limit it got, how it ended, the status and the objective; `input` is exactly what went on its input and `output`
   * what came on its output, so the plan can be checked and the solver run again with them.
   */
  | { type: "solve"; solver: string; command: string; fence: string; seed: number; limit?: number; code: number | null; ms: number; status?: string; objective?: number; error?: string; input: string; output: string; errors?: string; replayed?: boolean }
  /** What a grounding node handed on (with the node's tags): each source, each excerpt, the tokens; `content` is the query. */
  | {
      type: "ground";
      sources: { name: string; ms: number; found: number; kept: number; error?: string }[];
      excerpts: { source: string; ref: string; relevance?: number }[];
      tokens: number;
      cut: number;
      content?: string;
    };

/** A stack's node as the trace keeps it: who it gets from, and whether its answer is one of the stack's. */
export interface GraphNode {
  id: string;
  model: string;
  role?: string;
  from?: string[];
  output?: boolean;
}

/** The most of a tool's output the trace keeps, in characters: its start and its end. */
export const TOOL_OUTPUT = 20_000;

/**
 * What a replay gives back in the place of a runbook's question: the model it asked (a stack as stack:name), what was
 * read from the answer (none: it was not in the format, and the ?? value went on), the distribution behind it when the
 * runbook read one, and whether the model reasoned by itself (its next short answers get room for it).
 */
export interface ReplayAnswer {
  model: string;
  value?: Value;
  spread?: Spread | Unread;
  reasoned?: boolean;
  /** `in t`: the SHA-256 of the turns that went before the question, when there were any. */
  history?: string;
}

/**
 * What a replay gives back in the place of a runbook's function that changes the folder: what it was called with (the
 * command, the check's command, the file and the SHA-256 of what was written) and, of a command, how it ended.
 */
export interface ReplayEffect {
  key: string;
  code?: number | null;
  out?: string;
}

export type NodeStatus = "ok" | "failed" | "skipped" | "interrupted";

/** What failed, for the config's fallback to take. */
export type RescueOf = "model" | "stack" | "runbook";
/** What the fallback does with it: the work (`cover`), or saying what failed and where (`explain`). */
export type RescueMode = "cover" | "explain";

/** What a stack's nodes add to each of their events, and a runbook's lines to theirs. */
export interface EventTags {
  stack?: string;
  node?: string;
  runbook?: string;
  line?: number;
  /**
   * The item of a parallel foreach it happened in: its place ("@<runbook>:<line>:<column>:<k>:<j>", the k-th run of
   * the loop at that line and column, its j-th item; an item inside another after it). A replay follows each item's.
   */
  item?: string;
  /** The config's fallback took something that failed: its requests and answers measure the model, not how a prompt ended. */
  rescue?: RescueMode;
}

export type StoredEvent = TraceEvent & EventTags & { ts: string; session: string };

/** Where events go: a session's trace, or the same trace tagged with a stack's node. */
export type TraceSink = Pick<Trace, "id" | "file" | "record">;
/** A trace that can tag what goes into it further: the Trace, or a view of it with tags on (a runbook's line, where a stack runs). */
export type TaggedTrace = Pick<Trace, "id" | "file" | "record" | "tagged">;

export class Trace {
  readonly id: string;
  readonly file: string;
  /** The start event is only written together with the first real event, so an empty session leaves no file. */
  private pendingStart?: TraceEvent & { ts: string };
  /** Hears each event as it was written (the /tracker page). */
  onEvent?: (event: StoredEvent) => void;

  constructor(
    private readonly dir: string,
    start: { user: string; surface: string; root?: string },
    private readonly withContent = true,
    id = newSessionId(),
    /** The file is there: the session goes on in it, after a resume event. */
    resumes = false,
  ) {
    this.id = id;
    this.file = join(dir, `${id}.jsonl`);
    this.pendingStart = { type: resumes ? "resume" : "start", ...start, ts: new Date().toISOString() };
  }

  /** Nothing was written yet by this kli: what the file has, if anything, is from before. */
  get untouched(): boolean {
    return !!this.pendingStart;
  }

  record(event: TraceEvent, tags?: EventTags): void {
    if (this.pendingStart) {
      mkdirSync(this.dir, { recursive: true });
      // the kli that wrote it may have died in the middle of a line
      if (this.pendingStart.type === "resume" && endsCut(this.file)) appendFileSync(this.file, "\n");
      const { ts, ...start } = this.pendingStart;
      this.pendingStart = undefined;
      this.write(start, ts);
    }
    this.write(event, new Date().toISOString(), tags);
  }

  /** The same file, with `tags` on each event: what one node of a stack does. */
  tagged(tags: EventTags): TaggedTrace {
    return { id: this.id, file: this.file, record: (event, more) => this.record(event, { ...tags, ...more }), tagged: (more) => this.tagged({ ...tags, ...more }) };
  }

  private write(event: TraceEvent, ts: string, tags?: EventTags): void {
    const line: Record<string, unknown> = { ts, session: this.id, ...tags, ...event };
    // what a replay gives back is content too: the answers, a task's last message, what a command printed
    if (!this.withContent) {
      delete line.content;
      delete line.replay;
      if (event.type === "merge") delete line.events;
      // a solver's output and a pulse's are measures, not content
      if (event.type === "tool") delete line.output;
    }
    appendFileSync(this.file, JSON.stringify(line) + "\n");
    this.onEvent?.(line as unknown as StoredEvent);
  }
}

/** Ids sort by local time: 20261030-143512-a1b2. */
export function newSessionId(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}`;
  const time = `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `${date}-${time}-${crypto.getRandomValues(new Uint16Array(1))[0]!.toString(16).padStart(4, "0")}`;
}

export function readTrace(dir: string, id: string): StoredEvent[] {
  const file = join(dir, `${id}.jsonl`);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((l, i, all) => {
      try {
        return [JSON.parse(l) as StoredEvent];
      } catch (e) {
        // a kli that died writing leaves its last line cut; a session that went on after it has a resume next
        if (i === all.length - 1 || all[i + 1]!.includes('"type":"resume"')) return [];
        throw e;
      }
    });
}

/** Whether a trace ends in the middle of a line. */
function endsCut(file: string): boolean {
  if (!existsSync(file)) return false;
  const fd = openSync(file, "r");
  try {
    const { size } = fstatSync(fd);
    const last = Buffer.alloc(1);
    return size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 10;
  } finally {
    closeSync(fd);
  }
}

/** Session ids, most recently active first. */
export function listSessions(dir: string, limit = 20): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => ({ id: f.slice(0, -".jsonl".length), mtime: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime || b.id.localeCompare(a.id))
    .slice(0, limit)
    .map((s) => s.id);
}
