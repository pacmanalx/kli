import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import {
  chosenTriage,
  collectStats,
  ConfigError,
  Core,
  describeLocation,
  envFileWarning,
  findConfig,
  HERE,
  isMachine,
  KLI_DIR,
  listSessions,
  loadConfig,
  ProviderError,
  readTrace,
  saveConfig,
  SERVER_PORTS,
  CLI_PRESETS,
  lookAround,
  starterConfig,
  STARTER_APIS,
  stackOutputs,
  Workspace,
  checkRunbook,
  isRunbookFile,
  looksLikeRunbook,
  mainArguments,
  mayNameResource,
  parseRunbook,
  projectCheck,
  promptArguments,
  readMentions,
  solverFence,
  runbookChecks,
  RunbookError,
  RunbookRunner,
  runbookName,
  rescuers,
  givenTime,
  nistPulse,
  preregDiffers,
  preregFile,
  preregister,
  readPrereg,
  readTape,
  PreregError,
  pulseSeed,
  qualityLine,
  sha256,
  shownTime,
  witness,
  type Checked,
  type Prereg,
  type Tape,
  type Pulse,
  type Value,
  type Failure,
  type NodeResult,
  type RunbookRescue,
  type StackResult,
  type StackRunner,
  type StoredEvent,
  type McpHub,
  type Mentioned,
  itemLabel,
} from "../core/index.ts";
import { ArgsError, buildPrompt, helpText, parseArgs, type Args } from "./args.ts";
import { statsReport } from "./charts.ts";
import { gallery } from "./mascot.ts";
import { changesRows, groundRows, verdictRows } from "./stack-view.ts";
import { analysisSummary, dryRun, measuresRows, returned, runbookFooter, runbookLine, runbookProblem, seedLine, turnsShown, used } from "./runbook-view.ts";
import { sameModel } from "./model-browser.ts";
import { detectTheme, TOKENS } from "./theme.ts";
import { fullscreen } from "./tui.ts";
import { langContext, serveLsp } from "./lsp.ts";
import { serveDap } from "./dap.ts";
import { openInBrowser, startBuilder } from "./stackbuilder/server.ts";
import { startRunbookBuilder } from "./runbookbuilder/server.ts";
import { mcpCommand } from "./mcp-command.ts";
import { bold, dim, footer, green, measures, nodeLine, red, rescueLine, stackFailure, stackFooter, useColor, visibleWidth, yellow } from "./output.ts";

export const EXIT = { ok: 0, failure: 1, usage: 2, interrupted: 130 } as const;

/** A terminal's width, for rows that break under their column; into a pipe or a file, nothing breaks. */
const widthOf = (stream: NodeJS.WriteStream) => (stream.isTTY && stream.columns ? stream.columns : Infinity);

function openCore(): Core {
  const path = findConfig();
  if (!path) throw new ConfigError("config not found: run kli init to write one with the CLIs and local servers this machine has (or set KLI_CONFIG)");
  const warning = envFileWarning();
  if (warning) process.stderr.write(yellow(`kli: ${warning}`, useColor(process.stderr)) + "\n");
  return new Core(loadConfig(path), path);
}

/** The session on the full terminal, and after a /folder or a /timemachine the next one, in the folder chosen: what `cd there && kli` does. */
async function sessions(core: Core, model?: string): Promise<number> {
  const tokens = TOKENS[await detectTheme()];
  let end = await fullscreen(core, model, tokens);
  while (typeof end !== "number") {
    core.router.tunnels.close();
    // a path given from the first folder is still that file
    for (const name of ["KLI_CONFIG", "KLI_ENV", "KLI_IDE", "KLI_IDE_DIR"]) if (process.env[name]) process.env[name] = resolve(process.env[name]!);
    process.env.OLDPWD = process.cwd();
    process.chdir(end.folder);
    process.env.PWD = process.cwd();
    // the config, as the instructions and the .mcp.json, is the one a kli started there finds; -m was for the first
    core = openCore();
    end = await fullscreen(core, undefined, tokens, end.tracker, end.resume);
  }
  return end;
}

async function prompt(core: Core, args: Args): Promise<number> {
  if (args.model) core.router.target(args.model); // fail early on a model the config does not have
  const input = process.stdin.isTTY ? "" : await Bun.stdin.text();
  if (!args.prompt && !input.trim()) {
    if (process.stdin.isTTY && !args.json && !args.print) {
      if (!process.stdout.isTTY) throw new ArgsError("an interactive session needs a terminal; use -p \"prompt\"");
      return sessions(core, args.model);
    }
    throw new ArgsError("missing prompt");
  }

  // the stack chosen with /stack answers, unless this run names a model or another stack
  const stack = args.stack ?? (args.model ? undefined : core.config.stack);
  const err = useColor(process.stderr);
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  const trace = core.trace("cli");
  // a prompt of an MCP server as the message (/mcp__docs__review a.ts): the servers start first, and the server
  // gives the text that goes to the model, as in the full screen
  let hub: McpHub | undefined;
  let asked = args.prompt;
  // no one to ask here: what needs permission is refused, unless the mode lets file edits through
  const workspace = new Workspace(process.cwd());
  workspace.mode = args.permissionMode ?? "default";
  let mentions: Mentioned | undefined;
  if (asked && /^\/\S/.test(asked.trim())) {
    hub = await startMcp(core, process.cwd(), trace);
    const line = asked.trim();
    const found = hub?.findPrompt(line.split(/\s/)[0]!.slice(1));
    if (found) {
      try {
        asked = await hub!.getPrompt(found, promptArguments(found, line.replace(/^\S+/, "")), controller.signal);
      } catch (e) {
        await hub!.close();
        throw new ArgsError((e as Error).message);
      }
    }
  } else if (asked) {
    // what the message names with @ (never what a pipe brings): one that cannot be read stops here, before any model
    if (mayNameResource(asked)) workspace.mcp = hub = await startMcp(core, workspace.root, trace);
    try {
      mentions = await readMentions(asked, workspace, controller.signal);
    } catch (e) {
      await hub?.close();
      if (!controller.signal.aborted) throw e;
      process.stderr.write(yellow("interrupted", err) + "\n");
      return EXIT.interrupted;
    }
    if (mentions?.problem) {
      await hub?.close();
      throw new ArgsError(mentions.problem);
    }
    if (!args.json) for (const i of mentions?.items ?? []) process.stderr.write(`${i.ok ? green("●", err) : red("●", err)} ${i.what}\n  ${dim(`⎿ ${i.summary}`, err)}\n`);
  }
  const text = buildPrompt(asked, input);
  if (stack) {
    const runner = core.stack(stack, "cli", process.cwd(), trace);
    // a stack named with --stack takes the message; the one chosen with /stack lets its triage read it first
    const r = args.stack ? undefined : await runner.triage(text, undefined, controller.signal).catch(() => undefined);
    if (controller.signal.aborted) {
      process.stderr.write(yellow("interrupted", err) + "\n");
      return EXIT.interrupted;
    }
    if (r) process.stderr.write(dim(`triage (${r.model}, ${(r.ms / 1000).toFixed(1)}s${r.thought ? ", it thought first" : ""}): ${r.error ? `did not decide, so the stack runs: ${r.error}` : r.route === "one" ? "not the stack's work, the model answers alone" : "the stack's work"}`, err) + "\n");
    if (r?.route !== "one") {
      // a stack's nodes do not use the MCP servers
      await hub?.close();
      return promptStack(core, trace, args, runner, text, controller, mentions);
    }
    await runner.close();
  }

  workspace.mcp = hub ?? (await startMcp(core, workspace.root, trace));
  const session = core.session("cli", workspace, trace);
  if (args.model) session.use(args.model);
  try {
    let midLine = false;
    const r = await session.send(text, {
      signal: controller.signal,
      ...(mentions && { mentions }),
      onDelta: args.json
        ? undefined
        : (t) => {
            process.stdout.write(t);
            midLine = !t.endsWith("\n");
          },
      // the tools go to stderr, so stdout keeps only the answer
      onTool: args.json
        ? undefined
        : (e) => {
            if (e.phase !== "end") return;
            if (midLine) process.stdout.write("\n");
            midLine = false;
            const mark = e.result!.ok ? green("●", err) : red("●", err);
            process.stderr.write(`${mark} ${e.label}\n  ${dim(`⎿ ${e.result!.summary}`, err)}\n`);
          },
    });
    // what the model left running in the background stops here
    await workspace.close();
    if (args.json) {
      const { text, ...measures } = r;
      console.log(JSON.stringify({ session: session.id, ...measures, response: text }, null, 2));
    } else {
      if (!r.text.endsWith("\n")) process.stdout.write("\n");
      if (process.stderr.isTTY || r.fallback) process.stderr.write(footer(r, session.id, useColor(process.stderr)) + "\n");
    }
    return EXIT.ok;
  } catch (e) {
    if (controller.signal.aborted) {
      process.stderr.write("\n" + yellow("interrupted", useColor(process.stderr)) + "\n");
      return EXIT.interrupted;
    }
    // a fallback that covers was already tried in the model's place; one that explains says what failed, and where
    if (!core.fallback || core.fallback.covers) throw e;
    let failed: string | undefined;
    try {
      failed = session.model ?? core.defaultModel();
    } catch {}
    const error = e instanceof ProviderError ? `${e.provider}: ${e.message}` : (e as Error).message;
    process.stderr.write(red(`kli: ${error}`, err) + "\n");
    const rescue = await explain(core, trace, { of: "model", where: failed ?? "the model", errors: [error], request: text }, args, controller.signal, failed);
    if (args.json) console.log(JSON.stringify({ session: session.id, error, ...(rescue && { rescue }) }, null, 2));
    return EXIT.failure;
  } finally {
    await workspace.close();
  }
}

/**
 * The MCP servers of kli -p and kli run, started and waited for: a server that did not start, and the folder's
 * servers not approved yet, are said on stderr (there is no one to ask here).
 */
async function startMcp(core: Core, root: string, trace: TraceSinkLike): Promise<McpHub | undefined> {
  const hub = core.mcp(root, pkg.version, trace);
  if (!hub) return undefined;
  const err = useColor(process.stderr);
  if (hub.projectError) process.stderr.write(yellow(`kli: ${hub.projectError}`, err) + "\n");
  hub.onUnasked = (q) => process.stderr.write(yellow(`kli: the MCP server ${q.server} asked the person something, and got a no: there is no terminal to ask here${q.message ? ` (${q.message.replace(/\s+/g, " ").slice(0, 200)})` : ""}`, err) + "\n");
  await hub.ready();
  for (const s of hub.list()) if (s.state === "failed" || s.state === "needs-login") process.stderr.write(yellow(`kli: MCP server ${s.name}: ${s.why}`, err) + "\n");
  const waiting = hub.unapproved().map((s) => s.name);
  if (waiting.length) process.stderr.write(dim(`kli: this folder's .mcp.json has MCP servers not approved yet (${waiting.join(", ")}): kli in this folder asks, or kli mcp approve <name>`, err) + "\n");
  return hub;
}

/**
 * The config's fallback explains a failure: the line that says so, then the explanation, on stderr (with --json it
 * comes back, for the JSON). Undefined when there is no fallback to ask, or its own call failed (said on stderr).
 */
async function explain(core: Core, trace: TraceSinkLike, failure: Failure, args: Args, signal: AbortSignal, failed?: string): Promise<{ mode: "explain"; model: string; text: string } | undefined> {
  const err = useColor(process.stderr);
  const model = core.fallback ? rescuers(core.fallback, failed)[0] : undefined;
  if (!model) return undefined;
  if (!args.json) process.stderr.write(rescueLine(failure.of, "explain", model, err) + "\n");
  try {
    const r = await core.explain(trace, failure, { signal, failed, ...(!args.json && { onDelta: (t: string) => void process.stderr.write(t) }) });
    if (!r) return undefined;
    if (!args.json) process.stderr.write((r.text.endsWith("\n") ? "" : "\n") + dim(measures(r), err) + "\n");
    return { mode: "explain", model: r.ref, text: r.text };
  } catch (e) {
    process.stderr.write(red(signal.aborted ? "interrupted" : `the fallback could not explain: ${(e as Error).message}`, err) + "\n");
    return undefined;
  }
}

/** Where a rescue's events go: the session's trace. */
type TraceSinkLike = Parameters<Core["explain"]>[0];

/**
 * A stack gave no answer: the config's fallback answers the prompt alone, in the folder and with the permission of
 * kli -p (when it covers; the answer goes to stdout, as the stack's would), or explains what failed (on stderr).
 */
async function rescueStack(core: Core, trace: TraceSinkLike, args: Args, r: StackResult, text: string, signal: AbortSignal, mentions?: Mentioned): Promise<{ ok: boolean; rescue?: { mode: "cover" | "explain"; model: string; text: string } }> {
  const failure = stackFailure(r, text);
  const err = useColor(process.stderr);
  const workspace = new Workspace(process.cwd());
  workspace.mode = args.permissionMode ?? "default";
  const cover = core.coverSession(workspace, trace, failure);
  if (!cover) {
    const rescue = await explain(core, trace, failure, args, signal);
    return { ok: false, ...(rescue && { rescue }) };
  }
  if (!args.json) process.stderr.write(rescueLine("stack", "cover", cover.session.model!, err) + "\n");
  let midLine = false;
  try {
    const answer = await cover.session.send(text, {
      signal,
      fallback: cover.rest,
      rescue: "cover",
      ...(mentions && { mentions }),
      ...(!args.json && {
        onDelta: (t: string) => {
          process.stdout.write(t);
          midLine = !t.endsWith("\n");
        },
        onTool: (e: { phase: string; label: string; result?: { ok: boolean; summary: string } }) => {
          if (e.phase !== "end") return;
          if (midLine) process.stdout.write("\n");
          midLine = false;
          process.stderr.write(`${e.result!.ok ? green("●", err) : red("●", err)} ${e.label}\n  ${dim(`⎿ ${e.result!.summary}`, err)}\n`);
        },
      }),
    });
    await workspace.close();
    if (!args.json) {
      if (!answer.text.endsWith("\n")) process.stdout.write("\n");
      process.stderr.write(footer(answer, trace.id, err) + "\n");
    }
    return { ok: true, rescue: { mode: "cover", model: answer.ref, text: answer.text } };
  } catch (e) {
    await workspace.close();
    if (midLine) process.stdout.write("\n");
    process.stderr.write(red(signal.aborted ? "interrupted" : `the fallback failed too: ${e instanceof ProviderError ? `${e.provider}: ` : ""}${(e as Error).message}`, err) + "\n");
    return { ok: false };
  }
}

/**
 * A stack answers: each node's line goes to stderr as it ends; the answers go to stdout, as they come when there is
 * one output, or one after the other, each under its node's name, when there are several to compare.
 */
async function promptStack(core: Core, trace: TraceSinkLike, args: Args, runner: StackRunner, text: string, controller: AbortController, mentions?: Mentioned): Promise<number> {
  const outputs = stackOutputs(runner.stack);
  const single = outputs.length === 1 ? outputs[0] : undefined;
  const err = useColor(process.stderr);
  const out = useColor(process.stdout);
  let streamed = false;
  let midLine = false;
  const print = (r: StackResult) => {
    if (single) {
      // streamed already, and its line ended when the node did
      const o = r.outputs[0]!;
      if (!streamed && o.text) process.stdout.write(o.text.endsWith("\n") ? o.text : o.text + "\n");
      return;
    }
    r.outputs.forEach((o, i) => {
      if (i) process.stdout.write("\n");
      process.stdout.write(bold(`── ${o.node} · ${o.answeredBy ?? o.model} ──`, out) + "\n");
      const empty = o.status === "ok" ? "(it answered with no text)" : `(${o.status}${o.error ? `: ${o.error}` : ""})`;
      process.stdout.write((o.text || dim(empty, out)) + "\n");
    });
  };
  try {
    const r = await runner.send(text, {
      signal: controller.signal,
      ...(mentions && { mentions }),
      onEvent: args.json
        ? undefined
        : (e) => {
            // the only output streams as it comes; the other nodes report when they end
            if (e.type === "delta" && e.node === single) {
              process.stdout.write(e.text);
              streamed = true;
              midLine = !e.text.endsWith("\n");
            }
            if (e.type === "end") {
              if (midLine) process.stdout.write("\n");
              midLine = false;
              process.stderr.write(nodeLine(e.result, err) + "\n");
            }
          },
    });
    await runner.close();
    const answered = r.outputs.some((o) => o.status === "ok");
    if (args.json) {
      // no answer came: the fallback takes it before the JSON is written, and goes in it
      const rescued = answered ? undefined : await rescueStack(core, trace, args, r, text, controller.signal, mentions);
      const node = ({ text, ...m }: NodeResult) => m;
      console.log(JSON.stringify({ session: runner.id, stack: r.name, ms: r.ms, nodeMs: r.nodeMs, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd, nodes: r.nodes.map(node), outputs: r.outputs.map((o) => ({ node: o.node, model: o.answeredBy ?? o.model, status: o.status, text: o.text })), ...(rescued?.rescue && { rescue: rescued.rescue }) }, null, 2));
      return answered || rescued?.ok ? EXIT.ok : EXIT.failure;
    } else {
      print(r);
      // a verifier's verdict goes with the measurements, on stderr: stdout keeps only the answers
      for (const n of r.nodes)
        if (n.verdict) process.stderr.write("\n" + verdictRows(n.verdict, `${n.node} · ${n.answeredBy ?? n.model}`, r.outputs.map((o) => o.node), process.stderr.columns || 100, err).join("\n") + "\n");
      // who chose the answer, why, and why the ones before it in "by" did not
      for (const n of r.nodes)
        if (n.choice) {
          process.stderr.write(dim(`${n.node} chose ${n.choice.node} (${n.choice.label}), by ${n.choice.by}${n.choice.why ? `: ${n.choice.why}` : ""}`, err) + "\n");
          for (const p of n.choice.passed ?? []) process.stderr.write(dim(`  passed over ${p}`, err) + "\n");
        }
      // what the grounding nodes handed on, each excerpt where the next step read it
      const grounded = groundRows(r.nodes, process.stderr.columns || 100, err);
      if (grounded.length) process.stderr.write(grounded.join("\n") + "\n");
      // what the nodes that write changed: nothing is applied here; the diffs stay, to apply by hand
      const changes = changesRows(r.nodes, process.stderr.columns || 100, err);
      // the only node that writes changed the folder itself: there is nothing to apply
      const toApply = r.nodes.some((n) => n.changes?.files.length && !n.changes.inFolder);
      if (changes.length) process.stderr.write(changes.join("\n") + "\n" + (toApply ? dim("nothing was applied, and the copies are gone: git apply <diff>, from the top of the folder, applies one", err) + "\n" : ""));
      process.stderr.write(stackFooter(r, runner.id, err) + "\n");
    }
    if (answered) return EXIT.ok;
    return (await rescueStack(core, trace, args, r, text, controller.signal, mentions)).ok ? EXIT.ok : EXIT.failure;
  } catch (e) {
    await runner.close();
    if (controller.signal.aborted) {
      process.stderr.write("\n" + yellow("interrupted", err) + "\n");
      return EXIT.interrupted;
    }
    throw e;
  }
}

function table(rows: string[][], color: boolean): void {
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => visibleWidth(r[i]!))));
  rows.forEach((r, i) => {
    const line = r.map((c, j) => c + " ".repeat(widths[j]! - visibleWidth(c))).join("   ").trimEnd();
    console.log(i === 0 ? dim(line, color) : line);
  });
}

/** Every location → provider, with what each one uses by default and whether its credentials are there. */
function showLocations(core: Core, json: boolean): number {
  const { locations } = core.config;
  const color = useColor(process.stdout);
  if (json) {
    console.log(JSON.stringify({ model: core.config.model, fallback: core.config.fallback, locations }, null, 2));
    return EXIT.ok;
  }
  const rows: string[][] = [];
  for (const [name, l] of Object.entries(locations)) {
    const status = core.status(name);
    rows.push([name, describeLocation(l), isMachine(l) ? "" : (l.model ?? ""), status.ready ? (status.auth ? green("✓ ", color) + status.auth : "") : red("✕ ", color) + status.auth]);
    if (!isMachine(l)) continue;
    for (const [p, prov] of Object.entries(l.providers)) {
      const what = prov.type === "server" ? `server :${prov.port}${prov.tunnel ? " · ssh tunnel" : ""}` : `cli ${prov.command}`;
      let credentials = "";
      try {
        const info = core.describe(prov.model || prov.type === "cli" ? `${name}/${p}` : `${name}/${p}/x`);
        credentials = (info.ready ? green("✓ ", color) : red("✕ ", color)) + info.auth;
      } catch (e) {
        credentials = red("✕ ", color) + (e as Error).message;
      }
      rows.push([`  ${p}`, what, prov.model ?? dim(prov.type === "cli" ? "its default" : "—", color), credentials]);
    }
  }
  table([["location / provider", "where", "default model", "credentials"], ...rows], color);
  let model = "—";
  try {
    model = core.defaultModel();
  } catch {}
  const f = core.fallback;
  console.log(dim(`model ${model}${f ? ` · fallback ${f.models.join(" → ")} (${f.covers ? "does the work that fails" : "explains what fails"})` : ""}`, color));
  return EXIT.ok;
}

/** The places `kli models` and `kli check` look at: one location or provider, or all of them. */
function places(core: Core, where?: string): string[] {
  if (where) return [where];
  return Object.entries(core.config.locations).flatMap(([name, l]) => (isMachine(l) ? Object.keys(l.providers).map((p) => `${name}/${p}`) : [name]));
}

async function showModels(core: Core, where: string | undefined, json: boolean): Promise<number> {
  const color = useColor(process.stdout);
  const all = await Promise.all(
    places(core, where).map(async (place) => {
      try {
        return { place, models: await core.models(place) };
      } catch (e) {
        return { place, error: (e as Error).message };
      }
    }),
  );
  if (json) {
    console.log(JSON.stringify(all, null, 2));
    return all.some((a) => a.error) ? EXIT.failure : EXIT.ok;
  }
  let current = "";
  try {
    current = core.defaultModel();
  } catch {}
  for (const { place, models, error } of all) {
    console.log(`${place}`);
    if (error) console.log(`  ${red(`✕ ${error}`, color)}`);
    else if (!models!.length) console.log(dim("  lists no models", color));
    else {
      const [location] = place.split("/");
      const prefix = isMachine(core.config.locations[location!]!) ? place : location;
      const rows = models!.map((m) => [sameModel(`${prefix}/${m.id}`, current) ? green("●", color) : " ", m.id, dim(m.detail ?? "", color)]);
      table([["", "model", "detail"], ...rows].map((r) => ["", ...r]), color);
    }
  }
  return all.some((a) => a.error) && where ? EXIT.failure : EXIT.ok;
}

async function showCheck(core: Core, where: string | undefined, json: boolean): Promise<number> {
  const color = useColor(process.stdout);
  // each provider's own default model (a server or an API without one is skipped)
  const refs = places(core, where).filter((place) => {
    if (where) return true;
    const [location, p] = place.split("/");
    const l = core.config.locations[location!]!;
    return isMachine(l) ? l.providers[p!]!.type === "cli" || !!l.providers[p!]!.model : !!l.model;
  });
  const results = await Promise.all(refs.map(async (ref) => ({ ref, ...(await core.check(ref)) })));
  if (json) console.log(JSON.stringify(results.map(({ target, ...r }) => ({ ...r, model: target?.ref })), null, 2));
  else
    for (const r of results) {
      const name = (r.target?.ref ?? r.ref).padEnd(36);
      if (r.ok) {
        console.log(`${green("✓", color)} ${name} ${(r.ms! / 1000).toFixed(1)}s · ${JSON.stringify(r.reply)}`);
        // llama.cpp answers to any name: the config's is then only a label, and the screen and the trace repeat it
        if (r.serves) console.log(yellow(`  the server serves ${r.serves}, and answers to any name: "${r.target!.model}" here is only a label (rename it in the config, or choose it with /model)`, color));
        // a parallel foreach sends a server only as many requests at once as the config says
        if (r.slots) {
          const [location, provider] = [r.target!.location, r.target!.provider];
          console.log(yellow(`  the server answers ${r.slots.server} requests at once (total_slots), and the config says ${r.slots.config}: "slots": ${r.slots.server} in ${location}/${provider} lets a parallel foreach use them`, color));
        }
      }
      else if (r.skipped) console.log(`${yellow("–", color)} ${name} skipped: ${r.error}`);
      else console.log(`${red("✕", color)} ${name} ${r.error}`);
    }
  return results.some((r) => !r.ok && !r.skipped) ? EXIT.failure : EXIT.ok;
}

function describeEvent(e: StoredEvent): string {
  // a stack's node: its name before what it did
  // an item of a parallel foreach: which (3; 3.2 for the second of a loop inside the third)
  const item = e.item ? `  [item ${itemLabel(e.item)}]` : "";
  const time = new Date(e.ts).toTimeString().slice(0, 8) + (e.node ? `  [${e.node}]` : "") + item + (e.rescue ? "  [fallback]" : "");
  const short = (t?: string) => (t === undefined ? "" : JSON.stringify(t.length > 100 ? t.slice(0, 100) + "…" : t));
  const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  switch (e.type) {
    case "triage":
      return `${time}  triage       ${e.model} · ${secs(e.ms)}${e.thought ? " · thought first" : ""} · ${e.route === "one" ? "one model answers" : "the stack runs"}${e.error ? ` (${e.error})` : ""}${e.why ? ` · ${short(e.why)}` : ""}`;
    case "stack":
      return e.phase === "start"
        ? `${time}  stack        ${e.name} · ${e.nodes?.join(", ")}`
        : `${time}  stack        ${e.name} · ${secs(e.ms ?? 0)} · ${e.ok ? "answered" : "no output answered"}`;
    case "node": {
      const tokens = e.inputTokens !== undefined ? ` · ${e.inputTokens}→${e.outputTokens} tokens` : "";
      const tools = e.tools ? ` · ${e.tools} tools${e.toolFailures ? ` (${e.toolFailures} failed${e.refused ? `, ${e.refused} refused` : ""})` : ""}` : "";
      return `${time}  node         ${e.model} · ${e.status} · ${secs(e.ms)}${tokens}${tools}${e.error ? ` · ${e.error}` : ""}`;
    }
    case "start":
      return `${time}  start        ${e.user} · ${e.surface}${e.profile ? ` · ${e.profile}` : ""}`;
    case "resume":
      return `${time}  resume       ${e.user} · ${e.surface}${e.root ? ` · in ${e.root}` : ""}`;
    case "merge":
      return `${time}  merge        the session ${e.from}${e.root ? ` · from ${e.root}` : ""}${e.events ? ` · ${e.events.length} events` : ""}`;
    case "prompt":
      return `${time}  prompt       ${short(e.content)}${e.editor ? ` · with ${e.editor.lines ? `${e.editor.lines} of ` : ""}${e.editor.file} from the editor` : ""}${e.mentions?.length ? ` · with ${e.mentions.map((m) => `${m.what} (${m.summary})`).join(", ")}` : ""}`;
    case "request":
      return `${time}  request      ${e.provider} · ${e.model} · ${e.messages} messages`;
    case "response": {
      const tokens = e.inputTokens !== undefined ? ` · ${e.inputTokens}→${e.outputTokens} tokens` : "";
      return `${time}  response     ${e.provider} · ${secs(e.ms)}${tokens}${e.seed !== undefined ? ` · seed ${e.seed}` : ""}  ${short(e.content)}`;
    }
    case "failure":
      return `${time}  failure      ${e.provider}${e.model ? ` · ${e.model}` : ""} · ${secs(e.ms)} · ${e.error}${e.afterText ? " (after the answer started)" : ""}`;
    case "interrupted":
      return `${time}  interrupted  ${e.provider} · ${secs(e.ms)} · by the user`;
    case "fallback":
      return `${time}  fallback     ${e.from} → ${e.to}`;
    case "rescue":
      return `${time}  rescue       ${e.of} · ${e.where} · ${e.to} ${e.mode === "cover" ? "does the work" : "explains"} · ${e.reason}`;
    case "tool":
      return `${time}  tool         ${e.detail} · ${e.replayed ? "replayed" : secs(e.ms)} · ${e.ok ? "" : "✕ "}${e.summary}`;
    case "shell":
      return `${time}  shell        ! ${e.command} · ${secs(e.ms)} · exit ${e.code ?? "none"}`;
    case "mcp":
      return `${time}  mcp          ${e.server} · ${secs(e.ms)} · ${e.ok ? `connected · ${e.tools ?? 0} tool${e.tools === 1 ? "" : "s"}` : `✕ ${e.error}`}`;
    case "elicit":
      return `${time}  elicit       ${e.server} asked${e.mode === "form" ? ` for ${e.fields?.join(", ") || "a yes"}` : e.host ? ` to open ${e.host}` : ""} · ${secs(e.ms)} · ${e.action}${e.error ? `: ${e.error}` : ""}  ${short(e.content)}`;
    case "later":
      return `${time}  later        ${e.provider} went on in the background${e.error ? ` · ✕ ${e.error}` : ""}  ${short(e.content)}`;
    case "apply":
      return `${time}  apply        ${e.files.length} file${e.files.length === 1 ? "" : "s"} +${e.added} −${e.removed} to the folder${e.patch ? ` · ${e.patch}` : ""}`;
    case "ground":
      return `${time}  ground       ${e.excerpts.length} excerpts · ${e.tokens} tokens${e.cut ? ` (${e.cut} left out)` : ""} · ${e.sources.map((x) => `${x.name} ${x.error ? `✕ ${x.error}` : `${x.kept}/${x.found}`}`).join(" · ")}`;
    case "runbook":
      return e.phase === "start"
        ? `${time}  runbook      ${e.name}${e.file ? ` · ${e.file}` : ""}${e.args && Object.keys(e.args).length ? ` · ${Object.entries(e.args).map(([k, v]) => `${k}=${v}`).join(" ")}` : ""} · seed ${e.seed}${e.prereg ? ` (the pulse of ${e.prereg.file})` : e.given ? " (--seed)" : ""}${e.replays ? ` · replays ${e.replays}` : ""}`
        : `${time}  runbook      ${e.name} · ${secs(e.ms ?? 0)} · ${e.ok ? "ended" : e.interrupted ? "interrupted" : `stopped: ${e.error}`}${e.draws || e.seeded ? ` · ${used(e.draws ?? 0, e.seeded ?? 0)} from seed ${e.seed}` : ""}${e.replayed !== undefined ? ` · ${e.replayed} step${e.replayed === 1 ? "" : "s"} replayed` : ""}${e.content ? `  ${short(e.content)}` : ""}`;
    case "replay":
      return `${time}  replay       L${e.line ?? "?"} · ${e.replayed} step${e.replayed === 1 ? "" : "s"} given back from ${e.of}; from here on it ran: ${e.why}`;
    case "seed":
      return `${time}  seed         ${e.seed} · env.seed${e.ignored ? ", left aside: the run's seed was given (kli run --seed or --prereg)" : ""}`;
    case "pulse": {
      const replayed = e.replayed ? " · replayed" : "";
      if ("uri" in e) return `${time}  pulse        ${e.source} ${e.index} of ${e.time} · checked · ${e.output} · ${e.uri}${replayed}`;
      if ("url" in e) return `${time}  pulse        ${e.source} · healthy · ${qualityLine(e.quality)} · ${e.output} · ${e.url}${replayed}`;
      // a source that gave no seed, where the ?? after it took its place
      if ("failed" in e) return `${time}  pulse        ${e.source} · failed: ${e.failed} · the ?? decides${replayed}`;
      return `${time}  pulse        ${e.source} · this machine's generator · ${e.output}${replayed}`;
    }
    case "decide": {
      const value =
        e.value !== undefined ? (typeof e.value === "string" ? e.value : JSON.stringify(e.value))
        : e.chars !== undefined ? `${e.chars} characters`
        : e.items !== undefined ? `${e.items} item${e.items === 1 ? "" : "s"}`
        : "—";
      const flags = [
        ...(e.think ? [e.think === "cot" ? "reasoned first" : "its own reasoning"] : []),
        ...(e.forced ? [e.forced === "over" ? "forced in the debugger, over the model's answer" : "forced in the debugger: no model asked"] : []),
        ...(e.thought ? ["thought: asked with room"] : []),
        ...(e.retried ? ["asked again"] : []),
        ...(e.default ? ["?? value"] : []),
        ...(e.fallbackOf ? [`fallback of ${e.fallbackOf}`] : []),
        ...(e.p !== undefined ? [`p ${e.p}${e.spread ? ` (${Object.entries(e.spread).map(([k, x]) => `${k} ${x}`).join(", ")}; mass ${e.mass})` : ""}`] : []),
        ...(e.unread ? [`no p: ${e.unread}`] : []),
        ...(e.sample ? [`sample ${e.sample[0]}/${e.sample[1]}`] : []),
        ...(e.order ? [`order ${e.order[0]}/${e.order[1]}${e.position ? `, its answer in place ${e.position}` : ""}`] : []),
        ...(e.vote ? [`vote ${e.vote[0]}/${e.vote[1]}`] : []),
        ...(e.thread ? [turnsShown(e.thread, e.turns ?? 0)] : []),
        ...(e.temperature ? [`temperature ${e.temperature}`] : []),
        ...(e.seeds?.length ? [`seed ${e.seeds.join(", ")}`] : []),
        ...(e.error ? [e.error] : []),
      ];
      return `${time}  decide       L${e.line ?? "?"} ${e.token} · ${e.model} · ${e.replayed ? "replayed" : secs(e.ms)} · ${value}${flags.map((f) => ` · ${f}`).join("")}  ${short(e.content)}`;
    }
    case "task":
      return `${time}  task         L${e.line ?? "?"} · ${e.model}${e.fallbackOf ? ` (fallback of ${e.fallbackOf})` : ""} · ${e.replayed ? "replayed" : secs(e.ms)} · ${e.steps} step${e.steps === 1 ? "" : "s"}${e.changed?.length ? ` · changed ${e.changed.join(", ")}` : ""}${e.error ? ` · ${e.error}` : ""}  ${short(e.content)}`;
    case "print":
      return `${time}  print        ${short(e.content)}`;
    case "orders": {
      const agreed = e.share === 1 ? "every order agreed" : `${Math.round(e.share * e.orders)} of ${e.orders} orders${e.tie ? ", a tie drawn from the seed" : ""} · the place decided some`;
      return `${time}  orders       L${e.line ?? "?"} · ${e.value === undefined ? "no answer" : short(e.value)}${e.default ? " (the ?? value)" : ""} · ${agreed} · places ${e.positions.map((p) => p ?? "✕").join(", ")}`;
    }
    case "vote": {
      const votes = e.models.map((m, i) => `${m} ${e.answers[i] ?? "✕"}`).join(", ");
      const agreed = e.value === undefined ? `no majority${e.default ? " · the ?? decides" : ""}` : e.share === 1 ? `the ${e.models.length} votes agreed` : `${Math.round(e.share * e.models.length)} of ${e.models.length} votes`;
      return `${time}  vote         L${e.line ?? "?"} · ${e.value === undefined ? "—" : short(e.value)} · ${agreed} · ${votes}`;
    }
    case "parallel":
      return `${time}  parallel     L${e.line ?? "?"} foreach ${e.name} · ${e.items} item${e.items === 1 ? "" : "s"}${e.most ? ` · at most ${e.most} request${e.most === 1 ? "" : "s"} at once` : ""} · ${secs(e.ms)}`;
    case "world":
      return `${time}  world        L${e.line ?? "?"} ${short(e.case)} · ${secs(e.ms)} · ${e.ok ? [e.vars?.length ? `changed ${e.vars.join(", ")}` : "changed no variable", e.changed?.length ? `files ${e.changed.join(", ")}${e.patch ? ` (${e.patch})` : ""}` : ""].filter(Boolean).join(" · ") : `failed: ${e.error}`}`;
    case "collapse":
      return `${time}  collapse     L${e.line ?? "?"} → ${short(e.chosen)} ${e.by === "alone" ? "(the only world that ended)" : `of ${e.worlds.join(", ")}`}${e.applied?.length ? ` · applied ${e.applied.join(", ")}` : ""}`;
    case "design":
      return `${time}  design       L${e.line ?? "?"} ${e.name} · ${e.how}(${e.factors.join(", ")}) · ${e.cases} case${e.cases === 1 ? "" : "s"} of ${e.product}${e.repeat > 1 ? ` × ${e.repeat} repeats = ${e.runs} runs` : ""}`;
    case "analysis":
      return `${time}  analysis     L${e.line ?? "?"} ${e.result}${e.design ? ` over ${e.design.name}` : ""} · ${analysisSummary({ kind: e.kind, runs: e.whole.n, value: e.whole.value, lo: e.whole.lo, hi: e.whole.hi, tests: e.factors.flatMap((f): [string, number][] => (f.test ? [[f.name, f.test.p]] : [])), apart: e.pairs.apart.length, examined: e.pairs.examined }, false)}`;
    case "solve":
      return `${time}  solve        L${e.line ?? "?"} ${e.solver} · ${e.status ?? `failed: ${e.error}`}${e.objective !== undefined ? ` · objective ${e.objective}` : ""} · seed ${e.seed}${e.limit !== undefined ? ` · limit ${secs(e.limit)}` : ""} · ${e.replayed ? "replayed" : secs(e.ms)} · ${e.fence}`;
  }
}

function showSessions(core: Core, id: string | undefined, json: boolean): number {
  const dir = core.sessionsDir;
  const color = useColor(process.stdout);
  if (id) {
    const match = listSessions(dir, Infinity).find((s) => s === id || s.startsWith(id));
    const events = match ? readTrace(dir, match) : [];
    if (!events.length) throw new ArgsError(`session not found: "${id}"`);
    console.log(json ? JSON.stringify(events, null, 2) : events.map(describeEvent).join("\n"));
    // a runbook's run ends with the measures of each line
    if (!json)
      for (const e of events)
        if (e.type === "runbook" && e.phase === "end" && e.lines?.length) console.log(measuresRows(e.lines, color, e.name, widthOf(process.stdout)).join("\n"));
    return EXIT.ok;
  }
  const summary = listSessions(dir).map((s) => {
    const events = readTrace(dir, s);
    const prompts = events.filter((e) => e.type === "prompt" && !e.rescue);
    const last = events.findLast((e) => e.type === "response" || e.type === "failure");
    const first = prompts[0]?.type === "prompt" ? (prompts[0].content ?? "") : "";
    return { session: s, prompts: prompts.length, provider: last && "provider" in last ? last.provider : undefined, first };
  });
  if (json) console.log(JSON.stringify(summary, null, 2));
  else if (!summary.length) console.log(dim(`no sessions in ${dir}`, color));
  else
    for (const s of summary) {
      const info = dim(`${String(s.prompts).padStart(2)} prompts · ${(s.provider ?? "—").padEnd(10)}`, color);
      console.log(`${s.session}  ${info}  ${s.first.replace(/\s+/g, " ").slice(0, 60)}`);
    }
  return EXIT.ok;
}

async function showStats(core: Core, args: Args): Promise<number> {
  const days = args.days ?? 30;
  const stats = collectStats(core.sessionsDir, { days });
  if (args.json) {
    console.log(JSON.stringify({ periodDays: days, ...stats }, null, 2));
    return EXIT.ok;
  }
  const color = useColor(process.stdout);
  const tokens = TOKENS[color ? await detectTheme() : "dark"];
  const cols = Math.min(process.stdout.columns || 80, 110);
  console.log(statsReport(stats, `Kli stats · last ${days} day${days === 1 ? "" : "s"}`, cols, tokens, color).join("\n"));
  return EXIT.ok;
}

/** `kli stackbuilder`: the stack builder page, up until Ctrl+C; what is saved there goes to the config. */
async function serveBuilder(core: Core): Promise<number> {
  const err = useColor(process.stderr);
  const builder = startBuilder(core, {
    root: process.cwd(),
    onChange: (c) =>
      process.stderr.write(dim(c.active !== undefined ? `${c.active ? `the stack ${c.active}` : "the model"} answers now` : c.deleted ? `deleted the stack ${c.deleted}` : `saved the stack ${c.saved}${c.previous ? ` (was ${c.previous})` : ""}`, err) + "\n"),
  });
  const opened = openInBrowser(builder.url);
  console.log(`stack builder ${opened ? "opened in your browser" : "is up"}: ${builder.url}`);
  process.stderr.write(dim("on this machine only · what you save goes to the config · Ctrl+C stops it", err) + "\n");
  await new Promise<void>((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
  await builder.stop();
  return EXIT.ok;
}

/**
 * kli runbookbuilder [file]: the runbook builder in the browser, for the runbooks of this folder, until Ctrl+C. With
 * --json it is a program that started it (the VS Code extension, which shows the page in a panel): the address goes
 * out as one line of JSON, no browser opens, and it stops when that program closes its input, as kli lsp does, so a
 * crashed editor leaves no server behind.
 */
async function serveRunbookBuilder(core: Core, file: string | undefined, json: boolean): Promise<number> {
  const err = useColor(process.stderr);
  if (file && !existsSync(file)) throw new ArgsError(`runbook not found: ${file}`);
  if (file && !isRunbookFile(file)) throw new ArgsError(`kli runbookbuilder opens a .runbook or .rb file, not ${file}`);
  const builder = startRunbookBuilder(core, { root: process.cwd(), ...(file && { file }), onSave: (path) => process.stderr.write(dim(`saved ${path}`, err) + "\n") });
  if (json) console.log(JSON.stringify({ url: builder.url, root: process.cwd() }));
  else {
    const opened = openInBrowser(builder.url);
    console.log(`runbook builder ${opened ? "opened in your browser" : "is up"}: ${builder.url}`);
    process.stderr.write(dim("on this machine only · the .runbook and .rb files of this folder and of ~/.kli/runbooks · Ctrl+C stops it", err) + "\n");
  }
  await new Promise<void>((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
    if (json) {
      process.stdin.once("end", resolve);
      process.stdin.once("close", resolve);
      process.stdin.resume();
    }
  });
  // stopped by a signal: the input read would keep kli up
  if (json) process.stdin.destroy();
  await builder.stop();
  return EXIT.ok;
}

/** `kli init`: what this machine has (servers, CLIs, API keys) becomes the config, with stacks to start from. */
async function init(): Promise<number> {
  const color = useColor(process.stdout);
  const path = process.env.KLI_CONFIG || join(KLI_DIR, "config.json");
  const shown = path.startsWith(homedir() + "/") ? "~" + path.slice(homedir().length) : path;
  if (existsSync(path)) {
    console.log(`${shown} already exists, and kli uses it: /model adds sources, kli stackbuilder draws stacks.`);
    console.log(dim("To start over, move it away and run kli init again.", color));
    return EXIT.usage;
  }
  process.stderr.write(dim("looking at this machine…", useColor(process.stderr)) + "\n");
  const found = await lookAround();
  const lines: string[] = [];
  for (const [command, preset] of Object.entries(CLI_PRESETS))
    lines.push(found.clis.includes(command) ? `  ${green("✓", color)} ${preset.label} (${command})` : dim(`  · ${preset.label} (${command}): not on the PATH`, color));
  for (const s of SERVER_PORTS) {
    const server = found.servers.find((f) => f.name === s.name);
    if (!server) lines.push(dim(`  · ${s.label} on :${s.port}: not running`, color));
    else lines.push(`  ${green("✓", color)} ${s.label} on :${s.port} · ${server.models.length ? server.models.slice(0, 4).join(", ") + (server.models.length > 4 ? ", …" : "") : yellow("no models yet", color)}`);
  }
  for (const api of STARTER_APIS)
    lines.push(found.keys.includes(api.env) ? `  ${green("✓", color)} ${api.env}` : dim(`  · ${api.env}: not set`, color));
  // a physical source of entropy is not something to talk to: said only when it is here
  if (found.entropy) lines.push(`  ${green("✓", color)} rfentropy on :8787 · a physical source of entropy: pulse("${HERE}")`);
  console.log(bold("On this machine", color));
  console.log(lines.join("\n"));
  const config = starterConfig(found);
  if (!Object.keys(config.locations).length) {
    console.log("");
    console.log("Nothing to talk to yet. Any one of these is enough:");
    console.log("  · a local server: install Ollama (https://ollama.com) and run  ollama pull qwen3:4b");
    console.log("  · a CLI Kli knows, logged in: Claude Code (claude), Antigravity (agy), OpenCode (opencode), Kimi Code (kimi)");
    console.log("  · an API key in ~/.kli/.env: ANTHROPIC_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY or OPENAI_API_KEY");
    console.log("Then run kli init again.");
    return EXIT.failure;
  }
  mkdirSync(dirname(path), { recursive: true });
  saveConfig(path, config);
  const stacks = Object.keys(config.stacks ?? {});
  console.log("");
  console.log(`${green("Wrote", color)} ${shown}`);
  if (config.model) console.log(`  model   ${config.model}${config.model.startsWith(`${HERE}/`) && found.clis.includes(config.model.split("/")[1]!) ? dim("  (a CLI works as an agent in the folder where kli runs; Shift+Tab: plan mode)", color) : ""}`);
  console.log(`  stacks  ${stacks.length ? stacks.join(", ") : dim("none: a stack needs two models (ollama pull another one, or log in to a second CLI)", color)}`);
  console.log("");
  console.log("Next:");
  const next: [string, string][] = [
    ["kli check", "say \"ok\" to each model and measure it"],
    ...(stacks.includes("compare") ? ([["kli --stack compare \"what is a golem?\"", "two models side by side"]] as [string, string][]) : []),
    ["kli", "a session here: /model, /stack, /help"],
    ["kli stackbuilder", "draw, test and save stacks in the browser"],
  ];
  const width = Math.max(...next.map(([c]) => c.length));
  for (const [c, what] of next) console.log(`  ${c.padEnd(width)}  ${dim(what, color)}`);
  return EXIT.ok;
}

async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  switch (args.command) {
    case "help":
      console.log(helpText(process.stdout.isTTY && process.stdout.columns ? process.stdout.columns : 100, useColor(process.stdout)));
      return EXIT.ok;
    case "version":
      console.log(pkg.version);
      return EXIT.ok;
    case "golem": {
      console.log(gallery(useColor(process.stdout)).join("\n"));
      return EXIT.ok;
    }
  }
  if (args.command === "init") return init();
  if (args.command === "lsp") return lsp();
  if (args.command === "dap") return dap();
  const core = openCore();
  if (args.command === "locations") return showLocations(core, args.json);
  if (args.command === "models") return showModels(core, args.id, args.json);
  if (args.command === "check") return showCheck(core, args.id, args.json);
  if (args.command === "sessions") return showSessions(core, args.id, args.json);
  if (args.command === "stats") return showStats(core, args);
  if (args.command === "stackbuilder") return serveBuilder(core);
  if (args.command === "runbookbuilder") return serveRunbookBuilder(core, args.id, args.json);
  if (args.command === "run") return runRunbook(core, args);
  if (args.command === "prereg") return preregRunbook(core, args);
  if (args.command === "mcp") return mcpCommand(core, args.mcp ?? [], pkg.version);
  return prompt(core, args);
}

/**
 * kli lsp: the language server of runbooks, for an editor. Without a config it still reads and checks the text, only
 * not the models and the stacks, and says so once.
 */
async function lsp(): Promise<number> {
  let core: Core | undefined;
  let warning: string | undefined;
  try {
    const path = findConfig();
    if (path) core = new Core(loadConfig(path), path);
    else warning = "Kli has no config here (kli init writes one): the runbooks are checked without the models and the stacks";
  } catch (e) {
    warning = `Kli's config did not load (${(e as Error).message}): the runbooks are checked without the models and the stacks`;
  }
  return serveLsp({ context: (dir, read) => langContext(core, dir, read), sessionsDir: core?.sessionsDir ?? join(KLI_DIR, "sessions"), version: pkg.version, ...(warning && { warning }) });
}

/** kli dap: the debugger, for an editor; Kli's config is opened when the editor launches a runbook. */
async function dap(): Promise<number> {
  return serveDap({
    open: () => {
      const core = openCore();
      return { config: core.config, router: core.router, sessionsDir: core.sessionsDir, trace: () => core.trace("debug") };
    },
    version: pkg.version,
  });
}

/**
 * kli run: reads and checks the runbook (every problem, with its line), then lists its points with --dry, or runs
 * it as kli -p answers: the run on stderr, what main returns on stdout, and what needs permission refused unless
 * --permission-mode lets file edits through.
 */
/** A runbook read and checked as kli run checks it, or the exit code after its problems were said (on stderr). */
function loadRunbook(core: Core, file: string): { source: string; checked: Checked } | number {
  if (!existsSync(file)) throw new ArgsError(`runbook not found: ${file}`);
  const source = readFileSync(file, "utf8");
  // a .rb is Ruby's as often: one with no main() is said as such, with the way to ask a model about it
  if (file.endsWith(".rb") && !looksLikeRunbook(source))
    throw new ArgsError(`${file} does not read as a runbook: a runbook has a main() (text main() { … }); to ask a model about the file, quote the request: kli "run ${file}"`);
  const err = useColor(process.stderr);
  const problems = (errors: RunbookError[]) => {
    process.stderr.write(errors.map((e) => runbookProblem(file, source, e, err)).join("\n\n") + "\n");
    return EXIT.usage;
  };
  // the skills are looked for from the runbook's folder up; the stacks are the config's, with one answer
  const { resolve: models, options } = runbookChecks(core.config, core.router, dirname(resolve(file)));
  let checked;
  try {
    checked = checkRunbook(parseRunbook(source, file), models, options);
  } catch (e) {
    if (e instanceof RunbookError) return problems([e]);
    throw e;
  }
  if (checked.errors.length) return problems(checked.errors);
  return { source, checked };
}

/** Who answers a runbook's questions when its text does not say: env.model (-m, else the config's) and env.decide (the model chosen for the triage, else env.model). */
function runbookModels(core: Core, checked: Checked, model?: string): { model: string; decide: string } {
  const m = checked.models.model ?? (model ? core.router.target(model).ref : core.defaultModel());
  return { model: m, decide: checked.models.decide ?? chosenTriage(core.config) ?? m };
}

/** main's arguments from the command line, or the exit code after the problem was said. */
function runbookArguments(file: string, source: string, checked: Checked, vars: Record<string, string>): Map<string, Value> | number {
  try {
    return mainArguments(checked.main!, vars);
  } catch (e) {
    if (e instanceof RunbookError) {
      process.stderr.write(runbookProblem(file, source, e, useColor(process.stderr)) + "\n");
      return EXIT.usage;
    }
    throw e;
  }
}

/**
 * kli prereg: writes what a run of the runbook will be, before the pulse its seed comes from exists: its files (by
 * SHA-256), main's arguments, the models and the time of NIST's pulse. Committed and pushed before that time, it shows
 * no one chose the seed; kli run --prereg follows it.
 */
async function preregRunbook(core: Core, args: Args): Promise<number> {
  const file = args.id!;
  const err = useColor(process.stderr);
  if (args.model) core.router.target(args.model);
  const loaded = loadRunbook(core, file);
  if (typeof loaded === "number") return loaded;
  const { source, checked } = loaded;
  const values = runbookArguments(file, source, checked, args.vars ?? {});
  if (typeof values === "number") return values;
  const given = givenTime(args.pulse!);
  if ("why" in given) throw new ArgsError(`--pulse: ${given.why}`);
  // NIST's pulses are on the minute: a time between two is the next one's, said as it is
  const time = { at: new Date(Math.ceil(given.at.getTime() / 60_000) * 60_000) };
  if (time.at.getTime() <= Date.now()) throw new ArgsError(`--pulse: the pulse comes after its pre-registration, and ${shownTime(time.at)} has passed`);
  const out = preregFile(file);
  const shownOut = relative(process.cwd(), out) || out;
  if (existsSync(out)) throw new ArgsError(`${shownOut} exists: a pre-registration is not written over (once pushed, it is the record); remove it to write another`);
  const models = runbookModels(core, checked, args.model);
  const p = preregister(checked, { dir: dirname(out), args: args.vars ?? {}, models, from: time.at, kli: pkg.version });
  writeFileSync(out, JSON.stringify(p, null, 2) + "\n");
  const files = Object.keys(p.files);
  const listed = Object.entries(p.args).map(([k, v]) => `${k}=${v}`).join(" ");
  const runbook = relative(process.cwd(), resolve(file)) || file;
  const rows = [
    `${green("●", err)} pre-registration ${shownOut}`,
    `  runbook  ${runbook}${files.length > 1 ? ` · ${files.length} files with their SHA-256 (${files.slice(1).join(", ")})` : " · its SHA-256"}`,
    ...(listed ? [`  args     ${listed}`] : []),
    `  models   env.model ${models.model} · env.decide ${models.decide}`,
    `  seed     NIST's first pulse from ${shownTime(time.at)} on, ${untilText(time.at.getTime() - Date.now())}; NIST gives it about a minute later`,
    dim(`  Commit and push it before ${shownTime(time.at)}: the push's date shows it came before the pulse. Then: kli run ${runbook} --prereg ${shownOut}`, err),
  ];
  process.stderr.write(rows.join("\n") + "\n");
  return EXIT.ok;
}

/** How long until something, in words: in 2 h 10 min, in 40 s. */
function untilText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `in ${s} s`;
  const m = Math.round(s / 60);
  return m < 60 ? `in ${m} min` : `in ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

async function runRunbook(core: Core, args: Args): Promise<number> {
  // kli run --replay: the run it follows, from its trace; its file, arguments and -m when the command gives none
  let tape: Tape | undefined;
  if (args.replay) {
    const t = readTape(core.sessionsDir, { ...(args.replay.session && { session: args.replay.session }), ...(args.id && { file: args.id }) });
    if ("problem" in t) throw new ArgsError(t.problem);
    const kept = args.id ?? t.file;
    if (!kept) throw new ArgsError(`the run in ${t.session} does not say its file: kli run <file> --replay ${t.session}`);
    if (!args.id && !existsSync(kept)) throw new ArgsError(`the run in ${t.session} ran ${kept}, relative to the folder it ran in, and it is not here: run it from there, or give the file (kli run <file> --replay ${t.session})`);
    tape = t;
    args = { ...args, id: kept, vars: args.vars && Object.keys(args.vars).length ? args.vars : t.args, ...((args.model ?? t.model) && { model: args.model ?? t.model }) };
  }
  const file = args.id!;
  const err = useColor(process.stderr);
  if (args.model) core.router.target(args.model);
  const loaded = loadRunbook(core, file);
  if (typeof loaded === "number") return loaded;
  const { source, checked } = loaded;

  // kli run --prereg: the run must be the one pre-registered; main's arguments are its, when the command gives none
  let prereg: { p: Prereg; file: string; sha256: string } | undefined;
  if (args.prereg) {
    const pfile = resolve(args.prereg);
    const p = readPrereg(pfile);
    let models: { model: string; decide: string };
    try {
      models = runbookModels(core, checked, args.model);
    } catch (e) {
      throw new ArgsError((e as Error).message);
    }
    const vars = args.vars && Object.keys(args.vars).length ? args.vars : p.args;
    const differs = preregDiffers(p, checked, { dir: dirname(pfile), args: vars, models });
    if (differs.length) {
      process.stderr.write(red(`this run is not the one ${args.prereg} pre-registers:`, err) + "\n" + differs.map((d) => `  ${d}`).join("\n") + "\n");
      return EXIT.usage;
    }
    args = { ...args, vars };
    prereg = { p, file: relative(process.cwd(), pfile) || pfile, sha256: sha256(readFileSync(pfile)) };
  }

  if (args.dry) {
    let model: string;
    let decide: string;
    try {
      ({ model, decide } = runbookModels(core, checked, args.model));
    } catch (e) {
      model = `(no model: ${(e as Error).message})`;
      decide = checked.models.decide ?? chosenTriage(core.config) ?? model;
    }
    // check() runs where kli runs: what it finds there, said before anything runs
    const check = checked.calls.has("check") ? await projectCheck(process.cwd()).catch((e: Error) => ({ why: e.message, fence: {} })) : undefined;
    const solve = checked.calls.has("solve") ? { solvers: core.config.solvers ?? {}, fence: solverFence() } : undefined;
    console.log(dryRun(checked, file, { model, decide }, useColor(process.stdout), (ref) => servedByOllama(core, ref), check, prereg ? undefined : args.seed, args.vars, solve, widthOf(process.stdout)));
    if (prereg) console.log(dim(`pre-registered in ${prereg.file}: the seed comes from NIST's first pulse from ${shownTime(new Date(prereg.p.pulse.from))} on`, useColor(process.stdout)));
    return EXIT.ok;
  }

  const values = runbookArguments(file, source, checked, args.vars ?? {});
  if (typeof values === "number") return values;
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());

  const given = Object.entries(args.vars ?? {}).map(([k, v]) => `${k}=${v}`);
  if (!args.json) process.stderr.write(`${green("●", err)} runbook ${runbookName(checked.program.file)}${given.length ? ` (${given.join(", ")})` : ""}${prereg ? dim(` · as pre-registered in ${prereg.file}`, err) : ""}${tape ? dim(` · replaying ${tape.session}: ${tape.steps.length} step${tape.steps.length === 1 ? "" : "s"} in its trace`, err) : ""}\n`);

  // the pre-registration's pulse: waited for when it is not out yet, checked, and the seed of the run
  let pulse: Pulse | undefined;
  if (prereg) {
    const from = new Date(prereg.p.pulse.from);
    const notice = await witness(resolve(prereg.file), from);
    if (notice && !args.json) process.stderr.write(yellow(`  ${notice}`, err) + "\n");
    try {
      pulse = await nistPulse(from, {
        signal: controller.signal,
        onWait: (f) => args.json || process.stderr.write(dim(`  waiting for NIST's pulse of ${shownTime(f)}: NIST gives it about a minute later, ${untilText(f.getTime() + 60_000 - Date.now())} (Ctrl+C stops)`, err) + "\n"),
      });
    } catch (e) {
      if (controller.signal.aborted) {
        if (!args.json) process.stderr.write(yellow("interrupted", err) + "\n");
        return EXIT.interrupted;
      }
      process.stderr.write(red(`kli: ${(e as Error).message}`, err) + "\n");
      return EXIT.failure;
    }
    if (!args.json) process.stderr.write(dim(`  NIST's pulse ${pulse.index} of ${shownTime(new Date(pulse.time))} · checked · seed ${pulseSeed(pulse)}`, err) + "\n");
  }

  const workspace = new Workspace(process.cwd());
  workspace.mode = args.permissionMode ?? "default";
  workspace.alone = "kli run has no one to ask";
  workspace.editsWay = "with --permission-mode acceptEdits, file edits go through";
  const trace = core.trace("run");
  // the tasks (!("…")) get the MCP tools too, with the same permission
  workspace.mcp = await startMcp(core, workspace.root, trace);
  const runner = new RunbookRunner(checked, {
    router: core.router,
    trace,
    workspace,
    config: core.config,
    model: args.model,
    ...(pulse ? { seed: pulseSeed(pulse), pulse, prereg: { file: prereg!.file, sha256: prereg!.sha256 } } : args.seed && { seed: args.seed }),
    ...(tape && { replay: tape }),
    signal: controller.signal,
    // a runbook run() reads is checked as this one was; its skills are looked for from the folder up
    check: runbookChecks(core.config, core.router, process.cwd()),
    onEvent: args.json
      ? undefined
      : (e) => {
          const line = runbookLine(e, err);
          if (line !== undefined) process.stderr.write(line + "\n");
        },
  });
  const r = await runner.run(values, args.vars ?? {});
  if (!args.json && r.error) process.stderr.write(runbookProblem(file, source, r.error, err) + "\n");
  // it stopped on an error: the config's fallback finishes the work, or explains what failed and where (on stderr:
  // stdout keeps only what the runbook returns, and the exit code says it stopped)
  const rescue = r.error && !r.interrupted ? await rescueRunbook(runner, r, args, controller.signal) : undefined;
  await workspace.close();
  if (args.json) {
    const { error, ...rest } = r;
    console.log(JSON.stringify({ session: trace.id, ...rest, ...(error && { error: error.message, line: error.at?.line }), ...(rescue && { rescue }) }, null, 2));
  } else {
    // the measures of each line, when a line ran more than once (one run of each says nothing the run did not show)
    if (r.lines.some((l) => l.runs > 1)) process.stderr.write(measuresRows(r.lines, err, runner.name, widthOf(process.stderr)).join("\n") + "\n");
    process.stderr.write(runbookFooter(runner.name, r, trace.id, err) + "\n");
    const seeded = seedLine(r, err);
    if (seeded) process.stderr.write(seeded + "\n");
    const out = returned(r.value);
    if (r.ok && out) process.stdout.write(out);
  }
  return r.interrupted ? EXIT.interrupted : r.ok ? EXIT.ok : EXIT.failure;
}

/** The fallback takes a runbook that stopped: what it does goes to stderr as it does it; its own failure is said there. */
async function rescueRunbook(runner: RunbookRunner, r: Parameters<RunbookRunner["rescue"]>[0], args: Args, signal: AbortSignal): Promise<RunbookRescue | undefined> {
  const err = useColor(process.stderr);
  let midLine = false;
  const write = (t: string) => {
    process.stderr.write(t);
    midLine = !t.endsWith("\n");
  };
  try {
    const rescue = await runner.rescue(
      r,
      args.json
        ? {}
        : {
            onStart: (mode, model) => write(rescueLine("runbook", mode, model, err) + "\n"),
            onDelta: write,
            onTool: (t) => {
              if (t.phase !== "end") return;
              if (midLine) write("\n");
              write(`    ${t.result!.ok ? green("●", err) : red("●", err)} ${t.label} ${dim(`⎿ ${t.result!.summary}`, err)}\n`);
            },
          },
    );
    if (rescue && !args.json) {
      if (midLine) write("\n");
      const did = [`${(rescue.ms / 1000).toFixed(1)}s`, ...(rescue.mode === "cover" ? [`${rescue.steps} step${rescue.steps === 1 ? "" : "s"}`] : []), ...(rescue.changed.length ? [`changed ${rescue.changed.join(", ")}`] : [])];
      write(dim(`  ${rescue.model} · ${did.join(" · ")}`, err) + "\n");
    }
    return rescue;
  } catch (e) {
    if (midLine) write("\n");
    write(red(signal.aborted ? "interrupted" : `the fallback failed too: ${e instanceof ProviderError ? `${e.provider}: ` : ""}${(e as Error).message}`, err) + "\n");
    return undefined;
  }
}

/** Whether a model is served by Ollama, which cuts a prompt longer than the model's num_ctx without saying (the lab, 29/11). */
function servedByOllama(core: Core, ref: string): boolean {
  try {
    const t = core.router.target(ref);
    const location = core.config.locations[t.location];
    if (!t.provider || !location || !isMachine(location)) return false;
    const provider = location.providers[t.provider];
    return /ollama/i.test(t.provider) || (!!provider && "port" in provider && provider.port === 11434);
  } catch {
    return false;
  }
}

main(process.argv.slice(2)).then(
  (code) => (process.exitCode = code),
  (e: unknown) => {
    const color = useColor(process.stderr);
    if (e instanceof ArgsError || e instanceof ConfigError || e instanceof PreregError) {
      process.stderr.write(red(`kli: ${e.message}`, color) + "\n");
      process.exitCode = EXIT.usage;
    } else if (e instanceof ProviderError) {
      process.stderr.write(red(`kli: ${e.provider}: ${e.message}`, color) + "\n");
      process.exitCode = EXIT.failure;
    } else {
      process.stderr.write(red(`kli: unexpected error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`, color) + "\n");
      process.exitCode = EXIT.failure;
    }
  },
);
