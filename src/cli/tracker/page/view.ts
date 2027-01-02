import type { LiveJob } from "../live.ts";
import type { Mark, Step, Turn } from "../../../core/turns.ts";

/** What the page works out of a turn: it at a moment, its colors, its speed, its columns. No React here. */

export type Shown = Step & { running: boolean };

/** Colors told apart by everyone, color-blind people too, are three: the session's most used models get them. */
const COLORS = 3;
const palette = new Map<string, number>();

/** Gives the free colors to the models used most; one that has a color keeps it, so nothing changes color midway. */
export function paint(turns: Turn[]): void {
  if (palette.size >= COLORS) return;
  const used = new Map<string, number>();
  for (const t of turns) for (const s of t.steps) if (s.kind === "model" && s.node !== "triage") used.set(s.name, (used.get(s.name) ?? 0) + 1);
  for (const [model] of [...used].sort((a, b) => b[1] - a[1])) if (palette.size < COLORS && !palette.has(model)) palette.set(model, palette.size + 1);
}
export const color = (model: string) => (palette.has(model) ? `var(--m${palette.get(model)})` : "var(--m0)");
/** A step's: the model's, gray for a tool, red for a failure, amber where the person stopped it. */
export function tint(s: Step): string {
  if (s.stopped) return "var(--warn)";
  if (!s.ok && !s.running) return "var(--bad)";
  return s.kind === "model" ? color(s.name) : "var(--tool)";
}

/** The color schemes, by their name in style.css; "system" is light or dark, as the computer is. */
export const THEMES = { system: "System", light: "Light", dark: "Dark", matrix: "Matrix", blue: "Blue", solar: "Solar", rainbow: "Rainbow", unicorn: "Unicorn", hellraiser: "Hellraiser", lollipop: "Lollipop" } as const;
export type Theme = keyof typeof THEMES;
/** The scheme picked before. In a cookie, since each session has its own port: localStorage would be another each time. */
export function themeIn(cookies: string): Theme {
  const name = /(?:^|; )kli-tracker-theme=(\w+)/.exec(cookies)?.[1];
  return name && Object.hasOwn(THEMES, name) ? (name as Theme) : "system";
}
export const themeCookie = (theme: Theme) => `kli-tracker-theme=${theme}; path=/; max-age=31536000; samesite=strict`;

export const short = (model: string) => model.split("/").pop() || model;
/** A tool's name on the page: an MCP tool's own, without its server ("mcp__docs__search", "docs - search (MCP)" → search). */
export const toolName = (name: string) => (name.startsWith("mcp__") ? name.split("__").slice(2).join("__") || name : name.replace(/ \(MCP\)$/, "").replace(/^.+ - /, ""));
/** A time in little room: 42s, 14m, 1h05. */
export const brief = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}` : s >= 60 ? `${Math.round(s / 60)}m` : s >= 10 ? `${Math.round(s)}s` : `${s.toFixed(1)}s`);
export const secs = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m` : s >= 60 ? `${Math.floor(s / 60)}m ${String(Math.floor(s % 60)).padStart(2, "0")}s` : `${s.toFixed(1)}s`);
export const count = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : String(Math.round(n)));

/** The steps begun by t, in the order they began, the ones not ended by then cut at t. */
export function at(steps: Step[], t: number): Shown[] {
  return steps
    .filter((s) => s.start <= t)
    .map((s) => {
      const running = !!s.running || t < s.start + s.dur;
      return { ...s, running, dur: running ? t - s.start : s.dur };
    })
    .sort((a, b) => a.start - b.start || (a.kind === b.kind ? 0 : a.kind === "model" ? -1 : 1));
}

/** A runbook's questions and tasks at one line, in the order they began; `tally`: how many times each answer came; `came`: that in a few words. */
export interface AskedLine { id: string; line: string; kind: Mark["kind"]; what: string; marks: Mark[]; tally: [string, number][]; came: string }

/** What a vote or several orders came to, over the answers it is made of. */
const whole = (m: Mark) => m.kind === "vote" || m.kind === "orders";

/**
 * A runbook's questions and tasks begun by t, line by line, the ones not ended by then with no answer yet. A model
 * call no mark has taken is a question being answered, or one the run stopped in.
 */
export function askedLines(turn: Turn, t: number): AskedLine[] {
  const taken = new Set(turn.marks?.flatMap((m) => m.steps));
  // a task at work has its calls to itself
  const working = new Set(turn.marks?.filter((m) => m.kind === "task" && (m.running || m.stopped)).map((m) => m.place));
  const open = new Map<string, Mark>();
  for (const s of turn.steps) {
    if (s.kind !== "model" || !s.place || taken.has(s.id) || working.has(s.place)) continue;
    const m = open.get(s.place);
    if (m) Object.assign(m, { dur: s.start + s.dur - m.start, running: s.running, stopped: s.stopped, steps: [...m.steps, s.id] });
    else open.set(s.place, { id: `open${s.id}`, kind: "question", place: s.place, line: s.place.replace(/ \[.*$/, ""), what: "", model: s.name, start: s.start, dur: s.dur, ok: true, running: s.running, stopped: s.stopped, notes: [], steps: [s.id] });
  }
  const lines = new Map<string, AskedLine>();
  for (const m of [...(turn.marks ?? []), ...open.values()].sort((a, b) => a.start - b.start || Number(whole(b)) - Number(whole(a)))) {
    if (m.start > t) continue;
    const early = t < m.start + m.dur || m.running;
    const shown: Mark = early ? { ...m, running: true, dur: Math.max(0, t - m.start), value: undefined, stopped: false, error: undefined, ok: true, each: undefined, spread: undefined, changed: undefined, notes: whole(m) ? [] : m.notes.filter((n) => /^(sample|order|vote|in) /.test(n)) } : m;
    // its words come with the answer: until then it goes with the line's last question
    const asking = m.id.startsWith("open") && [...lines.values()].findLast((l) => l.line === m.line && l.kind !== "task");
    const id = asking ? asking.id : `${m.line}|${m.kind === "task"}|${m.what}`;
    if (!lines.has(id)) lines.set(id, { id, line: m.line, kind: m.kind, what: m.what, marks: [], tally: [], came: "" });
    lines.get(id)!.marks.push(shown);
  }
  for (const l of lines.values()) {
    const ended = l.marks.filter((m) => !m.running && !m.stopped);
    // a vote is one answer, not one for each model
    const wholes = ended.filter(whole);
    const count = new Map<string, number>();
    // texts are each its own: only what repeats is worth counting
    for (const m of wholes.length ? wholes : ended) if (m.kind !== "task" && m.token !== "text") count.set(m.value ?? "✕", (count.get(m.value ?? "✕") ?? 0) + 1);
    l.tally = [...count].sort((a, b) => b[1] - a[1]);
    const said = l.tally.slice(0, 4).map(([a, n]) => `${a} ${n}`).join(", ") + (l.tally.length > 4 ? "…" : "");
    l.came = wholes.length === 1 ? `${wholes[0]!.value ?? "no answer"} · ${wholes[0]!.notes[0]}` : [`×${wholes.length || l.marks.length}`, said].filter(Boolean).join(" · ");
  }
  return [...lines.values()];
}

/** Tokens per second from the trace, which has only each call's total: its average, for as long as it took. */
export function average(steps: Step[], t: number): number {
  return steps.reduce((sum, s) => (s.kind === "model" && s.outTokens && s.dur > 0 && t >= s.start && t < s.start + s.dur ? sum + s.outTokens / s.dur : sum), 0);
}

/** The text that came while the page looked: when (seconds into the turn), and how many characters. */
export type Sample = { t: number; chars: number };
/** About how many characters a token has: the count comes only when the call ends. */
const CHARS = 4;
/** Tokens per second at t, from the text seen arriving in the second before. */
export function seen(samples: Sample[], t: number): number {
  let chars = 0;
  for (let i = samples.length - 1; i >= 0; i--) {
    const s = samples[i]!;
    if (s.t <= t - 1) break;
    if (s.t <= t) chars += s.chars;
  }
  return chars / CHARS;
}

/** Which column each node of a stack goes in: after every node it gets from. */
export function columns(nodes: { id: string; from?: string[] }[]): Map<string, number> {
  const by = new Map(nodes.map((n) => [n.id, n]));
  const out = new Map<string, number>();
  const depth = (id: string, path: string[]): number => {
    const known = out.get(id);
    if (known !== undefined) return known;
    const from = (by.get(id)?.from ?? []).filter((f) => by.has(f) && !path.includes(f));
    const d = from.length ? 1 + Math.max(...from.map((f) => depth(f, [...path, id]))) : 0;
    out.set(id, d);
    return d;
  };
  for (const n of nodes) depth(n.id, []);
  return out;
}

/** A piece of a terminal row and how it is drawn. */
export interface Piece { text: string; color?: string; back?: string; bold?: boolean; dim?: boolean; italic?: boolean; underline?: boolean; strike?: boolean }

/** The terminal's colors in the page's scheme: its own ones, Kli's clay and the charts' (theme.ts), dark and light. */
const INK: Record<string, string> = {
  "31": "var(--bad)", "32": "var(--good)", "33": "var(--warn)", "34": "var(--m1)", "35": "var(--m2)", "36": "var(--m3)", "90": "var(--ink-3)",
  "196;122;74": "var(--accent)",
  "57;135;229": "var(--m1)", "42;120;214": "var(--m1)", "195;194;183": "var(--ink-2)", "82;81;78": "var(--ink-2)", "137;135;129": "var(--ink-3)",
  "56;56;53": "var(--ink-3)", "12;163;12": "var(--good)", "250;178;25": "var(--warn)", "208;59;59": "var(--bad)",
};

/** A row as the terminal draws it, in pieces. What is not a color or a weight goes: the page has no cursor to move. */
export function pieces(row: string): Piece[] {
  const out: Piece[] = [];
  let now: Omit<Piece, "text"> = {};
  for (const part of row.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "").split(/(\x1b\[[0-9;?]*[A-Za-z])/)) {
    if (!part) continue;
    if (!part.startsWith("\x1b[")) {
      out.push({ text: part, ...now });
      continue;
    }
    if (!part.endsWith("m")) continue;
    const codes = part.slice(2, -1).split(";");
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i]!;
      if (c === "" || c === "0") now = {};
      else if (c === "1") now = { ...now, bold: true };
      else if (c === "2") now = { ...now, dim: true };
      else if (c === "3") now = { ...now, italic: true };
      else if (c === "4") now = { ...now, underline: true };
      else if (c === "9") now = { ...now, strike: true };
      else if (c === "22") now = { ...now, bold: false, dim: false };
      else if (c === "39") now = { ...now, color: undefined };
      else if (c === "49") now = { ...now, back: undefined };
      else if ((c === "38" || c === "48") && codes[i + 1] === "2") {
        const rgb = codes.slice(i + 2, i + 5).join(";");
        now = { ...now, [c === "38" ? "color" : "back"]: INK[rgb] ?? `rgb(${rgb.replaceAll(";", ",")})` };
        i += 4;
      } else if (INK[c]) now = { ...now, color: INK[c] };
    }
  }
  return out;
}

/** A key pressed on the page as the terminal's keyboard gives it; undefined: the browser's own, or text being typed. */
export function terminalKey(e: { key: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean }): string | undefined {
  if (e.metaKey) return undefined;
  // Ctrl+C and Ctrl+V are the browser's copy and paste
  if (e.ctrlKey) return /^[abdekuwy]$/.test(e.key) ? String.fromCharCode(e.key.charCodeAt(0) - 96) : undefined;
  if (e.key === "Tab") return e.shiftKey ? "\x1b[Z" : "\t";
  if (e.key === "Enter") return e.altKey ? "\x1b\r" : "\r";
  const keys: Record<string, string> = { ArrowUp: "\x1b[A", ArrowDown: "\x1b[B", ArrowRight: "\x1b[C", ArrowLeft: "\x1b[D", Home: "\x1b[H", End: "\x1b[F", PageUp: "\x1b[5~", PageDown: "\x1b[6~", Delete: "\x1b[3~", Backspace: "\x7f", Escape: "\x1b" };
  return Object.hasOwn(keys, e.key) ? keys[e.key] : undefined;
}

const plain = (row: string) => pieces(row).map((p) => p.text).join("");

/** The numbered options among a menu's rows, and the one marked with ❯. */
const optionsIn = (rows: string[]) =>
  rows.flatMap((r, i) => {
    const m = /^ (❯| ) +(\d+)\. /.exec(plain(r));
    return m ? [{ i, on: m[1] === "❯", n: Number(m[2]) }] : [];
  });

/** A menu in its parts: the options go from row `from` to before `to`, under the title and over the messages and the keys. */
export interface MenuParts {
  from: number;
  to: number;
  /** The row the menu is at: the option or the field marked with ❯, or the button in focus. */
  at?: number;
  /** The row after it, and after what goes on under it. */
  end?: number;
  /** Changes when the menu goes to another place, and not when only its texts change. */
  place: string;
}

/** A list keeps what is around it in view; a form, or anything else, is all one part. */
export function menuParts(rows: string[]): MenuParts {
  const options = optionsIn(rows);
  const on = options.find((o) => o.on);
  const from = options[0]?.i ?? 0;
  // what did not fit of an option goes on under it, as far as the blank after the last one
  const under = (i: number) => {
    while (i + 1 < rows.length && /^ +\S/.test(plain(rows[i + 1]!)) && !options.some((o) => o.i === i + 1)) i++;
    return i + 1;
  };
  const to = options.length ? under(options.at(-1)!.i) : rows.length;
  const marked = on?.i ?? rows.findIndex((r) => plain(r).startsWith(" ❯ ") || pieces(r).some((p) => p.bold && /^\[ .* \]$/.test(p.text)));
  return { from, to, ...(marked >= 0 && { at: marked, end: on ? under(marked) : marked + 1 }), place: [from, to, rows.length, marked, on?.n].join() };
}

/** The keys that choose the option in the row clicked, from the one marked with ❯; undefined when it is not an option. */
export function clickKeys(rows: string[], row: number): string[] | undefined {
  const options = optionsIn(rows);
  const from = options.findIndex((o) => o.on);
  const to = options.findIndex((o) => o.i === row);
  if (from < 0 || to < 0) return undefined;
  return [...Array<string>(Math.abs(to - from)).fill(to > from ? "\x1b[B" : "\x1b[A"), "\r"];
}

/** A folder's own name, the last of its path: where the session is. */
export const folderName = (path: string) => path.replace(/(.)\/+$/, "$1").split("/").pop() || path;

/** "running 1m 12s", or how it ended, beside a job. */
export const jobStatus = (j: LiveJob, now: number) => j.status ?? `running ${secs(Math.max(0, now - j.started) / 1000)}`;

/** The browser tab's title: the folder's own name first, since a narrow tab shows only the start. */
export function tabTitle(page: "tracker" | "turns" | "jobs", session?: { id: string; folder?: string; past: boolean }): string {
  return [session?.folder && folderName(session.folder), session?.past && session.id, `kli ${page}`].filter(Boolean).join(" · ");
}

/** A tool's input for reading: an edit as what goes and what comes, the rest field by field. */
export function readInput(tool: string, input: string): { text: string; diff: boolean } {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(input) as Record<string, unknown>;
  } catch {
    return { text: input, diff: false };
  }
  const lines = (s: unknown, op: string) => String(s).split("\n").map((l) => op + l).join("\n");
  if (tool === "Edit" && "old_string" in o) return { text: `${String(o.path ?? o.file_path ?? "")}\n${lines(o.old_string, "-")}\n${lines(o.new_string ?? "", "+")}`, diff: true };
  if (tool === "Write" && "content" in o) return { text: `${String(o.path ?? o.file_path ?? "")}\n${lines(o.content, "+")}`, diff: true };
  const entries = Object.entries(o);
  const show = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v, null, 2));
  return { text: entries.length === 1 ? show(entries[0]![1]) : entries.map(([k, v]) => `${k}: ${show(v)}`).join("\n"), diff: false };
}

// ---------- the prompts sent before ----------

/** Where ↑/↓ are in the prompts sent: on which one, and what was being typed before the first ↑. */
export interface Recall {
  at: number;
  draft: string;
}

/** ↑ (-1) or ↓ (1) from `text`, as in the terminal: past the newest, what was being typed comes back. Undefined: no more that way. */
export function recall(sent: string[], from: Recall | undefined, direction: -1 | 1, text: string): { text: string; place?: Recall } | undefined {
  const at = (from?.at ?? sent.length) + direction;
  if (at < 0 || (!from && direction > 0)) return undefined;
  const draft = from ? from.draft : text;
  return at >= sent.length ? { text: draft } : { text: sent[at]!, place: { at, draft } };
}

// ---------- the menu of @ ----------

/** A suggestion in two: the folders, which shorten first in a narrow list, and the name that tells it apart. */
export function nameParts(value: string): [folders: string, name: string] {
  const cut = value.replace(/\/$/, "").lastIndexOf("/") + 1;
  return [value.slice(0, cut), value.slice(cut)];
}

/** Whether a change in the field opens the menu: typing and erasing do; a paste, an undo and what Kli writes do not. */
export const opensMenu = (inputType: string | undefined): boolean => /^(?:insert(?:Composition|Replacement)?Text|deleteContent|deleteWord|deleteSoftLine|deleteHardLine)/.test(inputType ?? "");
