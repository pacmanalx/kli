import { bold, clip, dim, green, red, wrap, yellow } from "./output.ts";

/**
 * /jobs b1: a job in the background followed live, in the place of the prompt, as Claude Code's /tasks shows a task.
 * Its whole output scrolls, and at the end the view follows what comes (as tail -f does); k stops it; Esc, Enter, q
 * or Ctrl+B go back to the prompt, and it goes on in the background. It cannot come back to the foreground as in a
 * shell: the model's tool call already came back with its id, and the turn went on without it.
 */

/** What /jobs follows: a command (b1), a CLI agent (a1) or a runbook (r1). */
export interface Followed {
  readonly id: string;
  /** What it is: the command, "mac/claude (CLI agent)", "runbook docs (topic=x)". */
  readonly what: string;
  readonly running: boolean;
  /** Exit code once it ended (null when stopped by a signal). */
  readonly code?: number | null;
  status(now: number): string;
  /** A command's output, or what a CLI agent said later. */
  output?(): string;
  /** Rows of its own instead (a runbook's tree), at most `room`. */
  rows?(cols: number, room: number): string[];
  stop(): void;
}

export interface JobView {
  readonly job: Followed;
  /** Lines of output hidden below the view: 0 follows the end. */
  below: number;
  /** The lines the output had at the last frame: more coming keeps a view scrolled up on the same lines. */
  seen: number;
  /** The rows of output the last frame had room for: a page, for PgUp and PgDn. */
  page: number;
  /** k was pressed and it has not ended yet. */
  stopping: boolean;
  /** The output in lines, kept while it does not change (a dev server can keep 2 MB of it). */
  split?: { from: string; lines: string[] };
}

export const jobView = (job: Followed): JobView => ({ job, below: 0, seen: 0, page: 1, stopping: false });

/** The title, the status, the output (or the runbook's tree), the keys: up to `maxRows` rows. */
export function jobViewRows(view: JobView, cols: number, maxRows: number, now: number, color = true): string[] {
  const { job } = view;
  // the title, the status, a blank before and after the output, the keys
  const room = Math.max(1, maxRows - 5);
  let body: string[];
  let where = "";
  if (job.rows) body = job.rows(cols - 3, room).map((r) => "   " + r);
  else {
    const lines = linesOf(view);
    if (view.below > 0 && lines.length > view.seen) view.below += lines.length - view.seen;
    view.seen = lines.length;
    const width = Math.max(10, cols - 6);
    // how far up it goes: the first lines fill the view
    let top = 0;
    for (let filled = 0; top < lines.length && filled < room; top++) filled += wrap(lines[top]!, width).length;
    view.below = Math.min(Math.max(0, view.below), lines.length - top);
    // a long line wraps: nothing of the output is cut
    const shown: string[] = [];
    for (let i = lines.length - view.below - 1; i >= 0 && shown.length < room; i--) shown.unshift(...wrap(lines[i]!, width));
    body = shown.slice(Math.max(0, shown.length - room)).map((l) => clip(`   ${dim("│", color)} ${l}`, cols));
    view.page = Math.max(1, body.length - 1);
    if (!lines.length) body = [clip(`   ${dim(job.running ? "nothing printed yet" : "it printed nothing", color)}`, cols)];
    where = `${lines.length} line${lines.length === 1 ? "" : "s"}${view.below ? ` · ${view.below} below` : ""}`;
  }
  const dot = job.running ? yellow("●", color) : job.code === 0 ? green("●", color) : job.code === null ? yellow("●", color) : red("●", color);
  const scroll = job.rows ? "" : `↑/↓ PgUp/PgDn scroll · ${view.below ? "End follows · " : ""}`;
  const keys = !job.running ? `${scroll}Esc back` : view.stopping ? `stopping… · Esc back` : `${scroll}k stops it · Esc leaves it running`;
  return [
    clip(` ${dot} ${bold(job.id, color)}  ${job.what}`, cols),
    clip(`   ${dim([job.status(now), where].filter(Boolean).join(" · "), color)}`, cols),
    "",
    ...body,
    "",
    clip(" " + dim(keys, color), cols),
  ];
}

/** What a key does in the view; "close" goes back to the prompt. */
export function jobViewKey(view: JobView, key: string): "close" | undefined {
  switch (key) {
    case "\x1b[A":
    case "\x1bOA":
    case "\x10": // Ctrl+P
      view.below++; // the next frame keeps it within the output
      return;
    case "\x1b[B":
    case "\x1bOB":
    case "\x0e": // Ctrl+N
      view.below = Math.max(0, view.below - 1);
      return;
    case "\x1b[5~": // PgUp
      view.below += view.page;
      return;
    case "\x1b[6~": // PgDn
      view.below = Math.max(0, view.below - view.page);
      return;
    case "\x1b[H": // Home: the first line
    case "\x1bOH":
    case "\x1b[1~":
    case "\x1b[7~":
      view.below = Number.MAX_SAFE_INTEGER;
      return;
    case "\x1b[F": // End: the end, followed again
    case "\x1bOF":
    case "\x1b[4~":
    case "\x1b[8~":
      view.below = 0;
      return;
    case "text:k":
    case "text:K":
      if (view.job.running && !view.stopping) {
        view.stopping = true;
        view.job.stop();
      }
      return;
    case "\x1b":
    case "\r":
    case "\x02": // Ctrl+B: back to the background
    case "\x03":
    case "text:q":
    case "text:Q":
      return "close";
  }
}

function linesOf(view: JobView): string[] {
  const text = view.job.output?.() ?? "";
  if (view.split?.from !== text) {
    const kept = text.replace(/\t/g, "    ").trimEnd();
    view.split = { from: text, lines: kept ? kept.split("\n") : [] };
  }
  return view.split.lines;
}
