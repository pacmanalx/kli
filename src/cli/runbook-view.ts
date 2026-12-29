import type { Checked, DesignInfo, LineMeasure, Point, RunbookError, RunbookEvent, RunbookResult, Skill, Value } from "../core/index.ts";
import { approxTokens, askedIn, BUILTINS, designPreview, dryArguments, markerSign, runbookName, shortModel, STACK, tokenLabel } from "../core/index.ts";
import { clip, dim, green, hang, red, yellow } from "./output.ts";

export { shortModel, tokenLabel };

/**
 * What `kli run` shows: the problems of a runbook with the line they are on, the list of `--dry`, and the run as it
 * goes (to stderr: stdout keeps only what main returns).
 */

/** A problem as a compiler shows it: where, what, and the line with a mark under the place. */
export function runbookProblem(file: string, source: string, e: RunbookError, color: boolean): string {
  // a problem in a runbook it includes or runs is shown in that one's file
  if (e.where) {
    file = e.where.file;
    source = e.where.source;
  }
  if (!e.at) return red(`${file}: ${e.message}`, color);
  const { line, col } = e.at;
  const text = source.split("\n")[line - 1] ?? "";
  const n = String(line);
  const pad = " ".repeat(n.length);
  const width = Math.max(1, Math.min(e.at.end - e.at.start, text.length - col + 1));
  return [`${red(`${file}:${line}:${col}:`, color)} ${e.message}`, dim(`  ${n} | `, color) + text, dim(`  ${pad} | `, color) + " ".repeat(col - 1) + red("^".repeat(width), color)].join("\n");
}

/** A model or a stack, in full: "laptop/ollama/qwen3:14b", "stack revisao". */
const fullModel = (ref: string) => (ref.startsWith(STACK) ? `stack ${ref.slice(STACK.length)}` : ref);

/** A marker as one line: ?("its question, cut"), or !("its task, cut"); a call to an included runbook by its name. */
export function markerLabel(point: Pick<Point, "marker">, source: string, max = 48): string {
  const { marker } = point;
  if (marker.kind === "call") return `${marker.callee}()`;
  // the text as written: its words, $name where it cites a value, ${…} as it is
  const text = marker.parts.map((p) => ("text" in p ? escaped(p.text) : "ref" in p ? `$${p.ref}` : `\${${source.slice(p.inline.span.start, p.inline.span.end)}}`)).join("").replace(/\s+/g, " ");
  return `${markerSign(marker)}("${cutText(text, max)}")`;
}

/** A text cut to `max` characters, with … at the end. */
const cutText = (s: string, max: number) => (s.length > max ? s.slice(0, max - 1) + "…" : s);

/** Words as a runbook writes them between quotes: \ and " escaped, so "$idioma" in a question shows as \"$idioma\". */
const escaped = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

/** The skills that go with a point: all of them with a task and with what env.model writes; with a decision, those for decisions. */
export function pointSkills(point: Pick<Point, "token">, skills: Skill[]): Skill[] {
  const t = point.token;
  return !t || t.kind === "text" || t.kind === "json" ? skills : skills.filter((s) => s.decisions);
}

/** The skills, as --dry's head shows them: kli-entrega (~3.1k tokens), kli-stacks#junção (~600 tokens, decisions too). */
function skillsShown(skills: Skill[]): string {
  const size = (n: number) => (n >= 1000 ? `~${(n / 1000).toFixed(1)}k tokens` : `~${n} tokens`);
  return skills.map((s) => `${s.name}${s.section ? `#${s.section}` : ""} (${size(approxTokens(s.text))}${s.decisions ? ", decisions too" : ""})`).join(", ");
}

/** Above this many tokens of skills, a server that cuts without saying (Ollama, at num_ctx) is worth a warning. */
const CUT_WARNING = 1500;

/**
 * --dry: what the runbook uses (main's arguments, the functions that ask permission, the command check() runs) and
 * each point where it asks a model, with the token, the model and how often. `models` says who answers when the text
 * does not set it; `check`, what check() finds in the folder where kli runs (`projectCheck`).
 */
export function dryRun(
  checked: Checked,
  file: string,
  models: { model: string; decide: string; vars?: Record<string, string> },
  color: boolean,
  /** Whether a model's server cuts a long prompt without saying (Ollama, at the model's num_ctx). */
  cuts: (model: string) => boolean = () => false,
  check?: { command?: string; why?: string; fence: { none: string } | object },
  /** The seed of --seed: the cases of a design counted as that run would draw them. */
  seed?: string,
  /** main's arguments from the command line (name=value), as the run would get them. */
  given: Record<string, string> = {},
  /** The config's solvers and the fence they run in (`solverFence`), for what solve() runs. */
  solve?: { solvers: Record<string, { command: string }>; fence: { none: string } | object },
  /** The screen's width: a longer line breaks, the rest of a point under its column; endless, nothing breaks. */
  width = Infinity,
): string {
  const { main, points, calls, pulses, program, skills } = checked;
  const args = main?.params.map((p) => (given[p.name] !== undefined ? `${p.name} = ${given[p.name]}` : p.default ? `${p.name} = ${program.source.slice(p.default.span.start, p.default.span.end)}` : p.name)).join(", ") ?? "";
  // check() never asks: it runs the project's own check, said here as it will run
  const checks = (c: NonNullable<typeof check>) => (c.command ? `check (runs ${c.command}${"none" in c.fence ? `, without a fence: ${c.fence.none}` : ""})` : "check (finds none here)");
  // solve() never asks either: it runs the solvers the config names, each said with its command
  const solves = (s: NonNullable<typeof solve>) => {
    const named = [...checked.solvers].filter(Boolean).sort().map((n) => (s.solvers[n] ? `${n} runs ${s.solvers[n]!.command}` : `${n}, which the config does not name`));
    const shown = [...named, ...(checked.solvers.has("") ? ["a solver the run names"] : [])].join("; ");
    return `solve (${shown}${"none" in s.fence ? `; without a fence: ${s.fence.none}` : "; in a fence: writes only in the temporary folders, no network"})`;
  };
  const tools = ["read", "write", "append", "glob", "grep", "bash", "check", "pulse", "solve"]
    .filter((f) => calls.has(f))
    .map((f) => (f === "check" ? (check ? checks(check) : "check") : f === "pulse" ? `pulse (${sources(checked)})` : f === "solve" ? (solve ? solves(solve) : "solve") : BUILTINS[f]!.asks ? `${f} (asks)` : f));
  const tasks = points.some((p) => p.marker.kind === "task");
  const head = [
    file,
    `main(${args})`,
    ...(skills.length ? [`skills: ${skillsShown(skills)}`] : []),
    ...(tools.length ? [`tools: ${tools.join(", ")}`] : []),
    ...(tasks ? ["tasks: the tools in the folder (Write, Edit and Bash ask)"] : []),
  ].join(" · ");
  // a runbook that changes env.model or env.decide as it runs (in a loop, from a variable): the model before, then its
  const envModel = (field: "env.model" | "env.decide") => {
    const first = fullModel(field === "env.decide" ? models.decide : models.model);
    return checked.models.changed?.includes(field === "env.model" ? "model" : "decide") ? `${first}, or as ${field} is set` : first;
  };
  const who = (p: Point) =>
    p.runbook
      ? `${p.runbook.file.split("/").pop()} · ${p.runbook.points} point${p.runbook.points === 1 ? "" : "s"}`
      : p.who === "env.model" || p.who === "env.decide" ? envModel(p.who)
      : (p.voters ?? [p.who]).map((v) => fullModel(models.vars?.[v] ?? checked.models.vars[v] ?? `${v} (set as it runs)`)).join(", ");
  const rows = points.map((p) => [`L${p.marker.span.line}`, markerLabel(p, program.source), p.runbook ? "runbook" : tokenLabel(p.token), who(p), p.where]);
  const widths = [0, 1, 2, 3].map((c) => Math.max(...rows.map((r) => r[c]!.length)));
  // a table too wide for the terminal: each point on two rows, the question, then its token, model and where under it
  const table = rows.map((r) => `  ${r.map((cell, c) => (c < 4 ? cell.padEnd(widths[c]!) : dim(cell, color))).join("  ")}`);
  const lines = table.every((l) => Bun.stringWidth(l) <= width)
    ? table
    : rows.flatMap((r) => [
        ...hang(`  ${r[0]!.padEnd(widths[0]!)}  ${r[1]}`, width, widths[0]! + 2),
        ...hang(`  ${" ".repeat(widths[0]! + 2)}${r[2]} · ${r[3]} · ${dim(r[4]!, color)}`, width, 2),
      ]);
  // a superpose whose worlds change the folder: each works in a copy, and only the chosen one comes to the folder
  const copies = [...checked.copies].map((s) => dim(`  L${s.span.line} superpose: each world works in a copy of the folder; only the one collapse chooses comes to it, as an edit (it asks; kli run, with --permission-mode acceptEdits)`, color));
  // a design's cases and runs, counted before anything runs, and the points asked in a loop over it
  const runbook = runbookName(file);
  const known = dryArguments(main, given);
  const counted = new Map(checked.designs.map((d) => [d.stmt, designPreview(d, runbook, seed ?? "0".repeat(64), known)] as const));
  const designs = checked.designs.map((d) => designRow(d, counted.get(d.stmt)!, askedIn(points.filter((p) => p.design === d.stmt)), !!seed, color));
  // a superpose in a loop makes its worlds each round
  const looped = [...checked.looped].map(([s, d]) => {
    const worlds = s.kind === "superpose" ? s.cases.length : 0;
    const known = d && counted.get(d);
    const rounds = known && "runs" in known ? ` · ${known.runs} runs of ${d.name}: ${worlds * known.runs} worlds` : "";
    const copied = checked.copies.has(s);
    const line = `  L${s.span.line} superpose in a loop: ${worlds} worlds each round${copied ? ", each in a copy of the folder" : ""}${rounds}`;
    return copied ? yellow(line, color) : dim(line, color);
  });
  const warnings = points.flatMap((p) => {
    const tokens = pointSkills(p, skills).reduce((n, s) => n + approxTokens(s.text), 0);
    const model = who(p);
    if (tokens <= CUT_WARNING || !cuts(model)) return [];
    return [`  L${p.marker.span.line}: ~${tokens} tokens of skills go to ${model}, and Ollama cuts a prompt longer than the model's context (num_ctx) without saying; give the model a bigger num_ctx, or include only a section (#include <name#section>)`];
  });
  // a text alone in a condition or as a line asks a model without a sign: said, with its lines
  const free = points.filter((p) => p.marker.kind !== "call" && p.marker.free).map((p) => `L${p.marker.span.line}`);
  const alone = free.length ? ` (${free.length} from a text alone, read as ?("…") or !("…"): ${free.join(", ")})` : "";
  // a call to an included runbook asks through its own points: "1 point" for a call to one with none was wrong
  const asked = askedIn(points);
  const inCalls = points.filter((p) => p.runbook && p.runbook.points).reduce((n, p) => n + p.runbook!.points, 0);
  const through = inCalls ? `, ${inCalls} of them in the runbooks it calls` : "";
  const count = asked ? `${asked} point${asked === 1 ? "" : "s"} where a model is asked${through}${alone}; nothing was asked now` : "no point where a model is asked";
  // a thread sends every turn again with each question, whole: said, and that Ollama would cut the first ones
  const inThread = points.filter((p) => p.marker.kind === "ask" && p.marker.thread);
  const threads = inThread.length ? [dim(`  ${inThread.map((p) => `L${p.marker.span.line}`).join(", ")} in a thread: each question goes with the turns before it, whole, so its input grows with the conversation${inThread.some((p) => cuts(who(p))) ? "; Ollama cuts the first ones without saying when it passes the model's context (num_ctx)" : ""}`, color)] : [];
  if (calls.has("check") && check?.why) warnings.push(`  check() stops the runbook here: ${check.why}`);
  const rest = [...copies, ...designs, ...looped, ...threads, ...[...new Set(warnings)].map((w) => yellow(w, color)), dim(count, color)];
  return [...hang(head, width, 2), ...lines, ...rest.flatMap((l) => hang(l, width, 2))].join("\n");
}

/**
 * A design in --dry: how it covers which factors, the cases of how many combinations (about, for a cover without
 * --seed: the seed breaks the generator's ties), the repeats and the runs, and how many inferences the points in a
 * loop over it make at most.
 */
function designRow(d: DesignInfo, counted: ReturnType<typeof designPreview>, points: number, seeded: boolean, color: boolean): string {
  const s = d.stmt;
  // cover's strength and stratified's number of cases, as written: a number or a name
  const size = !s.size ? [] : [s.size.kind === "literal" ? String(s.size.value) : s.size.kind === "name" ? s.size.name : "…"];
  const head = `  L${s.span.line} design ${s.name}: ${s.how}(${[...size, ...d.factors.map((f) => f.name)].join(", ")})`;
  if ("unknown" in counted) return dim(`${head} · its cases are counted as it runs (${counted.unknown})`, color);
  const about = !seeded && (s.how === "pairwise" || s.how === "cover") ? "~" : "";
  const of = s.how === "latin" ? "orders" : `case${counted.cases === 1 ? "" : "s"} of ${counted.product} combinations`;
  const runs = counted.repeat > 1 ? ` × ${counted.repeat} repeats = ${about}${counted.runs} runs` : "";
  const asks = points ? ` · ${points} point${points === 1 ? "" : "s"} per run: up to ${about}${points * counted.runs} inferences` : "";
  return `${head} · ${about}${counted.cases} ${of}${runs}${asks}${about ? dim(" (the seed breaks the generator's ties: --seed counts that run's)", color) : ""}`;
}

/** A question in a thread: which, and how many turns went before it. */
export const turnsShown = (name: string, turns: number) => `in ${name}${turns ? `, after ${turns} turn${turns === 1 ? "" : "s"}` : ""}`;

/** A value on one line, for the screen: yes and no, a text in quotes and cut. */
export function shownValue(v: Value | undefined, max = 60): string {
  if (v === undefined) return "—";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "number") return String(v);
  if (Array.isArray(v) && JSON.stringify(v).length > max) return `${v.length} item${v.length === 1 ? "" : "s"}`;
  const s = typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v);
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

/**
 * A line of the run, as it goes; a loop's round has none (the full screen shows it in the tree). A line of a runbook
 * this one calls says which: achar-codigo:L4.
 */
export function runbookLine(e: RunbookEvent, color: boolean): string | undefined {
  // in an item of a parallel foreach, which: L7 [3/10]
  const at = (line: number) => dim(`${e.runbook ? `${e.runbook}:` : ""}L${line}${e.inItem ? ` [${e.inItem[0]}/${e.inItem[1]}]` : ""}`, color);
  switch (e.type) {
    case "loop":
      return undefined;
    case "parallel": {
      const items = `${e.total} item${e.total === 1 ? "" : "s"}`;
      if (e.phase === "start") return `  ${at(e.line)} parallel foreach ${e.name} ${dim(`· ${items}`, color)}`;
      if (e.phase === "item") return undefined;
      if (e.error) return `  ${at(e.line)} parallel foreach ${e.name} → ${red("✕", color)} ${dim(`· ${e.done} of ${items} ended`, color)}`;
      const most = e.most ? ` · at most ${e.most} request${e.most === 1 ? "" : "s"} at once` : "";
      return `  ${at(e.line)} parallel foreach ${e.name} → ${dim(`${items}${most} · ${((e.ms ?? 0) / 1000).toFixed(1)}s`, color)}`;
    }
    case "call":
      if (e.phase === "start") return `  ${at(e.line)} ${e.name}() ${dim("· runbook", color)}`;
      return `  ${at(e.line)} ${e.name}() → ${e.error ? red("✕", color) : dim(`${((e.ms ?? 0) / 1000).toFixed(1)}s`, color)}`;
    case "decide": {
      const q = escaped(e.question).replace(/\s+/g, " ");
      const question = `?("${cutText(q, 48)}")`;
      const flags = [
        ...(e.p !== undefined ? [`p ${e.p.toFixed(2)}`] : []),
        ...(e.sample ? [`sample ${e.sample[0]}/${e.sample[1]}`] : []),
        ...(e.order ? [`order ${e.order[0]}/${e.order[1]}`] : []),
        ...(e.vote ? [`vote ${e.vote[0]}/${e.vote[1]}`] : []),
        ...(e.thread ? [turnsShown(e.thread.name, e.thread.turns)] : []),
        ...(e.think === "cot" ? ["reasoned first"] : e.think === "own" ? ["its own reasoning"] : []),
        ...(e.thought ? ["thought: asked with room"] : []),
        ...(e.retried ? ["asked again"] : []),
        ...(e.default ? ["?? value"] : []),
      ];
      // an option is a word, as the case says it; a choice, as the list has it
      const value = e.value === undefined ? red("✕", color) : (e.token.kind === "option" || e.token.kind === "choice") && typeof e.value === "string" ? e.value : shownValue(e.value);
      // the fallback answered in the place of the model asked: said on the line, not only in the trace (the lab, 03/12)
      // forced in the debugger: in the place of asking (no model asked), or over what the model answered
      const by = e.forced === "over" ? yellow("forced in the debugger", color) + dim(" over ", color) + answeredBy(e.model, e.fallbackOf, color) : e.forced ? yellow("forced in the debugger", color) : answeredBy(e.model, e.fallbackOf, color);
      const tail = dim(" · ", color) + by + dim(` · ${e.replayed ? "↺ replayed" : e.forced === "instead" ? "no model asked" : `${(e.ms / 1000).toFixed(1)}s`}${flags.length ? ` · ${flags.join(", ")}` : ""}`, color);
      return `  ${at(e.line)} ${question} → ${value}${tail}${e.error && (e.default || e.value === undefined) ? `\n      ${yellow(e.error, color)}` : ""}`;
    }
    case "task": {
      const t = escaped(e.text).replace(/\s+/g, " ");
      const task = `!("${cutText(t, 48)}")`;
      if (e.phase === "start") return `  ${at(e.line)} ${task} ${dim(`· ${shortModel(e.model)} · working`, color)}`;
      const done = dim(`${e.steps} step${e.steps === 1 ? "" : "s"} · `, color) + answeredBy(e.model, e.fallbackOf, color) + dim([e.replayed ? "↺ replayed" : `${((e.ms ?? 0) / 1000).toFixed(1)}s`, ...(e.changed?.length ? [`${e.replayed ? "had changed" : "changed"} ${e.changed.join(", ")}`] : [])].map((x) => ` · ${x}`).join(""), color);
      return `  ${at(e.line)} ${task} → ${e.steps ? done : red("✕", color)}${e.error ? `\n      ${yellow(e.error, color)}` : ""}`;
    }
    case "tool":
      // in a parallel foreach the items' tools come mixed: each says its item
      return `${e.inTask ? "    " : "  "}${e.ok ? green("●", color) : red("●", color)} ${e.inItem ? dim(`[${e.inItem[0]}/${e.inItem[1]}] `, color) : ""}${e.label} ${dim(`⎿ ${e.summary}${e.replayed ? " · ↺ replayed" : ""}`, color)}`;
    case "replay":
      // where the replay stopped following the run: what came before was given back, what comes after runs
      return `  ${at(e.line)} ${yellow(`↺ the replay ends after ${e.replayed} step${e.replayed === 1 ? "" : "s"}: ${e.why}`, color)}${dim(" · from here on it runs", color)}`;
    case "print":
      return `  ${e.text}`;
    case "orders": {
      // every order agreed, or the place decided some: said, as the lab's experiment 7 asks
      const q = `?("${cutText(escaped(e.question).replace(/\s+/g, " "), 48)}")`;
      const value = e.value === undefined ? red("✕", color) : e.value;
      const agreed = e.share === 1 ? `the ${e.orders} orders agreed` : `${Math.round(e.share * e.orders)} of ${e.orders} orders${e.tie ? ", a tie drawn" : ""}`;
      const note = e.share < 1 && e.value !== undefined ? ` · ${yellow("the place decided some", color)}` : "";
      return `  ${at(e.line)} ${q} → ${value}${dim(` · ${agreed}${e.default ? ", ?? value" : ""}`, color)}${note}`;
    }
    case "vote": {
      // the answer more than half of the models gave, or none: then the ?? value, or the runbook stops
      const q = `?("${cutText(escaped(e.question).replace(/\s+/g, " "), 48)}")`;
      const n = e.models.length;
      if (e.value === undefined) {
        const counts = new Map<string, number>();
        for (const x of e.answers) counts.set(x ?? "✕", (counts.get(x ?? "✕") ?? 0) + 1);
        const split = [...counts].map(([x, k]) => `${x} ${k}`).join(", ");
        return `  ${at(e.line)} ${q} → ${yellow(`no majority of ${n} (${split})`, color)}${dim(e.default ? " · the ?? decides" : "", color)}`;
      }
      const agreed = e.share === 1 ? `the ${n} votes agreed` : `${Math.round(e.share * n)} of ${n} votes`;
      return `  ${at(e.line)} ${q} → ${e.value}${dim(` · ${agreed}`, color)}`;
    }
    case "world": {
      if (e.phase === "start") return `  ${at(e.line)} ${dim("superpose ·", color)} world ${e.label}`;
      const did = [...(e.vars?.length ? [`changed ${e.vars.join(", ")}`] : []), ...(e.changed?.length ? [`files ${e.changed.join(", ")}`] : [])];
      return `  ${at(e.line)} ${dim("superpose ·", color)} world ${e.label} → ${e.error ? red("✕", color) : dim(`${((e.ms ?? 0) / 1000).toFixed(1)}s${did.length ? ` · ${did.join(" · ")}` : " · changed nothing"}`, color)}${e.error ? `\n      ${yellow(e.error, color)}` : ""}`;
    }
    case "collapse":
      return `  ${at(e.line)} collapse → ${e.chosen}${dim(`${e.alone ? " · the only world that ended" : ""}${e.applied?.length ? ` · applied ${e.applied.join(", ")}` : ""}`, color)}`;
    case "design":
      return `  ${at(e.line)} design ${e.name} → ${e.cases} case${e.cases === 1 ? "" : "s"}${dim(` · ${e.how} of ${e.factors.join(", ")}${e.how === "latin" ? "" : `, ${e.product} combinations`}${e.repeat > 1 ? ` · × ${e.repeat} = ${e.runs} runs` : ""} · in the order the seed drew`, color)}`;
    case "analysis":
      return `  ${at(e.line)} analyze ${e.result}${e.design ? ` over ${e.design}` : ""} → ${analysisSummary(e, color)}`;
  }
}

/**
 * An analysis in a line: the whole with its interval, each factor's p-value, and how many pairs of levels are apart
 * from the whole: 78% of 60 (95%: 66–87%) · intencao p 0.0031 · 2 of 38 pairs apart.
 */
export function analysisSummary(a: { kind: "rate" | "mean"; runs: number; value: number; lo?: number; hi?: number; tests: [string, number][]; apart: number; examined: number }, color: boolean): string {
  const shown = (x: number) => (a.kind === "rate" ? `${Math.round(x * 100)}%` : Math.abs(x) >= 1000 ? String(Math.round(x)) : String(Number(x.toPrecision(3))));
  const interval = a.lo === undefined || a.hi === undefined ? "" : a.kind === "rate" ? ` (95%: ${Math.round(a.lo * 100)}–${shown(a.hi)})` : ` (95%: ${shown(a.lo)}–${shown(a.hi)})`;
  const whole = `${a.kind === "rate" ? "" : "mean "}${shown(a.value)} of ${a.runs}${interval}`;
  const p = (x: number) => (x < 0.0001 ? "< 0.0001" : String(Number(x.toFixed(4))));
  const tests = a.tests.map(([name, x]) => (x < 0.05 ? `${name} p ${p(x)}` : dim(`${name} p ${p(x)}`, color)));
  const pairs = a.examined ? [`${a.apart} of ${a.examined} pairs apart`] : [];
  return [whole, ...tests, ...pairs].join(" · ");
}

/** Who answered a question or a task: the model, or the fallback in the place of the one asked, in yellow. */
function answeredBy(model: string, fallbackOf: string | undefined, color: boolean): string {
  return fallbackOf ? yellow(`${shortModel(model)} (fallback of ${shortModel(fallbackOf)})`, color) : dim(shortModel(model), color);
}

/**
 * Each line's measures, after the run: how many times it ran, the time, the answers and how often (what shows the
 * decision that is dear, the one that wavers, and the one that never changes and may not need a model).
 */
export function measuresRows(lines: LineMeasure[], color: boolean, first?: string, width = Infinity): string[] {
  if (!lines.length) return [];
  const at = (l: LineMeasure) => `${first !== undefined && l.runbook !== first ? `${l.runbook}:` : ""}L${l.line}`;
  const rows = lines.map((l) => {
    const answers = l.inferences !== undefined ? [inferencesOf(l.inferences)] : Object.entries(l.answers)
      .sort((a, b) => b[1] - a[1])
      .map(([a, n]) => `${a.length > 24 ? a.slice(0, 23) + "…" : a} ${n}`);
    const more = answers.length > 4 ? [...answers.slice(0, 4), `+${answers.length - 4}`] : answers;
    const extra = [
      ...(l.retried ? [`asked again ${l.retried}`] : []),
      ...(l.defaults ? [`?? ${l.defaults}`] : []),
      ...(l.inputTokens || l.outputTokens ? [`${l.inputTokens}→${l.outputTokens} tokens`] : []),
      ...(l.costUsd ? [`$${l.costUsd.toFixed(3)}`] : []),
    ];
    return [at(l), l.kind, `${l.runs}×`, `${(l.ms / 1000 / l.runs).toFixed(1)}s each`, [more.join(" · "), ...extra].filter(Boolean).join(" · ")];
  });
  const widths = [0, 1, 2, 3].map((c) => Math.max(...rows.map((r) => r[c]!.length)));
  // the answers and the tokens go under their own column when the row is too long
  const before = 2 + widths.reduce((n, w) => n + w + 2, 0);
  return [dim("by line", color), ...rows.flatMap((r) => hang(`  ${r.map((cell, c) => (c < 4 ? cell.padEnd(widths[c]!) : cell)).join("  ")}`, width, before <= width - 24 ? before - 2 : 2))];
}

/** A call to another runbook, measured: the inferences it made in all, with no count after (it is not an answer). */
export function inferencesOf(n: number): string {
  return `${n} inference${n === 1 ? "" : "s"}`;
}

/** The run's last line: how it ended, what it cost, and the session. */
export function runbookFooter(name: string, r: RunbookResult, session: string, color: boolean): string {
  const measures = [
    `${(r.ms / 1000).toFixed(1)}s`,
    `${r.inferences} inference${r.inferences === 1 ? "" : "s"}`,
    ...(r.replayed ? [`${r.replayed.steps} step${r.replayed.steps === 1 ? "" : "s"} replayed from ${r.replayed.session}${r.replayed.ended ? "" : ", to the end"}`] : []),
    ...(r.inputTokens || r.outputTokens ? [`${r.inputTokens}→${r.outputTokens} tokens`] : []),
    ...(r.costUsd ? [`$${r.costUsd.toFixed(2)}`] : []),
    `session ${session}`,
  ].join(" · ");
  // how many the fallback answered in the place of the model asked: a run with the wrong model must not look right
  const fell = r.fallbacks ? yellow(` · ${r.fallbacks} answered by the fallback`, color) : "";
  if (r.ok) return `${green("✓", color)} runbook ${name} ${dim(`· ${measures}`, color)}${fell}`;
  if (r.interrupted) return `${yellow("interrupted", color)} runbook ${name} ${dim(`· ${measures}`, color)}${fell}`;
  return `${red("✕", color)} runbook ${name} stopped${r.error?.at ? ` at line ${r.error.at.line}` : ""} ${dim(`· ${measures}`, color)}${fell}`;
}

/** What came from a run's seed: "3 draws and 2 seeded answers". */
export function used(draws: number, seeded: number): string {
  return [draws && `${draws} draw${draws === 1 ? "" : "s"}`, seeded && `${seeded} seeded answer${seeded === 1 ? "" : "s"}`].filter(Boolean).join(" and ");
}

/**
 * The seed the run's draws and seeded answers came from, when there was any: what kli run --seed (and /runbook
 * --seed) takes to repeat them (the answers, where the server honors a seed).
 */
export function seedLine(r: Pick<RunbookResult, "seed" | "draws" | "seeded">, color: boolean): string | undefined {
  if (!r.draws && !r.seeded) return undefined;
  return dim(`  ${used(r.draws, r.seeded)} from seed ${r.seed} · --seed repeats them`, color);
}

/** What main returned, for stdout: a text as it is, the rest as JSON (so kli run x.runbook | jq works). */
export function returned(v: Value | undefined): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === "string") return v.endsWith("\n") ? v : v + "\n";
  return JSON.stringify(v, null, Array.isArray(v) || typeof v === "object" ? 2 : undefined) + "\n";
}

/** A runbook on the full screen (/runbook): what it did, the loops it is in, and how it ended. */
export interface RunbookView {
  name: string;
  /** The arguments, as given: quem=Ana. */
  args: string;
  started: number;
  /** What it did, in order (a loop's rounds are not here: the loops are). */
  events: RunbookEvent[];
  /** The loops it is in now, by runbook and line: the last round of each, or how far a parallel foreach is. */
  loops: Map<string, Extract<RunbookEvent, { type: "loop" | "parallel" }>>;
  inferences: number;
  result?: RunbookResult;
  /** Sent to the background (Ctrl+B): its id there. */
  background?: string;
}

export function runbookView(name: string, args: string, now: number): RunbookView {
  return { name, args, started: now, events: [], loops: new Map(), inferences: 0 };
}

/** One event into the view: a loop's round replaces the last one of its line (and of the loops inside it). */
export function applyRunbookEvent(view: RunbookView, e: RunbookEvent): void {
  if (e.type === "loop") {
    const who = e.runbook ?? "";
    for (const [k, l] of view.loops) if ((l.runbook ?? "") === who && l.line > e.line) view.loops.delete(k);
    view.loops.set(`${who}:${e.line}`, e);
    return;
  }
  // a parallel foreach is in the tree while it runs, with how many items ended; its start and end are lines
  if (e.type === "parallel") {
    const key = `${e.runbook ?? ""}:${e.line}${e.inItem ? `:${e.inItem[0]}` : ""}`;
    if (e.phase === "end") view.loops.delete(key);
    else view.loops.set(key, e);
    if (e.phase === "item") return;
  }
  // what a replay gave back asked no model
  // forced over a model's answer, the model was asked; in its place, no one was
  if (e.type === "decide" && !e.replayed && e.forced !== "instead") view.inferences++;
  if (e.type === "task" && e.phase === "end" && !e.replayed) view.inferences += e.steps ?? 0;
  view.events.push(e);
}

/**
 * The view's rows: a head (how long, how many inferences; how it ended), the loops it is in, and what it did, as kli
 * run prints it. While it runs, `room` keeps the last rows in sight.
 */
export function runbookRows(view: RunbookView, cols: number, now: number, color: boolean, room?: number): string[] {
  const r = view.result;
  const ms = r ? r.ms : now - view.started;
  const n = r ? r.inferences : view.inferences;
  const mark = !r ? (view.background ? dim("●", color) : yellow("●", color)) : r.ok ? green("●", color) : r.interrupted ? yellow("●", color) : red("●", color);
  const state = view.background && !r ? ` · in the background as ${view.background} · /jobs ${view.background} follows it` : r?.interrupted ? " · interrupted" : r && !r.ok ? ` · stopped${r.error?.at ? ` at line ${r.error.at.line}` : ""}` : "";
  const head = `${mark} runbook ${view.name}${view.args ? ` (${view.args})` : ""}${dim(` · ${(ms / 1000).toFixed(1)}s · ${n} inference${n === 1 ? "" : "s"}${state}`, color)}`;
  const loops = r ? [] : [...view.loops.values()].map((l) =>
    l.type === "parallel"
      ? `  ${dim(`├ ${l.runbook ? `${l.runbook}:` : ""}parallel foreach ${l.name} ${l.done}/${l.total} ended · ${l.running} running`, color)}`
      : `  ${dim(`├ ${l.runbook ? `${l.runbook}:` : ""}foreach ${l.name} ${l.index}/${l.total}`, color)}  ${l.item}`);
  const body = view.events.map((e) => runbookLine(e, color)).filter((l): l is string => l !== undefined).flatMap((l) => l.split("\n"));
  const fit = (l: string) => clip(l, cols);
  const kept = room !== undefined && !r ? body.slice(Math.max(0, body.length - Math.max(1, room - 1 - loops.length))) : body;
  return [head, ...loops, ...kept].map(fit);
}

/**
 * Where a runbook's pulse() calls take a seed from, for --dry: "NIST's beacon", "the physical source lab", and for one
 * with a ?? the sources in the order tried, "the physical source lab, else NIST's beacon".
 */
function sources({ pulses, pulseOrders, unnamed }: Pick<Checked, "pulses" | "pulseOrders" | "unnamed">): string {
  const one = (n: string): string =>
    n === "nist" ? "NIST's beacon"
    : n === "system" ? "this machine's generator"
    : n === "" ? "a source the run names"
    : n === "?? value" ? "the value after ??"
    : `the physical source ${n}${unnamed.has(n) ? ", which the config does not name" : ""}`;
  const ordered = new Set(pulseOrders.flat());
  const alone = [...pulses].filter((n) => n && !ordered.has(n)).sort((a, b) => (a === "nist" ? -1 : b === "nist" ? 1 : a.localeCompare(b)));
  const physical = alone.filter((n) => n !== "nist" && n !== "system");
  const shown = [
    ...(alone.includes("nist") ? ["NIST's beacon"] : []),
    ...(physical.length ? [`the physical source${physical.length > 1 ? "s" : ""} ${physical.join(", ")}`] : []),
    ...(alone.includes("system") ? ["this machine's generator"] : []),
    ...(pulses.has("") && !ordered.has("") ? ["a source the run names"] : []),
    ...pulseOrders.map((o) => o.map(one).join(", else ")),
  ];
  // only this machine's generator stays off the network
  const network = [...pulses].some((n) => n !== "system");
  return shown.join("; ") + (network ? ", on the network" : "");
}
