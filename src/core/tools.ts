import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, posix, relative, resolve } from "node:path";
import { diffCount, lineDiff, type DiffLine } from "./diff.ts";
import type { FileProblems, ProposedFile } from "./editor.ts";
import { cutMiddle, duration, Job } from "./jobs.ts";
import { globPlace, isDenied, walkGlob } from "./glob.ts";
import { foldersBelow, InstructionReader, loadInstructions, type InstructionFile } from "./instructions.ts";
import { Links, within, type WayOut } from "./links.ts";
import { covers, foldersAfter, linksWritten, parseCommand, readsThrough, ruleFor, sameRule, writesOutside, type CommandRule } from "./shell.ts";
import { LIST_RESOURCES, READ_RESOURCE, type McpHub } from "./mcp/hub.ts";
import type { CliJobLike, ToolSpec } from "./providers/provider.ts";
import type { ToolCall } from "./types.ts";

/**
 * The tools the model may ask for, the same as Claude Code's: Read, Glob and Grep look around; Write and Edit change
 * files; Bash runs a command. They work in the folder where Kli runs. Reading inside it is free; writing and running
 * ask first (unless the mode or an earlier "don't ask again" says yes), and anything outside it always asks.
 */
export type PermissionMode = "default" | "acceptEdits" | "plan";
export const MODES: PermissionMode[] = ["default", "acceptEdits", "plan"];

/** A link in the folder that a tool goes through to a place outside it, to read or to write there. */
export interface Passage extends WayOut {
  write: boolean;
}

export interface PermissionRequest {
  tool: string;
  /** "Write soma.py", "Run python3 soma.py". */
  title: string;
  /** What would change (a diff), or the command. */
  diff?: DiffLine[];
  command?: string;
  /** The file a Write or an Edit would change, whole before and after: a linked editor shows it as a diff. */
  file?: ProposedFile;
  /** What an MCP tool would get: its arguments, as JSON. */
  input?: string;
  /** How to let it through without a question, said when there is no one to ask. */
  hint?: string;
  /** The links it goes through to places outside the folder. "Don't ask again", when there is one, covers them too. */
  links?: Passage[];
  /**
   * What "don't ask again" would cover in this session: every edit, where its links lead, the commands that start like
   * this one (each part of a line joined by && ; |), or nothing (outside the folder, or a command that can hide
   * another: `why`).
   */
  scope: { kind: "edits" } | { kind: "links" } | { kind: "command"; rules: CommandRule[] } | { kind: "mcp"; server: string; tool: string } | { kind: "outside" } | { kind: "once"; why: string };
}
export type Answer = "yes" | "always" | "no";

export interface ToolResult {
  ok: boolean;
  /** What goes back to the model. */
  output: string;
  /** One line for people: "Read 113 lines", "Wrote 24 lines to soma.py". */
  summary: string;
  /** The person said no: the turn stops so they can say what to do instead. */
  refused?: boolean;
  /** It needed the person's permission and there was no one to ask: refused without stopping the turn. */
  denied?: boolean;
  diff?: DiffLine[];
}

/**
 * What plan mode keeps: the tools that look, Bash for the commands that only read (ls, git log…), following or
 * stopping a command already in the background, and the problems a linked editor shows.
 */
const READ_ONLY = new Set(["Read", "Glob", "Grep", "Bash", "BashOutput", "KillBash", "Diagnostics"]);
const MAX_LINES = 2000;
const MAX_LINE = 2000;
const MAX_OUTPUT = 30_000;

const string = (description: string) => ({ type: "string", description });
const integer = (description: string) => ({ type: "integer", description });
const spec = (name: string, description: string, properties: Record<string, unknown>, required: string[]): ToolSpec => ({
  name,
  description,
  parameters: { type: "object", properties, required },
});

export const TOOL_SPECS: ToolSpec[] = [
  spec(
    "Read",
    "Reads a text file and returns its lines numbered like `cat -n`. For a long file, read it in parts with offset and limit. Read a file before changing it.",
    { file_path: string("The file, absolute or relative to the working directory"), offset: integer("First line to read (1-based)"), limit: integer("How many lines (default 2000)") },
    ["file_path"],
  ),
  spec(
    "Write",
    "Writes a file (creating its folders), replacing what was there. To change part of an existing file use Edit; an existing file must be Read first.",
    { file_path: string("The file, absolute or relative to the working directory"), content: string("The whole new content") },
    ["file_path", "content"],
  ),
  spec(
    "Edit",
    "Replaces old_string with new_string in a file that was Read. old_string must match exactly, indentation included, and appear once (or set replace_all).",
    { file_path: string("The file"), old_string: string("The exact text to replace"), new_string: string("The text to put in its place"), replace_all: { type: "boolean", description: "Replace every occurrence" } },
    ["file_path", "old_string", "new_string"],
  ),
  spec(
    "Glob",
    "Finds files and folders whose path matches a pattern such as * (what is in a folder), **/*.ts or src/**/*.json, newest first; folders end with /.",
    { pattern: string("The glob pattern"), path: string("Folder to search in (default: the working directory)") },
    ["pattern"],
  ),
  spec(
    "Grep",
    "Searches the contents of files with a regular expression (ripgrep). output_mode: files_with_matches (default), content (matching lines with their numbers) or count.",
    { pattern: string("The regular expression"), path: string("File or folder (default: the working directory)"), glob: string("Only files matching this glob, e.g. *.ts"), output_mode: string("files_with_matches, content or count") },
    ["pattern"],
  ),
  spec(
    "Bash",
    "Runs a shell command in the working directory and returns its output (stdout and stderr together) and exit code. Use it to run code, tests, builds and deploys, not to read or write files (use the other tools). Commands that only read inside the folder (ls, cat, git status, git log…) run at once; the others ask the person first. It has no terminal: nothing can be typed into it, so use non-interactive flags (--yes); what needs a password or a login, ask the person to run with ! in Kli. For what keeps running (a dev server, a watcher, a long deploy) set run_in_background and read what it printed with BashOutput. When a background command ends, Kli tells you, even if the person said nothing since: to look at something later or to be told when a long command ends (check the pull request again in 30 minutes), run it in the background (sleep 1800 && gh pr checks 12) and end your turn, instead of waiting with sleep or reading BashOutput again and again.",
    {
      command: string("The command"),
      timeout: integer("Milliseconds before it is stopped (default 120000, at most 600000); not for background commands"),
      run_in_background: { type: "boolean", description: "Start it and return at once with its id (b1); you are told when it ends; read its output with BashOutput, stop it with KillBash" },
    },
    ["command"],
  ),
  spec("BashOutput", "What a background command printed since you last read it, and whether it is still running.", { bash_id: string("The id Bash gave, such as b1") }, ["bash_id"]),
  spec("KillBash", "Stops a background command and what it started.", { bash_id: string("The id Bash gave, such as b1") }, ["bash_id"]),
];

/**
 * Only while an editor is linked (core/editor.ts): Claude Code has it as its extension's getDiagnostics; Kli, which
 * has no MCP yet, as a tool of its own.
 */
export const DIAGNOSTICS_SPEC: ToolSpec = spec(
  "Diagnostics",
  "The problems the person's editor shows (errors and warnings of its language servers), with the line and the message. Give file_path for one file; without it, every file of the working directory the editor has problems for. Use it after changing code, to see whether the editor found errors, before a build or the tests. Right after an edit the editor may take a moment to check the file again.",
  { file_path: string("One file, absolute or relative to the working directory (default: all the editor knows)") },
  [],
);

/** The editor the person works in, when Kli is linked to one (core/editor.ts). */
export interface WorkspaceEditor {
  /** "Visual Studio Code". */
  name: string;
  /** Shows an edit as a diff to accept or reject: undefined when it closed without a choice, or the editor went away. */
  review(file: ProposedFile, title: string, signal: AbortSignal): Promise<"yes" | "no" | undefined>;
  diagnostics(file?: string): Promise<FileProblems[]>;
  /** What the model should hear with the person's message: the file in front and the lines selected (core/editor.ts). */
  context?(root: string): { text: string; file: string; lines?: string } | undefined;
}

const lines = (n: number) => `${n} line${n === 1 ? "" : "s"}`;
const cut = (text: string, max = MAX_OUTPUT) => (text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text);

/** A line with its spaces evened out: none at the ends, one between words. */
const even = (line: string) => line.trim().replace(/\s+/g, " ");

/**
 * The only place in the file where `old` is, but for its spaces (indentation, spaces between words): the whole lines
 * there, numbered from 1. Its first line may start in the middle of the file's, its last end before the file's. None
 * when there is no such place, or more than one: then the model must give the text again.
 */
export function sameButSpaces(file: string, old: string): { from: number; to: number; text: string } | undefined {
  const want = old.split("\n").map(even);
  if (!want.some(Boolean)) return undefined;
  const have = file.split("\n");
  const last = want.length - 1;
  const fits = (at: number) =>
    want.every((w, k) => {
      const line = even(have[at + k]!);
      if (want.length === 1) return line.includes(w);
      return k === 0 ? line.endsWith(w) : k === last ? line.startsWith(w) : line === w;
    });
  let found: number | undefined;
  for (let at = 0; at + want.length <= have.length; at++) {
    if (!fits(at)) continue;
    if (found !== undefined) return undefined;
    found = at;
  }
  if (found === undefined) return undefined;
  return { from: found + 1, to: found + want.length, text: have.slice(found, found + want.length).join("\n") };
}

/** What a call gives when the person stops the turn, before it starts or in the middle of it. */
const STOPPED: ToolResult = { ok: false, output: "Stopped: the person stopped this turn.", summary: "stopped" };

/** What `work` gives, or undefined as soon as the person stops: for work that cannot be stopped, and ends by itself. */
async function unlessStopped<T>(work: Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  if (!signal) return work;
  let leave!: () => void;
  const stopped = new Promise<undefined>((resolve) => (leave = () => resolve(undefined)));
  signal.addEventListener("abort", leave, { once: true });
  try {
    return await Promise.race([work, stopped]);
  } finally {
    signal.removeEventListener("abort", leave);
  }
}

/** What a search had no permission to look in, for the model: what was found may not be all there is. */
const skipped = (paths: string[]) => (paths.length ? `\n… not searched, no permission to read: ${paths.slice(0, 5).join(", ")}${paths.length > 5 ? ` and ${paths.length - 5} more` : ""}` : "");
/** The same in the line for people. */
const skippedCount = (n: number) => (n ? ` · ${n} not readable` : "");

const tilde = (path: string) => path.replace(homedir(), "~");
const some = (names: string[]) => `${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`;

/** Where the links of a question lead: "vendor leads to ~/shared, outside the folder". */
export const describeLinks = (links: Passage[]): string => `${some(links.map((l) => `${l.link} leads to ${tilde(l.to)}`))}, outside the folder`;

/** What "don't ask again" lets for them: "what vendor leads to", "writing where vendor leads"; after a command's rules, "this link (read)". */
export function describePasses(links: Passage[], afterRules = false): string {
  const [read, write] = [links.some((l) => !l.write), links.some((l) => l.write)];
  const one = links.length === 1;
  if (afterRules) return `${one ? "this link" : "these links"} (${[...(read ? ["read"] : []), ...(write ? ["write"] : [])].join(" and ")})`;
  const where = one ? `${links[0]!.link} leads` : "these links lead";
  return !write ? `what ${where} to` : `${read ? "reading and writing" : "writing"} where ${where}`;
}

/** The working folder and what has been allowed in it during the session. */
export class Workspace {
  mode: PermissionMode = "default";
  /**
   * Asks the person; without it (no terminal), whatever needs permission is refused. `signal`: the question was
   * answered elsewhere (in the linked editor) or the turn was stopped, and it leaves the screen.
   */
  ask?: (request: PermissionRequest, signal?: AbortSignal) => Promise<Answer>;
  /** The editor Kli is linked to: an edit opens there too, the problems it shows are a tool. */
  editor?: WorkspaceEditor;
  /** Why no one is asked, said when something is refused for that (default: there is no terminal). */
  alone?: string;
  /**
   * How file edits go through where no one is asked, said only when an edit is refused: it lets no command and no
   * MCP tool through, and a model told so repeated it to the person (default, with no `alone`: the accept edits mode).
   */
  editsWay?: string;
  /** The box the commands run in (a node that writes: core/fence.ts). */
  fence?: { wrap(argv: string[]): string[] };
  private readonly read = new Set<string>();
  private edits = false;
  /** The question on screen, which the next one waits for. */
  private asking: Promise<void> = Promise.resolve();
  /** The commands allowed for the session ("don't ask again"). */
  readonly rules: CommandRule[] = [];
  /**
   * Where the links of the folder may lead without a question for the rest of the session: by the place, so that a
   * link changed to lead elsewhere asks again. To write there lets it be read too.
   */
  passes: Passage[] = [];
  /** The MCP servers of the session, whose tools the model gets besides these (not in plan mode). */
  mcp?: McpHub;
  /** The MCP tools allowed for the session ("don't ask again"), as server/tool. */
  private readonly mcpAllowed = new Set<string>();
  private reader: InstructionReader;
  /** The AGENTS.md and CLAUDE.md files the model has, in the order it got them. */
  loaded: InstructionFile[] = [];
  /** Commands in the background, by id. */
  readonly jobs = new Map<string, Job>();
  /** Called when a background command ends. */
  onJobEnd?: (job: Job) => void;
  private nextJob = 1;
  /** CLIs that went on after their answer (a command they left running, a schedule of their own), by id: a1, a2… */
  readonly agents = new Map<string, CliJobLike>();
  private nextAgent = 1;
  /** The command a Bash call is waiting for, and how to let the call go on while it keeps running. */
  private foreground?: { job: Job; release: () => void };

  constructor(
    readonly root = process.cwd(),
    /** Where the person's own instructions are (~/.kli). */
    private readonly userDir?: string,
  ) {
    this.reader = new InstructionReader(root);
  }

  /**
   * A new session: what the person allowed in the last one is asked again, also by a runbook still running, and a file
   * is read before it changes. The mode stays: it is on the screen, and Shift+Tab is how it changes.
   */
  forget(): void {
    this.edits = false;
    this.rules.length = 0;
    // emptied, not replaced: the stacks and the runbooks have this same list
    this.passes.length = 0;
    this.mcpAllowed.clear();
    this.read.clear();
  }

  /** The instruction files for a new session, read again from the disk: the person's, then each folder down to here. */
  instructions(): InstructionFile[] {
    this.reader = new InstructionReader(this.root);
    this.loaded = loadInstructions(this.reader, this.userDir);
    return this.loaded;
  }

  /**
   * The tools to offer: in plan mode, only the ones that look. The MCP tools stay out of plan mode: what a server says
   * a tool does (read only) is a hint, which the specification says not to trust.
   */
  specs(): ToolSpec[] {
    const all = this.editor ? [...TOOL_SPECS, DIAGNOSTICS_SPEC] : TOOL_SPECS;
    if (this.mode === "plan") return all.filter((t) => READ_ONLY.has(t.name));
    // the resources of the servers, as Claude Code lists and reads them, then each server's tools
    const mcp = [...(this.mcp?.resourceSpecs() ?? []), ...(this.mcp?.specs() ?? [])];
    return mcp.length ? [...all, ...mcp] : all;
  }

  /** A name of Kli's own tools: a server's tool with the same short name never takes its place. */
  private own(name: string): boolean {
    return TOOL_SPECS.some((t) => t.name === name) || name === DIAGNOSTICS_SPEC.name || name === LIST_RESOURCES || name === READ_RESOURCE;
  }

  /** The MCP tool behind a name the model used (its whole name, or its own when only one server has it). */
  private mcpTarget(name: string): { server: string; tool: string } | undefined {
    return this.own(name) ? undefined : this.mcp?.target(name);
  }

  /** "file_path" as an absolute path, and whether it is inside the working folder. */
  where(path: unknown): { abs: string; shown: string; inside: boolean } {
    const raw = String(path ?? "").replace(/^~(?=\/|$)/, homedir());
    const abs = resolve(this.root, raw);
    const rel = relative(this.root, abs);
    const inside = !rel.startsWith("..") && !isAbsolute(rel);
    return { abs, shown: inside ? rel || "." : tilde(abs), inside };
  }

  /** A short form of a call, for the screen: Read(src/x.ts), Bash(npm test). */
  label(call: ToolCall): string {
    if (this.mcpTarget(call.name)) return this.mcp!.label(call.name, call.input);
    const i = call.input;
    if ((call.name === LIST_RESOURCES || call.name === READ_RESOURCE) && this.mcp) {
      const where = [i.server, i.uri].filter((v) => typeof v === "string" && v).join(": ");
      return `${call.name}(${where.length > 80 ? where.slice(0, 79) + "…" : where})`;
    }
    const arg = i.file_path ?? i.pattern ?? i.command ?? i.bash_id ?? "";
    const shown = typeof i.file_path === "string" ? this.where(i.file_path).shown : String(arg);
    return `${call.name}(${shown.length > 80 ? shown.slice(0, 79) + "…" : shown})`;
  }

  /**
   * Undefined when it may go ahead, else what the call gives. `signal` is the turn's stop: it takes the question off
   * the screen, and a yes that comes with it, or after it, lets nothing run.
   */
  private async allowed(request: PermissionRequest, signal?: AbortSignal): Promise<ToolResult | undefined> {
    if (signal?.aborted) return STOPPED;
    const s = request.scope;
    const links = request.links ?? [];
    if (s.kind === "edits" && (this.mode === "acceptEdits" || this.edits)) return;
    if (s.kind === "links" && links.every((l) => this.passed(l))) return;
    if (s.kind === "mcp" && this.mcpAllowed.has(`${s.server}/${s.tool}`)) return;
    if (!this.ask) {
      const way = s.kind !== "edits" ? undefined : (this.editsWay ?? (this.alone === undefined ? "with --permission-mode acceptEdits, file edits go through" : undefined));
      return { ok: false, denied: true, output: `Not allowed: ${request.title} needs the person's permission${links.length ? ` (${describeLinks(links)})` : ""}, and ${this.alone ?? "there is no terminal to ask (run kli interactively)"}${way ? `; ${way}` : ""}.${request.hint ? ` ${request.hint}` : ""}`, summary: "needs permission" };
    }
    return this.inTurn(async () => {
      if (signal?.aborted) return STOPPED;
      // an "always" to the question before may already cover this one
      if (s.kind === "edits" && (this.mode === "acceptEdits" || this.edits)) return;
      if (s.kind === "links" && links.every((l) => this.passed(l))) return;
      if (s.kind === "command" && s.rules.every((r) => this.rules.some((had) => sameRule(had, r))) && links.every((l) => this.passed(l))) return;
      if (s.kind === "mcp" && this.mcpAllowed.has(`${s.server}/${s.tool}`)) return;
      const answer = await this.answer(request, signal);
      if (signal?.aborted) return STOPPED;
      if (answer === "no") return { ok: false, refused: true, output: "The person refused this action. Stop and wait for their instructions.", summary: "refused" };
      if (answer === "always") {
        if (s.kind === "edits") this.edits = true;
        if (s.kind === "command") this.rules.push(...s.rules.filter((r) => !this.rules.some((had) => sameRule(had, r))));
        if (s.kind === "mcp") this.mcpAllowed.add(`${s.server}/${s.tool}`);
        this.passes.push(...links.filter((l) => !this.passed(l)));
      }
    });
  }

  /**
   * One question to the person at a time, in the order they came: the tasks in the items of a runbook's parallel
   * foreach ask at once, and an MCP server can ask something of its own meanwhile.
   */
  async inTurn<T>(question: () => Promise<T>): Promise<T> {
    const before = this.asking;
    let done!: () => void;
    this.asking = new Promise<void>((resolve) => (done = resolve));
    try {
      await before;
      return await question();
    } finally {
      done();
    }
  }

  /**
   * The person's answer: on screen, and, for an edit with an editor linked, in the editor too, as a diff with Accept
   * and Reject; whichever comes first, and the other place lets the question go. A diff closed without a choice, or
   * an editor that goes away, leaves the screen to answer.
   */
  private async answer(request: PermissionRequest, signal?: AbortSignal): Promise<Answer> {
    const ask = this.ask!;
    const editor = this.editor;
    if (!editor || !request.file) return ask(request, signal);
    const answered = new AbortController();
    const over = signal ? AbortSignal.any([signal, answered.signal]) : answered.signal;
    const never = new Promise<never>(() => {});
    try {
      return await Promise.race([
        ask(request, over),
        editor.review(request.file, request.title, over).then(
          (a) => a ?? never,
          () => never,
        ),
      ]);
    } finally {
      answered.abort();
    }
  }

  /**
   * Asks, as an edit in the folder is asked, to bring what was changed elsewhere (a superpose's world, in its copy)
   * into the folder: undefined when it may, else why not. Plan mode changes nothing.
   */
  async permitEdits(title: string, diff?: DiffLine[], signal?: AbortSignal): Promise<ToolResult | undefined> {
    if (this.mode === "plan") return { ok: false, denied: true, output: `Not allowed: ${title} changes the folder, and plan mode only reads.`, summary: "plan mode: read only" };
    return this.allowed({ tool: "Apply", title, ...(diff && { diff }), scope: { kind: "edits" } }, signal);
  }

  /** `signal` stops it: a call that did not start yet never does. `onOutput` gets a command's output as it comes. */
  async run(call: ToolCall, signal?: AbortSignal, onOutput?: (chunk: string) => void): Promise<ToolResult> {
    if (signal?.aborted) return STOPPED;
    const i = call.input;
    if ("_invalid" in i) return { ok: false, output: `The arguments were not valid JSON: ${String(i._invalid).slice(0, 200)}`, summary: "invalid arguments" };
    // a tool the mode does not offer is refused even if the model asks for it
    if (this.mode === "plan" && !READ_ONLY.has(call.name) && TOOL_SPECS.some((t) => t.name === call.name))
      return { ok: false, output: `${call.name} is not available in plan mode: only ${[...READ_ONLY].join(", ")} (Bash only for commands that read). Describe what you would do instead.`, summary: "plan mode: read only" };
    const mcp = this.mcpTarget(call.name);
    const resources = (call.name === LIST_RESOURCES || call.name === READ_RESOURCE) && !!this.mcp?.hasResources;
    if (mcp || resources) {
      if (this.mode === "plan") return { ok: false, output: `MCP tools are not available in plan mode: only ${[...READ_ONLY].join(", ")}. Describe what you would do instead.`, summary: "plan mode: read only" };
      return mcp ? this.mcpCall(call, mcp, signal, onOutput) : this.resourceCall(call, signal);
    }
    try {
      switch (call.name) {
        case "Read":
          return await this.readFile(i, signal);
        case "Write":
          return await this.writeFile(i, signal);
        case "Edit":
          return await this.editFile(i, signal);
        case "Glob":
          return await this.glob(i, signal);
        case "Grep":
          return await this.grep(i, signal);
        case "Bash":
          return await this.bash(i, signal, onOutput);
        case "BashOutput":
          return this.bashOutput(i);
        case "KillBash":
          return await this.killBash(i);
        case "Diagnostics":
          return await this.diagnostics(i, signal);
        default: {
          // the short name of tools of more than one MCP server: which one is not for Kli to guess
          const same = this.mcp?.sameShort(call.name) ?? [];
          if (same.length > 1) return { ok: false, output: `${call.name} is a tool of more than one MCP server: call it by its whole name, ${same.join(" or ")}.`, summary: "unknown tool" };
          return { ok: false, output: `There is no tool called ${call.name}. The tools are ${this.specs().map((t) => t.name).join(", ")}.`, summary: "unknown tool" };
        }
      }
    } catch (e) {
      return { ok: false, output: `Error: ${(e as Error).message}`, summary: (e as Error).message.slice(0, 80) };
    }
  }

  /** A link's place, as the person knows it: with no root before it, and its .. as written. */
  private passage(way: WayOut, write: boolean): Passage {
    return { link: way.link.startsWith(`${this.root}/`) ? way.link.slice(this.root.length + 1) : tilde(way.link), to: way.to, write };
  }

  private passed(l: Passage): boolean {
    return this.passes.some((p) => within(l.to, p.to) && (p.write || !l.write));
  }

  /**
   * Before a tool looks at a path: outside the folder by its name, it always asks; by a link, it asks until the person
   * lets that place for the session. `links` and `here` are of one call that looks at many (Glob): a yes is for all of it.
   */
  private async looks(tool: string, place: { abs: string; shown: string; inside: boolean }, signal?: AbortSignal, links = new Links(this.root), here: Passage[] = []): Promise<ToolResult | undefined> {
    if (!place.inside) return this.allowed({ tool, title: `${tool} ${place.shown}, outside the working folder`, scope: { kind: "outside" } }, signal);
    const way = links.wayOut(place.abs);
    if (!way || here.some((l) => within(way.to, l.to))) return signal?.aborted ? STOPPED : undefined;
    const link = this.passage(way, false);
    const stop = await this.allowed({ tool, title: `${tool} ${place.shown}`, links: [link], scope: { kind: "links" } }, signal);
    if (!stop) here.push(link);
    return stop;
  }

  /** Whether a file to be written is the folder's, outside it, or where one of its links leads. */
  private writes(abs: string, inside: boolean): Pick<PermissionRequest, "scope" | "links"> {
    const way = inside ? new Links(this.root).wayOut(abs) : undefined;
    return way ? { links: [this.passage(way, true)], scope: { kind: "links" } } : { scope: { kind: inside ? "edits" : "outside" } };
  }

  private async readFile(i: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    const place = this.where(i.file_path);
    const { abs, shown } = place;
    const stop = await this.looks("Read", place, signal);
    if (stop) return stop;
    if (!existsSync(abs)) return { ok: false, output: `File not found: ${shown}`, summary: "not found" };
    if (statSync(abs).isDirectory()) return { ok: false, output: `${shown} is a folder: use Glob to list it`, summary: "is a folder" };
    const bytes = readFileSync(abs);
    if (bytes.subarray(0, 8000).includes(0)) return { ok: false, output: `${shown} is a binary file (${bytes.length} bytes)`, summary: "binary file" };
    this.read.add(abs);
    const all = bytes.toString("utf8").split("\n");
    if (all.at(-1) === "") all.pop();
    if (!all.length) return { ok: true, output: "(empty file)", summary: "empty file" };
    const offset = Math.max(1, Number(i.offset) || 1);
    const limit = Math.max(1, Math.min(MAX_LINES, Number(i.limit) || MAX_LINES));
    const rows = all.slice(offset - 1, offset - 1 + limit).map((l, k) => `${String(offset + k).padStart(6)}\t${l.length > MAX_LINE ? l.slice(0, MAX_LINE) + "…" : l}`);
    if (!rows.length) return { ok: true, output: `(no line ${offset}: ${shown} has ${lines(all.length)})`, summary: `no line ${offset}: the file has ${lines(all.length)}` };
    // `max_chars` is a mention's (@file in the person's message): as many whole lines as fit, and where to read on
    let size = 0;
    const room = rows.findIndex((r) => (size += r.length + 1) > (Number(i.max_chars) || Infinity));
    const part = room < 0 ? rows : rows.slice(0, Math.max(1, room));
    const body = part.join("\n");
    const more = offset - 1 + part.length < all.length ? `\n… ${all.length - (offset - 1 + part.length)} more lines (read on with offset ${offset + part.length})` : "";
    // the first time the model looks inside a folder below this one, it gets that folder's instructions too
    const found = foldersBelow(this.root, abs)
      .flatMap((dir) => this.reader.folder(dir))
      .filter((f) => f.path !== abs);
    this.loaded.push(...found);
    const notes = found.map((f) => `\n\n<instructions file="${f.shown}">\nInstructions for the files in this folder; follow them.\n${f.content}\n</instructions>`).join("");
    return { ok: true, output: body + more + notes, summary: `Read ${lines(part.length)}${all.length > part.length ? ` of ${all.length}` : ""}${found.length ? ` · instructions in ${found.map((f) => f.shown).join(", ")}` : ""}` };
  }

  private async writeFile(i: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    const { abs, shown, inside } = this.where(i.file_path);
    const content = String(i.content ?? "");
    const exists = existsSync(abs);
    if (exists && statSync(abs).isDirectory()) return { ok: false, output: `${shown} is a folder`, summary: "is a folder" };
    if (exists && !this.read.has(abs)) return { ok: false, output: `${shown} already exists and was not read in this session: Read it first, then Write or Edit it.`, summary: "read it first" };
    const before = exists ? readFileSync(abs, "utf8") : "";
    const diff = lineDiff(before, content);
    const stop = await this.allowed({ tool: "Write", title: `${exists ? "Overwrite" : "Create"} ${shown}`, diff, file: { path: abs, before, after: content }, ...this.writes(abs, inside) }, signal);
    if (stop) return { ...stop, diff };
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
    this.read.add(abs);
    const n = content === "" ? 0 : content.replace(/\n$/, "").split("\n").length;
    const { added, removed } = diffCount(diff);
    return { ok: true, output: `${exists ? "Updated" : "Created"} ${shown} (${lines(n)})`, summary: exists ? `Updated ${shown}: +${added} −${removed}` : `Wrote ${lines(n)} to ${shown}`, diff };
  }

  private async editFile(i: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    const { abs, shown, inside } = this.where(i.file_path);
    if (!existsSync(abs)) return { ok: false, output: `File not found: ${shown} (use Write to create it)`, summary: "not found" };
    if (!this.read.has(abs)) return { ok: false, output: `Read ${shown} before editing it.`, summary: "read it first" };
    const before = readFileSync(abs, "utf8");
    const old = String(i.old_string ?? "");
    const next = String(i.new_string ?? "");
    if (!old) return { ok: false, output: "old_string is empty: to write a whole file use Write", summary: "empty old_string" };
    if (old === next) return { ok: false, output: "old_string and new_string are the same", summary: "nothing to change" };
    const count = before.split(old).length - 1;
    if (!count) {
      // the same text with other spaces: the lines as they are, to be copied (a model that reads "    15\t  return"
      // took the number's indentation for the code's, and asked for the same wrong text twelve times, 23/11/2026)
      const near = sameButSpaces(before, old);
      if (near)
        return {
          ok: false,
          output: `old_string was not found in ${shown}: it differs from the file only in spaces (indentation). Lines ${near.from}-${near.to} of the file are, exactly, between the lines <<< and >>>:\n<<<\n${near.text}\n>>>\nUse that text in old_string, character for character, and indent new_string the same way.`,
          summary: "text not found (spaces differ)",
        };
      return { ok: false, output: `old_string was not found in ${shown}. It must match exactly, indentation included; Read the file again.`, summary: "text not found" };
    }
    if (count > 1 && !i.replace_all) return { ok: false, output: `old_string appears ${count} times in ${shown}: give more surrounding text to make it unique, or set replace_all.`, summary: `found ${count} times` };
    const after = i.replace_all ? before.split(old).join(next) : before.replace(old, () => next);
    const diff = lineDiff(before, after);
    const stop = await this.allowed({ tool: "Edit", title: `Edit ${shown}`, diff, file: { path: abs, before, after }, ...this.writes(abs, inside) }, signal);
    if (stop) return { ...stop, diff };
    writeFileSync(abs, after);
    const { added, removed } = diffCount(diff);
    return { ok: true, output: `Edited ${shown}${count > 1 ? ` (${count} places)` : ""}`, summary: `Edited ${shown}: +${added} −${removed}`, diff };
  }

  /** The problems the linked editor shows, by file: one asked for (outside the folder, it asks as Read does), or all of the folder. */
  private async diagnostics(i: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    if (!this.editor) return { ok: false, output: "No editor is linked to Kli now, so there are no editor problems to read: run the project's checks with Bash instead.", summary: "no editor linked" };
    const one = i.file_path !== undefined && i.file_path !== "" ? this.where(i.file_path) : undefined;
    if (one) {
      const stop = await this.looks("Diagnostics", one, signal);
      if (stop) return stop;
    }
    const files = (await this.editor.diagnostics(one?.abs))
      .map((f) => ({ ...f, at: this.where(f.file) }))
      // without a file, only the folder's: the editor may have others open
      .filter((f) => f.problems.length && (one || f.at.inside));
    const count = files.reduce((n, f) => n + f.problems.length, 0);
    if (!count) return { ok: true, output: `${this.editor.name} shows no problems${one ? ` in ${one.shown}` : " in the working directory"}.`, summary: "no problems" };
    const shown = files.slice(0, 50).map((f) => {
      const rows = f.problems.slice(0, 100).map((p) => `  ${p.line + 1}:${p.character + 1} ${p.severity} ${p.message.replace(/\s*\n\s*/g, " ")}${p.source || p.code ? ` (${[p.source, p.code].filter(Boolean).join(" ")})` : ""}`);
      if (f.problems.length > 100) rows.push(`  … ${f.problems.length - 100} more`);
      return `${f.at.shown}\n${rows.join("\n")}`;
    });
    if (files.length > 50) shown.push(`… ${files.length - 50} more files`);
    const errors = files.reduce((n, f) => n + f.problems.filter((p) => p.severity === "error").length, 0);
    const many = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
    return { ok: true, output: cut(shown.join("\n")), summary: `${many(count, "problem")}${errors ? ` (${many(errors, "error")})` : ""} in ${many(files.length, "file")}` };
  }

  private async glob(i: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    const from = this.where(i.path ?? ".");
    let { abs } = from;
    // the pattern can leave the folder too (../*, /etc/*): its ".." are worked out by name, as in every path (above a
    // link is the folder it is in, not the one over where it leads), and the walk goes where the question says
    let pattern = posix.normalize(String(i.pattern ?? "**/*"));
    for (; /^\.\.(\/|$)/.test(pattern); pattern = pattern.slice(3) || ".") abs = dirname(abs);
    const top = this.where(abs);
    const place = this.where(resolve(abs, globPlace(pattern)));
    const start = !place.inside || (from.inside && !top.inside) ? place : from.inside ? top : from;
    const links = new Links(this.root);
    const here: Passage[] = [];
    let stop = await this.looks("Glob", start, signal, links, here);
    if (stop) return stop;
    // the links the pattern names (vendor/*, */vendor/*) are known only on the way; outside, the question was the place
    const enter = async (path: string) => {
      const next = this.where(resolve(abs, path));
      stop = next.inside ? await this.looks("Glob", next, signal, links, here) : undefined;
      return !stop;
    };
    const denied = new Set<string>();
    const deny = (path: string) => void denied.add(this.where(resolve(abs, path)).shown);
    // folders too (src/), so listing a folder with * shows what is in it
    const walk = async () => {
      const all: { path: string; mtime: number; folder: boolean }[] = [];
      for await (const { path } of walkGlob(pattern, abs, deny, signal, enter)) {
        let st;
        try {
          st = statSync(resolve(abs, path));
        } catch (e) {
          if (isDenied(e)) deny(dirname(path));
          continue; // or a broken link
        }
        all.push({ path, mtime: st.mtimeMs, folder: st.isDirectory() });
        if (all.length >= 5000) break;
      }
      return all;
    };
    // the walk ends at the stop, but not while a folder does not answer (a network disk that is gone): the call leaves it
    const found = await unlessStopped(walk(), signal);
    if (!found || signal?.aborted) return STOPPED;
    if (stop) return stop;
    found.sort((a, b) => b.mtime - a.mtime);
    const shownPaths = found.slice(0, 200).map((f) => this.where(resolve(abs, f.path)).shown + (f.folder ? "/" : ""));
    const more = found.length > 200 ? `\n… ${found.length - 200} more` : "";
    const folders = found.filter((f) => f.folder).length;
    const files = found.length - folders;
    const count = [`${files} file${files === 1 ? "" : "s"}`, ...(folders ? [`${folders} folder${folders === 1 ? "" : "s"}`] : [])].join(" and ");
    return { ok: true, output: (shownPaths.length ? shownPaths.join("\n") + more : "Nothing found") + skipped([...denied]), summary: `Found ${count}${skippedCount(denied.size)}` };
  }

  private async grep(i: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    const place = this.where(i.path ?? ".");
    const { abs, shown } = place;
    const stop = await this.looks("Grep", place, signal);
    if (stop) return stop;
    const mode = String(i.output_mode ?? "files_with_matches");
    const rg = Bun.which("rg");
    if (!rg) return { ok: false, output: "ripgrep (rg) is not installed: use Glob and Read, or Bash with grep", summary: "rg not installed" };
    // `literal` is a runbook's grep(): a text (often a model's), not a pattern ("bash()" would be a broken one)
    // a link it finds is not followed, whatever the person's own ripgreprc says
    const args = [rg, "--color=never", "--no-follow", ...(mode === "content" ? ["-n"] : mode === "count" ? ["-c"] : ["-l"]), ...(i.literal ? ["-F"] : []), ...(i.glob ? ["--glob", String(i.glob)] : []), "--", String(i.pattern ?? ""), abs];
    const proc = Bun.spawn(args, { cwd: this.root, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
    const kill = () => proc.kill();
    signal?.addEventListener("abort", kill);
    const out = await new Response(proc.stdout).text();
    const code = await proc.exited;
    signal?.removeEventListener("abort", kill);
    if (signal?.aborted) return STOPPED;
    // rg goes on past what it may not read, and still ends as if the search had failed
    const err = await new Response(proc.stderr).text();
    const problems = err.split("\n").filter(Boolean);
    const denied = problems.flatMap((l) => /^rg: (.+): .+ \(os error (?:1|13)\)$/.exec(l)?.[1] ?? []);
    if (code > 1 && (!denied.length || denied.length < problems.length || denied.includes(abs))) return { ok: false, output: `rg failed: ${err.trim().slice(0, 300)}`, summary: "search failed" };
    const rows = out.split("\n").filter(Boolean).map((l) => l.replace(abs + "/", "").replace(abs, shown));
    const found = rows.length ? cut(rows.slice(0, 500).join("\n")) + (rows.length > 500 ? `\n… ${rows.length - 500} more` : "") : "No matches";
    return { ok: true, output: found + skipped(denied.map((p) => this.where(p).shown)), summary: `${rows.length} ${mode === "content" ? "line" : "file"}${rows.length === 1 ? "" : "s"}${skippedCount(denied.length)}` };
  }

  /**
   * A command runs without asking when every part of it is covered by a rule allowed earlier in the session;
   * otherwise it asks, offering rules for the parts that were not covered (none when one of them can't have one).
   */
  private async commandAllowed(command: string, signal?: AbortSignal): Promise<ToolResult | undefined> {
    if (signal?.aborted) return STOPPED;
    const title = `Run ${command.length > 60 ? command.slice(0, 59) + "…" : command}`;
    const parsed = parseCommand(command);
    let from = [this.root];
    const parts = "opaque" in parsed ? [] : parsed.parts.map((part) => {
      const here = from;
      from = foldersAfter(part, this.root, from);
      return { part, from: here, reads: readsThrough(part, this.root, here) };
    });
    // plan mode runs only what reads
    if (this.mode === "plan" && ("opaque" in parsed || !parts.every((p) => p.reads)))
      return { ok: false, output: "Plan mode only runs commands that read inside the folder (ls, cat, git status, git log…). Describe what you would run instead.", summary: "plan mode: read only" };
    if ("opaque" in parsed) return this.allowed({ tool: "Bash", title, command, scope: { kind: "once", why: `it has ${parsed.opaque}` } }, signal);
    const rules: CommandRule[] = [];
    const links: Passage[] = [];
    const through = (ways: WayOut[], write: boolean) => links.push(...ways.map((w) => this.passage(w, write)).filter((l) => !this.passed(l) && !links.some((had) => had.to === l.to && had.write === write)));
    let why = "";
    for (const { part, from, reads } of parts) {
      // reading inside the folder needs no permission, by a tool or by a command
      if (reads) {
        through(reads, false);
        continue;
      }
      const outside = writesOutside(part, this.root, from);
      if (outside.length) {
        why = `it writes ${outside[0]}, outside the folder`;
        continue;
      }
      through(linksWritten(part, this.root, from), true);
      if (this.rules.some((r) => covers(r, part))) continue;
      const rule = ruleFor(part);
      if (!rule) why ||= "a word in it comes from a variable";
      else if (!rules.some((r) => sameRule(r, rule))) rules.push(rule);
    }
    if (!why && !rules.length && !links.length) return;
    return this.allowed({ tool: "Bash", title, command, ...(links.length && { links }), scope: why ? { kind: "once", why } : rules.length ? { kind: "command", rules } : { kind: "links" } }, signal);
  }

  private async bash(i: Record<string, unknown>, signal?: AbortSignal, onOutput?: (chunk: string) => void): Promise<ToolResult> {
    const command = String(i.command ?? "").trim();
    if (!command) return { ok: false, output: "The command is empty", summary: "empty command" };
    const stop = await this.commandAllowed(command, signal);
    if (stop) return stop;
    const job = new Job(command, this.root, this.fence);
    if (i.run_in_background) {
      this.adopt(job);
      return { ok: true, output: `Started in the background as ${job.id}. Read its output with BashOutput (bash_id "${job.id}"); stop it with KillBash.`, summary: `running in the background as ${job.id}` };
    }
    const timeoutMs = Math.min(600_000, Math.max(1000, Number(i.timeout) || 120_000));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      void job.stop();
    }, timeoutMs);
    const abort = () => void job.stop();
    signal?.addEventListener("abort", abort);
    const unlisten = onOutput && job.listen(onOutput);
    // Ctrl+B lets the call go on while the command keeps running in the background
    const released = new Promise<"released">((resolve) => (this.foreground = { job, release: () => resolve("released") }));
    const how = await Promise.race([job.done.then(() => "done" as const), released]);
    this.foreground = undefined;
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    unlisten?.();
    if (how === "released") {
      job.markRead();
      const so = job.output().split("\n").slice(-20).join("\n");
      return {
        ok: true,
        output: `The person moved this command to the background as ${job.id} after ${duration(Date.now() - job.started)}; it is still running. What it printed so far (the end):\n${so || "(nothing yet)"}\nRead what comes next with BashOutput (bash_id "${job.id}").`,
        summary: `moved to the background as ${job.id}`,
      };
    }
    const text = job.output().trimEnd();
    const n = text ? text.split("\n").length : 0;
    return {
      ok: job.code === 0,
      output: `${cutMiddle(text, MAX_OUTPUT) || "(no output)"}\n[exit code ${job.code ?? "none"}${timedOut ? `, stopped after ${timeoutMs / 1000}s` : ""}]`,
      summary: `${timedOut ? "timed out" : job.code === null ? "stopped" : `exit ${job.code}`} · ${lines(n)}`,
    };
  }

  // A program's reads and writes (a runbook's read, write, glob, grep and bash): the same permission as the tools,
  // shaped for a program. Read gives the text as it is (the tool numbers the lines), write needs no Read before (the
  // program says what it writes), glob lists in name order (the tool sorts by time and stops at 200), and a command
  // waits until it ends (the tool stops it at 120 s).

  /** The file's text; outside the folder, it asks. */
  async readText(path: string, signal?: AbortSignal): Promise<{ text?: string; result: ToolResult }> {
    const place = this.where(path);
    const { abs, shown } = place;
    const stop = await this.looks("Read", place, signal);
    if (stop) return { result: stop };
    if (!existsSync(abs)) return { result: { ok: false, output: `File not found: ${shown}`, summary: "not found" } };
    if (statSync(abs).isDirectory()) return { result: { ok: false, output: `${shown} is a folder`, summary: "is a folder" } };
    const bytes = readFileSync(abs);
    if (bytes.subarray(0, 8000).includes(0)) return { result: { ok: false, output: `${shown} is a binary file (${bytes.length} bytes)`, summary: "binary file" } };
    this.read.add(abs);
    const text = bytes.toString("utf8");
    return { text, result: { ok: true, output: "", summary: `Read ${lines(text === "" ? 0 : text.replace(/\n$/, "").split("\n").length)}` } };
  }

  /** Writes (or adds to the end of) a file, asking as the Write tool does. */
  async writeText(path: string, content: string, append = false, signal?: AbortSignal): Promise<ToolResult> {
    const { abs } = this.where(path);
    const exists = existsSync(abs) && !statSync(abs).isDirectory();
    if (exists) this.read.add(abs);
    const before = append && exists ? readFileSync(abs, "utf8") : "";
    return this.writeFile({ file_path: path, content: before + content }, signal);
  }

  /** The files that match `pattern` inside the folder, in name order. */
  async files(pattern: string, signal?: AbortSignal): Promise<{ paths?: string[]; result: ToolResult }> {
    if (signal?.aborted) return { result: STOPPED };
    if (isAbsolute(pattern) || pattern.split("/").includes(".."))
      return { result: { ok: false, output: `glob() looks inside the folder: ${pattern} is outside it`, summary: "outside the folder" } };
    let denied = 0;
    const links = new Links(this.root);
    const here: Passage[] = [];
    let stop: ToolResult | undefined;
    const enter = async (path: string) => !(stop = await this.looks("Glob", this.where(path), signal, links, here));
    const walk = async () => {
      const all: string[] = [];
      for await (const { path, file } of walkGlob(pattern, this.root, () => denied++, signal, enter)) if (file) all.push(path);
      return all;
    };
    const paths = await unlessStopped(walk(), signal);
    if (!paths || signal?.aborted) return { result: STOPPED };
    if (stop) return { result: stop };
    paths.sort();
    return { paths, result: { ok: true, output: "", summary: `Found ${paths.length} file${paths.length === 1 ? "" : "s"}${skippedCount(denied)}` } };
  }

  /** The lines that have `text` (as written, not a pattern: a runbook searches for a value, often a model's), as "path:line:text"; at most `max`. */
  async search(text: string, where = ".", max = 100, signal?: AbortSignal): Promise<{ lines?: string[]; result: ToolResult }> {
    const result = await this.grep({ pattern: text, path: where, output_mode: "content", literal: true }, signal);
    if (!result.ok) return { result };
    const rows = result.output.split("\n").filter((l) => l !== "No matches" && !l.startsWith("… "));
    return { lines: rows.slice(0, max), result };
  }

  /**
   * Runs a command as the Bash tool does, asking the same way, and waits for it to end, however long it takes. One the
   * stop cut in the middle did not do its work (`ok` is false): a replay runs it again.
   */
  async command(command: string, signal?: AbortSignal): Promise<{ code: number | null; out: string; result: ToolResult }> {
    const stop = await this.commandAllowed(command, signal);
    if (stop) return { code: null, out: "", result: stop };
    const job = new Job(command, this.root, this.fence);
    const abort = () => void job.stop();
    signal?.addEventListener("abort", abort);
    await job.done;
    signal?.removeEventListener("abort", abort);
    const out = job.output();
    const n = out.trimEnd() ? out.trimEnd().split("\n").length : 0;
    const summary = `${job.code === null ? "stopped" : `exit ${job.code}`} · ${lines(n)}`;
    return { code: job.code ?? null, out, result: job.cut && signal?.aborted ? { ...STOPPED, summary } : { ok: true, output: "", summary } };
  }

  /** Gives a job its id and keeps it, to be followed with BashOutput; says when it ends. */
  private adopt(job: Job): void {
    job.id = `b${this.nextJob++}`;
    this.jobs.set(job.id, job);
    void job.done.then(() => this.onJobEnd?.(job));
  }

  /** Ctrl+B: the command the model is waiting for goes on in the background, and the model goes on too. */
  background(): Job | undefined {
    const f = this.foreground;
    if (!f) return undefined;
    this.adopt(f.job);
    f.release();
    return f.job;
  }

  /** The command a Bash call is waiting for: what Ctrl+B would move. */
  get waitedCommand(): string | undefined {
    return this.foreground?.job.command;
  }

  /** Whether a Bash call is waiting for its command (Ctrl+B would move it). */
  get waitingForCommand(): boolean {
    return !!this.foreground;
  }

  private job(i: Record<string, unknown>): Job | ToolResult {
    const id = String(i.bash_id ?? "");
    const job = this.jobs.get(id);
    if (job) return job;
    const ids = [...this.jobs.keys()];
    return { ok: false, output: `There is no background command ${id || "with that id"}.${ids.length ? ` There are: ${ids.join(", ")}.` : " None was started."}`, summary: "no such command" };
  }

  private bashOutput(i: Record<string, unknown>): ToolResult {
    const job = this.job(i);
    if (!(job instanceof Job)) return job;
    const fresh = job.unread().trimEnd();
    if (!job.running) job.told = true;
    const n = fresh ? fresh.split("\n").length : 0;
    // local models read it again and again until it ends (devstral 16 times, 28/11/2026): ending the turn is waiting
    const idle = job.running ? "(nothing new; it is still running. No need to wait for it here: end your turn, and Kli tells you when it ends.)" : "(nothing new)";
    return { ok: true, output: `${job.id}: ${job.status()}\n${cutMiddle(fresh, MAX_OUTPUT) || idle}`, summary: `${job.running ? "running" : job.code === 0 ? "done" : job.code === null ? "stopped" : `exit ${job.code}`} · ${n} new line${n === 1 ? "" : "s"}` };
  }

  private async killBash(i: Record<string, unknown>): Promise<ToolResult> {
    const job = this.job(i);
    if (!(job instanceof Job)) return job;
    if (!job.running) return { ok: true, output: `${job.id} had already ended: ${job.status()}`, summary: "already ended" };
    await job.stop();
    job.told = true;
    return { ok: true, output: `Stopped ${job.id} (${job.command}): ${job.status()}`, summary: `stopped ${job.id}` };
  }

  /**
   * Background commands that ended without the model knowing, with what they printed since it last read: told in the
   * next prompt, or at once when no one is talking (the full screen wakes the model, as Claude Code does).
   */
  endedNotes(): string[] {
    const notes: string[] = [];
    for (const job of this.jobs.values()) {
      if (job.running || job.told) continue;
      job.told = true;
      const printed = job.unread().trimEnd();
      notes.push(`The background command ${job.id} (${job.command}) ${job.status()}. What it printed${printed ? `:\n${cutMiddle(printed, MAX_OUTPUT)}` : ": nothing new."}`);
    }
    return notes;
  }

  /** A background command ended and the model does not know yet. */
  get untold(): boolean {
    return [...this.jobs.values()].some((j) => !j.running && !j.told);
  }

  /** Keeps a CLI that went on after its answer, to be listed and stopped with the commands (/jobs). */
  adoptAgent(job: CliJobLike): void {
    job.id = `a${this.nextAgent++}`;
    this.agents.set(job.id, job);
  }

  /**
   * An MCP tool: it asks first, as a command does ("don't ask again" is for this tool, in this session), unless the
   * config's "allow" of its server names it.
   */
  private async mcpCall(call: ToolCall, t: { server: string; tool: string }, signal?: AbortSignal, onOutput?: (chunk: string) => void): Promise<ToolResult> {
    if (!this.mcp!.allows(t.server, t.tool)) {
      const input = JSON.stringify(call.input, null, 2);
      const request: PermissionRequest = {
        tool: "MCP",
        title: `Use ${t.server} - ${t.tool}`,
        ...(input !== "{}" && { input }),
        hint: `To let it run without asking, put "${t.tool}" in the "allow" of the MCP server "${t.server}" in the config.`,
        scope: { kind: "mcp", server: t.server, tool: t.tool },
      };
      const no = await this.allowed(request, signal);
      if (no) return no;
    }
    try {
      return await this.mcp!.call(call.name, call.input, signal, onOutput);
    } catch (e) {
      if ((e as Error).name === "AbortError") return STOPPED;
      return { ok: false, output: `The MCP server ${t.server} failed: ${(e as Error).message}`, summary: (e as Error).message.slice(0, 80) };
    }
  }

  /**
   * The resources of the MCP servers: listing them is free, as the list of their tools is; reading one asks first,
   * as a server's tool does ("don't ask again" is for that server's resources, in this session), unless the config's
   * "allow" of the server has "ReadMcpResourceTool" (or "*").
   */
  private async resourceCall(call: ToolCall, signal?: AbortSignal): Promise<ToolResult> {
    const server = typeof call.input.server === "string" && call.input.server ? call.input.server : undefined;
    try {
      if (call.name === LIST_RESOURCES) return await this.mcp!.listResources(server, signal);
      const uri = call.input.uri;
      if (!server || typeof uri !== "string" || !uri) return { ok: false, output: `${READ_RESOURCE} needs the server's name (server) and the resource's uri (uri).`, summary: "invalid arguments" };
      // a server that is not there is said at once, without a question
      if (!this.mcp!.has(server)) return await this.mcp!.readResource(server, uri, signal);
      if (!this.mcp!.allows(server, READ_RESOURCE)) {
        const request: PermissionRequest = {
          tool: "MCP",
          title: `Read ${uri} from ${server}`,
          hint: `To let it read without asking, put "${READ_RESOURCE}" in the "allow" of the MCP server "${server}" in the config.`,
          scope: { kind: "mcp", server, tool: READ_RESOURCE },
        };
        const no = await this.allowed(request, signal);
        if (no) return no;
      }
      return await this.mcp!.readResource(server, uri, signal);
    } catch (e) {
      if ((e as Error).name === "AbortError") return STOPPED;
      return { ok: false, output: `The MCP server ${server} failed: ${(e as Error).message}`, summary: (e as Error).message.slice(0, 80) };
    }
  }

  /** Stops every command, CLI and MCP server still running (Kli is leaving). */
  async close(): Promise<void> {
    await Promise.all([...this.jobs.values(), ...(this.foreground ? [this.foreground.job] : []), ...this.agents.values()].map((j) => j.stop()));
    await this.mcp?.close();
  }
}
