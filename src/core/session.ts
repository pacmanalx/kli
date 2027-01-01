import { instructionsPrompt } from "./instructions.ts";
import type { AgentToolEvent, LaterTurn } from "./providers/provider.ts";
import { withoutAt, type Mentioned } from "./mentions.ts";
import type { ChatOptions, RoutedResponse, Router } from "./router.ts";
import type { ToolResult, Workspace } from "./tools.ts";
import { cutMiddle } from "./jobs.ts";
import { laterNote, withNotes } from "./notes.ts";
import type { Past } from "./resume.ts";
import { TOOL_OUTPUT, type RescueMode, type TraceSink } from "./trace.ts";
import type { Message, ToolCall } from "./types.ts";

/**
 * What the model hears of the MCP servers: where the mcp__ tools come from, that they are for what the request needs
 * even when it is not about the folder's files (the line above says to use tools only for those), and each server's
 * instructions.
 */
export function mcpNote(servers: { name: string; instructions?: string }[]): string {
  const said = servers.filter((s) => s.instructions).map((s) => `<mcp-server name="${s.name}">\n${s.instructions!.slice(0, 4000)}\n</mcp-server>`);
  return [
    `Tools whose names start with mcp__ come from MCP servers the person connected (${servers.map((s) => s.name).join(", ")}): use one when the request needs what it does, even if the request is not about the files here.`,
    ...said,
  ].join("\n");
}

/** A tool being used: when it starts (before any permission question), what a command prints, and when it ends. */
export interface ToolEvent {
  phase: "start" | "output" | "end";
  call: ToolCall;
  /** Read(src/x.ts), Bash(npm test). */
  label: string;
  /** A piece of a command's output, as it came ("output"). */
  output?: string;
  result?: ToolResult;
  /** A tool of the CLI agent (it ran it), not one of Kli's. */
  agent?: boolean;
}

export interface SendOptions extends ChatOptions {
  onTool?: (event: ToolEvent) => void;
  /** The config's fallback takes something that failed: this turn's events carry the tag, and count for the model, not as a prompt. */
  rescue?: RescueMode;
  /** What the person's words named with @, already read (core/mentions.ts): it goes before them. */
  mentions?: Mentioned;
}

/**
 * A session: the message history of one conversation, plus its trace. With a workspace, the model gets the tools:
 * it answers, asks for tools, gets their results, and goes on until it answers with text alone. Nothing counts its
 * steps or its time: it ends when the model does, or when the person stops it (Esc).
 */
export class Session {
  private readonly messages: Message[] = [];
  /** What the model should know with the next prompt: a command the person ran with !. */
  private notes: string[] = [];
  /** The model chosen for this session (`--model`); undefined = the config's. */
  model?: string;
  /** What the model last heard of the linked editor: the same file and selection do not go again. */
  private editorSaid?: string;
  /** The system prompt as it was made, before what it says of the MCP servers connected. */
  private system: string;

  constructor(
    private readonly router: Router,
    readonly trace: TraceSink,
    private readonly instructions?: string,
    public workspace?: Workspace,
  ) {
    this.system = this.systemPrompt();
    if (this.system) this.messages.push({ role: "system", content: this.system });
  }

  /** The instructions, where the session works, and the project's own files there. */
  private systemPrompt(): string {
    const { workspace } = this;
    const env = workspace
      ? [
          "<env>",
          `Working directory: ${workspace.root}`,
          `Platform: ${process.platform}`,
          `Today: ${new Date().toISOString().slice(0, 10)}`,
          "</env>",
          "You have tools to read, search, create and edit files and to run commands in the working directory. Use them only when the request is about the files here or needs a command; answer questions and write texts (a summary, a letter, a poem) directly in your reply, without tools. Read a file before changing it; after creating or changing files, say which ones.",
        ].join("\n")
      : "";
    // the project's AGENTS.md and CLAUDE.md, read again for each new session
    const project = workspace ? instructionsPrompt(workspace.instructions()) : "";
    return [this.instructions, env, project].filter(Boolean).join("\n\n");
  }

  /** The conversation goes on in another folder (a review's copy of it, made for one request): the tools and the system prompt follow. */
  moveTo(workspace: Workspace): void {
    this.workspace = workspace;
    this.system = this.systemPrompt();
    const first = this.messages[0];
    if (first?.role === "system") first.content = this.system;
    else this.messages.unshift({ role: "system", content: this.system });
  }

  get id(): string {
    return this.trace.id;
  }

  /**
   * The system prompt says which MCP servers are connected (their tools are mcp__<server>__<tool>) and what each
   * server's instructions are, as Claude Code does; without servers connected, or in plan mode, it says nothing of
   * them. The tools themselves go with each request.
   */
  private sayMcp(): void {
    const first = this.messages[0];
    if (first?.role !== "system") return;
    const servers = this.workspace?.mode === "plan" ? [] : (this.workspace?.mcp?.connected() ?? []);
    const note = servers.length ? mcpNote(servers) : "";
    first.content = note ? `${this.system}\n\n${note}` : this.system;
  }

  /** Switches the model for the next prompts ("location/provider/model"). Throws when the config has no such thing. */
  use(ref: string): string {
    this.model = this.router.target(ref).ref;
    return this.model;
  }

  /** A CLI agent's own tools (Claude Code, Antigravity…) go on screen and to the trace like Kli's. */
  private agentTool(trace: TraceSink, onTool?: (event: ToolEvent) => void): (e: AgentToolEvent) => void {
    const started = new Map<string, number>();
    return (e) => {
      const call: ToolCall = { id: e.id, name: e.name, input: {} };
      if (e.phase === "start") {
        started.set(e.id, performance.now());
        onTool?.({ phase: "start", call, label: e.label, agent: true });
        return;
      }
      if (!started.has(e.id)) onTool?.({ phase: "start", call, label: e.label, agent: true });
      if (e.output) onTool?.({ phase: "output", call, label: e.label, output: e.output, agent: true });
      const result: ToolResult = { ok: e.ok ?? true, output: e.output ?? "", summary: e.summary ?? "", ...(e.refused && { denied: true }) };
      const ms = Math.round(performance.now() - (started.get(e.id) ?? performance.now()));
      trace.record({ type: "tool", name: e.name, detail: e.label, ok: result.ok, ms, summary: result.summary, agent: true, ...(e.output && { output: cutMiddle(e.output, TOOL_OUTPUT) }) });
      onTool?.({ phase: "end", call, label: e.label, result, agent: true });
    };
  }

  /** The conversation goes on from an earlier one (/timemachine): the system prompt is this session's, made for today. */
  restore(past: Pick<Past, "messages" | "notes">): void {
    this.messages.push(...past.messages);
    this.notes.push(...past.notes);
  }

  /** Another session's conversation comes into this one (m in /timemachine), before what was said here: this one goes on. */
  merge(other: Pick<Past, "messages" | "notes">): void {
    this.messages.splice(this.messages[0]?.role === "system" ? 1 : 0, 0, ...other.messages);
    this.notes.push(...other.notes);
  }

  /** Something the model gets with the next prompt, before the person's words. */
  note(text: string): void {
    this.notes.push(text);
  }

  /**
   * A CLI that stayed after its answer took a turn of its own: it goes to the trace like its answers do, and the
   * model hears it with the next prompt (the next run of a CLI starts from the conversation, not from that process).
   */
  later(provider: string, turn: LaterTurn): void {
    for (const t of turn.tools) this.trace.record({ type: "tool", name: t.name, detail: t.label, ok: t.ok ?? true, ms: 0, summary: t.summary ?? "", agent: true, ...(t.output && { output: cutMiddle(t.output, TOOL_OUTPUT) }) });
    this.trace.record({ type: "later", provider, content: turn.text, ...(turn.error && { error: turn.error }) });
    this.note(laterNote(provider, turn.tools.map((t) => t.label), turn.text, turn.error));
  }

  /** Puts `text` in place of the last answer (a stack chose another one): the next prompt goes on from it. */
  rewriteLastAnswer(text: string): void {
    for (let i = this.messages.length - 1; i >= 0; i--)
      if (this.messages[i]!.role === "assistant") {
        this.messages[i] = { role: "assistant", content: text };
        return;
      }
  }

  /**
   * The person's words go to the model. Without words, only what happened goes: a background command ended while
   * no one was talking, and the model is woken to say what came of it (as Claude Code does).
   */
  async send(text: string, options: SendOptions = {}): Promise<RoutedResponse & { steps: number }> {
    const { onTool, rescue, mentions, ...chat } = options;
    // the MCP servers started with the session: their tools go from the first prompt
    await this.workspace?.mcp?.ready();
    this.sayMcp();
    const trace: TraceSink = rescue ? { id: this.trace.id, file: this.trace.file, record: (event, more) => this.trace.record(event, { ...more, rescue }) } : this.trace;
    const start = this.messages.length;
    // what happened since the last prompt (a command the person ran, a background command that ended) goes first
    const notes = [...this.notes.splice(0), ...(this.workspace?.endedNotes() ?? [])];
    // with the person's words, the file open in the linked editor and the lines selected there, when they changed
    const saidBefore = this.editorSaid;
    const seen = text && this.workspace ? this.workspace.editor?.context?.(this.workspace.root) : undefined;
    const editor = seen && seen.text !== this.editorSaid ? seen : undefined;
    if (editor) this.editorSaid = editor.text;
    // what the message mentions goes last, next to the words that mention it
    const told = [...notes, ...(editor ? [editor.text] : []), ...(text && mentions?.text ? [mentions.text] : [])];
    const content = withNotes(told, told.length ? withoutAt(text, mentions) : text);
    if (!content) throw new Error("nothing to send");
    this.messages.push({ role: "user", content });
    trace.record({ type: "prompt", content: text || content, ...(editor && { editor: { file: editor.file, ...(editor.lines && { lines: editor.lines }) } }), ...(text && mentions?.items.length && { mentions: mentions.items }) });
    const started = performance.now();
    const totals = { inputTokens: 0, outputTokens: 0, thinkingTokens: 0, costUsd: 0, counted: false, cost: false };
    const notices: string[] = [];
    try {
      for (let step = 1; ; step++) {
        const ws = this.workspace && { tools: this.workspace.specs(), workspace: { root: this.workspace.root, mode: this.workspace.mode }, onAgentTool: this.agentTool(trace, onTool) };
        const r = await this.router.chat(this.messages, { model: this.model, ...chat, ...ws }, trace);
        if (r.inputTokens !== undefined) totals.counted = true;
        totals.inputTokens += r.inputTokens ?? 0;
        totals.outputTokens += r.outputTokens ?? 0;
        totals.thinkingTokens += r.thinkingTokens ?? 0;
        if (r.costUsd !== undefined) totals.cost = true;
        totals.costUsd += r.costUsd ?? 0;
        if (r.notice) notices.push(r.notice);
        this.messages.push({ role: "assistant", content: r.text, ...(r.toolCalls && { toolCalls: r.toolCalls }), ...(r.raw && { raw: r.raw }) });
        const sum = {
          ...r,
          ms: Math.round(performance.now() - started),
          steps: step,
          ...(totals.counted && { inputTokens: totals.inputTokens, outputTokens: totals.outputTokens }),
          ...(totals.thinkingTokens && { thinkingTokens: totals.thinkingTokens }),
          ...(totals.cost && { costUsd: totals.costUsd }),
          ...(notices.length && { notice: [...new Set(notices)].join(" · ") }),
        };
        if (!r.toolCalls?.length || !this.workspace) return sum;
        let refused = false;
        for (const call of r.toolCalls) {
          // every call gets an answer, even the ones skipped after a refusal
          if (refused || chat.signal?.aborted) {
            this.messages.push({ role: "tool", content: "Not run: the person stopped this turn.", toolCallId: call.id, toolName: call.name });
            continue;
          }
          const label = this.workspace.label(call);
          onTool?.({ phase: "start", call, label });
          const t0 = performance.now();
          const result = await this.workspace.run(call, chat.signal, onTool && ((output) => onTool({ phase: "output", call, label, output })));
          trace.record({ type: "tool", name: call.name, detail: label, ok: result.ok, ms: Math.round(performance.now() - t0), summary: result.summary, content: JSON.stringify(call.input), ...(result.output && { output: cutMiddle(result.output, TOOL_OUTPUT) }) });
          onTool?.({ phase: "end", call, label, result });
          this.messages.push({ role: "tool", content: result.output, toolCallId: call.id, toolName: call.name });
          if (result.refused) refused = true;
        }
        if (chat.signal?.aborted) throw Object.assign(new Error("interrupted"), { name: "AbortError" });
        if (refused) return { ...sum, notice: [sum.notice, "stopped: you refused a tool"].filter(Boolean).join(" · ") };
      }
    } catch (e) {
      // A prompt without an answer stays out of the history, so the next attempt starts clean (with its notes).
      this.messages.splice(start);
      this.notes.unshift(...notes);
      this.editorSaid = saidBefore;
      throw e;
    }
  }
}
