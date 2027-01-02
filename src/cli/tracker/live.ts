import type { Answer, DiffLine, PermissionRequest } from "../../core/index.ts";
import type { ToolEvent } from "../../core/session.ts";
import { splitLabel } from "../../core/turns.ts";
import { alwaysLabel } from "../permission.ts";

/**
 * What the terminal is doing now and the trace does not have yet: the text as it comes, the tools at work, the
 * question waiting for the person. The screen says it here as it happens; the /tracker page hears it.
 */

export interface LiveTool {
  id: string;
  name: string;
  detail: string;
  node?: string;
  /** ms since 1970. */
  started: number;
}

/** A permission the page can answer too. */
export interface LiveAsk {
  id: number;
  title: string;
  tool: string;
  command?: string;
  input?: string;
  diff?: string;
  /** What "don't ask again" covers; none = it cannot be asked for. */
  always?: string;
  why?: string;
}

export interface LiveState {
  /** A turn is going on. */
  busy: boolean;
  /** The terminal waits for the person, with this question. */
  asking?: string;
  ask?: LiveAsk;
  tools: LiveTool[];
}

/** What the terminal shows besides the turns, in rows drawn for the page's width (colors and all): the page shows them as they are. */
export interface LiveTerminal {
  /** What Kli said to the last / or ! command; the id changes with each command. */
  said?: { id: number; rows: string[] };
  /** The menu, form or question in the place of the prompt: the page's keys go to it. */
  menu?: { rows: string[]; cursor?: [number, number] };
  /** The command run with ! that has the terminal now. */
  lent?: string;
}

/** Something in the background, in the page's list: a command (b1), a CLI agent (a1) or a runbook (r1). */
export interface LiveJob {
  id: string;
  kind: "command" | "agent" | "runbook";
  /** The command, "mac/claude (CLI agent)", "runbook docs (topic=x)". */
  what: string;
  /** What the person asked a CLI agent. */
  asked?: string;
  /** ms since 1970. */
  started: number;
  state: "running" | "ok" | "stopped" | "failed";
  /** How it ended: "exited with code 0 after 4.2s". */
  status?: string;
  /** The last lines of what it printed or said. */
  tail: string[];
}

export interface LiveJobs {
  list: LiveJob[];
  /** What Ctrl+B would send to the background now; none = nothing. */
  sendable?: string;
}

/** What a job printed, for the page that has it open. */
export interface JobOutput {
  /** Another one when there is something new. */
  version: string;
  /** A command's output, what a CLI agent said, what a runbook that ended returned. */
  text?: string;
  /** The text is markdown. */
  markdown?: boolean;
  /** A runbook's tree, as the terminal draws it. */
  rows?: string[];
  /** The start was left out: it is too long. */
  cut?: boolean;
}

/** The most of a diff the page gets. */
const DIFF_LINES = 400;
const diffText = (diff: DiffLine[]) =>
  diff.slice(0, DIFF_LINES).map((d) => d.op + d.text).join("\n") + (diff.length > DIFF_LINES ? `\n… ${diff.length - DIFF_LINES} more lines: the terminal has them all` : "");

export class Live {
  readonly state: LiveState = { busy: false, tools: [] };
  /** What each node wrote in this turn ("" = the model). */
  texts: Record<string, string> = {};
  terminal: LiveTerminal = {};
  /** What the person sent, here or on the page, / and ! commands too, the oldest first: what ↑ brings back. */
  readonly sent: string[] = [];
  /** How many characters wide the page is: what Kli says and its menus are drawn for it (the last page that said so, of several). */
  cols = 88;
  onCols?: () => void;
  onChange?: () => void;
  onTerminal?: () => void;
  onBegin?: () => void;
  onSent?: (text: string) => void;
  onText?: (node: string, text: string) => void;
  private waiting?: (answer: Answer) => void;
  private asks = 0;
  /** A tool came after the last text: the next piece starts apart. */
  private readonly cut = new Set<string>();

  /** A turn starts, or a new session (not busy): what the one before left goes. */
  begin(busy = true): void {
    this.texts = {};
    this.cut.clear();
    this.state.tools = [];
    this.state.busy = busy;
    this.onBegin?.();
    this.onChange?.();
  }

  /** The person sent a prompt or a command. */
  wrote(text: string): void {
    this.sent.push(text);
    this.onSent?.(text);
  }

  text(text: string, node = ""): void {
    const before = this.texts[node];
    const piece = before && this.cut.has(node) ? `\n\n${text}` : text;
    this.cut.delete(node);
    this.texts[node] = (before ?? "") + piece;
    this.onText?.(node, piece);
  }

  tool(e: ToolEvent, node?: string): void {
    if (e.phase === "output") return;
    const id = `${node ?? ""}|${e.call.id}`;
    if (e.phase === "start") {
      const [name, detail] = splitLabel(e.call.name, e.label);
      this.cut.add(node ?? "");
      this.state.tools = [...this.state.tools.filter((t) => t.id !== id), { id, name, detail, ...(node && { node }), started: Date.now() }];
    } else this.state.tools = this.state.tools.filter((t) => t.id !== id);
    this.onChange?.();
  }

  /** Where the screen is, said at each frame: only a change goes on. */
  screen(busy: boolean, asking?: string): void {
    if (busy === this.state.busy && asking === this.state.asking) return;
    this.state.busy = busy;
    this.state.asking = asking;
    if (!busy) this.state.tools = [];
    this.onChange?.();
  }

  /** What the terminal shows besides the turns, said at each frame too. */
  shows(next: LiveTerminal): void {
    if (Bun.deepEquals(next, this.terminal)) return;
    this.terminal = next;
    this.onTerminal?.();
  }

  /** The page has another width. */
  wide(cols: number): void {
    const now = Math.max(40, Math.min(200, Math.floor(cols)));
    if (now === this.cols) return;
    this.cols = now;
    this.onCols?.();
  }

  /** A permission is asked in the terminal; `end` takes the answer, from there or from the page: the first one counts. */
  permission(request: PermissionRequest, end: (answer: Answer) => void): (answer: Answer) => void {
    const always = alwaysLabel(request);
    const id = ++this.asks;
    this.state.ask = {
      id,
      title: request.title,
      tool: request.tool,
      ...(request.command && { command: request.command }),
      ...(request.input && { input: request.input }),
      ...(request.diff?.length && { diff: diffText(request.diff) }),
      ...(always && { always }),
      ...(request.scope.kind === "once" && { why: request.scope.why }),
    };
    this.waiting = end;
    this.onChange?.();
    return end;
  }

  /** The question is off the screen, whoever answered it. */
  asked(): void {
    if (!this.state.ask) return;
    this.state.ask = undefined;
    this.waiting = undefined;
    this.onChange?.();
  }

  /** The page's answer; false when that question is over. */
  answer(id: number, answer: Answer): boolean {
    const { ask } = this.state;
    if (!ask || ask.id !== id || !this.waiting || (answer === "always" && !ask.always)) return false;
    this.waiting(answer);
    return true;
  }
}
