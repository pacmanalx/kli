export type Role = "system" | "user" | "assistant" | "tool";

/** A tool the model asked for: which one, with what input. */
export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

/** A chat message in the core's own format, independent of any provider. */
export interface Message {
  role: Role;
  content: string;
  /** An assistant's turn: the tools it asked for. */
  toolCalls?: ToolCall[];
  /** A tool's turn: which call it answers. */
  toolCallId?: string;
  toolName?: string;
  /** What a provider needs back as it came (Gemini's thought signatures); others ignore it. */
  raw?: { provider: string; parts: unknown[] };
}

interface ProviderBase {
  model: string;
  /** Extra request body fields, sent as they are (e.g. reasoning_effort "none" turns thinking off on Ollama). */
  extra?: Record<string, unknown>;
}

/** Any OpenAI-compatible chat API: llama-server, Ollama, vLLM, LM Studio, OpenAI, OpenRouter, Groq, DeepSeek... */
export interface OpenAIProviderConfig extends ProviderBase {
  type: "openai";
  /** API base URL, including /v1. */
  url: string;
  /** Name of the environment variable that holds the API key. The key itself never goes in the file. */
  apiKeyEnv?: string;
  /** Added to the system message for this server's models (e.g. "/no_think", which turns Nemotron's and Qwen3's thinking off). */
  instructions?: string;
}

/**
 * Vertex AI (Gemini Enterprise Agent Platform). The model is "publisher/model": google/* goes through the native
 * Gemini API; other publishers (deepseek-ai, qwen, openai...) go through Vertex's OpenAI-compatible endpoint.
 * Auth: Google Application Default Credentials (gcloud user or service account).
 */
export interface VertexProviderConfig extends ProviderBase {
  type: "vertex";
  project: string;
  /** "global" (default) or a region such as "us-central1". */
  location?: string;
  /** Path to a credentials JSON; defaults to the ADC chain. */
  credentials?: string;
  /** A Google API key instead of the credentials. */
  apiKeyEnv?: string;
  maxTokens?: number;
  /** Overrides the API host (tests, private endpoints). */
  url?: string;
}

/** Anthropic's Messages API (Claude). */
export interface AnthropicProviderConfig extends ProviderBase {
  type: "anthropic";
  /** Defaults to ANTHROPIC_API_KEY. */
  apiKeyEnv?: string;
  /** Defaults to https://api.anthropic.com. */
  url?: string;
  /** Required by the API; defaults to 4096. */
  maxTokens?: number;
}

/**
 * Another agent harness (Claude Code, Antigravity, OpenCode...) run non-interactively as a provider: Kli hands it the
 * conversation and reads the answer back. The harness keeps its own login, tools and permission system, so the
 * args decide how much of it is switched on.
 */
export interface HarnessProviderConfig extends Omit<ProviderBase, "extra"> {
  type: "harness";
  /** The executable, looked up on the PATH. */
  command: string;
  /**
   * Arguments; "{prompt}" is replaced by the prompt (without it, the prompt goes to stdin), "{model}" by the model and
   * "{system}" by Kli's system prompt, which then stays out of the prompt.
   */
  args?: string[];
  /** How to read stdout: plain text, or the stream-json of Claude Code or Antigravity. Default: text. */
  format?: "text" | "claude" | "antigravity" | "opencode" | "kimi";
  /** Working directory; default ~/.kli/harness (a neutral place). "." = where kli runs. */
  cwd?: string;
  env?: Record<string, string>;
  /** Run it on another machine: the ssh command and options up to the destination. */
  ssh?: string[];
  /**
   * For the CLIs Kli knows: the arguments put in place of "{mode}" for each way it runs. As an agent it works in the
   * person's folder with its own tools; in plan mode it only reads; isolated (a test, another machine) it only answers.
   */
  modes?: { isolated: string[]; plan: string[]; agent: string[] };
}

/** How Kli talks to one model: what the providers below are built from (see core/locations.ts). */
export type ProviderConfig = OpenAIProviderConfig | VertexProviderConfig | AnthropicProviderConfig | HarnessProviderConfig;

/** A server on a machine: any OpenAI-compatible API (Ollama, llama.cpp, LM Studio, vLLM...). */
export interface ServerProvider {
  type: "server";
  /** Ollama 11434, llama.cpp 8080, LM Studio 1234, vLLM 8000. */
  port: number;
  /** The API path; default /v1. */
  path?: string;
  /** It only listens on localhost there: Kli reaches it through an SSH tunnel (needs the location's ssh). */
  tunnel?: boolean;
  /**
   * How many requests it answers at once: llama.cpp's --parallel (total_slots in its /props, which kli init and kli
   * check read). A runbook's parallel foreach sends it at most this many; 1 without it.
   */
  slots?: number;
  /** Name of the variable with the key, when the server asks for one (the key goes in ~/.kli/.env). */
  apiKeyEnv?: string;
  /** The model used when none is named. */
  model?: string;
  extra?: Record<string, unknown>;
  /**
   * Added to the system message for this server's models: what a model needs that a request option cannot give.
   * The exo cluster's Nemotron, for one, only stops thinking out loud with "/no_think" there.
   */
  instructions?: string;
}

/**
 * Another CLI on a machine (Claude Code, Antigravity, OpenCode, Kimi...), run non-interactively. The ones Kli knows
 * come with their arguments (isolated, read-only); for any other, `args` says how to call it.
 */
export interface CliProvider {
  type: "cli";
  command: string;
  args?: string[];
  format?: HarnessProviderConfig["format"];
  /** Working directory; default ~/.kli/harness. "." = where kli runs (this machine only). */
  cwd?: string;
  env?: Record<string, string>;
  /** Empty: the CLI's own default model. */
  model?: string;
  /**
   * For a CLI Kli knows: arguments added when it works as an agent in the person's folder, never in plan mode nor
   * isolated. ["--chrome"] turns on Claude in Chrome in Claude Code, which leaves it off in its prompt mode (-p).
   */
  agentArgs?: string[];
}

export type MachineProvider = ServerProvider | CliProvider;

/** This machine (no host) or another one, with the servers and CLIs it has. */
export interface MachineLocation {
  type: "machine";
  /** Address on the network; absent = this machine. */
  host?: string;
  /** "user@host" or an alias of ~/.ssh/config: runs the CLIs there and opens the tunnels. */
  ssh?: string;
  /** A machine to go through (ssh -J). */
  jump?: string;
  /** Extra ssh options (e.g. ["-o", "UserKnownHostsFile=..."]). */
  sshOptions?: string[];
  providers: Record<string, MachineProvider>;
}

/** Google's API (Vertex AI): Gemini, and the partners' models served there (DeepSeek, GLM, gpt-oss...). */
export interface GoogleLocation {
  type: "google";
  project: string;
  /** "global" (default) or a region such as "us-central1". */
  region?: string;
  /** Without a key, gcloud's login (Application Default Credentials). */
  apiKeyEnv?: string;
  credentials?: string;
  model?: string;
  maxTokens?: number;
  extra?: Record<string, unknown>;
  url?: string;
}

/** Anthropic's API (Claude). */
export interface AnthropicLocation {
  type: "anthropic";
  /** Default ANTHROPIC_API_KEY. */
  apiKeyEnv?: string;
  url?: string;
  model?: string;
  maxTokens?: number;
  extra?: Record<string, unknown>;
}

/** Any OpenAI-compatible service on the internet: OpenAI, OpenRouter, DeepSeek, Groq... */
export interface ApiLocation {
  type: "api";
  /** Base URL, including /v1. */
  url: string;
  apiKeyEnv?: string;
  model?: string;
  extra?: Record<string, unknown>;
}

export type LocationConfig = MachineLocation | GoogleLocation | AnthropicLocation | ApiLocation;
export const LOCATION_TYPES = ["machine", "google", "anthropic", "api"] as const;

/**
 * What a node does: `answer` the prompt (or join the answers it gets), `aggregate` the answers it gets into one and
 * say how much came from each, `verify` them against the prompt (it only judges: it is not an answer of the stack),
 * `choose` one of them, which becomes the answer and the one the conversation goes on from, give the `verdict` of a
 * review (the nodes it gets from review, each alone; it weighs what they found, and is the answer), or `ground` the
 * next step: bring it context from data sources (it has no model; what it gets passes through it).
 */
export const NODE_ROLES = ["answer", "aggregate", "verify", "choose", "verdict", "ground"] as const;
export type NodeRole = (typeof NODE_ROLES)[number];

/**
 * Who chooses, in the order to try: a `model` (the node's), the `person` (on the full screen), or a `decision` model
 * trained to choose (none is good enough yet, so it is passed over for now).
 */
export const CHOOSERS = ["model", "person", "decision"] as const;
export type Chooser = (typeof CHOOSERS)[number];

/** How a grounding node's context is used: added to what the model knows, or the only thing it answers from. */
export const GROUND_MODES = ["enrich", "restrict"] as const;
export type GroundMode = (typeof GROUND_MODES)[number];
/** What a grounding node searches with: the prompt, the answers it gets, or both. */
export const GROUND_QUERIES = ["request", "answers", "both"] as const;
export type GroundQuery = (typeof GROUND_QUERIES)[number];
/** What a grounding node hides in the excerpts before they go to a model. */
export const MASKS = ["email", "cpf", "phone"] as const;
export type Mask = (typeof MASKS)[number];

/** One step of a stack: a model that gets the prompt, or the answers of the steps before it. */
export interface StackNode {
  /** "location/provider/model"; a grounding node has none. */
  model?: string;
  /** Default "answer". */
  role?: NodeRole;
  /** To choose: who chooses, the first one that can (default ["model"]). */
  by?: Chooser[];
  /** The nodes whose answers this one gets; none = it gets the prompt. */
  from?: string[];
  /** Added to the config's instructions for this node. */
  instructions?: string;
  /**
   * Kli's tools for this node: only the ones that read, none, or `write` (to answer only): it works in a copy of the
   * folder of its own, and the person chooses which changes to apply. Default: read to answer or to give a verdict,
   * none to aggregate, verify or choose. A CLI uses its own: in plan mode to read, as an agent in its copy to write.
   */
  tools?: "read" | "none" | "write";
  /** Shown as a result of the stack. Default: the nodes no other node gets from. */
  output?: boolean;
  /** How many of its inputs must answer for it to run (default 1). */
  min?: number;
  /** Tried in order when its model fails before answering. The config's fallback is not used in a stack. */
  fallback?: string[];
  /** To verify: requirements judged every time, besides the ones the verifier reads in the request. */
  requirements?: string[];
  /** To ground: the data sources it searches (names in the config's `sources`). */
  sources?: string[];
  /** To ground: enrich (the default) or restrict. */
  mode?: GroundMode;
  /** To ground: what it searches with (default "request"). */
  query?: GroundQuery;
  /** To ground: the person's rules, over the mode's. */
  rules?: string;
  /** To ground: files that always go in whole, before the excerpts (a glossary, a policy). */
  attach?: string[];
  /** To ground: most tokens of context it passes on (default 2000); the least relevant excerpts are left out. */
  budget?: number;
  /** To ground: most excerpts from each source (default 8). */
  top?: number;
  /** To ground: what is hidden in the excerpts. */
  mask?: Mask[];
}

/** A data source a grounding node searches: local files (text, Markdown, CSV, JSON). More types come one at a time. */
export interface FilesSource {
  type: "files";
  /** Files, folders or globs ("~/docs/**\/*.md"); a folder is everything readable in it. */
  paths: string[];
}
export type SourceConfig = FilesSource;

/**
 * A solver a runbook calls by name (`solve("horario", problema)`): the person's own program, a command line run by
 * bash in a fence (it writes only in the temporary folders, reaches no network and reads no keys), with the problem as
 * JSON on its input and the solution as JSON on its output.
 */
export interface SolverConfig {
  command: string;
}

/** A source of entropy: the address of an rfentropy's API (rfent serve), as http://gpubox:8787. */
export interface EntropyConfig {
  url: string;
}

/**
 * An MCP server, written as in Claude Code's .mcp.json: a command Kli starts on this machine (stdio), or the address
 * of one it reaches over HTTP. In the values, ${VAR} (or ${VAR:-default}) is a key from the environment or
 * ~/.kli/.env, so no key needs to be in the file. Kli's own fields: `allow`, `disabled` and `oauth`.
 */
export interface McpServerConfig {
  /** stdio (the default with a command) or http (Streamable HTTP, with a url). */
  type?: "stdio" | "http";
  command?: string;
  args?: string[];
  /** Added to the environment the command gets. */
  env?: Record<string, string>;
  url?: string;
  /** Sent with every request: a key the server takes in a header ("Authorization": "Bearer ${TOKEN}"). */
  headers?: Record<string, string>;
  /**
   * The sign-in to a server that asks for OAuth, when it does not register clients by itself (Google's): the OAuth
   * client made for it, the variable that has its secret, the scopes, and the port its redirect address was made with.
   */
  oauth?: { clientId?: string; clientSecretEnv?: string; scopes?: string[]; callbackPort?: number };
  /** Tools that run without asking, even in kli -p ("*": all of this server's). */
  allow?: string[];
  /** Declared but not started. */
  disabled?: boolean;
}
export const SOURCE_TYPES = ["files"] as const;

/** A graph of models: the prompt goes to the nodes without inputs, and each other node joins the ones it gets from. */
export interface StackConfig {
  description?: string;
  /**
   * The work the stack is for, in words ("implementing, fixing or reviewing the project's code"). With the
   * config's `triage` (on unless it is false), a message that asks for something else (thanks, a quick command) goes to
   * one model. Left out, the graph's shape says the work (`stackPurpose`).
   */
  purpose?: string;
  nodes: Record<string, StackNode>;
  /** For the nodes that write: in the folder (the only one), or each in its own copy of it (two or more). */
  write?: {
    /** From older versions, ignored: a copy has the folder's dependencies already, so nothing is set up. */
    setup?: string;
    /** Commands the nodes may run besides the ones that only read; each allows the ones that start with it ("bun test"). */
    run?: string[];
    /** Run where a node worked when it ends, if it changed files (the tests): passed or failed goes to the results, and a verifier counts it. */
    check?: string;
    /**
     * The box the nodes' commands and the check run in (core/fence.ts): they write only in the copy, the temporary
     * folders and the tools' caches, and reach no network but this machine's. `network` lets them reach it, `write`
     * adds folders they may write in, and false turns the fence off.
     */
    fence?: false | { network?: boolean; write?: string[] };
  };
}

/** The config's fallback: the models, in order, and what they do when something fails. */
export interface FallbackConfig {
  models: string[];
  /**
   * True (the default): the fallback does the work that failed: it answers in the model's place, answers a stack's
   * prompt alone, finishes a runbook's work. False: it only explains what failed and where, and nothing answers in
   * the place of what failed.
   */
  effort?: boolean;
}

export interface Config {
  /** Who is using it. Defaults to the OS user. */
  user?: string;
  /** Where inference runs: location → provider → model. */
  locations: Record<string, LocationConfig>;
  /** The model a session starts on: "location/provider/model" ("location/model" for an API). */
  model?: string;
  /**
   * What answers when something fails: the model, a stack (none of its answers came) or a runbook (it stopped on an
   * error). A list in older configs, read as `{ models }`.
   */
  fallback?: FallbackConfig;
  /** The stacks the person built (`/stack` chooses one). */
  stacks?: Record<string, StackConfig>;
  /** The stack that answers; none = the model does. */
  stack?: string;
  /**
   * Before a stack runs, this model reads the message and says whether it asks for the
   * stack's work; if not, the model answers it alone. Its answer that cannot be read, or its failure, lets the stack run.
   * Left out, `model` does it; false = no triage, and the stacks take every message.
   */
  triage?: { model: string } | false;
  /** Data sources the grounding nodes of any stack search: declared once (data, not inference). */
  sources?: Record<string, SourceConfig>;
  /**
   * Sources of entropy a runbook takes a seed from (`env.seed = pulse("name")`), besides NIST's beacon, which is built
   * in as "nist": a physical source, the API of an rfentropy the person runs (on this machine or one it reaches).
   */
  entropy?: Record<string, EntropyConfig>;
  /**
   * The solvers a runbook may run by name, without asking and in a fence: the person names them here, and a runbook
   * never writes the command (`solve("horario", problema)`).
   */
  solvers?: Record<string, SolverConfig>;
  /** The MCP servers whose tools the model gets, besides Kli's (a folder's .mcp.json adds its own, once approved). */
  mcpServers?: Record<string, McpServerConfig>;
  /** The /tracker page opens by itself with each session in the terminal (/trackmode on). Default: false. */
  trackmode?: boolean;
  /** System instructions for every conversation. */
  instructions?: string;
  temperature?: number;
  sessions?: {
    dir?: string;
    /** Store prompt and response text, not just measurements. Default: true. */
    content?: boolean;
  };
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** A provider failure. `afterText` tells whether any text had already reached the user. */
export class ProviderError extends Error {
  override name = "ProviderError";
  constructor(
    readonly provider: string,
    message: string,
    readonly afterText = false,
    readonly status?: number,
  ) {
    super(message);
  }
}
