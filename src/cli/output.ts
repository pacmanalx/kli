import type { Failure, NodeResult, RescueMode, RescueOf, RoutedResponse, StackResult } from "../core/index.ts";

type Stream = { isTTY?: boolean };

/** Color only on a real terminal, and never when NO_COLOR is set. */
export const useColor = (stream: Stream): boolean => !!stream.isTTY && !process.env.NO_COLOR;

const sgr = (code: string) => (text: string, on: boolean) => (on ? `\x1b[${code}m${text}\x1b[0m` : text);

export const bold = sgr("1");
export const dim = sgr("2");
export const red = sgr("31");
export const green = sgr("32");
export const yellow = sgr("33");
export const clay = sgr("38;2;196;122;74");

/** Visible width, ignoring color codes. */
export const visibleWidth = (text: string): number => text.replace(/\x1b\[[0-9;]*m/g, "").length;

/** Cuts a row to the terminal width without breaking color codes (it simply stops adding visible characters). */
export function clip(row: string, cols: number): string {
  if (Bun.stringWidth(row) <= cols) return row;
  let out = "";
  let seen = 0;
  for (const part of row.split(/(\x1b\[[0-9;]*m)/)) {
    if (part.startsWith("\x1b[")) {
      out += part;
      continue;
    }
    for (const ch of part) {
      const w = Bun.stringWidth(ch);
      if (seen + w > cols - 1) return out + "…\x1b[0m";
      out += ch;
      seen += w;
    }
  }
  return out;
}

/** Word wrap to `max` columns, keeping indentation and breaking words that do not fit on a line. */
export function wrap(text: string, max: number): string[] {
  const out: string[] = [];
  for (const paragraph of text.replace(/\t/g, "    ").split("\n")) {
    let line = "";
    for (const token of paragraph.match(/\s+|\S+/g) ?? []) {
      if (Bun.stringWidth(line + token) <= max) {
        line += token;
        continue;
      }
      if (/^\s+$/.test(token)) {
        out.push(line.trimEnd());
        line = "";
        continue;
      }
      if (line.trim()) out.push(line.trimEnd());
      line = "";
      let rest = token;
      while (Bun.stringWidth(rest) > max) {
        let cut = "";
        for (const ch of rest) {
          if (Bun.stringWidth(cut + ch) > max) break;
          cut += ch;
        }
        // a path too long for the row breaks after a slash, not inside a name
        const slash = cut.lastIndexOf("/");
        if (slash > 0) cut = cut.slice(0, slash + 1);
        out.push(cut);
        rest = rest.slice(cut.length);
      }
      line = rest;
    }
    out.push(line.trimEnd());
  }
  return out;
}

/**
 * A name and what it is: a command and what it does, a field of /status and its value. `more` draws rows under the
 * text at the text's width, for what only knows its rows once it knows the width (a CLI agent's markdown in /jobs).
 */
export type Pair = readonly [name: string, text: string, more?: (width: number, color: boolean) => string[]];
/** Something Kli says in parts: a title, pairs in two columns, and lines of text. */
export interface Block {
  title?: string;
  pairs?: readonly Pair[];
  lines?: readonly string[];
}

/** The narrowest the text beside the names can be; narrower, each text goes under its name. */
const PAIR_TEXT_MIN = 24;

/** The mark before a line a command printed, in the text of a pair (the output of a job in /jobs). */
export const GUTTER = "│ ";

/**
 * A pair's text wrapped to `max`: a line that starts with the GUTTER wraps under it, each of its rows with the mark
 * (dim), so the rest of a long line of output never looks like a line of its own.
 */
function pairText(text: string, max: number, color: boolean): string[] {
  return text.split("\n").flatMap((line) =>
    line.startsWith(GUTTER) && max > GUTTER.length
      ? wrap(line.slice(GUTTER.length), max - GUTTER.length).map((l) => dim(GUTTER.trimEnd(), color) + " " + l)
      : wrap(line, max),
  );
}

/**
 * Pairs as a table without borders: the names in a column, each text wrapped beside its name, so a long one never runs
 * under the next name. A name wider than its column (a third of the width, at least 12) goes alone on its row.
 */
export function pairRows(pairs: readonly Pair[], width: number, color: boolean, widest = widestName(pairs)): string[] {
  const column = Math.min(widest, Math.max(12, Math.floor(width / 3)));
  const textWidth = width - column - 2;
  const rows: string[] = [];
  for (const [name, text, more] of pairs) {
    const named = Bun.stringWidth(name);
    if (textWidth < PAIR_TEXT_MIN) {
      rows.push(bold(name, color), ...[...pairText(text, width - 2, color), ...(more?.(width - 2, color) ?? [])].map((l) => "  " + l));
      continue;
    }
    const lines = [...pairText(text, textWidth, color), ...(more?.(textWidth, color) ?? [])];
    const pad = " ".repeat(column + 2);
    if (named > column) rows.push(bold(name, color));
    for (const [j, l] of lines.entries())
      rows.push(j === 0 && named <= column ? bold(name, color) + " ".repeat(column - named + 2) + l : pad + l);
  }
  return rows;
}

const widestName = (pairs: readonly Pair[]) => Math.max(0, ...pairs.map(([name]) => Bun.stringWidth(name)));

/** How much shorter a block's names can be and still start its texts where the other blocks do. */
const ALIGN_SLACK = 8;

/**
 * Blocks one under the other, a blank row between them: the title in bold, the pairs, the lines wrapped. The texts of
 * blocks whose names are about as wide start at the same column; a block of much shorter names (the sources of
 * /entropy beside its commands) keeps its texts near them.
 */
export function blockRows(blocks: readonly Block[], width: number, color: boolean, indent = 0): string[] {
  const widest = widestName(blocks.flatMap((b) => b.pairs ?? []));
  const pad = " ".repeat(indent);
  const rows: string[] = [];
  for (const b of blocks) {
    if (rows.length) rows.push("");
    if (b.title) rows.push(bold(b.title, color));
    if (b.pairs?.length) {
      const own = widestName(b.pairs);
      rows.push(...pairRows(b.pairs, width - indent, color, widest - own <= ALIGN_SLACK ? widest : own).map((r) => pad + r));
    }
    for (const l of b.lines ?? []) rows.push(...wrap(l, width - indent).map((r) => pad + r));
  }
  return rows;
}

/** Two columns of rows side by side, the left ones padded to `width`: the shorter column ends in blanks. */
export function beside(left: readonly string[], width: number, right: readonly string[], gap = 3): string[] {
  const rows: string[] = [];
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const l = left[i] ?? "";
    const r = right[i] ?? "";
    rows.push(r ? l + " ".repeat(Math.max(0, width - Bun.stringWidth(l)) + gap) + r : l.trimEnd());
  }
  return rows;
}

const SGR = /\x1b\[[0-9;]*m/g;

/**
 * A line too long for the width, broken at spaces with the rows after the first `indent` columns further in than the
 * line starts: the rest of a row of a table goes under its own column. Colors carry over the break. A line that fits,
 * or an endless width, comes back as it was.
 */
export function hang(line: string, width: number, indent: number): string[] {
  if (!Number.isFinite(width) || Bun.stringWidth(line) <= width) return [line];
  const lead = /^ */.exec(line.replace(SGR, ""))![0].length;
  const pad = " ".repeat(lead + indent);
  const rows: string[] = [];
  let row = "";
  let open = "";
  for (const token of line.match(/\x1b\[[0-9;]*m|\s+|[^\s\x1b]+/g) ?? []) {
    if (token.startsWith("\x1b[")) {
      open = token === "\x1b[0m" ? "" : token;
      row += token;
      continue;
    }
    if (/^\s/.test(token)) {
      row += token;
      continue;
    }
    if (Bun.stringWidth(row + token) > width && row.replace(SGR, "").trim()) {
      rows.push(row.trimEnd() + (open ? "\x1b[0m" : ""));
      row = pad + open;
    }
    row += token;
  }
  rows.push(row.trimEnd());
  return rows;
}

/** provider · model · seconds · tokens */
export function measures(r: RoutedResponse): string {
  const tokens = r.inputTokens !== undefined ? ` · ${r.inputTokens}→${r.outputTokens ?? "?"} tokens` : "";
  return `${r.provider} · ${r.model || "default model"} · ${(r.ms / 1000).toFixed(1)}s${tokens}${r.costUsd !== undefined ? ` · ${usd(r.costUsd)}` : ""}`;
}

export function usd(value: number): string {
  return `$${value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`;
}

/** One node of a stack, measured: ✓ a  gpu-box/ollama/lfm3 · 3.1s · first token 0.4s · 1219→310 tokens · 98 tok/s. */
/**
 * A node's line when it ended. `reason`: why it failed or was skipped goes at the end; the stack's tree puts it on
 * lines of its own instead, because the screen cuts the end of a long line.
 */
export function nodeLine(r: NodeResult, color: boolean, reason = true): string {
  const mark = { ok: green("✓", color), failed: red("✕", color), skipped: yellow("–", color), interrupted: yellow("■", color) }[r.status];
  const model = r.answeredBy && r.answeredBy !== r.model ? `${r.answeredBy} (fallback of ${r.model})` : r.model;
  // a judge's rounds go with its time, which they add up to (at the end of a long line, the screen cut them off)
  const parts = [`${(r.ms / 1000).toFixed(1)}s${r.rounds ? ` in ${r.rounds} rounds` : ""}`];
  if (r.firstTokenMs !== undefined) parts.push(`first token ${(r.firstTokenMs / 1000).toFixed(1)}s`);
  if (r.inputTokens !== undefined) parts.push(`${r.inputTokens}→${r.outputTokens ?? "?"} tokens${r.thinkingTokens ? ` (${r.thinkingTokens} thinking)` : ""}`);
  if (r.tokensPerSecond !== undefined) parts.push(`${r.tokensPerSecond} tok/s`);
  if (r.costUsd !== undefined) parts.push(usd(r.costUsd));
  if (r.tools.length) {
    const failed = r.tools.filter((t) => !t.ok).length;
    // refused: what no one in a stack can allow (a command it may not run), so its answer may lack what that gave
    const refused = r.tools.filter((t) => t.refused).length;
    parts.push(`${r.tools.length} tool${r.tools.length === 1 ? "" : "s"}${failed ? ` (${failed} failed${refused ? `, ${refused} refused` : ""})` : ""}`);
  }
  if (r.contributions) parts.push(`used ${Object.entries(r.contributions).map(([n, v]) => `${n} ${v}%`).join(" · ")}`);
  const judged = r.verdict && `adherence ${r.verdict.judged.map((j) => `${j.node} ${j.adherence}`).join(" · ")}`;
  if (judged) parts.push(judged);
  if (r.choice) parts.push(`chose ${r.choice.node} (${r.choice.label}) by ${r.choice.by}`);
  if (r.changes) parts.push(changesSummary(r));
  if (r.grounding) {
    const g = r.grounding;
    parts.push(`${g.items.length} excerpt${g.items.length === 1 ? "" : "s"} · ${g.tokens} tokens${g.cut ? ` (${g.cut} left out)` : ""}`);
    const failed = g.sources.filter((s) => s.error);
    if (failed.length) parts.push(failed.map((s) => `${s.name}: ${s.error}`).join(" · "));
  }
  if (r.status === "skipped") return `${mark} ${bold(r.node, color)}  ${dim(`${model} · skipped${reason ? `: ${r.error}` : ""}`, color)}`;
  // a judge stopped, or failing in a later round, keeps what it judged before
  if (r.status === "interrupted") return `${mark} ${bold(r.node, color)}  ${dim(`${model} · interrupted${judged ? ` · ${judged}` : ""}`, color)}`;
  const tail =
    r.status === "failed"
      ? reason
        ? red(r.error ?? "failed", color) + (judged ? dim(` · ${judged}`, color) : "")
        : red("failed", color) + dim(` · ${parts.join(" · ")}`, color)
      : dim(parts.join(" · "), color);
  // what the provider said (the server's context reached…) explains an answer that went wrong
  return `${mark} ${bold(r.node, color)}  ${dim(model, color)} · ${tail}${r.notice ? ` · ${yellow(r.notice, color)}` : ""}`;
}

/** What a node that writes changed, in a few words: 3 files +40 −5 · check passed (in your folder, when it worked there). */
export function changesSummary(r: NodeResult): string {
  const c = r.changes;
  if (!c) return "";
  const files = c.files.length ? `${c.files.length} file${c.files.length === 1 ? "" : "s"} +${c.added} −${c.removed}${c.inFolder ? " in your folder" : ""}` : "no file changed";
  const check = r.check ? (r.check.ok ? " · check passed" : ` · check failed (${r.check.code === null ? "stopped" : `exit ${r.check.code}`})`) : "";
  return files + check;
}

/** A stack's answer in a few words, like `measures` for a model: stack compara · 18.5s · 4470→134 tokens. */
export function stackMeasures(r: StackResult): string {
  const tokens = r.inputTokens !== undefined ? ` · ${r.inputTokens}→${r.outputTokens ?? "?"} tokens` : "";
  return `stack ${r.name} · ${(r.ms / 1000).toFixed(1)}s${tokens}${r.costUsd !== undefined ? ` · ${usd(r.costUsd)}` : ""}`;
}

/** The line after a stack's answers: how long it took, what the nodes used, and what running side by side saved. */
export function stackFooter(r: StackResult, session: string, color: boolean): string {
  const answered = r.nodes.filter((n) => n.status === "ok").length;
  const parts = [`stack ${r.name}`, `${(r.ms / 1000).toFixed(1)}s`, `${answered} of ${r.nodes.length} nodes answered`];
  if (r.inputTokens !== undefined) parts.push(`${r.inputTokens}→${r.outputTokens ?? "?"} tokens`);
  if (r.costUsd !== undefined) parts.push(usd(r.costUsd));
  const saved = r.nodeMs - r.ms;
  if (saved >= 1000) parts.push(`side by side saved ${(saved / 1000).toFixed(1)}s`);
  return dim([...parts, session].join(" · "), color);
}

/** The measurements line after each response (goes to stderr, so it never mixes with the answer). */
/** The line that says the config's fallback took what failed: who, and what it does with it. */
export function rescueLine(of: RescueOf, mode: RescueMode, model: string, color: boolean): string {
  const what =
    mode === "explain" ? "explains what failed"
    : of === "stack" ? "answers alone: no answer came from the stack"
    : of === "runbook" ? "finishes the work, from where the runbook stopped"
    : "answers in its place";
  return yellow(`↷ the fallback ${model} ${what}`, color);
}

/** A stack's run with no answer, as the fallback reads it: each node that failed or was skipped, and why. */
export function stackFailure(r: StackResult, request: string): Failure {
  const errors = r.nodes.filter((n) => n.status === "failed" || n.status === "skipped").map((n) => `step ${n.node} (${n.answeredBy ?? n.model}) ${n.status}: ${n.error ?? "no reason given"}`);
  return { of: "stack", where: `stack ${r.name}`, errors: errors.length ? errors : ["none of its answers came"], request };
}

export function footer(r: RoutedResponse, session: string, color: boolean): string {
  const line = dim(`${measures(r)} · ${session}`, color);
  if (!r.fallback) return line;
  const short = (reason: string) => (reason.length > 90 ? reason.slice(0, 89) + "…" : reason);
  const failures = r.fallback.failed.map((f) => yellow(`✕ ${f.provider}: ${short(f.reason)}`, color));
  return [...failures, yellow(`↷ answered by the fallback ${r.ref}`, color), line].join("\n");
}
