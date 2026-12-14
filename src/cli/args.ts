import { SEED_FORMAT, seedOf } from "../core/index.ts";
import { blockRows, type Block } from "./output.ts";

/** Names follow the market harnesses (Claude Code, Codex, OpenCode, Gemini CLI). */
export type Command = "prompt" | "init" | "locations" | "models" | "check" | "sessions" | "stats" | "stackbuilder" | "runbookbuilder" | "golem" | "run" | "prereg" | "mcp" | "lsp" | "dap" | "help" | "version";

export interface Args {
  command: Command;
  prompt?: string;
  /** Session id for `kli sessions <id>`; location, provider or model for `kli models` and `kli check`. */
  id?: string;
  /** `-m`: the model to use, "location/provider/model". */
  model?: string;
  /** `--stack`: the stack that answers this time (instead of the config's stack or model). */
  stack?: string;
  /** `kli stats --days N`: how far back to look. */
  days?: number;
  /** What the tools may do without asking (as in Claude Code): default, acceptEdits or plan. */
  permissionMode?: "default" | "acceptEdits" | "plan";
  /** `-p`: answer and exit, never start an interactive session. */
  print: boolean;
  json: boolean;
  /** `kli run --dry`: check the runbook and list where it asks a model, without asking. */
  dry?: boolean;
  /** `kli run --seed <hex>`: the master seed to run with (64 hex digits), to draw again what a run drew. */
  seed?: string;
  /** `kli run <file> name=value…`: main's arguments. */
  vars?: Record<string, string>;
  /** `kli prereg <file> --pulse <time>`: the time the seed's pulse is taken from, as given (14:00, 2026-12-06 14:00, 10min). */
  pulse?: string;
  /** `kli run <file> --prereg <file>`: the pre-registration the run follows; its pulse gives the seed. */
  prereg?: string;
  /**
   * `kli run <file> --replay [session]`, `kli run --replay <session>`: follow a run from its trace (the file's last run,
   * or its run in that session), giving its steps back up to the first one that is not its.
   */
  replay?: { session?: string };
  /** `kli mcp <what> …`: what to do with the MCP servers, as the words came (list, get, add, remove, login…). */
  mcp?: string[];
}

export class ArgsError extends Error {
  override name = "ArgsError";
}

/** A session's id, or the start of one, as kli sessions lists them: 20261206-143512-a1b2. */
const SESSION = /^\d{8}-\d/;

/** How many words each subcommand takes after it. */
const SUBCOMMANDS: Partial<Record<Command, number>> = { init: 0, locations: 0, models: 1, check: 1, sessions: 1, stats: 0, stackbuilder: 0, runbookbuilder: 1, golem: 0 };

/** `kli [options] [prompt...]` or `kli init | locations | models [where] | check [where] | sessions [id] | stats | stackbuilder | runbookbuilder [file] | golem`. */
export function parseArgs(argv: string[]): Args {
  // the editor starts the language server with its own flags (--stdio, --clientProcessId=…): all of them are its
  if (argv[0] === "lsp") return { command: "lsp", print: false, json: false };
  if (argv[0] === "dap") return { command: "dap", print: false, json: false };
  // kli mcp add takes the server's own command and flags after its name: all of them are the subcommand's
  if (argv[0] === "mcp") return { command: "mcp", mcp: argv.slice(1), print: false, json: argv.includes("--json") };
  const positional: string[] = [];
  let json = false;
  let print = false;
  let model: string | undefined;
  let stack: string | undefined;
  let days: number | undefined;
  let permissionMode: Args["permissionMode"];
  let dry = false;
  let seed: string | undefined;
  let pulse: string | undefined;
  let prereg: string | undefined;
  let replay: Args["replay"];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (a === "-h" || a === "--help") return { command: "help", print, json };
    if (a === "-v" || a === "--version") return { command: "version", print, json };
    if (a === "--json") json = true;
    else if (a === "--dry") dry = true;
    else if (a === "--seed" || a.startsWith("--seed=")) {
      const value = a === "--seed" ? argv[++i] : a.slice("--seed=".length);
      seed = value === undefined ? undefined : seedOf(value);
      if (!seed) throw new ArgsError(`--seed takes the seed of a run: ${SEED_FORMAT}`);
    }
    else if (a === "--pulse" || a.startsWith("--pulse=")) {
      pulse = a === "--pulse" ? argv[++i] : a.slice("--pulse=".length);
      if (!pulse) throw new ArgsError("--pulse needs a time: --pulse 14:00 (NIST's first pulse from then on gives the seed)");
    } else if (a === "--prereg" || a.startsWith("--prereg=")) {
      prereg = a === "--prereg" ? argv[++i] : a.slice("--prereg=".length);
      if (!prereg) throw new ArgsError("--prereg needs the pre-registration's file: kli run x.runbook --prereg x.prereg.json");
    }
    else if (a === "--replay" || a.startsWith("--replay=")) {
      // the session is optional: a word after --replay is one only when it looks like a session's id (20261206-143512…)
      const value = a === "--replay" ? (SESSION.test(argv[i + 1] ?? "") ? argv[++i] : undefined) : a.slice("--replay=".length);
      replay = value ? { session: value } : {};
    }
    else if (a === "-p" || a === "--print") print = true;
    else if (a === "-m" || a === "--model") {
      model = argv[++i];
      if (!model) throw new ArgsError("--model needs a model (e.g. --model mac/ollama/lfm3)");
    } else if (a.startsWith("--model=")) model = a.slice("--model=".length);
    else if (a === "--stack" || a.startsWith("--stack=")) {
      stack = a === "--stack" ? argv[++i] : a.slice("--stack=".length);
      if (!stack) throw new ArgsError("--stack needs the name of a stack");
    }
    else if (a === "--provider" || a.startsWith("--provider=") || a === "--profile" || a.startsWith("--profile="))
      throw new ArgsError(`${a.split("=")[0]} is gone: choose with --model location/provider/model (kli locations lists them)`);
    else if (a === "--permission-mode" || a.startsWith("--permission-mode=")) {
      const value = a === "--permission-mode" ? argv[++i] : a.slice("--permission-mode=".length);
      if (value !== "default" && value !== "acceptEdits" && value !== "plan") throw new ArgsError("--permission-mode is default, acceptEdits or plan");
      permissionMode = value;
    } else if (a === "--days" || a.startsWith("--days=")) {
      const value = a === "--days" ? argv[++i] : a.slice("--days=".length);
      days = Number(value);
      if (!Number.isInteger(days) || days < 1) throw new ArgsError("--days needs a whole number of days (e.g. --days 7)");
    } else if (a.startsWith("-") && a.length > 1) throw new ArgsError(`unknown option: ${a}`);
    else positional.push(a);
  }
  if (model && stack) throw new ArgsError("--model and --stack: choose one (a stack has its own models)");
  const [first, ...rest] = positional;
  // kli run takes a .runbook or .rb file; "kli run the tests" stays a prompt; kli prereg writes what a run will be
  const isRunbook = (f?: string) => f?.endsWith(".runbook") || f?.endsWith(".rb");
  if ((first === "run" && (isRunbook(rest[0]) || dry || replay)) || first === "prereg") {
    const verb = first;
    if (stack) throw new ArgsError(`--stack does not go with kli ${verb}: the runbook says which models it asks (env.model, env.decide)`);
    // kli run --replay <session> takes the runbook from the run it replays
    const named = !replay || isRunbook(rest[0]);
    const file = named ? rest[0] : undefined;
    const pairs = named ? rest.slice(1) : rest;
    if (replay && verb === "run") {
      if (!file && !replay.session) throw new ArgsError("--replay needs the runbook or the session of the run: kli run x.runbook --replay (its last run), or kli run --replay 20261206-143512-a1b2");
      if (dry || seed || prereg) throw new ArgsError(`${dry ? "--dry" : seed ? "--seed" : "--prereg"} does not go with --replay: a replay runs from the seed of the run it follows`);
    }
    if (!file && !replay) throw new ArgsError(`kli ${verb} needs a runbook: kli ${verb} hello.runbook${verb === "prereg" ? " --pulse 14:00" : ""}`);
    const vars: Record<string, string> = {};
    for (const pair of pairs) {
      const m = /^([\p{L}_][\p{L}\p{N}_]*)=(.*)$/su.exec(pair);
      if (!m) throw new ArgsError(`after the runbook, kli ${verb} takes main's arguments as name=value, not ${pair}`);
      vars[m[1]!] = m[2]!;
    }
    if (verb === "prereg") {
      if (replay) throw new ArgsError("--replay goes with kli run: kli run x.runbook --replay");
      if (!isRunbook(file)) throw new ArgsError(`kli prereg takes a file that ends in .runbook or .rb, not ${file}`);
      if (!pulse) throw new ArgsError("kli prereg needs the time of the pulse the seed will come from: kli prereg x.runbook --pulse 14:00 (NIST's first pulse from then on)");
      if (seed || prereg || dry) throw new ArgsError(`${seed ? "--seed" : prereg ? "--prereg" : "--dry"} does not go with kli prereg: the seed is the pulse's`);
      return { command: "prereg", id: file, vars, model, pulse, print, json };
    }
    if (pulse) throw new ArgsError("--pulse goes with kli prereg; a run takes its pulse from the pre-registration: kli run x.runbook --prereg x.prereg.json");
    if (seed && prereg) throw new ArgsError("--seed and --prereg: the pre-registration's pulse gives the seed; choose one");
    return { command: "run", id: file, vars, dry, model, print, json, ...(permissionMode && { permissionMode }), ...(seed && { seed }), ...(prereg && { prereg }), ...(replay && { replay }) };
  }
  // a runbook's name with something stuck after it is a typo or two command lines joined, not a prompt: in the VS Code
  // terminal, "kli run 'ola.runbook'cd …" went to a model as "run ola.runbookcd …" (03/12/2026)
  if (first === "run" && (rest[0]?.includes(".runbook") || rest[0]?.includes(".rb")))
    throw new ArgsError(`runbook not found: ${rest[0]} (kli run takes a file that ends in .runbook or .rb; to ask a model, quote the request: kli "run …")`);
  if (dry) throw new ArgsError("--dry goes with kli run: kli run --dry hello.runbook");
  if (seed) throw new ArgsError("--seed goes with kli run: kli run hello.runbook --seed 9f2c…");
  if (prereg) throw new ArgsError("--prereg goes with kli run: kli run x.runbook --prereg x.prereg.json");
  if (replay) throw new ArgsError("--replay goes with kli run: kli run x.runbook --replay");
  if (pulse) throw new ArgsError("--pulse goes with kli prereg: kli prereg x.runbook --pulse 14:00");
  const takes = first ? SUBCOMMANDS[first as Command] : undefined;
  // runbookbuilder [file]: the file should end in .runbook or .rb
  if (first === "runbookbuilder" && rest[0] && !isRunbook(rest[0]))
    throw new ArgsError(`kli runbookbuilder opens a .runbook or .rb file, not ${rest[0]}`);
  if (!print && takes !== undefined && rest.length <= takes) return { command: first as Command, id: rest[0], model, days, print, json, ...(stack && { stack }), ...(permissionMode && { permissionMode }) };
  return { command: "prompt", prompt: positional.join(" ") || undefined, model, days, print, json, ...(stack && { stack }), ...(permissionMode && { permissionMode }) };
}

/** Piped input becomes context for the prompt; with no prompt, it is the prompt. */
export function buildPrompt(prompt: string | undefined, input: string): string {
  const context = input.trim();
  if (!context) return prompt?.trim() ?? "";
  if (!prompt?.trim()) return context;
  return `<input>\n${context}\n</input>\n\n${prompt.trim()}`;
}

/** kli --help: what kli does from the shell, the options, and where its files are. */
export const HELP: readonly Block[] = [
  {
    title: "Usage",
    pairs: [
      ['kli "prompt"', "answer and exit"],
      ["kli", "start an interactive session (/help there lists its commands and keys)"],
      ['cat x | kli "prompt"', "piped input becomes context"],
      ["kli init", "find the CLIs and local servers on this machine and write a config with example stacks"],
      ["kli locations", "where inference runs: locations, their providers, credentials"],
      ["kli models [where]", "the models a location or provider offers (kli models mac/ollama)"],
      ["kli check [where]", "send a one-word prompt to each provider's model (or to one)"],
      ["kli sessions [id]", "list recent sessions, or show one session's trace"],
      ["kli stats [--days N]", "charts from the traces: outcomes, latency and tokens by model, answers per day"],
      ["kli stackbuilder", "a page in the browser to draw the stacks as graphs, test them and save them"],
      ["kli runbookbuilder [file]", "a page in the browser to write the runbooks of this folder: the editor, the flow, each question tried (--json: the address as JSON and no browser, for an editor that shows the page; the VS Code extension)"],
      ["kli run <file> [a=b…]", 'run a runbook (a .runbook or .rb file): Kli runs its structure, a model answers each ?("…")'],
      ["kli run --dry <file>", "check a runbook and list where it asks a model, and which one, without asking"],
      ["kli prereg <file> [a=b…] --pulse <time>", "pre-register a run: its files, arguments and models, and NIST's pulse that gives its seed (.runbook or .rb)"],
      ["kli lsp", "the language server of runbooks, for an editor (the VS Code extension starts it)"],
      ["kli dap", "the debugger of runbooks, for an editor (F5 in the VS Code extension starts it): breakpoints, the variables, a question's request and answer with its P, an answer forced, a step back in time"],
      ["kli mcp [list]", "the MCP servers (the config's and this folder's .mcp.json): connect to each and say how it is"],
      ["kli mcp get <name>", "one MCP server: how it is, its instructions and its tools"],
      ["kli mcp add <name> <command…|url>", "add an MCP server to the config (--transport http, --env K=V, --header 'K: V', --allow <tool>, --client-id, --client-secret-env, --scope, --callback-port)"],
      ["kli mcp remove <name>", "take an MCP server out of the config"],
      ["kli mcp login|logout <name>", "sign in to an MCP server that asks for OAuth (the browser opens), or forget the sign-in"],
      ["kli mcp approve <name>", "say yes to a server of this folder's .mcp.json"],
      ["kli golem", "show the mascot and its poses"],
    ],
  },
  {
    title: "Options",
    pairs: [
      ["-m, --model <model>", "use this model this time: location/provider/model (e.g. mac/ollama/lfm3); /model sets the default"],
      ["--stack <name>", 'let this stack answer this time (the config\'s "stack" answers when there is one)'],
      ["-p, --print", "answer and exit, never start a session"],
      ["--permission-mode <m>", "default (ask before writing or running), acceptEdits (file edits without asking), plan (read only)"],
      ["--seed <hex>", "kli run with an earlier run's seed: the same draws, and the same answers where a server takes a seed"],
      ["--prereg <file>", "kli run as pre-registered: the seed from its pulse (waited for), refused if the run differs"],
      ["--replay [session]", "kli run following a run from its trace (the runbook's last, or the one in that session): its answers and what it changed come back, up to the first step that differs; from there on it runs"],
      ["--json", "machine-readable output"],
      ["-h, --help", "show this help"],
      ["-v, --version", "show the version"],
    ],
  },
  {
    title: "Files",
    pairs: [
      ["config", "$KLI_CONFIG, ./kli.json or ~/.kli/config.json (kli init writes one)"],
      ["API keys", "~/.kli/.env ($KLI_ENV)"],
      ["sessions", "~/.kli/sessions/<id>.jsonl"],
    ],
  },
  {
    title: "Environment",
    pairs: [
      ["KLI_ANIMATION=off", "keeps the golem still"],
      ["KLI_THEME=light|dark", "forces the chart palette"],
    ],
    lines: ["Tools: Read, Glob and Grep freely in the folder where kli runs; Write, Edit and Bash ask first (Shift+Tab in a session: accept edits, plan)."],
  },
];

/** The help for a terminal this wide: the titles at the margin, the pairs in two columns under them. */
export function helpText(width: number, color: boolean): string {
  return ["kli", "", ...blockRows(HELP, width, color, 2)].join("\n");
}
