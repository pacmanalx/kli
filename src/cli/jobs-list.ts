import { duration, Job, type RunbookResult, type Workspace } from "../core/index.ts";
import type { CliJobLike } from "../core/providers/provider.ts";
import { LISTED_LINES, type Followed } from "./job-view.ts";
import { markdownLines } from "./markdown.ts";
import { returned, runbookRows, type RunbookView } from "./runbook-view.ts";
import type { JobOutput, LiveJob } from "./tracker/live.ts";

/**
 * What is in the background, of the three kinds, as one list: the commands (b1) and the CLI agents (a1), which the
 * workspace keeps, and the runbooks (r1), which the screen keeps. /jobs and the /tracker page list, follow and stop
 * them from here. What ended stays until Kli leaves.
 */

/** A runbook sent to the background; `result` once it ended. */
export interface BackgroundRunbook {
  view: RunbookView;
  stop: AbortController;
  result?: RunbookResult;
}

/** One of them, whatever it is: what /jobs b1 follows, and what the page needs besides. */
export interface Background extends Followed {
  readonly kind: LiveJob["kind"];
  /** ms since 1970. */
  readonly started: number;
  readonly ended?: number;
  /** The end of what it printed or said, for the page. */
  page(): JobOutput;
  /** The last lines of it, for a list. */
  tail(): string[];
}

/** The most of an output the page gets: a dev server keeps up to 2 MB. */
export const PAGE_OUTPUT = 200_000;
/** The most rows of a runbook's tree the page gets. */
const PAGE_TREE = 1000;
/** As wide as a runbook's rows go to the page, which wraps them. */
const TREE_COLS = 240;
/** What the last lines are looked for in, and how long each can be. */
const TAIL_FROM = 8000;
const TAIL_CUT = 160;

const cut = (l: string) => (l.length > TAIL_CUT ? l.slice(0, TAIL_CUT - 1).trimEnd() + "…" : l);
const lastLines = (lines: string[]) => lines.filter((l) => l.trim()).slice(-LISTED_LINES).map(cut);

export function ofCommand(j: Job): Background {
  return {
    kind: "command",
    id: j.id,
    what: j.command,
    started: j.started,
    get ended() {
      return j.ended;
    },
    get running() {
      return j.running;
    },
    get code() {
      // one that leaves with 0 when told to stop was stopped all the same
      return j.cut && !j.running ? null : j.code;
    },
    status: (now) => j.status(now),
    output: () => j.output(),
    stop: () => void j.stop(),
    page: () => {
      const { text, cut } = j.end(PAGE_OUTPUT);
      return { version: String(j.printed), text, ...(cut && { cut }) };
    },
    tail: () => lastLines(j.end(TAIL_FROM).text.replace(/\t/g, "    ").split("\n")),
  };
}

export function ofAgent(j: CliJobLike): Background {
  return {
    kind: "agent",
    id: j.id,
    what: `${j.provider} (CLI agent)`,
    started: j.started,
    ...(j.asked && { asked: j.asked }),
    markdown: true,
    get ended() {
      return j.ended;
    },
    get running() {
      return j.running;
    },
    get code() {
      return j.code;
    },
    status: (now) => j.status(now),
    output: () => j.output(),
    stop: () => void j.stop(),
    page: () => {
      const all = j.output();
      const long = all.length > PAGE_OUTPUT;
      return { version: String(all.length), text: long ? all.slice(-PAGE_OUTPUT) : all, markdown: true, ...(long && { cut: true }) };
    },
    tail: () => lastLines(markdownLines(j.output().slice(-TAIL_FROM), TREE_COLS, false).map((l) => l.join(" "))),
  };
}

export function ofRunbook(id: string, r: BackgroundRunbook): Background {
  // its tree without the head, which says what the view around it already says
  const tree = (cols: number, room: number, color: boolean) => runbookRows({ ...r.view, background: undefined, result: r.result }, cols, Date.now(), color, room + 1).slice(1).slice(-room);
  /** What came of it: what main returned, or what stopped it. */
  const came = () => {
    if (!r.result) return undefined;
    if (r.result.ok) return returned(r.result.value)?.trimEnd() || undefined;
    return r.result.interrupted ? undefined : r.result.error && `${r.result.error.at ? `line ${r.result.error.at.line}: ` : ""}${r.result.error.message}`;
  };
  return {
    kind: "runbook",
    id,
    what: `runbook ${r.view.name}${r.view.args ? ` (${r.view.args})` : ""}`,
    started: r.view.started,
    get ended() {
      return r.result && r.view.started + r.result.ms;
    },
    get running() {
      return !r.result;
    },
    get code() {
      return !r.result ? undefined : r.result.ok ? 0 : r.result.interrupted ? null : 1;
    },
    status: (now) => {
      const n = r.result?.inferences ?? r.view.inferences;
      const how = !r.result ? `running for ${duration(now - r.view.started)}` : `${r.result.ok ? "ended" : r.result.interrupted ? "stopped" : "failed"} after ${duration(r.result.ms)}`;
      return `${how} · ${n} inference${n === 1 ? "" : "s"}`;
    },
    rows: (cols, room) => tree(cols, room, true),
    stop: () => r.stop.abort(),
    page: () => {
      const rows = tree(TREE_COLS, PAGE_TREE, true);
      const text = came();
      return { version: String(Bun.hash(`${rows.join("\n")}\0${text ?? ""}\0${!!r.result}`)), rows, ...(text && { text }), ...(rows.length === PAGE_TREE && { cut: true }) };
    },
    tail: () => lastLines([...tree(TREE_COLS, LISTED_LINES, false).map((l) => l.trim()), ...(came()?.split("\n") ?? [])]),
  };
}

export class JobsList {
  /** What is said of each that ended: it does not change any more. */
  private readonly over = new Map<string, LiveJob>();

  constructor(
    private readonly workspace: Pick<Workspace, "jobs" | "agents">,
    private readonly runbooks: ReadonlyMap<string, BackgroundRunbook>,
  ) {}

  /** What runs first, in the order it started; then what ended, the last one first. */
  all(): Background[] {
    const all = [...[...this.workspace.jobs.values()].map(ofCommand), ...[...this.workspace.agents.values()].map(ofAgent), ...[...this.runbooks].map(([id, r]) => ofRunbook(id, r))];
    return [...all.filter((j) => j.running).sort((a, b) => a.started - b.started), ...all.filter((j) => !j.running).sort((a, b) => b.ended! - a.ended!)];
  }

  get(id: string): Background | undefined {
    return this.all().find((j) => j.id === id);
  }

  /** Stops one that runs, or "all" of them; gives the ids of what it stops. */
  stop(which: string): string[] {
    const going = this.all().filter((j) => j.running && (which === "all" || j.id === which));
    for (const j of going) j.stop();
    return going.map((j) => j.id);
  }

  /** The list for the page. */
  live(): LiveJob[] {
    return this.all().map((j) => {
      const kept = this.over.get(j.id);
      if (kept) return kept;
      const said: LiveJob = {
        id: j.id,
        kind: j.kind,
        what: j.what,
        ...(j.asked && { asked: j.asked }),
        started: j.started,
        state: j.running ? "running" : j.code === 0 ? "ok" : j.code === null ? "stopped" : "failed",
        ...(!j.running && { status: j.status(Date.now()) }),
        tail: j.tail(),
      };
      if (!j.running) this.over.set(j.id, said);
      return said;
    });
  }
}
