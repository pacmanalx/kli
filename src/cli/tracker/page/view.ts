import type { Step, Turn } from "../../../core/turns.ts";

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
