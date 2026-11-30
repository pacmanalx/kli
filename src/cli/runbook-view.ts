import type { Checked, Point, RunbookError, RunbookEvent, RunbookResult, Token, Value } from "../core/index.ts";
import { BUILTINS } from "../core/index.ts";
import { dim, green, red, yellow } from "./output.ts";

/**
 * What `kli run` shows: the problems of a runbook with the line they are on, the list of `--dry`, and the run as it
 * goes (to stderr: stdout keeps only what main returns).
 */

/** A problem as a compiler shows it: where, what, and the line with a mark under the place. */
export function runbookProblem(file: string, source: string, e: RunbookError, color: boolean): string {
  if (!e.at) return red(`${file}: ${e.message}`, color);
  const { line, col } = e.at;
  const text = source.split("\n")[line - 1] ?? "";
  const n = String(line);
  const pad = " ".repeat(n.length);
  const width = Math.max(1, Math.min(e.at.end - e.at.start, text.length - col + 1));
  return [`${red(`${file}:${line}:${col}:`, color)} ${e.message}`, dim(`  ${n} | `, color) + text, dim(`  ${pad} | `, color) + " ".repeat(col - 1) + red("^".repeat(width), color)].join("\n");
}

export function tokenLabel(t: Token): string {
  switch (t.kind) {
    case "option":
      return t.labels.join(" | ");
    case "int":
    case "num":
      return t.min !== undefined ? `${t.kind}(${t.min}..${t.max})` : t.kind;
    default:
      return t.kind;
  }
}

/** The model part of "location/provider/model", which is what tells models apart in a narrow column. */
export const shortModel = (ref: string) => ref.split("/").slice(2).join("/") || ref;

/** A marker as one line: ?{ its question, cut }. */
export function markerLabel(point: Pick<Point, "ask">, source: string, max = 48): string {
  const { ask } = point;
  const text = source.slice(ask.span.start, ask.span.end);
  const body = text.slice(text.indexOf("{") + 1, text.lastIndexOf("}")).split("\n")[0]!.replace(/\s+/g, " ").trim();
  const cut = body.length > max ? body.slice(0, max - 1) + "…" : body;
  return `?${ask.model ?? ""}{ ${cut} }`;
}

/**
 * --dry: what the runbook uses (main's arguments, the functions that ask permission) and each point where it asks a
 * model, with the token, the model and how often. `models` says who answers when the text does not set it.
 */
export function dryRun(checked: Checked, file: string, models: { model: string; decide: string; vars?: Record<string, string> }, color: boolean): string {
  const { main, points, calls, program } = checked;
  const args = main?.params.map((p) => (p.default ? `${p.name} = ${program.source.slice(p.default.span.start, p.default.span.end)}` : p.name)).join(", ") ?? "";
  const tools = ["read", "write", "append", "glob", "grep", "bash"].filter((f) => calls.has(f)).map((f) => (BUILTINS[f]!.asks ? `${f} (asks)` : f));
  const head = [file, `main(${args})`, ...(tools.length ? [`tools: ${tools.join(", ")}`] : [])].join(" · ");
  const who = (p: Point) => (p.who === "env.decide" ? models.decide : p.who === "env.model" ? models.model : (models.vars?.[p.who] ?? checked.models.vars[p.who] ?? `${p.who} (set as it runs)`));
  const rows = points.map((p) => [`L${p.ask.span.line}`, markerLabel(p, program.source), tokenLabel(p.token), who(p), p.where]);
  const widths = [0, 1, 2, 3].map((c) => Math.max(...rows.map((r) => r[c]!.length)));
  const lines = rows.map((r) => `  ${r.map((cell, c) => (c < 4 ? cell.padEnd(widths[c]!) : dim(cell, color))).join("  ")}`);
  const count = points.length ? `${points.length} point${points.length === 1 ? "" : "s"} where a model is asked; nothing was asked now` : "no point where a model is asked";
  return [head, ...lines, dim(count, color)].join("\n");
}

/** A value on one line, for the screen: yes and no, a text in quotes and cut. */
export function shownValue(v: Value | undefined, max = 60): string {
  if (v === undefined) return "—";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "number") return String(v);
  const s = typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v);
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

/** A line of the run, as it goes. */
export function runbookLine(e: RunbookEvent, color: boolean): string {
  switch (e.type) {
    case "decide": {
      const q = e.question.replace(/\s+/g, " ");
      const question = `?{ ${q.length > 48 ? q.slice(0, 47) + "…" : q} }`;
      const flags = [...(e.thought ? ["thought: asked with room"] : []), ...(e.retried ? ["asked again"] : []), ...(e.default ? ["?? value"] : [])];
      const value = e.value === undefined ? red("✕", color) : shownValue(e.value);
      const tail = dim(` · ${shortModel(e.model)} · ${(e.ms / 1000).toFixed(1)}s${flags.length ? ` · ${flags.join(", ")}` : ""}`, color);
      return `  ${dim(`L${e.line}`, color)} ${question} → ${value}${tail}${e.error && (e.default || e.value === undefined) ? `\n      ${yellow(e.error, color)}` : ""}`;
    }
    case "tool":
      return `  ${e.ok ? green("●", color) : red("●", color)} ${e.label} ${dim(`⎿ ${e.summary}`, color)}`;
    case "print":
      return `  ${e.text}`;
  }
}

/** The run's last line: how it ended, what it cost, and the session. */
export function runbookFooter(name: string, r: RunbookResult, session: string, color: boolean): string {
  const measures = [
    `${(r.ms / 1000).toFixed(1)}s`,
    `${r.inferences} inference${r.inferences === 1 ? "" : "s"}`,
    ...(r.inputTokens || r.outputTokens ? [`${r.inputTokens}→${r.outputTokens} tokens`] : []),
    ...(r.costUsd ? [`$${r.costUsd.toFixed(2)}`] : []),
    `session ${session}`,
  ].join(" · ");
  if (r.ok) return `${green("✓", color)} runbook ${name} ${dim(`· ${measures}`, color)}`;
  if (r.interrupted) return `${yellow("interrupted", color)} runbook ${name} ${dim(`· ${measures}`, color)}`;
  return `${red("✕", color)} runbook ${name} stopped${r.error?.at ? ` at line ${r.error.at.line}` : ""} ${dim(`· ${measures}`, color)}`;
}

/** What main returned, for stdout: a text as it is, the rest as JSON (so kli run x.runbook | jq works). */
export function returned(v: Value | undefined): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === "string") return v.endsWith("\n") ? v : v + "\n";
  return JSON.stringify(v, null, Array.isArray(v) || typeof v === "object" ? 2 : undefined) + "\n";
}
