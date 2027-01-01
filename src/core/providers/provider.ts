import type { Message, ToolCall } from "../types.ts";

/** A tool offered to the model: its name, what it does, and its input as a JSON schema. */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** The parameters are a whole JSON Schema from elsewhere (an MCP server), not Kli's plain ones: Gemini takes it as such. */
  json?: boolean;
}

export interface ChatRequest {
  messages: Message[];
  /** Tools the model may ask for; the answer then may carry tool calls instead of (or after) text. */
  tools?: ToolSpec[];
  temperature?: number;
  /** A cap on this answer's tokens, over the config's (the triage wants one word: a small model goes on talking). */
  maxTokens?: number;
  /**
   * A seed for the sampling (a runbook's question asked with a temperature above 0): sent where the API takes one (the
   * OpenAI-compatible ones, Gemini), and said back in the response's `seed`; the others answer without it.
   */
  seed?: number;
  /**
   * How many alternatives to give back with each token of the answer, with their logprobs (a runbook's p() of an
   * answer): where the API gives them (the OpenAI-compatible ones); the others answer without.
   */
  logprobs?: number;
  /** Interruption requested by the user (Ctrl+C). */
  signal?: AbortSignal;
  /** Called for every piece of text as it arrives. */
  onDelta?: (text: string) => void;
  /** The folder the person works in and the permission mode: a CLI agent works there, with its own tools. */
  workspace?: { root: string; mode: "default" | "acceptEdits" | "plan" };
  /** A tool a CLI agent used, as it happened. */
  onAgentTool?: (event: AgentToolEvent) => void;
  /**
   * Someone has the prompt (the full screen): a CLI that ends its turn but stays (a command it left in the
   * background, a schedule of its own) answers now, and the rest of it comes here. Without it (kli -p, a stack's
   * node), the answer waits until the CLI leaves.
   */
  onLater?: (job: CliJobLike) => void;
  /**
   * The person can send the answer to the background (Ctrl+B on the full screen): a CLI agent gives here, while it
   * works, the function that hands it to onLater now (false when it is leaving already), and undefined once its
   * answer is back.
   */
  onForeground?: (toBackground: (() => boolean) | undefined) => void;
}

/** A token of an answer, with its logprob (natural log), and the most likely ones the model weighed in its place. */
export interface TokenChoice {
  token: string;
  logprob: number;
  top: { token: string; logprob: number }[];
}

/** What a CLI said in a turn of its own, after its answer came back: work it left running ended, a schedule fired. */
export interface LaterTurn {
  text: string;
  /** Its tools in that turn, ended. */
  tools: AgentToolEvent[];
  error?: string;
}

/** A CLI that went on after its answer (providers/harness.ts: CliJob). */
export interface CliJobLike {
  id: string;
  readonly provider: string;
  readonly command: string;
  /** ms since 1970. */
  readonly started: number;
  readonly ended?: number;
  /**
   * What the person asked in the turn it came from, in one line (the screen that keeps it says): the CLI agents in
   * /jobs all have the same name, and this tells them apart.
   */
  asked?: string;
  readonly running: boolean;
  /** Exit code once it left (null when a signal stopped it). */
  readonly code?: number | null;
  onTurn?: (turn: LaterTurn) => void;
  onEnd?: (job: CliJobLike) => void;
  output(): string;
  status(now?: number): string;
  stop(): Promise<void>;
}

/** A tool used inside a CLI agent (Claude Code, Antigravity…): Kli shows it; the CLI ran it. */
export interface AgentToolEvent {
  phase: "start" | "end";
  id: string;
  name: string;
  /** Bash(ls -la), Write(oi.txt). */
  label: string;
  ok?: boolean;
  /** The CLI's own rules did not let it run: no one gave the permission. */
  refused?: boolean;
  summary?: string;
  output?: string;
}

export interface ChatResponse {
  text: string;
  inputTokens?: number;
  outputTokens?: number;
  /** How many of the output tokens were thinking, not text (when the provider says). */
  thinkingTokens?: number;
  /** What the call cost, when the provider says (harnesses such as Claude Code do). */
  costUsd?: number;
  /** The tools the model asked for, in order. */
  toolCalls?: ToolCall[];
  /** The model's turn as the provider needs it back (see Message.raw). */
  raw?: Message["raw"];
  /** Something the person should know about this answer (e.g. the server took no tools). */
  notice?: string;
  /** The seed the request went with, when the provider sent it: the answer repeats with it where the server honors it. */
  seed?: number;
  /** The answer's tokens, each with its logprob and the alternatives the model weighed, when asked and given. */
  logprobs?: TokenChoice[];
  /**
   * A CLI agent's last message: the text after its last tool step, when it said something before (what it would do,
   * what it found). The text has all of it, for the screen; the next steps of a stack get only this.
   */
  final?: string;
  /** Where in the text a CLI agent stopped to use tools: what it says after one is another message, with nothing between. */
  cuts?: number[];
}

export interface Provider {
  readonly name: string;
  readonly model: string;
  chat(request: ChatRequest): Promise<ChatResponse>;
}
