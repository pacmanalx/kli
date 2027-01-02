import { basename } from "node:path";
import type { SessionSummary } from "../core/resume.ts";
import { isWake, type Turn } from "../core/turns.ts";
import { folderProblem, sameFolder, shownFolder } from "./folder.ts";
import type { Overlay } from "./overlay.ts";
import { chosen, pickerKey, pickerRows, type Picker, type PickerOption } from "./picker.ts";
import { existsSync } from "node:fs";

/**
 * /timemachine: the sessions of every folder, the last one used first, to go on with one. This file draws the list
 * and what a session had; the screen ends (tui.ts) and main.ts starts the next one in that session's folder. With m,
 * nothing ends: what was said in the one chosen comes into the session on screen.
 */

/** How many turns of the session that goes on are printed again; the /tracker page has them all. */
const SHOWN = 10;

/** When a session was last used, short: today 14:13, yesterday 09:10, Dec 21 21:00, Dec 21 2026. */
export function when(at: number, now = new Date()): string {
  const d = new Date(at);
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  // over a change of the clocks a day has 23 or 25 hours
  const days = Math.round((day(now) - day(d)) / 86_400_000);
  if (days === 0) return `today ${time}`;
  if (days === 1) return `yesterday ${time}`;
  const date = d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return d.getFullYear() === now.getFullYear() || days < 180 ? `${date} ${time}` : `${date} ${d.getFullYear()}`;
}

const oneLine = (text: string) => text.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/ {2,}/g, " ").trim();

/** At most `max` columns, with … where it was cut. */
function fit(text: string, max: number): string {
  if (Bun.stringWidth(text) <= max) return text;
  let out = "";
  let used = 0;
  for (const c of text) {
    used += Bun.stringWidth(c);
    if (used > max - 1) break;
    out += c;
  }
  return `${out.trimEnd()}…`;
}

/** What tells a session apart, in `room` columns: its first prompt, and the next ones while they fit ("where were we?" alone says nothing). */
function title(s: SessionSummary, room: number): string {
  let text = "";
  for (const p of s.prompts) {
    text += `${text && " › "}${oneLine(p.slice(0, 400))}`;
    if (Bun.stringWidth(text) >= room) break;
  }
  return fit(text || s.id, room);
}

export interface TimeMachineHost {
  sessions: SessionSummary[];
  /** The session on screen. */
  current: string;
  /** The folder Kli is in. */
  here: string;
  /** What is said from the start (the jobs that stop). */
  warning?: string;
  /** Enter: that session goes on, in `folder`. */
  go(session: SessionSummary, folder: string): void;
  /** m: what was said in that session comes into the one on screen. Gives why not, when it cannot. */
  merge(session: SessionSummary): string | undefined;
  /** →: that session in the browser, to read. */
  read(session: SessionSummary): void;
  close(): void;
}

/** The list: ↑/↓ and typing find a session (by anything written in it), Enter goes on with it, m merges it into this one, → opens it to read. */
export function timeMachineOverlay(host: TimeMachineHost): Overlay {
  const warning: Picker["message"] = host.warning ? { kind: "busy", text: host.warning } : undefined;
  const byId = new Map(host.sessions.map((s) => [s.id, s]));
  const gone = new Set(host.sessions.filter((s) => s.root && !existsSync(s.root)).map((s) => s.id));
  const option = (s: SessionSummary): PickerOption => ({
    label: "",
    value: s.id,
    note: [when(s.at), `${s.turns} turn${s.turns === 1 ? "" : "s"}`, s.model?.split("/").at(-1)].filter(Boolean).join(" · "),
    search: [s.id, s.root, s.model, ...s.prompts, ...s.prompts.map(oneLine)].join("\n"),
    ...(s.id === host.current && { current: true }),
    ...(!s.prompts.length ? { problem: "its texts were not kept" } : gone.has(s.id) ? { problem: "folder gone" } : {}),
  });
  const picker: Picker = {
    title: "Time machine",
    subtitle: "Kli starts again in the session you choose: its folder, its conversation",
    options: host.sessions.map(option),
    // the first one that is not already on screen
    index: Math.max(0, host.sessions.findIndex((s) => s.id !== host.current)),
    filter: "",
    actions: [{ key: "m", label: "merge it into this one" }, { key: "→", label: "read it in the browser" }],
    ...(warning && { message: warning }),
  };
  const noteWidth = Math.max(0, ...picker.options.map((o) => Bun.stringWidth(o.note!)));
  /** The session whose folder is gone, told once: the next Enter goes on with it here. */
  let told: string | undefined;
  /** The session m was pressed on: a merge cannot be undone, and m may be the first letter of what is looked for. */
  let asked: SessionSummary | undefined;
  /** Letters go to the filter: from the first one typed until ↑/↓ goes back to the list, where m is the merge. */
  let typing = false;
  const highlighted = () => byId.get(chosen(picker)?.value ?? "");

  const NO_TEXTS = 'the trace of this session has no texts ("sessions": { "content": false }), so there is nothing to';
  const askMerge = (s: SessionSummary): void => {
    if (s.id === host.current) return void (picker.message = { kind: "error", text: "this is the session on screen" });
    if (!s.prompts.length) return void (picker.message = { kind: "error", text: `${NO_TEXTS} merge` });
    asked = s;
    picker.message = { kind: "busy", text: `merge “${title(s, 40)}” (${s.turns} turn${s.turns === 1 ? "" : "s"}) into this session? Enter merges it · Esc does not · or go on typing to look for “m…”` };
  };

  const choose = (s: SessionSummary): void => {
    const say = (kind: "error" | "busy", text: string) => void (picker.message = { kind, text });
    if (s.id === host.current) return say("error", "this is the session on screen");
    if (!s.prompts.length) return say("error", `${NO_TEXTS} go on from`);
    if (!s.root || gone.has(s.id)) {
      if (!s.root || told === s.id) return host.go(s, host.here);
      told = s.id;
      return say("busy", `${shownFolder(s.root)} is gone · Enter again goes on with it here, in ${shownFolder(host.here)}`);
    }
    const why = sameFolder(s.root, host.here) ? undefined : folderProblem(s.root);
    if (why) return say("error", why);
    host.go(s, s.root);
  };

  return {
    rows: (cols, maxRows, page) => {
      // the words take what the other columns leave
      const folders = cols < 100 ? 12 : 18;
      // (the page is often narrow: there, just what they need; 13 are the numbers, the marks and the spaces)
      const needed = 13 + String(picker.options.length).length + folders + Math.min(40, noteWidth);
      const narrow = !!page && cols < 60;
      const room = narrow ? 18 : Math.max(20, Math.min(64, cols - (page ? needed : cols < 100 ? 54 : 62)));
      const drawn = (o: PickerOption): PickerOption => {
        const s = byId.get(o.value!)!;
        const folder = s.root ? basename(s.root) || s.root : "—";
        // too narrow for a column of folders: when it was used says more, and the folder goes after it
        if (narrow) return { ...o, label: title(s, room), note: o.note!.replace(/ · |$/, ` · ${folder}$&`) };
        return { ...o, label: title(s, room), detail: fit(folder, folders) };
      };
      return { rows: pickerRows(picker, cols, maxRows, true, page, drawn) };
    },
    key: (key) => {
      if (asked) {
        const s = asked;
        asked = undefined;
        picker.message = warning;
        if (key === "\r") {
          const why = host.merge(s);
          if (!why) return host.close();
          return void (picker.message = { kind: "error", text: why });
        }
        if (key === "\x1b" || key === "\x03" || key === "\x7f" || key === "\b") return;
        // it was the first letter of a word
        if (key.startsWith("text:")) key = `text:m${key.slice(5)}`;
      } else if (/^text:m$/i.test(key) && !typing) {
        const s = highlighted();
        if (s) return askMerge(s);
      }
      if (key === "\x1b[C" || key === "\x1bOC") {
        const s = highlighted();
        if (s) host.read(s);
        return;
      }
      const before = picker.options.length && chosen(picker)?.value;
      const filter = picker.filter;
      const result = pickerKey(picker, key);
      typing = picker.filter !== filter ? !!picker.filter : typing && !/^\x1b[[O]|^[\t\x0e\x10]$/.test(key);
      picker.actions![0]!.key = typing ? "↑/↓ then m" : "m";
      if (chosen(picker)?.value !== before) {
        picker.message = warning;
        told = undefined;
      }
      if (result === "cancel") return host.close();
      const s = result === "choose" ? highlighted() : undefined;
      if (s) choose(s);
    },
  };
}

export interface PastEntry {
  kind: "user" | "assistant" | "meta" | "error" | "command" | "info";
  text: string;
  apart?: boolean;
}

/** "23 tools: Bash 12, Read 8, Edit 3". */
function toolsOf(t: Turn): string {
  const count = new Map<string, number>();
  for (const s of t.steps) if (s.kind === "tool") count.set(s.name, (count.get(s.name) ?? 0) + 1);
  const n = [...count.values()].reduce((a, b) => a + b, 0);
  if (!n) return "";
  return `${n} tool${n === 1 ? "" : "s"}: ${[...count].sort((a, b) => b[1] - a[1]).map(([name, k]) => `${name}${k > 1 ? ` ${k}` : ""}`).join(", ")}`;
}

/** The session that goes on, as the screen prints it: its last turns, each with its tools in one line. */
export function pastEntries(turns: Turn[], id: string, now = new Date()): PastEntry[] {
  const out: PastEntry[] = [];
  const before = Math.max(0, turns.length - SHOWN);
  if (before) out.push({ kind: "info", text: `… ${before} earlier turn${before === 1 ? "" : "s"}: the model has ${before === 1 ? "it" : "them"} · /tracker shows the whole session`, apart: true });
  for (const t of turns.slice(before)) {
    if (t.kind === "merge") {
      out.push({ kind: "info", text: t.prompt, apart: true });
      continue;
    }
    if (t.kind === "later") out.push({ kind: "info", text: `${t.model} went on in the background`, apart: true });
    else if (t.kind === "runbook") out.push({ kind: "command", text: t.prompt });
    else if (isWake(t.prompt)) out.push({ kind: "info", text: "work in the background ended, and the model was told", apart: true });
    else out.push({ kind: "user", text: t.prompt || "(its text was not kept)" });
    for (const a of t.answers) if (a.text.trim()) out.push({ kind: "assistant", text: t.answers.length > 1 && a.node ? `**${a.node}**\n\n${a.text.trim()}` : a.text.trim() });
    if (t.error && t.status === "failed") out.push({ kind: "error", text: t.error });
    if (t.status === "interrupted") out.push({ kind: "info", text: "interrupted" });
    out.push({ kind: "meta", text: [t.stack ? `stack ${t.stack.name}` : t.model, when(t.at, now), toolsOf(t)].filter(Boolean).join(" · ") });
  }
  const last = turns.at(-1);
  out.push({ kind: "info", text: `session ${id} goes on from here${last ? ` (it stopped ${when(last.at + last.dur * 1000, now)})` : ""} · files may have changed since: what you allowed then is asked again`, apart: true });
  return out;
}
