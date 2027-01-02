import { chosenTriage, duration, entropyName, entropyUrl, envFile, exchangeAfter, exchangeOf, heardNote, mergedPast, mergeOf, MODES, pastOf, physicalHealth, plainText, promptArguments, promptUsage, ProviderError, readMentions, readTrace, rescuers, sessionSummaries, shellNote, stackOutputs, Workspace, type Answer, type Core, type ElicitAnswer, type McpPromptCommand, type Mentioned, type Failure, type DiffLine, type Exchange, type Route, type RoutedResponse, type StackConfig, type StackOptions, type StackResult, type StackRunner, type TraceEvent } from "../core/index.ts";
import { checkRunbook, isRunbookFile, listRunbooks, looksLikeRunbook, mainArguments, parseRunbook, readTape, runbookChecks, RunbookError, RunbookRunner, SEED_FORMAT, seedOf, solverFence, type Checked, type RunbookResult, type Tape, type Value } from "../core/index.ts";
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { applyRunbookEvent, dryRun, measuresRows, returned, runbookFooter, runbookProblem, runbookRows, runbookView, seedLine, type RunbookView } from "./runbook-view.ts";
import type { Session } from "../core/session.ts";
import { EditorLink, editorsFor, readLock, selectedLines, type EditorLock } from "../core/editor.ts";
import type { CliJobLike, LaterTurn } from "../core/providers/provider.ts";
import { homedir } from "node:os";
import pkg from "../../package.json" with { type: "json" };
import { collectStats } from "../core/stats.ts";
import { statsReport } from "./charts.ts";
import { Animator, type Activity } from "./animation.ts";
import { drawGolem, GOLEM_WIDTH, type Look } from "./mascot.ts";
import { PORTRAIT_WIDTH, portraitRows } from "./portrait.ts";
import { takeTypedAhead, TOKENS, type Tokens } from "./theme.ts";
import { beside, blockRows, bold, changesSummary, clay, clip, dim, GUTTER, green, measures, red, rescueLine, stackFailure, stackMeasures, wrap, yellow, type Block, type Pair } from "./output.ts";
import { markdown, type Rendered } from "./markdown.ts";
import { editKey, PromptInput, rowText } from "./input.ts";
import { complete, mentionAt, mentionText, menuRows, MENU_ROWS, offered, projectPaths, suggest, type Menu } from "./mention-menu.ts";
import { pickerOverlay, type Overlay } from "./overlay.ts";
import { agentListed, jobView, jobViewKey, jobViewRows, type Followed } from "./job-view.ts";
import { JobsList, type BackgroundRunbook } from "./jobs-list.ts";
import { chosen, type Picker, type PickerOption } from "./picker.ts";
import { folderOverlay, folderPath, folderProblem, sameFolder, shownFolder } from "./folder.ts";
import { applyStackEvent, stackRows, stackView, type StackView } from "./stack-view.ts";
import { openBrowser } from "./model-browser.ts";
import { answered, arriving, formQuestion, pageQuestion, pageWait } from "./elicit-view.ts";
import { askApproval, openMcp, stateWords, type OverlayHost } from "./mcp-view.ts";
import { diffRows, permissionOverlay } from "./permission.ts";
import { runYourself } from "./shell-mode.ts";
import { pastEntries, timeMachineOverlay } from "./timemachine.ts";
import { openInBrowser, startBuilder, type Builder } from "./stackbuilder/server.ts";
import { startRunbookBuilder, type RunbookBuilder } from "./runbookbuilder/server.ts";
import { Live, type LiveTerminal } from "./tracker/live.ts";
import { startTracker, type Tracker, type TrackerOptions } from "./tracker/server.ts";

/**
 * The session on the full terminal, like Claude Code: the conversation goes into the terminal's own scrollback, so
 * scrolling up reaches the start of the session; only the live part at the bottom (what is still changing, the golem
 * with the status, the input and the hints) is redrawn in place. A tiny renderer of our own.
 */

const SPINNER = "◐◓◑◒";
/** The most rows the prompt takes before it scrolls under the caret (Alexandre, 09/12/2026: "8 linhas, é o suficiente"). */
const INPUT_ROWS = 8;
const HINTS = "Enter send · Esc/Ctrl+C stop · ! command · @ file · /model · /stack · /stats · /new · /status · /help · /exit";
/** How many of the last answers the other side hears: the model of a stack's, a stack that starts of everyone's. */
const MISSED = 5;

/** What a stack answered, as the other side of the conversation reads it: its answer, or each one side by side. */
function stackExchange(prompt: string, r: StackResult): Exchange {
  const ok = r.outputs.filter((o) => o.status === "ok" && o.text);
  return ok.length ? exchangeOf(prompt, ok.map((o) => ({ from: o.node, text: o.text }))) : { prompt, answer: "(no answer came)" };
}

/**
 * How wide /jobs's list must be to go beside the portrait; narrower, the list goes alone. At 40, what a CLI agent said
 * came in a column of 36 and its name broke in two (12/12/2026).
 */
const JOBS_BESIDE = 60;

/** Rows drawn for a width, kept: the screen draws an entry again each frame until it settles. */
function drawnOnce(draw: (width: number) => string[]): (width: number) => string[] {
  let last: { width: number; rows: string[] } | undefined;
  return (width) => (last?.width === width ? last.rows : (last = { width, rows: draw(width) }).rows);
}

/** How a message goes besides its text. */
interface More {
  /** What goes on screen as the person's message, when the model gets something else (an MCP prompt). */
  shown?: string;
  /** It is on screen already. */
  onScreen?: boolean;
  /** What it names with @, read. */
  mentions?: Mentioned;
}

/** How long the list of the folder's files serves the menu of @ before it is made again. */
const PATHS_MS = 3000;

/** How long /entropy waits for a source's health: a look, not a seed. */
const ENTROPY_LOOK_MS = 3000;

/** /help: the commands and what each does, the keys, and what the model does here. */
const SESSION_HELP: readonly Block[] = [
  {
    title: "Commands",
    pairs: [
      ["/model [name]", "location → provider → model: choose one, or add, edit and delete them (/model mac/ollama/lfm3 switches)"],
      ["/stack [name]", "a stack answers instead of the model: several models at once, joined or side by side (/stack off: the model again)"],
      ["/stack again", "the last message the triage gave to the model alone runs on the whole stack"],
      ["/triage [name]", "the model that reads each message before the stack that answers: the stack's work, or the model alone (yours, unless you choose another: a small one is faster · /triage default · /triage off)"],
      ["/fallback [name]", "what answers when the model, a stack or a runbook fails (/fallback a b: in order · /fallback effort on: it does the work · off: it explains what failed · /fallback off)"],
      ["/entropy [url]", "where a runbook's pulse() takes a seed: NIST's beacon, this machine's generator, and the rfentropy APIs you point at (/entropy http://gpubox:8787 · /entropy lab http://… · /entropy lab off)"],
      ["/runbook [name]", "the runbooks (runbooks/ here, ~/.kli/runbooks); /runbook <name> [name=value…] runs one, --dry lists where it asks a model"],
      ["/stackbuilder", "a page in the browser to draw the stacks as graphs, test them with a prompt and save them"],
      ["/runbookbuilder", "a page in the browser to write the runbooks: the editor, the flow, each question tried in models side by side"],
      ["/tracker [id]", "a page in the browser to keep beside the terminal: this session live, each turn step by step; what you type here you can type there, / and ! commands too (an id opens an older session, to read)"],
      ["/trackmode [on|off]", "on: the /tracker page opens by itself with each session, from now on (saved in the config); off: only when you ask"],
      ["/folder [path]", "go to another folder: Kli starts again in the one you choose, with a new session, as if you had run it there (/folder ~/dev/site goes at once)"],
      ["/timemachine [id]", "the sessions of every folder: find one by what you wrote in it, and go on with it where it stopped, in its folder (m merges it into this one; → opens it in the browser, to read; an id goes at once)"],
      ["/mcp", "the MCP servers (the config's and this folder's .mcp.json): how each is, its tools; connect again, sign in, approve (kli mcp add adds one)"],
      ["/ide [off]", "link to VS Code (with Kli's extension): edits open there as a diff to accept, the file and the lines selected go with your message, its problems are a tool; in its terminal Kli links by itself"],
      ["/jobs [id]", "the commands, CLI agents and runbooks in the background; /jobs b1 follows one live, with its whole output (/jobs stop b1, /jobs stop all)"],
      ["/stats", "outcomes, latency and tokens of this session (kli stats for all of them)"],
      ["/status", "model, fallback, instructions, user, config and session file"],
      ["/new or /clear", "start a new session: what you allowed in this one is asked again"],
      ["@path", "puts a file in your message, or the list of a folder: @src/a.ts, @src/, @\"my notes.md\", @src/a.ts#L10-20; a menu completes it as you type (outside this folder, it asks first)"],
      ["@server:address", "puts a resource of an MCP server in your message (@docs:docs://kli/install); the menu lists them, and reading one asks first"],
      ["!command", "run a command yourself, in this terminal (a password, sudo, a login work); the model sees it with your next message"],
      ["/help", "this help"],
      ["/exit or /quit", "leave (also exit or quit alone, Ctrl+D, or Ctrl+C on an empty line)"],
    ],
  },
  {
    title: "Keys",
    pairs: [
      ["Enter", "sends · \\ + Enter, Ctrl+J or Option+Enter: a new line (the prompt wraps and grows up to 8 lines)"],
      ["Esc or Ctrl+C", "stops the response (on a prompt, Ctrl+C clears it, and Ctrl+_ brings it back)"],
      ["Ctrl+B", "while a command, a runbook or a CLI agent works: it goes on in the background, and you get the prompt back (/jobs b1 follows it)"],
      ["Shift+Tab", "ask before edits → accept edits → plan mode (read only)"],
      ["↑ ↓", "the prompt's lines, then the prompts you sent"],
      ["Option+← →", "a word back or on (Alt+B and Alt+F, Ctrl+← → too)"],
      ["Ctrl+A Ctrl+E", "the start and the end of the line"],
      ["Ctrl+W", "erases back to the space (Option+Delete: the word · Alt+D: the word after)"],
      ["Ctrl+U Ctrl+K", "erase to the start or the end of the line · Ctrl+Y pastes it back, then Alt+Y the one before"],
      ["Ctrl+_", "undoes the last edit"],
      ["scroll", "the terminal's scroll shows the whole session"],
    ],
  },
  {
    title: "Here",
    lines: [
      "The model reads, searches, writes, edits and runs commands in this folder; writing and running ask first.",
      "AGENTS.md and CLAUDE.md here (and in the folders above, and in ~/.kli) are the project's instructions to the model.",
    ],
  },
];

type Entry =
  /** command: a /command the person typed, shown as they typed it; what it says comes under it (info, error). */
  | { kind: "user" | "assistant" | "meta" | "error" | "command"; text: string }
  /**
   * What Kli says: a text, blocks with pairs in two columns (/help, /status), or rows drawn for the width (a runbook's
   * --dry, its measures), so a long row breaks under its own column. `apart`: it happened on its own (work in the
   * background ended or took a turn), so it never goes on the block of what Kli said before it.
   */
  | { kind: "info"; text: string; blocks?: readonly Block[]; draw?: (width: number) => string[]; apart?: boolean }
  /** A tool the model used: ● Write(soma.py), then ⎿ what happened (the diff of an edit, the end of a command's output). */
  | { kind: "tool"; name: string; label: string; state: "running" | "ok" | "failed"; summary?: string; diff?: DiffLine[]; started: number; output?: string; agent?: boolean }
  /** A command the person ran with !: ! git push, then the end of what it printed. `echoed`: it printed on the terminal itself, only the summary is missing. */
  | { kind: "shell"; command: string; summary: string; output: string; ok: boolean; echoed?: boolean }
  /** Drawn at render time, so it follows the terminal width. */
  | { kind: "chart"; draw: (cols: number) => string[] }
  /** A stack answering: its nodes as they work, then its answers. */
  | { kind: "stack"; view: StackView }
  /** A runbook running (/runbook): the loops it is in and what it did, as kli run prints it. */
  | { kind: "runbook"; view: RunbookView };
type Status =
  | { kind: "ready" }
  | { kind: "waiting"; provider: string; since: number }
  | { kind: "streaming"; provider: string; since: number }
  /** A tool is at work: Bash(npm run build). */
  | { kind: "running"; what: string; since: number }
  /** A tool waits for the person's permission. */
  | { kind: "asking"; what: string }
  | { kind: "error"; message: string };

/** How many lines of a command's output stay on screen under it. */
const TAIL_LINES = 5;
/** How many lines of a command run with ! stay on screen. */
const SHELL_LINES = 12;
/** What is kept of a command's output for the screen (the model gets it all). */
const KEPT_OUTPUT = 20_000;
/** The most rows of what Kli says (and of a ! command) the /tracker page gets. */
const PAGE_ROWS = 400;

/** The permission mode under the input, as Claude Code shows it. */
const MODE_LINE: Record<string, string> = { acceptEdits: "⏵⏵ accept edits on", plan: "⏸ plan mode on" };

/** What the terminal puts around a pasted text (bracketed paste). */
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/** Splits raw terminal input into keys: escape sequences, control characters, pasted blocks and runs of text. */
export function* keys(data: string): Generator<string> {
  let i = 0;
  while (i < data.length) {
    if (data.startsWith(PASTE_START, i)) {
      const end = data.indexOf(PASTE_END, i);
      yield "paste:" + data.slice(i + 6, end < 0 ? data.length : end);
      i = end < 0 ? data.length : end + 6;
    } else if (data[i] === "\x1b") {
      // with Option as Meta, an ESC comes before the key: ESC Delete, ESC Enter and ESC ← are one key, not an Esc
      const seq = /^\x1b(?:\x1b?\[[0-9;?]*[A-Za-z~]|\x1b?O[A-Za-z]|[\x20-\x7e\r\n\x7f])?/.exec(data.slice(i))![0];
      yield seq;
      i += seq.length;
    } else if (data.charCodeAt(i) < 32 || data.charCodeAt(i) === 127) {
      yield data[i]!;
      i++;
    } else {
      let j = i;
      while (j < data.length && data.charCodeAt(j) >= 32 && data.charCodeAt(j) !== 127 && data[j] !== "\x1b") j++;
      yield "text:" + data.slice(i, j);
      i = j;
    }
  }
}

/**
 * The keys of what the terminal sends, which comes in blocks (about 1 KB each on macOS): a paste longer than one is
 * held until its end comes, and a sequence cut between two blocks is joined. Read block by block, the rest of a paste
 * would be typed text, and each of its line breaks an Enter.
 */
export class KeyReader {
  /** The blocks of a paste whose end has not come yet. */
  private paste: string[] | undefined;
  /** The start of a sequence whose end has not come yet, or the last characters of a paste's blocks. */
  private rest = "";

  read(data: string): string[] {
    if (this.paste) {
      // the end was lost (a connection that dropped): Ctrl+C alone gives the keyboard back, with what came
      if (data === "\x03") return this.close();
      // the end itself may be cut between blocks: what could be its start waits for the next one
      const joined = this.rest + data;
      const end = joined.indexOf(PASTE_END);
      if (end < 0) {
        const keep = Math.min(joined.length, PASTE_END.length - 1);
        this.paste.push(joined.slice(0, joined.length - keep));
        this.rest = joined.slice(joined.length - keep);
        return [];
      }
      this.rest = joined.slice(0, end);
      return [...this.close(), ...this.read(joined.slice(end + PASTE_END.length))];
    }
    data = this.rest + data;
    this.rest = "";
    const start = data.lastIndexOf(PASTE_START);
    if (start >= 0 && data.indexOf(PASTE_END, start) < 0) {
      this.paste = [];
      return [...keys(data.slice(0, start)), ...this.read(data.slice(start + PASTE_START.length))];
    }
    // ESC alone is the Esc key and ESC [ is Alt+[: only with a digit after them is it surely a sequence cut
    const cut = /\x1b\[[0-9;?]+$/.exec(data);
    if (cut) {
      this.rest = cut[0];
      data = data.slice(0, cut.index);
    }
    return [...keys(data)];
  }

  private close(): string[] {
    const text = this.paste!.join("") + this.rest;
    this.paste = undefined;
    this.rest = "";
    return ["paste:" + text];
  }
}

/** A session that ended for another to start: in another folder (/folder), or one from before that goes on (/timemachine). */
export interface Moved {
  folder: string;
  /** The session that goes on, and the folder its trace is in. */
  resume?: { dir: string; id: string };
  /** Its /tracker page was open: the next session opens its own. */
  tracker: boolean;
}

/** One session, until the person leaves (the exit code) or goes to another folder. `page`: the /tracker page opens with it. `resume`: it goes on from one of before. */
export async function fullscreen(core: Core, model?: string, tokens: Tokens = TOKENS.dark, page = false, resume?: Moved["resume"]): Promise<number | Moved> {
  const out = process.stdout;
  const input = process.stdin;
  const editor = new PromptInput();
  // the folder where kli runs is where the tools work; they ask here, in the terminal
  const workspace = new Workspace(process.cwd());
  // one trace per session, whoever answers in it: the model or a stack
  let trace = resume ? core.resumeTrace(resume.dir, resume.id, "tui") : core.trace("tui");
  /** What a session that goes on had; none after /new. */
  let past = resume && pastOf(readTrace(resume.dir, resume.id));
  // the MCP servers start with the session; the first message waits for them
  workspace.mcp = core.mcp(workspace.root, pkg.version, trace);
  let session: Session = core.session("tui", workspace, trace);
  if (model) session.use(model);
  if (past) session.restore(past);
  // the stack chosen with /stack answers instead of the model (a model named with -m wins this time)
  let stackName = model ? undefined : core.config.stack;
  let runner: StackRunner | undefined;
  // the /stackbuilder page, up from the first /stackbuilder until the session ends
  let builder: Builder | undefined;
  // the /runbookbuilder page, the same way
  let runbookBuilder: RunbookBuilder | undefined;
  // the /tracker page, the same way, and what it hears of the screen
  let tracker: Tracker | undefined;
  const feed = new Live();
  feed.onCols = () => {
    pageDrawn = new WeakMap();
    schedule();
  };
  let entries: Entry[] = past ? pastEntries(past.turns, resume!.id) : [];
  let status: Status = { kind: "ready" };
  let last: RoutedResponse | undefined;
  let lastStack: StackResult | undefined;
  /** The last message and the answer it got, from the model or a stack: the triage reads it with the next message. */
  let lastExchange: Exchange | undefined = past?.exchanges.at(-1) ?? past?.merged.at(-1);
  /** What the sessions merged into this one had, for a stack's nodes. */
  let merged = past?.merged ?? [];
  /** The last turns answered here, by the model or a stack: a stack chosen along the way starts from them. */
  let told = past?.exchanges.slice(-MISSED) ?? [];
  /** What a stack answered that the model's conversation has not heard yet: it hears it with its next message. */
  let missed: string[] = [];
  /** The message the triage sent to one model, until the next one: /stack again runs it on the whole stack. */
  let triaged: { text: string; mentions?: Mentioned } | undefined;
  let totals = { prompts: past?.exchanges.length ?? 0, tokens: past?.tokens ?? 0 };
  for (const e of past?.exchanges ?? []) editor.remember(e.prompt);
  let controller: AbortController | undefined;
  /** A prompt is being answered (the person's, or a wake-up): nothing else starts until it ends. */
  let turns = 0;
  /** What CLIs that stayed after their answer said later, waiting for the screen to be free. */
  let laters: { job: CliJobLike; turn: LaterTurn }[] = [];
  /** What the fallback takes when the screen is free: a runbook that stopped in the background. */
  const rescues: (() => Promise<void>)[] = [];
  // what already went to the terminal's scrollback: the entries before `committed`, and the first `partial` rows of
  // the next one (an answer still coming); `liveRow` is the row of the live part the cursor is on
  let committed = 0;
  let partial = 0;
  let liveRow = 0;
  /** The answer being written now: it settles when a tool starts or the turn ends. */
  let writing: Entry | undefined;
  /** The menu under the prompt while an @ is being typed, and the @ it was closed on (Esc), by its place. */
  let menu: Menu | undefined;
  let menuClosed: number | undefined;
  /** The folder's files for that menu, listed again when it opens (the list before stays until the new one comes). */
  let paths: { list?: string[]; at: number; going: boolean } = { at: 0, going: false };
  /** Pickers and forms over the input line; the last one gets the keys. */
  let overlays: Overlay[] = [];
  /** The one on screen, as it was drawn: the /tracker page shows the same rows. */
  let menuShown: LiveTerminal["menu"];
  /** The permissions among them: the page has its own card for those. */
  const permissions = new WeakSet<Overlay>();
  // KLI_ANIMATION=off keeps the golem still (less motion on screen, or a slow terminal over SSH)
  const animator = new Animator(undefined, process.env.KLI_ANIMATION !== "off");
  let animation: ReturnType<typeof setTimeout> | undefined;
  let pending = false;
  let ticker: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  /** The tool waiting for the person's permission (its clock starts after the answer). */
  let asked: Entry | undefined;
  /** The tool at work, if any. */
  let working: (Entry & { kind: "tool" }) | undefined;
  /** The terminal is lent to a command run with !: nothing is drawn. */
  let suspended = false;
  /** That command, and what stops it from the /tracker page (here, Ctrl+C is its own). */
  let lent: { command: string; stop: AbortController } | undefined;
  /** The runbook running on screen: Ctrl+B sends it to the background. */
  let foreground: { name: string; toBackground: () => void } | undefined;
  /** A CLI agent at work on an answer: Ctrl+B sends it to the background, and the rest of its turn comes later. */
  let cliAtWork: (() => boolean) | undefined;
  /** The runbooks sent to the background (r1, r2…), the ones that ended too. */
  const runbooks = new Map<string, BackgroundRunbook>();
  let nextRunbook = 1;
  /** The job /jobs b1 follows, in the place of the prompt, until Esc (a runbook that ends closes it). */
  let following: { id: string; close: () => void; refresh: ReturnType<typeof setInterval> } | undefined;
  let finish: (end: number | Moved) => void = () => {};
  const done = new Promise<number | Moved>((resolve) => (finish = resolve));
  /** The editor Kli is linked to (VS Code with Kli's extension): in its terminal, by itself; elsewhere, with /ide. */
  let link: EditorLink | undefined;

  const size = () => ({ rows: Math.max(out.rows || 24, 10), cols: Math.max(out.columns || 80, 40) });
  // read again each time: the editor can change the config
  const current = (): string | undefined => {
    try {
      return session.model ?? core.defaultModel();
    } catch {
      return undefined; // no model in the config yet
    }
  };
  const chain = () => (core.fallback?.models ?? []).filter((f) => f !== current());
  const describe = (ref: string) => {
    try {
      const t = core.router.target(ref);
      return `${t.label} · ${t.model || "default model"}`;
    } catch {
      return ref;
    }
  };
  const stackLine = (name: string) => {
    const stack = core.config.stacks?.[name];
    if (!stack) return yellow(`stack ${name} is gone from the config · /stack`, true);
    const n = Object.keys(stack.nodes).length;
    const outs = stackOutputs(stack).length;
    return `stack ${name}` + dim(` · ${n} node${n === 1 ? "" : "s"} · ${outs > 1 ? `${outs} answers side by side` : "1 answer"}`, true);
  };
  const providerLine = () => {
    if (stackName) return stackLine(stackName);
    const now = current();
    if (!now) return yellow("no model yet · /model chooses one", true);
    const rest = chain().map(describe);
    return describe(now) + (rest.length ? dim(` · fallback ${rest.join(" → ")}${core.fallback?.covers ? "" : " (explains)"}`, true) : "");
  };
  const activity = (): Activity => (status.kind === "ready" || status.kind === "asking" ? "idle" : status.kind === "running" ? "waiting" : status.kind);

  function statusLine(): string {
    const secs = (since: number) => `${((Date.now() - since) / 1000).toFixed(1)}s`;
    const spin = SPINNER[Math.floor(Date.now() / 120) % SPINNER.length]!;
    switch (status.kind) {
      case "ready":
        return green("●", true) + " ready";
      case "waiting":
        return yellow(`${spin} waiting for ${status.provider}… ${secs(status.since)}`, true);
      case "streaming":
        return clay(`▸ ${status.provider} answering… ${secs(status.since)}`, true);
      case "running":
        return yellow(`${spin} ${status.what} · ${secs(status.since)}`, true);
      case "asking":
        return yellow(`? waiting for you: ${status.what}`, true);
      case "error":
        return red(`✕ ${status.message}`, true);
    }
  }

  /** The golem and the status beside it, at the bottom. */
  function panel(cols: number, look: Look): string[] {
    const right = [
      bold(`Kli ${pkg.version}`, true) + dim(" · ", true) + providerLine(),
      statusLine(),
      dim(lastStack ? `last ${stackMeasures(lastStack)}` : last ? `last ${measures(last)}` : "no answers yet", true),
      dim(`session ${session.id} · ${totals.prompts} prompt${totals.prompts === 1 ? "" : "s"} · ${totals.tokens} tokens`, true),
    ];
    const pad = " ".repeat(GOLEM_WIDTH + 3);
    return drawGolem(look, true).map((g, i) => clip(` ${g}${pad.slice(Bun.stringWidth(g) + 1)}${right[i] ?? ""}`, cols));
  }

  /**
   * One entry's rows; a user's prompt and a ! command get a blank row before them. `room`: the rows the screen has
   * for the live part (a running stack keeps its tree in sight within it). `printed`: the most lines of a ! command.
   */
  function entryRows(e: Entry, i: number, cols: number, room?: number, printed = SHELL_LINES): string[] {
    const w = cols - 2;
    const lines: string[] = [];
    if (e.kind === "chart") return ["", ...e.draw(w), ""];
    if (e.kind === "stack") return stackRows(e.view, cols, Date.now(), true, room);
    if (e.kind === "runbook") return ["", ...runbookRows(e.view, cols, Date.now(), true, room === undefined ? undefined : room - 1)];
    // each thing starts apart from the one before, as in Claude Code; what Kli says hangs from it (below)
    if (e.kind !== "info" && e.kind !== "error" && e.kind !== "meta" && i > 0) lines.push("");
    if (e.kind === "shell") {
      lines.push(clip(` ${yellow("!", true)} ${bold(e.command, true)}`, cols));
      for (const l of e.output.replace(/\t/g, "    ").split("\n").filter(Boolean).slice(-printed)) lines.push(clip(`   ${dim(`│ ${l}`, true)}`, cols));
      lines.push(clip(`   ${(e.ok ? dim : red)(`⎿ ${e.summary}`, true)}`, cols));
      return lines;
    }
    if (e.kind === "tool") {
      const dot = e.state === "running" ? yellow("●", true) : e.state === "ok" ? green("●", true) : red("●", true);
      lines.push(clip(` ${dot} ${bold(e.label, true)}`, cols));
      // a command shows the end of what it prints, while it runs and after
      // a tab would jump over what an earlier frame left on the row
      const tail = e.output ? plainText(e.output).replace(/\t/g, "    ").trimEnd().split("\n").slice(-TAIL_LINES) : [];
      for (const l of tail) lines.push(clip(`   ${dim(`│ ${l}`, true)}`, cols));
      const running =
        e.state === "running" && !e.summary && e !== asked
          ? e.agent
            ? `running ${duration(Date.now() - e.started)}${cliAtWork ? " · ctrl+b runs it in the background" : ""}`
            : e.name === "Bash"
              ? `running ${duration(Date.now() - e.started)} · ctrl+b runs it in the background`
              : undefined
          : undefined;
      const summary = e.summary ?? running;
      // why it failed is at the end of the line: it wraps, never cut at the edge
      if (summary && e.state === "failed") lines.push(...wrap(summary, w - 4).map((l, j) => `   ${dim(`${j ? " " : "⎿"} ${l}`, true)}`));
      else if (summary) lines.push(clip(`   ${dim(`⎿ ${summary}`, true)}`, cols));
      if (e.state === "ok" && e.diff?.length) lines.push(...diffRows(e.diff, cols, 12).map((l) => "  " + l));
      return lines;
    }
    // as in Claude Code, an answer starts at a dot, and what it says is in the terminal's own color
    if (e.kind === "assistant") {
      const rows = answerRows(e.text, w - 2).rows;
      const first = rows.findIndex((r) => r.trim());
      if (first < 0) return []; // nothing to show yet: no dot on an empty row
      // blank lines a model starts with are not shown
      return [...lines, ...rows.slice(first).map((l, j) => (j === 0 ? ` ${bold("●", true)} ` : "   ") + l)];
    }
    // the measures under an answer close it, in line with its text
    if (e.kind === "meta") return wrap(e.text, w - 2).map((l) => "   " + dim(l, true));
    if (e.kind === "info" || e.kind === "error") {
      // what Kli says hangs from what came before it (a /command, an answer), as in Claude Code, but in the terminal's
      // own color: a block of dim text was hard to read (08/12/2026). A second one in a row goes on the same block.
      const before = entries[i - 1]?.kind;
      const after = before === "info" || before === "error";
      const apart = e.kind === "info" && e.apart;
      if (after && apart) lines.push("");
      const more = after && !apart;
      const said =
        e.kind === "info" && e.draw ? e.draw(w - 4)
        : e.kind === "info" && e.blocks ? blockRows(e.blocks, w - 4, true)
        : wrap(e.text, w - 4).map((l) => (e.kind === "error" ? red(l, true) : l));
      for (const [j, l] of said.entries()) lines.push((j === 0 && !more ? `   ${dim("⎿", true)} ` : "     ") + l);
      return lines;
    }
    for (const [j, l] of wrap(e.text, w - 2).entries()) lines.push(" " + clay(j === 0 ? "› " : "  ", true) + bold(l, true));
    return lines;
  }

  /** An entry that will not change again can go to the scrollback. */
  function settled(e: Entry): boolean {
    if (e.kind === "tool") return e.state !== "running";
    if (e.kind === "stack") return !!e.view.result || !!e.view.interrupted;
    if (e.kind === "runbook") return !!e.view.result || !!e.view.background;
    if (e.kind === "assistant") return e !== writing;
    return true;
  }

  /**
   * An answer's markdown drawn for the screen. The answer still coming is drawn twice a frame (what settles, then the
   * live part), so the last drawing is kept.
   */
  let drawn: { text: string; w: number; r: Rendered } | undefined;
  function answerRows(text: string, w: number): Rendered {
    if (drawn?.text !== text || drawn.w !== w) drawn = { text, w, r: markdown(text, w, true) };
    return drawn.r;
  }

  /**
   * How many rows of an answer still coming will not change: the ones its markdown says are done (not the line being
   * written, not a table that may still grow), and never the last row with text or the blanks after it.
   */
  function stable(text: string, rows: string[], cols: number): number {
    let last = rows.length - 1;
    while (last >= 0 && !rows[last]!.trim()) last--;
    const drawnRows = answerRows(text, cols - 4);
    // the blank row before the answer is not part of its markdown
    const before = rows.length ? rows.length - drawnRows.rows.length : 0;
    return Math.max(0, Math.min(Math.max(0, last), before + drawnRows.settled));
  }

  /** The prompt's text width: after " › ", with the last column free for the caret. */
  const inputWidth = (cols: number) => Math.max(1, cols - 4);

  /**
   * The prompt, whole: it wraps at the width and grows down, as in Claude Code, up to `room` rows (INPUT_ROWS, or
   * fewer on a short screen); a taller one shows the rows around the caret, with ↑ or ↓ where more is hidden.
   */
  function inputRows(cols: number, room: number): { rows: string[]; cursor: [number, number] } {
    const width = inputWidth(cols);
    const { rows, total, top, caret } = editor.view(width, room);
    const busy = status.kind === "waiting" || status.kind === "streaming" || status.kind === "asking" || status.kind === "running";
    const promptMark = busy ? dim("› ", true) : editor.chars[0] === "!" ? yellow("› ", true) : clay("› ", true);
    const end = Math.min(total, top + room);
    const shown: string[] = [];
    for (let r = top; r < end; r++) {
      const row = rows[r];
      const gutter = r === top && top > 0 ? dim("↑ ", true) : r === end - 1 && end < total ? dim("↓ ", true) : r === 0 ? promptMark : "  ";
      shown.push(" " + gutter + (row ? rowText(editor.chars, row, width) : ""));
    }
    if (!editor.chars.length && !busy) shown[0] += dim("ask anything · /help", true);
    return { rows: shown, cursor: [caret[0] - top, 4 + caret[1]] };
  }

  /** What Kli said to the last command, drawn once for the page's width: these entries do not change after they come. */
  let pageDrawn = new WeakMap<Entry, string[]>();
  const commandIds = new WeakMap<Entry, number>();
  let commands = 0;
  function forPage(): LiveTerminal {
    const menu = menuShown && { menu: menuShown };
    // a prompt after the command takes its answer off the page, as it goes up the terminal
    const at = entries.findLastIndex((e) => e.kind === "command" || e.kind === "shell" || e.kind === "user");
    const first = entries[at];
    if (!first || first.kind === "user") return { ...menu };
    const rows: string[] = [];
    let said = first.kind === "shell";
    for (let i = at; i < entries.length; i++) {
      const e = entries[i]!;
      if (e.kind !== "command" && e.kind !== "shell" && e.kind !== "info" && e.kind !== "error" && e.kind !== "chart") continue;
      if (i > at) said = true;
      if (!pageDrawn.has(e)) pageDrawn.set(e, entryRows(e, i, feed.cols, undefined, PAGE_ROWS));
      rows.push(...pageDrawn.get(e)!);
    }
    // the command alone says nothing: its turn or its menu is on the page
    if (!said) return { ...menu };
    if (!commandIds.has(first)) commandIds.set(first, ++commands);
    while (rows.length && !rows[0]!.trim()) rows.shift();
    const cut = rows.length - PAGE_ROWS;
    return { ...menu, said: { id: commandIds.get(first)!, rows: cut > 0 ? [dim(`   … ${cut} more rows in the terminal`, true), ...rows.slice(cut)] : rows } };
  }

  /** What settled since the last frame: its rows go to the scrollback, once. */
  function settle(cols: number): string[] {
    const rows: string[] = [];
    while (committed < entries.length) {
      const e = entries[committed]!;
      // a ! command already printed on the terminal: only its summary is missing
      const all = e.kind === "shell" && e.echoed ? [clip(`   ${(e.ok ? dim : red)(`⎿ ${e.summary}`, true)}`, cols)] : entryRows(e, committed, cols);
      if (settled(e)) {
        rows.push(...all.slice(partial));
        if (e.kind === "shell") e.echoed = false;
        committed++;
        partial = 0;
        continue;
      }
      // an answer still coming: its lines that will not change go now, so a long one is never cut
      if (e.kind === "assistant") {
        const keep = stable(e.text, all, cols);
        if (keep > partial) rows.push(...all.slice(partial, keep));
        partial = Math.max(partial, keep);
      }
      break;
    }
    return rows;
  }

  /** The live part: what is still changing, then the golem with the status, the input and the hints (or a picker). */
  function frame(cols: number, rows: number): { rows: string[]; cursor?: [number, number]; next: number } {
    animator.sync(activity());
    const { look, next } = animator.look();
    const withGolem = rows >= 20;
    const top = withGolem ? panel(cols, look) : [clip(` ${bold("Kli", true)} · ${providerLine()} · ${statusLine()}`, cols)];
    // the two rules, the status and the hints stay, and one row is left for the terminal
    const prompt = inputRows(cols, Math.max(1, Math.min(INPUT_ROWS, rows - top.length - 4)));
    const rule = dim("─".repeat(cols), true);
    // an open picker or form takes the place of the input line and the hints (cut from the top when too tall)
    const overlay = overlays.at(-1);
    menuShown = undefined;
    const mode = MODE_LINE[workspace.mode];
    const behind = [...workspace.jobs.values(), ...workspace.agents.values(), ...[...runbooks.values()].map((r) => ({ running: !r.result }))].filter((j) => j.running).length;
    const jobsNote = behind ? clay(`${behind} in the background`, true) + dim(" (/jobs) · ", true) : "";
    const linked = editorNote();
    const hints = editor.chars[0] === "!" ? yellow("! runs it yourself in this terminal (passwords, sudo and logins work) · the model sees it with your next message", true) : dim(HINTS, true);
    const under = menu && !overlay ? menuRows(menu, cols, Math.max(1, Math.min(MENU_ROWS + 1, rows - top.length - prompt.rows.length - 3))) : undefined;
    let bottom = [...prompt.rows, ...(under ?? [clip(" " + (mode ? yellow(mode, true) + dim(" (shift+tab to cycle) · ", true) : "") + jobsNote + (linked ? linked + dim(" · ", true) : "") + hints, cols - 1)])];
    let bottomCursor: [number, number] | undefined = prompt.cursor;
    if (overlay) {
      const room = rows - top.length - 4;
      const drawn = overlay.rows(cols, room);
      if (!permissions.has(overlay)) menuShown = { rows: drawn.rows, ...(drawn.cursor && { cursor: drawn.cursor }) };
      const cut = Math.max(0, drawn.rows.length - room);
      bottom = drawn.rows.slice(cut).map((r, i, all) => (i === all.length - 1 ? clip(r, cols - 1) : r));
      bottomCursor = drawn.cursor && drawn.cursor[0] >= cut ? [drawn.cursor[0] - cut, drawn.cursor[1] + 1] : undefined;
    }
    // what is still changing, under what already went to the scrollback; its top is cut if it does not fit
    const chrome = [rule, ...top, rule, ...bottom];
    const room = Math.max(0, rows - chrome.length - 1);
    const live = entries.slice(committed).flatMap((e, k) => {
      const r = entryRows(e, committed + k, cols, room);
      return k === 0 ? r.slice(partial) : r;
    });
    const shown = live.length > room ? live.slice(live.length - room) : live;
    const all = [...shown, ...chrome];
    const cursor: [number, number] | undefined = bottomCursor && [shown.length + 2 + top.length + bottomCursor[0], bottomCursor[1]];
    return { rows: all, cursor, next: withGolem ? next : Infinity };
  }

  function render(): void {
    pending = false;
    feed.screen(turns > 0 || !!controller, status.kind === "asking" ? status.what : undefined);
    if (suspended && lent) feed.shows({ lent: lent.command });
    // a frame asked for just before leaving would draw over the shell and arm the golem's timer again
    if (closed || suspended) return;
    const { rows, cols } = size();
    const done = settle(cols);
    const { rows: live, cursor, next } = frame(cols, rows);
    if (tracker) feed.shows(forPage());
    // back to the top of the live part, clear it, add what settled to the scrollback, then the live part again
    let buf = "\x1b[?2026h\x1b[?25l\r" + (liveRow > 0 ? `\x1b[${liveRow}A` : "") + "\x1b[J";
    for (const row of done) buf += row + "\x1b[0m\r\n";
    buf += live.map((row) => row + "\x1b[0m").join("\r\n");
    const at = cursor ?? [live.length - 1, 1];
    const up = live.length - 1 - at[0];
    if (up > 0) buf += `\x1b[${up}A`;
    buf += `\x1b[${at[1]}G`;
    liveRow = at[0];
    if (cursor) buf += "\x1b[?25h";
    buf += "\x1b[?2026l";
    out.write(buf);
    // the golem's next frame
    clearTimeout(animation);
    animation = Number.isFinite(next) ? setTimeout(schedule, next) : undefined;
  }

  function schedule(): void {
    if (!pending) {
      pending = true;
      setTimeout(render, 16);
    }
  }

  /** Clears the terminal and its scrollback and prints the session again (a new width, Ctrl+L, /new). */
  function reprint(): void {
    out.write("\x1b[2J\x1b[3J\x1b[H");
    committed = 0;
    partial = 0;
    liveRow = 0;
    schedule();
  }

  /** Takes the live part off the screen (before the terminal goes to a command, or Kli leaves). */
  function eraseLive(): void {
    out.write("\r" + (liveRow > 0 ? `\x1b[${liveRow}A` : "") + "\x1b[J\x1b[?25h");
    liveRow = 0;
  }

  /** The person's message: what it names with @ is read first, and goes with it to the model or to the stack. */
  async function send(text: string): Promise<void> {
    return turn(async () => {
      entries.push({ kind: "user", text });
      const read = await mentioned(text);
      if (read === false) return;
      const more: More = { onScreen: true, ...(read && { mentions: read }) };
      await (stackName ? sendStack(stackName, text, false, more) : sendModel(text, undefined, undefined, more));
    });
  }

  /**
   * Reads what the message names with @, and says what each gave under it. False when the message does not go (one was
   * refused, or could not be read, or Esc): it comes back to the prompt, to be changed and sent again.
   */
  async function mentioned(text: string): Promise<Mentioned | undefined | false> {
    const stop = (controller = new AbortController());
    status = { kind: "running", what: "reading what you mentioned", since: Date.now() };
    ticker = setInterval(schedule, 100);
    let read: Mentioned | undefined;
    let why: string | undefined;
    try {
      read = await readMentions(text, workspace, stop.signal, (m) => {
        status = { kind: "running", what: `reading ${m.text}`, since: Date.now() };
        schedule();
      });
      why = read?.problem;
    } catch (e) {
      why = stop.signal.aborted ? "interrupted" : (e as Error).message;
    } finally {
      controller = undefined;
      clearInterval(ticker);
      status = { kind: "ready" };
      schedule();
    }
    if (why === undefined) {
      if (read) entries.push({ kind: "info", text: read.items.map((i) => `${i.what} · ${i.summary}`).join("\n") });
      return read;
    }
    entries.push({ kind: stop.signal.aborted ? "info" : "error", text: `${why} · not sent: your message is back in the prompt` });
    // what was typed meanwhile stays: the message is then one ↑ away
    if (!editor.chars.length) editor.set(text);
    return false;
  }

  /**
   * A prompt of an MCP server (/mcp__docs__review file.ts): the server gives its messages, with the arguments filled
   * in, and they go to the model (or the stack) as the person's message; the screen shows the command as typed.
   */
  function askPrompt(p: McpPromptCommand, line: string): void {
    const failed = (text: string) => {
      entries.push({ kind: "command", text: line });
      entries.push({ kind: "error", text });
    };
    let args: Record<string, string>;
    try {
      args = promptArguments(p, line.replace(/^\S+/, ""));
    } catch (e) {
      return failed((e as Error).message);
    }
    void turn(async () => {
      const stop = (controller = new AbortController());
      status = { kind: "running", what: `${p.server} - ${p.prompt.name} (MCP prompt)`, since: Date.now() };
      ticker = setInterval(schedule, 100);
      let text: string | undefined;
      try {
        text = await workspace.mcp!.getPrompt(p, args, stop.signal);
      } catch (e) {
        if (stop.signal.aborted) {
          entries.push({ kind: "command", text: line });
          entries.push({ kind: "info", text: "interrupted" });
        } else failed((e as Error).message);
      } finally {
        controller = undefined;
        clearInterval(ticker);
        status = { kind: "ready" };
        schedule();
      }
      // what the server wrote is not looked at for an @: only what the person types is
      if (text) await (stackName ? sendStack(stackName, text, false, { shown: line }) : sendModel(text, undefined, undefined, { shown: line }));
    });
  }

  /** A turn of the conversation: no wake-up starts while it runs, and what waited for it comes when it ends. */
  async function turn(answer: () => Promise<void>): Promise<void> {
    if (!turns++) feed.begin();
    try {
      await answer();
    } finally {
      turns--;
      maybeWake();
    }
  }

  /**
   * When the screen is free: what a CLI said later goes on it, and a background command that ended wakes the model,
   * which says what came of it (as Claude Code does). Never during a turn, a command of the person's or a picker.
   */
  function maybeWake(): void {
    schedule();
    if (closed || suspended || turns || controller || overlays.length) return;
    for (const later of laters.splice(0)) showLater(later.job, later.turn);
    const rescue = rescues.shift();
    if (rescue) return void turn(rescue);
    if (workspace.untold) void turn(() => sendModel(""));
    schedule();
  }

  /**
   * A CLI stayed after its answer (a command it left running, a schedule of its own): it goes on in the background,
   * with what was asked, which tells it apart from the others in /jobs (they all have the CLI's name).
   */
  function adoptLater(job: CliJobLike, handed: CliJobLike[], asked: string): void {
    workspace.adoptAgent(job);
    const line = asked.replace(/\s+/g, " ").trim();
    if (line) job.asked = line;
    handed.push(job);
    job.onTurn = (t) => {
      laters.push({ job, turn: t });
      maybeWake();
    };
    job.onEnd = (j) => {
      if (closed) return;
      // said nothing later and left well by itself: it was only finishing (its hooks, its own cleanup)
      if (!j.output() && j.status().startsWith("exited with code 0 ")) return schedule();
      entries.push({ kind: "info", text: `${j.id} ${j.status()} · ${j.provider}`, apart: true });
      schedule();
    };
  }

  /** A turn a CLI took on its own: its tools and what it said, as an answer, and the model hears it next time. */
  function showLater(job: CliJobLike, t: LaterTurn): void {
    entries.push({ kind: "info", text: `${job.provider} went on in the background (${job.id})`, apart: true });
    for (const tool of t.tools)
      entries.push({ kind: "tool", name: tool.name, label: tool.label, state: tool.ok === false ? "failed" : "ok", summary: tool.summary, started: Date.now(), agent: true });
    if (t.text) entries.push({ kind: "assistant", text: t.text });
    if (t.error) entries.push({ kind: "error", text: `${job.provider}: ${t.error}` });
    session.later(job.provider, t);
  }

  /**
   * The model answers. `triaged`: the triage of a stack sent the message here (it is on screen already), and the
   * stack's nodes hear the answer, so the conversation stays one.
   */
  async function sendModel(text: string, triagedBy?: StackRunner, cover?: { session: Session; rest: string[] }, more: More = {}): Promise<void> {
    if (!triagedBy && text && !more.onScreen) entries.push({ kind: "user", text: more.shown ?? text });
    // the fallback answers what a stack could not: its own session, and the model hears the exchange after
    const answering = cover?.session ?? session;
    let failure: Failure | undefined;
    let failed: string | undefined;
    // a CLI that stays after its answer: said after the answer's measures
    const handed: CliJobLike[] = [];
    // what the stack answered while the model was not asked
    for (const note of missed.splice(0)) session.note(note);
    // the answer is written in pieces: text, a tool, more text...; each piece of text gets its own entry
    let answer: (Entry & { kind: "assistant" }) | undefined;
    const where = () => entries.length;
    let firstText = where();
    controller = new AbortController();
    status = { kind: "waiting", provider: cover?.session.model ?? current() ?? "the model", since: Date.now() };
    ticker = setInterval(schedule, 100);
    const onEvent = (e: TraceEvent) => {
      if (e.type === "request") status = { kind: "waiting", provider: e.provider, since: Date.now() };
      if (e.type === "fallback") animator.fallback();
      // before the answer, but never before what already went to the scrollback
      if (e.type === "fallback") entries.splice(Math.max(committed, answer ? entries.indexOf(answer) : firstText), 0, { kind: "info", text: `${e.from} failed (${e.reason}); asking ${e.to}` });
      schedule();
    };
    const tools = new Map<string, Entry & { kind: "tool" }>();
    try {
      const r = await answering.send(text, {
        signal: controller.signal,
        ...(more.mentions && { mentions: more.mentions }),
        ...(cover && { fallback: cover.rest, rescue: "cover" as const }),
        onEvent,
        onLater: (job) => adoptLater(job, handed, text),
        onForeground: (hand) => {
          cliAtWork = hand;
          schedule();
        },
        onDelta: (t) => {
          feed.text(t);
          if (status.kind === "waiting") status = { kind: "streaming", provider: status.provider, since: status.since };
          if (!answer) {
            answer = { kind: "assistant", text: "" };
            entries.push(answer);
            writing = answer;
          }
          answer.text += t;
          schedule();
        },
        onTool: (e) => {
          feed.tool(e);
          if (e.phase === "start") {
            if (answer) answer.text = answer.text.trimEnd();
            answer = undefined; // what the model says after the tool goes below it
            writing = undefined;
            const entry: Entry & { kind: "tool" } = { kind: "tool", name: e.call.name, label: e.label, state: "running", started: Date.now(), ...(e.agent && { agent: true }) };
            tools.set(e.call.id, entry);
            entries.push(entry);
            firstText = where();
            working = entry;
            status = { kind: "running", what: e.label, since: Date.now() };
          } else if (e.phase === "output") {
            const entry = tools.get(e.call.id);
            if (entry) entry.output = ((entry.output ?? "") + e.output).slice(-KEPT_OUTPUT);
          } else {
            const entry = tools.get(e.call.id);
            if (entry) Object.assign(entry, { state: e.result!.ok ? "ok" : "failed", summary: e.result!.summary, diff: e.result!.diff });
            status = { kind: "waiting", provider: current() ?? "the model", since: Date.now() };
          }
          schedule();
        },
      });
      last = r;
      lastStack = undefined;
      if (text) {
        const exchange = exchangeAfter({ prompt: text, answer: r.text }, lastExchange);
        const who = cover ? `the fallback ${r.ref}, as the stack gave no answer` : r.ref;
        keepTurn(exchange, who);
        triagedBy?.note(exchange);
        if (cover) session.note(heardNote(exchange, who));
      }
      totals = { prompts: totals.prompts + (cover ? 0 : 1), tokens: totals.tokens + (r.inputTokens ?? 0) + (r.outputTokens ?? 0) };
      if (r.notice) entries.push({ kind: "info", text: r.notice });
      entries.push({ kind: "meta", text: measures(r) + (r.steps > 1 ? ` · ${r.steps} steps` : "") });
      for (const job of handed) entries.push({ kind: "info", text: `${job.provider} goes on in the background as ${job.id} · what it does later comes here · /jobs ${job.id} follows it` });
      status = { kind: "ready" };
    } catch (e) {
      if (controller.signal.aborted) {
        entries.push({ kind: "info", text: "interrupted" });
        status = { kind: "ready" };
      } else if (e instanceof ProviderError) {
        entries.push({ kind: "error", text: `${e.provider}: ${e.message}` });
        status = { kind: "error", message: `${e.provider}: ${e.message}` };
      } else {
        entries.push({ kind: "error", text: e instanceof Error ? e.message : String(e) });
        status = { kind: "error", message: "unexpected error" };
      }
      // a fallback that covers was tried in the model's place already; one that explains says what failed, and where
      if (!controller.signal.aborted && text && !cover && core.fallback && !core.fallback.covers) {
        failed = current();
        failure = { of: "model", where: failed ?? "the model", errors: [e instanceof ProviderError ? `${e.provider}: ${e.message}` : (e as Error).message], request: text };
      }
    } finally {
      // a CLI sent to the background mid-turn (Ctrl+B) takes its tools at work with it: they end in its later turn
      const away = handed[0];
      for (const t of tools.values())
        if (t.state === "running") Object.assign(t, away && t.agent ? { state: "ok", summary: `moved to the background with ${away.id}` } : { state: "failed", summary: "interrupted" });
      if (answer) answer.text = answer.text.trimEnd();
      writing = undefined;
      cliAtWork = undefined;
      controller = undefined;
      clearInterval(ticker);
      schedule();
    }
    if (failure) await explainOnScreen(failure, failed);
  }

  /** The fallback that explains: what failed and where, as it streams, below the error. */
  async function explainOnScreen(failure: Failure, failed?: string): Promise<void> {
    const model = core.fallback && rescuers(core.fallback, failed)[0];
    if (!model) return;
    entries.push({ kind: "info", text: rescueLine(failure.of, "explain", model, true) });
    const answer: Entry & { kind: "assistant" } = { kind: "assistant", text: "" };
    controller = new AbortController();
    status = { kind: "waiting", provider: `fallback ${model}`, since: Date.now() };
    ticker = setInterval(schedule, 100);
    try {
      const r = await core.explain(trace, failure, {
        signal: controller.signal,
        failed,
        onDelta: (t) => {
          feed.text(t);
          if (status.kind === "waiting") status = { kind: "streaming", provider: status.provider, since: status.since };
          if (!answer.text) {
            entries.push(answer);
            writing = answer;
          }
          answer.text += t;
          schedule();
        },
      });
      if (r) entries.push({ kind: "meta", text: measures(r) });
      status = { kind: "ready" };
    } catch (e) {
      entries.push(controller.signal.aborted ? { kind: "info", text: "interrupted" } : { kind: "error", text: `the fallback could not explain: ${(e as Error).message}` });
      status = { kind: "ready" };
    } finally {
      answer.text = answer.text.trimEnd();
      writing = undefined;
      controller = undefined;
      clearInterval(ticker);
      schedule();
    }
  }

  /**
   * A runbook stopped on an error: the fallback finishes its work (its tools and words on screen, as a model's) or
   * explains what failed and where. `stop` is the runbook's Esc, which stops the fallback too.
   */
  async function rescueRunbook(runner: RunbookRunner, r: RunbookResult, stop: AbortController): Promise<void> {
    if (!core.fallback || !r.error || r.interrupted) return;
    let answer: (Entry & { kind: "assistant" }) | undefined;
    const tools = new Map<string, Entry & { kind: "tool" }>();
    controller = stop;
    status = { kind: "waiting", provider: "the fallback", since: Date.now() };
    ticker = setInterval(schedule, 100);
    try {
      const rescue = await runner.rescue(r, {
        onStart: (mode, model) => {
          entries.push({ kind: "info", text: rescueLine("runbook", mode, model, true) });
          status = { kind: "waiting", provider: `fallback ${model}`, since: Date.now() };
          schedule();
        },
        onDelta: (t) => {
          feed.text(t);
          if (status.kind === "waiting") status = { kind: "streaming", provider: status.provider, since: status.since };
          if (!answer) {
            answer = { kind: "assistant", text: "" };
            entries.push(answer);
            writing = answer;
          }
          answer.text += t;
          schedule();
        },
        onTool: (e) => {
          feed.tool(e);
          if (e.phase === "start") {
            if (answer) answer.text = answer.text.trimEnd();
            answer = undefined;
            writing = undefined;
            const entry: Entry & { kind: "tool" } = { kind: "tool", name: e.call.name, label: e.label, state: "running", started: Date.now(), ...(e.agent && { agent: true }) };
            tools.set(e.call.id, entry);
            entries.push(entry);
            status = { kind: "running", what: e.label, since: Date.now() };
          } else if (e.phase === "end") {
            const entry = tools.get(e.call.id);
            if (entry) Object.assign(entry, { state: e.result!.ok ? "ok" : "failed", summary: e.result!.summary, diff: e.result!.diff });
            status = { kind: "waiting", provider: "the fallback", since: Date.now() };
          }
          schedule();
        },
      });
      if (rescue) {
        const did = [`${(rescue.ms / 1000).toFixed(1)}s`, ...(rescue.mode === "cover" ? [`${rescue.steps} step${rescue.steps === 1 ? "" : "s"}`] : []), ...(rescue.changed.length ? [`changed ${rescue.changed.join(", ")}`] : [])];
        entries.push({ kind: "meta", text: `${rescue.model} · ${did.join(" · ")}` });
        session.note(`The runbook ${runner.name} stopped, and the fallback ${rescue.model} ${rescue.mode === "cover" ? "finished its work" : "explained what failed"}. It said:\n${rescue.text || "(nothing)"}`);
      }
      status = { kind: "ready" };
    } catch (e) {
      entries.push(stop.signal.aborted ? { kind: "info", text: "interrupted" } : { kind: "error", text: `the fallback failed too: ${e instanceof ProviderError ? `${e.provider}: ` : ""}${(e as Error).message}` });
      status = { kind: "ready" };
    } finally {
      for (const t of tools.values()) if (t.state === "running") Object.assign(t, { state: "failed", summary: "interrupted" });
      if (answer) answer.text = answer.text.trimEnd();
      writing = undefined;
      controller = undefined;
      clearInterval(ticker);
      schedule();
    }
  }

  /** A turn was answered: the next triage reads it, and a stack that starts later hears it. */
  function keepTurn(exchange: Exchange, who: string): void {
    lastExchange = exchange;
    told = [...told, { ...exchange, who }].slice(-MISSED);
  }

  /** The stack's runner, made on its first message: its nodes hear how the session was going, whoever answered. */
  function stackRunner(name: string): StackRunner {
    const made = core.stack(name, "tui", workspace.root, trace, workspace.passes);
    for (const { who, ...exchange } of [...merged.slice(-MISSED), ...told]) made.note(exchange, who);
    return made;
  }

  /** The stack answers: its tree fills in as the nodes work, and its answers come side by side when there are two. */
  async function sendStack(name: string, text: string, whole = false, more: More = {}): Promise<void> {
    if (!more.onScreen) entries.push({ kind: "user", text: more.shown ?? text });
    const { mentions } = more;
    try {
      runner ??= stackRunner(name);
    } catch (e) {
      entries.push({ kind: "error", text: `${(e as Error).message} · /stack chooses another, /stack off lets the model answer` });
      return schedule();
    }
    const answering = runner;
    triaged = undefined;
    if (!whole && answering.triages) {
      const route = await triageFirst(answering, text);
      if (!route) return;
      if (route === "one") {
        triaged = { text, ...(mentions && { mentions }) };
        return sendModel(text, answering, undefined, { mentions });
      }
    }
    const problem = answering.reviewProblem(text);
    if (problem) {
      entries.push({ kind: "error", text: problem });
      return schedule();
    }
    const r = await showStack(name, answering, stackView(name, answering.stack, Date.now()), (options) => answering.send(text, { ...options, ...(mentions && { mentions }) }));
    if (!r) return;
    if (!r.outputs.some((o) => o.status === "ok") && core.fallback) {
      // no answer came: the fallback answers the prompt alone (the stack's nodes hear it), or explains what failed
      const failure = stackFailure(r, text);
      const cover = core.coverSession(workspace, trace, failure);
      if (!cover) return explainOnScreen(failure);
      entries.push({ kind: "info", text: rescueLine("stack", "cover", cover.session.model!, true) });
      return sendModel(text, answering, cover, { mentions });
    }
    const exchange = stackExchange(text, r);
    keepTurn(exchange, `the stack ${name}`);
    missed = [...missed, heardNote(exchange, `the stack ${name}`)].slice(-MISSED);
  }

  /** The triage reads the message before the stack: one model, or the stack. Undefined when the person stopped it. */
  async function triageFirst(stackRunner: StackRunner, text: string): Promise<Route | undefined> {
    controller = new AbortController();
    status = { kind: "waiting", provider: "triage", since: Date.now() };
    ticker = setInterval(schedule, 100);
    try {
      const r = (await stackRunner.triage(text, lastExchange, controller.signal))!;
      const took = `${r.model}, ${(r.ms / 1000).toFixed(1)}s${r.thought ? ", it thought first" : ""}`;
      entries.push({
        kind: "info",
        text: r.error
          ? `triage did not decide, so the stack runs (${took}): ${r.error}`
          : r.route === "one"
            ? `triage: the model answers alone (${took})${r.why ? ` · ${r.why}` : ""} · /stack again: the whole stack`
            : `triage: the stack's work (${took})`,
      });
      return r.route;
    } catch (e) {
      if (controller.signal.aborted) {
        entries.push({ kind: "info", text: "interrupted" });
        status = { kind: "ready" };
        return undefined;
      }
      entries.push({ kind: "info", text: `triage did not decide, so the stack runs: ${(e as Error).message}` });
      return "stack";
    } finally {
      controller = undefined;
      clearInterval(ticker);
      schedule();
    }
  }

  /**
   * A run of the stack on screen; when it ends, the changes of the nodes that write are offered, and so they are after
   * Esc: what the nodes that ended (or were stopped) changed can still be applied.
   */
  async function showStack(name: string, runner: StackRunner, view: StackView, go: (options: StackOptions) => Promise<StackResult>): Promise<StackResult | undefined> {
    entries.push({ kind: "stack", view });
    controller = new AbortController();
    status = { kind: "waiting", provider: `stack ${name}`, since: Date.now() };
    ticker = setInterval(schedule, 100);
    try {
      const r = await go({
        signal: controller.signal,
        onEvent: (e) => {
          applyStackEvent(view, e, Date.now());
          if (e.type === "delta") feed.text(e.text, e.node);
          else if (e.type === "tool") feed.tool(e.event, e.node);
          if (e.type === "delta" && status.kind === "waiting") status = { kind: "streaming", provider: status.provider, since: status.since };
          schedule();
        },
        // a node that chooses by person: the answers are on screen, side by side; the picker takes the letter
        ask: (choice) =>
          new Promise((resolve) => {
            const before = status;
            status = { kind: "asking", what: `${choice.node}: choose the answer` };
            const picker: Picker = {
              title: `Choose the answer · ${choice.node}`,
              subtitle: "it becomes the stack's answer, and the conversation goes on from it · Esc: let the next in \"by\" choose",
              options: choice.options.map((o) => ({ label: `${o.label} · ${o.node}`, value: o.label, detail: o.text.replace(/\s+/g, " ").trim().slice(0, 70) })),
              index: 0,
            };
            const overlay = pickerOverlay(picker, (result) => {
              if (result !== "choose" && result !== "cancel") return;
              overlays = overlays.filter((o) => o !== overlay);
              status = before.kind === "asking" ? { kind: "waiting", provider: `stack ${name}`, since: Date.now() } : before;
              schedule();
              resolve(result === "choose" ? chosen(picker)?.value : undefined);
            });
            overlays.push(overlay);
            schedule();
          }),
      });
      view.result = r;
      lastStack = r;
      last = undefined;
      totals = { prompts: totals.prompts + 1, tokens: totals.tokens + (r.inputTokens ?? 0) + (r.outputTokens ?? 0) };
      const ok = r.outputs.some((o) => o.status === "ok");
      // with no answer, the first reason in sight: the tree has them all, whole
      const failed = r.nodes.find((n) => n.status === "failed");
      status = ok ? { kind: "ready" } : { kind: "error", message: `stack ${name}: no answer came${failed ? ` · ${failed.node}: ${failed.error}` : ""}` };
      offerChanges(runner, r);
      return r;
    } catch (e) {
      if (controller.signal.aborted) {
        view.interrupted = true;
        entries.push({ kind: "info", text: "interrupted" });
        status = { kind: "ready" };
        const partial = (e as { result?: StackResult }).result;
        if (partial) offerChanges(runner, partial);
        else void runner.discard();
      } else {
        entries.push({ kind: "error", text: e instanceof Error ? e.message : String(e) });
        status = { kind: "error", message: "unexpected error" };
        void runner.discard();
      }
    } finally {
      controller = undefined;
      clearInterval(ticker);
      schedule();
    }
  }

  /**
   * Nodes that changed files, each in its copy: the person chooses whose changes go to the folder, or none. Either
   * way the round ends there, and every copy goes away. The one a chooser chose comes first, then the best judged.
   */
  function offerChanges(stackRunner: StackRunner, r: StackResult): void {
    // a node that failed or was stopped keeps what it changed: offered after the others, marked as such
    // the only node that writes changed the folder itself: nothing to apply
    const changed = r.nodes.filter((n) => n.changes?.files.length && !n.changes.inFolder);
    if (!changed.length) {
      void stackRunner.discard();
      return;
    }
    const adherence: Record<string, number> = Object.fromEntries(r.nodes.flatMap((n) => n.verdict?.judged.map((j) => [j.node, j.adherence] as const) ?? []));
    const picked = r.nodes.find((n) => n.choice)?.choice?.node;
    const order = [...changed].sort((a, b) => Number(a.status !== "ok") - Number(b.status !== "ok") || Number(b.node === picked) - Number(a.node === picked) || (adherence[b.node] ?? -1) - (adherence[a.node] ?? -1));
    const picker: Picker = {
      title: "Apply which changes to your folder?",
      subtitle: "then every copy goes away, this one too · Esc: none, your folder stays as it is",
      options: [
        ...order.map((n) => ({
          label: `${n.node} · ${n.answeredBy ?? n.model}`,
          value: n.node,
          // a node that failed after changing files is judged as unfinished; one stopped by Esc is not judged
          // the adherence first: it is what compares them, and the end of a long line is what gets cut
          detail: (n.status === "ok" ? "" : `${n.status}${adherence[n.node] === undefined ? ", not judged" : ", unfinished"} · `) + (adherence[n.node] !== undefined ? `adherence ${adherence[n.node]} · ` : "") + changesSummary(n),
        })),
        { label: "none", value: "", detail: "your folder stays as it is" },
      ],
      index: 0,
    };
    const before = status;
    status = { kind: "asking", what: "apply the changes" };
    const overlay = pickerOverlay(picker, (result) => {
      if (result !== "choose" && result !== "cancel") return;
      overlays = overlays.filter((o) => o !== overlay);
      status = before;
      const value = result === "choose" ? chosen(picker)?.value : undefined;
      const node = changed.find((n) => n.node === value);
      if (!node) {
        entries.push({ kind: "info", text: "no changes applied · the copies are gone; the diffs stay next to the session" });
        void stackRunner.discard().finally(schedule);
      } else
        void stackRunner
          .apply(node)
          .then(
            () => entries.push({ kind: "info", text: `applied the changes of ${node.node} to ${workspace.root.replace(homedir(), "~")} · ${changesSummary(node)} · the copies are gone` }),
            (e: Error) => entries.push({ kind: "error", text: `${e.message} · the diff is in ${node.changes?.patchFile?.replace(homedir(), "~") ?? "its copy"}` }),
          )
          .finally(schedule);
      schedule();
    });
    overlays.push(overlay);
    schedule();
  }

  /**
   * A question in the place of the prompt, with the clock of the tool at work stopped until the answer. `signal`: the
   * question is no longer needed (answered elsewhere, taken back, its turn stopped), and `gone` is then its answer.
   */
  function question<T>(what: string, overlayOf: (end: (answer: T) => void) => Overlay, gone: T, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.resolve(gone);
    return new Promise((resolve) => {
      const before = status;
      status = { kind: "asking", what };
      asked = working;
      let over = false;
      const end = (answer: T) => {
        if (over) return;
        over = true;
        signal?.removeEventListener("abort", leave);
        overlays = overlays.filter((o) => o !== overlay);
        if (asked?.kind === "tool") asked.started = Date.now();
        asked = undefined;
        status = before.kind === "asking" ? { kind: "waiting", provider: current() ?? "the model", since: Date.now() } : before.kind === "running" ? { ...before, since: Date.now() } : before;
        schedule();
        resolve(answer);
      };
      const leave = () => end(gone);
      const overlay = overlayOf(end);
      signal?.addEventListener("abort", leave, { once: true });
      overlays.push(overlay);
      schedule();
    });
  }

  // a tool that writes or runs asks here, over the input line, and the answer goes back to the loop
  // an edit opens in the linked editor too, and an answer there takes the question off the screen, as a stop of what
  // asked does (`signal`: an item of a runbook's parallel foreach, when another one fails)
  workspace.ask = (request, signal) => question<Answer>(request.title, (end) => {
    const overlay = permissionOverlay(request, feed.permission(request, end), request.file && link ? link.name : undefined);
    permissions.add(overlay);
    return overlay;
  }, "no", signal).finally(() => feed.asked());

  // what an MCP server asks in the middle of a call comes here too, in the same line as the permissions
  if (workspace.mcp) {
    // `left`: the answer when the person stops the whole turn (Ctrl+C)
    const put = <T>(what: string, overlayOf: (end: (answer: T) => void) => Overlay, left: T, gone: T, signal: AbortSignal) =>
      workspace.inTurn(() =>
        question<T>(
          what,
          (end) =>
            arriving(overlayOf(end), () => {
              end(left);
              controller?.abort();
            }),
          gone,
          signal,
        ),
      );
    workspace.mcp.elicitor = {
      ask: async (request, signal) => {
        const gone: ElicitAnswer = { action: "cancel" };
        const answer = await put<ElicitAnswer>(`${request.server} asks you`, (end) => (request.mode === "form" ? formQuestion(request, end) : pageQuestion(request, end)), { action: "cancel" }, gone, signal);
        // the address is in the conversation too, for a machine whose browser is not at hand (ssh)
        if (request.mode === "url" && answer.action === "accept") openInBrowser(request.url);
        entries.push({ kind: "info", text: "", blocks: answered(request, answer, answer === gone), apart: true });
        schedule();
        return answer;
      },
      wait: (page, signal) => put(`finish at ${page.host}`, (end) => pageWait(page, end), false, false, signal),
    };
  }

  /** The editor's part of the footer: the file in front and the lines selected, which go with the next message. */
  function editorNote(): string {
    if (!link) return "";
    const said = link.context(workspace.root);
    const file = link.selection?.file;
    if (!said) return dim(`⧉ ${link.name}${file ? " · the file in front is outside the folder: not sent" : ""}`, true);
    const n = link.selection ? selectedLines(link.selection) : 0;
    return said.lines ? `⧉ ${n} line${n === 1 ? "" : "s"} selected` + dim(` in ${said.file}`, true) : "⧉ " + dim(`In ${said.file}`, true);
  }

  /** Links to the editor of `lock`; `told`: say so (and why not), as /ide does. */
  async function linkTo(lock: EditorLock, told: boolean): Promise<boolean> {
    let l: EditorLink;
    try {
      l = await EditorLink.connect(lock, { version: pkg.version, root: workspace.root });
    } catch (e) {
      if (told) entries.push({ kind: "error", text: `/ide: ${(e as Error).message}` });
      schedule();
      return false;
    }
    if (closed) return void l.close(), false;
    unlink();
    link = l;
    workspace.editor = l;
    l.onChange = schedule;
    l.onClose = () => {
      if (link !== l) return;
      link = undefined;
      workspace.editor = undefined;
      if (!closed) entries.push({ kind: "info", text: `${l.name} went away: the link to it is closed (/ide links again)` });
      schedule();
    };
    if (told) entries.push({ kind: "info", text: `linked to ${l.name}: edits open there too, as a diff to accept or reject · the file and the lines selected there go with your message · its problems are a tool · /ide off unlinks` });
    schedule();
    return true;
  }

  function unlink(): EditorLink | undefined {
    const l = link;
    link = undefined;
    workspace.editor = undefined;
    l?.close();
    return l;
  }

  /** In a terminal of VS Code (KLI_IDE): the link at once, without a word; a window reloaded since, by its folder. */
  async function linkHere(): Promise<void> {
    const given = process.env.KLI_IDE;
    if (!given) return;
    const lock = readLock(given);
    if (lock && (await linkTo(lock, false))) return;
    const other = editorsFor(workspace.root).find((l) => l.file !== given);
    if (other) await linkTo(other, false);
  }

  /** /ide: links to an editor with this folder open (a list when there are several); /ide off unlinks. */
  function ideCommand(words: string[]): void {
    if (words[0] === "off") {
      const l = unlink();
      entries.push({ kind: "info", text: l ? `unlinked from ${l.name} · /ide links again` : "no editor is linked" });
      return;
    }
    if (link) {
      entries.push({ kind: "info", text: `linked to ${link.name}${link.version ? ` ${link.version}` : ""} (${link.folders.map((f) => f.replace(homedir(), "~")).join(", ")}) · /ide off unlinks` });
      return;
    }
    const found = editorsFor(workspace.root);
    if (!found.length) {
      entries.push({ kind: "info", text: `no editor has ${workspace.root.replace(homedir(), "~")} open with Kli's extension · open the folder in VS Code, with the Kli runbooks extension (0.28.0 or later), and /ide again; in its terminal, Kli links by itself` });
      return;
    }
    if (found.length === 1) return void linkTo(found[0]!, true);
    const picker: Picker = {
      title: "Editor",
      subtitle: "the editor windows with this folder open: edits open there, its file and selection go with your message",
      options: found.map((l) => ({ label: l.editor, value: l.file, detail: l.folders.map((f) => f.replace(homedir(), "~")).join(", "), note: `process ${l.pid}` })),
      index: 0,
    };
    const overlay = pickerOverlay(picker, (result) => {
      overlays = overlays.filter((o) => o !== overlay);
      const lock = result === "choose" ? found.find((l) => l.file === chosen(picker)?.value) : undefined;
      if (lock) void linkTo(lock, true);
      schedule();
    });
    overlays.push(overlay);
  }

  /**
   * !command: the terminal goes to the command (keys and all) right below the conversation, then comes back; what it
   * printed stays where it is, in the scrollback, and goes to the model with the next message.
   */
  async function yourself(command: string): Promise<void> {
    render(); // what settled goes to the scrollback first
    suspended = true;
    const stop = new AbortController();
    lent = { command, stop };
    feed.shows({ lent: command });
    input.off("data", onData);
    input.pause();
    if (input.isTTY) input.setRawMode(false);
    eraseLive();
    out.write("\x1b[?2004l");
    out.write(`${entries.length ? "\n" : ""} ${yellow("!", true)} ${bold(command, true)}  ${dim(`· in ${workspace.root.replace(homedir(), "~")} · Kli comes back when it ends`, true)}\n`);
    // Ctrl+C is for the command, not for Kli
    const ignore = () => {};
    process.on("SIGINT", ignore);
    let r: Awaited<ReturnType<typeof runYourself>>;
    try {
      r = await runYourself(command, workspace.root, stop.signal);
    } catch (e) {
      r = { code: null, ms: 0, output: `could not run it: ${(e as Error).message}` };
    } finally {
      process.off("SIGINT", ignore);
    }
    if (r.output === undefined) {
      // not recorded: the screen is the only place it is, so it stays until a key
      out.write(dim("\nnot recorded (no script command here) · Enter goes back to Kli", true));
      input.resume();
      await new Promise((resolve) => input.once("data", resolve));
    }
    out.write("\x1b[?2004h");
    if (input.isTTY) input.setRawMode(true);
    input.on("data", onData);
    input.resume();
    suspended = false;
    lent = undefined;
    const lineCount = r.output ? r.output.split("\n").length : 0;
    const exit = r.code === null ? "stopped" : `exit ${r.code}`;
    entries.push({
      kind: "shell",
      command,
      ok: r.code === 0,
      output: r.output ?? "",
      summary: `${exit} · ${lineCount} line${lineCount === 1 ? "" : "s"} · ${(r.ms / 1000).toFixed(1)}s · the model sees it with your next message`,
      // recorded or not, it is on the terminal already
      echoed: true,
    });
    session.note(shellNote(command, r));
    session.trace.record({ type: "shell", command, code: r.code, ms: r.ms, content: r.output });
    maybeWake();
  }

  // a background command that ends says so, whatever is on screen
  workspace.onJobEnd = (job) => {
    if (closed) return;
    entries.push({ kind: "info", text: `background ${job.id} ${job.status()} · ${job.command}` });
    maybeWake();
  };

  /** All of it, for /jobs and for the /tracker page. */
  const background = new JobsList(workspace, runbooks);

  /** What Ctrl+B would send to the background now: the runbook on screen, the command the model waits for, the CLI agent at work. */
  function sendable(): string | undefined {
    // a question or a menu has the keys, and the terminal may be lent
    if (closed || suspended || overlays.length) return undefined;
    return foreground?.name ?? workspace.waitedCommand ?? (cliAtWork && "the CLI agent at work");
  }

  /**
   * Ctrl+B, here or on the page: it goes on in the background. A CLI agent runs its commands itself, so the whole
   * agent goes (its line comes with the answer). False when there is nothing to send.
   */
  function toBackground(): boolean {
    if (foreground) {
      foreground.toBackground();
      return true;
    }
    const job = workspace.background();
    if (job) entries.push({ kind: "info", text: `${job.id} goes on in the background · /jobs ${job.id} follows it` });
    return !!job || !!cliAtWork?.();
  }

  /** /jobs: what runs in the background, with the end of its output; /jobs stop b1 (or all) stops it. */
  function jobs(args: string[]): void {
    if (args[0] === "stop") {
      const stopping = args[1] ? background.stop(args[1]) : [];
      if (stopping.length) entries.push({ kind: "info", text: `stopping ${stopping.join(", ")}` });
      else entries.push({ kind: "error", text: !args[1] ? "/jobs stop b1, or /jobs stop all" : args[1] === "all" ? "nothing is running in the background" : `nothing called ${args[1]} running in the background · /jobs lists them` });
      return;
    }
    if (args[0]) {
      const job = background.get(args[0]);
      if (job) follow(job);
      else entries.push({ kind: "error", text: `nothing called ${args[0]} in the background · /jobs lists them` });
      return;
    }
    // a joke for /jobs: his portrait in the first column, what runs in the background in the second (when it fits)
    const withPortrait = (blocks: Block[]) =>
      entries.push({
        kind: "info",
        text: "",
        blocks,
        draw: drawnOnce((width) =>
          width >= PORTRAIT_WIDTH + 3 + JOBS_BESIDE ? beside(portraitRows(tokens !== TOKENS.light), PORTRAIT_WIDTH, blockRows(blocks, width - PORTRAIT_WIDTH - 3, true)) : blockRows(blocks, width, true),
        ),
      });
    const all = background.all();
    if (!all.length) {
      withPortrait([
        {
          title: "Nothing in the background",
          pairs: [
            ["the model", "starts a command there (run_in_background)"],
            ["Ctrl+B", "sends there the command, the runbook or the CLI agent at work"],
            ["a CLI", "that stays after its answer goes there too"],
          ],
        },
      ]);
      return;
    }
    // each job: what it is, and under it the end of what it printed; a long line is cut at 160 and wraps under its │.
    // A CLI agent: what was asked, and the end of what it said in markdown, drawn at the width (agentListed).
    const pairs = all.map((j): Pair => {
      const line = `${j.status(Date.now())} · ${j.what}`;
      if (j.kind === "agent") return [j.id, line, (width, color) => agentListed({ asked: j.asked, output: () => j.output!() }, width, color)];
      return [j.id, [line, ...(j.kind === "command" ? j.tail().map((l) => GUTTER + l) : [])].join("\n")];
    });
    const first = all[0]!.id;
    withPortrait([
      { title: "In the background", pairs },
      { title: "Commands", pairs: [[`/jobs ${first}`, "follows it live, with its whole output"], [`/jobs stop ${first}`, "stops that one"], ["/jobs stop all", "stops them all"]] },
    ]);
  }

  /**
   * /jobs b1: the job in the place of the prompt, its output coming as it runs, until Esc (job-view.ts). What the
   * model hears does not change: an end while it is open wakes the model when the view closes.
   */
  function follow(job: Followed): void {
    const view = jobView(job);
    const wasRunning = job.running;
    const overlay: Overlay = {
      rows: (cols, maxRows) => ({ rows: jobViewRows(view, cols, maxRows, Date.now()) }),
      key: (key) => {
        if (jobViewKey(view, key) === "close") close();
      },
    };
    const close = () => {
      clearInterval(refresh);
      overlays = overlays.filter((o) => o !== overlay);
      following = undefined;
      if (job.running) entries.push({ kind: "info", text: `${job.id} goes on in the background · /jobs ${job.id} follows it again` });
      // one that ended while it was open already said so
      else if (!wasRunning) entries.push({ kind: "info", text: `${job.id} ${job.status(Date.now())} · ${job.what}` });
    };
    // the clock and the output move without a key
    const refresh = setInterval(schedule, 100);
    following = { id: job.id, close, refresh };
    overlays.push(overlay);
  }

  /** A runbook as the screen names it: its path from here, or with ~. */
  const shownPath = (path: string) => {
    const rel = relative(workspace.root, path);
    return rel.startsWith("..") ? path.replace(homedir(), "~") : rel;
  };

  /**
   * /runbook: the runbooks there are (runbooks/ here, then ~/.kli/runbooks); /runbook <name or file> [name=value…]
   * runs one, with its tree on screen; --dry lists where it asks a model, without asking.
   */
  function runbookCommand(rest: string): void {
    if (!rest) {
      const list = listRunbooks(workspace.root);
      entries.push({
        kind: "info",
        text: "",
        blocks: list.length
          ? [
              { title: "Runbooks", pairs: list.map((r): Pair => [r.name, shownPath(r.path)]) },
              {
                title: "Commands",
                pairs: [
                  ["/runbook <name> [name=value…]", "runs one (a file too: /runbook path/to/x.runbook, or x.rb)"],
                  ["--dry", "lists where it asks a model, asking none"],
                  ["--seed <hex>", "draws as a run did"],
                  ["--replay [session]", "follows its last run (or that session's) up to the first step that differs"],
                ],
              },
            ]
          : [
              { title: "No runbooks yet", lines: ["Put .runbook or .rb files in runbooks/ here or in ~/.kli/runbooks/."] },
              { title: "Commands", pairs: [["/runbook path/to/x.runbook", "runs any file (.runbook or .rb)"]] },
            ],
      });
      return schedule();
    }
    // name=value, with "quotes" for a value with spaces
    const words = [...rest.matchAll(/[^\s"=]+="[^"]*"|\S+/g)].map((m) => m[0]);
    const target = words[0]!;
    const found = listRunbooks(workspace.root).find((r) => r.name === target);
    const file = found?.path ?? (isRunbookFile(target) ? resolve(workspace.root, target) : undefined);
    if (!file || !existsSync(file)) {
      entries.push({ kind: "error", text: `no runbook called ${target} · /runbook lists them, or give a file: /runbook path/to/x.runbook` });
      return schedule();
    }
    const vars: Record<string, string> = {};
    let dry = false;
    let seed: string | undefined;
    let replay: { session?: string } | undefined;
    const given = words.slice(1);
    for (let i = 0; i < given.length; i++) {
      const w = given[i]!;
      if (w === "--dry") dry = true;
      else if (w === "--seed" || w.startsWith("--seed=")) {
        seed = seedOf(w === "--seed" ? (given[++i] ?? "") : w.slice("--seed=".length));
        if (!seed) {
          entries.push({ kind: "error", text: `--seed takes the seed of a run: ${SEED_FORMAT}` });
          return schedule();
        }
      } else if (w === "--replay" || w.startsWith("--replay=")) {
        // the session is optional: a word after --replay is one only when it looks like a session's id
        const value = w === "--replay" ? (/^\d{8}-\d/.test(given[i + 1] ?? "") ? given[++i] : undefined) : w.slice("--replay=".length);
        replay = value ? { session: value } : {};
      } else if (/^[\p{L}_][\p{L}\p{N}_]*=/u.test(w)) vars[w.slice(0, w.indexOf("="))] = w.slice(w.indexOf("=") + 1).replace(/^"(.*)"$/, "$1");
      else {
        entries.push({ kind: "error", text: `${w}: the arguments go as name=value (/runbook ${target} quem=Ana)` });
        return schedule();
      }
    }
    if (replay && (dry || seed)) {
      entries.push({ kind: "error", text: `${dry ? "--dry" : "--seed"} does not go with --replay: a replay runs from the seed of the run it follows` });
      return schedule();
    }
    // the run it follows: the file's last run, or its run in that session; its arguments when none are given
    let tape: Tape | undefined;
    if (replay) {
      const t = readTape(core.sessionsDir, { file, ...(replay.session && { session: replay.session }) });
      if ("problem" in t) {
        entries.push({ kind: "error", text: t.problem });
        return schedule();
      }
      tape = t;
      if (!Object.keys(vars).length) Object.assign(vars, t.args);
    }
    const shown = shownPath(file);
    const source = readFileSync(file, "utf8");
    // a .rb is Ruby's as often: one with no main() is said as such
    if (file.endsWith(".rb") && !looksLikeRunbook(source)) {
      entries.push({ kind: "error", text: `${shown} does not read as a runbook: a runbook has a main() (text main() { … })` });
      return schedule();
    }
    const checks = runbookChecks(core.config, core.router, resolve(file, ".."));
    let checked: Checked;
    try {
      checked = checkRunbook(parseRunbook(source, file), checks.resolve, checks.options);
    } catch (e) {
      if (!(e instanceof RunbookError)) throw e;
      entries.push({ kind: "error", text: runbookProblem(shown, source, e, false) });
      return schedule();
    }
    if (checked.errors.length) {
      entries.push({ kind: "error", text: checked.errors.map((e) => runbookProblem(shown, source, e, false)).join("\n\n") });
      return schedule();
    }
    if (dry) {
      const model = checked.models.model ?? current() ?? "(no model)";
      const solve = checked.calls.has("solve") ? { solvers: core.config.solvers ?? {}, fence: solverFence() } : undefined;
      const decide = checked.models.decide ?? chosenTriage(core.config) ?? model;
      entries.push({ kind: "info", text: "", draw: drawnOnce((width) => dryRun(checked, shown, { model, decide }, false, undefined, undefined, undefined, undefined, solve, width).split("\n")) });
      return schedule();
    }
    let values: Map<string, Value>;
    try {
      values = mainArguments(checked.main!, vars);
    } catch (e) {
      if (!(e instanceof RunbookError)) throw e;
      entries.push({ kind: "error", text: runbookProblem(shown, source, e, false) });
      return schedule();
    }
    void turn(() => runRunbook(checked, values, vars, shown, source, seed, tape));
  }

  /**
   * A runbook on screen: its tree fills in as it runs; Esc stops it, Ctrl+B sends it to the background. Its return
   * goes into the conversation, as its answer, and the model hears it with the next message.
   */
  async function runRunbook(checked: Checked, values: Map<string, Value>, vars: Record<string, string>, shown: string, source: string, seed?: string, tape?: Tape): Promise<void> {
    const args = Object.entries(vars).map(([k, v]) => `${k}=${v}`).join(" ");
    const stop = new AbortController();
    const runner = new RunbookRunner(checked, {
      router: core.router,
      trace,
      workspace,
      config: core.config,
      ...((tape?.model ?? session.model) && { model: tape?.model ?? session.model }),
      ...(seed && { seed }),
      ...(tape && { replay: tape }),
      signal: stop.signal,
      onEvent: (e) => {
        applyRunbookEvent(view, e);
        schedule();
      },
      check: runbookChecks(core.config, core.router, workspace.root),
    });
    const view = runbookView(runner.name, args, Date.now());
    entries.push({ kind: "runbook", view });
    controller = stop;
    status = { kind: "running", what: `runbook ${runner.name} · ctrl+b runs it in the background`, since: Date.now() };
    ticker = setInterval(schedule, 100);
    let toBackground: () => void = () => {};
    const sent = new Promise<"background">((done) => (toBackground = () => done("background")));
    foreground = { name: `runbook ${runner.name}`, toBackground };
    const running = runner.run(values, vars);
    const first = await Promise.race([running, sent]);
    foreground = undefined;
    controller = undefined;
    clearInterval(ticker);
    status = { kind: "ready" };
    if (first === "background") {
      const id = `r${nextRunbook++}`;
      view.background = id;
      const kept: BackgroundRunbook = { view, stop };
      runbooks.set(id, kept);
      void running.then((r) => {
        kept.result = r;
        if (closed) return;
        // followed with /jobs r1: its tree and what it returned come into the conversation, as on screen
        if (following?.id === id) following.close();
        entries.push({ kind: "info", text: `runbook ${runner.name} (${id}) ${r.ok ? "ended" : r.interrupted ? "was stopped" : "stopped"}`, apart: true });
        // what it did while away, then how it ended
        entries.push({ kind: "runbook", view: { ...view, background: undefined, result: r } });
        ranRunbook(view, r, shown, source);
        // the fallback takes it when the screen is free
        if (r.error && !r.interrupted && core.fallback) rescues.push(() => rescueRunbook(runner, r, stop));
        maybeWake();
      });
      return schedule();
    }
    view.result = first;
    ranRunbook(view, first, shown, source);
    schedule();
    await rescueRunbook(runner, first, stop);
  }

  /** How a runbook ended, on screen and for the model: the problem, the measures by line, what it returned. */
  function ranRunbook(view: RunbookView, r: RunbookResult, shown: string, source: string): void {
    if (r.error) entries.push({ kind: "error", text: runbookProblem(shown, source, r.error, false) });
    if (r.lines.some((l) => l.runs > 1)) entries.push({ kind: "info", text: "", draw: drawnOnce((width) => measuresRows(r.lines, false, view.name, width)) });
    const out = r.ok ? returned(r.value)?.trimEnd() : undefined;
    if (out) entries.push({ kind: "assistant", text: typeof r.value === "string" ? out : "```json\n" + out + "\n```" });
    entries.push({ kind: "meta", text: runbookFooter(view.name, r, session.id, false).replace(/^[✓✕] /, "") });
    const seeded = seedLine(r, false);
    if (seeded) entries.push({ kind: "meta", text: seeded.trim() });
    const ran = `The person ran the runbook ${view.name}${view.args ? ` (${view.args})` : ""} with /runbook.`;
    session.note(
      r.ok ? `${ran} It returned:\n${out ?? "(nothing)"}`
      : r.interrupted ? `${ran} They stopped it before it ended.`
      : `${ran} It stopped${r.error?.at ? ` at line ${r.error.at.line}` : ""}: ${r.error?.message ?? "a problem"}`,
    );
  }

  function switchTo(ref: string): void {
    try {
      const next = core.router.target(ref).ref;
      if (next === current()) {
        entries.push({ kind: "info", text: `kept ${describe(next)}` });
        return;
      }
      // the choice is the default from now on: it is in the config, so the next session (and kli "...") starts on it
      try {
        core.setDefaultModel(next);
        session.model = undefined;
        entries.push({ kind: "info", text: `now using ${describe(next)} · the default from now on` });
        if (stackName) entries.push({ kind: "info", text: `the stack ${stackName} still answers · /stack off lets the model answer` });
        // the triage follows the model when none was chosen for it
        if (!chosenTriage(core.config)) warmTriage();
      } catch (e) {
        session.use(next);
        entries.push({ kind: "info", text: `now using ${describe(next)} in this session (not saved as the default: ${(e as Error).message})` });
      }
    } catch (e) {
      entries.push({ kind: "error", text: `${(e as Error).message} · /model lists what there is` });
    }
  }

  function openModels(): void {
    openBrowser({
      core,
      current,
      choose: switchTo,
      moved: (from, to) => {
        const now = session.model;
        if (!now || !(now === from || now.startsWith(`${from}/`))) return;
        session.model = undefined;
        if (to)
          try {
            session.use(to + now.slice(from.length));
          } catch {} // gone from the config: back to the config's model
      },
      push: (o) => overlays.push(o),
      pop: () => void overlays.pop(),
      close: () => void (overlays = []),
      update: schedule,
    });
  }

  /** Why a stack would not run now: a node whose model the config does not have. */
  function stackProblem(stack: StackConfig): string | undefined {
    for (const [id, node] of Object.entries(stack.nodes)) {
      // a grounding node has no model: the sources it names must be in the config
      if (node.model === undefined) {
        const missing = (node.sources ?? []).find((s) => !core.config.sources?.[s]);
        if (missing) return `${id}: "${missing}" is not one of the config's sources`;
        continue;
      }
      try {
        core.router.target(node.model);
      } catch (e) {
        return `${id}: ${(e as Error).message}`;
      }
    }
  }

  /** Makes `name` the stack that answers (none = the model), saved as the default like /model does. */
  function chooseStack(name?: string): void {
    if (name && !core.config.stacks?.[name]) {
      entries.push({ kind: "error", text: `stack "${name}" is not one of the stacks · /stack lists them` });
      return;
    }
    if (name === stackName) {
      entries.push({ kind: "info", text: name ? `kept the stack ${name}` : "the model already answers" });
      return;
    }
    void runner?.close();
    runner = undefined;
    stackName = name;
    const who = name ? `the stack ${name} answers` : `the model answers (${describe(current() ?? "none yet")})`;
    try {
      core.setStack(name);
      entries.push({ kind: "info", text: `${who} · the default from now on` });
    } catch (e) {
      entries.push({ kind: "info", text: `${who} in this session (not saved as the default: ${(e as Error).message})` });
    }
    warmTriage();
  }

  function openStacks(): void {
    const stacks = core.config.stacks ?? {};
    const names = Object.keys(stacks);
    if (!names.length) {
      entries.push({ kind: "info", text: 'no stacks yet: add them to "stacks" in the config (kli.example.json has "compara" and "revisao")' });
      return;
    }
    const options: PickerOption[] = names.map((n) => {
      const stack = stacks[n]!;
      const nodes = Object.keys(stack.nodes).length;
      const outs = stackOutputs(stack).length;
      const problem = stackProblem(stack);
      return {
        label: n,
        detail: `${nodes} node${nodes === 1 ? "" : "s"} · ${outs > 1 ? `${outs} answers` : "1 answer"}`,
        note: stack.description ?? Object.values(stack.nodes).map((x) => x.model).join(" · "),
        current: n === stackName,
        ...(problem && { problem }),
      };
    });
    options.push({ label: "none", value: "", detail: "the model answers", note: describe(current() ?? "none yet"), current: !stackName });
    const picker: Picker = { title: "Stack", subtitle: "who answers from now on: a stack, or the model (/model chooses it)", options, index: Math.max(0, options.findIndex((o) => o.current)) };
    const overlay = pickerOverlay(picker, (result) => {
      overlays = overlays.filter((o) => o !== overlay);
      if (result === "choose") chooseStack(chosen(picker)?.value || undefined);
      schedule();
    });
    overlays.push(overlay);
  }

  /** Opens the stack builder in the browser; it stays up, on this machine only, while the session is open. */
  function openBuilder(): void {
    try {
      builder ??= startBuilder(core, { root: workspace.root, onChange: builderChanged });
    } catch (e) {
      entries.push({ kind: "error", text: `the stack builder did not start: ${(e as Error).message}` });
      return;
    }
    const opened = openInBrowser(builder.url);
    entries.push({ kind: "info", text: `stack builder ${opened ? "opened in your browser" : "is up"}: ${builder.url}\nwhat you save there goes to the config, and /stack sees it · it stays up while this session is open` });
  }

  /** /runbookbuilder [file]: the page for the runbooks of this folder; a file opens it there (up until the session ends). */
  function openRunbookBuilder(file?: string): void {
    try {
      runbookBuilder ??= startRunbookBuilder(core, { root: workspace.root, onSave: (path) => (entries.push({ kind: "info", text: `runbook builder: saved ${path}` }), schedule()) });
    } catch (e) {
      entries.push({ kind: "error", text: `the runbook builder did not start: ${(e as Error).message}` });
      return;
    }
    const url = file ? `${runbookBuilder.url}&f=${encodeURIComponent(file)}` : runbookBuilder.url;
    const opened = openInBrowser(url);
    entries.push({ kind: "info", text: `runbook builder ${opened ? "opened in your browser" : "is up"}: ${url}\nthe .runbook and .rb files of this folder · what you save there, /runbook runs · it stays up while this session is open` });
  }

  /**
   * /tracker: this session on a page beside the terminal, up until the session ends; with an older session's id (or
   * its start), that one, to read.
   */
  function openTracker(id?: string): void {
    try {
      tracker ??= startTracker(trace, { version: pkg.version, root: workspace.root, live: feed, send: fromPage, keys: keysFromPage, stop: stopFromPage, jobs: jobsForPage });
    } catch (e) {
      entries.push({ kind: "error", text: `the tracker did not start: ${(e as Error).message}` });
      return;
    }
    const url = id ? tracker.older(id) : tracker.url;
    if (!url) {
      entries.push({ kind: "error", text: `no session starts with ${id} · kli sessions lists them` });
      return;
    }
    const opened = openInBrowser(url);
    entries.push({ kind: "info", text: `tracker ${opened ? "opened in your browser" : "is up"}: ${url}\n${id ? "an older session, to read" : "this session, live · what you type here you can type there, commands too: keep the address to yourself"} · it stays up while this session is open` });
  }

  /** What stops when this session ends for another, said before it does. */
  function jobsWarning(): string | undefined {
    const running = background.all().filter((j) => j.running).length;
    return running ? `${running} job${running === 1 ? "" : "s"} in the background (/jobs) will stop` : undefined;
  }

  /**
   * /timemachine: the sessions of every folder, to go on with one: this one ends, and Kli starts again in that one's
   * folder, with its conversation. An id (or its start) goes at once, unless there is something to say first.
   */
  function timeMachine(id?: string): void {
    // the next session starts in another folder: a relative path would lead elsewhere
    const dir = resolve(core.sessionsDir);
    const warning = jobsWarning();
    const sessions = sessionSummaries(dir);
    const asked = id ? sessions.filter((s) => s.id.startsWith(id)) : sessions;
    if (!asked.length) {
      entries.push({ kind: id ? "error" : "info", text: id ? `no session with a conversation starts with ${id} · /timemachine lists them` : "no sessions yet: what you ask here starts the first one" });
      return;
    }
    const overlay = timeMachineOverlay({
      sessions: asked,
      current: session.id,
      here: workspace.root,
      ...(warning && { warning }),
      go: (s, folder) => finish({ folder, tracker: !!tracker, resume: { dir, id: s.id } }),
      merge: (s) => mergeSession(dir, s.id),
      read: (s) => openTracker(s.id),
      close: () => void (overlays = overlays.filter((o) => o !== overlay)),
    });
    overlays.push(overlay);
    if (id && asked.length === 1 && !warning) overlay.key("\r");
  }

  /** m in /timemachine: what was said in that session comes into this one, which goes on. Says why not, when it cannot. */
  function mergeSession(dir: string, id: string): string | undefined {
    // the turn being answered would take it for its own
    if (controller || turns) return "still answering · Esc stops it";
    let other: ReturnType<typeof mergedPast>;
    try {
      const event = mergeOf(dir, id, { id: trace.id, events: readTrace(dirname(trace.file), trace.id) });
      other = mergedPast(event);
      trace.record(event);
    } catch (e) {
      return (e as Error).message;
    }
    session.merge(other);
    merged = [...merged, ...other.told];
    lastExchange ??= other.told.at(-1);
    for (const { who, ...exchange } of other.told.slice(-MISSED)) runner?.note(exchange, who);
    const n = other.told.length;
    entries.push({ kind: "info", text: `merged the session ${id} into this one: ${n} turn${n === 1 ? "" : "s"}, which the model has from your next message on · that session stays as it was` });
  }

  /** /folder: the list of folders; /folder <path>: that one. Kli starts again there, as `cd there && kli` would. */
  function folderCommand(wanted: string): void {
    const warning = jobsWarning();
    /** Ends this session to start the next one in `path`, or says why not. */
    const move = (path: string): string | undefined => {
      if (sameFolder(path, workspace.root)) return `Kli is in ${shownFolder(workspace.root)} already · /new starts a new session here`;
      const why = folderProblem(path);
      if (!why) finish({ folder: path, tracker: !!tracker });
      return why;
    };
    const path = wanted ? folderPath(wanted, workspace.root) : workspace.root;
    const why = wanted && (folderProblem(path) ?? (warning && !sameFolder(path, workspace.root) ? undefined : move(path)));
    if (why) return void entries.push({ kind: "error", text: why });
    // a path goes at once, unless work would stop: then the list asks, on it
    if (wanted && !warning) return;
    const overlay = folderOverlay({
      at: path,
      ...(warning && { warning }),
      choose: move,
      close: () => void (overlays = overlays.filter((o) => o !== overlay)),
    });
    overlays.push(overlay);
  }

  /** /trackmode on|off: the /tracker page opens with each session, saved in the config; alone, says how it is. */
  function trackmodeCommand(words: string[]): void {
    const wanted = words[0]?.toLowerCase();
    if (!words.length) {
      entries.push({ kind: "info", text: `trackmode ${core.config.trackmode ? "on: the /tracker page opens with each session · /trackmode off" : "off: the /tracker page opens when you ask · /trackmode on"}` });
      return;
    }
    if (words.length > 1 || (wanted !== "on" && wanted !== "off")) {
      entries.push({ kind: "error", text: "/trackmode on or /trackmode off" });
      return;
    }
    try {
      core.setTrackmode(wanted === "on");
    } catch (e) {
      entries.push({ kind: "error", text: `trackmode: ${(e as Error).message}` });
      return;
    }
    if (wanted === "on") {
      entries.push({ kind: "info", text: "trackmode on: the /tracker page opens with each session · saved in the config" });
      // on is for this session too, unless its page is up already
      if (!tracker) openTracker();
    } else entries.push({ kind: "info", text: `trackmode off: the /tracker page opens when you ask · saved in the config${tracker ? " · this session's page stays up until it ends" : ""}` });
  }

  /** What the person wrote, here or on the page: a word to leave, a ! or / command, or a message. */
  function enter(text: string): void {
    feed.wrote(text);
    // as in Claude Code: the word alone leaves too, without the slash (a sentence with it goes to the model)
    if (/^(exit|quit)$/i.test(text)) return finish(0);
    if (text.startsWith("!")) {
      const cmd = text.slice(1).trim();
      if (cmd) void yourself(cmd);
      else entries.push({ kind: "info", text: "!command runs it yourself, in this terminal: !git push, !sudo systemctl restart app, !gcloud auth login" });
    } else if (text.startsWith("/")) command(text);
    else void send(text);
  }

  /** A prompt or a command written on the page: it goes as if typed here, when nothing else is going on; else, why not. */
  function fromPage(text: string): string | undefined {
    if (closed || suspended) return "the terminal is busy with a command";
    if (overlays.length) return "a menu or a question is open: answer it or close it first";
    // the page can be opened to look at what is going on, as here
    if ((turns || controller) && text !== "/tracker") return "still answering: one turn at a time";
    animator.input();
    editor.remember(text);
    enter(text);
    schedule();
    return undefined;
  }

  /** The page's keys, for the menu on screen only: never the prompt typed here, nor a permission, which has its card. */
  function keysFromPage(keys: string[]): string | undefined {
    for (const key of keys) {
      const overlay = overlays.at(-1);
      if (closed || suspended || !overlay || permissions.has(overlay)) return "that menu is closed";
      onKey(key);
    }
    return undefined;
  }

  /** What is in the background, for the page's window: it lists and stops also during an answer, as the view of /jobs b1. */
  const jobsForPage: TrackerOptions["jobs"] = {
    list: () => {
      const going = sendable();
      return { list: background.live(), ...(going && { sendable: going }) };
    },
    output: (id) => background.get(id)?.page(),
    stop: (id) => {
      const stopping = background.stop(id);
      if (stopping.length) entries.push({ kind: "info", text: `stopping ${stopping.join(", ")}` });
      schedule();
      return stopping;
    },
    send: () => {
      if (!sendable() || !toBackground()) return "nothing to send to the background now";
      schedule();
      return undefined;
    },
  };

  /** Esc, from the page: an open permission is refused, and the turn stops. */
  function stopFromPage(): boolean {
    if (lent) {
      lent.stop.abort();
      return true;
    }
    if (!controller) return false;
    const stopping = controller;
    if (feed.state.ask) feed.answer(feed.state.ask.id, "no");
    stopping.abort();
    return true;
  }

  /** The page saved, renamed, deleted or chose a stack: this session follows the config, and its stack starts again. */
  function builderChanged(change: { saved?: string; previous?: string; deleted?: string; active?: string | null }): void {
    const before = stackName;
    if (change.active !== undefined) stackName = change.active ?? undefined;
    else if (change.previous && stackName === change.previous) stackName = change.saved;
    else if (change.deleted && stackName === change.deleted) stackName = undefined;
    const touched = stackName !== before || (!!stackName && (change.saved === stackName || change.previous === stackName));
    if (touched) {
      void runner?.close();
      runner = undefined;
    }
    const what = change.active !== undefined ? (change.active ? `the stack ${change.active} answers now` : "the model answers now") : change.deleted ? `deleted the stack ${change.deleted}` : `saved the stack ${change.saved}${change.previous ? ` (was ${change.previous})` : ""}`;
    entries.push({ kind: "info", text: `stack builder: ${what}${touched && stackName && change.active === undefined ? " · it answers here from the next prompt" : ""}` });
    schedule();
  }

  /** The last message the triage gave to the model alone runs on the whole stack. */
  function stackAgain(): void {
    if (!stackName) entries.push({ kind: "info", text: "no stack answers now · /stack chooses one" });
    else if (!triaged) entries.push({ kind: "info", text: "the last message already went to the stack: /stack again runs on the whole stack a message the triage gave to the model alone" });
    else {
      const { text, mentions } = triaged;
      void turn(() => sendStack(stackName!, text, true, { mentions }));
    }
  }

  /** What the triage does now, for /status and /triage. */
  function triageLine(): string {
    const model = core.triageModel;
    if (!model) return core.config.triage === false ? "off · the stack takes every message (/triage default turns it on)" : "no model yet · the stack takes every message (/model chooses one)";
    return `${describe(model)}${chosenTriage(core.config) ? "" : " (the default: your model)"} · ${stackName ? `reads each message before ${stackName}` : "reads the messages when a stack answers"}`;
  }

  /** What the fallback does now, for /status and /fallback. */
  function fallbackLine(): string {
    const f = core.fallback;
    if (!f) return "none · when something fails, nothing answers in its place (/fallback chooses a model)";
    return `${f.models.map(describe).join(" → ")} · ${f.covers ? "effort on: does the work that failed" : "effort off: explains what failed and where"}`;
  }

  /** Changes the fallback (its models, its effort), saved in the config like /model does. */
  function changeFallback(change: { models?: string[]; effort?: boolean }): void {
    try {
      const now = core.setFallback(change);
      entries.push({ kind: "info", text: now ? `fallback: ${fallbackLine()} · saved in the config` : "fallback off: when something fails, nothing answers in its place · saved in the config" });
    } catch (e) {
      entries.push({ kind: "error", text: `fallback: ${(e as Error).message}` });
    }
  }

  /** /fallback: the model browser (a model to choose), a list of names, effort on or off, or off. */
  function fallbackCommand(words: string[]): void {
    const [first, second] = words;
    if (!first) return openFallback();
    if (first === "off" || first === "none") return changeFallback({ models: [] });
    if (first === "effort") {
      if (second === "on" || second === "off") return changeFallback({ effort: second === "on" });
      entries.push({ kind: "error", text: "/fallback effort on (it does the work that fails) or /fallback effort off (it explains what failed and where)" });
      return;
    }
    changeFallback({ models: words });
  }

  function openFallback(): void {
    openBrowser({
      core,
      title: "Fallback",
      current: () => core.fallback?.models[0],
      choose: (ref) => changeFallback({ models: ref ? [ref] : [] }),
      moved: () => {},
      push: (o) => overlays.push(o),
      pop: () => void overlays.pop(),
      close: () => void (overlays = []),
      update: schedule,
    });
  }

  /** The MCP servers in a few words: each with how it is. */
  function mcpLine(): string {
    const list = workspace.mcp?.list() ?? [];
    if (!list.length) return "none · kli mcp add adds one, or a .mcp.json in this folder";
    return list.map((s) => `${s.name} ${stateWords(s)}`).join(" · ") + " · /mcp";
  }

  /** Where the overlays of /mcp and of the approval go. */
  const overlayHost: OverlayHost = {
    push: (o) => overlays.push(o),
    remove: (o) => (overlays = overlays.filter((x) => x !== o)),
    schedule: () => schedule(),
    info: (text) => entries.push({ kind: "info", text }),
  };

  /** The sources of entropy, for /status: NIST's beacon, built in, and the config's physical ones. */
  function entropyLine(): string {
    const sources = Object.entries(core.config.entropy ?? {});
    return ["nist (NIST's beacon, built in)", "system (this machine's generator, built in)", ...sources.map(([name, e]) => `${name} ${e.url}`)].join(" · ") + (sources.length ? "" : " · /entropy points at an rfentropy's API");
  }

  /** A physical source now, in a few words: healthy, not healthy and why, or not answering. */
  async function entropyHealth(name: string, url: string): Promise<string> {
    try {
      const h = await physicalHealth(name, url, { ms: ENTROPY_LOOK_MS });
      const failed = h.checks.filter((c) => !c.ok);
      if (h.ok && !failed.length) return `healthy (${h.checks.map((c) => c.name).join(", ")})`;
      return `not healthy, so it gives no seed: ${failed.map((c) => `${c.name}: ${c.detail}`).join("; ") || "it says it is not ok"}`;
    } catch (e) {
      // the address is beside it on screen: "did not answer: nothing in 3 s"
      return (e as Error).message.replace(`the source ${name} (${url}) `, "").replace(/ \(https?:\/\/[^)\s]*\)/, "");
    }
  }

  /** /entropy and /entropy <name>: the sources and how the physical ones are now. */
  function showEntropy(only?: string): void {
    const sources = Object.entries(core.config.entropy ?? {}).filter(([name]) => !only || name === only);
    const built: Pair[] = [
      ["nist", "NIST's beacon, built in: public, checked by anyone, the pre-registrations' seed"],
      ["system", "this machine's generator, built in: private, always there, a run's seed when it takes no pulse"],
    ];
    const nist = built.filter(([name]) => !only || only === name);
    const how: Block[] = only
      ? []
      : [
          {
            title: "Commands",
            pairs: [
              ["/entropy <url>", "points a physical source at an rfentropy's API (rfent serve), named after its host: /entropy http://gpubox:8787"],
              ["/entropy <name> <url>", "the same with the name you give, or another address for one there is"],
              ["/entropy <name> off", "takes it out"],
            ],
            lines: [
              'In a runbook: env.seed = pulse("nist"); or pulse("<name>") for a physical one.',
              'If one fails, ?? takes the next: pulse("<name>") ?? pulse("nist") ?? pulse("system").',
            ],
          },
        ];
    const show = (pairs: Pair[]) => entries.push({ kind: "info", text: "", blocks: [{ title: only ? undefined : "Sources", pairs }, ...how] });
    if (!sources.length) return void show(nist);
    // each physical source: its address, and under it what its health said
    void Promise.all(sources.map(([name, e]) => entropyHealth(name, e.url))).then((health) => {
      show([...nist, ...sources.map(([name, e], i): Pair => [name, `${e.url}\n${health[i]}`])]);
      schedule();
    });
  }

  /**
   * /entropy: the sources of entropy and their health. /entropy <url> (the name from its host) or /entropy <name>
   * <url> points a physical one at an rfentropy's API, saved in the config like /fallback does; /entropy <name> off
   * takes it out.
   */
  function entropyCommand(words: string[]): void {
    const names = Object.keys(core.config.entropy ?? {});
    const [first, second] = words;
    const fail = (text: string) => void entries.push({ kind: "error", text: `entropy: ${text}` });
    if (!first) return showEntropy();
    if (words.length > 2) return fail("/entropy, /entropy <url>, /entropy <name> <url> or /entropy <name> off");
    if (first === "off" || second === "off") {
      const name = first === "off" ? (second ?? (names.length === 1 ? names[0] : undefined)) : first;
      if (!name) return fail(names.length ? `which one? ${names.map((n) => `/entropy ${n} off`).join(" or ")}` : "there is no physical source to take out");
      try {
        core.setEntropy(name);
        entries.push({ kind: "info", text: `entropy: ${name} taken out · saved in the config` });
      } catch (e) {
        fail((e as Error).message);
      }
      return;
    }
    if (!second && (first === "nist" || first === "system" || names.includes(first))) return showEntropy(first);
    let name: string;
    let url: string;
    try {
      url = entropyUrl(second ?? first);
      name = second ? first : entropyName(url);
      core.setEntropy(name, url);
    } catch (e) {
      return fail((e as Error).message);
    }
    entries.push({ kind: "info", text: `entropy: ${name} → ${url} · saved in the config · in a runbook: env.seed = pulse("${name}");` });
    void entropyHealth(name, url).then((health) => {
      entries.push({ kind: "info", text: "", blocks: [{ pairs: [[name, `${url}\n${health}`]] }] });
      schedule();
    });
  }

  /** Makes `ref` the triage model (false = off, none = the default: the config's model), saved in the config like /model does. */
  function chooseTriage(ref?: string | false): void {
    try {
      const now = core.setTriage(ref);
      entries.push({ kind: "info", text: now ? `triage: ${describe(now)}${ref ? "" : " (the default: your model)"} reads each message before a stack · saved in the config` : ref === false ? "triage off: the stacks take every message · saved in the config" : "triage on, with your model: there is none yet (/model chooses one) · saved in the config" });
      warmTriage();
    } catch (e) {
      entries.push({ kind: "error", text: `triage: ${(e as Error).message}` });
    }
  }

  /** The stack that answers gets its triage model ready in the background (a tunnel, a model to load). */
  function warmTriage(): void {
    if (!stackName) return;
    try {
      runner ??= stackRunner(stackName);
      runner.warmTriage();
    } catch {} // a stack that does not load says so on the first message
  }

  function openTriage(): void {
    openBrowser({
      core,
      title: "Triage",
      current: () => core.triageModel,
      choose: chooseTriage,
      moved: () => {},
      push: (o) => overlays.push(o),
      pop: () => void overlays.pop(),
      close: () => void (overlays = []),
      update: schedule,
    });
  }

  function command(line: string): void {
    const [name] = line.split(/\s+/);
    if (name === "/exit" || name === "/quit") return finish(0);
    // a prompt of an MCP server: a message to the model, not a command of Kli's
    const prompt = name!.length > 1 ? workspace.mcp?.findPrompt(name!.slice(1)) : undefined;
    if (prompt) return askPrompt(prompt, line);
    // the command stays on screen, as in Claude Code: what it says comes under it, and the next one starts apart
    entries.push({ kind: "command", text: line });
    if (name === "/stackbuilder") return openBuilder();
    if (name === "/runbookbuilder") return openRunbookBuilder(line.split(/\s+/)[1]);
    if (name === "/tracker") return openTracker(line.split(/\s+/)[1]);
    if (name === "/folder") return folderCommand(line.slice(name.length).trim());
    if (name === "/timemachine") return timeMachine(line.split(/\s+/)[1]);
    if (name === "/trackmode") return trackmodeCommand(line.split(/\s+/).slice(1).filter(Boolean));
    if (name === "/model") {
      const wanted = line.split(/\s+/)[1];
      if (wanted) switchTo(wanted);
      else openModels();
    } else if (name === "/stack") {
      const wanted = line.split(/\s+/)[1];
      if (wanted === "again") stackAgain();
      else if (wanted === "off" || wanted === "none") chooseStack(undefined);
      else if (wanted) chooseStack(wanted);
      else openStacks();
    } else if (name === "/fallback") {
      fallbackCommand(line.split(/\s+/).slice(1).filter(Boolean));
    } else if (name === "/entropy") {
      entropyCommand(line.split(/\s+/).slice(1).filter(Boolean));
    } else if (name === "/triage") {
      const wanted = line.split(/\s+/)[1];
      if (wanted === "off" || wanted === "none") chooseTriage(false);
      else if (wanted === "on" || wanted === "default") chooseTriage(undefined);
      else if (wanted) chooseTriage(wanted);
      else openTriage();
    } else if (name === "/new" || name === "/clear") {
      const chosen = session.model;
      workspace.forget();
      trace = core.trace("tui");
      past = undefined;
      merged = [];
      told = [];
      feed.begin(false);
      tracker?.follow(trace);
      session = core.session("tui", workspace, trace);
      if (chosen) session.model = chosen;
      // the stack's nodes start their conversations again too
      void runner?.close();
      runner = undefined;
      lastStack = undefined;
      lastExchange = undefined;
      missed = [];
      triaged = undefined;
      entries = [];
      last = undefined;
      totals = { prompts: 0, tokens: 0 };
      status = { kind: "ready" };
      // like /clear in Claude Code: the screen and its scrollback start again
      reprint();
    } else if (name === "/jobs") {
      jobs(line.split(/\s+/).slice(1));
    } else if (name === "/runbook") {
      runbookCommand(line.slice(name.length).trim());
    } else if (name === "/ide") {
      ideCommand(line.split(/\s+/).slice(1).filter(Boolean));
    } else if (name === "/mcp") {
      if (workspace.mcp) openMcp(workspace.mcp, overlayHost);
      else entries.push({ kind: "info", text: `no MCP servers · add one with kli mcp add (or "mcpServers" in the config, or a .mcp.json in this folder), then start kli again` });
    } else if (name === "/stats") {
      const id = session.id;
      entries.push({
        kind: "chart",
        draw: (cols) => statsReport(collectStats(core.sessionsDir, { sessions: [id] }), `This session · ${id}`, cols, tokens, true),
      });
    } else if (name === "/status") {
      const home = (path: string) => path.replace(homedir(), "~");
      entries.push({
        kind: "info",
        text: "",
        blocks: [
          {
            title: "Who answers",
            pairs: [
              ["model", current() ?? "none yet"],
              ["stack", stackName ? `${stackName} answers (/stack off: the model)` : "none · the model answers (/stack chooses one)"],
              ["triage", triageLine()],
              ["fallback", fallbackLine()],
            ],
          },
          {
            title: "Here",
            pairs: [
              ["folder", home(workspace.root)],
              ["tools", workspace.mode === "plan" ? "read only (plan mode)" : workspace.mode === "acceptEdits" ? "edit without asking" : "ask before writing or running"],
              ["instructions", workspace.loaded.map((f) => f.shown).join(" · ") || "none · Kli reads AGENTS.md and CLAUDE.md here, in the folders above and in ~/.kli"],
              ["editor", link ? `${link.name}${link.version ? ` ${link.version}` : ""} · edits open there too, its problems are a tool (/ide off unlinks)` : "none · /ide links VS Code, with Kli's extension"],
              ["entropy", entropyLine()],
              ["mcp", mcpLine()],
              ["trackmode", core.config.trackmode ? "on · the /tracker page opens with each session" : "off · /trackmode on opens the /tracker page with each session"],
            ],
          },
          {
            title: "Session",
            pairs: [
              ["user", core.user],
              ["session", home(session.trace.file)],
              ["config", home(core.configPath ?? "")],
              ["keys", home(envFile())],
            ],
          },
        ],
      });
    } else {
      if (name !== "/help") entries.push({ kind: "error", text: `unknown command: ${name}` });
      // the prompts of the MCP servers connected, after Kli's commands
      const prompts = workspace.mcp?.prompts() ?? [];
      const mcp: Block[] = prompts.length ? [{ title: "MCP prompts", pairs: prompts.map((p): Pair => [promptUsage(p), p.prompt.description ?? p.prompt.title ?? `a prompt of ${p.server}`]) }] : [];
      entries.push({ kind: "info", text: "", blocks: [SESSION_HELP[0]!, ...mcp, ...SESSION_HELP.slice(1)] });
    }
  }

  /** The folder's files for the menu of @: listed in the background, and the menu follows when they come. */
  function listPaths(): void {
    if (paths.going || Date.now() - paths.at < PATHS_MS) return;
    paths.going = true;
    void projectPaths(workspace.root)
      .catch(() => [])
      .then((list) => {
        paths = { list, at: Date.now(), going: false };
        if (menu || openable) lookUp();
        schedule();
      });
  }

  /** The last key typed or erased text: only then the menu of @ opens (never on a prompt ↑ brought back, or a paste). */
  let openable = false;

  /** The menu of @ for what is at the caret now: opened, narrowed or closed. */
  function lookUp(): void {
    const first = editor.chars[0];
    // a ! command is the shell's, and a /command has its own words
    const typed = first === "!" || first === "/" ? undefined : mentionAt(editor.chars, editor.cursor);
    if (typed?.start !== menuClosed) menuClosed = undefined;
    if (!typed || menuClosed !== undefined || !(menu || openable)) return void (menu = undefined);
    if (!menu) listPaths();
    // in plan mode nothing is read from a server
    const items = suggest(typed.query, workspace.root, paths.list, workspace.mode === "plan" ? { servers: [], resources: [] } : offered(workspace.mcp?.list() ?? []));
    if (!items.length) return void (menu = undefined);
    // the suggestion chosen stays chosen while the same text is there (the list of files came, a server connected)
    const at = menu?.typed.query === typed.query ? items.findIndex((i) => i.value === menu!.items[menu!.index]?.value) : 0;
    menu = { typed, items, index: Math.max(0, at) };
  }

  /** The keys of the menu of @: ↑/↓ choose, Enter and Tab take, Esc closes; says whether the key was the menu's. */
  function menuKey(key: string): boolean {
    if (!menu) return false;
    const n = menu.items.length;
    switch (key) {
      case "\x1b[A":
      case "\x1bOA":
      case "\x10":
        menu.index = (menu.index - 1 + n) % n;
        return true;
      case "\x1b[B":
      case "\x1bOB":
      case "\x0e":
        menu.index = (menu.index + 1) % n;
        return true;
      case "\x1b":
        menuClosed = menu.typed.start;
        menu = undefined;
        return true;
      case "\r":
        // typed whole already: Enter sends the message, as without the menu
        if (complete(menu)) {
          const { typed, items, index } = menu;
          menu = undefined;
          // a folder gone into with Tab still has its quotes open
          if (editor.chars[typed.start + 1] === '"' && (typed.end === typed.start + 2 || editor.chars[typed.end - 1] !== '"')) editor.replace(typed.start, typed.end, mentionText(items[index]!.value));
          return false;
        }
        take(false);
        return true;
      case "\t":
        // a folder just entered: on to what it has
        if (complete(menu) && n > 1) menu.index = (menu.index + 1) % n;
        else take(true);
        return true;
    }
    return false;
  }

  /** Writes the suggestion chosen in the prompt. Tab goes into a folder; a server and an address with blanks go on too. */
  function take(tab: boolean): void {
    const { typed, items, index } = menu!;
    const { kind, value } = items[index]!;
    const on = kind === "server" || kind === "template" || (kind === "folder" && tab);
    const space = !on && !/^\s/.test(editor.chars[typed.end] ?? "");
    editor.replace(typed.start, typed.end, mentionText(value, on) + (space ? " " : ""));
    menu = undefined;
    openable = on;
    lookUp();
  }

  function onKey(key: string): void {
    animator.input();
    const overlay = overlays.at(-1);
    if (overlay) {
      overlay.key(key);
      if (!overlays.length) maybeWake();
      return schedule();
    }
    const busy = !!controller;
    if (menuKey(key)) return schedule();
    const was = editor.text;
    // the editing keys are Claude Code's (input.ts); Enter, Esc, Ctrl+C, ↑/↓ and the rest are the screen's
    if (!editKey(editor, key))
      switch (key) {
        case "\r": {
          // a backslash before Enter makes a new line, also while an answer comes
          if (editor.continued()) break;
          // the page can be opened to look at what is going on
          if (busy && editor.text.trim() !== "/tracker") {
            entries.push({ kind: "info", text: "still answering · Esc or Ctrl+C stops it" });
            break;
          }
          const text = editor.submit().trim();
          if (!text) break;
          enter(text);
          break;
        }
        case "\x03": // Ctrl+C: Ctrl+_ brings back a prompt it cleared
          if (busy) controller!.abort();
          else if (editor.chars.length) editor.clear();
          else finish(0);
          break;
        case "\x1b": // Esc
          if (busy) controller!.abort();
          break;
        case "\x02": {
          if (!toBackground()) entries.push({ kind: "info", text: "nothing to send to the background · ctrl+b takes a command the model waits for, a runbook or a CLI agent at work" });
          break;
        }
        case "\x1b[Z": // Shift+Tab: ask before edits → accept edits → plan (read only)
          workspace.mode = MODES[(MODES.indexOf(workspace.mode) + 1) % MODES.length]!;
          break;
        case "\x04": // Ctrl+D
          if (!editor.chars.length && !busy) finish(0);
          else editor.del();
          break;
        // ↑/↓ (and Ctrl+P/Ctrl+N) go over the prompt's rows; from the first or the last, through the prompts sent
        case "\x1b[A":
        case "\x1bOA":
        case "\x10":
          if (!editor.vertical(-1, inputWidth(size().cols))) editor.recall(-1);
          break;
        case "\x1b[B":
        case "\x1bOB":
        case "\x0e":
          if (!editor.vertical(1, inputWidth(size().cols))) editor.recall(1);
          break;
        case "\x0c": // Ctrl+L
          reprint();
          break;
      }
    openable = (key.startsWith("text:") || key === "\x7f" || key === "\b") && editor.text !== was;
    lookUp();
    schedule();
  }

  const reader = new KeyReader();
  const onData = (data: string) => {
    for (const key of reader.read(data)) onKey(key);
  };
  // what went to the scrollback was wrapped at the old width: everything is printed again at the new one
  const onResize = () => reprint();
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    // the conversation stays on the terminal; only the live part goes
    eraseLive();
    out.write("\x1b[?2004l\x1b[?25h");
    if (input.isTTY) input.setRawMode(false);
  };

  out.write("\x1b[?2004h");
  input.setRawMode(true);
  input.setEncoding("utf8");
  input.on("data", onData);
  input.resume();
  out.on("resize", onResize);
  process.once("exit", restore);
  const terminate = () => finish(143);
  process.once("SIGTERM", terminate);
  if (workspace.mcp) {
    const hub = workspace.mcp;
    hub.onChange = () => schedule();
    if (hub.projectError) entries.push({ kind: "error", text: hub.projectError });
    askApproval(hub, overlayHost);
  }
  if (core.config.trackmode || page) openTracker();
  schedule();
  warmTriage();
  void linkHere();
  // what was typed while the terminal's colors were asked
  const early = takeTypedAhead();
  if (early) onData(early);

  const end = await done;
  closed = true;
  unlink();
  controller?.abort();
  for (const r of runbooks.values()) r.stop.abort();
  // what the model left running in the background stops with Kli
  await workspace.close();
  await runner?.close();
  await Promise.all([builder?.stop(), runbookBuilder?.stop(), tracker?.stop()]);
  clearInterval(ticker);
  if (following) clearInterval(following.refresh);
  clearTimeout(animation);
  input.off("data", onData);
  out.off("resize", onResize);
  input.pause();
  // the last settled entries go to the scrollback, and the live part leaves
  const rest = settle(size().cols);
  eraseLive();
  out.write(rest.map((row) => row + "\x1b[0m\r\n").join(""));
  restore();
  process.off("exit", restore);
  process.off("SIGTERM", terminate);
  const used = totals.prompts > 0 ? ` · session ${session.id}` : "";
  out.write(dim(typeof end === "number" ? `met · bye${used}` : `→ ${shownFolder(end.folder)}${used}`, true) + "\n");
  return end;
}
