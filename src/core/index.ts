import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { KLI_DIR, loadConfig, putSource, putStack, removeSource, removeStack, saveConfig, setEntropy, setFallback, setModel, setStack, setTrackmode, setTriage, triageModel } from "./config.ts";
import { serverSlots } from "./discover.ts";
import { explainFailure, fallbackOf, rescueTrace, type Failure, type Fallback } from "./fallback.ts";
import { connection, connectionNow, isMachine, resolveRef, type Target } from "./locations.ts";
import { createProvider, describeProvider, type ProviderFactory, type ProviderInfo } from "./providers/index.ts";
import { McpHub } from "./mcp/hub.ts";
import { fileModelName, listModels, type ModelInfo } from "./providers/models.ts";
import { Router, type ChatOptions, type RoutedResponse } from "./router.ts";
import { openSource, sourceProblems, type Excerpt } from "./sources/index.ts";
import { Session } from "./session.ts";
import { stackProblems } from "./stack.ts";
import { StackRunner } from "./stack-run.ts";
import type { Passage, Workspace } from "./tools.ts";
import { Trace, type TraceSink } from "./trace.ts";
import { ConfigError, type Config, type ProviderConfig, type SourceConfig, type StackConfig } from "./types.ts";

/** How long `kli check` and the editor's Test wait for a model's word. Only they do: an answer has no limit. */
const CHECK_MS = 45_000;

/** Kli's core, kept apart from the terminal surface. */
export class Core {
  readonly router: Router;
  readonly sessionsDir: string;
  readonly user: string;

  constructor(
    private current: Config,
    /** The file the config came from: where the editor saves. */
    readonly configPath?: string,
    /** Makes the providers (tests give fake ones). */
    factory?: ProviderFactory,
  ) {
    this.router = new Router(current, factory);
    this.sessionsDir = current.sessions?.dir ?? join(KLI_DIR, "sessions");
    this.user = current.user ?? userInfo().username;
  }

  get config(): Config {
    return this.current;
  }

  /**
   * Changes the config, in its file, and starts using it; open sessions keep their history. `edit` gets the config as
   * the file has it now, not as it was when this kli opened: another kli (or the person, in an editor) may have
   * written to it since, and only what `edit` changes is ours to write. It may run twice, so it only makes a copy.
   */
  change(edit: (config: Config) => Config): void {
    if (!this.configPath) throw new ConfigError("this config was not loaded from a file, so it cannot be saved");
    let file: Config;
    try {
      file = this.onFile();
    } catch (e) {
      throw new ConfigError(`nothing was saved, because the config file changed and does not load now: ${(e as Error).message}`);
    }
    const here = this.runningHere(file);
    const running = here === file ? undefined : edit(here);
    const saved = edit(file);
    saveConfig(this.configPath, saved);
    this.use(running ? { ...running, model: running.model ?? saved.model } : saved);
  }

  /** Takes what the file has now, before a screen shows it to be edited; a file that does not load changes nothing. */
  refresh(): void {
    if (!this.configPath) return;
    try {
      const next = this.runningHere(this.onFile());
      if (!Bun.deepEquals(next, this.current)) this.use(next);
    } catch {}
  }

  private use(config: Config): void {
    this.current = config;
    this.router.reconfigure(config);
  }

  /** The config as its file has it now; a file that is gone is written again from this one. */
  private onFile(): Config {
    return this.configPath && existsSync(this.configPath) ? loadConfig(this.configPath) : this.current;
  }

  /** The file's config with the model that answers here: the /model of another kli is for the next sessions, not this one. */
  private runningHere(file: Config): Config {
    if (file.model === this.current.model) return file;
    try {
      return { ...file, model: resolveRef(file, this.defaultModel()).ref };
    } catch {
      return file; // the file no longer has it
    }
  }

  /** The connection of a model, as the providers take it (`config` for one not saved yet: the editor's Test). */
  connection(target: Target, config = this.config): Promise<ProviderConfig> {
    return connection(config, target, this.router.tunnels);
  }

  /** Which credentials a model would use and whether they are there, checked locally (a tunnel is not opened). */
  describe(ref: string, config = this.config): ProviderInfo & { target: Target } {
    const target = resolveRef(config, ref);
    return { ...describeProvider(connectionNow(config, target)), target };
  }

  /**
   * Sends a fixed one-word prompt to a model: is it configured, reachable and answering? With `config`, tests one
   * that is not saved yet (the editor's Test).
   */
  async check(ref: string, config = this.config): Promise<{ ok: boolean; skipped?: boolean; ms?: number; reply?: string; error?: string; target?: Target; serves?: string; slots?: { server: number; config: number } }> {
    let target: Target;
    let info: ProviderInfo;
    try {
      ({ target, ...info } = this.describe(ref, config));
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
    if (!info.ready) return { ok: false, skipped: true, error: info.auth, target };
    const started = performance.now();
    let limit: AbortSignal | undefined;
    try {
      const provider = config === this.config ? await this.router.connect(target) : createProvider(target.label, await this.connection(target, config));
      const r = await provider.chat({ messages: [{ role: "user", content: "Reply with just the word: ok" }], signal: (limit = AbortSignal.timeout(CHECK_MS)) });
      const [serves, slots] = await Promise.all([this.servesOther(target, config), this.slotsOff(target, config)]);
      return { ok: true, ms: Math.round(performance.now() - started), reply: r.text.trim(), target, ...(serves && { serves }), ...(slots && { slots }) };
    } catch (e) {
      const error = limit?.aborted ? `no answer in ${CHECK_MS / 1000} s` : (e as Error).message;
      return { ok: false, ms: Math.round(performance.now() - started), error, target };
    }
  }

  /**
   * The model a llama.cpp server serves alone when the config calls it by another name: it answers to any name, so
   * the name in the config, the screen and the trace says a model that is not the one answering (a server changed to
   * another model, 03/12/2026). Undefined when it is the same, or the server serves several, or cannot be listed.
   */
  private async servesOther(target: Target, config: Config): Promise<string | undefined> {
    const l = config.locations[target.location];
    if (!l || !isMachine(l) || !target.provider || l.providers[target.provider]?.type !== "server") return undefined;
    try {
      const models = await this.models(`${target.location}/${target.provider}`, config, AbortSignal.timeout(10_000));
      const only = models.length === 1 && models[0]!.anyName ? models[0]!.id : undefined;
      return only && only !== fileModelName(target.model) ? only : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * How many requests a server answers at once (llama.cpp's total_slots, in /props) when the config says another
   * number ("slots", 1 without it): a runbook's parallel foreach sends it only as many at once as the config says.
   */
  private async slotsOff(target: Target, config: Config): Promise<{ server: number; config: number } | undefined> {
    const l = config.locations[target.location];
    const p = l && isMachine(l) && target.provider ? l.providers[target.provider] : undefined;
    if (p?.type !== "server") return undefined;
    try {
      const c = await this.connection(target, config);
      const server = c.type === "openai" ? await serverSlots(c.url.replace(/\/v1\/?$/, "")) : undefined;
      return server && server !== (p.slots ?? 1) ? { server, config: p.slots ?? 1 } : undefined;
    } catch {
      return undefined;
    }
  }

  /** What a location's provider offers ("mac/ollama", "vertex"), from the server, the API or the CLI. */
  async models(ref: string, config = this.config, signal?: AbortSignal): Promise<ModelInfo[]> {
    const [location, provider] = ref.split("/");
    const l = config.locations[location!];
    if (!l) throw new ConfigError(`location "${location}" is not declared`);
    // a placeholder model: only the connection matters for listing
    const target: Target = isMachine(l)
      ? { ...resolveProvider(config, location!, provider), model: "x" }
      : { ref: location!, location: location!, model: l.type === "google" ? "google/x" : "x", label: location! };
    return listModels(await this.connection(target, config), signal);
  }

  /** Whether a location's credentials are there (a key, gcloud's login); a machine always is. */
  status(location: string, config = this.config): { ready: boolean; auth: string } {
    const l = config.locations[location];
    if (!l) throw new ConfigError(`location "${location}" is not declared`);
    if (isMachine(l)) return { ready: true, auth: "" };
    const info = describeProvider(connectionNow(config, { ref: location, location, model: "x", label: location }));
    return { ready: info.ready, auth: info.auth };
  }

  /** The model a session starts on: the config's. */
  defaultModel(): string {
    return this.router.defaultModel();
  }

  /** Makes `ref` the default model, in the config file: the next sessions start on it (kli "..." too). */
  setDefaultModel(ref: string): string {
    this.change((c) => setModel(c, ref));
    return this.config.model!;
  }

  /** Makes `name` the stack that answers, in the config file; none = the model answers again. */
  setStack(name?: string): void {
    this.change((c) => setStack(c, name));
  }

  /** Makes `ref` the triage model, in the config file; false = off, the stacks take every message; none = the config's model does it. */
  setTriage(ref?: string | false): string | undefined {
    this.change((c) => setTriage(c, ref));
    return this.triageModel;
  }

  /** The model that does the triage: the one chosen for it, else the config's model; undefined when it is off. */
  get triageModel(): string | undefined {
    return triageModel(this.config);
  }

  /** Makes the /tracker page open with each session, or no more, in the config file. */
  setTrackmode(on: boolean): void {
    this.change((c) => setTrackmode(c, on));
  }

  /** Points the source of entropy `name` at `url`, an rfentropy's API, in the config file; no url = taken out. */
  setEntropy(name: string, url?: string): void {
    this.change((c) => setEntropy(c, name, url));
  }

  /** The config's fallback: its models and whether it covers (does the work that failed) or explains; undefined = none. */
  get fallback(): Fallback | undefined {
    return fallbackOf(this.config);
  }

  /**
   * Changes the config's fallback, in the config file: its models (an empty list = none) and its effort (true = it
   * does the work that failed, false = it explains what failed and where). What is not given stays.
   */
  setFallback(change: { models?: string[]; effort?: boolean }): Fallback | undefined {
    this.change((c) => setFallback(c, change));
    return this.fallback;
  }

  /** The fallback explains a failure as it streams; undefined when there is no fallback (or only the model that failed). */
  explain(trace: TraceSink, failure: Failure, options: Pick<ChatOptions, "signal" | "onDelta" | "onEvent"> & { failed?: string } = {}): Promise<RoutedResponse | undefined> {
    return explainFailure(this.router, this.config, trace, failure, options);
  }

  /**
   * A session for the fallback to do the work that failed (a stack's prompt no answer came to): the fallback's first
   * model, the trace marked with the rescue. Undefined when the fallback only explains, or there is none. Send with
   * `fallback: rest` and `rescue: "cover"`.
   */
  coverSession(workspace: Workspace | undefined, trace: TraceSink, failure: Failure): { session: Session; rest: string[] } | undefined {
    const f = this.fallback;
    if (!f?.covers) return undefined;
    const [model, ...rest] = f.models;
    const session = new Session(this.router, rescueTrace(trace, failure, "cover", model!), this.config.instructions, workspace);
    session.model = model;
    return { session, rest };
  }

  /** Saves a stack in the config file (renamed from `previous`). */
  saveStack(name: string, stack: StackConfig, previous?: string): void {
    this.change((c) => putStack(c, name, stack, previous));
  }

  /** Takes a stack out of the config file; when it was the one answering, the model answers again. */
  deleteStack(name: string): void {
    this.change((c) => removeStack(c, name));
  }

  /** Writes a data source into the config file (renaming `previous`: the grounding nodes follow). */
  saveSource(name: string, source: SourceConfig, previous?: string): void {
    this.change((c) => putSource(c, name, source, previous));
  }

  /** Takes a data source out of the config file; refused while a grounding node searches it. */
  deleteSource(name: string): void {
    this.change((c) => removeSource(c, name));
  }

  /** A search in a data source as it would be in a grounding node: what it finds for `query`, and how long it took. */
  async testSource(source: SourceConfig, query: string, top = 8): Promise<{ excerpts: Excerpt[]; ms: number }> {
    const problems = sourceProblems({ test: source });
    if (problems.length) throw new ConfigError(problems.join("; ").replace('source "test": ', ""));
    const started = performance.now();
    const excerpts = await openSource("test", source).search(query, top);
    return { excerpts, ms: Math.round(performance.now() - started) };
  }

  /** The nodes whose model (or fallback) the config does not have: the stack still loads, but they would fail. */
  stackModelProblems(stack: StackConfig): string[] {
    const problems: string[] = [];
    for (const [id, node] of Object.entries(stack.nodes ?? {})) {
      // a grounding node has no model: what it needs is its sources
      for (const s of node.role === "ground" ? (node.sources ?? []) : []) if (!this.config.sources?.[s]) problems.push(`node "${id}": "${s}" is not one of the config's sources`);
      for (const ref of [node.model, ...(node.fallback ?? [])])
        try {
          if (ref) this.router.target(ref);
        } catch (e) {
          problems.push(`node "${id}": ${(e as Error).message}`);
        }
    }
    return problems;
  }

  /** A new trace: one file per session, whoever answers in it (the model, a stack). */
  trace(surface = "cli", root = process.cwd()): Trace {
    return new Trace(this.sessionsDir, { user: this.user, surface, root }, this.config.sessions?.content ?? true);
  }

  /** The trace of a session that goes on (/timemachine), in its own file, wherever the config it came from keeps them. */
  resumeTrace(dir: string, id: string, surface = "cli", root = process.cwd()): Trace {
    return new Trace(dir, { user: this.user, surface, root }, this.config.sessions?.content ?? true, id, true);
  }

  /** A stack ready to take prompts; with `root`, its nodes read the files there, and where `passes` lets its links lead. */
  stack(name: string, surface = "cli", root?: string, trace = this.trace(surface), passes?: Passage[]): StackRunner {
    const stack = this.config.stacks?.[name];
    if (!stack) {
      const names = Object.keys(this.config.stacks ?? {});
      throw new ConfigError(`stack "${name}" is not one of the stacks${names.length ? ` (${names.join(", ")})` : " (there are none yet)"}`);
    }
    return new StackRunner(this.router, trace, name, stack, { instructions: this.config.instructions, root, passes, sources: this.config.sources, triage: () => this.triageModel });
  }

  /** A stack that is not saved yet (the builder's Test): its shape must be right; its models are checked as it runs. */
  draftStack(name: string, stack: StackConfig, surface = "cli", root?: string, trace = this.trace(surface)): StackRunner {
    const problems = stackProblems(name, stack);
    if (problems.length) throw new ConfigError(problems.join("\n"));
    return new StackRunner(this.router, trace, name, stack, { instructions: this.config.instructions, root, sources: this.config.sources });
  }

  /**
   * The MCP servers of a session in `root` (the config's, and the approved ones of the folder's .mcp.json), started;
   * undefined when there is none. `version` is Kli's, which goes to each server at initialize.
   */
  mcp(root: string, version: string, trace?: TraceSink): McpHub | undefined {
    const hub = new McpHub({ root, version, ...(this.config.mcpServers && { servers: this.config.mcpServers }), ...(trace && { trace }) });
    if (!hub.size) return undefined;
    hub.start();
    return hub;
  }

  /** A new conversation; with a workspace, the model gets the tools to work on its files. */
  session(surface = "cli", workspace?: Workspace, trace = this.trace(surface)): Session {
    return new Session(this.router, trace, this.config.instructions, workspace);
  }
}

/** A machine's provider as a target with no model yet. */
function resolveProvider(config: Config, location: string, provider?: string): Target {
  const l = config.locations[location];
  if (!l || !isMachine(l)) throw new ConfigError(`location "${location}" is not a machine`);
  const names = Object.keys(l.providers);
  const name = provider ?? (names.length === 1 ? names[0] : undefined);
  if (!name || !l.providers[name]) throw new ConfigError(`${location} has no provider "${provider ?? ""}"`);
  return { ref: `${location}/${name}`, location, provider: name, model: "", label: `${location}/${name}` };
}

export { chosenTriage, entropyName, entropyUrl, findConfig, KLI_DIR, loadConfig, mcpServerProblems, putLocation, putMcpServer, putProvider, putSource, putStack, removeLocation, removeMcpServer, removeProvider, removeSource, removeStack, saveConfig, setEntropy, setFallback, setModel, setStack, setTriage, validateConfig } from "./config.ts";
export {
  contentsText,
  expand,
  LIST_RESOURCES,
  McpHub,
  projectServers,
  promptArguments,
  promptCommand,
  promptText,
  promptUsage,
  READ_RESOURCE,
  resultText,
  STARTUP_MS,
  type HubOptions,
  type McpPromptCommand,
  type McpServerStatus,
  type McpState,
} from "./mcp/hub.ts";
export { fieldHint, formContent, type ElicitAnswer, type ElicitField, type ElicitForm, type Elicitor, type ElicitPage, type ElicitRequest } from "./mcp/elicit.ts";
export { OAuthError } from "./mcp/oauth.ts";
export { McpStore } from "./mcp/store.ts";
export { PROTOCOL as MCP_PROTOCOL } from "./mcp/client.ts";
export { cascade, coverRunbookMessage, EXPLAIN_SYSTEM, explainFailure, explainMessages, fallbackOf, rescueTrace, rescuers, type Failure, type Fallback } from "./fallback.ts";
export { HERE, lookAround, starterConfig, STARTER_APIS, type Found } from "./starter.ts";
export type { Excerpt } from "./sources/index.ts";
export { adherence, joinPrompt, nodeModel, readContributions, readVerdict, stackOrder, stackOutputs, stackProblems, stackPurpose, writesInFolder, type Grounding, type Mark, type Verdict } from "./stack.ts";
export type { GroundResult } from "./ground.ts";
export { mergedPast, mergeOf, pastOf, sessionSummaries, type Past, type SessionSummary } from "./resume.ts";
export { shellNote } from "./notes.ts";
export { exchangeAfter, exchangeOf, heardNote, readTriage, triage, triageInput, triageMessages, type Exchange, type Route, type TriageResult } from "./triage.ts";
export { StackRunner, WAITING, type ChoiceRequest, type NodeResult, type StackEvent, type StackOptions, type StackResult } from "./stack-run.ts";
export type { Changes, CommandResult } from "./copies.ts";
export { discover } from "./discover.ts";
export { defaultRef, describeLocation, isMachine, resolveRef, type Target } from "./locations.ts";
export { CLI_PRESETS, SERVER_PORTS } from "./presets.ts";
export { listModels, type ModelInfo } from "./providers/models.ts";
export type { RoutedResponse } from "./router.ts";
export { envFile, envFileWarning, masked, saveSecret, secret, secretSource, withSecret } from "./secrets.ts";
export { collectStats, type ProviderStats, type Stats } from "./stats.ts";
export { itemLabel, TurnLog, type Step as TurnStep, type Turn, type TurnStatus } from "./turns.ts";
export { listSessions, readTrace, type GraphNode, type Trace, type NodeStatus, type RescueMode, type RescueOf, type StoredEvent, type TraceEvent } from "./trace.ts";
export { isRunbookFile, looksLikeRunbook, markerSign, parseRunbook, RUNBOOK_EXTENSIONS, runbookName, RunbookError, type Ask, type Expr, type Program, type Span, type Stmt, type Task } from "./runbook/parser.ts";
export { askedIn, BUILTINS, checkRunbook, STACK, type Checked, type CheckOptions, type DesignInfo, type Point, type RunbookLoader, type Skill, type Token } from "./runbook/check.ts";
export { decide, exampleQuestion, formatOf, skillBlock, type AskRequest, type Decision, type Value } from "./runbook/ask.ts";
export { designPreview, dryArguments, listRunbooks, mainArguments, markerStack, projectCheck, runbookChecks, RunbookRunner, solverOf, type LineMeasure, type RunbookEvent, type RunbookRescue, type RunbookResult } from "./runbook/run.ts";
export { newSeed, SEED_FORMAT, seedOf } from "./runbook/chance.ts";
export { readSolution, solverFence, STATUSES, type SolveInput } from "./runbook/solve.ts";
export { EntropyError, givenTime, nistPulse, physicalHealth, physicalPulse, physicalSeed, pulseSeed, qualityLine, shownTime, type PhysicalPulse, type Pulse } from "./entropy.ts";
export { preregDiffers, preregFile, PreregError, preregister, readPrereg, sha256, witness, type Prereg } from "./runbook/prereg.ts";
export { readTape, Replay, TAPE, type Step, type Tape } from "./runbook/replay.ts";
export { Debugger, statementLines, type DebugAnswer, type DebugFrame, type DebugMarker, type DebugScope, type DebugSlot, type DebugStop, type DebugTarget, type StopReason } from "./runbook/debug.ts";
export { shapeLabel } from "./runbook/shape.ts";
export { approxTokens, findSkill, skillFolders } from "./runbook/skills.ts";
export {
  analyze,
  complete,
  configModels,
  definition,
  highlights,
  hover,
  lastAsked,
  lastRun,
  lenses,
  pointModel,
  pointModels,
  shortModel,
  skillsIn,
  tokenLabel,
  typeText,
  type Analysis,
  type Asked,
  type Completion,
  type Highlight,
  type LangContext,
  type LastRun,
  type Place,
} from "./runbook/lang.ts";
export { findMentions, mayNameResource, MENTION_MAX, readMentions, withMentions, withoutAt, type Mention, type Mentioned } from "./mentions.ts";
export { describeLinks, describePasses, DIAGNOSTICS_SPEC, MODES, TOOL_SPECS, Workspace, type Answer, type Passage, type PermissionMode, type PermissionRequest, type ToolResult, type WorkspaceEditor } from "./tools.ts";
export { EDITOR_PROTOCOL, editorContext, EditorLink, editorsFor, ideDir, readLock, type EditorLock, type EditorSelection, type FileProblems, type Problem, type ProposedFile } from "./editor.ts";
export type { ToolEvent } from "./session.ts";
export { lineDiff, type DiffLine } from "./diff.ts";
export { cutMiddle, duration, Job, plainText } from "./jobs.ts";
export { describeRules, parseCommand, ruleFor, type CommandRule } from "./shell.ts";
export { INSTRUCTION_FILES, type InstructionFile } from "./instructions.ts";
export type { ProviderInfo } from "./providers/index.ts";
export { ConfigError, ProviderError, type Config, type McpServerConfig, type FallbackConfig, type LocationConfig, type MachineProvider, type ProviderConfig, type Chooser, type NodeRole, type SourceConfig, type StackConfig, type StackNode } from "./types.ts";
