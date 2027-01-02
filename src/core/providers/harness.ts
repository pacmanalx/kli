import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { KLI_DIR } from "../config.ts";
import { duration, plainText } from "../jobs.ts";
import { shellQuote, sshWhy } from "../tunnels.ts";
import { ProviderError, type HarnessProviderConfig, type Message } from "../types.ts";
import type { AgentToolEvent, ChatRequest, ChatResponse, CliJobLike, LaterTurn, Provider } from "./provider.ts";

type Result = Omit<ChatResponse, "text"> & { text?: string; error?: string };
/** A step of a CLI agent's own tools, as its stream tells it (an end may carry only the id). */
type ToolStep = { phase: "start" | "end"; id: string; name?: string; input?: Record<string, unknown>; output?: string; ok?: boolean; exit?: number; refused?: boolean };
/** `end`: the CLI's turn is over (its process may go on); `exiting`: it is about to leave. */
type Reading = { delta?: string; result?: Result; tools?: ToolStep[]; end?: boolean; exiting?: boolean };

/**
 * How long a CLI may take to leave after its turn ended before its answer comes back without it. Claude Code leaves
 * 0.5 to 0.8 s after its result, Kimi 2.1 s after its last message (measured on 28/11/2026). Tests shorten it.
 */
export const LATER = { afterMs: 3000 };

const text = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => (typeof c?.text === "string" ? c.text : "")).join("") : "";
const parseJson = (s: unknown): Record<string, unknown> => {
  try {
    return typeof s === "string" ? JSON.parse(s) : ((s ?? {}) as Record<string, unknown>);
  } catch {
    return {};
  }
};

/** One line of a harness's stream-json, read into a piece of text or the final result. */
const READERS: Record<"claude" | "antigravity" | "opencode" | "kimi", (event: any) => Reading | undefined> = {
  claude: (e) => {
    if (e.type === "stream_event" && e.event?.type === "content_block_delta" && e.event.delta?.type === "text_delta")
      return { delta: e.event.delta.text };
    // its tools: the whole call in the assistant's message, the result in the next user message
    if (e.type === "assistant" && Array.isArray(e.message?.content)) {
      const tools = e.message.content.filter((c: any) => c.type === "tool_use").map((c: any): ToolStep => ({ phase: "start", id: c.id, name: c.name, input: c.input }));
      return tools.length ? { tools } : undefined;
    }
    if (e.type === "user" && Array.isArray(e.message?.content)) {
      const tools = e.message.content.filter((c: any) => c.type === "tool_result").map((c: any): ToolStep => ({ phase: "end", id: c.tool_use_id, output: text(c.content), ok: !c.is_error }));
      return tools.length ? { tools } : undefined;
    }
    // one result per turn: with a command left in the background, a second turn follows when it ends
    if (e.type === "result") {
      const u = e.usage ?? {};
      const input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
      return {
        end: true,
        result: {
          text: typeof e.result === "string" ? e.result : undefined,
          inputTokens: e.usage ? input : undefined,
          outputTokens: u.output_tokens,
          costUsd: e.total_cost_usd,
          error: e.is_error ? String(e.result || e.subtype || "error") : undefined,
        },
      };
    }
  },
  antigravity: (e) => {
    const step = e.step_update;
    if (e.event === "step_update" && step?.step_type === "agent_response" && step.text_delta) return { delta: step.text_delta };
    // a tool step: ACTIVE when it starts, DONE (with the output) when it ends
    if (e.event === "step_update" && step?.step_type === "tool") {
      const id = `agy_${step.step_index}`;
      const input = step.tool_info?.parameters ?? {};
      if (step.state === "ACTIVE") return { tools: [{ phase: "start", id, name: step.tool_name, input }] };
      // a failed step says why only in its error: a command its rules did not allow, for one
      const why = String(step.tool_info?.error?.message ?? "");
      const raw = String(step.tool_info?.output ?? why);
      // a long output comes after a note on where agy kept all of it
      const exit = /^Command exited with code (\d+)/m.exec(raw);
      const output = raw.replace(/^Command exited with code \d+\.\s*(Command output:\s*)?/m, "");
      const refused = /^permission check failed/i.test(why);
      return { tools: [{ phase: "end", id, name: step.tool_name, input, output, ok: step.state === "DONE" && !step.tool_info?.error && (!exit || exit[1] === "0"), ...(exit && { exit: Number(exit[1]) }), ...(refused && { refused }) }] };
    }
    if (e.event === "result") {
      const r = e.result ?? {};
      const u = r.usage ?? {};
      // with -p, a permission no one gave ends the run there, as a success: what it said is only what it would do
      const denied: string[] = (r.denied_actions ?? []).map((a: any) => String(a?.display_name ?? a?.action ?? "an action"));
      return {
        end: true,
        result: {
          text: r.response,
          inputTokens: u.input_tokens,
          // the thinking is in it already: input_tokens + output_tokens is its total_tokens
          outputTokens: u.output_tokens,
          ...(u.thinking_tokens && { thinkingTokens: u.thinking_tokens }),
          error:
            r.status && r.status !== "SUCCESS"
              ? `${r.status}${r.error ? `: ${r.error}` : ""}`
              : denied.length
                ? `stopped at a refused permission (${[...new Set(denied)].join(", ")}): agy ends the run there`
                : undefined,
        },
      };
    }
    if (e.event === "error") return { result: { error: e.error?.message ?? JSON.stringify(e.error ?? e) } };
  },
  // opencode run --format json: whole text parts, and the usage at the end of each step
  opencode: (e) => {
    if (e.type === "text" && typeof e.part?.text === "string") return { delta: e.part.text };
    // a tool arrives once, when it has ended
    if (e.type === "tool_use" && e.part?.state) {
      const st = e.part.state;
      const exit = st.metadata?.metadata?.exit ?? st.metadata?.exit;
      const step = { id: e.part.id ?? e.part.partID, name: e.part.tool, input: st.input ?? {} };
      return { tools: [{ phase: "start", ...step }, { phase: "end", ...step, output: String(st.output ?? st.error ?? ""), ok: st.status === "completed" && (exit === undefined || exit === 0), ...(typeof exit === "number" && { exit }) }] };
    }
    if (e.type === "step_finish" && e.part?.tokens)
      return { result: { inputTokens: e.part.tokens.input, outputTokens: e.part.tokens.output, costUsd: e.part.cost || undefined } };
    if (e.type === "error") return { result: { error: e.error?.data?.message ?? e.error?.message ?? JSON.stringify(e.error ?? e) } };
  },
  // kimi -p --output-format stream-json: one line per message; the meta lines (version, resume hint) are not the answer
  kimi: (e) => {
    if (e.role === "assistant" && Array.isArray(e.tool_calls) && e.tool_calls.length)
      return {
        ...(typeof e.content === "string" && e.content && { delta: e.content }),
        tools: e.tool_calls.map((c: any): ToolStep => ({ phase: "start", id: c.id, name: c.function?.name, input: parseJson(c.function?.arguments) })),
      };
    if (e.role === "tool" && e.tool_call_id) return { tools: [{ phase: "end", id: e.tool_call_id, output: text(e.content) }] };
    // a message without tool calls ends its turn; it may go on later (a schedule of its own: CronCreate)
    if (e.role === "assistant") return { ...(typeof e.content === "string" && e.content && { delta: e.content }), end: true };
    // the resume hint is its last line: it is leaving
    if (e.role === "meta" && e.type === "session.resume_hint") return { exiting: true };
    if (e.type === "error" || e.role === "error") return { result: { error: e.message ?? e.content ?? JSON.stringify(e) } };
  },
};

/**
 * A CLI agent's last message: the text after its last tool step (`cuts`: where the text stood at each step), or after
 * the one before when it ended on a tool. Undefined when that is all it said: then the text is the message. The
 * CLIs do not agree on a field for it: Claude Code's `result` is this, Antigravity's `response` is the whole text,
 * Kimi and OpenCode have none (measured on 06/11/2026).
 */
export function lastMessage(text: string, cuts: number[]): string | undefined {
  const bounds = [0, ...cuts, text.length];
  for (let i = bounds.length - 1; i > 0; i--) {
    const piece = text.slice(bounds[i - 1], bounds[i]).trim();
    if (piece) return piece === text.trim() ? undefined : piece;
  }
  return undefined;
}

/** The conversation as one prompt: a harness takes a single message per run. */
export function harnessPrompt(messages: Message[]): string {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const turns = messages.filter((m) => m.role !== "system");
  const earlier = turns.slice(0, -1);
  const parts: string[] = [];
  if (system) parts.push(`<instructions>\n${system}\n</instructions>`);
  // the tools other models used along the conversation are told as text
  const turn = (m: Message) =>
    m.role === "tool"
      ? `Tool ${m.toolName ?? ""} result: ${m.content}`
      : `${m.role === "user" ? "User" : "Assistant"}: ${m.content}${(m.toolCalls ?? []).map((c) => `\n[used ${c.name} ${JSON.stringify(c.input)}]`).join("")}`;
  if (earlier.length) parts.push(`<conversation>\n${earlier.map(turn).join("\n\n")}\n</conversation>`);
  parts.push(turns.at(-1)?.content ?? "");
  return parts.join("\n\n");
}

/**
 * The arguments with the prompt, the model and the system prompt in place, the mode's arguments included. With no
 * model, the "{model}" argument and the flag before it are left out, so the CLI uses its own default; with no system
 * (`undefined`: it goes in the prompt), the same for "{system}". An empty system stays: no system prompt at all.
 */
export function harnessArgs(template: string[], prompt: string, model: string, mode: string[] = [], system?: string): string[] {
  const args: string[] = [];
  for (const a of template.flatMap((a) => (a === "{mode}" ? mode : [a]))) {
    if ((!model && a.includes("{model}")) || (system === undefined && a.includes("{system}"))) {
      if (args.at(-1)?.startsWith("-")) args.pop();
      continue;
    }
    // one pass: a prompt that says "{model}" or "{system}" goes as it is
    const values: Record<string, string> = { prompt, model, system: system ?? "" };
    args.push(a.replace(/\{(prompt|model|system)\}/g, (_, k: string) => values[k]!));
  }
  return args;
}

/**
 * The longest system prompt that goes as an argument ("{system}"); a longer one goes in the prompt, as for a CLI
 * that takes none. Linux takes at most 128 KiB in one argument, and on another machine the whole command is one.
 */
export const SYSTEM_ARGUMENT_MAX = 64_000;

const BOX = "╭╮╰╯┌┐└┘┏┓┗┛│┃─━";
const BOX_EDGES = new RegExp(`^[\\s${BOX}]+|[\\s${BOX}]+$`, "g");
/** Words of a line that says what went wrong; a path ("/var/log/errors.log") does not count. */
const WRONG = /\b(\w*error|\w*exception|errors|fail(ed|ure)?|invalid|denied|unauthori[sz]ed|forbidden|expired|not found|no such|cannot|can't|unable|refused|missing)\b/i;
/** A stack trace's frame: it names where, not what. */
const FRAME = /^(at |File ")/;

/**
 * Why a CLI that failed failed, in one line, from what it wrote to stderr. The last line is often not it: Kimi Code
 * drew its error in a box and the line was the bottom edge (╰───╯), or it pointed to its log ("See log: …") after
 * the error (30/11/2026). A box's lines become one, with its title; then the last line that says something went
 * wrong wins, or else the last line.
 */
export function cliWhy(said: string): string | undefined {
  const lines: string[] = [];
  let box: string[] | undefined;
  for (const raw of plainText(said).split("\n")) {
    const line = raw.trim();
    const text = line.replace(BOX_EDGES, "");
    if (/^[╭┌┏]/.test(line)) {
      if (box?.length) lines.push(box.join(" "));
      box = text ? [`${text}:`] : [];
    } else if (box && /^[╰└┗]/.test(line)) {
      if (text) box.push(text);
      if (box.length) lines.push(box.join(" "));
      box = undefined;
    } else if (box && /^[│┃]/.test(line)) {
      if (text) box.push(text);
    } else if (text) lines.push(text);
  }
  if (box?.length) lines.push(box.join(" "));
  const wrong = lines.findLast((l) => !FRAME.test(l) && WRONG.test(l.replace(/\S*[/\\]\S*/g, "")));
  return (wrong ?? lines.at(-1))?.slice(0, 300);
}

/** How far from its end a step's output is searched for what went wrong: before that it is what the step read or did. */
const WHY_LINES = 10;

/**
 * Why a CLI's step failed, in one line, from what it printed: where only the summary shows (kli -p, a runbook, the
 * trace), "failed · 188 lines" left the person to guess which part of a long command it was. Only a line that says
 * something went wrong, near the end, or an output of one line: a grep that finds nothing also fails, and the last
 * line of what came before it would be taken for the reason.
 */
export function stepWhy(output: string): string | undefined {
  const lines = plainText(output)
    .replace(/<\/?tool_use_error>/g, "")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  // "0 errors" and "0 failed" are good news
  const wrong = lines.slice(-WHY_LINES).findLast((l) => !FRAME.test(l) && WRONG.test(l.replace(/\S*[/\\]\S*/g, "").replace(/\b(0|no) (errors?|fail\w*)\b/gi, "")));
  const why = wrong ?? (lines.length === 1 ? lines[0] : undefined);
  return why && why.length > 160 ? why.slice(0, 159) + "…" : why;
}

/** The CLIs' names for their tools, in Claude Code's words, so they look the same on screen. */
const TOOL_NAMES: Record<string, string> = {
  run_command: "Bash", shell: "Bash", bash: "Bash", write_file: "Write", write_to_file: "Write", write: "Write", view_file: "Read", read_file: "Read", read: "Read",
  replace_file_content: "Edit", multi_replace_file_content: "Edit", edit_file: "Edit", edit: "Edit", list_dir: "LS", list: "LS", ls: "LS", glob: "Glob", find_by_name: "Glob",
  grep: "Grep", grep_search: "Grep", web_fetch: "WebFetch", webfetch: "WebFetch", read_url_content: "WebFetch", search_web: "WebSearch", todowrite: "TodoWrite",
};
const ARGUMENT = ["command", "CommandLine", "file_path", "filePath", "path", "Path", "AbsolutePath", "TargetFile", "DirectoryPath", "SearchPath", "pattern", "Pattern", "Query", "query", "url", "Url", "description"];

/** A CLI's tool step for the screen: Bash(ls -la), Write(oi.txt); paths relative to the folder. */
export function agentTool(step: ToolStep, root?: string): { name: string; label: string; summary?: string } {
  // an MCP tool, named as in Claude Code: qdrant-rag - search_rag (MCP)
  const mcp = step.name === "call_mcp_tool" && typeof step.input?.ServerName === "string" ? step.input : undefined;
  const name = mcp ? `${mcp.ServerName} - ${mcp.ToolName} (MCP)` : (TOOL_NAMES[step.name ?? ""] ?? TOOL_NAMES[(step.name ?? "").toLowerCase()] ?? step.name ?? "tool");
  const input = mcp ? ((mcp.Arguments ?? {}) as Record<string, unknown>) : step.input;
  const key = mcp ? Object.keys(input ?? {}).find((k) => typeof input![k] === "string") : ARGUMENT.find((k) => typeof input?.[k] === "string" && input[k]);
  let arg = key ? String(input![key]) : "";
  if (arg.startsWith("/")) {
    const rel = root ? relative(root, arg) : "";
    arg = root && !rel.startsWith("..") && !isAbsolute(rel) ? rel || "." : arg.replace(homedir(), "~");
  }
  // the folder itself inside a command (ls -la /the/folder/src) is shown as ./
  if (root && key !== undefined && arg.includes(root)) arg = arg.replaceAll(root + "/", "").replaceAll(root, ".");
  arg = arg.replace(/\s+/g, " ");
  const label = `${name}(${arg.length > 80 ? arg.slice(0, 79) + "…" : arg})`;
  if (step.phase === "start") return { name, label };
  if (step.refused) return { name, label, summary: "refused" };
  // agy tells what it read, not the text: "17 lines, 373 bytes"
  const read = name === "Read" && step.ok !== false && /^(\d+) lines?, \d+ bytes$/.exec(step.output?.trim() ?? "");
  if (read) return { name, label, summary: `Read ${read[1]} line${read[1] === "1" ? "" : "s"}` };
  // Claude Code says a command's exit code on a first line of its own
  const coded = name === "Bash" && step.ok === false && step.exit === undefined ? /^Exit code (\d+)(?:\n|$)/.exec(step.output ?? "") : null;
  const exit = coded ? Number(coded[1]) : step.exit;
  const output = (coded ? step.output!.slice(coded[0].length) : (step.output ?? "")).trimEnd();
  const lines = output ? output.split("\n").length : 0;
  const count = `${lines} line${lines === 1 ? "" : "s"}`;
  const why = step.ok === false ? stepWhy(output) : undefined;
  const summary = step.ok === false ? `failed${exit !== undefined ? ` · exit ${exit}` : ""} · ${count}${why ? ` · ${why}` : ""}` : step.exit !== undefined ? `exit ${step.exit} · ${count}` : lines ? count : "done";
  return { name, label, summary };
}

/** One turn of a CLI, as its stream tells it: the text, its tool steps as Kli shows them, and its result. */
class Turn {
  text = "";
  result?: Result;
  /** It said its turn is over. */
  ended = false;
  /** Where the text stood at each tool step: what it says after the last one is its last message. */
  readonly cuts: number[] = [];
  /** Trailing line breaks wait until more text comes, so the answer never ends in blank lines. */
  private held = "";
  private readonly started = new Map<string, ToolStep>();

  constructor(
    private readonly root: string | undefined,
    private readonly onDelta?: (text: string) => void,
    private readonly onTool?: (event: AgentToolEvent) => void,
  ) {}

  emit(delta: string): void {
    const body = delta.replace(/\n+$/, "");
    const tail = delta.slice(body.length);
    if (body) {
      this.text += this.held + body;
      this.onDelta?.(this.held + body);
      this.held = "";
    }
    this.held += tail;
  }

  read(reading: Reading): void {
    if (reading.delta) this.emit(reading.delta);
    if (reading.result) this.result = reading.result;
    for (const step of reading.tools ?? []) {
      if (this.cuts.at(-1) !== this.text.length) this.cuts.push(this.text.length);
      // an end may come with only the id: name and input from its start
      const begun = this.started.get(step.id);
      const full = { ...begun, ...step, name: step.name ?? begun?.name, input: step.input ?? begun?.input };
      if (step.phase === "start") this.started.set(step.id, full);
      const shown = agentTool(full, this.root);
      this.onTool?.({ phase: step.phase, id: step.id, name: shown.name, label: shown.label, ...(step.phase === "end" && { ok: full.ok ?? true, summary: shown.summary, output: full.output, ...(full.refused && { refused: true }) }) });
    }
    if (reading.end) this.ended = true;
  }

  /** Its tools that started and have not ended: a turn that goes on elsewhere (Ctrl+B) still knows what they were. */
  carry(from: Turn): void {
    for (const [id, step] of from.started) this.started.set(id, step);
  }

  /** No partial messages: the whole answer arrives in the result, at the end. */
  finish(): void {
    if (!this.text && this.result?.text) this.emit(this.result.text);
  }
}

/** CLIs that went on after their answer, stopped if Kli exits without stopping them. */
const goingOn = new Set<CliJob>();
process.on("exit", () => {
  for (const job of goingOn) job.kill("SIGKILL");
});

/**
 * A CLI that answered but did not leave: it left a command in the background (Claude Code waits for it and then
 * takes a turn of its own) or scheduled one (Kimi's CronCreate). Its answer came back and the person has the prompt;
 * each turn it takes later comes here, until it leaves or is stopped (/jobs stop, Kli leaving).
 */
export class CliJob implements CliJobLike {
  /** a1, a2…: given by the workspace that keeps it. */
  id = "";
  /** What the person asked in the turn it came from (the screen that keeps it says). */
  asked?: string;
  readonly started = Date.now();
  /** Exit code once it left (null when a signal stopped it). */
  code?: number | null;
  ended?: number;
  readonly done: Promise<void>;
  /** Each turn it takes on its own. */
  onTurn?: (turn: LaterTurn) => void;
  /** When it leaves, by itself or stopped. */
  onEnd?: (job: CliJobLike) => void;
  /** All it said later, for /jobs. */
  private said = "";
  private turn!: Turn;
  private tools: AgentToolEvent[] = [];
  private stopped = false;

  constructor(
    /** Its name in Kli (mac/kimi). */
    readonly provider: string,
    /** The command it runs (kimi). */
    readonly command: string,
    private readonly root: string | undefined,
    private readonly signal: (signal: NodeJS.Signals) => void,
    exited: Promise<number>,
    /** A signal stopped it (Esc never reaches it: its answer already came back). */
    private readonly signalled: () => boolean,
    /** Sent here mid-turn (Ctrl+B): the turn it was in, whose tools may end here. */
    from?: Turn,
  ) {
    this.fresh();
    if (from) this.turn.carry(from);
    goingOn.add(this);
    this.done = exited.then((code) => {
      if (this.turn.text || this.tools.length) this.flush(); // a turn cut short when it left
      this.code = this.signalled() || this.stopped ? null : code;
      this.ended = Date.now();
      goingOn.delete(this);
      this.onEnd?.(this);
    });
  }

  private fresh(): void {
    this.tools = [];
    this.turn = new Turn(this.root, undefined, (e) => {
      if (e.phase === "end") this.tools.push(e);
    });
  }

  /** A line of its stream, after its answer came back. */
  read(reading: Reading): void {
    this.turn.read(reading);
    if (this.turn.ended) this.flush();
  }

  private flush(): void {
    this.turn.finish();
    const text = this.turn.text.trim();
    const error = this.turn.result?.error;
    if (text || this.tools.length || error) {
      if (text) this.said += (this.said ? "\n\n" : "") + text;
      this.onTurn?.({ text, tools: this.tools, ...(error && { error }) });
    }
    this.fresh();
  }

  get running(): boolean {
    return this.ended === undefined;
  }

  /** What it said after its answer, for /jobs. */
  output(): string {
    return this.said;
  }

  /** "running for 1m 12s", "exited with code 0 after 4.2s", "stopped after 3s". */
  status(now = Date.now()): string {
    if (this.running) return `running for ${duration(now - this.started)}`;
    const took = duration(this.ended! - this.started);
    return this.code === null ? `stopped after ${took}` : `exited with code ${this.code} after ${took}`;
  }

  /** Stops it and what it started: TERM, then KILL if it is still there after 2 s. */
  stop(): Promise<void> {
    if (!this.running) return this.done;
    this.stopped = true;
    this.kill("SIGTERM");
    const force = setTimeout(() => this.kill("SIGKILL"), 2000);
    return this.done.finally(() => clearTimeout(force));
  }

  kill(signal: NodeJS.Signals): void {
    this.signal(signal);
  }
}

/** Runs another agent harness non-interactively (here or on another machine, over ssh) and streams its answer back. */
export class HarnessProvider implements Provider {
  constructor(
    readonly name: string,
    private readonly config: HarnessProviderConfig,
  ) {}

  get model(): string {
    return this.config.model;
  }

  get executable(): string | null {
    return Bun.which(this.config.ssh ? this.config.ssh[0]! : this.config.command);
  }

  /** Where it runs: its own cwd if the config says, else the person's folder (as an agent), else a neutral folder. */
  private where(workspace?: string): string {
    const cwd = this.config.cwd;
    if (cwd === undefined && workspace) return workspace;
    if (cwd === ".") return process.cwd();
    const dir = cwd ? cwd.replace(/^~(?=\/|$)/, homedir()) : join(KLI_DIR, "harness");
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  /**
   * How it runs this time: as an agent in the person's folder, in plan mode there (only reading), or isolated (no
   * folder, as for a test; on another machine, where the folder is not). In plan mode, a CLI that has no plan mode
   * of its own (Kimi in prompt mode, one with its own arguments) runs isolated, away from the folder.
   */
  how(workspace?: ChatRequest["workspace"]): { mode: "agent" | "plan" | "isolated"; args: string[]; root?: string } {
    const modes = this.config.modes;
    if (!workspace || this.config.ssh) return { mode: "isolated", args: modes?.isolated ?? [] };
    if (workspace.mode === "plan") return modes?.plan.length ? { mode: "plan", args: modes.plan, root: workspace.root } : { mode: "isolated", args: modes?.isolated ?? [] };
    return { mode: "agent", args: modes?.agent ?? [], root: workspace.root };
  }

  async chat({ messages, signal, onDelta, workspace, onAgentTool, onLater, onForeground }: ChatRequest): Promise<ChatResponse> {
    const executable = this.executable;
    if (!executable) throw new ProviderError(this.name, `command not found: ${this.config.ssh ? this.config.ssh[0] : this.config.command}`);
    const template = this.config.args ?? [];
    const viaArg = template.some((a) => a.includes("{prompt}"));
    const run = this.how(workspace);
    // a CLI that takes a system prompt of its own ("{system}") gets Kli's there, and the prompt goes without it
    const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    const bySystem = [...template, ...run.args].some((a) => a.includes("{system}")) && system.length <= SYSTEM_ARGUMENT_MAX;
    const prompt = harnessPrompt(bySystem ? messages.filter((m) => m.role !== "system") : messages);
    const args = harnessArgs(template, prompt, this.config.model, run.args, bySystem ? system : undefined);
    // on another machine: a login shell (for its PATH) in a neutral folder there
    const argv = this.config.ssh
      ? [executable, ...this.config.ssh.slice(1), `bash -lc ${shellQuote(`mkdir -p ~/.kli/harness && cd ~/.kli/harness && exec ${[this.config.command, ...args].map(shellQuote).join(" ")}`)}`]
      : [executable, ...args];
    // no clock stops a CLI: it works until it ends, or until the person stops it (Esc)

    const cwd = this.config.ssh ? undefined : this.where(run.root);
    const proc = Bun.spawn(argv, {
      cwd,
      // some CLIs (OpenCode) take the folder from $PWD, which still says where the terminal was
      env: { ...process.env, ...(cwd && { PWD: cwd }), ...this.config.env },
      stdin: viaArg ? "ignore" : Buffer.from(prompt),
      stdout: "pipe",
      stderr: "pipe",
      // a group of its own: stopping it stops what it started too (its tools' commands), which would otherwise hold
      // its output open, and the answer would wait for them long after the person stopped it
      detached: true,
    });
    const group = (signal: NodeJS.Signals) => {
      try {
        process.kill(-proc.pid, signal);
      } catch {
        proc.kill(signal); // the group is gone already
      }
    };
    const kill = () => {
      group("SIGTERM");
      setTimeout(() => group("SIGKILL"), 2000).unref();
    };
    signal?.addEventListener("abort", kill);
    if (signal?.aborted) kill();
    const stderr = new Response(proc.stderr).text();

    const reader = this.config.format && this.config.format !== "text" ? READERS[this.config.format] : undefined;
    const turn = new Turn(run.root, onDelta, onAgentTool);
    // once its answer came back without it, what it says goes to its job
    let job: CliJob | undefined;
    let exiting = false;
    let turnEnded: (() => void) | undefined;
    const pump = (async () => {
      const decoder = new TextDecoder();
      let rest = "";
      for await (const chunk of proc.stdout) {
        const piece = decoder.decode(chunk, { stream: true });
        if (!reader) {
          turn.emit(piece);
          continue;
        }
        rest += piece;
        let end: number;
        while ((end = rest.indexOf("\n")) >= 0) {
          const line = rest.slice(0, end).trim();
          rest = rest.slice(end + 1);
          if (!line.startsWith("{")) continue;
          let reading: Reading | undefined;
          try {
            reading = reader(JSON.parse(line));
          } catch {
            continue; // a line that is not JSON (a log, a warning) is not part of the answer
          }
          if (!reading) continue;
          if (reading.exiting) exiting = true;
          if (job) job.read(reading);
          else {
            turn.read(reading);
            if (reading.end) turnEnded?.();
          }
        }
      }
      if (!reader) turn.emit(decoder.decode());
    })();
    const exited = proc.exited;

    // A CLI may end its turn and stay: a command it left in the background, a schedule of its own. Waiting for it
    // to leave held the prompt for as long (41 min on 23/11/2026, Kimi with a CronCreate). Where someone has the
    // prompt (onLater), its answer comes back now, and what it does later goes to its job. The person may also send
    // it there while it works (Ctrl+B, onForeground): what it said so far is the answer, and the rest of the turn
    // comes later, as the turns it takes on its own.
    let handed = false;
    if (onLater && reader) {
      try {
        handed = await new Promise<boolean>((resolve) => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const hand = (): boolean => {
            if (job) return true;
            if (exiting || proc.exitCode !== null || signal?.aborted || turn.result?.error) return false;
            clearTimeout(timer);
            job = new CliJob(this.name, this.config.command, run.root, group, exited, () => proc.signalCode !== null, turn.ended ? undefined : turn);
            onLater(job);
            resolve(true);
            return true;
          };
          void exited.then(() => {
            clearTimeout(timer);
            resolve(false);
          });
          turnEnded = () => {
            clearTimeout(timer);
            timer = setTimeout(() => hand() || resolve(false), LATER.afterMs);
          };
          onForeground?.(hand);
          if (turn.ended) turnEnded();
        });
      } finally {
        onForeground?.(undefined);
      }
    }
    if (handed) {
      signal?.removeEventListener("abort", kill);
      pump.catch(() => {});
      return this.answer(turn);
    }

    try {
      await pump;
    } finally {
      signal?.removeEventListener("abort", kill);
    }
    const code = await exited;
    const { text, result } = turn;
    if (signal?.aborted) throw new ProviderError(this.name, "interrupted", text.length > 0);
    if (result?.error) throw new ProviderError(this.name, result.error, text.length > 0);
    if (code !== 0) {
      const said = await stderr;
      // 255: ssh itself failed, before the CLI there ran
      const detail = this.config.ssh && code === 255 ? sshWhy(this.config.ssh, said) : cliWhy(said);
      throw new ProviderError(this.name, `${this.config.command} exited with code ${code}${detail ? `: ${detail}` : ""}`, text.length > 0);
    }
    return this.answer(turn);
  }

  private answer(turn: Turn): ChatResponse {
    turn.finish();
    const { text, result } = turn;
    const final = lastMessage(text, turn.cuts);
    const cuts = turn.cuts.filter((c) => c > 0 && c < text.length);
    return { text, ...(cuts.length && { cuts }), inputTokens: result?.inputTokens, outputTokens: result?.outputTokens, costUsd: result?.costUsd, ...(result?.thinkingTokens && { thinkingTokens: result.thinkingTokens }), ...(final && { final }) };
  }
}
